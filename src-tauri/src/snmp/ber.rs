//! The slice of ASN.1 BER that SNMP uses (X.690 definite-length encoding only).
//!
//! The decoder treats every byte as hostile: lengths may not exceed what is left,
//! nesting stops at `MAX_DEPTH`, integers and OIDs have fixed bounds, and every error is
//! a value, never a panic.

/// The largest message Dashledge sends or reads: the biggest UDP payload over IPv4.
pub const MAX_MESSAGE: usize = 65_507;
/// How deep constructed values may nest. An SNMPv3 response nests six levels.
pub const MAX_DEPTH: usize = 8;
/// The most arcs an OID may have (RFC 2578 §3.5).
pub const MAX_ARCS: usize = 128;

pub const INTEGER: u8 = 0x02;
pub const OCTET_STRING: u8 = 0x04;
pub const NULL: u8 = 0x05;
pub const OID: u8 = 0x06;
pub const SEQUENCE: u8 = 0x30;
pub const IP_ADDRESS: u8 = 0x40;
pub const COUNTER32: u8 = 0x41;
pub const GAUGE32: u8 = 0x42;
pub const TIMETICKS: u8 = 0x43;
pub const OPAQUE: u8 = 0x44;
pub const COUNTER64: u8 = 0x46;
pub const NO_SUCH_OBJECT: u8 = 0x80;
pub const NO_SUCH_INSTANCE: u8 = 0x81;
pub const END_OF_MIB_VIEW: u8 = 0x82;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(pub &'static str);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn bad<T>(why: &'static str) -> Result<T> {
    Err(Error(why))
}

/// Reads TLVs from a byte slice.
pub struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
    /// Where `bytes` starts within the whole message, for reporting offsets.
    base: usize,
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Result<Self> {
        if bytes.len() > MAX_MESSAGE {
            return bad("The SNMP message is too large.");
        }
        Ok(Reader { bytes, pos: 0, depth: 0, base: 0 })
    }

    pub fn is_empty(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    /// The offset of the next byte within the whole message.
    pub fn offset(&self) -> usize {
        self.base + self.pos
    }

    pub fn peek_tag(&self) -> Result<u8> {
        self.bytes.get(self.pos).copied().ok_or(Error("The SNMP message ended early."))
    }

    /// Reads one TLV and returns its tag, its content and the content's offset in the
    /// whole message.
    pub fn tlv(&mut self) -> Result<(u8, &'a [u8], usize)> {
        let tag = self.peek_tag()?;
        if tag & 0x1f == 0x1f {
            return bad("The SNMP message uses a multi-byte tag.");
        }
        let mut at = self.pos + 1;
        let first = *self.bytes.get(at).ok_or(Error("The SNMP message ended early."))?;
        at += 1;
        let len = if first < 0x80 {
            first as usize
        } else {
            let count = (first & 0x7f) as usize;
            if count == 0 {
                return bad("The SNMP message uses an indefinite length.");
            }
            if count > 3 {
                return bad("The SNMP message declares an impossible length.");
            }
            let digits = self.bytes.get(at..at + count).ok_or(Error("The SNMP message ended early."))?;
            at += count;
            digits.iter().fold(0usize, |n, d| (n << 8) | *d as usize)
        };
        let end = at.checked_add(len).filter(|e| *e <= self.bytes.len()).ok_or(Error("The SNMP message ended early."))?;
        let content = &self.bytes[at..end];
        let offset = self.base + at;
        self.pos = end;
        Ok((tag, content, offset))
    }

    /// Reads a TLV that must have `tag`.
    pub fn expect(&mut self, tag: u8) -> Result<&'a [u8]> {
        let (got, content, _) = self.tlv()?;
        if got != tag {
            return bad("The SNMP message has an unexpected field.");
        }
        Ok(content)
    }

    /// Reads a constructed value and returns a reader over its content.
    pub fn nested(&mut self, tag: u8) -> Result<Reader<'a>> {
        if self.depth + 1 > MAX_DEPTH {
            return bad("The SNMP message nests too deeply.");
        }
        let (got, content, offset) = self.tlv()?;
        if got != tag {
            return bad("The SNMP message has an unexpected field.");
        }
        Ok(Reader { bytes: content, pos: 0, depth: self.depth + 1, base: offset })
    }

    /// Reads any constructed value, returning its tag and a reader over its content.
    pub fn nested_any(&mut self) -> Result<(u8, Reader<'a>)> {
        if self.depth + 1 > MAX_DEPTH {
            return bad("The SNMP message nests too deeply.");
        }
        let (tag, content, offset) = self.tlv()?;
        if tag & 0x20 == 0 {
            return bad("The SNMP message has an unexpected field.");
        }
        Ok((tag, Reader { bytes: content, pos: 0, depth: self.depth + 1, base: offset }))
    }

    pub fn integer(&mut self) -> Result<i64> {
        decode_integer(self.expect(INTEGER)?)
    }

    pub fn octets(&mut self) -> Result<&'a [u8]> {
        self.expect(OCTET_STRING)
    }

    pub fn oid(&mut self) -> Result<Vec<u32>> {
        decode_oid(self.expect(OID)?)
    }

    /// Fails unless every byte was read.
    pub fn finish(&self) -> Result<()> {
        if self.is_empty() { Ok(()) } else { bad("The SNMP message has trailing bytes.") }
    }
}

