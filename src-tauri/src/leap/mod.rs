//! LEAP, the protocol Lutron bridges (Caseta Smart Bridge, RA3) speak: JSON lines over
//! mutual TLS on port 8081, matched to requests by `ClientTag`.
//!
//! Ported from pylutron-caseta (https://github.com/gurumitts/pylutron-caseta, `leap.py`
//! and `pairing.py`), Copyright the pylutron-caseta authors, Apache License 2.0. See
//! THIRD_PARTY_NOTICES.md. The device model (rooms, zones, buttons) stays in the Caseta
//! plugin's connector; this module only carries messages and keeps the key in Rust.

mod assets;
pub(crate) mod discover;
pub(crate) mod pairing;
pub(crate) mod tls;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader, WriteHalf};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio_rustls::client::TlsStream;

/// The LEAP port on Caseta and RA3 bridges.
pub const PORT: u16 = 8081;
/// The longest message a bridge may send. `/device` on a large home is the biggest.
const LINE_LIMIT: usize = 1 << 20;
/// Requests a session may have waiting for an answer.
const IN_FLIGHT: usize = 32;
/// Subscriptions a session may hold. Caseta follows each remote button on its own tag, and
/// a bridge holds up to 75 devices of up to 5 buttons each.
const SUBSCRIPTIONS: usize = 512;
/// The largest request body a connector may send.
const BODY_LIMIT: usize = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = if cfg!(test) { Duration::from_millis(400) } else { Duration::from_secs(10) };
/// What a connector may ask a bridge. Pairing (`/pair`) has its own port and code.
const TYPES: &[&str] = &["ReadRequest", "CreateRequest", "UpdateRequest", "DeleteRequest", "SubscribeRequest", "UnsubscribeRequest", "ExecuteRequest"];

/// What pairing left in the vault: the client key and certificate the bridge signed, and
/// the CA that signed the bridge's own certificate.
#[derive(Clone)]
pub struct Identity {
    pub key: String,
    pub cert: String,
    pub ca: String,
}

/// What a session reports besides answers to its requests.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// A later message on a subscription's tag.
    Subscription { tag: String, message: Value },
    /// A message with no tag, such as a status the bridge pushes on its own.
    Unsolicited(Value),
    /// The session ended; nothing more arrives.
    Closed(String),
}

/// Receives a session's events. It runs on the reader task, so it must not block; the
/// owner keeps its own bounded queue.
pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

struct State {
    pending: HashMap<String, oneshot::Sender<Value>>,
    subscriptions: HashSet<String>,
    closed: Option<String>,
    sink: Sink,
}

/// Ends the session once: fails what's waiting and tells the sink.
fn shut(state: &Mutex<State>, reason: &str) {
    let sink = {
        let mut s = state.lock().unwrap();
        if s.closed.is_some() {
            return;
        }
        s.closed = Some(reason.to_string());
        s.pending.clear();
        s.subscriptions.clear();
        s.sink.clone()
    };
    sink(Event::Closed(reason.to_string()));
}

pub struct Session {
    writer: tokio::sync::Mutex<WriteHalf<TlsStream<TcpStream>>>,
    state: Arc<Mutex<State>>,
    reader: tauri::async_runtime::JoinHandle<()>,
    tags: AtomicU64,
}

/// Opens TLS to a bridge with the configuration `tls::client_config` built.
pub(crate) async fn connect(host: &str, port: u16, config: Arc<rustls::ClientConfig>) -> Result<TlsStream<TcpStream>, String> {
    let name = tls::server_name(host)?;
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((bare, port)))
        .await
        .map_err(|_| "The bridge didn’t answer.")?
        .map_err(|_| "Couldn’t reach the bridge. Check its address.")?;
    let _ = tcp.set_nodelay(true);
    let connector = tokio_rustls::TlsConnector::from(config);
    match tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(name, tcp)).await {
        Err(_) => Err("The bridge didn’t finish the secure connection.".into()),
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(error)) => Err(handshake_error(&error)),
    }
}

