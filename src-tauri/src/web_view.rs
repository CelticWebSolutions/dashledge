//! Web pages on the Edge: the `webview` capability.
//!
//! Most pages people want on the Edge (Grafana, Home Assistant, a router's or NAS's admin
//! page) refuse to load in a frame, and a sign-in can't live in a package view's opaque
//! origin. So a package that declares `webview` gets a native web view Dashledge lays over
//! its frame on the Edge window, showing the address the user typed in the setting the
//! manifest's `webview.address` names (`page_address` checks it).
//!
//! The view is built with wry directly, not as a Tauri webview: a Tauri webview carries
//! Tauri's IPC and the app's own URL schemes, and a page there could ask for channel data
//! meant for the dashboard. This one has no IPC, no custom schemes, no downloads and its own
//! website data store, kept apart from the app's: macOS 14 and later give it a store of its
//! own (`STORE`), Windows a WebView2 profile folder under the app data. Navigation is limited
//! to web pages (`page_navigation_allowed`), and a page that opens a window loads it here.
//!
//! The dashboard owns placement: `web_views_sync` gets the rectangles of every web page tile
//! on screen and shows those views, hiding the rest. It sends an empty list whenever anything
//! should be on top, such as a sheet or the page selector, since a native view covers the
//! dashboard's own content. On the Mac and Linux the Edge's touches go to the dashboard, which
//! routes those over a web page here (`web_view_input`); `web_view.js` replays them in the
//! page. On Windows the touchscreen stays the system's, so a tap reaches the page natively.
//!
//! Text goes in through the shared touch keyboard: after a tap the page reports the focused
//! field (`Field`), and `web_view_type` types the text back only while the page still has
//! the origin the keyboard showed.
//!
//! Linux isn't supported yet: Tauri's window there holds its webview in a GTK box, and wry
//! can lay a child over it only on X11.
use serde::{Deserialize, Serialize};

/// The most web views kept at once. Hidden ones beyond it close, oldest first.
pub const MAX_VIEWS: usize = 6;
/// A view hidden this long closes; showing it again loads the page afresh.
pub const IDLE_CLOSE_SECS: u64 = 15 * 60;
/// The most sign-in windows open at once.
pub const MAX_SIGN_INS: usize = 3;
/// The website data store every web page view shares on macOS 14 and later, apart from the
/// app's own. Fixed, so sign-ins survive restarts.
pub const STORE: [u8; 16] = [0x6b, 0x1f, 0x3c, 0x52, 0x9e, 0x0d, 0x4a, 0x7e, 0xb1, 0x5c, 0x2d, 0x86, 0x0f, 0x44, 0xd3, 0x19];

const KIT: &str = include_str!("web_view.js");

/// One web page tile on screen, from the dashboard. The rectangle is in the Edge window's
/// logical pixels. `id` names the placement's feed and viewer, so Rust checks the package
/// declared `webview`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewSpec {
    pub feed: String,
    pub viewer: String,
    pub address: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default = "one")]
    pub zoom: f64,
}
fn one() -> f64 {
    1.0
}

/// A spec that passed `check`: the page normalized, the rectangle and zoom in range.
#[derive(Clone, Debug, PartialEq)]
pub struct Placed {
    pub id: String,
    pub feed: String,
    pub viewer: String,
    pub address: String,
    pub rect: (f64, f64, f64, f64),
    pub zoom: f64,
}

fn token(value: &str, what: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 80 || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(format!("Invalid {what}"));
    }
    Ok(())
}

/// Check one tile's spec. Rectangles stay inside a large display and zoom between 25% and 300%.
pub fn check(spec: &ViewSpec) -> Result<Placed, String> {
    token(&spec.feed, "widget")?;
    token(&spec.viewer, "viewer")?;
    let address = dashledge_package_core::manifest::page_address(&spec.address).map_err(String::from)?;
    let finite = [spec.x, spec.y, spec.w, spec.h].iter().all(|v| v.is_finite());
    if !finite || spec.w < 8.0 || spec.h < 8.0 || spec.w > 16384.0 || spec.h > 16384.0 || spec.x.abs() > 16384.0 || spec.y.abs() > 16384.0 {
        return Err("Invalid web page rectangle".into());
    }
    let zoom = if spec.zoom.is_finite() { spec.zoom.clamp(0.25, 3.0) } else { 1.0 };
    Ok(Placed {
        id: format!("{}:{}", spec.feed, spec.viewer),
        feed: spec.feed.clone(),
        viewer: spec.viewer.clone(),
        address,
        rect: (spec.x.round(), spec.y.round(), spec.w.round(), spec.h.round()),
        zoom,
    })
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DragPhase {
    Start,
    Move,
    End,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub enum Key {
    Escape,
    Enter,
    Tab,
}

/// What a touch or a control does in the page. Points are in the view's own logical
/// pixels, from its top-left corner.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Input {
    Tap { x: f64, y: f64 },
    Scroll { x: f64, y: f64, dx: f64, dy: f64 },
    Drag { phase: DragPhase, x: f64, y: f64 },
    Key { key: Key },
    Back,
    Forward,
    Reload,
    Home,
    /// Report the focused text field, as after a tap Windows delivered natively.
    Field,
}

fn point_ok(values: &[f64]) -> bool {
    values.iter().all(|v| v.is_finite() && v.abs() <= 16384.0)
}

/// The script that replays `input` in the page, or `None` when Rust does it itself
/// (reload, home) or the input is out of range.
pub fn input_script(input: &Input, zoom: f64) -> Option<String> {
    let op = match input {
        Input::Tap { x, y } if point_ok(&[*x, *y]) => serde_json::json!({"kind": "tap", "x": x, "y": y}),
        Input::Scroll { x, y, dx, dy } if point_ok(&[*x, *y, *dx, *dy]) => {
            serde_json::json!({"kind": "scroll", "x": x, "y": y, "dx": dx, "dy": dy})
        }
        Input::Drag { phase, x, y } if point_ok(&[*x, *y]) => serde_json::json!({"kind": "drag", "phase": phase, "x": x, "y": y}),
        Input::Key { key } => serde_json::json!({"kind": "key", "key": key}),
        Input::Back => serde_json::json!({"kind": "back"}),
        Input::Forward => serde_json::json!({"kind": "forward"}),
        Input::Field => serde_json::json!({"kind": "field"}),
        _ => return None,
    };
    let mut op = op;
    op["zoom"] = serde_json::json!(zoom);
    Some(kit_call(&op))
}

/// The script that types `text` into the focused field, then submits it when asked.
pub fn type_script(text: &str, submit: bool) -> String {
    kit_call(&serde_json::json!({"kind": "type", "text": text, "submit": submit}))
}

fn kit_call(op: &serde_json::Value) -> String {
    // The op is JSON, so nothing in it can break out of the call. The file's opening
    // comment stays out of the page.
    let kit = KIT.find("(function").map_or(KIT, |at| &KIT[at..]);
    format!("({})({})", kit.trim(), op)
}

/// The longest text the keyboard types into a page.
pub const TYPE_MAX: usize = 1024;

/// A focused text field in a page, for the touch keyboard. `origin` comes from the web
/// view's own URL, never from the page.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Field {
    pub kind: String,
    pub label: String,
    pub value: String,
    pub origin: String,
}

