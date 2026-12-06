//! The Mac's Spaces, for pinning pages and widgets to the desktop (`desktop_pins.rs`).
//!
//! macOS has no public Spaces API. `ew_spaces_json` (native.m) reads SkyLight's list
//! read-only; when it can't, `read` returns `None` and only Every Space is offered.
//! Spaces are identified by their UUID, which survives reordering in Mission Control.
//! The first Desktop of the main display has an empty UUID, so it gets a key of its own.
//! Full-screen app Spaces can't show a pinned window and are left out.

use serde::{Deserialize, Serialize};
use std::ffi::{c_char, c_void, CStr};

extern "C" {
    fn ew_spaces_json() -> *mut c_char;
    fn ew_watch_spaces(changed: extern "C" fn());
    fn ew_desktop_window(window: *mut c_void, every_space: bool, above: bool);
    fn ew_window_aspect(window: *mut c_void, w: f64, h: f64);
    fn free(ptr: *mut c_void);
}

/// One Desktop the user can pin to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    /// Stable key: the Space's UUID, or `desktop1:<display>` for the first Desktop.
    pub key: String,
    /// The display's UUID, or "Main" when Displays have separate Spaces is off.
    pub display: String,
    /// 1-based position among this display's Desktops, as Mission Control numbers them.
    pub index: usize,
    pub current: bool,
}

/// The Desktops and which one is in front.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spaces {
    pub spaces: Vec<Space>,
    /// Key of the Space in front on the display with the pointer, if it's a Desktop.
    pub active: Option<String>,
}

#[derive(Deserialize)]
struct Raw {
    active: u64,
    displays: Vec<RawDisplay>,
}
#[derive(Deserialize)]
struct RawDisplay {
    display: String,
    current: u64,
    spaces: Vec<RawSpace>,
}
#[derive(Deserialize)]
struct RawSpace {
    id: u64,
    #[serde(rename = "type")]
    kind: u64,
    uuid: String,
}
/// SkyLight's type for an ordinary Desktop; 4 is a full-screen app.
const DESKTOP: u64 = 0;
const MAX_LEN: usize = 64;

pub fn parse(json: &str) -> Option<Spaces> {
    let raw: Raw = serde_json::from_str(json).ok()?;
    let mut out = Spaces::default();
    for d in raw.displays.iter().filter(|d| !d.display.is_empty() && d.display.len() <= MAX_LEN) {
        let mut index = 0;
        for s in d.spaces.iter().filter(|s| s.kind == DESKTOP && s.uuid.len() <= MAX_LEN) {
            index += 1;
            let key = if s.uuid.is_empty() { format!("desktop1:{}", d.display) } else { s.uuid.clone() };
            if s.id == raw.active {
                out.active = Some(key.clone());
            }
            out.spaces.push(Space { key, display: d.display.clone(), index, current: s.id == d.current });
        }
    }
    Some(out)
}

/// The Desktops now, or `None` when this macOS doesn't let Dashledge read them.
pub fn read() -> Option<Spaces> {
    let ptr = unsafe { ew_spaces_json() };
    if ptr.is_null() {
        return None;
    }
    let json = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
    unsafe { free(ptr.cast()) };
    parse(&json)
}

static CHANGED: std::sync::OnceLock<fn()> = std::sync::OnceLock::new();
extern "C" fn on_change() {
    if let Some(f) = CHANGED.get() {
        f();
    }
}
/// Calls `f` on the main thread whenever the user switches Space. The first call wins.
pub fn watch(f: fn()) {
    if CHANGED.set(f).is_ok() {
        unsafe { ew_watch_spaces(on_change) };
    }
}

/// Puts a pinned window on the desktop layer (or above windows), out of the window cycle,
/// on every Space or only the one it's first shown on, with ⌥ Option-drag to move it.
/// Off the Mac the builder already set its layer, and `desktop_layer` does the rest.
pub fn place_window(win: &tauri::WebviewWindow, every_space: bool, above: bool) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        // Off the Mac the builder already set the layer, workspaces and owner.
        return Ok(());
    }
    let native = win.clone();
    win.run_on_main_thread(move || {
        if let Some(ptr) = crate::ns_window(&native) {
            unsafe { ew_desktop_window(ptr, every_space, above) }
        }
    })
    .map_err(|e| e.to_string())
}

/// Locks a pinned window to its widget's shape (`w` by `h`) and fixes its size now.
pub fn lock_aspect(win: &tauri::WebviewWindow, w: f64, h: f64) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return crate::desktop_layer::lock_aspect(win, w, h);
    }
    let native = win.clone();
    win.run_on_main_thread(move || {
        if let Some(ptr) = crate::ns_window(&native) {
            unsafe { ew_window_aspect(ptr, w, h) }
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_desktops_per_display_and_skips_full_screen() {
        let s = parse(include_str!("spaces/fixtures/two-displays.json")).unwrap();
        let keys: Vec<_> = s.spaces.iter().map(|s| (s.key.as_str(), s.index, s.current)).collect();
        assert_eq!(keys, vec![
            ("desktop1:11111111-AAAA-4000-8000-000000000001", 1, false),
            ("22222222-BBBB-4000-8000-000000000005", 2, true),
            ("22222222-BBBB-4000-8000-000000000007", 3, false),
            ("44444444-DDDD-4000-8000-000000000013", 1, true),
        ]);
        assert_eq!(s.active.as_deref(), Some("22222222-BBBB-4000-8000-000000000005"));
    }

    #[test]
    fn shared_spaces_use_the_main_display() {
        let s = parse(include_str!("spaces/fixtures/shared-spaces.json")).unwrap();
        assert_eq!(s.spaces.len(), 2);
        assert!(s.spaces.iter().all(|s| s.display == "Main"));
        assert_eq!(s.spaces[0].key, "desktop1:Main");
        assert_eq!(s.active.as_deref(), Some("55555555-EEEE-4000-8000-000000000009"));
    }

    #[test]
    fn a_full_screen_app_in_front_is_no_desktop() {
        let json = include_str!("spaces/fixtures/two-displays.json").replace("\"active\":5", "\"active\":6");
        assert_eq!(parse(&json).unwrap().active, None);
    }

    #[test]
    fn refuses_unreadable_or_oversized_input() {
        assert_eq!(parse("not json"), None);
        let long = "x".repeat(65);
        let json = format!(r#"{{"active":1,"displays":[{{"display":"{long}","current":1,"spaces":[{{"id":1,"type":0,"uuid":"a"}}]}}]}}"#);
        assert!(parse(&json).unwrap().spaces.is_empty());
    }
}
