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
//! Wayland lets no ordinary window place itself or stay below others. Desktops that offer
//! wlr-layer-shell (KDE Plasma, Sway, Hyprland, niri and most others but GNOME) let a
//! window be a *layer surface* instead, the way panels and docks are: on the bottom layer
//! (behind windows) or the top one (above them, below full-screen apps), anchored to a
//! display's top-left corner at margins Dashledge sets. Dashledge loads gtk-layer-shell
//! when it's installed, and the pinned page moves and resizes its window itself, because
//! the system's move and resize loops are for ordinary windows. Without it, pins are
//! ordinary windows that Wayland places, and Settings says so.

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
    /// The page moves and resizes its window itself (a Wayland layer surface).
    pub own_moves: bool,
}

pub fn abilities() -> Abilities {
    wayland_abilities(cfg!(target_os = "macos"), cfg!(target_os = "linux") && on_wayland(), layer_shell())
}
fn wayland_abilities(mac: bool, wayland: bool, layer_shell: bool) -> Abilities {
    if mac {
        return Abilities { layers: true, position: true, every_desktop: true, grip: false, own_moves: false };
    }
    if wayland && !layer_shell {
        return Abilities { layers: false, position: false, every_desktop: false, grip: true, own_moves: false };
    }
    Abilities { layers: true, position: true, every_desktop: true, grip: true, own_moves: wayland }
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

// ---- Wayland layer shell (Linux) -------------------------------------------------------

/// gtk-layer-shell's numbers for wlr-layer-shell's layers, edges and keyboard modes.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod layer {
    pub const BOTTOM: i32 = 1;
    pub const TOP: i32 = 2;
    pub const LEFT: i32 = 0;
    pub const EDGE_TOP: i32 = 2;
    pub const KEYBOARD_ON_DEMAND: i32 = 2;
}

static LAYER_SHELL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
/// Pinned windows are layer surfaces: Wayland, with gtk-layer-shell installed and a
/// desktop that offers the protocol. Decided once, on the main thread, by `init`.
pub fn layer_shell() -> bool {
    LAYER_SHELL.get().copied().unwrap_or(false)
}
/// At launch, on the main thread: whether pins can be layer surfaces here.
pub fn init() {
    #[cfg(target_os = "linux")]
    let _ = LAYER_SHELL.set(on_wayland() && shell::get().is_some_and(|s| s.supported()));
}

/// Window label → where a layer surface's top-left sits, in the displays' coordinates.
/// Wayland reports no position for any window, so Dashledge keeps it.
static AT: LazyLock<Mutex<HashMap<String, (f64, f64)>>> = LazyLock::new(Default::default);
/// Where a layer surface is, when the window is one.
pub fn position(label: &str) -> Option<(f64, f64)> {
    AT.lock().unwrap().get(label).copied()
}
/// Whether the position this window reports, or Dashledge keeps for it, is where it is:
/// everywhere but an ordinary window on Wayland, which reports 0,0.
pub fn placed_here(label: &str) -> bool {
    position(label).is_some() || !(cfg!(target_os = "linux") && on_wayland())
}
/// What one pinned window's page does itself: it moves and resizes the window only
/// when that window became a layer surface.
pub fn window_abilities(label: &str) -> Abilities {
    Abilities { own_moves: position(label).is_some(), ..abilities() }
}

/// For a window of `w` by `h` at `x`, `y`: the display it belongs on (the one under its
/// middle, else the nearest) and its margins from that display's top-left, kept inside it.
/// `displays` are (x, y, w, h).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn anchor(x: f64, y: f64, w: f64, h: f64, displays: &[(f64, f64, f64, f64)]) -> Option<(usize, f64, f64)> {
    let (cx, cy) = (x + w / 2., y + h / 2.);
    let gap = |d: &(f64, f64, f64, f64)| {
        let dx = (d.0 - cx).max(cx - (d.0 + d.2)).max(0.);
        let dy = (d.1 - cy).max(cy - (d.1 + d.3)).max(0.);
        dx * dx + dy * dy
    };
    let (i, d) = displays.iter().enumerate().min_by(|a, b| gap(a.1).total_cmp(&gap(b.1)))?;
    let left = (x - d.0).min(d.2 - w).max(0.).round();
    let top = (y - d.1).min(d.3 - h).max(0.).round();
    Some((i, left, top))
}

