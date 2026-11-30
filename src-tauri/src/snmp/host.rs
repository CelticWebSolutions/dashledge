//! `dashledge.snmp` for connectors: checks each request against the manifest, runs it
//! on the placement's SNMP connection with the saved community or SNMPv3 user, and
//! answers with values only.
//!
//! Limits per connector: `IN_FLIGHT` requests at once, `QUEUED` more waiting, then a
//! busy error. Stopping the connector aborts what is pending.

use super::client::{self, Agent, Op, Options, Security};
use super::pdu::{Value, VarBind};
use super::usm::{Credentials, User};
use crate::package_connector::{Link, Secret};
use crate::package_manifest::{Auth, Manifest, Permission};
use dashledge_package_core::snmp as oids;
use reqwest::Url;
use serde_json::{json, Value as Json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

pub const IN_FLIGHT: usize = 4;
pub const QUEUED: usize = 64;
const WALK_DEFAULT: usize = 500;

type Saved = (Secret, Option<crate::vault::SnmpUsm>);
type Loader = fn(&str, &Url) -> Result<Saved, String>;
/// An agent with a fingerprint of the credential it was built from.
type Cached = (Vec<u8>, Arc<Agent>);

#[cfg(test)]
pub static TEST_LOADER: Mutex<Option<Loader>> = Mutex::new(None);

fn loader() -> Loader {
    #[cfg(test)]
    if let Some(load) = *TEST_LOADER.lock().unwrap() {
        return load;
    }
    crate::connections::snmp_secret
}

/// One connector's SNMP state.
pub struct State {
    /// The manifest's `snmp.oids`; empty without the `snmp` permission.
    subtrees: Vec<String>,
    /// Agents by connection index, with a fingerprint of the credential they were built
    /// from, so a saved change takes effect on the next request.
    agents: Mutex<HashMap<usize, Cached>>,
    gate: Arc<tokio::sync::Semaphore>,
    pending: AtomicUsize,
    tasks: Mutex<Vec<tauri::async_runtime::JoinHandle<()>>>,
}

impl State {
    pub fn new(manifest: &Manifest) -> State {
        let subtrees = match &manifest.snmp {
            Some(s) if manifest.permissions.contains(&Permission::Snmp) => s.oids.clone(),
            _ => Vec::new(),
        };
        State { subtrees, agents: Mutex::new(HashMap::new()), gate: Arc::new(tokio::sync::Semaphore::new(IN_FLIGHT)), pending: AtomicUsize::new(0), tasks: Mutex::new(Vec::new()) }
    }

    /// Aborts every pending request, as when the connector stops.
    pub fn stop(&self) {
        for task in self.tasks.lock().unwrap().drain(..) {
            task.abort();
        }
    }
}

fn parse_oid(raw: &Json, subtrees: &[String]) -> Result<Vec<u32>, String> {
    let text = raw.as_str().ok_or("OIDs are strings such as \"1.3.6.1.2.1.1.5.0\".")?;
    let arcs = oids::parse(text.trim_start_matches('.')).ok_or_else(|| format!("“{}” isn’t a dotted OID.", text.chars().take(80).collect::<String>()))?;
    if !oids::allowed(subtrees, &arcs) {
        return Err(format!("{} is outside the OIDs this widget declares in snmp.oids.", oids::format(&arcs)));
    }
    Ok(arcs)
}

fn parse_list(args: &Json, subtrees: &[String]) -> Result<Vec<Vec<u32>>, String> {
    let list = args["oids"].as_array().ok_or("Pass the OIDs as a list.")?;
    if list.is_empty() || list.len() > client::MAX_OIDS {
        return Err(format!("Ask for 1–{} OIDs at a time.", client::MAX_OIDS));
    }
    list.iter().map(|o| parse_oid(o, subtrees)).collect()
}

/// The operation a connector asked for, checked against the manifest.
pub fn parse_op(args: &Json, subtrees: &[String]) -> Result<Op, String> {
    let count = |name: &str, default: u64, max: u64| -> Result<u32, String> {
        match args[name].as_u64() {
            None if args[name].is_null() => Ok(default as u32),
            Some(n) if n <= max => Ok(n as u32),
            _ => Err(format!("{name} must be a whole number up to {max}.")),
        }
    };
    Ok(match args["op"].as_str().unwrap_or("") {
        "get" => Op::Get(parse_list(args, subtrees)?),
        "next" => Op::Next(parse_list(args, subtrees)?),
        "bulk" => Op::Bulk {
            oids: parse_list(args, subtrees)?,
            non_repeaters: count("nonRepeaters", 0, client::MAX_OIDS as u64)?,
            max_repetitions: count("maxRepetitions", 10, client::MAX_REPETITIONS as u64)?.max(1),
        },
        "walk" => Op::Walk { oid: parse_oid(&args["oid"], subtrees)?, limit: count("limit", WALK_DEFAULT as u64, client::WALK_LIMIT as u64)?.max(1) as usize },
        _ => return Err("Use dashledge.snmp.get, next, bulk or walk.".into()),
    })
}

/// The values as a connector receives them. GetNext and GetBulk may step past the
/// declared subtrees: those values are dropped, and for GetNext the place keeps an
/// `endOfMibView` for the OID that was asked for, so positions still line up.
fn answer(op: &Op, values: Vec<VarBind>, subtrees: &[String]) -> Json {
    let item = |vb: &VarBind| {
        let mut v = vb.value.to_json();
        v["oid"] = json!(oids::format(&vb.oid));
        v
    };
    let list: Vec<Json> = match op {
        Op::Next(asked) => values
            .iter()
            .zip(asked)
            .map(|(vb, asked)| if oids::allowed(subtrees, &vb.oid) { item(vb) } else { item(&VarBind { oid: asked.clone(), value: Value::EndOfMibView }) })
            .collect(),
        _ => values.iter().filter(|vb| oids::allowed(subtrees, &vb.oid)).map(item).collect(),
    };
    Json::Array(list)
}

fn fingerprint(auth: &Auth, saved: &Saved) -> Vec<u8> {
    let (secret, usm) = saved;
    let mut d = ring::digest::Context::new(&ring::digest::SHA256);
    for part in [
        if *auth == Auth::SnmpUsm { "usm" } else { "community" },
        &secret.user,
        &secret.key,
        usm.as_ref().map_or("", |u| u.level.as_str()),
        usm.as_ref().map_or("", |u| u.auth_protocol.as_str()),
        usm.as_ref().map_or("", |u| u.priv_protocol.as_str()),
        usm.as_ref().and_then(|u| u.priv_key.as_deref()).unwrap_or(""),
    ] {
        d.update(&(part.len() as u64).to_be_bytes());
        d.update(part.as_bytes());
    }
    d.finish().as_ref().to_vec()
}

/// An agent for a connection's saved community or SNMPv3 user.
async fn build_agent(auth: &Auth, base: &Url, saved: Saved) -> Result<Agent, String> {
    let (secret, usm) = saved;
    let security = match auth {
        Auth::SnmpCommunity => {
            if secret.key.is_empty() {
                return Err("Save this device’s community in its connection.".into());
            }
            Security::Community(Zeroizing::new(secret.key.into_bytes()))
        }
        Auth::SnmpUsm => {
            let usm = usm.ok_or("Finish this device’s SNMPv3 settings in its connection.")?;
            let priv_key = usm.priv_key.clone().unwrap_or_default();
            let secrets = [secret.key.as_bytes(), priv_key.as_bytes()].iter().filter(|s| !s.is_empty()).map(|s| Zeroizing::new(s.to_vec())).collect();
            // Stretching each passphrase hashes 1 MiB: off the async threads.
            let user = tauri::async_runtime::spawn_blocking(move || {
                let creds = Credentials {
                    user: &secret.user,
                    level: &usm.level,
                    auth_protocol: &usm.auth_protocol,
                    auth_passphrase: &secret.key,
                    priv_protocol: &usm.priv_protocol,
                    priv_passphrase: &priv_key,
                };
                User::new(&creds)
            })
            .await
            .map_err(|_| "SNMP was interrupted.")??;
            Security::Usm { user, secrets }
        }
        _ => return Err("This connection isn’t an SNMP device.".into()),
    };
    Agent::new(base, security)
}

/// What Test reads: the device's system group, which every agent answers. The name
/// becomes the connection's display name (`displayName.serverField: "sysName"`).
pub async fn test(kind: &str, auth: &Auth, base: &Url, account: &Url) -> Result<Json, String> {
    let (k, a) = (kind.to_string(), account.clone());
    let saved = tauri::async_runtime::spawn_blocking(move || loader()(&k, &a)).await.map_err(|_| "SNMP was interrupted.")??;
    let agent = build_agent(auth, base, saved).await?;
    let system = |n: u32| vec![1, 3, 6, 1, 2, 1, 1, n, 0];
    let values = agent.run(Op::Get(vec![system(1), system(2), system(3), system(5)]), Options::default()).await?;
    let text = |i: usize| match values.get(i).map(|v| &v.value) {
        Some(Value::String(b)) => json!(String::from_utf8_lossy(b)),
        Some(Value::Oid(o)) => json!(oids::format(o)),
        _ => Json::Null,
    };
    let uptime = match values.get(2).map(|v| &v.value) {
        Some(Value::TimeTicks(t)) => json!(*t as u64 / 100),
        _ => Json::Null,
    };
    Ok(json!({"ok": true, "sysDescr": text(0), "sysObjectID": text(1), "uptimeSeconds": uptime, "sysName": text(3)}))
}

async fn agent_for(kind: &str, state: &State, index: usize, link: &Link) -> Result<Arc<Agent>, String> {
    let (kind, account) = (kind.to_string(), link.target.account.clone());
    let saved = tauri::async_runtime::spawn_blocking(move || loader()(&kind, &account)).await.map_err(|_| "SNMP was interrupted.")??;
    let print = fingerprint(&link.auth, &saved);
    if let Some((p, agent)) = state.agents.lock().unwrap().get(&index) {
        if *p == print {
            return Ok(agent.clone());
        }
    }
    let agent = Arc::new(build_agent(&link.auth, &link.target.base, saved).await?);
    state.agents.lock().unwrap().insert(index, (print, agent.clone()));
    Ok(agent)
}

/// Starts a request from `host_op`. `done` receives the answer.
pub fn start(kind: &str, state: &Arc<State>, links: &[Link], args: &Json, done: impl FnOnce(Result<Json, String>) + Send + 'static) -> Result<(), String> {
    if state.subtrees.is_empty() {
        return Err("This widget doesn’t declare the snmp permission.".into());
    }
    let index = args["connection"].as_u64().unwrap_or(0) as usize;
    let link = links.get(index).filter(|l| l.target.base.scheme() == "snmp" && l.auth.is_snmp()).cloned().ok_or_else(|| format!("Connection {index} isn’t an SNMP device."))?;
    let op = parse_op(args, &state.subtrees)?;
    let opts = Options::clamped(args["timeout"].as_u64(), args["retries"].as_u64());
    if state.pending.fetch_add(1, Ordering::SeqCst) >= IN_FLIGHT + QUEUED {
        state.pending.fetch_sub(1, Ordering::SeqCst);
        return Err(format!("SNMP is busy: this widget already has {} requests waiting.", IN_FLIGHT + QUEUED));
    }
    let (kind, task_state) = (kind.to_string(), state.clone());
    let task = tauri::async_runtime::spawn(async move {
        let result = async {
            let _permit = task_state.gate.clone().acquire_owned().await.map_err(|_| "SNMP stopped.".to_string())?;
            let agent = agent_for(&kind, &task_state, index, &link).await?;
            let values = agent.run(op.clone(), opts).await?;
            Ok(answer(&op, values, &task_state.subtrees))
        }
        .await;
        task_state.pending.fetch_sub(1, Ordering::SeqCst);
        done(result);
    });
    let mut tasks = state.tasks.lock().unwrap();
    tasks.retain(|t| !t.inner().is_finished());
    tasks.push(task);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subtrees() -> Vec<String> {
        vec!["1.3.6.1.2.1.1".into(), "1.3.6.1.2.1.31.1.1".into()]
    }

    #[test]
    fn requests_are_checked_against_the_declared_subtrees() {
        let s = subtrees();
        assert_eq!(parse_op(&json!({"op": "get", "oids": ["1.3.6.1.2.1.1.5.0", ".1.3.6.1.2.1.1.3.0"]}), &s).unwrap(),
            Op::Get(vec![oids::parse("1.3.6.1.2.1.1.5.0").unwrap(), oids::parse("1.3.6.1.2.1.1.3.0").unwrap()]));
        assert!(parse_op(&json!({"op": "get", "oids": ["1.3.6.1.6.3.15.1.1.4.0"]}), &s).unwrap_err().contains("outside"));
        assert!(parse_op(&json!({"op": "get", "oids": ["1.3.6.1.2.1.10.7"]}), &s).unwrap_err().contains("outside"), "a sibling arc isn't inside");
        assert!(parse_op(&json!({"op": "get", "oids": ["sysName.0"]}), &s).unwrap_err().contains("dotted"));
        assert!(parse_op(&json!({"op": "get", "oids": []}), &s).is_err());
        assert!(parse_op(&json!({"op": "get", "oids": vec!["1.3.6.1.2.1.1.1.0"; 65]}), &s).is_err());
        assert!(parse_op(&json!({"op": "set", "oids": ["1.3.6.1.2.1.1.5.0"]}), &s).unwrap_err().contains("get, next, bulk or walk"), "there is no set");
        assert!(parse_op(&json!({"op": "walk", "oid": "1.3.6.1.2.1"}), &s).unwrap_err().contains("outside"), "a walk can't start above a subtree");
        assert_eq!(parse_op(&json!({"op": "walk", "oid": "1.3.6.1.2.1.31.1.1.1.6"}), &s).unwrap(), Op::Walk { oid: oids::parse("1.3.6.1.2.1.31.1.1.1.6").unwrap(), limit: WALK_DEFAULT });
        assert!(parse_op(&json!({"op": "walk", "oid": "1.3.6.1.2.1.1", "limit": 5000}), &s).is_err());
        assert!(parse_op(&json!({"op": "bulk", "oids": ["1.3.6.1.2.1.1"], "maxRepetitions": 51}), &s).is_err());
    }

    #[test]
    fn values_past_the_subtrees_are_dropped() {
        let s = subtrees();
        let o = |t: &str| oids::parse(t).unwrap();
        let asked = vec![o("1.3.6.1.2.1.1.9"), o("1.3.6.1.2.1.1.5")];
        let values = vec![VarBind { oid: o("1.3.6.1.2.1.2.1.0"), value: Value::Integer(4) }, VarBind { oid: o("1.3.6.1.2.1.1.5.0"), value: Value::String(b"sw".to_vec()) }];
        let next = answer(&Op::Next(asked), values.clone(), &s);
        assert_eq!(next[0], json!({"oid": "1.3.6.1.2.1.1.9", "type": "endOfMibView", "value": null}), "ifNumber is outside system");
        assert_eq!(next[1]["value"], "sw");
        let bulk = answer(&Op::Bulk { non_repeaters: 0, max_repetitions: 2, oids: vec![] }, values, &s);
        assert_eq!(bulk.as_array().unwrap().len(), 1);
    }
}
