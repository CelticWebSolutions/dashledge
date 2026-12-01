//! Pages and widgets pinned to the Mac desktop, per Space.
//!
//! A pin names a layout page, and optionally one section on it, and the Spaces it shows
//! on: every Space, or a list of Space keys from `spaces.rs`. Each Space keeps its own
//! frame, so moving a pin on one Desktop leaves it where it was on the others. Pins live
//! in `desktop-pins.json`, apart from `general.json`, so a window move doesn't rewrite
//! every preference. A file that doesn't parse or validate loads as empty and is kept
//! beside it as `desktop-pins.json.bad`; it never stops the app from launching.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::{Manager, WebviewWindow};

pub const MAX_PINS: usize = 24;
pub const MAX_SPACES: usize = 16;
const MAX_ID: usize = 64;
/// Key of an Every Space pin's one frame.
pub const EVERY: &str = "every";
const MIN_SIZE: f64 = 120.;
const MAX_SIZE: f64 = 8192.;
const MAX_COORD: f64 = 32768.;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OnSpaces {
    Every,
    Only(Vec<String>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Layer {
    #[default]
    Behind,
    Above,
}

/// Where a pin's window sits on one Space, in macOS points, and on which display.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub display: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub id: String,
    pub page: String,
    #[serde(default)]
    pub slot: Option<String>,
    pub spaces: OnSpaces,
    #[serde(default)]
    pub layer: Layer,
    /// The size a new window starts at, before the user resizes it.
    pub size: [f64; 2],
    /// Per Space key (or `every`).
    #[serde(default)]
    pub frames: BTreeMap<String, Frame>,
    /// The page or section is gone from the layout; Settings offers Unpin.
    #[serde(default)]
    pub orphaned: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Store {
    pub pins: Vec<Pin>,
}

/// What Settings sends to add or change a pin. Frames stay Rust's: they follow the windows.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinEdit {
    #[serde(default)]
    pub id: Option<String>,
    pub page: String,
    #[serde(default)]
    pub slot: Option<String>,
    pub spaces: OnSpaces,
    #[serde(default)]
    pub layer: Layer,
    pub size: [f64; 2],
}

fn plain_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
/// Pin ids are Dashledge's own: hex, so a window label `desktop-<pin>-<n>` splits cleanly.
fn pin_id(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn space_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-:_".contains(&b))
}
fn size_ok(w: f64, h: f64) -> bool {
    (MIN_SIZE..=MAX_SIZE).contains(&w) && (MIN_SIZE..=MAX_SIZE).contains(&h)
}

impl Frame {
    fn valid(&self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.x.abs() <= MAX_COORD && self.y.abs() <= MAX_COORD
            && size_ok(self.w, self.h) && self.display.len() <= MAX_ID
    }
}

impl Pin {
    fn validate(&self) -> Result<(), String> {
        let spaces_ok = match &self.spaces {
            OnSpaces::Every => true,
            // Empty only after its Spaces were deleted; Settings then asks for new ones.
            OnSpaces::Only(list) => list.len() <= MAX_SPACES && list.iter().all(|k| space_key(k))
                && list.iter().collect::<std::collections::BTreeSet<_>>().len() == list.len(),
        };
        if !pin_id(&self.id) || !plain_id(&self.page) || !self.slot.as_deref().is_none_or(plain_id) || !spaces_ok
            || !size_ok(self.size[0], self.size[1]) || self.frames.len() > MAX_SPACES + 1
            || !self.frames.iter().all(|(k, f)| (k == EVERY || space_key(k)) && f.valid())
        {
            return Err("Invalid desktop pin".into());
        }
        Ok(())
    }
    /// Whether this pin shows on the Space with `key`.
    pub fn on(&self, key: &str) -> bool {
        match &self.spaces {
            OnSpaces::Every => true,
            OnSpaces::Only(list) => list.iter().any(|k| k == key),
        }
    }
    /// The frame key for a Space: the Space itself, or `every`.
    pub fn frame_key<'a>(&self, space: &'a str) -> &'a str {
        if self.spaces == OnSpaces::Every { EVERY } else { space }
    }
}

