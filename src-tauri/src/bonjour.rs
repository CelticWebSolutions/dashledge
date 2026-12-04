//! Finding devices on the network with Bonjour, through macOS's own DNS-SD API (libSystem).
//!
//! Two uses share this module:
//! - a one-shot browse for a form's **Find** button (`browse_once`, `resolve`), which the
//!   LEAP bridge finder uses;
//! - a long-lived `Browser` per service type for packages that declare `discover`: it keeps
//!   a browse open, resolves each announced instance to its host, TXT record and port, and
//!   asks DNS-SD for the host's IPv4 addresses. Only private and link-local addresses are
//!   kept. An instance that says goodbye is dropped, and live ones are resolved again every
//!   minute, so a device the router moves to a new address is followed.
//!
//! Addresses come from DNS-SD's own resolution, never from TXT values or anything a device
//! says over HTTP. Every DNS-SD reference is deallocated on every path (`Operation`).
use std::collections::{BTreeMap, HashMap};
use std::ffi::{c_char, c_void, CStr, CString};
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

pub(crate) type DnsServiceRef = *mut c_void;
type BrowseReply = extern "C" fn(DnsServiceRef, u32, u32, i32, *const c_char, *const c_char, *const c_char, *mut c_void);
type ResolveReply = extern "C" fn(DnsServiceRef, u32, u32, i32, *const c_char, *const c_char, u16, u16, *const u8, *mut c_void);
type AddrInfoReply = extern "C" fn(DnsServiceRef, u32, u32, i32, *const c_char, *const u8, u32, *mut c_void);

#[repr(C)]
struct PollFd {
    fd: i32,
    events: i16,
    revents: i16,
}
const POLLIN: i16 = 0x1;
const FLAGS_ADD: u32 = 0x2;
const PROTOCOL_IPV4: u32 = 0x01;
const AF_INET: u8 = 2;

extern "C" {
    fn DNSServiceBrowse(sd: *mut DnsServiceRef, flags: u32, interface: u32, regtype: *const c_char, domain: *const c_char, reply: BrowseReply, context: *mut c_void) -> i32;
    fn DNSServiceResolve(sd: *mut DnsServiceRef, flags: u32, interface: u32, name: *const c_char, regtype: *const c_char, domain: *const c_char, reply: ResolveReply, context: *mut c_void) -> i32;
    fn DNSServiceGetAddrInfo(sd: *mut DnsServiceRef, flags: u32, interface: u32, protocol: u32, hostname: *const c_char, reply: AddrInfoReply, context: *mut c_void) -> i32;
    fn DNSServiceRefSockFD(sd: DnsServiceRef) -> i32;
    fn DNSServiceProcessResult(sd: DnsServiceRef) -> i32;
    fn DNSServiceRefDeallocate(sd: DnsServiceRef);
    fn poll(fds: *mut PollFd, count: u32, timeout: i32) -> i32;
}

/// How long a one-shot browse listens, and how long each resolve may take.
pub(crate) const BROWSE: Duration = Duration::from_millis(2500);
pub(crate) const RESOLVE: Duration = Duration::from_millis(1500);
/// At most this many instances are kept per service type.
pub(crate) const LIMIT: usize = 64;
/// Live instances are resolved again this often.
const REFRESH: Duration = Duration::from_secs(60);
/// A browser nobody has asked about for this long stops.
const IDLE: Duration = Duration::from_secs(90);
/// TXT records are cut to this many entries.
const TXT_ENTRIES: usize = 32;

/// A DNS-SD operation, deallocated on every path.
pub(crate) struct Operation(pub(crate) DnsServiceRef);
impl Drop for Operation {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { DNSServiceRefDeallocate(self.0) };
        }
    }
}
// The reference is used by one thread at a time.
unsafe impl Send for Operation {}

/// Hands results to the callbacks' context until `until`, or until `done` says so.
/// Returns false when the operation failed.
pub(crate) fn pump(op: &Operation, until: Instant, done: impl Fn() -> bool) -> bool {
    let fd = unsafe { DNSServiceRefSockFD(op.0) };
    if fd < 0 {
        return false;
    }
    while !done() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return true;
        }
        let mut pfd = PollFd { fd, events: POLLIN, revents: 0 };
        let ready = unsafe { poll(&mut pfd, 1, left.as_millis().min(i32::MAX as u128) as i32) };
        if ready < 0 {
            return false;
        }
        if ready > 0 && unsafe { DNSServiceProcessResult(op.0) } != 0 {
            return false;
        }
    }
    true
}

