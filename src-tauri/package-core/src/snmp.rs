//! SNMP object identifiers as a package declares and asks for them.
//!
//! A package lists the OID subtrees its connector may read in `snmp.oids`. Dashledge
//! refuses every request for an OID outside them, the way `images` patterns gate image
//! routes. Only dotted-decimal OIDs are accepted (`1.3.6.1.2.1.1`), never MIB names.

/// The most subtrees a package may declare.
pub const MAX_SUBTREES: usize = 32;
/// The fewest arcs a declared subtree has, so a package can't ask for everything under
/// `1.3.6`. `1.3.6.1.2.1` (MIB-2) is the shortest standard prefix packages need.
pub const MIN_SUBTREE_ARCS: usize = 6;
/// The most arcs an OID may have (RFC 2578 §3.5).
pub const MAX_ARCS: usize = 128;

/// Parses a dotted-decimal OID: at least two arcs, a first arc of 0–2, a second arc
/// below 40 under 0 and 1, every arc a u32 without leading zeros.
pub fn parse(oid: &str) -> Option<Vec<u32>> {
    if oid.is_empty() || oid.len() > 4 * MAX_ARCS {
        return None;
    }
    let arcs: Vec<u32> = oid
        .split('.')
        .map(|arc| {
            let digits = !arc.is_empty() && arc.len() <= 10 && arc.bytes().all(|b| b.is_ascii_digit());
            if !digits || (arc.len() > 1 && arc.starts_with('0')) {
                return None;
            }
            arc.parse().ok()
        })
        .collect::<Option<_>>()?;
    let ok = arcs.len() >= 2 && arcs.len() <= MAX_ARCS && arcs[0] <= 2 && (arcs[0] == 2 || arcs[1] < 40);
    ok.then_some(arcs)
}

/// The dotted form of parsed arcs.
pub fn format(arcs: &[u32]) -> String {
    arcs.iter().map(u32::to_string).collect::<Vec<_>>().join(".")
}

/// Whether `oid` is the subtree itself or lies beneath it, arc by arc
/// (`1.3.6.1.2.1.10` is not under `1.3.6.1.2.1.1`).
pub fn within(subtree: &[u32], oid: &[u32]) -> bool {
    oid.len() >= subtree.len() && oid[..subtree.len()] == *subtree
}

/// Whether `oid` lies under any declared subtree. Undeclared or unparsable subtrees
/// never match.
pub fn allowed(subtrees: &[String], oid: &[u32]) -> bool {
    subtrees.iter().filter_map(|s| parse(s)).any(|s| within(&s, oid))
}

/// Checks a manifest's `snmp.oids`.
pub fn check_subtrees(subtrees: &[String]) -> Result<(), String> {
    if subtrees.is_empty() || subtrees.len() > MAX_SUBTREES {
        return Err(format!("snmp.oids lists 1–{MAX_SUBTREES} OID subtrees."));
    }
    let mut seen = Vec::new();
    for subtree in subtrees {
        let Some(arcs) = parse(subtree) else {
            return Err(format!("SNMP subtree “{subtree}” must be a dotted OID such as 1.3.6.1.2.1.1."));
        };
        if arcs.len() < MIN_SUBTREE_ARCS {
            return Err(format!("SNMP subtree “{subtree}” is too broad: give at least {MIN_SUBTREE_ARCS} arcs, such as 1.3.6.1.2.1.1."));
        }
        if seen.contains(&arcs) {
            return Err(format!("SNMP subtree “{subtree}” is declared twice."));
        }
        seen.push(arcs);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oids_are_dotted_decimal_only() {
        assert_eq!(parse("1.3.6.1.2.1.1.5.0"), Some(vec![1, 3, 6, 1, 2, 1, 1, 5, 0]));
        assert_eq!(parse("2.999.4294967295"), Some(vec![2, 999, u32::MAX]));
        for bad in ["", "1", ".1.3.6", "1.3.6.", "1..3", "1.3.06", "3.1", "1.40", "1.3.6.4294967296", "iso.3.6", "1.3.6.1 ", "-1.3", "1.3.+6"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
        assert_eq!(parse(&vec!["1"; MAX_ARCS + 1].join(".")), None, "too many arcs");
        assert_eq!(format(&[1, 3, 6, 1]), "1.3.6.1");
    }

    #[test]
    fn subtrees_match_whole_arcs() {
        let system = parse("1.3.6.1.2.1.1").unwrap();
        assert!(within(&system, &parse("1.3.6.1.2.1.1").unwrap()));
        assert!(within(&system, &parse("1.3.6.1.2.1.1.5.0").unwrap()));
        assert!(!within(&system, &parse("1.3.6.1.2.1.10.7").unwrap()), "a longer arc is a sibling, not a child");
        assert!(!within(&system, &parse("1.3.6.1.2.1").unwrap()), "a parent is outside");
        let declared = vec!["1.3.6.1.2.1.1".to_string(), "1.3.6.1.2.1.31.1.1".to_string()];
        assert!(allowed(&declared, &parse("1.3.6.1.2.1.31.1.1.1.6.3").unwrap()));
        assert!(!allowed(&declared, &parse("1.3.6.1.6.3.15.1.1").unwrap()));
    }

    #[test]
    fn declared_subtrees_are_bounded_and_specific() {
        assert!(check_subtrees(&["1.3.6.1.2.1.1".into(), "1.3.6.1.2.1.2.2".into()]).is_ok());
        assert!(check_subtrees(&[]).is_err());
        assert!(check_subtrees(&["1.3.6.1.2".into()]).unwrap_err().contains("too broad"));
        assert!(check_subtrees(&["1.3.6.1.2.1.1".into(), "1.3.6.1.2.1.1".into()]).unwrap_err().contains("twice"));
        assert!(check_subtrees(&["system".into()]).unwrap_err().contains("dotted"));
        let many: Vec<String> = (0..=MAX_SUBTREES).map(|i| format!("1.3.6.1.4.1.{i}")).collect();
        assert!(check_subtrees(&many).is_err());
    }
}