impl Store {
    fn validate(&self) -> Result<(), String> {
        if self.pins.len() > MAX_PINS {
            return Err(format!("Pin up to {MAX_PINS} pages and widgets"));
        }
        let ids: std::collections::BTreeSet<_> = self.pins.iter().map(|p| &p.id).collect();
        if ids.len() != self.pins.len() {
            return Err("Invalid desktop pin".into());
        }
        self.pins.iter().try_for_each(Pin::validate)
    }

    /// Adds or changes a pin, keeping the frames of the Spaces it still shows on.
    /// Returns the pin's id.
    pub fn apply(&mut self, edit: PinEdit, new_id: impl FnOnce() -> String) -> Result<String, String> {
        if edit.spaces == OnSpaces::Only(vec![]) {
            return Err("Choose at least one Space".into());
        }
        let existing = edit.id.as_deref().and_then(|id| self.pins.iter().position(|p| p.id == id));
        if edit.id.is_some() && existing.is_none() {
            return Err("That pin was removed. Reopen Settings.".into());
        }
        let mut pin = Pin {
            id: edit.id.unwrap_or_else(new_id),
            page: edit.page,
            slot: edit.slot,
            spaces: edit.spaces,
            layer: edit.layer,
            size: edit.size,
            frames: BTreeMap::new(),
            orphaned: false,
        };
        if let Some(i) = existing {
            let old = &self.pins[i];
            // Keep frames only where they still mean something: moving between Every Space
            // and a list of Spaces starts the new windows fresh.
            if (old.spaces == OnSpaces::Every) == (pin.spaces == OnSpaces::Every) {
                pin.frames = old.frames.iter().filter(|(k, _)| k.as_str() == EVERY || pin.on(k))
                    .map(|(k, f)| (k.clone(), f.clone())).collect();
            }
        }
        let mut next = self.clone();
        match existing {
            Some(i) => next.pins[i] = pin.clone(),
            None => next.pins.push(pin.clone()),
        }
        next.validate()?;
        *self = next;
        Ok(pin.id)
    }

    /// Unpins from one Space, or everywhere when `space` is `None` or it was the last one.
    pub fn remove(&mut self, id: &str, space: Option<&str>) {
        let Some(i) = self.pins.iter().position(|p| p.id == id) else { return };
        if let (Some(key), OnSpaces::Only(list)) = (space, &mut self.pins[i].spaces) {
            list.retain(|k| k != key);
            if !list.is_empty() {
                self.pins[i].frames.remove(key);
                return;
            }
        }
        self.pins.remove(i);
    }

    /// Records where the user put a pin's window on one Space. Out-of-range frames are ignored.
    pub fn set_frame(&mut self, id: &str, space: &str, frame: Frame) -> bool {
        let Some(pin) = self.pins.iter_mut().find(|p| p.id == id) else { return false };
        let key = pin.frame_key(space).to_string();
        if !frame.valid() || !(key == EVERY || pin.on(&key)) || pin.frames.get(&key) == Some(&frame) {
            return false;
        }
        pin.frames.insert(key, frame);
        true
    }

    /// Forgets placements on Spaces that no longer exist. The pin stays, listed with the
    /// Spaces it still has; one left with none shows in Settings until the user picks again.
    pub fn forget_spaces(&mut self, alive: &[String]) -> bool {
        let mut changed = false;
        for pin in &mut self.pins {
            if let OnSpaces::Only(list) = &mut pin.spaces {
                let before = list.len();
                list.retain(|k| alive.contains(k));
                changed |= list.len() != before;
            }
            let before = pin.frames.len();
            pin.frames.retain(|k, _| k == EVERY || alive.contains(k));
            changed |= pin.frames.len() != before;
        }
        changed
    }
}

