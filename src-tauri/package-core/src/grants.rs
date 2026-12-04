//! Everything a package may do, as a set, so an update can list what it adds.
//!
//! The install sheet shows a package's grants in plain language. When a newer version
//! replaces an installed one, `added_grants` names each grant the installed version
//! didn't have, and the Marketplace holds back an automatic update that adds any.
use crate::manifest::Manifest;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// One thing a package may do. `kind` is one of `connections`, `auth`, `connectionType`,
/// `data`, `action`, `connector`, `host`, `command`, `collector`, `image`, `media`,
/// `stream`, `snmp` (an OID subtree), `discover` (a Bonjour service and port), `link` or
/// `permission`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Grant {
    pub kind: String,
    pub value: String,
}

fn grant(kind: &'static str, value: impl Into<String>) -> Grant {
    Grant { kind: kind.into(), value: value.into() }
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_value(value).map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned)).unwrap_or_default()
}

/// Every grant a manifest declares.
pub fn grants(manifest: &Manifest) -> BTreeSet<Grant> {
    let mut out = BTreeSet::new();
    if let Some(sources) = &manifest.sources {
        out.insert(grant("connections", sources.max.to_string()));
        out.insert(grant("auth", json(&sources.auth)));
        for kind in &sources.types {
            out.insert(grant("connectionType", kind.id.clone()));
            if let Some(auth) = &kind.auth {
                out.insert(grant("auth", format!("{}: {}", kind.id, json(auth))));
            }
        }
    }
    for poll in &manifest.data {
        out.insert(grant("data", poll.path.clone()));
    }
    for action in &manifest.actions {
        out.insert(grant("action", format!("{} {}", json(&action.method), action.path)));
    }
    if let Some(connector) = &manifest.connector {
        out.insert(grant("connector", ""));
        for host in &connector.hosts {
            out.insert(grant("host", host.clone()));
        }
        for command in &connector.commands {
            out.insert(grant("command", command.clone()));
        }
    }
    if let Some(collector) = &manifest.collector {
        out.insert(grant("collector", ""));
        for command in &collector.commands {
            out.insert(grant("command", command.clone()));
        }
    }
    for pattern in &manifest.images {
        out.insert(grant("image", pattern.clone()));
    }
    for pattern in &manifest.media {
        out.insert(grant("media", pattern.clone()));
    }
    for stream in &manifest.streams {
        // A WebSocket keeps its original form, so existing grants still match.
        let transport = if stream.transport == crate::manifest::Transport::Http { " (http)" } else { "" };
        out.insert(grant("stream", format!("{} {}{transport}", stream.id, stream.path)));
    }
    if let Some(discover) = &manifest.discover {
        let schemes: Vec<_> = discover.schemes.iter().map(json).collect();
        out.insert(grant("discover", format!("{}:{} ({})", discover.bonjour, discover.port, schemes.join(", "))));
    }
    for service in &manifest.music_services {
        out.insert(grant("musicService", format!("{} {} {}", service.id, service.name, service.endpoint)));
    }
    for subtree in manifest.snmp.iter().flat_map(|s| &s.oids) {
        out.insert(grant("snmp", subtree.clone()));
    }
    for link in &manifest.links {
        out.insert(grant("link", link.clone()));
    }
    for permission in &manifest.permissions {
        out.insert(grant("permission", json(permission)));
    }
    out
}

