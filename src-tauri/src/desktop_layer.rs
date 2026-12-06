//! Desktop pins on Windows and Linux (`desktop_pins.rs`). The Mac puts a pin's window on
//! the desktop layer with its own native code (`spaces.rs`); here Tauri's window levels do:
//!
//! - **Behind windows** is `always_on_bottom`. On Windows, Tauri moves the window back to
//!   the bottom every time Windows restacks it; on X11 the window manager keeps it below.
//! - **Above windows** is `always_on_top`. On Windows it hides while a full-screen app,
//!   game or presentation is in front (`SHQueryUserNotificationState`), borderless
//!   full screen included.
//! - **Out of the way:** on Windows the window is a tool window, so it's in neither the
//!   taskbar nor Alt+Tab, and Windows shows it on every virtual desktop. On X11 it's
//!   sticky, on every workspace.
//! - **Moving:** the pinned page's own grip (`desktop.js`) starts the system's move loop;
//!   Tauri resizes undecorated windows from their edges. Neither needs the Mac's ⌥-drag.
//! - **Shape:** the Mac locks a window's aspect natively. Here a resize settles, then the
//!   window snaps to its widget's shape, led by the side the user changed more.
//!
//! Wayland lets no client place its own windows or keep them below others, so there pins
//! are ordinary windows that Wayland places, and Settings says so.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};

/// What this system lets a pin's window do, for Settings and `desktop_pins.rs`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Abilities {
    /// Behind or above other windows, as the pin asks.
    pub layers: bool,
    /// The window opens where it was left, and Settings can move it.
    pub position: bool,
    /// The window shows on every desktop or workspace.
    pub every_desktop: bool,
    /// The pinned page shows its own move grip (the Mac moves with ⌥-drag).
    pub grip: bool,
}

pub fn abilities() -> Abilities {
    if cfg!(target_os = "macos") {
        return Abilities { layers: true, position: true, every_desktop: true, grip: false };
    }
    if cfg!(target_os = "linux") && on_wayland() {
        return Abilities { layers: false, position: false, every_desktop: false, grip: true };
    }
    Abilities { layers: true, position: true, every_desktop: true, grip: true }
}

/// Whether GTK talks Wayland, from `WAYLAND_DISPLAY` and `GDK_BACKEND`. GTK prefers
/// Wayland when both are there; `GDK_BACKEND` lists backends in order of preference.
pub fn wayland(display: Option<&str>, backend: Option<&str>) -> bool {
    let display = display.is_some_and(|d| !d.trim().is_empty());
    let first = backend.and_then(|b| b.split(',').map(str::trim).find(|s| !s.is_empty()));
    display && first != Some("x11")
}
fn on_wayland() -> bool {
    let display = std::env::var("WAYLAND_DISPLAY").ok();
    let backend = std::env::var("GDK_BACKEND").ok();
    wayland(display.as_deref(), backend.as_deref())
}

// ---- Full screen (Windows) -------------------------------------------------------------

/// `QUERY_USER_NOTIFICATION_STATE` values, as `shellapi.h` numbers them. Only Windows
/// reads the state; the decision is tested everywhere.
#[cfg_attr(not(windows), allow(dead_code))]
const QUNS_BUSY: i32 = 2;
#[cfg_attr(not(windows), allow(dead_code))]
const QUNS_RUNNING_D3D_FULL_SCREEN: i32 = 3;
#[cfg_attr(not(windows), allow(dead_code))]
const QUNS_PRESENTATION_MODE: i32 = 4;

/// Whether the user's state hides Above windows pins: a full-screen app (borderless or
/// exclusive) or presentation mode in front. Windows reports BUSY for any window in front
/// that fills its display, Dashledge's own Edge window too, so `ours` (the window in front
/// is Dashledge's) never hides them.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn hides_above(state: i32, ours: bool) -> bool {
    !ours && matches!(state, QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE)
}