/// Reads the file, or empty when it's missing, unreadable or invalid. An invalid file is
/// kept as `.bad` so nothing is lost silently.
pub fn load_from(file: &Path) -> Store {
    let data = match std::fs::read(file) {
        Ok(d) => d,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Store::default(),
        Err(e) => {
            crate::log(&format!("desktop pins: could not read the file: {e}"));
            return Store::default();
        }
    };
    match serde_json::from_slice::<Store>(&data).map_err(|e| e.to_string()).and_then(|s| s.validate().map(|_| s)) {
        Ok(s) => s,
        Err(e) => {
            crate::log(&format!("desktop pins: ignoring an invalid file: {e}"));
            let _ = std::fs::rename(file, file.with_extension("json.bad"));
            Store::default()
        }
    }
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(Default::default);
static FILE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn init(app: &tauri::AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let file = dir.join("desktop-pins.json");
    *STORE.lock().unwrap() = load_from(&file);
    let _ = FILE.set(file);
}
pub fn pins() -> Vec<Pin> {
    STORE.lock().unwrap().pins.clone()
}
/// Changes the store and writes it. The change is dropped when the write fails.
pub fn update<T>(change: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    let mut store = STORE.lock().unwrap();
    let mut next = store.clone();
    let out = change(&mut next)?;
    if next != *store {
        let file = FILE.get().ok_or("Desktop pins aren't ready yet")?;
        crate::general::persist_json(file, &next)?;
        *store = next;
    }
    Ok(out)
}

fn new_id() -> String {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 8];
    ring::rand::SystemRandom::new().fill(&mut bytes).expect("system randomness");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn settings_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Open Settings to change desktop pins".into());
    }
    Ok(())
}
/// The pin id in a desktop window's label, `desktop-<pin>-<n>`.
pub fn pin_of(label: &str) -> Option<&str> {
    let id = label.strip_prefix("desktop-")?.split('-').next()?;
    pin_id(id).then_some(id)
}

