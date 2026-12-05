//! Dock lock: keeps the macOS Dock on the main display instead of the Edge.
//!
//! macOS moves the Dock to whichever display the pointer keeps pushing against
//! on the Dock's side (with "Displays have separate Spaces" on, the default).
//! With the Edge below the main display, brushing the Edge's bottom edge with
//! the mouse pulls the Dock down onto the dashboard.
//!
//! While the setting is on, an active event tap watches pointer movement and
//! drags. When the pointer enters a thin band along the Edge's open Dock-side
//! edge, the tap rewrites the event a few points back inside the Edge, so the
//! Dock never sees the push. Holding Option lets the pointer through.
//!
//! Rules this module keeps:
//! - macOS only puts the Dock on an edge with no display beyond it. If no part
//!   of the main display's Dock-side edge is open, the lock can't help, and the
//!   tap is not armed (`NoExposedEdge`). The interval math is pure and tested.
//! - The tap's callback only reads a zone snapshot and the modifier keys. It
//!   never touches settings or enumerates displays.
//! - The band covers the open stretch end to end, corners included; a gap
//!   for a hot corner would be a gap for the Dock too. Option lets it through.
//! - The tap exists only while it has something to block. Revoking the
//!   permission while an active tap runs can freeze input system-wide, so a
//!   probe tap checks the permission every second and the real tap is torn down
//!   the moment the probe fails.
//! - Permission is requested only when the user turns the setting on.
//!
//! Touches on the Edge never reach this tap: `touch.rs` seizes the touchscreen,
//! so they don't move the pointer.
// Only the Mac drives this module; elsewhere its logic compiles but nothing calls it.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{LazyLock, Mutex};

/// A rectangle in global display points (top-left origin, like CGEvent locations).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Which screen edge the Dock lives on (`com.apple.dock` `orientation`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Bottom,
    Left,
    Right,
}

/// A stretch of the Edge's Dock-side edge the pointer may not reach.
/// `line` is the edge's coordinate (y for Bottom, x for Left/Right) and
/// `lo..hi` the stretch along it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Zone {
    pub side: Side,
    pub line: f64,
    pub lo: f64,
    pub hi: f64,
}

/// How deep the blocked band reaches into the Edge, in points.
pub const BAND: f64 = 5.0;
/// Where a blocked pointer is put back, in points inside the edge.
pub const CLAMP: f64 = 7.0;
/// Displays closer than this are touching (display origins are whole points).
const TOUCH: f64 = 0.5;

/// The parts of `rect`'s `side` edge with no other display beyond them,
/// as `(lo, hi)` stretches along the edge.
pub fn open_edge(rect: Bounds, side: Side, others: &[Bounds]) -> Vec<(f64, f64)> {
    let (line, lo, hi) = edge(rect, side);
    let mut open = vec![(lo, hi)];
    for o in others {
        let (beyond, olo, ohi) = match side {
            Side::Bottom => (o.y, o.x, o.x + o.w),
            Side::Left => (o.x + o.w, o.y, o.y + o.h),
            Side::Right => (o.x, o.y, o.y + o.h),
        };
        if (beyond - line).abs() > TOUCH {
            continue;
        }
        open = open
            .into_iter()
            .flat_map(|(a, b)| {
                let mut kept = Vec::new();
                if olo > a {
                    kept.push((a, olo.min(b)));
                }
                if ohi < b {
                    kept.push((ohi.max(a), b));
                }
                kept
            })
            .filter(|(a, b)| b - a > TOUCH)
            .collect();
    }
    open
}

fn edge(rect: Bounds, side: Side) -> (f64, f64, f64) {
    match side {
        Side::Bottom => (rect.y + rect.h, rect.x, rect.x + rect.w),
        Side::Left => (rect.x, rect.y, rect.y + rect.h),
        Side::Right => (rect.x + rect.w, rect.y, rect.y + rect.h),
    }
}