static FULL_SCREEN: AtomicBool = AtomicBool::new(false);
/// Whether Above windows pins are hidden for a full-screen app now.
pub fn full_screen() -> bool {
    FULL_SCREEN.load(Ordering::Relaxed)
}
/// Reads the state again; true when it changed.
pub fn refresh_full_screen() -> bool {
    let now = read_full_screen();
    FULL_SCREEN.swap(now, Ordering::Relaxed) != now
}
#[cfg(windows)]
fn read_full_screen() -> bool {
    use windows_sys::Win32::UI::Shell::SHQueryUserNotificationState;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut state = 0;
    // An error reads as no full-screen app, so pins never hide for good by mistake.
    if unsafe { SHQueryUserNotificationState(&mut state) } != 0 {
        return false;
    }
    let mut process = 0u32;
    let front = unsafe { GetForegroundWindow() };
    let ours = !front.is_null() && unsafe { GetWindowThreadProcessId(front, &mut process) } != 0 && process == std::process::id();
    hides_above(state, ours)
}
#[cfg(not(windows))]
fn read_full_screen() -> bool {
    false
}

// ---- Window ----------------------------------------------------------------------------

/// After the window is built: on Windows, a tool window, out of the taskbar and Alt+Tab.
/// Tauri's `skip_taskbar` alone leaves it in Alt+Tab.
#[cfg(windows)]
pub fn place(win: &tauri::WebviewWindow) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    let hwnd = win.hwnd().map_err(|e| e.to_string())?.0 as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let tool = (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, tool);
        let flags = SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
        SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags);
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn place(_win: &tauri::WebviewWindow) -> Result<(), String> {
    Ok(())
}

// ---- Shape ----------------------------------------------------------------------------

/// Window label → the width-to-height ratio its widget draws at.
static ASPECT: LazyLock<Mutex<HashMap<String, f64>>> = LazyLock::new(Default::default);