/// The handshake failed because the bridge's certificate isn't from the pinned CA.
pub(crate) const WRONG_CA: &str = "The bridge’s certificate isn’t from the CA it was paired with.";

/// Fixed text for a failed handshake: a certificate the pinned CA didn't sign, or a
/// pairing the bridge no longer accepts.
fn handshake_error(error: &std::io::Error) -> String {
    let tls = error.get_ref().and_then(|e| e.downcast_ref::<rustls::Error>());
    match tls {
        Some(rustls::Error::InvalidCertificate(_)) => WRONG_CA.into(),
        Some(rustls::Error::AlertReceived(_)) => "The bridge refused this pairing. Pair again.".into(),
        _ => "The secure connection to the bridge failed.".into(),
    }
}

/// Reads one line of at most `limit` bytes, without its line ending. `None` at the end of
/// the stream.
pub(crate) async fn read_line<R: AsyncBufRead + Unpin>(reader: &mut R, limit: usize) -> Result<Option<Vec<u8>>, String> {
    let mut line = Vec::new();
    loop {
        let buf = reader.fill_buf().await.map_err(|_| "The connection to the bridge broke.")?;
        if buf.is_empty() {
            return Ok(None);
        }
        let (take, done) = match buf.iter().position(|b| *b == b'\n') {
            Some(i) => (i + 1, true),
            None => (buf.len(), false),
        };
        line.extend_from_slice(&buf[..take]);
        reader.consume(take);
        if line.len() > limit + 2 {
            return Err("The bridge sent a message over 1 MiB.".into());
        }
        if done {
            while matches!(line.last(), Some(b'\n' | b'\r')) {
                line.pop();
            }
            return Ok(Some(line));
        }
    }
}

/// Writes one message as a CRLF-terminated JSON line.
pub(crate) async fn write_line<W: tokio::io::AsyncWrite + Unpin>(writer: &mut W, message: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(message).map_err(|_| "That message can’t be sent.")?;
    bytes.extend_from_slice(b"\r\n");
    tokio::time::timeout(REQUEST_TIMEOUT, async {
        writer.write_all(&bytes).await?;
        writer.flush().await
    })
    .await
    .map_err(|_| "The bridge stopped reading.")?
    .map_err(|_| "The connection to the bridge broke.".into())
}

fn status_ok(message: &Value) -> bool {
    message["Header"]["StatusCode"].as_str().is_some_and(|s| s.starts_with('2'))
}

fn check_request(communique_type: &str, url: &str, body: Option<&Value>) -> Result<(), String> {
    if !TYPES.contains(&communique_type) {
        return Err(format!("LEAP requests are {}.", TYPES.join(", ")));
    }
    let ok = url.starts_with('/') && url.len() <= 256 && url.bytes().all(|b| b.is_ascii_graphic()) && !url.split(['/', '?']).any(|s| s == "..");
    if !ok {
        return Err("A LEAP URL is a path such as /zone/1/status.".into());
    }
    if let Some(body) = body {
        if !body.is_object() || body.to_string().len() > BODY_LIMIT {
            return Err("A LEAP body is a JSON object of up to 64 KiB.".into());
        }
    }
    Ok(())
}

impl Session {
    /// Opens a LEAP session to `host:port` with a paired identity.
    pub async fn open(host: &str, port: u16, identity: &Identity, sink: Sink) -> Result<Arc<Session>, String> {
        let config = tls::client_config(&identity.key, &identity.cert, &identity.ca)?;
        let stream = connect(host, port, config).await?;
        Ok(Self::start(stream, sink))
    }