pub fn decode_integer(content: &[u8]) -> Result<i64> {
    if content.is_empty() || content.len() > 8 {
        return bad("The SNMP message has an integer of the wrong size.");
    }
    let mut n: i64 = if content[0] & 0x80 != 0 { -1 } else { 0 };
    for b in content {
        n = (n << 8) | *b as i64;
    }
    Ok(n)
}

/// An unsigned application type (Counter32, Gauge32, TimeTicks, Counter64) of at most
/// `bits` bits. Some agents leave out the leading zero byte, so a set high bit is read
/// as part of the value, not as a sign.
pub fn decode_unsigned(content: &[u8], bits: u32) -> Result<u64> {
    let max = (bits / 8) as usize;
    let digits = match content {
        [] => return bad("The SNMP message has an empty number."),
        [0, rest @ ..] if content.len() == max + 1 => rest,
        _ if content.len() > max => return bad("The SNMP message has a number that is too large."),
        _ => content,
    };
    Ok(digits.iter().fold(0u64, |n, b| (n << 8) | *b as u64))
}

pub fn decode_oid(content: &[u8]) -> Result<Vec<u32>> {
    if content.is_empty() {
        return bad("The SNMP message has an empty OID.");
    }
    let mut arcs = Vec::new();
    let mut value: u64 = 0;
    let mut started = false;
    for (i, b) in content.iter().enumerate() {
        if !started && *b == 0x80 {
            return bad("The SNMP message has a padded OID arc.");
        }
        started = true;
        value = (value << 7) | (*b & 0x7f) as u64;
        if value > u32::MAX as u64 + 80 {
            return bad("The SNMP message has an OID arc that is too large.");
        }
        if b & 0x80 == 0 {
            if arcs.is_empty() {
                let first = (value / 40).min(2);
                arcs.push(first as u32);
                let second = value - first * 40;
                arcs.push(u32::try_from(second).map_err(|_| Error("The SNMP message has an OID arc that is too large."))?);
            } else {
                arcs.push(value as u32);
            }
            if arcs.len() > MAX_ARCS {
                return bad("The SNMP message has an OID with too many arcs.");
            }
            value = 0;
            started = false;
        } else if i == content.len() - 1 {
            return bad("The SNMP message has a cut-off OID.");
        }
    }
    if arcs[0] < 2 && arcs[1] >= 40 {
        return bad("The SNMP message has an invalid OID.");
    }
    Ok(arcs)
}

/// Builds definite-length BER.
#[derive(Default)]
pub struct Writer {
    pub bytes: Vec<u8>,
}

impl Writer {
    pub fn new() -> Self {
        Writer::default()
    }