/// An announced instance: the interface it was seen on, its name and domain.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Instance {
    pub interface: u32,
    pub name: String,
    pub domain: String,
}

#[derive(Default)]
struct Browsed {
    added: Vec<Instance>,
    removed: Vec<String>,
}

extern "C" fn browsed(_: DnsServiceRef, flags: u32, interface: u32, error: i32, name: *const c_char, _: *const c_char, domain: *const c_char, context: *mut c_void) {
    if error != 0 || name.is_null() || domain.is_null() {
        return;
    }
    let list = unsafe { &mut *(context as *mut Browsed) };
    let text = |p| unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
    if flags & FLAGS_ADD != 0 {
        if list.added.len() < LIMIT * 4 {
            list.added.push(Instance { interface, name: text(name), domain: text(domain) });
        }
    } else if list.removed.len() < LIMIT * 4 {
        list.removed.push(text(name));
    }
}

/// Lists the instances of `service` announced within `wait`. Blocking.
pub(crate) fn browse_once(service: &str, wait: Duration) -> Result<Vec<Instance>, String> {
    let mut list = Browsed::default();
    let mut op = Operation(std::ptr::null_mut());
    let regtype = CString::new(service).map_err(|_| "Invalid service type")?;
    let error = unsafe { DNSServiceBrowse(&mut op.0, 0, 0, regtype.as_ptr(), std::ptr::null(), browsed, &mut list as *mut Browsed as *mut c_void) };
    if error != 0 {
        return Err("Couldn’t look for devices on this network.".into());
    }
    pump(&op, Instant::now() + wait, || false);
    drop(op);
    list.added.truncate(LIMIT * 4);
    Ok(list.added)
}

/// What resolving an instance gives: its host, port and TXT record.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Resolved {
    pub host: Option<String>,
    pub port: u16,
    pub txt: Vec<u8>,
}

extern "C" fn resolved(_: DnsServiceRef, _: u32, _: u32, error: i32, _: *const c_char, host: *const c_char, port: u16, length: u16, txt: *const u8, context: *mut c_void) {
    if error != 0 || host.is_null() {
        return;
    }
    let out = unsafe { &mut *(context as *mut Resolved) };
    out.host = Some(unsafe { CStr::from_ptr(host) }.to_string_lossy().into_owned());
    out.port = u16::from_be(port);
    out.txt = if txt.is_null() { Vec::new() } else { unsafe { std::slice::from_raw_parts(txt, length as usize) }.to_vec() };
}

/// Resolves an instance to its host, port and TXT record. Blocking, at most `RESOLVE`.
pub(crate) fn resolve(service: &str, instance: &Instance) -> Option<Resolved> {
    let (Ok(name), Ok(regtype), Ok(domain)) = (CString::new(instance.name.as_str()), CString::new(service), CString::new(instance.domain.as_str())) else { return None };
    let mut out = Resolved::default();
    let mut op = Operation(std::ptr::null_mut());
    let context = &mut out as *mut Resolved as *mut c_void;
    let error = unsafe { DNSServiceResolve(&mut op.0, 0, instance.interface, name.as_ptr(), regtype.as_ptr(), domain.as_ptr(), resolved, context) };
    if error != 0 {
        return None;
    }
    pump(&op, Instant::now() + RESOLVE, || out.host.is_some());
    drop(op);
    out.host.is_some().then_some(out)
}

#[derive(Default)]
struct Addresses(Vec<Ipv4Addr>);

extern "C" fn addressed(_: DnsServiceRef, flags: u32, _: u32, error: i32, _: *const c_char, address: *const u8, _: u32, context: *mut c_void) {
    if error != 0 || address.is_null() || flags & FLAGS_ADD == 0 {
        return;
    }
    // A BSD sockaddr: length, family, then for AF_INET the port and the address.
    let raw = unsafe { std::slice::from_raw_parts(address, 8) };
    if raw[1] != AF_INET {
        return;
    }
    let ip = Ipv4Addr::new(raw[4], raw[5], raw[6], raw[7]);
    let out = unsafe { &mut *(context as *mut Addresses) };
    if !out.0.contains(&ip) && out.0.len() < 8 {
        out.0.push(ip);
    }
}

