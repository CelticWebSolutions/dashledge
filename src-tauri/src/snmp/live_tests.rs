//! Checks against a real SNMP agent, such as net-snmp's `snmpd` on a Linux machine set
//! up by `scripts/dev/snmp-target.sh`. Ignored by default; run with:
//!
//! ```sh
//! DASHLEDGE_SNMP_TEST_HOST=192.168.1.212 \
//! DASHLEDGE_SNMP_TEST_ENV=~/.config/dashledge-snmp-test/192.168.1.212.env \
//!   cargo test --manifest-path src-tauri/Cargo.toml snmp_live -- --ignored --nocapture
//! ```
//!
//! The env file holds `KEY=value` lines the script writes: `COMMUNITY`, and for each
//! SNMPv3 user `<USER>_AUTH`, `<USER>_PRIV` (passphrases) and `<USER>_PROTO`
//! (`level auth-protocol priv-protocol`), plus `REF_SYSNAME`, `REF_SYSDESCR` and
//! `REF_SYSOBJECTID`, which the agent's own `snmpget` reported. Users without lines
//! are skipped.

use super::client::{Agent, Op, Options, Security};
use super::pdu::Value;
use super::usm::{Credentials, User};
use std::collections::HashMap;
use zeroize::Zeroizing;

fn env_file() -> Option<(String, HashMap<String, String>)> {
    let host = std::env::var("DASHLEDGE_SNMP_TEST_HOST").ok()?;
    let path = std::env::var("DASHLEDGE_SNMP_TEST_ENV").ok()?;
    let path = path.replacen('~', &std::env::var("HOME").unwrap_or_default(), 1);
    let text = std::fs::read_to_string(path).expect("the env file reads");
    let vars = text.lines().filter_map(|l| l.split_once('=')).map(|(k, v)| (k.trim().to_string(), v.trim().trim_matches('"').to_string())).collect();
    Some((host, vars))
}

fn text(v: &Value) -> String {
    match v {
        Value::String(b) => String::from_utf8_lossy(b).into_owned(),
        Value::Oid(o) => dashledge_package_core::snmp::format(o),
        other => format!("{other:?}"),
    }
}

fn check(name: &str, agent: &Agent, vars: &HashMap<String, String>) {
    let opts = Options { timeout: std::time::Duration::from_secs(3), retries: 1 };
    let sys = |n: u32| vec![1, 3, 6, 1, 2, 1, 1, n, 0];
    let got = tauri::async_runtime::block_on(agent.run(Op::Get(vec![sys(1), sys(2), sys(5)]), opts)).unwrap_or_else(|e| panic!("{name}: {e}"));
    for (i, key) in ["REF_SYSDESCR", "REF_SYSOBJECTID", "REF_SYSNAME"].iter().enumerate() {
        if let Some(want) = vars.get(*key) {
            assert_eq!(text(&got[i].value).trim(), want.trim(), "{name}: {key}");
        }
    }
    let walk = tauri::async_runtime::block_on(agent.run(Op::Walk { oid: vec![1, 3, 6, 1, 2, 1, 2, 2, 1, 2], limit: 500 }, opts)).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(!walk.is_empty(), "{name}: the agent has at least one interface");
    if let Some(count) = vars.get("REF_IFCOUNT") {
        assert_eq!(walk.len().to_string(), *count, "{name}: ifDescr rows");
    }
    println!("{name}: {} · {} interfaces", text(&got[2].value), walk.len());
}

#[test]
#[ignore = "needs a live SNMP agent; see the module docs"]
fn snmp_live() {
    let Some((host, vars)) = env_file() else {
        panic!("Set DASHLEDGE_SNMP_TEST_HOST and DASHLEDGE_SNMP_TEST_ENV.");
    };
    let address = crate::connections::snmp_endpoint(&host).unwrap();
    let mut ran = 0;
    if let Some(community) = vars.get("COMMUNITY") {
        let agent = Agent::new(&address, Security::Community(Zeroizing::new(community.clone().into_bytes()))).unwrap();
        check("v2c", &agent, &vars);
        ran += 1;
    }
    for user in ["dl-authpriv", "dl-aes256", "dl-aes256sha1", "dl-aes256c", "dl-aes192", "dl-authnopriv", "dl-legacy", "dl-noauth"] {
        let key = user.trim_start_matches("dl-").to_uppercase();
        let Some(proto) = vars.get(&format!("{key}_PROTO")) else { continue };
        let mut parts = proto.split_whitespace();
        let (level, auth, privacy) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let auth_pass = vars.get(&format!("{key}_AUTH")).cloned().unwrap_or_default();
        let priv_pass = vars.get(&format!("{key}_PRIV")).cloned().unwrap_or_default();
        let creds = Credentials { user, level, auth_protocol: auth, auth_passphrase: &auth_pass, priv_protocol: privacy, priv_passphrase: &priv_pass };
        let secrets = [&auth_pass, &priv_pass].iter().filter(|s| !s.is_empty()).map(|s| Zeroizing::new(s.as_bytes().to_vec())).collect();
        let agent = Agent::new(&address, Security::Usm { user: User::new(&creds).unwrap(), secrets }).unwrap();
        check(user, &agent, &vars);
        ran += 1;
    }
    assert!(ran > 0, "the env file names no community or user");
}