/// The grants `new` declares that `old` didn't, in a stable order.
pub fn added_grants(old: &Manifest, new: &Manifest) -> Vec<Grant> {
    let before = grants(old);
    grants(new).into_iter().filter(|g| !before.contains(g)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{validate, Origin};
    use serde_json::json;

    fn manifest(extra: serde_json::Value) -> Manifest {
        let mut raw = json!({"apiVersion": 2, "id": "plugin.grants", "title": "Grants", "icon": "i.svg", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "auth": {"header": "X-Api-Key"}, "test": ["api/status"]},
            "data": [{"id": "status", "path": "api/status", "every": 10}]});
        for (key, value) in extra.as_object().unwrap() {
            raw[key] = value.clone();
        }
        validate(&raw, Origin::Installed).unwrap()
    }

    #[test]
    fn an_unchanged_package_adds_nothing() {
        let m = manifest(json!({}));
        assert!(added_grants(&m, &m).is_empty());
        let kinds: Vec<_> = grants(&m).into_iter().map(|g| g.kind).collect();
        assert_eq!(kinds, ["auth", "connections", "data"]);
    }

    #[test]
    fn pairing_with_a_lutron_bridge_is_a_grant() {
        let old = manifest(json!({}));
        let new = validate(&json!({"apiVersion": 2, "id": "plugin.grants", "title": "Grants", "icon": "i.svg", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "auth": "lutron-leap"}, "connector": {"entry": "connector.js"}}), Origin::Installed).unwrap();
        let added: Vec<_> = added_grants(&old, &new).into_iter().map(|g| format!("{}={}", g.kind, g.value)).collect();
        assert!(added.contains(&"auth=lutron-leap".to_string()), "{added:?}");
    }

    #[test]
    fn every_kind_of_new_grant_is_named() {
        let old = manifest(json!({}));
        let new = manifest(json!({
            "sources": {"min": 1, "max": 2, "auth": "bearer", "test": ["api/status"],
                        "types": [{"id": "nzbget", "label": "NZBGet", "auth": "basic"}]},
            "actions": [{"id": "pause", "method": "POST", "path": "api/pause"}],
            "connector": {"entry": "connector.js", "hosts": ["https://api.example.com"], "commands": ["search"]},
            "images": ["api/cover/*.jpg"],
            "media": ["api/clips/*.mp4"],
            "streams": [{"id": "live", "path": "api/ws"}, {"id": "tv", "path": "proxy/{channel}", "transport": "http"}],
            "links": ["https://github.com", "connection"],
            "permissions": ["images", "media", "stream", "keyboard", "links"]
        }));
        let added: Vec<_> = added_grants(&old, &new).into_iter().map(|g| format!("{}={}", g.kind, g.value)).collect();
        for expected in [
            "connections=2", "auth=bearer", "connectionType=nzbget", "auth=nzbget: basic", "action=POST api/pause",
            "connector=", "host=https://api.example.com", "command=search", "image=api/cover/*.jpg", "media=api/clips/*.mp4",
            "stream=live api/ws", "stream=tv proxy/{channel} (http)", "permission=images", "permission=media", "permission=stream", "permission=keyboard",
            "link=https://github.com", "link=connection", "permission=links",
        ] {
            assert!(added.contains(&expected.to_string()), "{expected} missing from {added:?}");
        }
        assert!(!added.iter().any(|g| g.starts_with("data=")), "the unchanged route isn't new");
    }

    #[test]
    fn discovering_devices_is_a_grant_naming_the_service_and_port() {
        let discover = |port: u16| validate(&json!({"apiVersion": 2, "id": "plugin.sonos", "title": "Sonos", "icon": "i.svg", "view": {"entry": "index.html"},
            "discover": {"bonjour": "_sonos._tcp", "port": port, "schemes": ["http", "ws"], "household": "hhid"},
            "connector": {"entry": "connector.js"}}), Origin::Installed).unwrap();
        let old = manifest(json!({}));
        let added: Vec<_> = added_grants(&old, &discover(1400)).into_iter().map(|g| format!("{}={}", g.kind, g.value)).collect();
        assert!(added.contains(&"discover=_sonos._tcp:1400 (http, ws)".to_string()), "{added:?}");
        let moved: Vec<_> = added_grants(&discover(1400), &discover(1443)).into_iter().map(|g| g.value).collect();
        assert_eq!(moved, ["_sonos._tcp:1443 (http, ws)"], "a new port is a new grant");
    }

    #[test]
    fn each_new_snmp_subtree_is_a_grant() {
        let snmp = |oids: serde_json::Value| validate(&json!({"apiVersion": 2, "id": "plugin.snmp", "title": "SNMP", "icon": "i.svg", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "protocol": "snmp", "auth": "snmp-community"}, "snmp": {"oids": oids},
            "connector": {"entry": "connector.js"}, "permissions": ["snmp"]}), Origin::Installed).unwrap();
        let (old, new) = (snmp(json!(["1.3.6.1.2.1.1"])), snmp(json!(["1.3.6.1.2.1.1", "1.3.6.1.2.1.25.3.3"])));
        let added: Vec<_> = added_grants(&old, &new).into_iter().map(|g| format!("{}={}", g.kind, g.value)).collect();
        assert_eq!(added, ["snmp=1.3.6.1.2.1.25.3.3"]);
        assert!(grants(&old).contains(&Grant { kind: "permission".into(), value: "snmp".into() }));
        assert!(added_grants(&new, &old).iter().all(|g| g.kind == "auth" || g.kind == "connections"),
            "a removed grant is never listed as new");
    }
}