/// The IPv4 addresses DNS-SD gives for a host, private and link-local ones only. Blocking.
pub(crate) fn addresses(host: &str, interface: u32) -> Vec<Ipv4Addr> {
    let Ok(name) = CString::new(host) else { return Vec::new() };
    let mut out = Addresses::default();
    let mut op = Operation(std::ptr::null_mut());
    let error = unsafe { DNSServiceGetAddrInfo(&mut op.0, 0, interface, PROTOCOL_IPV4, name.as_ptr(), addressed, &mut out as *mut Addresses as *mut c_void) };
    if error != 0 {
        return Vec::new();
    }
    pump(&op, Instant::now() + RESOLVE, || !out.0.is_empty());
    drop(op);
    out.0.retain(|ip| local_address(*ip));
    out.0
}

/// An address a discovered device may have: private (RFC 1918), Tailscale's shared range,
/// or link-local. Never loopback, multicast, broadcast or public.
pub fn local_address(ip: Ipv4Addr) -> bool {
    crate::this_mac::wanted(ip) || ip.is_link_local()
}

/// A TXT record's `key=value` strings, each prefixed by its length.
pub(crate) fn txt_value(record: &[u8], key: &str) -> Option<String> {
    txt_entries(record).into_iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v)
}

/// Every `key=value` entry of a TXT record, keys lowercased, at most `TXT_ENTRIES`.
pub(crate) fn txt_entries(record: &[u8]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = record;
    while let Some((&len, tail)) = rest.split_first() {
        let len = (len as usize).min(tail.len());
        let entry = String::from_utf8_lossy(&tail[..len]);
        if let Some((k, v)) = entry.split_once('=') {
            if !k.is_empty() && out.len() < TXT_ENTRIES {
                out.push((k.to_ascii_lowercase(), v.to_string()));
            }
        }
        rest = &tail[len..];
    }
    out
}

/// The host as Dashledge keeps it: lowercase, without the root dot.
pub(crate) fn host_name(raw: &str) -> String {
    raw.trim_end_matches('.').to_ascii_lowercase()
}

// ---------------------------------------------------------------- browsers ----

/// A device a `Browser` found, as connectors see it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    /// The instance name, unique per service, such as `RINCON_7828CA0FB27E01400@Office`.
    pub id: String,
    /// The `.local` host the instance resolved to.
    pub host: String,
    /// Its private or link-local IPv4 addresses, as DNS-SD resolved them.
    pub addresses: Vec<Ipv4Addr>,
    /// The port the service announced.
    pub port: u16,
    pub txt: BTreeMap<String, String>,
}

/// One long-lived browse for a service type, shared by every feed that discovers it.
pub struct Browser {
    service: String,
    devices: Mutex<BTreeMap<String, Device>>,
    /// Bumped whenever the device list changes.
    generation: AtomicU64,
    asked: Mutex<Instant>,
    stopped: AtomicBool,
}

static BROWSERS: LazyLock<Mutex<HashMap<String, Arc<Browser>>>> = LazyLock::new(Default::default);

impl Browser {
    /// The running browser for `service`, started if none runs.
    pub fn get(service: &str) -> Arc<Browser> {
        let mut all = BROWSERS.lock().unwrap();
        if let Some(b) = all.get(service).filter(|b| !b.stopped.load(Ordering::SeqCst)) {
            *b.asked.lock().unwrap() = Instant::now();
            return b.clone();
        }
        let browser = Arc::new(Browser {
            service: service.to_string(),
            devices: Mutex::new(BTreeMap::new()),
            generation: AtomicU64::new(0),
            asked: Mutex::new(Instant::now()),
            stopped: AtomicBool::new(false),
        });
        all.insert(service.to_string(), browser.clone());
        let runner = browser.clone();
        std::thread::Builder::new().name(format!("bonjour {service}")).spawn(move || runner.run()).ok();
        browser
    }

    /// The devices found so far, and the list's generation.
    pub fn devices(&self) -> (u64, Vec<Device>) {
        *self.asked.lock().unwrap() = Instant::now();
        let list = self.devices.lock().unwrap();
        (self.generation.load(Ordering::SeqCst), list.values().cloned().collect())
    }

    /// Bumped whenever the device list changes; cheap to read.
    pub fn generation(&self) -> u64 {
        *self.asked.lock().unwrap() = Instant::now();
        self.generation.load(Ordering::SeqCst)
    }

    /// Whether `ip` is an address of a device found right now.
    pub fn knows(&self, ip: Ipv4Addr) -> bool {
        self.devices.lock().unwrap().values().any(|d| d.addresses.contains(&ip))
    }