/// The pins and the Mac's Desktops, for Settings. `spaces` is null when this macOS
/// doesn't let Dashledge read them, and only Every Space can be offered.
#[tauri::command]
pub fn desktop_pins() -> serde_json::Value {
    serde_json::json!({"pins": pins(), "spaces": crate::spaces::read()})
}
#[tauri::command]
pub fn desktop_pin_save(window: WebviewWindow, pin: PinEdit) -> Result<String, String> {
    settings_only(&window)?;
    update(|s| s.apply(pin, new_id))
}
#[tauri::command]
pub fn desktop_pin_remove(window: WebviewWindow, id: String, space: Option<String>) -> Result<(), String> {
    settings_only(&window)?;
    update(|s| Ok(s.remove(&id, space.as_deref())))
}
/// From a desktop window whose page or section is gone from the layout.
#[tauri::command]
pub fn desktop_pin_orphaned(window: WebviewWindow) -> Result<(), String> {
    let id = pin_of(window.label()).ok_or("Only a desktop window can report this")?.to_string();
    update(|s| {
        if let Some(p) = s.pins.iter_mut().find(|p| p.id == id) {
            p.orphaned = true;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "22222222-BBBB-4000-8000-000000000005";
    const B: &str = "desktop1:Main";
    fn edit(spaces: OnSpaces) -> PinEdit {
        PinEdit { id: None, page: "page-1".into(), slot: Some("slot-1".into()), spaces, layer: Layer::Behind, size: [480., 270.] }
    }
    fn frame(x: f64) -> Frame {
        Frame { x, y: 40., w: 480., h: 270., display: "Main".into() }
    }
    fn ids() -> impl FnMut() -> String {
        let mut n = 0u64;
        move || { n += 1; format!("{n:016x}") }
    }

    #[test]
    fn a_bad_file_loads_empty_and_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("desktop-pins.json");
        std::fs::write(&file, b"{not json").unwrap();
        assert_eq!(load_from(&file), Store::default());
        assert!(dir.path().join("desktop-pins.json.bad").exists());
        assert_eq!(load_from(&dir.path().join("missing.json")), Store::default());
    }

    #[test]
    fn a_file_over_the_limits_loads_empty() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("desktop-pins.json");
        let mut s = Store::default();
        let mut next = ids();
        for _ in 0..MAX_PINS { s.apply(edit(OnSpaces::Every), &mut next).unwrap(); }
        s.pins.push(Pin { id: "ffffffffffffffff".into(), ..s.pins[0].clone() });
        std::fs::write(&file, serde_json::to_vec(&s).unwrap()).unwrap();
        assert_eq!(load_from(&file), Store::default());
    }

    #[test]
    fn refuses_what_breaks_the_limits() {
        let mut s = Store::default();
        let mut next = ids();
        assert!(s.apply(PinEdit { size: [10., 10.], ..edit(OnSpaces::Every) }, &mut next).is_err());
        assert!(s.apply(PinEdit { page: "../x".into(), ..edit(OnSpaces::Every) }, &mut next).is_err());
        assert!(s.apply(edit(OnSpaces::Only(vec![])), &mut next).is_err());
        assert!(s.apply(edit(OnSpaces::Only(vec![A.into(), A.into()])), &mut next).is_err());
        assert!(s.apply(edit(OnSpaces::Only((0..=MAX_SPACES).map(|i| format!("s{i}")).collect())), &mut next).is_err());
        assert!(s.apply(PinEdit { id: Some("0000000000000099".into()), ..edit(OnSpaces::Every) }, &mut next).is_err());
        for _ in 0..MAX_PINS { s.apply(edit(OnSpaces::Every), &mut next).unwrap(); }
        assert!(s.apply(edit(OnSpaces::Every), &mut next).is_err());
        assert_eq!(s.pins.len(), MAX_PINS);
    }

    #[test]
    fn moving_on_one_space_leaves_the_others() {
        let mut s = Store::default();
        let id = s.apply(edit(OnSpaces::Only(vec![A.into(), B.into()])), ids()).unwrap();
        assert!(s.set_frame(&id, A, frame(10.)));
        assert!(s.set_frame(&id, B, frame(900.)));
        assert!(s.set_frame(&id, A, frame(50.)));
        assert_eq!(s.pins[0].frames[A].x, 50.);
        assert_eq!(s.pins[0].frames[B].x, 900.);
        // A Space the pin isn't on, or an impossible frame, changes nothing.
        assert!(!s.set_frame(&id, "elsewhere", frame(1.)));
        assert!(!s.set_frame(&id, A, Frame { w: f64::NAN, ..frame(1.) }));
    }

    #[test]
    fn every_space_keeps_one_frame() {
        let mut s = Store::default();
        let id = s.apply(edit(OnSpaces::Every), ids()).unwrap();
        assert!(s.set_frame(&id, A, frame(10.)));
        assert!(!s.set_frame(&id, B, frame(10.)));
        assert_eq!(s.pins[0].frames.keys().collect::<Vec<_>>(), vec![EVERY]);
    }

    #[test]
    fn editing_keeps_frames_of_spaces_still_chosen() {
        let mut s = Store::default();
        let id = s.apply(edit(OnSpaces::Only(vec![A.into(), B.into()])), ids()).unwrap();
        s.set_frame(&id, A, frame(10.));
        s.set_frame(&id, B, frame(20.));
        s.apply(PinEdit { id: Some(id.clone()), ..edit(OnSpaces::Only(vec![B.into()])) }, ids()).unwrap();
        assert_eq!(s.pins[0].frames.keys().collect::<Vec<_>>(), vec![B]);
        s.apply(PinEdit { id: Some(id), ..edit(OnSpaces::Every) }, ids()).unwrap();
        assert!(s.pins[0].frames.is_empty());
    }

    #[test]
    fn unpinning_from_one_space_then_the_last() {
        let mut s = Store::default();
        let id = s.apply(edit(OnSpaces::Only(vec![A.into(), B.into()])), ids()).unwrap();
        s.set_frame(&id, A, frame(10.));
        s.remove(&id, Some(A));
        assert_eq!(s.pins[0].spaces, OnSpaces::Only(vec![B.into()]));
        assert!(s.pins[0].frames.is_empty());
        s.remove(&id, Some(B));
        assert!(s.pins.is_empty());
    }

    #[test]
    fn a_removed_space_keeps_the_pin() {
        let mut s = Store::default();
        let id = s.apply(edit(OnSpaces::Only(vec![A.into(), B.into()])), ids()).unwrap();
        s.set_frame(&id, A, frame(10.));
        assert!(s.forget_spaces(&[B.into()]));
        assert_eq!(s.pins[0].spaces, OnSpaces::Only(vec![B.into()]));
        assert!(s.pins[0].frames.is_empty());
        assert!(!s.forget_spaces(&[B.into()]));
        assert!(s.forget_spaces(&[]));
        assert_eq!(s.pins.len(), 1);
        assert_eq!(s.pins[0].spaces, OnSpaces::Only(vec![]));
        assert!(s.validate().is_ok());
    }

    #[test]
    fn window_labels_name_their_pin() {
        assert_eq!(pin_of("desktop-00000000000000ab-3"), Some("00000000000000ab"));
        assert_eq!(pin_of("desktop-nothex-3"), None);
        assert_eq!(pin_of("settings"), None);
    }
}