    fn length(&mut self, len: usize) {
        if len < 0x80 {
            self.bytes.push(len as u8);
        } else if len <= 0xff {
            self.bytes.extend([0x81, len as u8]);
        } else if len <= 0xffff {
            self.bytes.extend([0x82, (len >> 8) as u8, len as u8]);
        } else {
            self.bytes.extend([0x83, (len >> 16) as u8, (len >> 8) as u8, len as u8]);
        }
    }

    /// Writes one TLV. Returns the offset of its content.
    pub fn raw(&mut self, tag: u8, content: &[u8]) -> usize {
        self.bytes.push(tag);
        self.length(content.len());
        let at = self.bytes.len();
        self.bytes.extend_from_slice(content);
        at
    }

    /// Writes a constructed value whose content `build` writes. Returns the offset of
    /// the content and, from `build`, any offsets it reports relative to that content.
    pub fn nested<T>(&mut self, tag: u8, build: impl FnOnce(&mut Writer) -> T) -> (usize, T) {
        let mut inner = Writer::new();
        let out = build(&mut inner);
        (self.raw(tag, &inner.bytes), out)
    }

    pub fn integer(&mut self, n: i64) {
        let bytes = n.to_be_bytes();
        let mut start = 0;
        while start < 7 && ((bytes[start] == 0 && bytes[start + 1] & 0x80 == 0) || (bytes[start] == 0xff && bytes[start + 1] & 0x80 != 0)) {
            start += 1;
        }
        self.raw(INTEGER, &bytes[start..]);
    }

    pub fn unsigned(&mut self, tag: u8, n: u64) {
        let bytes = n.to_be_bytes();
        let start = bytes.iter().position(|b| *b != 0).unwrap_or(7);
        let mut content = Vec::with_capacity(9);
        if bytes[start] & 0x80 != 0 {
            content.push(0);
        }
        content.extend_from_slice(&bytes[start..]);
        self.raw(tag, &content);
    }

    pub fn octets(&mut self, bytes: &[u8]) -> usize {
        self.raw(OCTET_STRING, bytes)
    }

    pub fn null(&mut self, tag: u8) {
        self.raw(tag, &[]);
    }

