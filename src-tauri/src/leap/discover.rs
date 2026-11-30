//! Finding Lutron bridges on the network. Caseta Smart Bridges and RA3 processors
//! announce `_lutron._tcp` over Bonjour, with their system type in the TXT record. This
//! browses for it with macOS's own DNS-SD API (libSystem), so the user picks their bridge
//! instead of looking up its IP address. The bridge's `.local` name is what gets saved: it
//! keeps working when the router gives the bridge a new address.

use std::ffi::{c_char, c_void, CStr, CString};
use std::time::{Duration, Instant};

use serde::Serialize;

type DnsServiceRef = *mut c_void;
type BrowseReply = extern "C" fn(DnsServiceRef, u32, u32, i32, *const c_char, *const c_char, *const c_char, *mut c_void);
type ResolveReply = extern "C" fn(DnsServiceRef, u32, u32, i32, *const c_char, *const c_char, u16, u16, *const u8, *mut c_void);

#[repr(C)]
struct PollFd {
    fd: i32,
    events: i16,
    revents: i16,
}
const POLLIN: i16 = 0x1;
const FLAGS_ADD: u32 = 0x2;

extern "C" {
    fn DNSServiceBrowse(sd: *mut DnsServiceRef, flags: u32, interface: u32, regtype: *const c_char, domain: *const c_char, reply: BrowseReply, context: *mut c_void) -> i32;
    fn DNSServiceResolve(sd: *mut DnsServiceRef, flags: u32, interface: u32, name: *const c_char, regtype: *const c_char, domain: *const c_char, reply: ResolveReply, context: *mut c_void) -> i32;
    fn DNSServiceRefSockFD(sd: DnsServiceRef) -> i32;
    fn DNSServiceProcessResult(sd: DnsServiceRef) -> i32;
    fn DNSServiceRefDeallocate(sd: DnsServiceRef);
    fn poll(fds: *mut PollFd, count: u32, timeout: i32) -> i32;
}

const SERVICE: &str = "_lutron._tcp";
/// How long to listen for bridges, and to resolve each one.
const BROWSE: Duration = Duration::from_millis(2500);
const RESOLVE: Duration = Duration::from_millis(1500);
/// At most this many announcements are resolved.
const LIMIT: usize = 16;

/// A DNS-SD operation, deallocated on every path.
struct Operation(DnsServiceRef);
impl Drop for Operation {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { DNSServiceRefDeallocate(self.0) };
        }
    }
}

/// Hands results to the callbacks' context until `until`, or until `done` says so.
fn pump(op: &Operation, until: Instant, done: impl Fn() -> bool) {
    let fd = unsafe { DNSServiceRefSockFD(op.0) };
    if fd < 0 {
        return;
    }
    while !done() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        let mut pfd = PollFd { fd, events: POLLIN, revents: 0 };
        let ready = unsafe { poll(&mut pfd, 1, left.as_millis().min(i32::MAX as u128) as i32) };
        if ready <= 0 || unsafe { DNSServiceProcessResult(op.0) } != 0 {
            return;
        }
    }
}

#[derive(Default)]
struct Browsed {
    found: Vec<(u32, String, String)>, // interface, name, domain
}

extern "C" fn browsed(_: DnsServiceRef, flags: u32, interface: u32, error: i32, name: *const c_char, _: *const c_char, domain: *const c_char, context: *mut c_void) {
    if error != 0 || flags & FLAGS_ADD == 0 || name.is_null() || domain.is_null() {
        return;
    }
    let list = unsafe { &mut *(context as *mut Browsed) };
    if list.found.len() < LIMIT {
        let text = |p| unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        list.found.push((interface, text(name), text(domain)));
    }
}

#[derive(Default)]
struct Resolved {
    host: Option<String>,
    txt: Vec<u8>,
}

extern "C" fn resolved(_: DnsServiceRef, _: u32, _: u32, error: i32, _: *const c_char, host: *const c_char, _: u16, length: u16, txt: *const u8, context: *mut c_void) {
    if error != 0 || host.is_null() {
        return;
    }
    let out = unsafe { &mut *(context as *mut Resolved) };
    out.host = Some(unsafe { CStr::from_ptr(host) }.to_string_lossy().into_owned());
    if !txt.is_null() {
        out.txt = unsafe { std::slice::from_raw_parts(txt, length as usize) }.to_vec();
    }
}

/// A TXT record's `key=value` strings, each prefixed by its length.
fn txt_value(record: &[u8], key: &str) -> Option<String> {
    let mut rest = record;
    while let Some((&len, tail)) = rest.split_first() {
        let len = (len as usize).min(tail.len());
        let entry = String::from_utf8_lossy(&tail[..len]);
        if let Some((k, v)) = entry.split_once('=') {
            if k.eq_ignore_ascii_case(key) {
                return Some(v.to_string());
            }
        }
        rest = &tail[len..];
    }
    None
}

/// The host as a connection keeps it: lowercase, without the root dot.
fn host_name(raw: &str) -> String {
    raw.trim_end_matches('.').to_ascii_lowercase()
}

