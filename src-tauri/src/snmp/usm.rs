//! SNMPv3's User-based Security Model: keys, authentication, privacy and timeliness.
//!
//! - Keys (RFC 3414 §A.2): a passphrase is stretched to 1 MiB and hashed into Ku once per
//!   user, then localized to each agent's engine ID. Both are kept, zeroized on drop.
//! - Authentication: HMAC-MD5-96 and HMAC-SHA-96 (RFC 3414), HMAC-SHA-2 (RFC 7860).
//! - Privacy: AES-128-CFB (RFC 3826), and AES-192/256-CFB with either key extension in
//!   use: Blumenthal (draft-blumenthal-aes-usm, net-snmp's `AES192`/`AES256`) or Reeder
//!   (draft-reeder-snmpv3-usm-3desede, net-snmp's and Cisco's `AES192C`/`AES256C`).
//!   DES is refused: it is broken, and every agent that has it also has AES.
//! - Timeliness (RFC 3414 §3.2.7): the agent is authoritative; Dashledge tracks its boots
//!   and time from the last authentic message and rediscovers on a Report.

use super::ber;
use super::pdu::{AuthSlot, Kind, Pdu, ScopedData, UsmParams, V3Message, FLAG_AUTH, FLAG_PRIV, FLAG_REPORTABLE};
use hmac::{Hmac, Mac};
use sha2::Digest;
use std::time::Instant;
use zeroize::Zeroizing;

/// Passphrases shorter than this are refused (RFC 3414 §11.2).
pub const MIN_PASSPHRASE: usize = 8;
/// A passphrase longer than this is refused; nothing legitimate needs more.
pub const MAX_PASSPHRASE: usize = 256;
/// How far, in seconds, a message's engine time may lag ours (RFC 3414 §3.2.7).
pub const TIME_WINDOW: i64 = 150;

type Key = Zeroizing<Vec<u8>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthProtocol {
    Md5,
    Sha1,
    Sha224,
    Sha256,
    Sha384,
    Sha512,
}

impl AuthProtocol {
    pub fn parse(name: &str) -> Result<AuthProtocol, String> {
        Ok(match name {
            "MD5" => AuthProtocol::Md5,
            "SHA" | "SHA-1" => AuthProtocol::Sha1,
            "SHA-224" => AuthProtocol::Sha224,
            "SHA-256" => AuthProtocol::Sha256,
            "SHA-384" => AuthProtocol::Sha384,
            "SHA-512" => AuthProtocol::Sha512,
            _ => return Err("Choose an SNMPv3 authentication protocol: MD5, SHA, SHA-224, SHA-256, SHA-384 or SHA-512.".into()),
        })
    }

    fn hash(self, data: &[&[u8]]) -> Vec<u8> {
        fn run<D: Digest>(data: &[&[u8]]) -> Vec<u8> {
            let mut d = D::new();
            for part in data {
                d.update(part);
            }
            d.finalize().to_vec()
        }
        match self {
            AuthProtocol::Md5 => run::<md5::Md5>(data),
            AuthProtocol::Sha1 => run::<sha1::Sha1>(data),
            AuthProtocol::Sha224 => run::<sha2::Sha224>(data),
            AuthProtocol::Sha256 => run::<sha2::Sha256>(data),
            AuthProtocol::Sha384 => run::<sha2::Sha384>(data),
            AuthProtocol::Sha512 => run::<sha2::Sha512>(data),
        }
    }

    /// The truncated MAC length on the wire.
    pub fn mac_len(self) -> usize {
        match self {
            AuthProtocol::Md5 | AuthProtocol::Sha1 => 12,
            AuthProtocol::Sha224 => 16,
            AuthProtocol::Sha256 => 24,
            AuthProtocol::Sha384 => 32,
            AuthProtocol::Sha512 => 48,
        }
    }

    fn hmac(self, key: &[u8], message: &[u8]) -> Vec<u8> {
        macro_rules! run {
            ($d:ty) => {{
                let mut mac = <Hmac<$d> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
                mac.update(message);
                mac.finalize().into_bytes().to_vec()
            }};
        }
        let mut out = match self {
            AuthProtocol::Md5 => run!(md5::Md5),
            AuthProtocol::Sha1 => run!(sha1::Sha1),
            AuthProtocol::Sha224 => run!(sha2::Sha224),
            AuthProtocol::Sha256 => run!(sha2::Sha256),
            AuthProtocol::Sha384 => run!(sha2::Sha384),
            AuthProtocol::Sha512 => run!(sha2::Sha512),
        };
        out.truncate(self.mac_len());
        out
    }

    /// Ku: the passphrase repeated to 1 MiB and hashed (RFC 3414 §A.2).
    pub fn password_to_key(self, passphrase: &[u8]) -> Key {
        const STRETCH: usize = 1 << 20;
        let mut buf = Zeroizing::new(Vec::with_capacity(STRETCH));
        while buf.len() < STRETCH {
            let take = (STRETCH - buf.len()).min(passphrase.len());
            buf.extend_from_slice(&passphrase[..take]);
        }
        Zeroizing::new(self.hash(&[&buf]))
    }