const FIELD_KINDS: &[&str] = &["text", "search", "email", "url", "tel", "password", "number", "textarea", "editable"];

fn clean(text: &str, limit: usize) -> String {
    let mut out: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>();
    out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    out.chars().take(limit).collect()
}

/// Read the page's answer about its focused field. The page wrote it, so every part is
/// checked: a known kind, a short label without control characters, a bounded value, and
/// never a password's value.
pub fn parse_field(answer: &str, origin: &str) -> Option<Field> {
    #[derive(Deserialize)]
    struct Raw {
        kind: String,
        #[serde(default)]
        label: String,
        #[serde(default)]
        value: String,
    }
    if answer.len() > 64 * 1024 || origin.is_empty() {
        return None;
    }
    let raw: Raw = serde_json::from_str(answer).ok()?;
    if !FIELD_KINDS.contains(&raw.kind.as_str()) {
        return None;
    }
    let value = if raw.kind == "password" {
        String::new()
    } else {
        raw.value.chars().filter(|c| !c.is_control() || *c == '\n').take(TYPE_MAX).collect()
    };
    Some(Field { kind: raw.kind, label: clean(&raw.label, 80), value, origin: origin.to_string() })
}

/// The origin of a page's URL, as the keyboard names it, or `None` for anything but a web page.
pub fn origin_of(url: &str) -> Option<String> {
    let parsed = tauri::Url::parse(url).ok()?;
    matches!(parsed.scheme(), "http" | "https").then(|| parsed.origin().ascii_serialization())
}

/// How long after a real click to ask the page which field it focused.
pub const FIELD_AFTER_CLICK_MS: u64 = 120;

/// The mouse events a tap makes on the Mac (`web_view.m`): (kind, x, y), where 0 moves the
/// pointer, 1 presses and 3 releases. `None` for any other input, or a point out of range.
pub fn tap_steps(input: &Input) -> Option<Vec<(i32, f64, f64)>> {
    let Input::Tap { x, y } = *input else { return None };
    point_ok(&[x, y]).then(|| [0, 1, 3].into_iter().map(|kind| (kind, x, y)).collect())
}

/// How the Mac plays a drag a double tap handed to the page. The page says which, at the
/// drag's start (`grab_script`): an area that scrolls inside the page's own scroll (a table,
/// a list) is `Scroll`, a trackpad scroll that stays where the finger first touched, as two
/// fingers on a trackpad do. Anything else (a map, a chart, a slider) is `Mouse`, a held
/// mouse button that follows the finger, so a map pans rather than zooms.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DragMode {
    Scroll,
    Mouse,
}

/// A handed-over drag in progress. `mode` is `None` until the page has answered.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PageDrag {
    pub at: (f64, f64),
    pub last: (f64, f64),
    pub began: bool,
    pub mode: Option<DragMode>,
}

/// One native event for a drag: a trackpad scroll step (x, y, dx, dy, phase, with phase 1 to
/// begin, 2 to continue and 4 to end, as CGScrollPhase numbers them), or a mouse step (kind,
/// x, y, as `tap_steps`, with 2 for a drag).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DragStep {
    Wheel(f64, f64, f64, f64, i32),
    Mouse(i32, f64, f64),
}

/// The page's answer to `grab_script`.
pub fn drag_mode_of(answer: Option<&str>) -> DragMode {
    match answer.and_then(|json| serde_json::from_str::<String>(json).ok()).as_deref() {
        Some("scroll") => DragMode::Scroll,
        _ => DragMode::Mouse,
    }
}

/// A drag starts at `x`, `y`; it waits for the page to say how it plays. `false` for a point
/// out of range.
pub fn drag_begin(drag: &mut Option<PageDrag>, x: f64, y: f64) -> bool {
    if !point_ok(&[x, y]) {
        *drag = None;
        return false;
    }
    *drag = Some(PageDrag { at: (x, y), last: (x, y), began: false, mode: None });
    true
}

/// The page answered for the drag that started at `at`. A mouse drag presses there, and
/// catches up with the finger if it has already moved. Nothing if that drag is over.
pub fn drag_mode(drag: &mut Option<PageDrag>, at: (f64, f64), mode: DragMode) -> Vec<DragStep> {
    let Some(d) = drag.as_mut().filter(|d| d.at == at && d.mode.is_none()) else { return vec![] };
    d.mode = Some(mode);
    if mode == DragMode::Scroll {
        d.last = d.at;
        return vec![];
    }
    let mut steps = vec![DragStep::Mouse(0, at.0, at.1), DragStep::Mouse(1, at.0, at.1)];
    if d.last != d.at {
        steps.push(DragStep::Mouse(2, d.last.0, d.last.1));
    }
    steps
}