    fn start(stream: TlsStream<TcpStream>, sink: Sink) -> Arc<Session> {
        let (read, write) = tokio::io::split(stream);
        let state = Arc::new(Mutex::new(State { pending: HashMap::new(), subscriptions: HashSet::new(), closed: None, sink }));
        let reading = state.clone();
        let reader = tauri::async_runtime::spawn(async move {
            let mut read = BufReader::new(read);
            let reason = loop {
                let line = match read_line(&mut read, LINE_LIMIT).await {
                    Ok(Some(line)) => line,
                    Ok(None) => break "The bridge closed the connection.".to_string(),
                    Err(error) => break error,
                };
                if line.is_empty() {
                    continue;
                }
                let Ok(mut message) = serde_json::from_slice::<Value>(&line) else { continue };
                if !message.is_object() {
                    continue;
                }
                let tag = message.get_mut("Header").and_then(Value::as_object_mut).and_then(|h| h.remove("ClientTag"));
                let event = {
                    let mut s = reading.lock().unwrap();
                    match tag.as_ref().and_then(Value::as_str) {
                        Some(tag) => {
                            if let Some(waiting) = s.pending.remove(tag) {
                                let _ = waiting.send(message);
                                None
                            } else if s.subscriptions.contains(tag) {
                                Some((s.sink.clone(), Event::Subscription { tag: tag.to_string(), message }))
                            } else {
                                None
                            }
                        }
                        None => Some((s.sink.clone(), Event::Unsolicited(message))),
                    }
                };
                if let Some((sink, event)) = event {
                    sink(event);
                }
            };
            shut(&reading, &reason);
        });
        Arc::new(Session { writer: tokio::sync::Mutex::new(write), state, reader, tags: AtomicU64::new(1) })
    }

    /// Sends a request and waits for the message with its tag, tag removed.
    pub async fn request(&self, communique_type: &str, url: &str, body: Option<Value>) -> Result<Value, String> {
        let tag = format!("dl-{}", self.tags.fetch_add(1, Ordering::Relaxed));
        self.send(communique_type, url, body, tag).await
    }

    /// Subscribes to `url`. The first answer comes back here; later messages on its tag
    /// reach the sink as `Event::Subscription`.
    #[cfg(test)]
    pub async fn subscribe(&self, url: &str, body: Option<Value>) -> Result<(Value, String), String> {
        self.subscribe_tagged(url, body, self.next_tag()).await
    }

    /// A tag for `subscribe_tagged`, so the caller can listen before it subscribes.
    pub fn next_tag(&self) -> String {
        format!("dl-sub-{}", self.tags.fetch_add(1, Ordering::Relaxed))
    }

    /// `subscribe` with a tag from `next_tag`.
    pub async fn subscribe_tagged(&self, url: &str, body: Option<Value>, tag: String) -> Result<(Value, String), String> {
        if !tag.starts_with("dl-sub-") {
            return Err("Use a tag from next_tag.".into());
        }
        {
            let mut s = self.state.lock().unwrap();
            if s.subscriptions.len() >= SUBSCRIPTIONS {
                return Err(format!("A LEAP session holds at most {SUBSCRIPTIONS} subscriptions."));
            }
            // Registered before sending, so an event that follows the answer at once
            // isn't lost. The first message still goes to the waiting request.
            s.subscriptions.insert(tag.clone());
        }
        let answer = self.send("SubscribeRequest", url, body, tag.clone()).await;
        if !answer.as_ref().is_ok_and(status_ok) {
            self.state.lock().unwrap().subscriptions.remove(&tag);
        }
        answer.map(|a| (a, tag))
    }

    async fn send(&self, communique_type: &str, url: &str, body: Option<Value>, tag: String) -> Result<Value, String> {
        check_request(communique_type, url, body.as_ref())?;
        let (tx, rx) = oneshot::channel();
        {
            let mut s = self.state.lock().unwrap();
            if let Some(reason) = &s.closed {
                return Err(reason.clone());
            }
            if s.pending.len() >= IN_FLIGHT {
                return Err(format!("At most {IN_FLIGHT} LEAP requests may wait at once."));
            }
            s.pending.insert(tag.clone(), tx);
        }
        let mut message = json!({"CommuniqueType": communique_type, "Header": {"ClientTag": tag, "Url": url}});
        if let Some(body) = body {
            message["Body"] = body;
        }
        let written = {
            let mut writer = self.writer.lock().await;
            write_line(&mut *writer, &message).await
        };
        if let Err(error) = written {
            shut(&self.state, &error);
            return Err(error);
        }
        match tokio::time::timeout(REQUEST_TIMEOUT, rx).await {
            Ok(Ok(answer)) => Ok(answer),
            Ok(Err(_)) => Err(self.state.lock().unwrap().closed.clone().unwrap_or_else(|| "The session closed.".into())),
            Err(_) => {
                self.state.lock().unwrap().pending.remove(&tag);
                Err("The bridge didn’t answer in time.".into())
            }
        }
    }