/// What the lock should do with this arrangement.
#[derive(Clone, Debug, PartialEq)]
pub enum Plan {
    /// Block these stretches of the Edge.
    Arm(Vec<Zone>),
    /// No part of the main display's Dock-side edge is open, so macOS can't
    /// keep the Dock there whatever the pointer does.
    NoExposedEdge,
    /// Nothing to do; the reason is shown to the user.
    NotNeeded(&'static str),
    /// Waiting for the arrangement to change; the reason is shown to the user.
    Paused(&'static str),
}

/// Decides what to block. `displays` holds every active display, the main
/// display and the Edge included.
///
/// The band runs the full open stretch, corners included: leaving a gap for a
/// hot corner would also leave a spot where the pointer can push the Dock over.
pub fn plan(main: Bounds, edge_display: Option<Bounds>, displays: &[Bounds], side: Side, spans_displays: bool) -> Plan {
    let Some(edge_rect) = edge_display else {
        return Plan::Paused("The Edge is disconnected.");
    };
    if spans_displays {
        return Plan::NotNeeded("macOS already keeps the Dock on your main display, because “Displays have separate Spaces” is off.");
    }
    if same(edge_rect, main) {
        return Plan::Paused("The Edge is your main display or mirrors it.");
    }
    if displays.iter().filter(|d| same(**d, edge_rect)).count() > 1 {
        return Plan::Paused("The Edge is mirroring another display.");
    }
    let others = |me: Bounds| displays.iter().copied().filter(|d| !same(*d, me)).collect::<Vec<_>>();
    if open_edge(main, side, &others(main)).is_empty() {
        return Plan::NoExposedEdge;
    }
    let (line, _, _) = edge(edge_rect, side);
    let zones: Vec<Zone> = open_edge(edge_rect, side, &others(edge_rect)).into_iter().map(|(lo, hi)| Zone { side, line, lo, hi }).collect();
    if zones.is_empty() {
        return Plan::NotNeeded("Another display covers the Edge’s Dock-side edge, so the Dock can’t move there.");
    }
    Plan::Arm(zones)
}

fn same(a: Bounds, b: Bounds) -> bool {
    (a.x - b.x).abs() <= TOUCH && (a.y - b.y).abs() <= TOUCH && (a.w - b.w).abs() <= TOUCH && (a.h - b.h).abs() <= TOUCH
}

/// Where a pointer at `(x, y)` may go: `None` if no zone holds it, else the
/// point just inside the Edge it is put back to.
pub fn hold(zones: &[Zone], x: f64, y: f64) -> Option<(f64, f64)> {
    for z in zones {
        let (along, across) = match z.side {
            Side::Bottom => (x, y),
            Side::Left | Side::Right => (y, x),
        };
        if along < z.lo || along >= z.hi {
            continue;
        }
        // The pointer never quite reaches `line` (it stops a fraction short),
        // and a fast flick may land past it, so the band reaches a little beyond.
        let inside = match z.side {
            Side::Bottom | Side::Right => across >= z.line - BAND && across < z.line + 2.0,
            Side::Left => across <= z.line + BAND && across > z.line - 2.0,
        };
        if inside {
            return Some(match z.side {
                Side::Bottom => (x, z.line - CLAMP),
                Side::Right => (z.line - CLAMP, y),
                Side::Left => (z.line + CLAMP, y),
            });
        }
    }
    None
}

/// What the lock is doing, for Settings.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "camelCase")]
pub enum Status {
    Off,
    Starting,
    Active,
    NeedsPermission,
    /// The permission looks granted, but macOS refuses the tap: usually a
    /// stale entry after the app changed.
    Stale,
    NoExposedEdge,
    NotNeeded(String),
    Paused(String),
}

/// The lock's state plus the Dock facts Settings explains it with.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub status: Status,
    pub side: Side,
    pub autohide: bool,
    /// The Privacy & Security list the permission is in on this macOS.
    pub permission: &'static str,
}

static WANT: AtomicBool = AtomicBool::new(false);
static INFO: LazyLock<Mutex<Info>> = LazyLock::new(|| {
    Mutex::new(Info { status: Status::Off, side: Side::Bottom, autohide: false, permission: permission_name() })
});

pub fn info() -> Info {
    INFO.lock().unwrap().clone()
}
fn set_status(status: Status) {
    INFO.lock().unwrap().status = status;
}

/// "Device Control and Data Access" on macOS 27 and later, "Accessibility" before.
pub fn permission_name() -> &'static str {
    static NAME: LazyLock<&'static str> = LazyLock::new(|| {
        let version = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        named_for(&version)
    });
    *NAME
}
fn named_for(version: &str) -> &'static str {
    match version.trim().split('.').next().and_then(|m| m.parse::<u32>().ok()) {
        Some(major) if major >= 27 => "Device Control and Data Access",
        _ => "Accessibility",
    }
}

/// The permission as Settings › Connections shows it: the lock's own finding
/// while it runs, otherwise what macOS reports without asking.
pub fn access() -> &'static str {
    match info().status {
        Status::Active => "allowed",
        Status::NeedsPermission | Status::Stale => "denied",
        _ if mac::allowed() => "allowed",
        _ => "unknown",
    }
}