/// The native events for one move or the end of a drag.
pub fn drag_step(drag: &mut Option<PageDrag>, phase: DragPhase, x: f64, y: f64) -> Vec<DragStep> {
    if !point_ok(&[x, y]) {
        return vec![];
    }
    match phase {
        DragPhase::Start => {
            drag_begin(drag, x, y);
            vec![]
        }
        DragPhase::Move => {
            let Some(d) = drag.as_mut() else { return vec![] };
            let (dx, dy) = (x - d.last.0, y - d.last.1);
            d.last = (x, y);
            match d.mode {
                None => vec![],
                Some(DragMode::Mouse) => vec![DragStep::Mouse(2, x, y)],
                Some(DragMode::Scroll) => {
                    let phase = if d.began { 2 } else { 1 };
                    d.began = true;
                    vec![DragStep::Wheel(d.at.0, d.at.1, dx, dy, phase)]
                }
            }
        }
        DragPhase::End => match drag.take() {
            Some(PageDrag { mode: Some(DragMode::Mouse), .. }) => vec![DragStep::Mouse(3, x, y)],
            Some(PageDrag { mode: Some(DragMode::Scroll), began: true, at, .. }) => vec![DragStep::Wheel(at.0, at.1, 0.0, 0.0, 4)],
            _ => vec![],
        },
    }
}

/// The script that asks the page how a drag starting at `x`, `y` plays (`DragMode`).
pub fn grab_script(x: f64, y: f64, zoom: f64) -> Option<String> {
    point_ok(&[x, y]).then(|| kit_call(&serde_json::json!({"kind": "grab", "x": x, "y": y, "zoom": zoom})))
}

/// The title of a sign-in window: the page's host, or the address if it has none.
pub fn sign_in_title(address: &str) -> String {
    let host = tauri::Url::parse(address).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_else(|| clean(address, 80));
    format!("Sign in to {host}")
}

/// Text the keyboard may type: bounded, and only a textarea keeps line breaks.
pub fn typed_text(text: &str) -> String {
    text.chars().filter(|c| !c.is_control() || *c == '\n').take(TYPE_MAX).collect()
}

/// Which hidden views to close: those hidden longer than `IDLE_CLOSE_SECS`, then the
/// longest-hidden beyond `MAX_VIEWS`. `views` are (id, shown, seconds since last shown).
pub fn to_close(views: &[(String, bool, u64)]) -> Vec<String> {
    let mut close: Vec<String> = views.iter().filter(|(_, shown, idle)| !shown && *idle >= IDLE_CLOSE_SECS).map(|v| v.0.clone()).collect();
    let mut hidden: Vec<&(String, bool, u64)> = views.iter().filter(|(id, shown, _)| !shown && !close.contains(id)).collect();
    hidden.sort_by(|a, b| b.2.cmp(&a.2));
    let mut left = views.len() - close.len();
    for view in hidden {
        if left <= MAX_VIEWS {
            break;
        }
        close.push(view.0.clone());
        left -= 1;
    }
    close
}