/// After the window is built, before it shows: makes it a layer surface at `frame`
/// (x, y, w, h), behind or above windows. False when pins aren't layer surfaces here.
#[cfg(target_os = "linux")]
pub fn make_layer(win: &tauri::WebviewWindow, above: bool, frame: (f64, f64, f64, f64)) -> bool {
    use gtk::glib::object::{Cast, ObjectType};
    let (Some(s), true) = (shell::get(), layer_shell()) else { return false };
    let Ok(gtk_win) = win.gtk_window() else { return false };
    // GTK3 never draws a layer surface that holds a WebKit view and has no size request:
    // the surface is configured but gets no buffer, so the pin stays invisible (KDE Plasma
    // 6.8, WebKitGTK 4.1). A default size or a resize isn't enough.
    gtk::prelude::WidgetExt::set_size_request(&gtk_win, frame.2.round() as i32, frame.3.round() as i32);
    let ptr = gtk_win.upcast_ref::<gtk::Window>().as_ptr().cast();
    unsafe {
        (s.init_for_window)(ptr);
        // KWin reads the namespace as a window type, and Show Desktop (Meta+D) hides
        // every surface whose name it doesn't know. A dock stays, as the Mac's desktop
        // widgets do, and clicking one doesn't end Show Desktop. Other compositors only
        // match rules against the name.
        (s.set_namespace)(ptr, c"dock".as_ptr());
        (s.set_layer)(ptr, if above { layer::TOP } else { layer::BOTTOM });
        (s.set_anchor)(ptr, layer::LEFT, 1);
        (s.set_anchor)(ptr, layer::EDGE_TOP, 1);
        if let Some(keyboard) = s.set_keyboard_mode {
            // Text fields in a widget can take the keyboard when clicked.
            keyboard(ptr, layer::KEYBOARD_ON_DEMAND);
        }
        // Init refuses a window GTK already realized; that one stays an ordinary window
        // that the system's own drag moves.
        if (s.is_layer_window)(ptr) == 0 {
            return false;
        }
    }
    AT.lock().unwrap().insert(win.label().to_string(), (frame.0, frame.1));
    put(win, frame.0, frame.1, Some((frame.2, frame.3)))
}
#[cfg(not(target_os = "linux"))]
pub fn make_layer(_win: &tauri::WebviewWindow, _above: bool, _frame: (f64, f64, f64, f64)) -> bool {
    false
}

/// Moves a layer surface to `x`, `y`: onto the display there, at margins from its corner.
/// False when the window isn't a layer surface. On the main thread.
#[cfg(target_os = "linux")]
fn put(win: &tauri::WebviewWindow, x: f64, y: f64, size: Option<(f64, f64)>) -> bool {
    use gtk::gdk::prelude::MonitorExt;
    use gtk::glib::object::{Cast, ObjectType};
    use gtk::prelude::*;
    let label = win.label().to_string();
    if !AT.lock().unwrap().contains_key(&label) {
        return false;
    }
    let (Some(s), Ok(gtk_win)) = (shell::get(), win.gtk_window()) else { return false };
    let display = gtk_win.display();
    let monitors: Vec<_> = (0..display.n_monitors()).filter_map(|i| display.monitor(i)).collect();
    let bounds: Vec<_> = monitors.iter().map(|m| {
        let g = m.geometry();
        (g.x() as f64, g.y() as f64, g.width() as f64, g.height() as f64)
    }).collect();
    let (w, h) = size.unwrap_or_else(|| {
        let (w, h) = gtk_win.size();
        (w as f64, h as f64)
    });
    let Some((i, left, top)) = anchor(x, y, w, h, &bounds) else { return true };
    let ptr = gtk_win.upcast_ref::<gtk::Window>().as_ptr().cast();
    unsafe {
        (s.set_monitor)(ptr, monitors[i].as_ptr().cast());
        (s.set_margin)(ptr, layer::LEFT, left as i32);
        (s.set_margin)(ptr, layer::EDGE_TOP, top as i32);
    }
    AT.lock().unwrap().insert(label, (bounds[i].0 + left, bounds[i].1 + top));
    true
}
#[cfg(not(target_os = "linux"))]
fn put(_win: &tauri::WebviewWindow, _x: f64, _y: f64, _size: Option<(f64, f64)>) -> bool {
    false
}