/// What a bridge calls its system, in words.
fn system_label(systype: Option<&str>) -> String {
    match systype.unwrap_or("") {
        "SmartBridge" => "Caseta Smart Bridge".into(),
        s if s.starts_with("SmartBridge") => "Caseta Smart Bridge Pro".into(),
        s if s.contains("RadioRa3") || s.contains("RA3") => "RadioRA 3 processor".into(),
        s if s.contains("HWQS") => "HomeWorks processor".into(),
        "" => "Lutron bridge".into(),
        other => format!("Lutron {other}"),
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Bridge {
    /// The `.local` name to save as the connection's address.
    pub host: String,
    pub label: String,
}

/// Browses for Lutron bridges for a few seconds. Blocking: run it off the main thread.
pub fn find() -> Result<Vec<Bridge>, String> {
    let mut list = Browsed::default();
    let mut op = Operation(std::ptr::null_mut());
    let regtype = CString::new(SERVICE).unwrap();
    let error = unsafe { DNSServiceBrowse(&mut op.0, 0, 0, regtype.as_ptr(), std::ptr::null(), browsed, &mut list as *mut Browsed as *mut c_void) };
    if error != 0 {
        return Err("Couldn’t look for bridges on this network.".into());
    }
    pump(&op, Instant::now() + BROWSE, || false);
    drop(op);

    let mut bridges: Vec<Bridge> = Vec::new();
    for (interface, name, domain) in &list.found {
        let (Ok(name), Ok(domain)) = (CString::new(name.as_str()), CString::new(domain.as_str())) else { continue };
        let mut out = Resolved::default();
        let mut op = Operation(std::ptr::null_mut());
        let context = &mut out as *mut Resolved as *mut c_void;
        let error = unsafe { DNSServiceResolve(&mut op.0, 0, *interface, name.as_ptr(), regtype.as_ptr(), domain.as_ptr(), resolved, context) };
        if error != 0 {
            continue;
        }
        pump(&op, Instant::now() + RESOLVE, || out.host.is_some());
        drop(op);
        let Some(host) = out.host.as_deref().map(host_name) else { continue };
        // Each interface announces the same bridge; keep one.
        if bridges.iter().any(|b| b.host == host) {
            continue;
        }
        bridges.push(Bridge { label: system_label(txt_value(&out.txt, "SYSTYPE").as_deref()), host });
    }
    bridges.sort_by(|a, b| a.host.cmp(&b.host));
    Ok(bridges)
}

/// Looks for Lutron bridges, for the connection form's **Find bridge**. Settings only.
#[tauri::command]
pub async fn leap_discover(window: tauri::WebviewWindow) -> Result<Vec<Bridge>, String> {
    if window.label() != "settings" {
        return Err("Open Settings to look for a bridge.".into());
    }
    tauri::async_runtime::spawn_blocking(find).await.map_err(|_| "Couldn’t look for bridges.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    extern "C" {
        fn DNSServiceRegister(sd: *mut DnsServiceRef, flags: u32, interface: u32, name: *const c_char, regtype: *const c_char, domain: *const c_char,
            host: *const c_char, port: u16, txt_len: u16, txt: *const c_void, reply: *const c_void, context: *mut c_void) -> i32;
    }

    #[test]
    fn txt_records_and_names_read_as_the_form_shows_them() {
        let txt: Vec<u8> = ["MACADDR=50:8c:b1:c8:84:d7", "SYSTYPE=SmartBridge", "BROKEN"].iter().flat_map(|e| std::iter::once(e.len() as u8).chain(e.bytes())).collect();
        let txt = txt.as_slice();
        assert_eq!(txt_value(txt, "SYSTYPE").as_deref(), Some("SmartBridge"));
        assert_eq!(txt_value(txt, "systype").as_deref(), Some("SmartBridge"));
        assert_eq!(txt_value(txt, "CODEVER"), None);
        assert_eq!(txt_value(b"\xffshort", "X"), None, "a length past the end is cut, not read past");
        assert_eq!(host_name("Lutron-01f32a29.local."), "lutron-01f32a29.local");
        assert_eq!(system_label(Some("SmartBridge")), "Caseta Smart Bridge");
        assert_eq!(system_label(None), "Lutron bridge");
    }

    /// Announces a bridge from this Mac and finds it, the way a real bridge is found.
    #[test]
    fn a_bridge_announced_on_the_network_is_found_by_its_host() {
        let txt = b"\x13SYSTYPE=SmartBridge";
        let mut reg = Operation(std::ptr::null_mut());
        let (name, regtype) = (CString::new("Dashledge Test Bridge").unwrap(), CString::new(SERVICE).unwrap());
        let error = unsafe {
            DNSServiceRegister(&mut reg.0, 0, 0, name.as_ptr(), regtype.as_ptr(), std::ptr::null(), std::ptr::null(), 22u16.to_be(),
                txt.len() as u16, txt.as_ptr() as *const c_void, std::ptr::null(), std::ptr::null_mut())
        };
        if error != 0 {
            eprintln!("skipped: this machine can't register Bonjour services ({error})");
            return;
        }
        // Registering completes once mDNSResponder confirms the name.
        pump(&reg, Instant::now() + Duration::from_secs(3), || false);
        let found = find().unwrap();
        let local = std::process::Command::new("/usr/sbin/scutil").args(["--get", "LocalHostName"]).output().unwrap();
        let me = format!("{}.local", String::from_utf8_lossy(&local.stdout).trim().to_ascii_lowercase());
        assert!(found.iter().any(|b| b.host == me && b.label == "Caseta Smart Bridge"), "{me} in {found:?}");
    }
}