#[cfg(any(target_os = "macos", windows))]
mod native {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Manager};
    use wry::dpi::{LogicalPosition, LogicalSize};
    use wry::{Rect, WebView, WebViewBuilder};

    pub struct Live {
        pub view: WebView,
        pub feed: String,
        pub viewer: String,
        pub address: String,
        pub zoom: f64,
        pub rect: (f64, f64, f64, f64),
        pub shown: bool,
        pub seen: Instant,
        /// The Edge window it was built in: one built in an earlier window closes.
        pub parent: isize,
    }

    thread_local! {
        static LIVE: RefCell<HashMap<String, Live>> = RefCell::new(HashMap::new());
        #[cfg(windows)]
        static CONTEXT: RefCell<Option<wry::WebContext>> = const { RefCell::new(None) };
    }

    fn bounds(rect: (f64, f64, f64, f64)) -> Rect {
        Rect { position: LogicalPosition::new(rect.0, rect.1).into(), size: LogicalSize::new(rect.2, rect.3).into() }
    }

    fn edge_window(app: &AppHandle) -> Option<tauri::Window> {
        app.get_webview_window("main").map(|w| w.as_ref().window())
    }

    fn handle_of(window: &tauri::Window) -> isize {
        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
        match window.window_handle().map(|h| h.as_raw()) {
            #[cfg(target_os = "macos")]
            Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as isize,
            #[cfg(windows)]
            Ok(RawWindowHandle::Win32(h)) => h.hwnd.get(),
            _ => 0,
        }
    }

    /// Run `f` on the main thread, where every web view lives, and wait for its answer.
    pub async fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "The web page didn’t answer".to_string())
    }

    #[cfg(target_os = "macos")]
    mod front {
        use objc2::msg_send;
        use objc2::rc::Retained;
        use objc2::runtime::{AnyClass, AnyObject};
        /// The app in front before a web view is built: building one brings Dashledge
        /// forward, which would take the keyboard from whatever the user is typing in.
        pub fn current() -> Option<Retained<AnyObject>> {
            unsafe {
                let workspace: *mut AnyObject = msg_send![AnyClass::get(c"NSWorkspace")?, sharedWorkspace];
                let app: *mut AnyObject = msg_send![workspace, frontmostApplication];
                Retained::retain(app)
            }
        }
        pub fn restore(app: Option<Retained<AnyObject>>) {
            let Some(app) = app else { return };
            unsafe {
                let me: *mut AnyObject = msg_send![AnyClass::get(c"NSRunningApplication").unwrap(), currentApplication];
                let same: bool = msg_send![&*app, isEqual: me];
                if same {
                    return;
                }
                if let Some(ns_app) = AnyClass::get(c"NSApplication") {
                    let shared: *mut AnyObject = msg_send![ns_app, sharedApplication];
                    let yields: bool = msg_send![shared, respondsToSelector: objc2::sel!(yieldActivationToApplication:)];
                    if yields {
                        let _: () = msg_send![shared, yieldActivationToApplication: &*app];
                    }
                }
                // NSApplicationActivateIgnoringOtherApps is ignored from macOS 14; 0 asks politely.
                let _: bool = msg_send![&*app, activateWithOptions: 0usize];
            }
        }
    }

    fn configure<'a>(b: WebViewBuilder<'a>, address: &str, rect: (f64, f64, f64, f64), load_here: impl Fn(String) + 'static) -> WebViewBuilder<'a> {
        b.with_url(address)
            .with_bounds(bounds(rect))
            .with_visible(true)
            .with_devtools(cfg!(debug_assertions))
            .with_background_color((0, 0, 0, 255))
            .with_accept_first_mouse(true)
            .with_back_forward_navigation_gestures(false)
            .with_focused(false)
            .with_navigation_handler(|url| dashledge_package_core::manifest::page_navigation_allowed(&url))
            .with_new_window_req_handler(move |url, _| {
                if url.starts_with("http") && dashledge_package_core::manifest::page_navigation_allowed(&url) {
                    load_here(url);
                }
                wry::NewWindowResponse::Deny
            })
            .with_download_started_handler(|_, _| false)
    }

    fn build(app: &AppHandle, window: &tauri::Window, id: &str, placed: &Placed) -> Result<WebView, String> {
        // A window the page opens loads in this view instead, on the main thread.
        let load_here = {
            let app = app.clone();
            let id = id.to_string();
            move |url: String| {
                let id = id.clone();
                let _ = app.run_on_main_thread(move || {
                    LIVE.with(|live| {
                        if let Some(v) = live.borrow().get(&id) {
                            let _ = v.view.load_url(&url);
                        }
                    });
                });
            }
        };
        build_view(app, window, &placed.address, placed.rect, false, load_here)
    }

    /// A page view in `window`, in the web page data store every view shares. A view for the
    /// Edge leaves the keyboard where it was; a sign-in window's view takes it.
    fn build_view(app: &AppHandle, window: &tauri::Window, address: &str, rect: (f64, f64, f64, f64), focused: bool, load_here: impl Fn(String) + 'static) -> Result<WebView, String> {
        // `configure` is called in each branch: the builder borrows Windows's WebContext only
        // while the view is built, which a closure shared by both branches can't express.
        #[cfg(target_os = "macos")]
        {
            use wry::WebViewBuilderExtDarwin;
            let _ = app;
            let front = if focused { None } else { front::current() };
            let built = configure(WebViewBuilder::new(), address, rect, load_here)
                .with_focused(focused)
                .with_data_store_identifier(STORE)
                .build_as_child(window);
            front::restore(front);
            built.map_err(|e| e.to_string())
        }
        #[cfg(windows)]
        {
            CONTEXT.with(|context| {
                let mut context = context.borrow_mut();
                if context.is_none() {
                    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("web-pages");
                    *context = Some(wry::WebContext::new(Some(dir)));
                }
                let context = context.as_mut().unwrap();
                configure(WebViewBuilder::new_with_web_context(context), address, rect, load_here)
                    .with_focused(focused)
                    .build_as_child(window)
                    .map_err(|e| e.to_string())
            })
        }
    }

    // ---- Real mouse events on the Mac ----

    #[cfg(target_os = "macos")]
    extern "C" {
        fn ew_page_mouse(view: *mut std::ffi::c_void, kind: i32, x: f64, y: f64);
        fn ew_page_wheel(view: *mut std::ffi::c_void, x: f64, y: f64, dx: f64, dy: f64, phase: i32);
    }

    #[cfg(target_os = "macos")]
    thread_local! {
        /// The handed-over drag in progress on each page (`drag_step`).
        static DRAGS: RefCell<HashMap<String, Option<PageDrag>>> = RefCell::new(HashMap::new());
    }

    #[cfg(target_os = "macos")]
    fn with_drag<T>(id: &str, f: impl FnOnce(&mut Option<PageDrag>) -> T) -> T {
        DRAGS.with(|drags| {
            let mut drags = drags.borrow_mut();
            drags.retain(|key, _| LIVE.with(|live| live.borrow().contains_key(key)) || key == id);
            f(drags.entry(id.to_string()).or_default())
        })
    }

    /// Play a drag's native events on the page's WKWebView (`web_view.m`). Main thread.
    #[cfg(target_os = "macos")]
    fn play(id: &str, steps: Vec<DragStep>) -> Result<(), String> {
        use wry::WebViewExtMacOS;
        if steps.is_empty() {
            return Ok(());
        }
        with_view(id, |v| {
            let view = v.view.webview();
            let ptr = objc2::rc::Retained::as_ptr(&view) as *mut std::ffi::c_void;
            for step in steps {
                match step {
                    DragStep::Wheel(x, y, dx, dy, phase) => unsafe { ew_page_wheel(ptr, x, y, dx, dy, phase) },
                    DragStep::Mouse(kind, x, y) => unsafe { ew_page_mouse(ptr, kind, x, y) },
                }
            }
        })
    }

    /// A handed-over drag starts; it waits for the page to say how it plays. Main thread.
    #[cfg(target_os = "macos")]
    pub fn drag_begin(id: &str, x: f64, y: f64) -> bool {
        with_drag(id, |d| super::drag_begin(d, x, y))
    }

    /// The page answered for the drag that started at `at`. Main thread.
    #[cfg(target_os = "macos")]
    pub fn drag_mode(id: &str, at: (f64, f64), mode: DragMode) -> Result<(), String> {
        let steps = with_drag(id, |d| super::drag_mode(d, at, mode));
        play(id, steps)
    }

    /// One move or the end of a handed-over drag. Main thread.
    #[cfg(target_os = "macos")]
    pub fn drag(id: &str, phase: DragPhase, x: f64, y: f64) -> Result<(), String> {
        let steps = with_drag(id, |d| drag_step(d, phase, x, y));
        play(id, steps)
    }

    /// Replay a tap as the mouse makes it (`web_view.m`), so the page gets trusted events from
    /// WebKit, not ones a script made. Runs on the main thread. Each step is (kind, x, y): 0
    /// moves, 1 presses, 3 releases, in the view's own points.
    #[cfg(target_os = "macos")]
    pub fn mouse(id: &str, steps: &[(i32, f64, f64)]) -> Result<(), String> {
        use wry::WebViewExtMacOS;
        with_view(id, |v| {
            let view = v.view.webview();
            let ptr = objc2::rc::Retained::as_ptr(&view) as *mut std::ffi::c_void;
            for &(kind, x, y) in steps {
                unsafe { ew_page_mouse(ptr, kind, x, y) };
            }
        })
    }

    // ---- Signing in in a window ----

    thread_local! {
        /// The sign-in windows open now, by window label.
        static SIGN_INS: RefCell<HashMap<String, WebView>> = RefCell::new(HashMap::new());
    }

    /// Open `address` in a window of its own on the computer, in the Edge's web page data
    /// store, so the user signs in with the keyboard and the Edge's page stays signed in.
    /// Closing the window reloads the Edge's pages. Runs on the main thread.
    pub fn sign_in(app: &AppHandle, address: String) -> Result<(), String> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(1);
        if SIGN_INS.with(|s| s.borrow().len()) >= MAX_SIGN_INS {
            return Err("Close a sign-in window first".into());
        }
        let label = format!("web-sign-in-{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let win = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("web-sign-in.html".into()))
            .title(sign_in_title(&address))
            .inner_size(1100.0, 780.0)
            .min_inner_size(480.0, 360.0)
            .center()
            .focused(true)
            .build()
            .map_err(|e| e.to_string())?;
        let window = win.as_ref().window();
        let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
        let load_here = {
            let app = app.clone();
            let label = label.clone();
            move |url: String| {
                let label = label.clone();
                let _ = app.run_on_main_thread(move || {
                    SIGN_INS.with(|s| {
                        if let Some(v) = s.borrow().get(&label) {
                            let _ = v.load_url(&url);
                        }
                    });
                });
            }
        };
        let view = match build_view(app, &window, &address, (0.0, 0.0, size.width, size.height), true, load_here) {
            Ok(view) => view,
            Err(e) => {
                let _ = win.destroy();
                return Err(e);
            }
        };
        SIGN_INS.with(|s| s.borrow_mut().insert(label.clone(), view));
        let resized = window.clone();
        win.on_window_event(move |event| match event {
            tauri::WindowEvent::Resized(size) => {
                let size = size.to_logical::<f64>(resized.scale_factor().unwrap_or(1.0));
                SIGN_INS.with(|s| {
                    if let Some(v) = s.borrow().get(&label) {
                        let _ = v.set_bounds(bounds((0.0, 0.0, size.width, size.height)));
                    }
                });
            }
            tauri::WindowEvent::Destroyed => {
                // The Edge's pages pick up the sign-in.
                if SIGN_INS.with(|s| s.borrow_mut().remove(&label)).is_some() {
                    LIVE.with(|live| {
                        for v in live.borrow().values() {
                            let _ = v.view.reload();
                        }
                    });
                }
            }
            _ => {}
        });
        Ok(())
    }

    /// Show the views in `placed`, at their rectangles, and hide every other one. Runs on
    /// the main thread. Returns the IDs shown.
    pub fn sync(app: &AppHandle, placed: Vec<Placed>) -> Vec<String> {
        let Some(window) = edge_window(app) else { return Vec::new() };
        let parent = handle_of(&window);
        let now = Instant::now();
        LIVE.with(|live| {
            let mut live = live.borrow_mut();
            // Views from an Edge window that has since closed went with it.
            live.retain(|_, v| v.parent == parent);
            let wanted: Vec<String> = placed.iter().map(|p| p.id.clone()).collect();
            for (id, v) in live.iter_mut() {
                if v.shown && !wanted.contains(id) {
                    let _ = v.view.set_visible(false);
                    v.shown = false;
                }
            }
            let mut shown = Vec::new();
            for p in placed {
                if let Some(v) = live.get_mut(&p.id) {
                    if v.address != p.address {
                        let _ = v.view.load_url(&p.address);
                        v.address = p.address.clone();
                    }
                    if v.rect != p.rect {
                        let _ = v.view.set_bounds(bounds(p.rect));
                        v.rect = p.rect;
                    }
                    if (v.zoom - p.zoom).abs() > 0.001 {
                        let _ = v.view.zoom(p.zoom);
                        v.zoom = p.zoom;
                    }
                    if !v.shown {
                        let _ = v.view.set_visible(true);
                        v.shown = true;
                    }
                    v.seen = now;
                    shown.push(p.id);
                    continue;
                }
                if live.len() >= MAX_VIEWS + 2 {
                    continue;
                }
                match build(app, &window, &p.id, &p) {
                    Ok(view) => {
                        if (p.zoom - 1.0).abs() > 0.001 {
                            let _ = view.zoom(p.zoom);
                        }
                        live.insert(p.id.clone(), Live { view, feed: p.feed, viewer: p.viewer, address: p.address, zoom: p.zoom,
                            rect: p.rect, shown: true, seen: now, parent });
                        shown.push(p.id);
                    }
                    Err(e) => crate::log(&format!("web page: couldn’t open a view: {e}")),
                }
            }
            let state: Vec<(String, bool, u64)> = live.iter().map(|(id, v)| (id.clone(), v.shown, now.duration_since(v.seen).as_secs())).collect();
            for id in to_close(&state) {
                live.remove(&id);
            }
            shown
        })
    }

    /// Close every view a placement's feed and viewer opened, as its widget closes.
    pub fn close_for(feed: &str, viewer: &str) {
        LIVE.with(|live| live.borrow_mut().retain(|_, v| !(v.feed == feed && v.viewer == viewer)));
    }

    fn with_view<T>(id: &str, f: impl FnOnce(&Live) -> T) -> Result<T, String> {
        LIVE.with(|live| live.borrow().get(id).map(f).ok_or_else(|| "That web page isn’t open".to_string()))
    }

    /// Evaluate `script` in the view and hand back its JSON answer (`None` without one).
    pub async fn ask(app: &AppHandle, id: String, script: impl FnOnce(&Live) -> Option<String> + Send + 'static) -> Result<Option<(String, String)>, String> {
        // rules-allow: unbounded-queue a oneshot holds a single answer
        let (tx, rx) = tokio::sync::oneshot::channel::<(String, String)>();
        let started = on_main(app, move || {
            with_view(&id, |v| {
                let Some(script) = script(v) else { return Ok(false) };
                let url = v.view.url().unwrap_or_default();
                let tx = std::sync::Mutex::new(Some(tx));
                v.view
                    .evaluate_script_with_callback(&script, move |answer| {
                        if let Some(tx) = tx.lock().unwrap().take() {
                            let _ = tx.send((answer, url.clone()));
                        }
                    })
                    .map(|_| true)
                    .map_err(|e| e.to_string())
            })?
        })
        .await??;
        if !started {
            return Ok(None);
        }
        match tokio::time::timeout(Duration::from_secs(3), rx).await {
            Ok(Ok(answer)) => Ok(Some(answer)),
            _ => Ok(None),
        }
    }

    pub async fn control(app: &AppHandle, id: String, input: Input) -> Result<(), String> {
        on_main(app, move || {
            with_view(&id, |v| match input {
                Input::Reload => v.view.reload().map_err(|e| e.to_string()),
                Input::Home => v.view.load_url(&v.address).map_err(|e| e.to_string()),
                _ => Ok(()),
            })?
        })
        .await?
    }

    pub async fn url(app: &AppHandle, id: String) -> Result<String, String> {
        on_main(app, move || with_view(&id, |v| v.view.url().unwrap_or_default())).await?
    }
}

