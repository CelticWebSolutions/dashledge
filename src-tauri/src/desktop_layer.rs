//! Desktop pins on Windows and Linux (`desktop_pins.rs`). The Mac puts a pin's window on
//! the desktop layer with its own native code (`spaces.rs`); here Tauri's window levels do:
//!
//! - **Behind windows** is `always_on_bottom`. On Windows, Tauri moves the window back to
//!   the bottom every time Windows restacks it; on X11 the window manager keeps it below.
//! - **Above windows** is `always_on_top`. On Windows it hides while a full-screen app,
//!   game or presentation is in front (`SHQueryUserNotificationState`), borderless
//!   full screen included.
//! - **Out of the way:** on Windows every pin is owned by one hidden window (`owner`), so
//!   it's in neither the taskbar nor Alt+Tab, and Windows shows it on every virtual
//!   desktop. On X11 it's sticky, on every workspace.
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

/// On Windows, the hidden window that owns every pin. An owned window without
/// `WS_EX_APPWINDOW` is in neither the taskbar nor Alt+Tab, which is how WinWidgets keeps
/// its widgets out of the way. Setting `WS_EX_TOOLWINDOW` on the pin itself doesn't last:
/// tao rebuilds a window's extended style from its own flags whenever one changes (showing
/// it, changing its layer), and a window with no owner gets `WS_EX_APPWINDOW` back. With
/// an owner, tao makes it a popup and never adds that style.
///
/// The owner is never shown, so it's never minimized and never hides its pins. It's made
/// once, on the main thread, which runs its messages; `None` if Windows refuses it, and
/// pins then open as ordinary windows.
#[cfg(windows)]
pub fn owner() -> Option<windows::Win32::Foundation::HWND> {
    use std::sync::OnceLock;
    use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP};
    static OWNER: OnceLock<isize> = OnceLock::new();
    let hwnd = *OWNER.get_or_init(|| {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: a predefined class, no parent, menu or creation data; the window lives
        // as long as the app.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        hwnd as isize
    });
    (hwnd != 0).then(|| windows::Win32::Foundation::HWND(hwnd as *mut std::ffi::c_void))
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
pub fn settle(label: &str, before: Option<(f64, f64)>, now: (f64, f64)) -> Option<(f64, f64)> {
    if cfg!(target_os = "macos") {
        return None;
    }
    let aspect = *ASPECT.lock().unwrap().get(label)?;
    let (w, h) = snap(before.unwrap_or(now), now, aspect);
    ((w - now.0).abs() > 1. || (h - now.1).abs() > 1.).then_some((w, h))
}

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
