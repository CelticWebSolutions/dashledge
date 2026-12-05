//! Stand-ins, on systems other than the Mac, for the native code the Mac build links:
//! the Objective-C in `*.m` (Apple Music, Photos, Reminders, Calendar, speech, Spaces,
//! windows) and Apple's DNS-SD. Each answers the way the Mac's code does when a
//! feature is unavailable, so the Rust that calls it needs no changes:
//! - a null string: callers report the feature as unavailable and free nothing;
//! - no GPU reading, no Reminders changes, no speech (it ends at once);
//! - DNS-SD refuses every operation, so discovery finds nothing.
//!
//! A feature that gets a real implementation on another system replaces its stand-in.

use std::ffi::{c_char, c_long, c_void};
use std::ptr::null_mut;

// ---- Objective-C (`*.m`) ----

#[no_mangle]
pub extern "C" fn ew_mac_access() -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn desk_calendar_snapshot(_request: i32) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn dash_photos(_args: *const c_char) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn reminders_snapshot(_request: i32) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn reminders_set_completed(_id: *const c_char, _completed: i32) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn reminders_add(_title: *const c_char, _list: *const c_char, _due: *const c_char, _time: *const c_char, _priority: i32) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn reminders_revision() -> c_long {
    0
}
#[no_mangle]
pub extern "C" fn ew_apple_music(_action: *const c_char, _value: *const c_char, _known: *const c_char) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn ew_extra_metrics() -> *mut c_char {
    null_mut()
}
/// Below zero: no GPU reading.
#[no_mangle]
pub extern "C" fn ew_gpu() -> f64 {
    -1.0
}
/// `instruments::SPECTRUM_UNSUPPORTED`.
#[no_mangle]
pub extern "C" fn ew_music_spectrum(_apple: bool, _levels: *mut u8, _wave: *mut u8) -> i32 {
    -1
}
#[no_mangle]
pub extern "C" fn ew_spotify(_action: i32) -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn ew_spaces_json() -> *mut c_char {
    null_mut()
}
#[no_mangle]
pub extern "C" fn ew_watch_spaces(_changed: extern "C" fn()) {}
#[no_mangle]
pub extern "C" fn ew_desktop_window(_window: *mut c_void, _every_space: bool, _above: bool) {}
#[no_mangle]
pub extern "C" fn ew_window_aspect(_window: *mut c_void, _w: f64, _h: f64) {}
#[no_mangle]
pub extern "C" fn ew_preview_size(_window: *mut c_void, _vertical: bool) {}
/// A clip of no length: it has already finished.
#[no_mangle]
pub extern "C" fn speech_play_file(_path: *const c_char, _volume: f32) -> f64 {
    0.0
}
#[no_mangle]
pub extern "C" fn speech_stop() {}

// ---- DNS-SD (`bonjour.rs`) ----

/// `kDNSServiceErr_Unsupported`.
const UNSUPPORTED: i32 = -65569;

#[no_mangle]
pub extern "C" fn DNSServiceBrowse(_sd: *mut *mut c_void, _flags: u32, _interface: u32, _regtype: *const c_char, _domain: *const c_char, _reply: *const c_void, _context: *mut c_void) -> i32 {
    UNSUPPORTED
}
#[no_mangle]
pub extern "C" fn DNSServiceResolve(_sd: *mut *mut c_void, _flags: u32, _interface: u32, _name: *const c_char, _regtype: *const c_char, _domain: *const c_char, _reply: *const c_void, _context: *mut c_void) -> i32 {
    UNSUPPORTED
}
#[no_mangle]
pub extern "C" fn DNSServiceGetAddrInfo(_sd: *mut *mut c_void, _flags: u32, _interface: u32, _protocol: u32, _hostname: *const c_char, _reply: *const c_void, _context: *mut c_void) -> i32 {
    UNSUPPORTED
}
#[no_mangle]
pub extern "C" fn DNSServiceRefSockFD(_sd: *mut c_void) -> i32 {
    -1
}
#[no_mangle]
pub extern "C" fn DNSServiceProcessResult(_sd: *mut c_void) -> i32 {
    UNSUPPORTED
}
#[no_mangle]
pub extern "C" fn DNSServiceRefDeallocate(_sd: *mut c_void) {}
/// Only the Bonjour tests announce; they skip when it fails.
#[cfg(test)]
#[no_mangle]
pub extern "C" fn DNSServiceRegister(_sd: *mut *mut c_void, _flags: u32, _interface: u32, _name: *const c_char, _regtype: *const c_char, _domain: *const c_char, _host: *const c_char, _port: u16, _txt_len: u16, _txt: *const c_void, _reply: *const c_void, _context: *mut c_void) -> i32 {
    UNSUPPORTED
}