/// Every command answers only the Edge window: the preview, desktop pins and Settings show
/// the address instead.
fn edge_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Web pages show only on the Edge".into())
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
const UNSUPPORTED: &str = "Web pages show on the Edge on macOS and Windows";

/// Show the web page tiles on screen at their rectangles, and hide every other view. An
/// empty list hides them all. Returns the views shown, as `feed:viewer`.
#[tauri::command]
pub async fn web_views_sync(app: tauri::AppHandle, window: tauri::Window, views: Vec<ViewSpec>) -> Result<Vec<String>, String> {
    edge_only(&window)?;
    if views.len() > MAX_VIEWS {
        return Err(format!("At most {MAX_VIEWS} web pages show at once"));
    }
    let mut placed = Vec::new();
    for spec in &views {
        let p = check(spec)?;
        crate::package_connector::webview_granted(&p.feed, &p.viewer)?;
        placed.push(p);
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        let handle = app.clone();
        native::on_main(&app, move || native::sync(&handle, placed)).await
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, placed);
        if views.is_empty() { Ok(Vec::new()) } else { Err(UNSUPPORTED.into()) }
    }
}

/// Replay a touch or a control in a web page. A tap, or `field`, answers with the text field
/// it focused, for the touch keyboard.
#[tauri::command]
pub async fn web_view_input(app: tauri::AppHandle, window: tauri::Window, feed: String, viewer: String, input: Input) -> Result<Option<Field>, String> {
    edge_only(&window)?;
    token(&feed, "widget")?;
    token(&viewer, "viewer")?;
    #[cfg(any(target_os = "macos", windows))]
    {
        let id = format!("{feed}:{viewer}");
        if matches!(input, Input::Reload | Input::Home) {
            native::control(&app, id, input).await?;
            return Ok(None);
        }
        // On the Mac a tap is a real click, and a handed-over drag a real trackpad scroll or
        // mouse drag, as the page says at its start (`DragMode`). A tap then asks which field
        // it focused, once WebKit has delivered the click.
        #[cfg(target_os = "macos")]
        if let Input::Drag { phase, x, y } = input {
            if phase != DragPhase::Start {
                native::on_main(&app, move || native::drag(&id, phase, x, y)).await??;
                return Ok(None);
            }
            let bid = id.clone();
            if !native::on_main(&app, move || native::drag_begin(&bid, x, y)).await? {
                return Ok(None);
            }
            let answer = native::ask(&app, id.clone(), move |v| grab_script(x, y, v.zoom)).await?;
            let mode = drag_mode_of(answer.as_ref().map(|(json, _)| json.as_str()));
            native::on_main(&app, move || native::drag_mode(&id, (x, y), mode)).await??;
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        if let Some(steps) = tap_steps(&input) {
            let mid = id.clone();
            native::on_main(&app, move || native::mouse(&mid, &steps)).await??;
            tokio::time::sleep(std::time::Duration::from_millis(FIELD_AFTER_CLICK_MS)).await;
            let answer = native::ask(&app, id, |v| input_script(&Input::Field, v.zoom)).await?;
            return Ok(answer.and_then(|(json, url)| parse_field(&json, &origin_of(&url)?)));
        }
        let wants_field = matches!(input, Input::Tap { .. } | Input::Field);
        let answer = native::ask(&app, id, move |v| input_script(&input, v.zoom)).await?;
        if !wants_field {
            return Ok(None);
        }
        Ok(answer.and_then(|(json, url)| parse_field(&json, &origin_of(&url)?)))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, input);
        Err(UNSUPPORTED.into())
    }
}