/// The saved credential for a live connection, from the env file: kind
/// `plugin.live-v2c` gets the community, `plugin.live-<user>` that SNMPv3 user.
fn live_loader(kind: &str, account: &reqwest::Url) -> Result<(crate::package_connector::Secret, Option<crate::vault::SnmpUsm>), String> {
    let (host, vars) = env_file().ok_or("no env")?;
    assert_eq!(account, &crate::connections::snmp_endpoint(&host).unwrap(), "the account is the canonical address");
    let user = kind.trim_start_matches("plugin.live-");
    if user == "v2c" {
        return Ok((crate::package_connector::Secret { user: String::new(), key: vars["COMMUNITY"].clone() }, None));
    }
    let key = user.trim_start_matches("dl-").to_uppercase();
    let proto = vars[&format!("{key}_PROTO")].clone();
    let mut parts = proto.split_whitespace().map(str::to_string);
    let usm = crate::vault::SnmpUsm {
        level: parts.next().unwrap_or_default(),
        auth_protocol: parts.next().unwrap_or_default(),
        priv_protocol: parts.next().unwrap_or_default(),
        priv_key: vars.get(&format!("{key}_PRIV")).cloned(),
    };
    Ok((crate::package_connector::Secret { user: user.into(), key: vars.get(&format!("{key}_AUTH")).cloned().unwrap_or_default() }, Some(usm)))
}

#[test]
#[ignore = "needs a live SNMP agent; see the module docs"]
fn snmp_live_through_a_layout_connection() {
    use crate::package_connector::{links_for, run_connector, Connection, ConnectorSetup, Output};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    let (host, vars) = env_file().expect("Set DASHLEDGE_SNMP_TEST_HOST and DASHLEDGE_SNMP_TEST_ENV.");
    *super::host::TEST_LOADER.lock().unwrap() = Some(live_loader);
    for (kind, kind_type) in [("plugin.live-v2c", "v2c"), ("plugin.live-dl-authpriv", "v3"), ("plugin.live-dl-aes256c", "v3")] {
        let user = kind.trim_start_matches("plugin.live-").trim_start_matches("dl-").to_uppercase();
        if kind_type == "v3" && !vars.contains_key(&format!("{user}_PROTO")) {
            continue;
        }
        let manifest = crate::package_manifest::validate(&serde_json::json!({
            "apiVersion": 2, "id": "plugin.live", "title": "Live", "icon": "i.png", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "protocol": "snmp", "auth": "snmp-community",
                        "types": [{"id": "v2c", "label": "v2c"}, {"id": "v3", "label": "v3", "auth": "snmp-usm"}]},
            "snmp": {"oids": ["1.3.6.1.2.1.1", "1.3.6.1.2.1.2.2"]}, "connector": {"entry": "connector.js"}, "permissions": ["snmp"]
        }), crate::package_manifest::Origin::Installed).unwrap();
        // The address as the user typed it; the layout keeps the canonical form.
        let layout: Vec<Connection> = serde_json::from_value(serde_json::json!([{"name": "", "address": crate::connections::snmp_endpoint(&host).unwrap().as_str(), "type": kind_type}])).unwrap();
        let links = links_for(kind, &manifest, &layout).unwrap();
        let source = r#"
            (async () => {
                const [name] = await dashledge.snmp.get('1.3.6.1.2.1.1.5.0');
                const ports = await dashledge.snmp.walk('1.3.6.1.2.1.2.2.1.2');
                dashledge.emit({name: name.value, ports: ports.length});
            })().catch(e => dashledge.emit({failed: String(e)}));
        "#;
        let output = Arc::new(Mutex::new(Output::default()));
        let stop = Arc::new(AtomicBool::new(false));
        run_connector(ConnectorSetup { kind: kind.into(), package: "plugin.live".into(), source: source.into(), links, manifest, storage_file: None }, output.clone(), stop.clone());
        let started = std::time::Instant::now();
        let data = loop {
            let data = output.lock().unwrap().data().clone();
            if !data.is_null() || started.elapsed().as_secs() > 15 {
                break data;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        stop.store(true, Ordering::SeqCst);
        assert_eq!(data["name"].as_str(), vars.get("REF_SYSNAME").map(String::as_str), "{kind}: {data}");
        assert_eq!(data["ports"].to_string(), vars["REF_IFCOUNT"], "{kind}");
        println!("{kind}: {data}");
    }
}