    /// Kul: Ku localized to one agent, H(Ku ‖ engineID ‖ Ku).
    pub fn localize(self, ku: &[u8], engine_id: &[u8]) -> Key {
        Zeroizing::new(self.hash(&[ku, engine_id, ku]))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrivProtocol {
    Aes128,
    /// AES-192/256 with Blumenthal key extension.
    Aes192,
    Aes256,
    /// AES-192/256 with Reeder key extension ("C" for Cisco in net-snmp).
    Aes192C,
    Aes256C,
}

impl PrivProtocol {
    pub fn parse(name: &str) -> Result<PrivProtocol, String> {
        Ok(match name {
            "AES" | "AES-128" => PrivProtocol::Aes128,
            "AES-192" => PrivProtocol::Aes192,
            "AES-256" => PrivProtocol::Aes256,
            "AES-192-C" => PrivProtocol::Aes192C,
            "AES-256-C" => PrivProtocol::Aes256C,
            "DES" | "3DES" => return Err("DES privacy isn’t supported because it is broken. Switch the device’s SNMPv3 user to AES.".into()),
            _ => return Err("Choose an SNMPv3 privacy protocol: AES-128, AES-192 or AES-256.".into()),
        })
    }

    fn key_len(self) -> usize {
        match self {
            PrivProtocol::Aes128 => 16,
            PrivProtocol::Aes192 | PrivProtocol::Aes192C => 24,
            PrivProtocol::Aes256 | PrivProtocol::Aes256C => 32,
        }
    }

    /// The localized privacy key, extended to this cipher's length when the hash is short.
    fn key(self, auth: AuthProtocol, priv_ku: &[u8], engine_id: &[u8]) -> Key {
        let kul = auth.localize(priv_ku, engine_id);
        let mut key = Zeroizing::new(kul.to_vec());
        while key.len() < self.key_len() {
            match self {
                PrivProtocol::Aes192C | PrivProtocol::Aes256C => {
                    // Reeder: the next piece is the previous key used as a passphrase.
                    let last = Zeroizing::new(key[key.len() - kul.len()..].to_vec());
                    let next = auth.localize(&auth.password_to_key(&last), engine_id);
                    key.extend_from_slice(&next);
                }
                _ => {
                    // Blumenthal: hash the previous piece.
                    let last = Zeroizing::new(key[key.len() - kul.len().min(key.len())..].to_vec());
                    let next = Zeroizing::new(auth.hash(&[&last]));
                    key.extend_from_slice(&next);
                }
            }
        }
        key.truncate(self.key_len());
        key
    }

    fn crypt(self, key: &[u8], iv: &[u8; 16], data: &mut [u8], encrypt: bool) {
        use cfb_mode::cipher::{AsyncStreamCipher, KeyIvInit};
        macro_rules! run {
            ($aes:ty) => {
                if encrypt {
                    cfb_mode::Encryptor::<$aes>::new(key.into(), iv.into()).encrypt(data)
                } else {
                    cfb_mode::Decryptor::<$aes>::new(key.into(), iv.into()).decrypt(data)
                }
            };
        }
        match self.key_len() {
            16 => run!(aes::Aes128),
            24 => run!(aes::Aes192),
            _ => run!(aes::Aes256),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(clippy::enum_variant_names)] // The RFC 3411 level names.
pub enum Level {
    NoAuthNoPriv,
    AuthNoPriv,
    AuthPriv,
}

impl Level {
    pub fn parse(name: &str) -> Result<Level, String> {
        Ok(match name {
            "noAuthNoPriv" => Level::NoAuthNoPriv,
            "authNoPriv" => Level::AuthNoPriv,
            "authPriv" => Level::AuthPriv,
            _ => return Err("Choose an SNMPv3 security level: noAuthNoPriv, authNoPriv or authPriv.".into()),
        })
    }
    fn flags(self) -> u8 {
        match self {
            Level::NoAuthNoPriv => 0,
            Level::AuthNoPriv => FLAG_AUTH,
            Level::AuthPriv => FLAG_AUTH | FLAG_PRIV,
        }
    }
}

/// What the vault keeps for an SNMPv3 user.
pub struct Credentials<'a> {
    pub user: &'a str,
    pub level: &'a str,
    pub auth_protocol: &'a str,
    pub auth_passphrase: &'a str,
    pub priv_protocol: &'a str,
    pub priv_passphrase: &'a str,
}

/// An SNMPv3 user with its passphrases already stretched into Ku. Building one is the
/// expensive step (about 1 MiB hashed per key); keep it for the connection's life.
pub struct User {
    pub name: Vec<u8>,
    pub level: Level,
    auth: Option<(AuthProtocol, Key)>,
    privacy: Option<(PrivProtocol, Key)>,
}

fn passphrase(text: &str, what: &str) -> Result<(), String> {
    let n = text.len();
    if !(MIN_PASSPHRASE..=MAX_PASSPHRASE).contains(&n) {
        return Err(format!("The SNMPv3 {what} passphrase must be {MIN_PASSPHRASE}–{MAX_PASSPHRASE} characters."));
    }
    Ok(())
}

impl std::fmt::Debug for User {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never the keys.
        f.debug_struct("User").field("level", &self.level).finish_non_exhaustive()
    }
}

impl User {
    pub fn new(c: &Credentials) -> Result<User, String> {
        let name = c.user.as_bytes().to_vec();
        if name.is_empty() || name.len() > 32 {
            return Err("The SNMPv3 username must be 1–32 characters.".into());
        }
        let level = Level::parse(c.level)?;
        let auth = if level == Level::NoAuthNoPriv {
            None
        } else {
            let proto = AuthProtocol::parse(c.auth_protocol)?;
            passphrase(c.auth_passphrase, "authentication")?;
            Some((proto, proto.password_to_key(c.auth_passphrase.as_bytes())))
        };
        let privacy = if level == Level::AuthPriv {
            let proto = PrivProtocol::parse(c.priv_protocol)?;
            passphrase(c.priv_passphrase, "privacy")?;
            let hash = auth.as_ref().map(|(a, _)| *a).expect("authPriv has auth");
            Some((proto, hash.password_to_key(c.priv_passphrase.as_bytes())))
        } else {
            None
        };
        Ok(User { name, level, auth, privacy })
    }
}

/// One agent as Dashledge knows it: its engine, its clock, and the user's keys
/// localized to it. Engine details come from discovery and every authentic reply.
pub struct Peer {
    pub engine_id: Vec<u8>,
    boots: i64,
    time: i64,
    at: Instant,
    auth_key: Option<Key>,
    priv_key: Option<Key>,
    salt: u64,
}

/// What went wrong, in text that names no key, address or community.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The agent sent a Report: discovery or a clock resync is needed, or it named an error.
    Report(&'static str),
    /// The reply failed authentication, decryption or timeliness.
    Invalid(&'static str),
}

/// usmStats counters an agent reports (RFC 3414 §5), with Dashledge's reading.
fn report_reason(pdu: &Pdu) -> &'static str {
    let usm_stats = [1u32, 3, 6, 1, 6, 3, 15, 1, 1];
    match pdu.varbinds.first().map(|v| v.oid.as_slice()) {
        Some([prefix @ .., n, 0]) if prefix == usm_stats => match n {
            1 => "The device doesn’t allow that SNMPv3 security level for this user.",
            2 => "notInTimeWindow",
            3 => "The device doesn’t know that SNMPv3 username.",
            4 => "unknownEngineID",
            5 => "The SNMPv3 authentication passphrase or protocol is wrong.",
            6 => "The SNMPv3 privacy passphrase or protocol is wrong.",
            _ => "The device refused the SNMPv3 request.",
        },
        _ => "The device refused the SNMPv3 request.",
    }
}

impl Peer {
    /// An agent not yet discovered.
    pub fn new() -> Peer {
        let mut salt = [0u8; 8];
        let _ = ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut salt);
        Peer { engine_id: Vec::new(), boots: 0, time: 0, at: Instant::now(), auth_key: None, priv_key: None, salt: u64::from_be_bytes(salt) }
    }

    pub fn discovered(&self) -> bool {
        !self.engine_id.is_empty()
    }

    /// The agent's engine time now, by our clock since its last authentic message.
    fn now(&self) -> i64 {
        self.time + self.at.elapsed().as_secs() as i64
    }

    /// Learns the engine ID (and clock) from a discovery Report, and localizes the keys.
    fn learn(&mut self, user: &User, usm: &UsmParams) -> Result<(), Refusal> {
        if usm.engine_id.len() < 5 || usm.engine_id.len() > 32 {
            return Err(Refusal::Invalid("The device sent an invalid SNMPv3 engine ID."));
        }
        if self.engine_id != usm.engine_id {
            self.engine_id = usm.engine_id.clone();
            self.auth_key = user.auth.as_ref().map(|(p, ku)| p.localize(ku, &self.engine_id));
            self.priv_key = match (&user.auth, &user.privacy) {
                (Some((a, _)), Some((p, ku))) => Some(p.key(*a, ku, &self.engine_id)),
                _ => None,
            };
        }
        self.set_clock(usm.engine_boots, usm.engine_time);
        Ok(())
    }

    fn set_clock(&mut self, boots: i64, time: i64) {
        self.boots = boots;
        self.time = time;
        self.at = Instant::now();
    }

    /// The request that asks an agent for its engine ID: an empty, unauthenticated,
    /// reportable Get (RFC 3414 §4).
    pub fn discovery(msg_id: i32, request_id: i32) -> Vec<u8> {
        V3Message {
            msg_id,
            max_size: ber::MAX_MESSAGE as i32,
            flags: FLAG_REPORTABLE,
            usm: UsmParams::default(),
            data: ScopedData::Plain { context_engine_id: vec![], context_name: vec![], pdu: Pdu::request(Kind::Get, request_id, vec![]) },
        }
        .encode()
        .0
    }

    /// Takes the reply to `discovery`.
    pub fn discover(&mut self, user: &User, reply: &[u8]) -> Result<(), Refusal> {
        let (msg, _) = V3Message::decode(reply).map_err(|_| Refusal::Invalid("The device sent an invalid SNMPv3 reply."))?;
        match &msg.data {
            ScopedData::Plain { pdu, .. } if pdu.kind == Kind::Report => self.learn(user, &msg.usm),
            _ => Err(Refusal::Invalid("The device didn’t answer SNMPv3 discovery.")),
        }
    }

    /// Builds, encrypts and signs a request.
    pub fn seal(&mut self, user: &User, msg_id: i32, pdu: &Pdu) -> Vec<u8> {
        let mut flags = user.level.flags() | FLAG_REPORTABLE;
        if self.auth_key.is_none() {
            flags &= !(FLAG_AUTH | FLAG_PRIV);
        }
        let boots = self.boots;
        let time = self.now();
        let plain = ScopedData::encode_plain(&self.engine_id, b"", pdu);
        let (data, priv_params) = match (&user.privacy, &self.priv_key) {
            (Some((proto, _)), Some(key)) if flags & FLAG_PRIV != 0 => {
                self.salt = self.salt.wrapping_add(1);
                let salt = self.salt.to_be_bytes();
                let mut bytes = plain;
                proto.crypt(key, &aes_iv(boots, time, &salt), &mut bytes, true);
                (ScopedData::Encrypted(bytes), salt.to_vec())
            }
            _ => (ScopedData::decode_plain(&plain).expect("a ScopedPDU we just built decodes"), vec![]),
        };
        let mac_len = user.auth.as_ref().map_or(0, |(p, _)| p.mac_len());
        let msg = V3Message {
            msg_id,
            max_size: ber::MAX_MESSAGE as i32,
            flags,
            usm: UsmParams {
                engine_id: self.engine_id.clone(),
                engine_boots: boots,
                engine_time: time,
                user_name: user.name.clone(),
                auth_params: vec![0; if flags & FLAG_AUTH != 0 { mac_len } else { 0 }],
                priv_params,
            },
            data,
        };
        let (mut bytes, slot) = msg.encode();
        if let (Some((proto, _)), Some(key)) = (&user.auth, &self.auth_key) {
            if flags & FLAG_AUTH != 0 {
                let mac = proto.hmac(key, &bytes);
                bytes[slot.offset..slot.offset + slot.len].copy_from_slice(&mac);
            }
        }
        bytes
    }

    /// Checks, decrypts and returns a reply's PDU. A Report comes back as
    /// `Refusal::Report`; for `notInTimeWindow` the clock has already been resynced.
    pub fn open(&mut self, user: &User, msg_id: i32, bytes: &[u8]) -> Result<Pdu, Refusal> {
        let invalid = |why| Err(Refusal::Invalid(why));
        let (msg, slot) = V3Message::decode(bytes).map_err(|_| Refusal::Invalid("The device sent an invalid SNMPv3 reply."))?;
        if msg.msg_id != msg_id {
            return invalid("The SNMPv3 reply doesn’t match the request.");
        }
        let authentic = msg.flags & FLAG_AUTH != 0;
        // An unauthenticated Report is how an agent says it doesn't know us or our clock.
        if !authentic {
            if let ScopedData::Plain { pdu, .. } = &msg.data {
                if pdu.kind == Kind::Report {
                    let reason = report_reason(pdu);
                    if reason == "unknownEngineID" || reason == "notInTimeWindow" {
                        self.learn(user, &msg.usm)?;
                    }
                    return Err(Refusal::Report(reason));
                }
            }
            if user.level != Level::NoAuthNoPriv {
                return invalid("The device answered without SNMPv3 authentication.");
            }
        }
        if msg.usm.engine_id != self.engine_id {
            return invalid("The SNMPv3 reply came from a different engine.");
        }
        if msg.usm.user_name != user.name {
            return invalid("The SNMPv3 reply is for a different user.");
        }
        if authentic {
            let (Some((proto, _)), Some(key)) = (&user.auth, &self.auth_key) else {
                return invalid("The device answered with authentication the user doesn’t have.");
            };
            if !verify(*proto, key, bytes, slot, &msg.usm.auth_params) {
                return invalid("The SNMPv3 reply failed authentication.");
            }
            self.check_time(msg.usm.engine_boots, msg.usm.engine_time)?;
        }
        let pdu = match msg.data {
            ScopedData::Plain { pdu, .. } => {
                if user.level == Level::AuthPriv && pdu.kind != Kind::Report {
                    return invalid("The device answered without SNMPv3 privacy.");
                }
                pdu
            }
            ScopedData::Encrypted(mut data) => {
                let (Some((proto, _)), Some(key)) = (&user.privacy, &self.priv_key) else {
                    return invalid("The device encrypted a reply the user can’t read.");
                };
                if !authentic || msg.flags & FLAG_PRIV == 0 {
                    return invalid("The device sent an unauthenticated encrypted reply.");
                }
                let salt: [u8; 8] = msg.usm.priv_params.as_slice().try_into().map_err(|_| Refusal::Invalid("The SNMPv3 reply has invalid privacy parameters."))?;
                proto.crypt(key, &aes_iv(msg.usm.engine_boots, msg.usm.engine_time, &salt), &mut data, false);
                match ScopedData::decode_plain(&data) {
                    Ok(ScopedData::Plain { pdu, .. }) => pdu,
                    _ => return invalid("The SNMPv3 privacy passphrase or protocol is wrong."),
                }
            }
        };
        if pdu.kind == Kind::Report {
            return Err(Refusal::Report(report_reason(&pdu)));
        }
        Ok(pdu)
    }

    /// RFC 3414 §3.2.7 b, as the non-authoritative side.
    fn check_time(&mut self, boots: i64, time: i64) -> Result<(), Refusal> {
        if boots >= i32::MAX as i64 || boots < self.boots || (boots == self.boots && time < self.now() - TIME_WINDOW) {
            return Err(Refusal::Invalid("The SNMPv3 reply is outside the time window."));
        }
        if boots > self.boots || time > self.now() {
            self.set_clock(boots, time);
        }
        Ok(())
    }
}

impl Default for Peer {
    fn default() -> Self {
        Peer::new()
    }
}

fn verify(proto: AuthProtocol, key: &[u8], bytes: &[u8], slot: AuthSlot, got: &[u8]) -> bool {
    if got.len() != proto.mac_len() || slot.offset + slot.len > bytes.len() {
        return false;
    }
    let mut zeroed = bytes.to_vec();
    zeroed[slot.offset..slot.offset + slot.len].fill(0);
    let want = proto.hmac(key, &zeroed);
    // Constant time over the MAC's length, which is public.
    want.len() == got.len() && want.iter().zip(got).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// RFC 3826 §3.1.2.1: engineBoots ‖ engineTime ‖ salt.
fn aes_iv(boots: i64, time: i64, salt: &[u8; 8]) -> [u8; 16] {
    let mut iv = [0u8; 16];
    iv[..4].copy_from_slice(&(boots as u32).to_be_bytes());
    iv[4..8].copy_from_slice(&(time as u32).to_be_bytes());
    iv[8..].copy_from_slice(salt);
    iv
}

/// For tests that play the agent: the agent side of sealing a reply.
#[cfg(test)]
pub mod agent {
    use super::*;

    pub struct Agent {
        pub engine_id: Vec<u8>,
        pub boots: i64,
        pub time: i64,
        pub auth: Option<(AuthProtocol, Key)>,
        pub privacy: Option<(PrivProtocol, Key)>,
    }

    impl Agent {
        pub fn new(engine_id: &[u8], auth: Option<(AuthProtocol, &str)>, privacy: Option<(PrivProtocol, &str)>) -> Agent {
            let auth_proto = auth.map(|(p, _)| p);
            Agent {
                engine_id: engine_id.to_vec(),
                boots: 4,
                time: 9_000,
                auth: auth.map(|(p, pw)| (p, p.localize(&p.password_to_key(pw.as_bytes()), engine_id))),
                privacy: privacy.map(|(p, pw)| {
                    let a = auth_proto.unwrap();
                    (p, p.key(a, &a.password_to_key(pw.as_bytes()), engine_id))
                }),
            }
        }

        /// A discovery or resync Report naming usmStats counter `n`.
        pub fn report(&self, msg_id: i32, n: u32) -> Vec<u8> {
            let pdu = Pdu {
                kind: Kind::Report,
                request_id: 0,
                error_status: 0,
                error_index: 0,
                varbinds: vec![super::super::pdu::VarBind { oid: vec![1, 3, 6, 1, 6, 3, 15, 1, 1, n, 0], value: super::super::pdu::Value::Counter32(1) }],
            };
            V3Message {
                msg_id,
                max_size: 1500,
                flags: 0,
                usm: UsmParams { engine_id: self.engine_id.clone(), engine_boots: self.boots, engine_time: self.time, ..Default::default() },
                data: ScopedData::Plain { context_engine_id: self.engine_id.clone(), context_name: vec![], pdu },
            }
            .encode()
            .0
        }

        /// Reads a request and returns its message ID, user and PDU.
        pub fn read(&self, bytes: &[u8]) -> (i32, Vec<u8>, Pdu) {
            let (msg, slot) = V3Message::decode(bytes).unwrap();
            if let Some((proto, key)) = &self.auth {
                assert!(verify(*proto, key, bytes, slot, &msg.usm.auth_params), "request authenticates");
            }
            let pdu = match msg.data {
                ScopedData::Plain { pdu, .. } => pdu,
                ScopedData::Encrypted(mut data) => {
                    let (proto, key) = self.privacy.as_ref().unwrap();
                    let salt: [u8; 8] = msg.usm.priv_params.as_slice().try_into().unwrap();
                    proto.crypt(key, &aes_iv(msg.usm.engine_boots, msg.usm.engine_time, &salt), &mut data, false);
                    let ScopedData::Plain { pdu, .. } = ScopedData::decode_plain(&data).unwrap() else { unreachable!() };
                    pdu
                }
            };
            (msg.msg_id, msg.usm.user_name, pdu)
        }

        /// Seals a reply the way an agent would.
        pub fn reply(&self, msg_id: i32, user: &[u8], pdu: &Pdu) -> Vec<u8> {
            let plain = ScopedData::encode_plain(&self.engine_id, b"", pdu);
            let (data, priv_params, mut flags) = match &self.privacy {
                Some((proto, key)) => {
                    let salt = [9u8, 8, 7, 6, 5, 4, 3, 2];
                    let mut bytes = plain;
                    proto.crypt(key, &aes_iv(self.boots, self.time, &salt), &mut bytes, true);
                    (ScopedData::Encrypted(bytes), salt.to_vec(), FLAG_PRIV)
                }
                None => (ScopedData::decode_plain(&plain).unwrap(), vec![], 0),
            };
            let mac_len = self.auth.as_ref().map_or(0, |(p, _)| p.mac_len());
            if self.auth.is_some() {
                flags |= FLAG_AUTH;
            }
            let msg = V3Message {
                msg_id,
                max_size: 1500,
                flags,
                usm: UsmParams { engine_id: self.engine_id.clone(), engine_boots: self.boots, engine_time: self.time, user_name: user.to_vec(), auth_params: vec![0; mac_len], priv_params },
                data,
            };
            let (mut bytes, slot) = msg.encode();
            if let Some((proto, key)) = &self.auth {
                let mac = proto.hmac(key, &bytes);
                bytes[slot.offset..slot.offset + slot.len].copy_from_slice(&mac);
            }
            bytes
        }
    }
}

#[cfg(test)]
mod tests {
    use super::agent::Agent;
    use super::*;
    use crate::snmp::pdu::{Value, VarBind};

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }
    const ENGINE: [u8; 12] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2];