/// Turns the lock on or off. `ask` is true only when the user has just turned
/// the setting on: then macOS is asked for the permission if it isn't granted
/// yet. Nothing else ever asks.
pub fn set_enabled(on: bool, ask: bool) {
    let was = WANT.swap(on, SeqCst);
    if on && ask && !mac::allowed() {
        std::thread::spawn(mac::request);
    }
    if !on {
        set_status(Status::Off);
    } else if !was {
        set_status(Status::Starting);
    }
}

/// Starts the lock's thread. It idles while the setting is off.
pub fn start() {
    #[cfg(target_os = "macos")]
    std::thread::Builder::new().name("dock-lock".into()).spawn(mac::run).ok();
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopRunInMode};
    use core_foundation::string::{CFString, CFStringRef};
    use core_graphics::display::CGDisplay;
    use core_graphics::event::{CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType, CallbackResult};
    use core_graphics::geometry::CGPoint;
    use std::ffi::c_void;
    use std::sync::Arc;
    use std::time::Duration;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightPostEventAccess() -> bool;
        fn CGRequestPostEventAccess() -> bool;
        fn CGEventTapIsEnabled(tap: *mut c_void) -> bool;
        fn CGEventTapEnable(tap: *mut c_void, enable: bool);
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFPreferencesCopyAppValue(key: CFStringRef, app: CFStringRef) -> *const c_void;
        fn CFPreferencesAppSynchronize(app: CFStringRef) -> bool;
    }
    const COMBINED_SESSION_STATE: i32 = 0;
    const OPTION_KEY: u64 = 0x0008_0000;

    pub fn allowed() -> bool {
        unsafe { CGPreflightPostEventAccess() }
    }
    pub fn request() {
        unsafe { CGRequestPostEventAccess() };
    }

    fn pref(app: &str, key: &str) -> Option<CFType> {
        let (app, key) = (CFString::new(app), CFString::new(key));
        let value = unsafe { CFPreferencesCopyAppValue(key.as_concrete_TypeRef(), app.as_concrete_TypeRef()) };
        (!value.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(value) })
    }
    fn flag(app: &str, key: &str) -> bool {
        pref(app, key).and_then(|v| v.downcast::<CFBoolean>()).map(bool::from).unwrap_or(false)
    }

    fn bounds(d: CGDisplay) -> Bounds {
        let b = d.bounds();
        Bounds { x: b.origin.x, y: b.origin.y, w: b.size.width, h: b.size.height }
    }

    /// Reads the arrangement and the Dock's settings, and records them for Settings.
    fn current_plan() -> Plan {
        for app in ["com.apple.dock", "com.apple.spaces"] {
            unsafe { CFPreferencesAppSynchronize(CFString::new(app).as_concrete_TypeRef()) };
        }
        let side = match pref("com.apple.dock", "orientation").and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string()).as_deref() {
            Some("left") => Side::Left,
            Some("right") => Side::Right,
            _ => Side::Bottom,
        };
        let autohide = flag("com.apple.dock", "autohide");
        {
            let mut info = INFO.lock().unwrap();
            info.side = side;
            info.autohide = autohide;
        }
        let displays: Vec<Bounds> = CGDisplay::active_displays().unwrap_or_default().into_iter().map(|id| bounds(CGDisplay::new(id))).collect();
        let edge = crate::touch::edge_rect().map(|r| Bounds { x: r.x, y: r.y, w: r.w, h: r.h });
        plan(bounds(CGDisplay::main()), edge, &displays, side, flag("com.apple.spaces", "spans-displays"))
    }

    /// Can this app create an active tap right now? The answer macOS gives
    /// in-process stays "yes" after the permission is revoked; creating a tap
    /// doesn't. The probe asks for no events and is gone at once.
    fn probe() -> bool {
        CGEventTap::new(CGEventTapLocation::Session, CGEventTapPlacement::TailAppendEventTap, CGEventTapOptions::Default, vec![CGEventType::Null], |_, _, _| CallbackResult::Keep).is_ok()
    }

    pub fn run() {
        loop {
            if !WANT.load(SeqCst) {
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            match current_plan() {
                Plan::Arm(zones) => guard(zones),
                Plan::NoExposedEdge => set_status(Status::NoExposedEdge),
                Plan::NotNeeded(why) => set_status(Status::NotNeeded(why.into())),
                Plan::Paused(why) => set_status(Status::Paused(why.into())),
            }
            if WANT.load(SeqCst) {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }

    /// Runs the tap until the setting goes off, the arrangement no longer
    /// needs it, or the permission goes away.
    fn guard(zones: Vec<Zone>) {
        let shared = Arc::new(Mutex::new(zones));
        let port: Arc<std::sync::atomic::AtomicPtr<c_void>> = Default::default();
        let (cb_zones, cb_port) = (shared.clone(), port.clone());
        let tap = CGEventTap::new(
            CGEventTapLocation::Session,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::Default,
            vec![CGEventType::MouseMoved, CGEventType::LeftMouseDragged, CGEventType::RightMouseDragged, CGEventType::OtherMouseDragged],
            move |_, kind, event| {
                // A panic must not cross into CoreGraphics; pass the event on instead.
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    if matches!(kind, CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput) {
                        let p = cb_port.load(SeqCst);
                        if !p.is_null() {
                            unsafe { CGEventTapEnable(p, true) };
                        }
                        return;
                    }
                    if unsafe { CGEventSourceFlagsState(COMBINED_SESSION_STATE) } & OPTION_KEY != 0 {
                        return;
                    }
                    let at = event.location();
                    // Never wait: if the watcher is mid-update, let this one event pass.
                    let Ok(zones) = cb_zones.try_lock() else { return };
                    if let Some((x, y)) = hold(&zones, at.x, at.y) {
                        event.set_location(CGPoint::new(x, y));
                    }
                }))
                .ok();
                CallbackResult::Keep
            },
        );
        let Ok(tap) = tap else {
            set_status(if allowed() { Status::Stale } else { Status::NeedsPermission });
            return;
        };
        let raw = tap.mach_port().as_concrete_TypeRef() as *mut c_void;
        port.store(raw, SeqCst);
        let Ok(source) = tap.mach_port().create_runloop_source(0) else { return };
        let run_loop = CFRunLoop::get_current();
        run_loop.add_source(&source, unsafe { kCFRunLoopDefaultMode });
        tap.enable();
        set_status(Status::Active);
        crate::log("dock lock: on");

        // The once-a-second checks run on their own thread, so pointer events
        // never wait behind them. `raw` stays valid until that thread is joined.
        let stop = Arc::new(AtomicBool::new(false));
        let watcher = {
            let (stop, shared, raw) = (stop.clone(), shared.clone(), raw as usize);
            std::thread::spawn(move || {
                while !stop.load(SeqCst) && WANT.load(SeqCst) {
                    std::thread::sleep(Duration::from_secs(1));
                    if !probe() {
                        set_status(Status::NeedsPermission);
                        crate::log("dock lock: permission gone; tap removed");
                        break;
                    }
                    match current_plan() {
                        Plan::Arm(zones) => *shared.lock().unwrap() = zones,
                        // Leave; the outer loop reports why.
                        _ => break,
                    }
                    if !unsafe { CGEventTapIsEnabled(raw as *mut c_void) } {
                        unsafe { CGEventTapEnable(raw as *mut c_void, true) };
                    }
                }
                stop.store(true, SeqCst);
            })
        };
        while !stop.load(SeqCst) && WANT.load(SeqCst) {
            unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.1, 0) };
        }
        stop.store(true, SeqCst);
        let _ = watcher.join();
        run_loop.remove_source(&source, unsafe { kCFRunLoopDefaultMode });
        port.store(std::ptr::null_mut(), SeqCst);
        drop(tap);
        crate::log("dock lock: off");
    }
    /// Prints what the lock would do on this Mac right now, without prompting:
    /// `cargo test --lib dock_lock::mac::this_mac -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn this_mac() {
        let displays: Vec<Bounds> = CGDisplay::active_displays().unwrap_or_default().into_iter().map(|id| bounds(CGDisplay::new(id))).collect();
        println!("displays {displays:?}\nmain {:?}\nedge {:?}", bounds(CGDisplay::main()), crate::touch::edge_rect());
        println!("permission granted (preflight) {}", allowed());
        println!("plan {:?}\ninfo {:?}", current_plan(), info());
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    pub fn allowed() -> bool {
        false
    }
    pub fn request() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn b(x: f64, y: f64, w: f64, h: f64) -> Bounds {
        Bounds { x, y, w, h }
    }
    // A 3008-point main display with the Edge (2560 × 720) centred below it.
    const MAIN: Bounds = b(0., 0., 3008., 1692.);
    const EDGE: Bounds = b(224., 1692., 2560., 720.);

    #[test]
    fn wider_main_display_keeps_open_bottom_and_arms_the_edge() {
        assert_eq!(open_edge(MAIN, Side::Bottom, &[EDGE]), vec![(0., 224.), (2784., 3008.)]);
        let Plan::Arm(zones) = plan(MAIN, Some(EDGE), &[MAIN, EDGE], Side::Bottom, false) else { panic!() };
        assert_eq!(zones, vec![Zone { side: Side::Bottom, line: 2412., lo: 224., hi: 2784. }]);
    }

    #[test]
    fn edge_covering_the_whole_bottom_leaves_no_home_for_the_dock() {
        let main = b(0., 0., 2560., 1440.);
        let edge = b(0., 1440., 2560., 720.);
        assert!(open_edge(main, Side::Bottom, &[edge]).is_empty());
        assert_eq!(plan(main, Some(edge), &[main, edge], Side::Bottom, false), Plan::NoExposedEdge);
        // A narrower main display centred over the wider Edge is covered too.
        let small = b(320., 0., 1920., 1080.);
        let under = b(0., 1080., 2560., 720.);
        assert_eq!(plan(small, Some(under), &[small, under], Side::Bottom, false), Plan::NoExposedEdge);
        // Sliding the Edge right opens a strip on the left.
        let slid = b(400., 1080., 2560., 720.);
        assert!(matches!(plan(small, Some(slid), &[small, slid], Side::Bottom, false), Plan::Arm(_)));
    }

    #[test]
    fn a_display_below_the_edge_stays_reachable() {
        let ipad = b(1000., 2412., 1000., 700.);
        let Plan::Arm(zones) = plan(MAIN, Some(EDGE), &[MAIN, EDGE, ipad], Side::Bottom, false) else { panic!() };
        assert_eq!(zones.iter().map(|z| (z.lo, z.hi)).collect::<Vec<_>>(), vec![(224., 1000.), (2000., 2784.)]);
    }

    #[test]
    fn side_docks_block_the_edges_open_side() {
        // The Edge sticks out past a narrower main display on both sides.
        let main = b(320., 0., 1920., 1080.);
        let edge = b(0., 1080., 2560., 720.);
        let Plan::Arm(zones) = plan(main, Some(edge), &[main, edge], Side::Left, false) else { panic!() };
        assert_eq!(zones, vec![Zone { side: Side::Left, line: 0., lo: 1080., hi: 1800. }]);
        assert_eq!(hold(&zones, 2., 1500.), Some((CLAMP, 1500.)));
        assert_eq!(hold(&zones, 40., 1500.), None);
    }

    #[test]
    fn the_band_reaches_the_edges_corners() {
        let wide = b(0., 0., 3000., 1440.);
        let edge = b(0., 1440., 2560., 720.);
        let Plan::Arm(zones) = plan(wide, Some(edge), &[wide, edge], Side::Bottom, false) else { panic!() };
        assert_eq!((zones[0].lo, zones[0].hi), (0., 2560.));
        assert!(hold(&zones, 0.5, 2159.5).is_some(), "the bottom-left corner holds too");
    }

    #[test]
    fn nothing_to_do_without_the_edge_or_with_one_space() {
        assert!(matches!(plan(MAIN, None, &[MAIN], Side::Bottom, false), Plan::Paused(_)));
        assert!(matches!(plan(MAIN, Some(EDGE), &[MAIN, EDGE], Side::Bottom, true), Plan::NotNeeded(_)));
        assert!(matches!(plan(MAIN, Some(MAIN), &[MAIN], Side::Bottom, false), Plan::Paused(_)));
        let mirror = b(500., 1692., 2560., 720.);
        assert!(matches!(plan(MAIN, Some(mirror), &[MAIN, mirror, mirror], Side::Bottom, false), Plan::Paused(_)));
    }

    #[test]
    fn the_band_holds_the_pointer_just_inside_the_edge() {
        let zones = [Zone { side: Side::Bottom, line: 2412., lo: 224., hi: 2784. }];
        assert_eq!(hold(&zones, 1000., 2411.5), Some((1000., 2412. - CLAMP)), "a fraction short of the edge");
        assert_eq!(hold(&zones, 1000., 2412.5), Some((1000., 2412. - CLAMP)), "a flick past it");
        assert_eq!(hold(&zones, 1000., 2412. - BAND), Some((1000., 2412. - CLAMP)));
        assert_eq!(hold(&zones, 1000., 2400.), None, "above the band");
        assert_eq!(hold(&zones, 100., 2411.), None, "outside the Edge's stretch");
        assert_eq!(hold(&zones, 1000., 1691.), None, "the main display's open bottom");
    }

    #[test]
    fn permission_is_named_for_the_macos_version() {
        assert_eq!(named_for("27.2\n"), "Device Control and Data Access");
        assert_eq!(named_for("26.4"), "Accessibility");
        assert_eq!(named_for(""), "Accessibility");
    }
}
