//! SNMP messages and PDUs (RFC 3416, RFC 3412 for the SNMPv3 envelope).
//!
//! Only reads exist here: GetRequest, GetNextRequest and GetBulkRequest go out, and a
//! Response or Report comes back. There is no SetRequest variant, so Dashledge can't
//! encode a write, and a SetRequest, Trap or Inform that arrives is refused.

use super::ber::{self, Reader, Writer};
use serde_json::{json, Value as Json};

pub const GET: u8 = 0xa0;
pub const GET_NEXT: u8 = 0xa1;
pub const RESPONSE: u8 = 0xa2;
pub const GET_BULK: u8 = 0xa5;
pub const REPORT: u8 = 0xa8;

/// The SNMP versions on the wire: 0 is v1, 1 is v2c, 3 is v3.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Version {
    V1,
    V2c,
    V3,
}

impl Version {
    fn wire(self) -> i64 {
        match self {
            Version::V1 => 0,
            Version::V2c => 1,
            Version::V3 => 3,
        }
    }
    fn from_wire(n: i64) -> ber::Result<Version> {
        match n {
            0 => Ok(Version::V1),
            1 => Ok(Version::V2c),
            3 => Ok(Version::V3),
            _ => Err(ber::Error("The SNMP message has an unknown version.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Get,
    GetNext,
    /// `non_repeaters` and `max_repetitions` travel where a Response has its error
    /// status and index.
    GetBulk { non_repeaters: u32, max_repetitions: u32 },
    Response,
    Report,
}

impl Kind {
    fn tag(self) -> u8 {
        match self {
            Kind::Get => GET,
            Kind::GetNext => GET_NEXT,
            Kind::GetBulk { .. } => GET_BULK,
            Kind::Response => RESPONSE,
            Kind::Report => REPORT,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Integer(i64),
    String(Vec<u8>),
    Null,
    Oid(Vec<u32>),
    IpAddress([u8; 4]),
    Counter32(u32),
    Gauge32(u32),
    TimeTicks(u32),
    Opaque(Vec<u8>),
    Counter64(u64),
    NoSuchObject,
    NoSuchInstance,
    EndOfMibView,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VarBind {
    pub oid: Vec<u32>,
    pub value: Value,
}

impl VarBind {
    /// A request's binding: the OID with a NULL value.
    pub fn request(oid: Vec<u32>) -> VarBind {
        VarBind { oid, value: Value::Null }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pdu {
    pub kind: Kind,
    pub request_id: i32,
    pub error_status: i64,
    pub error_index: i64,
    pub varbinds: Vec<VarBind>,
}

impl Pdu {
    pub fn request(kind: Kind, request_id: i32, oids: Vec<Vec<u32>>) -> Pdu {
        Pdu { kind, request_id, error_status: 0, error_index: 0, varbinds: oids.into_iter().map(VarBind::request).collect() }
    }

    pub fn write(&self, w: &mut Writer) {
        let (status, index) = match self.kind {
            Kind::GetBulk { non_repeaters, max_repetitions } => (non_repeaters as i64, max_repetitions as i64),
            _ => (self.error_status, self.error_index),
        };
        w.nested(self.kind.tag(), |w| {
            w.integer(self.request_id as i64);
            w.integer(status);
            w.integer(index);
            w.nested(ber::SEQUENCE, |w| {
                for vb in &self.varbinds {
                    w.nested(ber::SEQUENCE, |w| {
                        w.oid(&vb.oid);
                        write_value(w, &vb.value);
                    });
                }
            });
        });
    }

    pub fn read(r: &mut Reader) -> ber::Result<Pdu> {
        let (tag, mut body) = r.nested_any()?;
        let request_id = body.integer()?;
        let status = body.integer()?;
        let index = body.integer()?;
        let kind = match tag {
            GET => Kind::Get,
            GET_NEXT => Kind::GetNext,
            GET_BULK => Kind::GetBulk {
                non_repeaters: u32::try_from(status).map_err(|_| ber::Error("The SNMP message has an invalid GetBulk."))?,
                max_repetitions: u32::try_from(index).map_err(|_| ber::Error("The SNMP message has an invalid GetBulk."))?,
            },
            RESPONSE => Kind::Response,
            REPORT => Kind::Report,
            // SetRequest (0xa3), Trap (0xa4, 0xa7) and InformRequest (0xa6) are not reads.
            _ => return Err(ber::Error("The SNMP message is not a read or a response.")),
        };
        let mut list = body.nested(ber::SEQUENCE)?;
        let mut varbinds = Vec::new();
        while !list.is_empty() {
            let mut vb = list.nested(ber::SEQUENCE)?;
            let oid = vb.oid()?;
            let value = read_value(&mut vb)?;
            vb.finish()?;
            varbinds.push(VarBind { oid, value });
        }
        body.finish()?;
        let request_id = i32::try_from(request_id).map_err(|_| ber::Error("The SNMP message has an invalid request ID."))?;
        Ok(Pdu { kind, request_id, error_status: status, error_index: index, varbinds })
    }
}

fn write_value(w: &mut Writer, value: &Value) {
    match value {
        Value::Integer(n) => w.integer(*n),
        Value::String(s) => {
            w.octets(s);
        }
        Value::Null => w.null(ber::NULL),
        Value::Oid(arcs) => w.oid(arcs),
        Value::IpAddress(ip) => {
            w.raw(ber::IP_ADDRESS, ip);
        }
        Value::Counter32(n) => w.unsigned(ber::COUNTER32, *n as u64),
        Value::Gauge32(n) => w.unsigned(ber::GAUGE32, *n as u64),
        Value::TimeTicks(n) => w.unsigned(ber::TIMETICKS, *n as u64),
        Value::Opaque(s) => {
            w.raw(ber::OPAQUE, s);
        }
        Value::Counter64(n) => w.unsigned(ber::COUNTER64, *n),
        Value::NoSuchObject => w.null(ber::NO_SUCH_OBJECT),
        Value::NoSuchInstance => w.null(ber::NO_SUCH_INSTANCE),
        Value::EndOfMibView => w.null(ber::END_OF_MIB_VIEW),
    }
}

fn read_value(r: &mut Reader) -> ber::Result<Value> {
    let (tag, content, _) = r.tlv()?;
    let u32_of = |c: &[u8]| ber::decode_unsigned(c, 32).map(|n| n as u32);
    Ok(match tag {
        ber::INTEGER => Value::Integer(ber::decode_integer(content)?),
        ber::OCTET_STRING => Value::String(content.to_vec()),
        ber::NULL => Value::Null,
        ber::OID => Value::Oid(ber::decode_oid(content)?),
        ber::IP_ADDRESS => Value::IpAddress(content.try_into().map_err(|_| ber::Error("The SNMP message has an invalid IP address."))?),
        ber::COUNTER32 => Value::Counter32(u32_of(content)?),
        ber::GAUGE32 => Value::Gauge32(u32_of(content)?),
        ber::TIMETICKS => Value::TimeTicks(u32_of(content)?),
        ber::OPAQUE => Value::Opaque(content.to_vec()),
        ber::COUNTER64 => Value::Counter64(ber::decode_unsigned(content, 64)?),
        ber::NO_SUCH_OBJECT => Value::NoSuchObject,
        ber::NO_SUCH_INSTANCE => Value::NoSuchInstance,
        ber::END_OF_MIB_VIEW => Value::EndOfMibView,
        _ => return Err(ber::Error("The SNMP message has a value of an unknown type.")),
    })
}

impl Value {
    /// The value as a connector receives it: `{type, value}`, plus `hex` for octet
    /// strings. Counter64 travels as a decimal string, since JavaScript numbers lose
    /// precision past 2^53.
    pub fn to_json(&self) -> Json {
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        match self {
            Value::Integer(n) => json!({"type": "integer", "value": n}),
            Value::String(s) => json!({"type": "string", "value": std::str::from_utf8(s).ok(), "hex": hex(s)}),
            Value::Null => json!({"type": "null", "value": null}),
            Value::Oid(arcs) => json!({"type": "oid", "value": dashledge_package_core::snmp::format(arcs)}),
            Value::IpAddress(ip) => json!({"type": "ipaddress", "value": format!("{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3])}),
            Value::Counter32(n) => json!({"type": "counter32", "value": n}),
            Value::Gauge32(n) => json!({"type": "gauge32", "value": n}),
            Value::TimeTicks(n) => json!({"type": "timeticks", "value": n}),
            Value::Opaque(s) => json!({"type": "opaque", "value": null, "hex": hex(s)}),
            Value::Counter64(n) => json!({"type": "counter64", "value": n.to_string()}),
            Value::NoSuchObject => json!({"type": "noSuchObject", "value": null}),
            Value::NoSuchInstance => json!({"type": "noSuchInstance", "value": null}),
            Value::EndOfMibView => json!({"type": "endOfMibView", "value": null}),
        }
    }
}

/// An SNMPv1 or v2c message: the version, the community, the PDU.
#[derive(Clone, Debug, PartialEq)]
pub struct CommunityMessage {
    pub version: Version,
    pub community: Vec<u8>,
    pub pdu: Pdu,
}

impl CommunityMessage {
    pub fn encode(&self) -> Vec<u8> {
        let mut w = Writer::new();
        w.nested(ber::SEQUENCE, |w| {
            w.integer(self.version.wire());
            w.octets(&self.community);
            self.pdu.write(w);
        });
        w.bytes
    }

    pub fn decode(bytes: &[u8]) -> ber::Result<CommunityMessage> {
        let mut outer = Reader::new(bytes)?;
        let mut r = outer.nested(ber::SEQUENCE)?;
        outer.finish()?;
        let version = Version::from_wire(r.integer()?)?;
        if version == Version::V3 {
            return Err(ber::Error("The SNMP message is SNMPv3."));
        }
        let community = r.octets()?.to_vec();
        let pdu = Pdu::read(&mut r)?;
        r.finish()?;
        Ok(CommunityMessage { version, community, pdu })
    }
}

/// USM security parameters (RFC 3414 §2.4).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UsmParams {
    pub engine_id: Vec<u8>,
    pub engine_boots: i64,
    pub engine_time: i64,
    pub user_name: Vec<u8>,
    pub auth_params: Vec<u8>,
    pub priv_params: Vec<u8>,
}

/// msgFlags bits.
pub const FLAG_AUTH: u8 = 0x01;
pub const FLAG_PRIV: u8 = 0x02;
pub const FLAG_REPORTABLE: u8 = 0x04;

/// A ScopedPDU, or its encrypted form.
#[derive(Clone, Debug, PartialEq)]
pub enum ScopedData {
    Plain { context_engine_id: Vec<u8>, context_name: Vec<u8>, pdu: Pdu },
    Encrypted(Vec<u8>),
}

impl ScopedData {
    /// The BER of a plain ScopedPDU, which privacy encrypts.
    pub fn encode_plain(context_engine_id: &[u8], context_name: &[u8], pdu: &Pdu) -> Vec<u8> {
        let mut w = Writer::new();
        w.nested(ber::SEQUENCE, |w| {
            w.octets(context_engine_id);
            w.octets(context_name);
            pdu.write(w);
        });
        w.bytes
    }

    /// Reads a plain ScopedPDU, such as decrypted bytes. Privacy pads to a block, so
    /// bytes after the ScopedPDU are ignored.
    pub fn decode_plain(bytes: &[u8]) -> ber::Result<ScopedData> {
        let mut outer = Reader::new(bytes)?;
        let mut r = outer.nested(ber::SEQUENCE)?;
        let context_engine_id = r.octets()?.to_vec();
        let context_name = r.octets()?.to_vec();
        let pdu = Pdu::read(&mut r)?;
        r.finish()?;
        Ok(ScopedData::Plain { context_engine_id, context_name, pdu })
    }
}

/// An SNMPv3 message (RFC 3412 §6).
#[derive(Clone, Debug, PartialEq)]
pub struct V3Message {
    pub msg_id: i32,
    pub max_size: i32,
    pub flags: u8,
    pub usm: UsmParams,
    pub data: ScopedData,
}

/// Where the 12–48 byte authentication parameters sit in an encoded message, so they
/// can be zeroed, signed and filled in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuthSlot {
    pub offset: usize,
    pub len: usize,
}

impl V3Message {
    /// Encodes the message. Returns the bytes and where the authentication parameters
    /// are, whatever their current content.
    pub fn encode(&self) -> (Vec<u8>, AuthSlot) {
        let mut w = Writer::new();
        let (outer, slot) = w.nested(ber::SEQUENCE, |w| {
            w.integer(Version::V3.wire());
            w.nested(ber::SEQUENCE, |w| {
                w.integer(self.msg_id as i64);
                w.integer(self.max_size as i64);
                w.octets(&[self.flags]);
                w.integer(3); // USM
            });
            let mut usm = Writer::new();
            let (usm_at, auth_at) = usm.nested(ber::SEQUENCE, |w| {
                w.octets(&self.usm.engine_id);
                w.integer(self.usm.engine_boots);
                w.integer(self.usm.engine_time);
                w.octets(&self.usm.user_name);
                let at = w.octets(&self.usm.auth_params);
                w.octets(&self.usm.priv_params);
                at
            });
            let params_at = w.octets(&usm.bytes);
            match &self.data {
                ScopedData::Plain { context_engine_id, context_name, pdu } => {
                    w.bytes.extend(ScopedData::encode_plain(context_engine_id, context_name, pdu));
                }
                ScopedData::Encrypted(bytes) => {
                    w.octets(bytes);
                }
            }
            params_at + usm_at + auth_at
        });
        (w.bytes, AuthSlot { offset: outer + slot, len: self.usm.auth_params.len() })
    }

    /// Decodes a message and where its authentication parameters are.
    pub fn decode(bytes: &[u8]) -> ber::Result<(V3Message, AuthSlot)> {
        let mut outer = Reader::new(bytes)?;
        let mut r = outer.nested(ber::SEQUENCE)?;
        outer.finish()?;
        if Version::from_wire(r.integer()?)? != Version::V3 {
            return Err(ber::Error("The SNMP message is not SNMPv3."));
        }
        let mut header = r.nested(ber::SEQUENCE)?;
        let msg_id = i32::try_from(header.integer()?).map_err(|_| ber::Error("The SNMP message has an invalid message ID."))?;
        let max_size = i32::try_from(header.integer()?).map_err(|_| ber::Error("The SNMP message has an invalid size."))?;
        let flags = match header.octets()? {
            [f] => *f,
            _ => return Err(ber::Error("The SNMP message has invalid flags.")),
        };
        if header.integer()? != 3 {
            return Err(ber::Error("The SNMP message uses a security model other than USM."));
        }
        header.finish()?;
        let mut params = r.nested(ber::OCTET_STRING)?;
        let mut usm = params.nested(ber::SEQUENCE)?;
        params.finish()?;
        let engine_id = usm.octets()?.to_vec();
        let engine_boots = usm.integer()?;
        let engine_time = usm.integer()?;
        let user_name = usm.octets()?.to_vec();
        let (tag, auth, auth_offset) = usm.tlv()?;
        if tag != ber::OCTET_STRING {
            return Err(ber::Error("The SNMP message has an unexpected field."));
        }
        let priv_params = usm.octets()?.to_vec();
        usm.finish()?;
        let data = match r.peek_tag()? {
            ber::OCTET_STRING => ScopedData::Encrypted(r.octets()?.to_vec()),
            _ => {
                let mut scoped = r.nested(ber::SEQUENCE)?;
                let context_engine_id = scoped.octets()?.to_vec();
                let context_name = scoped.octets()?.to_vec();
                let pdu = Pdu::read(&mut scoped)?;
                scoped.finish()?;
                ScopedData::Plain { context_engine_id, context_name, pdu }
            }
        };
        r.finish()?;
        let usm = UsmParams { engine_id, engine_boots, engine_time, user_name, auth_params: auth.to_vec(), priv_params };
        Ok((V3Message { msg_id, max_size, flags, usm, data }, AuthSlot { offset: auth_offset, len: auth.len() }))
    }
}

/// The version of an incoming message, read without decoding the rest.
pub fn version_of(bytes: &[u8]) -> ber::Result<Version> {
    let mut outer = Reader::new(bytes)?;
    let mut r = outer.nested(ber::SEQUENCE)?;
    Version::from_wire(r.integer()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sys(n: u32) -> Vec<u32> {
        vec![1, 3, 6, 1, 2, 1, 1, n, 0]
    }

    fn response(varbinds: Vec<VarBind>) -> Pdu {
        Pdu { kind: Kind::Response, request_id: 77, error_status: 0, error_index: 0, varbinds }
    }

    #[test]
    fn a_v2c_get_encodes_like_net_snmp() {
        // `snmpget -v2c -c public host 1.3.6.1.2.1.1.5.0` with request-id 1.
        let get = CommunityMessage { version: Version::V2c, community: b"public".to_vec(), pdu: Pdu::request(Kind::Get, 1, vec![sys(5)]) };
        let expected = [
            0x30, 0x26, 0x02, 0x01, 0x01, 0x04, 0x06, b'p', b'u', b'b', b'l', b'i', b'c', 0xa0, 0x19, 0x02, 0x01, 0x01, 0x02, 0x01, 0x00,
            0x02, 0x01, 0x00, 0x30, 0x0e, 0x30, 0x0c, 0x06, 0x08, 0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x05, 0x00, 0x05, 0x00,
        ];
        assert_eq!(get.encode(), expected);
        assert_eq!(CommunityMessage::decode(&expected).unwrap(), get);
    }

    #[test]
    fn every_value_type_round_trips_and_reaches_json() {
        let values = vec![
            Value::Integer(-5),
            Value::String(b"core-switch".to_vec()),
            Value::String(vec![0x00, 0x1b, 0x21, 0xff]),
            Value::Oid(vec![1, 3, 6, 1, 4, 1, 8072, 3, 2, 10]),
            Value::IpAddress([192, 168, 1, 2]),
            Value::Counter32(u32::MAX),
            Value::Gauge32(1_000_000_000),
            Value::TimeTicks(8_640_000),
            Value::Opaque(vec![0x9f, 0x78, 0x04, 0x3f, 0x80, 0, 0]),
            Value::Counter64(u64::MAX),
            Value::NoSuchObject,
            Value::NoSuchInstance,
            Value::EndOfMibView,
        ];
        let pdu = response(values.iter().enumerate().map(|(i, v)| VarBind { oid: sys(i as u32 + 1), value: v.clone() }).collect());
        let msg = CommunityMessage { version: Version::V2c, community: b"c".to_vec(), pdu };
        assert_eq!(CommunityMessage::decode(&msg.encode()).unwrap(), msg);
        assert_eq!(values[1].to_json(), json!({"type": "string", "value": "core-switch", "hex": "636f72652d737769746368"}));
        assert_eq!(values[2].to_json()["value"], json!(null), "binary strings have only hex");
        assert_eq!(values[4].to_json()["value"], "192.168.1.2");
        assert_eq!(values[9].to_json(), json!({"type": "counter64", "value": "18446744073709551615"}));
        assert_eq!(values[12].to_json()["type"], "endOfMibView");
    }

    #[test]
    fn writes_traps_and_informs_are_refused() {
        let get = CommunityMessage { version: Version::V2c, community: b"private".to_vec(), pdu: Pdu::request(Kind::Get, 9, vec![sys(5)]) };
        for tag in [0xa3u8, 0xa4, 0xa6, 0xa7] {
            let mut bytes = get.encode();
            let at = bytes.iter().position(|b| *b == GET).unwrap();
            bytes[at] = tag;
            assert_eq!(CommunityMessage::decode(&bytes).unwrap_err().0, "The SNMP message is not a read or a response.", "tag {tag:#x}");
        }
    }

    #[test]
    fn getbulk_carries_its_counts_in_the_error_fields() {
        let bulk = Pdu::request(Kind::GetBulk { non_repeaters: 1, max_repetitions: 25 }, 3, vec![sys(3), vec![1, 3, 6, 1, 2, 1, 31, 1, 1, 1, 6]]);
        let msg = CommunityMessage { version: Version::V2c, community: b"public".to_vec(), pdu: bulk };
        let back = CommunityMessage::decode(&msg.encode()).unwrap();
        assert_eq!(back.pdu.kind, Kind::GetBulk { non_repeaters: 1, max_repetitions: 25 });
    }

    #[test]
    fn truncated_or_padded_messages_are_errors() {
        let msg = CommunityMessage { version: Version::V1, community: b"public".to_vec(), pdu: response(vec![VarBind { oid: sys(5), value: Value::String(b"x".to_vec()) }]) };
        let bytes = msg.encode();
        for cut in 0..bytes.len() {
            assert!(CommunityMessage::decode(&bytes[..cut]).is_err(), "cut at {cut}");
        }
        let mut padded = bytes.clone();
        padded.push(0);
        assert!(CommunityMessage::decode(&padded).is_err(), "trailing bytes");
        let mut v9 = bytes;
        v9[4] = 9;
        assert!(CommunityMessage::decode(&v9).is_err(), "unknown version");
    }

    #[test]
    fn a_v3_message_round_trips_and_reports_its_auth_slot() {
        let msg = V3Message {
            msg_id: 1234,
            max_size: 65_507,
            flags: FLAG_AUTH | FLAG_REPORTABLE,
            usm: UsmParams {
                engine_id: vec![0x80, 0x00, 0x1f, 0x88, 0x80, 1, 2, 3, 4],
                engine_boots: 3,
                engine_time: 12_345,
                user_name: b"dl-authnopriv".to_vec(),
                auth_params: vec![0; 12],
                priv_params: vec![],
            },
            data: ScopedData::Plain { context_engine_id: vec![0x80, 0x00, 0x1f, 0x88, 0x80, 1, 2, 3, 4], context_name: vec![], pdu: Pdu::request(Kind::Get, 5, vec![sys(5)]) },
        };
        let (bytes, slot) = msg.encode();
        assert_eq!(slot.len, 12);
        assert_eq!(&bytes[slot.offset..slot.offset + 12], [0u8; 12]);
        let (back, back_slot) = V3Message::decode(&bytes).unwrap();
        assert_eq!(back, msg);
        assert_eq!(back_slot, slot);
        assert_eq!(version_of(&bytes).unwrap(), Version::V3);
        let mut encrypted = msg.clone();
        encrypted.flags |= FLAG_PRIV;
        encrypted.usm.priv_params = vec![0, 0, 0, 3, 0, 0, 0, 1];
        encrypted.data = ScopedData::Encrypted(vec![0xab; 48]);
        assert_eq!(V3Message::decode(&encrypted.encode().0).unwrap().0, encrypted);
        for cut in 0..bytes.len() {
            assert!(V3Message::decode(&bytes[..cut]).is_err(), "cut at {cut}");
        }
    }
}