    #[test]
    fn keys_match_rfc_3414_appendix_a3() {
        let md5 = AuthProtocol::Md5.password_to_key(b"maplesyrup");
        assert_eq!(hex(&md5), "9faf3283884e92834ebc9847d8edd963");
        assert_eq!(hex(&AuthProtocol::Md5.localize(&md5, &ENGINE)), "526f5eed9fcce26f8964c2930787d82b");
        let sha = AuthProtocol::Sha1.password_to_key(b"maplesyrup");
        assert_eq!(hex(&sha), "9fb5cc0381497b3793528939ff788d5d79145211");
        assert_eq!(hex(&AuthProtocol::Sha1.localize(&sha, &ENGINE)), "6695febc9288e36282235fc7151f128497b38f3f");
    }

    #[test]
    fn sha2_keys_follow_the_same_construction() {
        // Expected values computed independently with Python's hashlib, using the
        // RFC 3414 A.3 passphrase and engine ID.
        for (proto, ku, kul) in [
            (AuthProtocol::Sha224, "282a5867ee9aac639ad59df9572c7d3ac0fbc13a905b6df07dbbf00b", "0bd8827c6e29f8065e08e09237f177e410f69b90e1782be682075674"),
            (AuthProtocol::Sha256, "ab51014d1e077f6017df2b12bee5f5aa72993177e9bb569c4dff5a4ca0b4afac", "8982e0e549e866db361a6b625d84cccc11162d453ee8ce3a6445c2d6776f0f8b"),
            (AuthProtocol::Sha512, "7e4396de5aadc77be853819b98c9406265b3a9c37cc3176569847a4e4f6fba63dd3a73d04924d31a63f95a601f9385af6be4ed1b37f87d040f7c6ed6f8d38a91",
             "22a5a36cedfcc085807a128d7bc6c2382167ad6c0dbc5fdff856740f3d84c099ad1ea87a8db096714d9788bd544047c9021e4229ce27e4c0a69250adfcffbb0b"),
        ] {
            let k = proto.password_to_key(b"maplesyrup");
            assert_eq!(hex(&k), ku, "{proto:?}");
            assert_eq!(hex(&proto.localize(&k, &ENGINE)), kul, "{proto:?}");
        }
        assert_eq!([AuthProtocol::Sha224, AuthProtocol::Sha256, AuthProtocol::Sha384, AuthProtocol::Sha512].map(AuthProtocol::mac_len), [16, 24, 32, 48]);
    }