/// Type `text` into the page's focused field, only while the page still has `origin`, the
/// one the keyboard showed. `submit` presses Enter after it.
#[tauri::command]
pub async fn web_view_type(app: tauri::AppHandle, window: tauri::Window, feed: String, viewer: String, origin: String, text: String, submit: bool) -> Result<bool, String> {
    edge_only(&window)?;
    token(&feed, "widget")?;
    token(&viewer, "viewer")?;
    #[cfg(any(target_os = "macos", windows))]
    {
        let id = format!("{feed}:{viewer}");
        let now = native::url(&app, id.clone()).await?;
        if origin_of(&now).as_deref() != Some(origin.as_str()) {
            return Err("The page changed before the text went in".into());
        }
        let text = typed_text(&text);
        let answer = native::ask(&app, id, move |v| {
            // Checked again on the main thread, right before the script runs.
            (origin_of(&v.view.url().unwrap_or_default()).as_deref() == Some(origin.as_str())).then(|| type_script(&text, submit))
        })
        .await?;
        Ok(answer.is_some_and(|(json, _)| json.trim() == "true"))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, origin, text, submit);
        Err(UNSUPPORTED.into())
    }
}

/// Open a web page in a window of its own on this computer, sharing the Edge's web page data,
/// so the user signs in with the keyboard and the Edge's pages stay signed in. Only Settings
/// asks, from a placement's or a widget's web page address.
#[tauri::command]
pub async fn web_view_sign_in(app: tauri::AppHandle, window: tauri::Window, address: String) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Sign in from Settings".into());
    }
    let address = dashledge_package_core::manifest::page_address(&address).map_err(String::from)?;
    #[cfg(any(target_os = "macos", windows))]
    {
        let handle = app.clone();
        native::on_main(&app, move || native::sign_in(&handle, address)).await?
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, address);
        Err(UNSUPPORTED.into())
    }
}

