//! Stand-ins, on systems other than the Mac, for the native code the Mac build links:
//! the Objective-C in `*.m` (Apple Music, Photos, Reminders, Calendar, speech, Spaces,
//! windows). Each answers the way the Mac's code does when a feature is unavailable, so the
//! Rust that calls it needs no changes:
//! - a null string: callers report the feature as unavailable and free nothing;
//! - no GPU reading, no Reminders changes, no speech (it ends at once);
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