    #[test]
    fn aes_192_and_256_extend_the_key_both_ways() {
        // SHA-1 gives 20 bytes, so AES-256 needs an extension. Expected values computed
        // with Python's hashlib from the two drafts' constructions.
        let ku = AuthProtocol::Sha1.password_to_key(b"maplesyrup");
        let blumenthal = PrivProtocol::Aes256.key(AuthProtocol::Sha1, &ku, &ENGINE);
        assert_eq!(hex(&blumenthal), "6695febc9288e36282235fc7151f128497b38f3f505e07eb9af25568fa1f5dbe");
        let reeder = PrivProtocol::Aes256C.key(AuthProtocol::Sha1, &ku, &ENGINE);
        assert_eq!(hex(&reeder), "6695febc9288e36282235fc7151f128497b38f3f9b8b6d78936ba6e7d19dfd9c");
        assert_eq!(PrivProtocol::Aes128.key(AuthProtocol::Sha1, &ku, &ENGINE).len(), 16);
        assert_eq!(PrivProtocol::Aes192.key(AuthProtocol::Sha1, &ku, &ENGINE)[..20], blumenthal[..20]);
        let long = AuthProtocol::Sha512.password_to_key(b"maplesyrup");
        assert_eq!(PrivProtocol::Aes256.key(AuthProtocol::Sha512, &long, &ENGINE), PrivProtocol::Aes256C.key(AuthProtocol::Sha512, &long, &ENGINE), "no extension when the hash is long enough");
    }