/// A placement's widget closed: close its web view.
pub fn close(app: &tauri::AppHandle, feed: &str, viewer: &str) {
    #[cfg(any(target_os = "macos", windows))]
    {
        let (feed, viewer) = (feed.to_string(), viewer.to_string());
        let _ = app.run_on_main_thread(move || native::close_for(&feed, &viewer));
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, feed, viewer);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> ViewSpec {
        ViewSpec { feed: "f-1".into(), viewer: "4b6e-aa".into(), address: "grafana.lan/d/x?kiosk".into(), x: 10.4, y: 0.0, w: 1280.0, h: 720.0, zoom: 1.0 }
    }

    #[test]
    fn a_spec_is_checked_and_normalized() {
        let p = check(&spec()).unwrap();
        assert_eq!(p.id, "f-1:4b6e-aa");
        assert_eq!(p.address, "https://grafana.lan/d/x?kiosk");
        assert_eq!(p.rect, (10.0, 0.0, 1280.0, 720.0));
        assert_eq!(check(&ViewSpec { zoom: 9.0, ..spec() }).unwrap().zoom, 3.0);
        assert_eq!(check(&ViewSpec { zoom: f64::NAN, ..spec() }).unwrap().zoom, 1.0);
        for bad in [
            ViewSpec { address: "file:///etc/passwd".into(), ..spec() },
            ViewSpec { address: "http://tauri.localhost/edge.html".into(), ..spec() },
            ViewSpec { address: "https://me:pw@example.com".into(), ..spec() },
            ViewSpec { feed: "../x".into(), ..spec() },
            ViewSpec { viewer: String::new(), ..spec() },
            ViewSpec { w: 2.0, ..spec() },
            ViewSpec { h: f64::INFINITY, ..spec() },
            ViewSpec { x: 1e9, ..spec() },
        ] {
            assert!(check(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn specs_refuse_unknown_fields() {
        let raw = serde_json::json!({"feed": "f", "viewer": "v", "address": "https://a.b", "x": 0, "y": 0, "w": 9, "h": 9, "script": "x"});
        assert!(serde_json::from_value::<ViewSpec>(raw).is_err());
    }

    #[test]
    fn input_scripts_carry_only_json() {
        let s = input_script(&Input::Tap { x: 12.0, y: 30.5 }, 1.25).unwrap();
        assert!(s.starts_with("((function (op)"));
        assert!(s.ends_with(r#"({"kind":"tap","x":12.0,"y":30.5,"zoom":1.25})"#), "{}", &s[s.len() - 80..]);
        assert!(input_script(&Input::Tap { x: f64::NAN, y: 0.0 }, 1.0).is_none());
        assert!(input_script(&Input::Scroll { x: 0.0, y: 0.0, dx: 1e9, dy: 0.0 }, 1.0).is_none());
        assert!(input_script(&Input::Reload, 1.0).is_none());
        assert!(input_script(&Input::Home, 1.0).is_none());
        assert!(input_script(&Input::Key { key: Key::Escape }, 1.0).unwrap().contains(r#""key":"Escape""#));
        let raw: Input = serde_json::from_value(serde_json::json!({"kind": "drag", "phase": "move", "x": 1, "y": 2})).unwrap();
        assert_eq!(raw, Input::Drag { phase: DragPhase::Move, x: 1.0, y: 2.0 });
        assert!(serde_json::from_value::<Input>(serde_json::json!({"kind": "eval", "js": "x"})).is_err());
        assert!(serde_json::from_value::<Input>(serde_json::json!({"kind": "key", "key": "F12"})).is_err());
        // Typed text is JSON in the call, so quotes and script tags stay text.
        let t = type_script("\"});alert(1)//</script>", true);
        assert!(t.ends_with(r#"({"kind":"type","submit":true,"text":"\"});alert(1)//</script>"})"#), "{}", &t[t.len() - 80..]);
    }

    #[test]
    fn a_field_answer_is_checked() {
        let f = parse_field(r#"{"kind":"email","label":"  E-mail\naddress ","value":"me@x.org"}"#, "https://grafana.lan").unwrap();
        assert_eq!(f, Field { kind: "email".into(), label: "E-mail address".into(), value: "me@x.org".into(), origin: "https://grafana.lan".into() });
        let p = parse_field(r#"{"kind":"password","label":"Password","value":"hunter2"}"#, "https://a.b").unwrap();
        assert_eq!(p.value, "");
        assert!(parse_field(r#"{"kind":"file","label":"x"}"#, "https://a.b").is_none());
        assert!(parse_field("null", "https://a.b").is_none());
        assert!(parse_field("true", "https://a.b").is_none());
        assert!(parse_field(r#"{"kind":"text"}"#, "").is_none());
        let long = parse_field(&serde_json::json!({"kind": "text", "label": "l".repeat(500), "value": "v".repeat(5000)}).to_string(), "https://a.b").unwrap();
        assert_eq!((long.label.chars().count(), long.value.chars().count()), (80, TYPE_MAX));
    }

    #[test]
    fn origins_are_web_origins() {
        assert_eq!(origin_of("https://grafana.lan:3000/d/x?y").as_deref(), Some("https://grafana.lan:3000"));
        assert_eq!(origin_of("about:blank"), None);
        assert_eq!(origin_of("tauri://localhost/"), None);
        assert_eq!(typed_text("a\u{0}b\nc").as_str(), "ab\nc");
        assert_eq!(typed_text(&"x".repeat(5000)).len(), TYPE_MAX);
    }

    #[test]
    fn a_tap_on_the_mac_is_a_real_click() {
        assert_eq!(tap_steps(&Input::Tap { x: 12.0, y: 30.5 }), Some(vec![(0, 12.0, 30.5), (1, 12.0, 30.5), (3, 12.0, 30.5)]));
        assert_eq!(tap_steps(&Input::Tap { x: f64::NAN, y: 0.0 }), None);
        assert_eq!(tap_steps(&Input::Tap { x: 1e9, y: 0.0 }), None);
        assert_eq!(tap_steps(&Input::Scroll { x: 0.0, y: 0.0, dx: 0.0, dy: 5.0 }), None);
        assert_eq!(tap_steps(&Input::Drag { phase: DragPhase::Start, x: 0.0, y: 0.0 }), None);
    }

    #[test]
    fn a_handed_over_drag_over_a_scrolling_area_is_a_trackpad_scroll_where_it_began() {
        use DragStep::Wheel;
        let mut drag = None;
        assert!(drag_begin(&mut drag, 100.0, 200.0));
        assert_eq!(drag_mode(&mut drag, (100.0, 200.0), DragMode::Scroll), vec![]);
        assert_eq!(drag_step(&mut drag, DragPhase::Move, 104.0, 190.0), vec![Wheel(100.0, 200.0, 4.0, -10.0, 1)]);
        assert_eq!(drag_step(&mut drag, DragPhase::Move, 110.0, 185.0), vec![Wheel(100.0, 200.0, 6.0, -5.0, 2)]);
        assert_eq!(drag_step(&mut drag, DragPhase::End, 110.0, 185.0), vec![Wheel(100.0, 200.0, 0.0, 0.0, 4)]);
        assert_eq!(drag, None);
        // A move or an end without a start sends nothing; a scroll that never moved ends quietly.
        assert_eq!(drag_step(&mut drag, DragPhase::Move, 1.0, 1.0), vec![]);
        assert_eq!(drag_step(&mut drag, DragPhase::End, 1.0, 1.0), vec![]);
        drag_begin(&mut drag, 5.0, 5.0);
        drag_mode(&mut drag, (5.0, 5.0), DragMode::Scroll);
        assert_eq!(drag_step(&mut drag, DragPhase::End, 5.0, 5.0), vec![]);
        assert!(!drag_begin(&mut drag, f64::INFINITY, 5.0));
    }

    #[test]
    fn a_handed_over_drag_over_a_map_is_a_held_mouse_button_that_follows_the_finger() {
        use DragStep::Mouse;
        let mut drag = None;
        drag_begin(&mut drag, 50.0, 60.0);
        // Moves before the page answers only move the finger; the press catches up with it.
        assert_eq!(drag_step(&mut drag, DragPhase::Move, 58.0, 64.0), vec![]);
        assert_eq!(drag_mode(&mut drag, (50.0, 60.0), DragMode::Mouse), vec![Mouse(0, 50.0, 60.0), Mouse(1, 50.0, 60.0), Mouse(2, 58.0, 64.0)]);
        assert_eq!(drag_step(&mut drag, DragPhase::Move, 70.0, 80.0), vec![Mouse(2, 70.0, 80.0)]);
        assert_eq!(drag_step(&mut drag, DragPhase::End, 72.0, 81.0), vec![Mouse(3, 72.0, 81.0)]);
        // An answer for a drag that has ended, or for an older one, does nothing.
        assert_eq!(drag_mode(&mut drag, (50.0, 60.0), DragMode::Mouse), vec![]);
        drag_begin(&mut drag, 1.0, 1.0);
        assert_eq!(drag_mode(&mut drag, (50.0, 60.0), DragMode::Mouse), vec![]);
        // A drag that ends before the page answers never presses.
        assert_eq!(drag_step(&mut drag, DragPhase::End, 1.0, 1.0), vec![]);
        assert_eq!(drag_mode(&mut drag, (1.0, 1.0), DragMode::Mouse), vec![]);
    }

    #[test]
    fn the_page_says_how_a_drag_plays_and_a_mouse_drag_is_the_fallback() {
        assert_eq!(drag_mode_of(Some("\"scroll\"")), DragMode::Scroll);
        assert_eq!(drag_mode_of(Some("\"drag\"")), DragMode::Mouse);
        assert_eq!(drag_mode_of(Some("null")), DragMode::Mouse);
        assert_eq!(drag_mode_of(None), DragMode::Mouse);
        assert!(grab_script(1.0, 2.0, 1.0).unwrap().contains("\"kind\":\"grab\""));
        assert_eq!(grab_script(f64::NAN, 2.0, 1.0), None);
    }

    #[test]
    fn a_sign_in_window_is_named_for_its_host() {
        assert_eq!(sign_in_title("https://grafana.lan:3000/d/x?kiosk"), "Sign in to grafana.lan");
        assert_eq!(sign_in_title("https://10.0.0.5/"), "Sign in to 10.0.0.5");
    }

    #[test]
    fn idle_and_surplus_views_close() {
        let v = |id: &str, shown, idle| (id.to_string(), shown, idle);
        assert!(to_close(&[v("a", true, 99_999), v("b", false, 10)]).is_empty());
        assert_eq!(to_close(&[v("a", false, IDLE_CLOSE_SECS), v("b", false, 10)]), vec!["a".to_string()]);
        let mut many: Vec<_> = (0..MAX_VIEWS).map(|i| v(&format!("s{i}"), true, 0)).collect();
        many.push(v("old", false, 100));
        many.push(v("new", false, 5));
        assert_eq!(to_close(&many), vec!["old".to_string(), "new".to_string()]);
    }
}