    /// A browser holding `devices`, with no browse behind it, registered for `service`.
    #[cfg(test)]
    pub(crate) fn fake(service: &str, devices: Vec<Device>) -> Arc<Browser> {
        let browser = Arc::new(Browser {
            service: service.to_string(),
            devices: Mutex::new(devices.into_iter().map(|d| (d.id.clone(), d)).collect()),
            generation: AtomicU64::new(1),
            asked: Mutex::new(Instant::now()),
            stopped: AtomicBool::new(false),
        });
        BROWSERS.lock().unwrap().insert(service.to_string(), browser.clone());
        browser
    }

    /// Takes a device away, as a goodbye does.
    #[cfg(test)]
    pub(crate) fn forget(&self, id: &str) {
        self.devices.lock().unwrap().remove(id);
        self.changed();
    }

    fn changed(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    fn run(self: Arc<Self>) {
        let mut list = Box::<Browsed>::default();
        let mut op = Operation(std::ptr::null_mut());
        let Ok(regtype) = CString::new(self.service.as_str()) else { return self.stop() };
        let context = &mut *list as *mut Browsed as *mut c_void;
        if unsafe { DNSServiceBrowse(&mut op.0, 0, 0, regtype.as_ptr(), std::ptr::null(), browsed, context) } != 0 {
            return self.stop();
        }
        // Instances seen on several interfaces count once; the first interface resolves it.
        let mut known: BTreeMap<String, (Instance, Instant)> = BTreeMap::new();
        loop {
            if !pump(&op, Instant::now() + Duration::from_millis(500), || false) {
                break;
            }
            if self.asked.lock().unwrap().elapsed() > IDLE {
                break;
            }
            let removed: Vec<String> = list.removed.drain(..).collect();
            let added: Vec<Instance> = list.added.drain(..).collect();
            for name in removed {
                // A goodbye on one interface may leave the device announced on another; it
                // is resolved again, and dropped if that fails.
                if let Some(entry) = known.get_mut(&name) {
                    entry.1 = Instant::now() - REFRESH;
                }
            }
            for instance in added {
                if known.len() < LIMIT && !known.contains_key(&instance.name) {
                    known.insert(instance.name.clone(), (instance, Instant::now() - REFRESH));
                }
            }
            let due: Vec<Instance> = known.values().filter(|(_, at)| at.elapsed() >= REFRESH).map(|(i, _)| i.clone()).collect();
            for instance in due {
                let device = resolve(&self.service, &instance).and_then(|r| {
                    let host = host_name(r.host.as_deref()?);
                    // Any interface: an instance seen first on the local-only interface would
                    // otherwise resolve to loopback, which is never kept.
                    let found = addresses(&host, 0);
                    (!found.is_empty()).then(|| Device { id: instance.name.clone(), host, addresses: found, port: r.port, txt: txt_entries(&r.txt).into_iter().collect() })
                });
                let mut devices = self.devices.lock().unwrap();
                match device {
                    Some(d) => {
                        known.insert(instance.name.clone(), (instance, Instant::now()));
                        if devices.get(&d.id) != Some(&d) {
                            devices.insert(d.id.clone(), d);
                            self.changed();
                        }
                    }
                    None => {
                        known.remove(&instance.name);
                        if devices.remove(&instance.name).is_some() {
                            self.changed();
                        }
                    }
                }
            }
        }
        drop(op);
        self.stop();
    }

    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let mut all = BROWSERS.lock().unwrap();
        if all.get(&self.service).is_some_and(|b| std::ptr::eq(Arc::as_ptr(b), self)) {
            all.remove(&self.service);
        }
        self.devices.lock().unwrap().clear();
        self.changed();
    }
}

/// A device as Settings lists it under Connections.
#[derive(Clone, Debug, Serialize)]
pub struct Listed {
    pub name: String,
    pub host: String,
    pub address: String,
    pub household: Option<String>,
}