    /// Stops a subscription's events reaching the sink.
    pub fn forget(&self, tag: &str) {
        self.state.lock().unwrap().subscriptions.remove(tag);
    }

    #[cfg(test)]
    pub fn is_closed(&self) -> bool {
        self.state.lock().unwrap().closed.is_some()
    }

    /// Ends the session: waiting requests fail and the sink hears `Closed` once.
    pub fn close(&self) {
        self.reader.abort();
        shut(&self.state, "The session closed.");
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

/// Whether a widget's connections pair with a Lutron bridge.
pub(crate) fn uses_leap(kind: &str) -> bool {
    crate::package_store::lookup(kind).and_then(|(info, _)| info.manifest.sources).is_some_and(|s| s.auth.is_leap())
}

/// The host and LEAP port of a `leap://host[:port]` address.
pub(crate) fn host_port(base: &reqwest::Url) -> Result<(String, u16), String> {
    if base.scheme() != "leap" {
        return Err("Enter the bridge’s address, such as 192.168.1.20.".into());
    }
    let host = base.host_str().ok_or("Enter the bridge’s address, such as 192.168.1.20.")?;
    Ok((host.to_string(), base.port().unwrap_or(PORT)))
}

/// Saves a paired identity in the vault: the key and certificate as the connection's
/// key, the bridge's CA as its certificate.
pub(crate) fn save(kind: &str, base: &reqwest::Url, identity: &Identity) -> Result<(), String> {
    let key = json!({"key": identity.key, "cert": identity.cert}).to_string();
    crate::vault::set(kind, base, key)?;
    crate::vault::set_ca(kind, base, Some(identity.ca.clone()))
}

/// Identities tests use in place of the vault, which is the user's own.
#[cfg(test)]
pub(crate) static TEST_IDENTITIES: std::sync::LazyLock<Mutex<HashMap<String, Identity>>> = std::sync::LazyLock::new(Default::default);

/// The identity pairing saved for a connection.
pub(crate) fn identity(kind: &str, base: &reqwest::Url) -> Result<Identity, String> {
    #[cfg(test)]
    if let Some(identity) = TEST_IDENTITIES.lock().unwrap().get(&format!("{kind}|{base}")) {
        return Ok(identity.clone());
    }
    let saved = crate::vault::get(kind, base)?;
    let not_paired = "Pair with the bridge first.";
    let key: Value = serde_json::from_str(saved.key.as_deref().ok_or(not_paired)?).map_err(|_| not_paired)?;
    match (key["key"].as_str(), key["cert"].as_str(), saved.ca) {
        (Some(k), Some(c), Some(ca)) => Ok(Identity { key: k.into(), cert: c.into(), ca }),
        _ => Err(not_paired.into()),
    }
}

/// Test for a LEAP connection: ping the bridge with the saved identity.
pub(crate) async fn test(kind: &str, base: &reqwest::Url) -> Result<Value, String> {
    let (host, port) = host_port(base)?;
    let version = pairing::ping(&host, port, &identity(kind, base)?).await?;
    Ok(json!({"ok": true, "routes": 1, "leapVersion": version}))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::mpsc;

    /// A CA, a bridge certificate it signed for a name that isn't the test address, and
    /// a client identity it signed.
    #[derive(Clone)]
    pub(crate) struct Pki {
        pub ca: String,
        pub ca_key: String,
        pub server_cert: String,
        pub server_key: String,
        pub client: Identity,
    }

    pub(crate) fn pki() -> Pki {
        use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};
        let ca_key = KeyPair::generate().unwrap();
        let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let ca = ca_params.self_signed(&ca_key).unwrap();
        let server_key = KeyPair::generate().unwrap();
        let server = CertificateParams::new(vec!["bridge.invalid".to_string()]).unwrap().signed_by(&server_key, &ca, &ca_key).unwrap();
        let client_key = KeyPair::generate().unwrap();
        let client = CertificateParams::new(vec!["dashledge".to_string()]).unwrap().signed_by(&client_key, &ca, &ca_key).unwrap();
        Pki {
            ca: ca.pem(),
            ca_key: ca_key.serialize_pem(),
            server_cert: server.pem(),
            server_key: server_key.serialize_pem(),
            client: Identity { key: client_key.serialize_pem(), cert: client.pem(), ca: ca.pem() },
        }
    }

    /// A TLS server that requires a client certificate from the test CA. Each line it
    /// reads goes to `answer`, whose lines it sends back; `push` sends lines unasked.
    pub(crate) fn bridge(pki: &Pki, answer: impl Fn(Value) -> Vec<String> + Send + 'static) -> (u16, tokio::sync::mpsc::UnboundedSender<String>) {
        use rustls::pki_types::{CertificateDer, PrivateKeyDer};
        use rustls_pki_types::pem::PemObject;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut roots = rustls::RootCertStore::empty();
        roots.add(CertificateDer::from_pem_slice(pki.ca.as_bytes()).unwrap()).unwrap();
        let verifier = rustls::server::WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone()).build().unwrap();
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_client_cert_verifier(verifier)
            .with_single_cert(vec![CertificateDer::from_pem_slice(pki.server_cert.as_bytes()).unwrap()], PrivateKeyDer::from_pem_slice(pki.server_key.as_bytes()).unwrap())
            .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        // Lines a test pushes; the server is plain test code, so unbounded is fine here.
        let (push, mut pushed) = tokio::sync::mpsc::unbounded_channel::<String>(); // rules-allow: unbounded-queue test server only
        tauri::async_runtime::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
            // One connection at a time; a refused handshake waits for the next.
            loop {
                let Ok((tcp, _)) = listener.accept().await else { return };
                let Ok(stream) = acceptor.accept(tcp).await else { continue };
                let (read, mut write) = tokio::io::split(stream);
                let mut read = BufReader::new(read);
                loop {
                    tokio::select! {
                        line = read_line(&mut read, 1 << 22) => {
                            let Ok(Some(line)) = line else { break };
                            for out in answer(serde_json::from_slice(&line).unwrap()) {
                                if send(&mut write, &out).await.is_err() { break }
                            }
                        }
                        Some(out) = pushed.recv() => {
                            if send(&mut write, &out).await.is_err() { break }
                        }
                    }
                }
            }
        });
        (port, push)
    }

    /// Writes a line and flushes: tokio-rustls can hold the last records of a large
    /// write until the stream is flushed.
    async fn send<W: tokio::io::AsyncWrite + Unpin>(write: &mut W, line: &str) -> std::io::Result<()> {
        write.write_all(format!("{line}\r\n").as_bytes()).await?;
        write.flush().await
    }

    pub(crate) fn reply(request: &Value, body: Value) -> String {
        json!({
            "CommuniqueType": request["CommuniqueType"].as_str().unwrap().replace("Request", "Response"),
            "Header": {"ClientTag": request["Header"]["ClientTag"], "StatusCode": "200 OK", "Url": request["Header"]["Url"]},
            "Body": body
        })
        .to_string()
    }

    fn sink() -> (Sink, mpsc::Receiver<Event>) {
        let (tx, rx) = mpsc::sync_channel(64);
        (Arc::new(move |e| { let _ = tx.try_send(e); }), rx)
    }

    fn open(pki: &Pki, port: u16) -> (Arc<Session>, mpsc::Receiver<Event>) {
        let (sink, events) = sink();
        (tauri::async_runtime::block_on(Session::open("127.0.0.1", port, &pki.client, sink)).unwrap(), events)
    }

    fn next(events: &mpsc::Receiver<Event>) -> Event {
        events.recv_timeout(Duration::from_secs(3)).expect("an event")
    }

    #[test]
    fn a_request_gets_the_answer_with_its_tag_and_the_tag_is_removed() {
        let pki = pki();
        let (port, _) = bridge(&pki, |r| vec![reply(&r, json!({"PingResponse": {"LEAPVersion": 1.115}}))]);
        let (session, _) = open(&pki, port);
        let answer = tauri::async_runtime::block_on(session.request("ReadRequest", "/server/1/status/ping", None)).unwrap();
        assert_eq!(answer["Body"]["PingResponse"]["LEAPVersion"], json!(1.115));
        assert_eq!(answer["CommuniqueType"], "ReadResponse");
        assert!(answer["Header"].get("ClientTag").is_none(), "the tag is the host's: {answer}");
        assert_eq!(answer["Header"]["Url"], "/server/1/status/ping");
    }

    #[test]
    fn subscriptions_and_unsolicited_messages_reach_the_sink() {
        let pki = pki();
        let (port, push) = bridge(&pki, |r| {
            let tag = r["Header"]["ClientTag"].as_str().unwrap();
            vec![
                reply(&r, json!({"ZoneStatuses": []})),
                json!({"CommuniqueType": "ReadResponse", "Header": {"ClientTag": tag, "Url": "/zone/5/status"}, "Body": {"ZoneStatus": {"Level": 40}}}).to_string(),
            ]
        });
        let (session, events) = open(&pki, port);
        let (first, tag) = tauri::async_runtime::block_on(session.subscribe("/zone/status", None)).unwrap();
        assert_eq!(first["Body"], json!({"ZoneStatuses": []}));
        let Event::Subscription { tag: got, message } = next(&events) else { panic!("a subscription event") };
        assert_eq!((got.as_str(), &message["Body"]["ZoneStatus"]["Level"]), (tag.as_str(), &json!(40)));
        push.send(json!({"CommuniqueType": "UpdateResponse", "Header": {"Url": "/system/away/1/status"}}).to_string()).unwrap();
        assert_eq!(next(&events), Event::Unsolicited(json!({"CommuniqueType": "UpdateResponse", "Header": {"Url": "/system/away/1/status"}})));
        session.forget(&tag);
        push.send(json!({"Header": {"ClientTag": tag}}).to_string()).unwrap();
        push.send(json!({"Header": {"Url": "/marker"}}).to_string()).unwrap();
        assert_eq!(next(&events), Event::Unsolicited(json!({"Header": {"Url": "/marker"}})), "a forgotten tag is dropped");
    }

    #[test]
    fn an_over_long_line_ends_the_session_and_fails_what_waits() {
        let pki = pki();
        let (port, push) = bridge(&pki, |_| vec![]);
        let (session, events) = open(&pki, port);
        let waiting = {
            let session = session.clone();
            std::thread::spawn(move || tauri::async_runtime::block_on(session.request("ReadRequest", "/device", None)))
        };
        std::thread::sleep(Duration::from_millis(100));
        push.send("x".repeat(LINE_LIMIT + 10)).unwrap();
        assert_eq!(next(&events), Event::Closed("The bridge sent a message over 1 MiB.".into()));
        assert!(waiting.join().unwrap().is_err());
        assert!(session.is_closed());
        assert_eq!(tauri::async_runtime::block_on(session.request("ReadRequest", "/device", None)).unwrap_err(), "The bridge sent a message over 1 MiB.");
    }

    #[test]
    fn a_silent_bridge_times_out_and_waiting_requests_are_capped() {
        let pki = pki();
        let (port, _) = bridge(&pki, |_| vec![]);
        let (session, _) = open(&pki, port);
        let waiting: Vec<_> = (0..IN_FLIGHT)
            .map(|_| {
                let session = session.clone();
                std::thread::spawn(move || tauri::async_runtime::block_on(session.request("ReadRequest", "/area", None)))
            })
            .collect();
        std::thread::sleep(Duration::from_millis(150));
        let extra = tauri::async_runtime::block_on(session.request("ReadRequest", "/area", None)).unwrap_err();
        assert!(extra.contains("At most 32"), "{extra}");
        for w in waiting {
            assert_eq!(w.join().unwrap().unwrap_err(), "The bridge didn’t answer in time.");
        }
        assert!(!session.is_closed(), "a timeout keeps the session");
    }

    /// A Caseta bridge's LEAP port: its certificate is its own self-signed CA, the one
    /// pairing saved.
    #[test]
    fn a_bridge_presenting_its_own_ca_opens_and_another_self_signed_one_does_not() {
        use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};
        let pki = pki();
        let bridge_key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(Vec::<String>::new()).unwrap();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.distinguished_name.push(rcgen::DnType::CommonName, "SmartBridge508CB1C884D7");
        let bridge_ca = params.self_signed(&bridge_key).unwrap();
        // The bridge accepts clients signed by the test CA, and shows its own CA as its cert.
        let shown = Pki { server_cert: bridge_ca.pem(), server_key: bridge_key.serialize_pem(), ..pki.clone() };
        let (port, _) = bridge(&shown, |r| vec![reply(&r, json!({"PingResponse": {"LEAPVersion": 1.115}}))]);
        let paired = Identity { ca: bridge_ca.pem(), ..pki.client.clone() };
        let (events, _) = sink();
        let session = tauri::async_runtime::block_on(Session::open("127.0.0.1", port, &paired, events)).unwrap();
        assert!(tauri::async_runtime::block_on(session.request("ReadRequest", "/server/1/status/ping", None)).is_ok());

        let (port, _) = bridge(&shown, |_| vec![]);
        let (events, _) = sink();
        let other = Identity { ca: pki.ca.clone(), ..pki.client.clone() };
        let error = tauri::async_runtime::block_on(Session::open("127.0.0.1", port, &other, events)).err().unwrap();
        assert_eq!(error, WRONG_CA, "a self-signed certificate that isn’t the pinned one is refused");
    }

    #[test]
    fn a_bridge_from_another_ca_is_refused() {
        let (pki, other) = (pki(), pki());
        let (port, _) = bridge(&pki, |_| vec![]);
        let (sink, _) = sink();
        let wrong = Identity { ca: other.ca.clone(), ..pki.client.clone() };
        let error = tauri::async_runtime::block_on(Session::open("127.0.0.1", port, &wrong, sink)).err().unwrap();
        assert_eq!(error, "The bridge’s certificate isn’t from the CA it was paired with.");
    }

    #[test]
    fn closing_fails_waiting_requests_and_tells_the_sink_once() {
        let pki = pki();
        let (port, _) = bridge(&pki, |_| vec![]);
        let (session, events) = open(&pki, port);
        let waiting = {
            let session = session.clone();
            std::thread::spawn(move || tauri::async_runtime::block_on(session.request("ReadRequest", "/zone/1/status", None)))
        };
        std::thread::sleep(Duration::from_millis(100));
        session.close();
        session.close();
        assert_eq!(next(&events), Event::Closed("The session closed.".into()));
        assert!(events.recv_timeout(Duration::from_millis(200)).is_err(), "Closed arrives once");
        assert_eq!(waiting.join().unwrap().unwrap_err(), "The session closed.");
    }

    #[test]
    fn requests_are_checked_before_they_reach_the_bridge() {
        assert!(check_request("ReadRequest", "/zone/1/status", None).is_ok());
        assert!(check_request("CreateRequest", "/zone/1/commandprocessor", Some(&json!({"Command": {}}))).is_ok());
        assert!(check_request("Execute", "/pair", None).is_err(), "pairing isn't a connector request");
        for url in ["zone/1", "/zone/../pair", "/zone 1", "/a\u{7f}", &format!("/{}", "a".repeat(300))] {
            assert!(check_request("ReadRequest", url, None).is_err(), "{url}");
        }
        assert!(check_request("CreateRequest", "/zone/1", Some(&json!([1]))).is_err());
        assert!(check_request("CreateRequest", "/zone/1", Some(&json!({"x": "y".repeat(BODY_LIMIT)}))).is_err());
    }
}