    #[test]
    fn aes_cfb_matches_nist_sp_800_38a() {
        // F.3.13, CFB128-AES128.Encrypt, first block.
        let key: Vec<u8> = (0..16).map(|i| u8::from_str_radix(&"2b7e151628aed2a6abf7158809cf4f3c"[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let iv: [u8; 16] = core::array::from_fn(|i| i as u8);
        let mut block: Vec<u8> = (0..16).map(|i| u8::from_str_radix(&"6bc1bee22e409f96e93d7e117393172a"[i * 2..i * 2 + 2], 16).unwrap()).collect();
        PrivProtocol::Aes128.crypt(&key, &iv, &mut block, true);
        assert_eq!(hex(&block), "3b3fd92eb72dad20333449f8e83cfb4a");
        PrivProtocol::Aes128.crypt(&key, &iv, &mut block, false);
        assert_eq!(hex(&block), "6bc1bee22e409f96e93d7e117393172a");
    }

    #[test]
    fn protocols_and_passphrases_are_checked_and_des_is_refused() {
        assert!(PrivProtocol::parse("DES").unwrap_err().contains("broken"));
        assert!(AuthProtocol::parse("SHA-3").is_err());
        let creds = |level, auth: &'static str, pw: &'static str| Credentials { user: "dl", level, auth_protocol: auth, auth_passphrase: pw, priv_protocol: "AES-128", priv_passphrase: "privacy-pass" };
        assert!(User::new(&creds("authPriv", "SHA-256", "short")).unwrap_err().contains("8–256"));
        assert!(User::new(&creds("authNoPriv", "MD5", "long-enough")).is_ok());
        assert!(User::new(&creds("noAuthNoPriv", "", "")).is_ok(), "no keys at noAuthNoPriv");
        assert!(User::new(&creds("authAndMore", "SHA", "long-enough")).is_err());
        let mut nameless = creds("authNoPriv", "SHA", "long-enough");
        nameless.user = "";
        assert!(User::new(&nameless).is_err());
    }

    fn exchange(level: &str, auth: (&str, AuthProtocol), privacy: Option<(&str, PrivProtocol)>) {
        let creds = Credentials {
            user: "dl-test",
            level,
            auth_protocol: auth.0,
            auth_passphrase: "auth-passphrase",
            priv_protocol: privacy.map_or("", |p| p.0),
            priv_passphrase: "priv-passphrase",
        };
        let user = User::new(&creds).unwrap();
        let engine = [0x80, 0x00, 0x1f, 0x88, 0x80, 0xaa, 0xbb, 0xcc, 0xdd];
        let agent = Agent::new(&engine, (level != "noAuthNoPriv").then_some((auth.1, "auth-passphrase")), privacy.map(|p| (p.1, "priv-passphrase")));
        let mut peer = Peer::new();
        peer.discover(&user, &agent.report(1, 4)).unwrap();
        assert!(peer.discovered());
        let request = Pdu::request(Kind::Get, 42, vec![vec![1, 3, 6, 1, 2, 1, 1, 5, 0]]);
        let sealed = peer.seal(&user, 2, &request);
        let (msg_id, name, got) = agent.read(&sealed);
        assert_eq!((msg_id, name.as_slice(), &got), (2, b"dl-test".as_slice(), &request));
        let answer = Pdu { kind: Kind::Response, request_id: 42, error_status: 0, error_index: 0, varbinds: vec![VarBind { oid: vec![1, 3, 6, 1, 2, 1, 1, 5, 0], value: Value::String(b"pve-node".to_vec()) }] };
        assert_eq!(peer.open(&user, 2, &agent.reply(2, b"dl-test", &answer)).unwrap(), answer, "{level} {auth:?} {privacy:?}");
        if level != "noAuthNoPriv" {
            let mut tampered = agent.reply(2, b"dl-test", &answer);
            let last = tampered.len() - 1;
            tampered[last] ^= 1;
            assert!(peer.open(&user, 2, &tampered).is_err(), "a changed byte fails");
        }
    }

    #[test]
    fn every_level_and_protocol_round_trips_against_an_agent() {
        exchange("noAuthNoPriv", ("", AuthProtocol::Sha1), None);
        for (name, proto) in [("MD5", AuthProtocol::Md5), ("SHA", AuthProtocol::Sha1), ("SHA-224", AuthProtocol::Sha224), ("SHA-256", AuthProtocol::Sha256), ("SHA-384", AuthProtocol::Sha384), ("SHA-512", AuthProtocol::Sha512)] {
            exchange("authNoPriv", (name, proto), None);
        }
        for (name, proto) in [("AES-128", PrivProtocol::Aes128), ("AES-192", PrivProtocol::Aes192), ("AES-256", PrivProtocol::Aes256), ("AES-192-C", PrivProtocol::Aes192C), ("AES-256-C", PrivProtocol::Aes256C)] {
            exchange("authPriv", ("SHA", AuthProtocol::Sha1), Some((name, proto)));
            exchange("authPriv", ("SHA-256", AuthProtocol::Sha256), Some((name, proto)));
        }
    }

    #[test]
    fn reports_resync_the_clock_and_name_the_problem() {
        let creds = Credentials { user: "dl", level: "authNoPriv", auth_protocol: "SHA", auth_passphrase: "auth-passphrase", priv_protocol: "", priv_passphrase: "" };
        let user = User::new(&creds).unwrap();
        let mut agent = Agent::new(&[0x80, 0, 0, 0, 1, 2], Some((AuthProtocol::Sha1, "auth-passphrase")), None);
        let mut peer = Peer::new();
        peer.discover(&user, &agent.report(1, 4)).unwrap();
        agent.boots = 5;
        agent.time = 30;
        assert_eq!(peer.open(&user, 7, &agent.report(7, 2)).unwrap_err(), Refusal::Report("notInTimeWindow"));
        assert_eq!((peer.boots, peer.time), (5, 30), "the clock follows the report");
        assert_eq!(peer.open(&user, 8, &agent.report(8, 5)).unwrap_err(), Refusal::Report("The SNMPv3 authentication passphrase or protocol is wrong."));
        assert_eq!(peer.open(&user, 9, &agent.report(9, 3)).unwrap_err(), Refusal::Report("The device doesn’t know that SNMPv3 username."));
        // An authentic reply from an earlier boot is refused.
        agent.boots = 4;
        let pdu = Pdu { kind: Kind::Response, request_id: 1, error_status: 0, error_index: 0, varbinds: vec![] };
        assert!(matches!(peer.open(&user, 10, &agent.reply(10, b"dl", &pdu)), Err(Refusal::Invalid(_))));
        assert!(matches!(peer.open(&user, 11, &agent.reply(10, b"dl", &pdu)), Err(Refusal::Invalid(_))), "wrong message ID");
    }

    #[test]
    fn an_auth_priv_user_refuses_a_plain_or_unsigned_reply() {
        let creds = Credentials { user: "dl", level: "authPriv", auth_protocol: "SHA", auth_passphrase: "auth-passphrase", priv_protocol: "AES", priv_passphrase: "priv-passphrase" };
        let user = User::new(&creds).unwrap();
        let engine = [0x80, 0, 0, 0, 1, 2];
        let signed_only = Agent::new(&engine, Some((AuthProtocol::Sha1, "auth-passphrase")), None);
        let mut peer = Peer::new();
        peer.discover(&user, &signed_only.report(1, 4)).unwrap();
        let pdu = Pdu { kind: Kind::Response, request_id: 1, error_status: 0, error_index: 0, varbinds: vec![] };
        assert!(peer.open(&user, 2, &signed_only.reply(2, b"dl", &pdu)).unwrap_err() == Refusal::Invalid("The device answered without SNMPv3 privacy."));
        let unsigned = Agent::new(&engine, None, None);
        assert!(matches!(peer.open(&user, 3, &unsigned.reply(3, b"dl", &pdu)), Err(Refusal::Invalid(_))));
    }
}