/// Sizes a pinned window. A layer surface takes the size as its GTK size request too, so
/// it keeps drawing (`make_layer`) and can still shrink.
pub fn set_size(win: &tauri::WebviewWindow, w: f64, h: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if position(win.label()).is_some() {
        let win = win.clone();
        return crate::on_main_thread(move || request_size(&win, w, h)).unwrap_or(Ok(()));
    }
    win.set_size(tauri::LogicalSize::new(w, h)).map_err(|e| e.to_string())
}
#[cfg(target_os = "linux")]
fn request_size(win: &tauri::WebviewWindow, w: f64, h: f64) -> Result<(), String> {
    use gtk::prelude::*;
    let gtk_win = win.gtk_window().map_err(|e| e.to_string())?;
    let (w, h) = (w.round() as i32, h.round() as i32);
    gtk_win.set_size_request(w, h);
    gtk_win.resize(w, h);
    Ok(())
}

/// Puts a layer surface back inside a display, when the one it was on shrank (a new scale
/// or resolution) or went away: nothing else moves it there. True when it moved. On the
/// main thread.
pub fn refit(win: &tauri::WebviewWindow) -> bool {
    let Some(before) = position(win.label()) else { return false };
    put(win, before.0, before.1, None) && position(win.label()) != Some(before)
}

/// Moves a pinned window to `x`, `y`: by its margins when it's a layer surface, else
/// by its position. On the main thread.
pub fn move_to(win: &tauri::WebviewWindow, x: f64, y: f64) {
    if !put(win, x, y, None) {
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }
}
/// From the pinned page's grip: moves a layer surface by `dx`, `dy`.
pub fn nudge(win: &tauri::WebviewWindow, dx: f64, dy: f64) -> Result<(), String> {
    let (x, y) = position(win.label()).ok_or("This window moves with the system's own drag")?;
    put(win, x + dx, y + dy, None);
    Ok(())
}

/// gtk-layer-shell, loaded when it's installed, so Dashledge starts without it.
#[cfg(target_os = "linux")]
mod shell {
    use std::ffi::{c_char, c_int, c_void};
    use std::sync::OnceLock;

    type Win = *mut c_void;
    pub struct Shell {
        _lib: libloading::Library,
        is_supported: unsafe extern "C" fn() -> c_int,
        pub is_layer_window: unsafe extern "C" fn(Win) -> c_int,
        pub init_for_window: unsafe extern "C" fn(Win),
        pub set_namespace: unsafe extern "C" fn(Win, *const c_char),
        pub set_layer: unsafe extern "C" fn(Win, c_int),
        pub set_monitor: unsafe extern "C" fn(Win, *mut c_void),
        pub set_anchor: unsafe extern "C" fn(Win, c_int, c_int),
        pub set_margin: unsafe extern "C" fn(Win, c_int, c_int),
        pub set_keyboard_mode: Option<unsafe extern "C" fn(Win, c_int)>,
    }
    // The function pointers are plain C functions; GTK calls stay on the main thread.
    unsafe impl Send for Shell {}
    unsafe impl Sync for Shell {}