/// Keeps the window at `w` by `h` from now on, and fixes its height to its width now.
pub fn lock_aspect(win: &tauri::WebviewWindow, w: f64, h: f64) -> Result<(), String> {
    let aspect = w / h;
    ASPECT.lock().unwrap().insert(win.label().to_string(), aspect);
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let size = win.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
    let (w, h) = snap((size.width, size.height), (size.width, size.height), aspect);
    if (w - size.width).abs() > 1. || (h - size.height).abs() > 1. {
        win.set_size(tauri::LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub fn forget(label: &str) {
    ASPECT.lock().unwrap().remove(label);
    ASKED.lock().unwrap().remove(label);
}

/// The size a window resized from `before` to `after` takes to keep `aspect`: the side
/// the user changed more leads, so dragging a side edge or the top edge both work.
pub fn snap(before: (f64, f64), after: (f64, f64), aspect: f64) -> (f64, f64) {
    let change = |a: f64, b: f64| if b > 0. { ((a - b) / b).abs() } else { 0. };
    if change(after.0, before.0) >= change(after.1, before.1) {
        (after.0.round(), (after.0 / aspect).round())
    } else {
        ((after.1 * aspect).round(), after.1.round())
    }
}

/// Once a resize settles: the size to snap the window to, when it's off its widget's
/// shape. `before` is the size last saved. Off the Mac only; the Mac locks it natively.
///
/// A snap is answered by one more resize. If that one comes back within `SETTLE_SLACK` of
/// the size asked for, as a window frame the size doesn't count would make it, it counts
/// as settled: a snap never leads to another, so a mismatch can't grow a window forever.
pub fn settle(label: &str, before: Option<(f64, f64)>, now: (f64, f64)) -> Option<(f64, f64)> {
    if cfg!(target_os = "macos") {
        return None;
    }
    let aspect = *ASPECT.lock().unwrap().get(label)?;
    if let Some((w, h)) = ASKED.lock().unwrap().remove(label) {
        if (now.0 - w).abs() <= SETTLE_SLACK && (now.1 - h).abs() <= SETTLE_SLACK {
            return None;
        }
    }
    let (w, h) = snap(before.unwrap_or(now), now, aspect);
    let off = (w - now.0).abs() > 1. || (h - now.1).abs() > 1.;
    if off {
        ASKED.lock().unwrap().insert(label.to_string(), (w, h));
    }
    off.then_some((w, h))
}
/// How far from a snap's size the resize that answers it may land and still count.
const SETTLE_SLACK: f64 = 48.;
/// Window label → the size its last snap asked for, until the resize that answers it.
static ASKED: LazyLock<Mutex<HashMap<String, (f64, f64)>>> = LazyLock::new(Default::default);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_unless_gtk_is_told_x11() {
        assert!(wayland(Some("wayland-0"), None));
        assert!(wayland(Some("wayland-0"), Some("wayland,x11")));
        assert!(wayland(Some("wayland-0"), Some("*")));
        assert!(!wayland(Some("wayland-0"), Some("x11")));
        assert!(!wayland(Some("wayland-0"), Some(" x11 , wayland")));
        assert!(!wayland(None, None));
        assert!(!wayland(Some(""), Some("wayland")));
    }

    #[test]
    fn full_screen_apps_and_presentations_hide_above_pins() {
        assert!(hides_above(QUNS_BUSY, false));
        assert!(hides_above(QUNS_RUNNING_D3D_FULL_SCREEN, false));
        assert!(hides_above(QUNS_PRESENTATION_MODE, false));
        // Not present (locked), accepts notifications, quiet time, a Store app.
        for state in [1, 5, 6, 7, 0, -1] {
            assert!(!hides_above(state, false), "{state}");
        }
    }

    #[test]
    fn dashledges_own_full_screen_edge_hides_nothing() {
        for state in [QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE] {
            assert!(!hides_above(state, true), "{state}");
        }
    }

    #[test]
    fn the_side_changed_more_leads_the_snap() {
        let wide = 16. / 9.;
        // Dragged the right edge: width leads.
        assert_eq!(snap((480., 270.), (640., 270.), wide), (640., 360.));
        // Dragged the bottom edge: height leads.
        assert_eq!(snap((480., 270.), (480., 450.), wide), (800., 450.));
        // A corner, mostly wider.
        assert_eq!(snap((480., 270.), (600., 280.), wide), (600., 338.));
        // Nothing saved yet: width leads.
        assert_eq!(snap((0., 0.), (500., 100.), 5.), (500., 100.));
    }

    #[test]
    fn a_snap_never_leads_to_another() {
        let label = "desktop-00000000000000a2-test";
        ASPECT.lock().unwrap().insert(label.into(), 192. / 270.);
        // The pin is resized by hand to off its shape, and snaps.
        let first = settle(label, None, (300., 300.));
        // The window answers 16 x 39 px larger than asked, as a frame would make it: settled.
        let answer = first.map(|(w, h)| settle(label, None, (w + 16., h + 39.)));
        // A later resize by hand snaps again.
        let later = settle(label, None, (500., 500.));
        forget(label);
        if cfg!(target_os = "macos") {
            assert_eq!((first, answer, later), (None, None, None));
        } else {
            assert_eq!(first, Some((300., 422.)));
            assert_eq!(answer, Some(None));
            assert_eq!(later, Some((500., 703.)));
        }
    }

    #[test]
    fn settles_only_off_its_shape() {
        let label = "desktop-00000000000000a1-test";
        assert_eq!(settle(label, None, (500., 200.)), None, "no shape reported yet");
        ASPECT.lock().unwrap().insert(label.into(), 2.);
        let snapped = settle(label, Some((400., 200.)), (500., 200.));
        let on_shape = settle(label, Some((400., 200.)), (500., 250.));
        forget(label);
        if cfg!(target_os = "macos") {
            assert_eq!((snapped, on_shape), (None, None));
        } else {
            assert_eq!(snapped, Some((500., 250.)));
            assert_eq!(on_shape, None);
        }
    }
}