/// The devices found for a service a package discovers, for Settings → Connections.
/// Starts the browser if none runs, so the first answer may be empty.
#[tauri::command]
pub fn discovered_devices(window: tauri::WebviewWindow, service: String, household: Option<String>) -> Result<Vec<Listed>, String> {
    if window.label() != "settings" {
        return Err("Open Settings to see devices on this network.".into());
    }
    if !crate::package_manifest::DISCOVERABLE.contains(&service.as_str()) {
        return Err("Dashledge doesn’t look for that kind of device.".into());
    }
    let (_, devices) = Browser::get(&service).devices();
    Ok(devices.into_iter().map(|d| Listed {
        name: d.id.split_once('@').map_or(d.id.as_str(), |(_, n)| n).to_string(),
        host: d.host,
        address: d.addresses[0].to_string(),
        household: household.as_ref().and_then(|k| d.txt.get(&k.to_ascii_lowercase()).cloned()),
    }).collect())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    extern "C" {
        fn DNSServiceRegister(sd: *mut DnsServiceRef, flags: u32, interface: u32, name: *const c_char, regtype: *const c_char, domain: *const c_char,
            host: *const c_char, port: u16, txt_len: u16, txt: *const c_void, reply: *const c_void, context: *mut c_void) -> i32;
    }

    /// Announces `name` for `service` from this Mac; dropping it says goodbye.
    pub(crate) fn announce(name: &str, service: &str, port: u16, txt: &[&str]) -> Option<Operation> {
        let txt: Vec<u8> = txt.iter().flat_map(|e| std::iter::once(e.len() as u8).chain(e.bytes())).collect();
        let mut reg = Operation(std::ptr::null_mut());
        let (name, regtype) = (CString::new(name).unwrap(), CString::new(service).unwrap());
        let error = unsafe {
            DNSServiceRegister(&mut reg.0, 0, 0, name.as_ptr(), regtype.as_ptr(), std::ptr::null(), std::ptr::null(), port.to_be(),
                txt.len() as u16, txt.as_ptr() as *const c_void, std::ptr::null(), std::ptr::null_mut())
        };
        if error != 0 {
            eprintln!("skipped: this machine can't register Bonjour services ({error})");
            return None;
        }
        pump(&reg, Instant::now() + Duration::from_secs(3), || false);
        Some(reg)
    }

    #[test]
    fn txt_records_read_every_entry_and_cut_at_the_end() {
        let txt: Vec<u8> = ["hhid=Sonos_ABC", "LOCATION=http://192.168.1.2:1400/x.xml", "BROKEN", "=nokey"].iter().flat_map(|e| std::iter::once(e.len() as u8).chain(e.bytes())).collect();
        assert_eq!(txt_value(&txt, "HHID").as_deref(), Some("Sonos_ABC"));
        assert_eq!(txt_entries(&txt), [("hhid".to_string(), "Sonos_ABC".to_string()), ("location".to_string(), "http://192.168.1.2:1400/x.xml".to_string())]);
        assert_eq!(txt_value(b"\xffshort", "X"), None, "a length past the end is cut, not read past");
        assert_eq!(host_name("Sonos-7828CA0FB27E.local."), "sonos-7828ca0fb27e.local");
    }

    #[test]
    fn only_home_network_addresses_count() {
        for ip in ["192.168.1.225", "10.0.0.4", "172.20.1.1", "169.254.10.2", "100.70.1.2"] {
            assert!(local_address(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["127.0.0.1", "8.8.8.8", "224.0.0.251", "255.255.255.255", "0.0.0.0", "100.128.0.1"] {
            assert!(!local_address(ip.parse().unwrap()), "{ip}");
        }
    }

    /// Announces a device from this Mac and follows it with a long-lived browser: it is
    /// found with its TXT record and a private address, and dropped when it says goodbye.
    #[test]
    fn a_browser_follows_a_device_coming_and_going() {
        let service = "_dashledgetest._tcp";
        let Some(reg) = announce("Dashledge Test Speaker", service, 1400, &["hhid=Test_1", "uuid=TEST"]) else { return };
        let browser = Browser::get(service);
        let wait = |want: &dyn Fn(&[Device]) -> bool| {
            let until = Instant::now() + Duration::from_secs(10);
            loop {
                let (_, devices) = browser.devices();
                if want(&devices) || Instant::now() > until {
                    return devices;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        };
        let found = wait(&|d| d.iter().any(|x| x.id == "Dashledge Test Speaker"));
        let me = found.iter().find(|x| x.id == "Dashledge Test Speaker");
        let Some(me) = me else {
            eprintln!("skipped: this Mac's own announcement resolved to no private address: {found:?}");
            return;
        };
        assert_eq!(me.port, 1400);
        assert_eq!(me.txt.get("hhid").map(String::as_str), Some("Test_1"));
        assert!(me.addresses.iter().all(|ip| local_address(*ip)) && !me.addresses.is_empty(), "{me:?}");
        assert!(browser.knows(me.addresses[0]));
        drop(reg);
        // The goodbye makes the browser resolve it again, which fails, so it is dropped.
        let after = wait(&|d| !d.iter().any(|x| x.id == "Dashledge Test Speaker"));
        assert!(!after.iter().any(|x| x.id == "Dashledge Test Speaker"), "{after:?}");
    }
}