    impl Shell {
        /// Whether the desktop offers wlr-layer-shell. gtk-layer-shell before 0.6 can't
        /// say, so it isn't loaded at all.
        pub fn supported(&self) -> bool {
            unsafe { (self.is_supported)() != 0 }
        }
    }

    static SHELL: OnceLock<Option<Shell>> = OnceLock::new();
    pub fn get() -> Option<&'static Shell> {
        SHELL.get_or_init(load).as_ref()
    }
    fn load() -> Option<Shell> {
        // Each pointer is copied out before the library moves into the Shell that keeps
        // it loaded.
        unsafe {
            let lib = libloading::Library::new("libgtk-layer-shell.so.0").ok()?;
            let is_supported: unsafe extern "C" fn() -> c_int = *lib.get(b"gtk_layer_is_supported\0").ok()?;
            let is_layer_window: unsafe extern "C" fn(Win) -> c_int = *lib.get(b"gtk_layer_is_layer_window\0").ok()?;
            let init_for_window: unsafe extern "C" fn(Win) = *lib.get(b"gtk_layer_init_for_window\0").ok()?;
            let set_namespace: unsafe extern "C" fn(Win, *const c_char) = *lib.get(b"gtk_layer_set_namespace\0").ok()?;
            let set_layer: unsafe extern "C" fn(Win, c_int) = *lib.get(b"gtk_layer_set_layer\0").ok()?;
            let set_monitor: unsafe extern "C" fn(Win, *mut c_void) = *lib.get(b"gtk_layer_set_monitor\0").ok()?;
            let set_anchor: unsafe extern "C" fn(Win, c_int, c_int) = *lib.get(b"gtk_layer_set_anchor\0").ok()?;
            let set_margin: unsafe extern "C" fn(Win, c_int, c_int) = *lib.get(b"gtk_layer_set_margin\0").ok()?;
            let set_keyboard_mode: Option<unsafe extern "C" fn(Win, c_int)> = lib.get(b"gtk_layer_set_keyboard_mode\0").ok().map(|f| *f);
            Some(Shell { _lib: lib, is_supported, is_layer_window, init_for_window, set_namespace, set_layer, set_monitor, set_anchor, set_margin, set_keyboard_mode })
        }
    }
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
        set_size(win, w, h)?;
    }
    Ok(())
}
pub fn forget(label: &str) {
    ASPECT.lock().unwrap().remove(label);
    ASKED.lock().unwrap().remove(label);
    AT.lock().unwrap().remove(label);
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
    fn wayland_pins_get_layers_and_spots_from_the_layer_shell() {
        let without = wayland_abilities(false, true, false);
        assert_eq!((without.layers, without.position, without.own_moves), (false, false, false));
        let with = wayland_abilities(false, true, true);
        assert_eq!((with.layers, with.position, with.every_desktop, with.grip, with.own_moves), (true, true, true, true, true));
        let x11 = wayland_abilities(false, false, false);
        assert_eq!((x11.layers, x11.own_moves), (true, false));
        assert!(!wayland_abilities(true, false, false).grip, "the Mac moves with ⌥-drag");
    }

    #[test]
    fn a_layer_surface_anchors_to_the_display_under_its_middle() {
        let displays = [(0., 0., 2560., 1440.), (2560., 0., 2560., 720.)];
        // On the second display, 100 in from its corner.
        assert_eq!(anchor(2660., 50., 400., 200., &displays), Some((1, 100., 50.)));
        // Dragged past the right edge: kept inside.
        assert_eq!(anchor(4900., 600., 400., 200., &displays), Some((1, 2160., 520.)));
        // Off every display, above the first: the nearest, at its top.
        assert_eq!(anchor(100., -900., 400., 200., &displays), Some((0, 100., 0.)));
        // Bigger than its display: pinned to the corner.
        assert_eq!(anchor(2600., 10., 3000., 900., &displays), Some((1, 0., 0.)));
        assert_eq!(anchor(0., 0., 10., 10., &[]), None);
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