    pub fn oid(&mut self, arcs: &[u32]) {
        let mut content = Vec::new();
        let mut push = |mut v: u64| {
            let mut tmp = [0u8; 10];
            let mut i = tmp.len();
            loop {
                i -= 1;
                tmp[i] = (v & 0x7f) as u8 | if i == tmp.len() - 1 { 0 } else { 0x80 };
                v >>= 7;
                if v == 0 {
                    break;
                }
            }
            content.extend_from_slice(&tmp[i..]);
        };
        push(arcs[0] as u64 * 40 + arcs.get(1).copied().unwrap_or(0) as u64);
        for arc in arcs.iter().skip(2) {
            push(*arc as u64);
        }
        self.raw(OID, &content);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_integer(n: i64) -> i64 {
        let mut w = Writer::new();
        w.integer(n);
        Reader::new(&w.bytes).unwrap().integer().unwrap()
    }

    #[test]
    fn integers_round_trip_in_minimal_two_s_complement() {
        for n in [0, 1, 127, 128, 255, 256, -1, -128, -129, i32::MAX as i64, i32::MIN as i64, i64::MAX, i64::MIN] {
            assert_eq!(round_integer(n), n);
        }
        let mut w = Writer::new();
        w.integer(128);
        assert_eq!(w.bytes, [0x02, 0x02, 0x00, 0x80]);
        let mut w = Writer::new();
        w.integer(-129);
        assert_eq!(w.bytes, [0x02, 0x02, 0xff, 0x7f]);
        assert!(decode_integer(&[]).is_err() && decode_integer(&[1; 9]).is_err());
    }

    #[test]
    fn unsigned_numbers_accept_a_missing_leading_zero() {
        assert_eq!(decode_unsigned(&[0x00, 0xff, 0xff, 0xff, 0xff], 32).unwrap(), u32::MAX as u64);
        assert_eq!(decode_unsigned(&[0xff, 0xff, 0xff, 0xff], 32).unwrap(), u32::MAX as u64, "no leading zero");
        assert!(decode_unsigned(&[0x01, 0, 0, 0, 0], 32).is_err(), "33 bits");
        assert_eq!(decode_unsigned(&[0x00, 0xff, 0, 0, 0, 0, 0, 0, 1], 64).unwrap(), 0xff00_0000_0000_0001);
        let mut w = Writer::new();
        w.unsigned(COUNTER64, u64::MAX);
        assert_eq!(w.bytes.len(), 2 + 9);
    }

    #[test]
    fn oids_round_trip_and_bad_encodings_are_refused() {
        for oid in [vec![1, 3, 6, 1, 2, 1, 1, 5, 0], vec![1, 3, 6, 1, 4, 1, 2021, 11, 9, 0], vec![2, 999, u32::MAX], vec![0, 0]] {
            let mut w = Writer::new();
            w.oid(&oid);
            assert_eq!(Reader::new(&w.bytes).unwrap().oid().unwrap(), oid);
        }
        let mut w = Writer::new();
        w.oid(&[1, 3, 6, 1, 2, 1]);
        assert_eq!(w.bytes, [0x06, 0x05, 0x2b, 0x06, 0x01, 0x02, 0x01]);
        assert!(decode_oid(&[]).is_err());
        assert!(decode_oid(&[0x2b, 0x86]).is_err(), "cut off");
        assert!(decode_oid(&[0x2b, 0x80, 0x01]).is_err(), "padded arc");
        assert!(decode_oid(&[0x2b, 0x9f, 0xff, 0xff, 0xff, 0xff, 0x7f]).is_err(), "arc beyond u32");
        let long: Vec<u8> = std::iter::once(0x2b).chain(std::iter::repeat_n(1, MAX_ARCS)).collect();
        assert!(decode_oid(&long).is_err(), "too many arcs");
    }

    #[test]
    fn lengths_are_definite_bounded_and_inside_the_message() {
        let mut w = Writer::new();
        w.octets(&[7u8; 300]);
        assert_eq!(&w.bytes[..4], [0x04, 0x82, 0x01, 0x2c]);
        assert_eq!(Reader::new(&w.bytes).unwrap().octets().unwrap().len(), 300);
        for hostile in [
            &[0x04, 0x05, 1, 2][..],               // longer than the message
            &[0x30, 0x80, 0x00, 0x00][..],         // indefinite length
            &[0x04, 0x84, 0xff, 0xff, 0xff, 0xff][..], // four length bytes
            &[0x1f, 0x01, 0x00][..],               // multi-byte tag
            &[0x04][..],
            &[][..],
        ] {
            assert!(Reader::new(hostile).unwrap().tlv().is_err(), "{hostile:?}");
        }
        assert!(Reader::new(&vec![0u8; MAX_MESSAGE + 1]).is_err());
    }

    #[test]
    fn nesting_stops_at_the_depth_limit() {
        let mut bytes = vec![0x05, 0x00];
        for _ in 0..=MAX_DEPTH {
            let mut w = Writer::new();
            w.raw(SEQUENCE, &bytes);
            bytes = w.bytes;
        }
        let mut reader = Reader::new(&bytes).unwrap();
        let mut result = Ok(());
        for _ in 0..=MAX_DEPTH {
            match reader.nested(SEQUENCE) {
                Ok(inner) => reader = inner,
                Err(e) => {
                    result = Err(e);
                    break;
                }
            }
        }
        assert_eq!(result.unwrap_err().0, "The SNMP message nests too deeply.");
    }

    #[test]
    fn random_bytes_never_panic() {
        // A small deterministic generator, so the test needs no crate and repeats exactly.
        let mut seed: u64 = 0x5eed;
        for _ in 0..20_000 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let len = (seed % 64) as usize;
            let bytes: Vec<u8> = (0..len).map(|i| (seed >> (i % 8 * 8)) as u8 ^ i as u8).collect();
            let mut r = Reader::new(&bytes).unwrap();
            while let Ok((tag, content, _)) = r.tlv() {
                let _ = (decode_integer(content), decode_oid(content), decode_unsigned(content, 64), tag);
            }
        }
    }
}
