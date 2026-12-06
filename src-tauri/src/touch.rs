//! Touch support for the Edge on macOS.
//!
//! The Edge's touch panel shows up as its own USB touchscreen. macOS can't tie
//! a touchscreen to a display, so it maps every touch onto the *main* display
//! (a tap on the Edge clicks the same spot on your main screen).
//!
//! So Edge Deck takes the touchscreen over while it runs:
//! 1. Opens the touch device with "seize" (exclusive access). macOS stops
//!    turning touches into mouse clicks on the main display.
//! 2. Reads each touch's position itself (0..1 across the panel).
//! 3. Hands Down / Move / Up events, in Edge pixels, to a callback that
//!    delivers them straight into the Edge Deck window. The mouse never moves.
//!
//! Needs Input Monitoring permission (macOS asks once).
//!
//! On Linux the same takeover reads the panel's evdev nodes and grabs them
//! (`EVIOCGRAB`), so the compositor stops turning touches into pointer input
//! anywhere. Reading needs access to the nodes: the .deb installs a udev rule
//! that gives it to the signed-in user, and Settings shows the rule otherwise.
// The Mac and Linux drive this module; elsewhere its logic compiles but nothing calls it.
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]

use std::collections::HashMap;

/// A rectangle in global screen points (CoreGraphics coordinates).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: i32,
}

/// One touch event, in pixels relative to the Edge's top-left corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TouchEvent {
    Down(f64, f64),
    Move(f64, f64),
    Up(f64, f64),
}

/// The touch controller in the XENEON Edge.
pub const TOUCH_VENDOR_ID: i64 = 0x27c0;
pub const TOUCH_PRODUCT_ID: i64 = 0x0859;

/// The USB vendor and product IDs of the touchscreen to take over. 0 for either
/// means Automatic: the Edge's own controller. Automatic never falls back to
/// another touchscreen, because taking one over takes it away from macOS.
pub fn target_device(vendor: u16, product: u16) -> (i64, i64) {
    if vendor == 0 || product == 0 {
        (TOUCH_VENDOR_ID, TOUCH_PRODUCT_ID)
    } else {
        (vendor as i64, product as i64)
    }
}

/// The touchscreen chosen in Settings (see `target_device`).
#[allow(dead_code)]
fn chosen_device() -> (i64, i64) {
    let g = crate::general::general_settings();
    target_device(g.touch_vendor, g.touch_product)
}

/// Map a raw HID value onto 0..1 using the element's logical range.
pub fn normalize(v: i64, min: i64, max: i64) -> f64 {
    if max <= min {
        return 0.0;
    }
    ((v - min) as f64 / (max - min) as f64).clamp(0.0, 1.0)
}

/// What one HID value reports about a finger.
#[derive(Clone, Copy, Debug)]
pub enum Field {
    X(f64),
    Y(f64),
    Pressed(bool),
}

#[derive(Default, Clone, Copy, Debug)]
struct Contact {
    x: f64,
    y: f64,
    down: bool,
}

/// Turns raw per-finger HID values into one stream of Down/Move/Up for the
/// first finger. Values arrive one element at a time, so `flush` (called a
/// few ms after values stop arriving) decides what happened.
#[derive(Default, Debug)]
pub struct Tracker {
    contacts: HashMap<usize, Contact>,
    primary: Option<usize>,
    last: Option<(f64, f64)>,
}

impl Tracker {
    /// Record one value. `finger` identifies the finger's HID collection.
    pub fn update(&mut self, finger: usize, field: Field) {
        let c = self.contacts.entry(finger).or_default();
        match field {
            Field::X(x) => c.x = x,
            Field::Y(y) => c.y = y,
            Field::Pressed(d) => c.down = d,
        }
    }

    /// Emit at most one event, scaled to an Edge of `w` x `h` pixels.
    #[cfg(test)]
    pub fn flush(&mut self, w: f64, h: f64) -> Option<TouchEvent> {
        self.flush_rotated(w,h,0)
    }
    fn flush_rotated(&mut self,w:f64,h:f64,rotation:i32)->Option<TouchEvent> {
        let px = |c: &Contact| {
            let (x,y)=oriented(c.x,c.y,rotation);
            ((x*w).min((w-1.).max(0.)),(y*h).min((h-1.).max(0.)))
        };
        match self.primary {
            None => {
                let (&id, c) = self.contacts.iter().filter(|(_, c)| c.down).min_by_key(|(id, _)| **id)?;
                let p = px(c);
                self.primary = Some(id);
                self.last = Some(p);
                Some(TouchEvent::Down(p.0, p.1))
            }
            Some(id) => {
                let c = *self.contacts.get(&id)?;
                if !c.down {
                    self.primary = None;
                    let (x, y) = self.last.take().unwrap_or(px(&c));
                    return Some(TouchEvent::Up(x, y));
                }
                let p = px(&c);
                let moved = self.last.map(|l| (l.0 - p.0).abs() + (l.1 - p.1).abs() >= 1.0).unwrap_or(true);
                if moved {
                    self.last = Some(p);
                    Some(TouchEvent::Move(p.0, p.1))
                } else {
                    None
                }
            }
        }
    }
}

/// Linux input event types and codes the touch reader uses (linux/input-event-codes.h).
pub mod evdev {
    pub const EV_SYN: u16 = 0x00;
    pub const EV_KEY: u16 = 0x01;
    pub const EV_ABS: u16 = 0x03;
    pub const SYN_REPORT: u16 = 0;
    pub const BTN_TOUCH: u16 = 0x14a;
    pub const ABS_X: u16 = 0x00;
    pub const ABS_Y: u16 = 0x01;
    pub const ABS_MT_SLOT: u16 = 0x2f;
    pub const ABS_MT_POSITION_X: u16 = 0x35;
    pub const ABS_MT_POSITION_Y: u16 = 0x36;
    pub const ABS_MT_TRACKING_ID: u16 = 0x39;
}

/// Turns one evdev node's events into `Tracker` updates. Multitouch panels use
/// slots (type B); older single-touch ones report ABS_X/ABS_Y and BTN_TOUCH.
#[derive(Clone, Copy, Debug)]
pub struct EvdevReader {
    /// Keeps each node's fingers apart in the shared tracker.
    pub base: usize,
    pub multitouch: bool,
    pub x: (i64, i64),
    pub y: (i64, i64),
    slot: usize,
}

impl EvdevReader {
    pub fn new(base: usize, multitouch: bool, x: (i64, i64), y: (i64, i64)) -> Self {
        EvdevReader { base, multitouch, x, y, slot: 0 }
    }

    /// Record one event. True at the end of a frame (SYN_REPORT): time to flush.
    pub fn feed(&mut self, tracker: &mut Tracker, kind: u16, code: u16, value: i32) -> bool {
        use evdev::*;
        let finger = self.base + self.slot;
        let v = value as i64;
        match (kind, code, self.multitouch) {
            (EV_SYN, SYN_REPORT, _) => return true,
            (EV_ABS, ABS_MT_SLOT, true) => self.slot = value.clamp(0, 63) as usize,
            (EV_ABS, ABS_MT_TRACKING_ID, true) => tracker.update(finger, Field::Pressed(value >= 0)),
            (EV_ABS, ABS_MT_POSITION_X, true) | (EV_ABS, ABS_X, false) => {
                tracker.update(finger, Field::X(normalize(v, self.x.0, self.x.1)))
            }
            (EV_ABS, ABS_MT_POSITION_Y, true) | (EV_ABS, ABS_Y, false) => {
                tracker.update(finger, Field::Y(normalize(v, self.y.0, self.y.1)))
            }
            (EV_KEY, BTN_TOUCH, false) => tracker.update(finger, Field::Pressed(value != 0)),
            _ => {}
        }
        false
    }
}

/// Whether a sysfs `properties` bitmap (hex words, most significant first) has
/// INPUT_PROP_DIRECT: the device is a touchscreen rather than a touchpad.
pub fn direct_input(properties: &str) -> bool {
    properties.split_whitespace().last().and_then(|w| u64::from_str_radix(w, 16).ok()).is_some_and(|bits| bits & 0x2 != 0)
}

/// The Edge's bounds in global screen points (macOS's own coordinates, which
/// already account for each display's scaling). None if it isn't connected.
/// Off the Mac, each display's position and size divided by its own scale, as
/// `monitors()` reports them, so Settings finds the Edge among them.
pub fn edge_rect() -> Option<Rect> {
    #[cfg(target_os = "macos")]
    return mac::edge_rect();
    #[cfg(not(target_os = "macos"))]
    {
        let d = other::edge()?;
        Some(Rect { x: d.x, y: d.y, w: d.w, h: d.h, rotation: 0 })
    }
}

/// Whether a display this shape is an Edge: at least `EDGE_MIN_ASPECT` wide to tall,
/// either way round.
pub fn edge_shaped(w: f64, h: f64) -> bool {
    w.min(h) > 0. && w.max(h) / w.min(h) >= crate::EDGE_MIN_ASPECT
}

/// One display as Windows or Linux reports it through Tauri: the system's own name
/// for it (Windows' `\\.\DISPLAY2`, the model on Linux), and its bounds in pixels.
#[cfg_attr(target_os = "macos", allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
pub struct Screen {
    pub raw: Option<String>,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub scale: f64,
    pub main: bool,
}

/// A display as Settings lists it, off the Mac.
#[cfg_attr(target_os = "macos", allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    /// What Settings saves to choose it: the system's name, numbered when two match.
    pub id: String,
    pub name: String,
    /// Bounds divided by the display's own scale, like the Mac's points.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub main: bool,
    /// Its place in the system's list, which GTK numbers monitors by.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub index: usize,
    /// Its top-left corner and size in pixels, where Windows puts the window before
    /// full screen, so it fills this display and no other.
    pub px: i32,
    pub py: i32,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub pw: u32,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub ph: u32,
}

/// Names and IDs for the displays, in the order the system lists them. Windows names
/// them `\\.\DISPLAYn`, which Settings shows as Display n; Linux gives the model.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn displays(screens: &[Screen]) -> Vec<Display> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    screens.iter().enumerate().map(|(i, s)| {
        let raw = s.raw.as_deref().map(str::trim).filter(|r| !r.is_empty() && r.len() <= 128);
        let number = raw.and_then(|r| r.strip_prefix(r"\\.\DISPLAY")).filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let base_id = raw.map(str::to_string).unwrap_or_else(|| format!("display-{}", i + 1));
        let base_name = match (number, raw) {
            (Some(n), _) => format!("Display {n}"),
            (None, Some(r)) => r.to_string(),
            (None, None) => format!("Display {}", i + 1),
        };
        let count = seen.entry(base_id.clone()).or_insert(0);
        *count += 1;
        let (id, name) = if *count == 1 { (base_id, base_name) } else { (format!("{base_id}#{count}"), format!("{base_name} ({count})")) };
        let scale = if s.scale.is_finite() && s.scale > 0. { s.scale } else { 1. };
        let at = |v: f64| (v / scale).round();
        Display { id, name, x: at(s.x as f64), y: at(s.y as f64), w: at(s.w as f64), h: at(s.h as f64), main: s.main, index: i, px: s.x, py: s.y, pw: s.w, ph: s.h }
    }).collect()
}

/// The display to show on: the one chosen in Settings (none while it's disconnected),
/// else the largest Edge-shaped one. The same rule as the Mac's.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn pick_edge<'a>(list: &'a [Display], selected: &str) -> Option<&'a Display> {
    list.iter()
        .filter(|d| if selected.is_empty() { edge_shaped(d.w, d.h) } else { d.id == selected })
        .max_by(|a, b| (a.w * a.h).total_cmp(&(b.w * b.h)))
}

/// Off the Mac: the displays, from Tauri. Read on the main thread, which GTK needs;
/// Tauri runs the read at once when this is already the main thread.
#[cfg(not(target_os = "macos"))]
pub(crate) mod other {
    use super::{displays, pick_edge, Display, Screen};

    pub fn screens() -> Vec<Screen> {
        let Some(handle) = crate::APP.get().cloned() else { return Vec::new() };
        crate::on_main_thread(move || {
            let main = handle.primary_monitor().ok().flatten().map(|m| (*m.position(), *m.size()));
            handle.available_monitors().unwrap_or_default().iter().map(|m| Screen {
                raw: m.name().cloned(),
                x: m.position().x,
                y: m.position().y,
                w: m.size().width,
                h: m.size().height,
                scale: m.scale_factor(),
                main: main == Some((*m.position(), *m.size())),
            }).collect::<Vec<_>>()
        })
        .unwrap_or_default()
    }
    pub fn list() -> Vec<Display> {
        displays(&screens())
    }
    pub fn edge() -> Option<Display> {
        let list = list();
        pick_edge(&list, &crate::general::general_settings().display).cloned()
    }
    pub fn monitors() -> Vec<serde_json::Value> {
        list().into_iter().map(|d| serde_json::json!({"id": d.id, "name": d.name,
            "width": d.w, "height": d.h, "x": d.x, "y": d.y, "main": d.main})).collect()
    }
}

/// Whether touch takeover is working, for the UI and the log.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "camelCase")]
pub enum TouchStatus {
    Starting,
    Off,
    On,
    NeedsPermission,
    Failed(String),
    Unsupported,
}

static STATUS: std::sync::Mutex<TouchStatus> = std::sync::Mutex::new(TouchStatus::Starting);

pub fn status() -> TouchStatus {
    if cfg!(any(target_os = "macos", target_os = "linux")) { STATUS.lock().unwrap().clone() } else { TouchStatus::Unsupported }
}

#[allow(dead_code)]
fn set_status(s: TouchStatus) {
    *STATUS.lock().unwrap() = s;
}

static CAPTURE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub fn enable(on:bool) {
    use std::sync::atomic::Ordering::SeqCst;
    if CAPTURE.swap(on, SeqCst)!=on {
        GENERATION.fetch_add(1,SeqCst);
        set_status(if on { TouchStatus::Starting } else { TouchStatus::Off });
    }
}
pub fn retry() { GENERATION.fetch_add(1,std::sync::atomic::Ordering::SeqCst); }

pub fn monitors()->Vec<serde_json::Value>{
    #[cfg(target_os = "macos")]
    return mac::monitors();
    #[cfg(not(target_os = "macos"))]
    other::monitors()
}

/// The touchscreens connected now, one per vendor and product, for the
/// Touchscreen picker in Settings. Empty where touch isn't taken over.
pub fn touchscreens() -> Vec<serde_json::Value> {
    #[cfg(target_os = "macos")]
    return mac::touchscreens();
    #[cfg(target_os = "linux")]
    return linux::touchscreens();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    Vec::new()
}

fn oriented(x:f64,y:f64,degrees:i32)->(f64,f64) {
    match degrees.rem_euclid(360) {
        90=>(1.-y,x), 180=>(1.-x,1.-y), 270=>(y,1.-x), _=>(x,y)
    }
}

/// Take over the touchscreen and send its events to `on_event`. Runs on its
/// own thread. No-op where touch isn't taken over (Windows).
pub fn start(on_event: impl Fn(TouchEvent) + Send + 'static) {
    #[cfg(target_os = "macos")]
    mac::start(on_event);
    #[cfg(target_os = "linux")]
    linux::start(on_event);
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = on_event;
}

/// Linux: grab the panel's evdev nodes and read them (see the module docs).
#[cfg(target_os = "linux")]
mod linux {
    use super::{direct_input, edge_rect, evdev, EvdevReader, TouchEvent, TouchStatus, Tracker};
    use std::fs::{self, File, OpenOptions};
    use std::io::{ErrorKind, Read};
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::Ordering::SeqCst;
    use std::time::{Duration, Instant};

    /// One /dev/input/event* node, as sysfs describes it.
    struct Node {
        path: PathBuf,
        vendor: i64,
        product: i64,
        name: String,
        direct: bool,
    }

    fn hex(path: &Path) -> i64 {
        fs::read_to_string(path).ok().and_then(|s| i64::from_str_radix(s.trim(), 16).ok()).unwrap_or(-1)
    }

    /// Every event node. Reading sysfs needs no permission, so this lists the
    /// panel even when its nodes can't be opened yet.
    fn nodes() -> Vec<Node> {
        let Ok(dir) = fs::read_dir("/sys/class/input") else { return Vec::new() };
        let mut out: Vec<Node> = dir
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.starts_with("event") {
                    return None;
                }
                let dev = entry.path().join("device");
                Some(Node {
                    path: Path::new("/dev/input").join(&name),
                    vendor: hex(&dev.join("id/vendor")),
                    product: hex(&dev.join("id/product")),
                    name: fs::read_to_string(dev.join("name")).unwrap_or_default().trim().to_string(),
                    direct: fs::read_to_string(dev.join("properties")).is_ok_and(|p| direct_input(&p)),
                })
            })
            .collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        out
    }

    pub fn touchscreens() -> Vec<serde_json::Value> {
        let mut seen = Vec::new();
        nodes()
            .into_iter()
            .filter(|n| n.direct && (1..=0xffff).contains(&n.vendor) && (1..=0xffff).contains(&n.product))
            .filter(|n| {
                let fresh = !seen.contains(&(n.vendor, n.product));
                seen.push((n.vendor, n.product));
                fresh
            })
            .map(|n| serde_json::json!({"vendor": n.vendor, "product": n.product, "name": n.name, "maker": ""}))
            .collect()
    }

    // ioctl numbers from asm-generic/ioctl.h: dir << 30 | size << 16 | 'E' << 8 | nr.
    const fn ioc(dir: u64, nr: u64, size: u64) -> u64 {
        (dir << 30) | (size << 16) | ((b'E' as u64) << 8) | nr
    }
    const EVIOCGRAB: u64 = ioc(1, 0x90, 4);
    const fn eviocgabs(axis: u16) -> u64 {
        ioc(2, 0x40 + axis as u64, std::mem::size_of::<AbsInfo>() as u64)
    }

    #[repr(C)]
    #[derive(Default)]
    struct AbsInfo {
        value: i32,
        minimum: i32,
        maximum: i32,
        fuzz: i32,
        flat: i32,
        resolution: i32,
    }

    /// struct input_event on 64-bit Linux: a timeval, then type, code and value.
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct InputEvent {
        sec: i64,
        usec: i64,
        kind: u16,
        code: u16,
        value: i32,
    }
    const EVENT_SIZE: usize = std::mem::size_of::<InputEvent>();

    fn axis(file: &File, code: u16) -> Option<(i64, i64)> {
        let mut info = AbsInfo::default();
        let rc = unsafe { libc::ioctl(file.as_raw_fd(), eviocgabs(code) as _, &mut info as *mut AbsInfo) };
        (rc == 0 && info.maximum > info.minimum).then_some((info.minimum as i64, info.maximum as i64))
    }

    /// An opened, grabbed node. Closing the file releases the grab.
    struct Grabbed {
        file: File,
        reader: Option<EvdevReader>,
    }

    fn grab(path: &Path) -> std::io::Result<File> {
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC).open(path)?;
        let rc = unsafe { libc::ioctl(file.as_raw_fd(), EVIOCGRAB as _, 1 as libc::c_int) };
        if rc != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(file)
    }

    /// Grab every node of the panel: a controller often adds a mouse-emulation node
    /// beside the touch one, and the system would keep moving the pointer through it.
    /// Read only the touch nodes, multitouch ones when there are any.
    fn take_over(found: &[Node]) -> Result<Vec<Grabbed>, TouchStatus> {
        let mut out = Vec::new();
        for node in found {
            match grab(&node.path) {
                Ok(file) => out.push(Grabbed { file, reader: None }),
                Err(e) if e.kind() == ErrorKind::PermissionDenied => return Err(TouchStatus::NeedsPermission),
                // Another program holds the grab already.
                Err(e) if e.raw_os_error() == Some(libc::EBUSY) => {
                    return Err(TouchStatus::Failed("another program has taken the touchscreen".into()))
                }
                Err(e) if e.raw_os_error() == Some(libc::ENODEV) || e.kind() == ErrorKind::NotFound => {
                    return Err(TouchStatus::Failed("touchscreen not found".into()))
                }
                Err(e) => return Err(TouchStatus::Failed(format!("couldn't open the touchscreen ({e})"))),
            }
        }
        let axes: Vec<_> = out
            .iter()
            .map(|g| {
                let mt = axis(&g.file, evdev::ABS_MT_POSITION_X).zip(axis(&g.file, evdev::ABS_MT_POSITION_Y));
                let st = axis(&g.file, evdev::ABS_X).zip(axis(&g.file, evdev::ABS_Y));
                (mt, st)
            })
            .collect();
        let any_mt = axes.iter().any(|(mt, _)| mt.is_some());
        for (i, (g, (mt, st))) in out.iter_mut().zip(axes).enumerate() {
            let base = i * 64;
            g.reader = match (any_mt, mt, st, found[i].direct) {
                (true, Some((x, y)), _, _) => Some(EvdevReader::new(base, true, x, y)),
                (false, _, Some((x, y)), true) => Some(EvdevReader::new(base, false, x, y)),
                _ => None,
            };
        }
        if out.iter().all(|g| g.reader.is_none()) {
            return Err(TouchStatus::Failed("the touchscreen reports no touch position".into()));
        }
        Ok(out)
    }

    fn wait(active: &dyn Fn() -> bool) {
        for _ in 0..20 {
            if !active() {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    pub fn start(on_event: impl Fn(TouchEvent) + Send + 'static) {
        std::thread::spawn(move || {
            let mut said: Option<String> = None;
            let mut logged_first = false;
            let mut say = |line: String| {
                if said.as_deref() != Some(line.as_str()) {
                    crate::log(&line);
                    said = Some(line);
                }
            };
            // Find the panel, take it over, read it until it's unplugged or Settings
            // changes, then let go and look again.
            loop {
                if !super::CAPTURE.load(SeqCst) {
                    super::set_status(TouchStatus::Off);
                    std::thread::sleep(Duration::from_millis(150));
                    continue;
                }
                let generation = super::GENERATION.load(SeqCst);
                let id = super::chosen_device();
                let active = || super::CAPTURE.load(SeqCst) && generation == super::GENERATION.load(SeqCst);
                let found: Vec<Node> = nodes().into_iter().filter(|n| (n.vendor, n.product) == id).collect();
                if found.is_empty() {
                    super::set_status(TouchStatus::Failed("touchscreen not found".into()));
                    say(format!("touch: touchscreen {:04x}:{:04x} not found (is its USB cable connected?); still looking", id.0, id.1));
                    wait(&active);
                    continue;
                }
                let mut devices = match take_over(&found) {
                    Ok(devices) => devices,
                    Err(status) => {
                        say(format!("touch: can't take over {:04x}:{:04x}: {status:?}", id.0, id.1));
                        super::set_status(status);
                        wait(&active);
                        continue;
                    }
                };
                super::set_status(TouchStatus::On);
                say(format!("touch: took over {} touch node(s) of {:04x}:{:04x}", devices.len(), id.0, id.1));

                let mut tracker = Tracker::default();
                let mut target = edge_rect();
                let mut checked = Instant::now();
                let mut buf = [InputEvent::default(); 64];
                'read: while active() {
                    let mut fds: Vec<libc::pollfd> = devices
                        .iter()
                        .map(|g| libc::pollfd { fd: g.file.as_raw_fd(), events: libc::POLLIN, revents: 0 })
                        .collect();
                    let n = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, 150) };
                    if n < 0 && std::io::Error::last_os_error().kind() != ErrorKind::Interrupted {
                        break;
                    }
                    if checked.elapsed() > Duration::from_secs(3) {
                        target = edge_rect();
                        checked = Instant::now();
                    }
                    for (g, fd) in devices.iter_mut().zip(&fds) {
                        if fd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                            say("touch: touchscreen unplugged; waiting for it to come back".into());
                            break 'read;
                        }
                        if fd.revents & libc::POLLIN == 0 {
                            continue;
                        }
                        // Drain the node: a grab keeps queuing while we're away.
                        loop {
                            let bytes = unsafe {
                                std::slice::from_raw_parts_mut(buf.as_mut_ptr().cast::<u8>(), buf.len() * EVENT_SIZE)
                            };
                            let got = match g.file.read(bytes) {
                                Ok(0) => break 'read,
                                Ok(got) => got,
                                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                                Err(_) => {
                                    say("touch: touchscreen unplugged; waiting for it to come back".into());
                                    break 'read;
                                }
                            };
                            let Some(reader) = g.reader.as_mut() else { continue };
                            for ev in &buf[..got / EVENT_SIZE] {
                                if !reader.feed(&mut tracker, ev.kind, ev.code, ev.value) {
                                    continue;
                                }
                                let Some(edge) = target else { continue };
                                while let Some(touch) = tracker.flush_rotated(edge.w, edge.h, edge.rotation) {
                                    if !logged_first {
                                        crate::log(&format!("touch: first touch received {touch:?}"));
                                        logged_first = true;
                                    }
                                    on_event(touch);
                                    if matches!(touch, TouchEvent::Move(..)) {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                // Closing the files releases the grabs.
                devices.clear();
            }
        });
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn ioctl_numbers_match_the_kernel_headers() {
            assert_eq!(super::EVIOCGRAB, 0x4004_4590);
            assert_eq!(super::eviocgabs(0x35), 0x8018_4575);
            assert_eq!(super::EVENT_SIZE, 24);
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{normalize, Field, Rect, TouchEvent, Tracker};
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::number::CFNumber;
    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopRunInMode};
    use core_foundation::string::CFString;
    use core_graphics::display::CGDisplay;
    use std::ffi::c_void;
    use std::time::Duration;

    type Ref = *mut c_void;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOServiceMatching(name: *const std::ffi::c_char) -> Ref;
        fn IOServiceGetMatchingServices(main_port: u32, matching: Ref, iter: *mut u32) -> i32;
        fn IOIteratorNext(iter: u32) -> u32;
        fn IOObjectRelease(obj: u32) -> i32;
        fn IORegistryEntryCreateCFProperty(entry: u32, key: Ref, allocator: Ref, options: u32) -> Ref;
        fn IOHIDDeviceCreate(allocator: Ref, service: u32) -> Ref;
        fn IOHIDDeviceOpen(device: Ref, options: u32) -> i32;
        fn IOHIDDeviceGetProperty(device: Ref, key: Ref) -> Ref;
        fn IOHIDDeviceRegisterInputValueCallback(
            device: Ref,
            callback: extern "C" fn(*mut c_void, i32, Ref, Ref),
            context: *mut c_void,
        );
        fn IOHIDDeviceScheduleWithRunLoop(device: Ref, run_loop: Ref, mode: Ref);
        fn IOHIDDeviceUnscheduleFromRunLoop(device: Ref, run_loop: Ref, mode: Ref);
        fn IOHIDDeviceClose(device: Ref, options: u32) -> i32;
        fn IOHIDValueGetElement(value: Ref) -> Ref;
        fn IOHIDValueGetIntegerValue(value: Ref) -> isize;
        fn IOHIDElementGetUsagePage(element: Ref) -> u32;
        fn IOHIDElementGetUsage(element: Ref) -> u32;
        fn IOHIDElementGetLogicalMin(element: Ref) -> isize;
        fn IOHIDElementGetLogicalMax(element: Ref) -> isize;
        fn IOHIDElementGetParent(element: Ref) -> Ref;
        fn IOHIDRequestAccess(request_type: u32) -> bool;
        fn IOHIDCheckAccess(request_type: u32) -> u32;
    }

    const SEIZE_DEVICE: u32 = 0x01;
    const REQUEST_LISTEN_EVENT: u32 = 1;
    /// kIOReturnNotPermitted: Input Monitoring isn't in effect for this app.
    const NOT_PERMITTED: i32 = 0xe00002e2u32 as i32;

    // HID usages.
    const PAGE_GENERIC_DESKTOP: u32 = 0x01;
    const USAGE_X: u32 = 0x30;
    const USAGE_Y: u32 = 0x31;
    const PAGE_BUTTON: u32 = 0x09;
    const PAGE_DIGITIZER: u32 = 0x0D;
    const USAGE_TIP_SWITCH: u32 = 0x42;
    const USAGE_DIGITIZER: i64 = 0x01;
    const USAGE_TOUCH_SCREEN: i64 = 0x04;

    extern "C" {
        fn ew_display_uuid(id:u32)->*mut std::ffi::c_char;
        fn ew_display_name(id:u32)->*mut std::ffi::c_char;
        fn free(p:*mut c_void);
    }
    unsafe fn owned(p:*mut std::ffi::c_char)->String {
        if p.is_null(){return String::new()}
        let s=std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned();
        free(p.cast());s
    }
    pub fn monitors()->Vec<serde_json::Value>{
        CGDisplay::active_displays().unwrap_or_default().into_iter().map(|id|{
            let display=CGDisplay::new(id);let b=display.bounds();
            // Where macOS arranges it (points, the main display's top-left at 0,0), for the
            // map of the user's displays in Settings → Display & touch.
            serde_json::json!({"id":unsafe{owned(ew_display_uuid(id))},"name":unsafe{owned(ew_display_name(id))},
                "width":b.size.width,"height":b.size.height,"x":b.origin.x,"y":b.origin.y,"main":display.is_main()})
        }).collect()
    }
    pub fn edge_rect() -> Option<Rect> {
        let selected=crate::general::general_settings().display;
        CGDisplay::active_displays().ok()?.into_iter().map(CGDisplay::new)
            .filter(|display|{
                if !selected.is_empty(){return unsafe{owned(ew_display_uuid(display.id))}==selected;}
                let s=display.bounds().size;
                super::edge_shaped(s.width,s.height)
            }).map(|display|{
                let b=display.bounds();
                Rect{x:b.origin.x,y:b.origin.y,w:b.size.width,h:b.size.height,rotation:display.rotation().round() as i32}
            }).max_by(|a,b|(a.w*a.h).total_cmp(&(b.w*b.h)))
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDictionarySetValue(dict: Ref, key: Ref, value: Ref);
        fn CFRelease(obj: Ref);
    }

    /// Visit each IOKit service of `class`, filtered to one USB vendor and product
    /// when `only` is given. Every service object is released after `visit`.
    unsafe fn each_service(class: &std::ffi::CStr, only: Option<(i64, i64)>, mut visit: impl FnMut(u32)) {
        let matching = IOServiceMatching(class.as_ptr());
        if matching.is_null() {
            return;
        }
        if let Some((vendor, product)) = only {
            let (vk, vv) = (CFString::new("VendorID"), CFNumber::from(vendor));
            let (pk, pv) = (CFString::new("ProductID"), CFNumber::from(product));
            CFDictionarySetValue(matching, vk.as_concrete_TypeRef() as Ref, vv.as_concrete_TypeRef() as Ref);
            CFDictionarySetValue(matching, pk.as_concrete_TypeRef() as Ref, pv.as_concrete_TypeRef() as Ref);
        }
        let mut iter = 0u32;
        // Takes ownership of `matching`.
        if IOServiceGetMatchingServices(0, matching, &mut iter) != 0 {
            return;
        }
        loop {
            let service = IOIteratorNext(iter);
            if service == 0 {
                break;
            }
            visit(service);
            IOObjectRelease(service);
        }
        IOObjectRelease(iter);
    }

    /// The touchscreen's HID interfaces, opened as devices. The caller releases each one.
    unsafe fn touch_devices(id: (i64, i64)) -> Vec<Ref> {
        let mut out = vec![];
        each_service(c"IOHIDDevice", Some(id), |service| {
            let dev = IOHIDDeviceCreate(std::ptr::null_mut(), service);
            if !dev.is_null() {
                out.push(dev);
            }
        });
        out
    }

    /// How many HID interfaces the touchscreen has, without creating a device for each:
    /// the presence checks run every few seconds, so they must not leave objects behind.
    unsafe fn touch_interface_count(id: (i64, i64)) -> usize {
        let mut count = 0;
        each_service(c"IOHIDDevice", Some(id), |_| count += 1);
        count
    }

    /// A registry property of an IOKit service, read without creating a device.
    /// The copy is released when the returned value drops.
    unsafe fn registry_property(service: u32, key: &str) -> Option<CFType> {
        let k = CFString::new(key);
        let v = IORegistryEntryCreateCFProperty(service, k.as_concrete_TypeRef() as Ref, std::ptr::null_mut(), 0);
        if v.is_null() { None } else { Some(CFType::wrap_under_create_rule(v as _)) }
    }
    unsafe fn registry_i64(service: u32, key: &str) -> i64 {
        registry_property(service, key).and_then(|v| v.downcast_into::<CFNumber>()).and_then(|n| n.to_i64()).unwrap_or(-1)
    }
    unsafe fn registry_string(service: u32, key: &str) -> String {
        let s = registry_property(service, key).and_then(|v| v.downcast_into::<CFString>()).map(|s| s.to_string()).unwrap_or_default();
        s.trim().chars().take(80).collect()
    }

    /// Every connected HID touchscreen (digitizer page, touch screen or generic
    /// digitizer usage), once per vendor and product. Settings polls this every
    /// few seconds, so it reads registry properties and opens nothing.
    pub fn touchscreens() -> Vec<serde_json::Value> {
        let mut seen = Vec::new();
        let mut out = Vec::new();
        unsafe {
            each_service(c"IOHIDDevice", None, |service| {
                if registry_i64(service, "PrimaryUsagePage") != PAGE_DIGITIZER as i64
                    || !matches!(registry_i64(service, "PrimaryUsage"), USAGE_TOUCH_SCREEN | USAGE_DIGITIZER)
                {
                    return;
                }
                let (vendor, product) = (registry_i64(service, "VendorID"), registry_i64(service, "ProductID"));
                if !(1..=0xffff).contains(&vendor) || !(1..=0xffff).contains(&product) || seen.contains(&(vendor, product)) {
                    return;
                }
                seen.push((vendor, product));
                out.push(serde_json::json!({
                    "vendor": vendor,
                    "product": product,
                    "name": registry_string(service, "Product"),
                    "maker": registry_string(service, "Manufacturer"),
                }));
            });
        }
        out
    }

    /// An integer property of a HID device (e.g. "PrimaryUsagePage").
    unsafe fn prop_i64(dev: Ref, key: &str) -> i64 {
        let k = CFString::new(key);
        let v = IOHIDDeviceGetProperty(dev, k.as_concrete_TypeRef() as Ref);
        if v.is_null() {
            return -1;
        }
        CFNumber::wrap_under_get_rule(v as _).to_i64().unwrap_or(-1)
    }

    /// HID value callback: turn one element's value into a `Field`.
    extern "C" fn on_value(ctx: *mut c_void, _result: i32, _sender: Ref, value: Ref) {
        let tracker = unsafe { &mut *(ctx as *mut Tracker) };
        unsafe {
            let el = IOHIDValueGetElement(value);
            let (page, usage) = (IOHIDElementGetUsagePage(el), IOHIDElementGetUsage(el));
            let v = IOHIDValueGetIntegerValue(value) as i64;
            let field = match (page, usage) {
                (PAGE_GENERIC_DESKTOP, USAGE_X) | (PAGE_GENERIC_DESKTOP, USAGE_Y) => {
                    let n = normalize(v, IOHIDElementGetLogicalMin(el) as i64, IOHIDElementGetLogicalMax(el) as i64);
                    if usage == USAGE_X { Field::X(n) } else { Field::Y(n) }
                }
                (PAGE_DIGITIZER, USAGE_TIP_SWITCH) | (PAGE_BUTTON, 1) => Field::Pressed(v != 0),
                _ => return,
            };
            // The parent collection identifies which finger this value is for.
            tracker.update(IOHIDElementGetParent(el) as usize, field);
        }
    }

    pub fn start(on_event: impl Fn(TouchEvent) + Send + 'static) {
        std::thread::spawn(move || unsafe {
            // Shows the Input Monitoring prompt the first time. The answer is
            // only logged: the real test is whether seizing the device works
            // (the access check can say "no" when the grant is in place).
            use std::sync::atomic::Ordering::SeqCst;
            let mut requested_generation=None;
            let tracker: *mut Tracker = Box::into_raw(Box::new(Tracker::default()));
            let run_loop = CFRunLoop::get_current().as_concrete_TypeRef() as Ref;
            let mut logged_first = false;
            let mut said_missing = false;

            // Outer loop: find the Edge, take it over, use it until it's
            // unplugged, then go back to looking. So touch works whether the
            // Edge was connected before or after the app started.
            loop {
                // The touch controller shows up as several HID interfaces (the
                // touch digitizer, a mouse-emulation interface, a vendor one).
                // Each must be seized on its own, or macOS keeps getting
                // touches from whichever one is left and moves the main pointer.
                if !super::CAPTURE.load(SeqCst) {
                    super::set_status(super::TouchStatus::Off);
                    std::thread::sleep(Duration::from_millis(150));
                    continue;
                }
                let generation=super::GENERATION.load(SeqCst);
                // Read once per pass: a change in Settings bumps the generation and
                // lands here, so the presence checks below never see a different device.
                let id=super::chosen_device();
                let active=||super::CAPTURE.load(SeqCst) && generation==super::GENERATION.load(SeqCst);
                if requested_generation!=Some(generation) {
                    IOHIDRequestAccess(REQUEST_LISTEN_EVENT);
                    IOHIDCheckAccess(REQUEST_LISTEN_EVENT);
                    requested_generation=Some(generation);
                }
                let devices = touch_devices(id);
                if devices.is_empty() {
                    super::set_status(super::TouchStatus::Failed("touchscreen not found".into()));
                    if !said_missing {
                        crate::log(&format!("touch: touchscreen {:04x}:{:04x} not found (is its USB cable connected?); still looking", id.0, id.1));
                        said_missing = true;
                    }
                    for _ in 0..20 { if !active(){break;} std::thread::sleep(Duration::from_millis(150)); }
                    continue;
                }
                said_missing = false;
                crate::log(&format!("touch: found {} touch interfaces", devices.len()));
                for &dev in &devices {
                    IOHIDDeviceRegisterInputValueCallback(dev, on_value, tracker as *mut c_void);
                    IOHIDDeviceScheduleWithRunLoop(dev, run_loop, kCFRunLoopDefaultMode as Ref);
                }

                // Seize every interface. Not permitted means Input Monitoring
                // isn't in effect yet: keep retrying so touch turns on as soon
                // as it is, without restarting the app.
                let mut seized = vec![false; devices.len()];
                let mut last: Vec<Option<i32>> = vec![None; devices.len()];
                while active() && seized.iter().any(|s| !s) {
                    for (i, &dev) in devices.iter().enumerate() {
                        if seized[i] {
                            continue;
                        }
                        let rc = IOHIDDeviceOpen(dev, SEIZE_DEVICE);
                        if last[i] != Some(rc) {
                            let (page, usage) = (prop_i64(dev, "PrimaryUsagePage"), prop_i64(dev, "PrimaryUsage"));
                            crate::log(&format!("touch: seize interface {page:#x}/{usage:#x} -> IOReturn {rc:#x}"));
                            last[i] = Some(rc);
                        }
                        seized[i] = rc == 0;
                    }
                    if seized.iter().all(|s| *s) {
                        break;
                    }
                    let not_permitted = last.iter().any(|r| *r == Some(NOT_PERMITTED));
                    super::set_status(if not_permitted {
                        super::TouchStatus::NeedsPermission
                    } else {
                        super::TouchStatus::Failed(format!("{:#x}", last.iter().flatten().find(|r| **r != 0).unwrap_or(&0)))
                    });
                    for _ in 0..20 { if !active(){break;} std::thread::sleep(Duration::from_millis(150)); }
                    if touch_interface_count(id) != devices.len() {
                        break; // unplugged while waiting; start over
                    }
                }
                if seized.iter().all(|s| *s) {
                    super::set_status(super::TouchStatus::On);
                    crate::log("touch: took over every Edge touch interface");

                    // Pump HID callbacks, then turn what arrived into touch
                    // events. Every ~3 seconds, check the Edge is still there.
                    let mut ticks = 0u32;
                    let mut target=edge_rect();
                    while active() {
                        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.008, 0);
                        if ticks%125==0 {target=edge_rect();}
                        if let Some(edge) = target {
                            while let Some(ev) = (*tracker).flush_rotated(edge.w, edge.h, edge.rotation) {
                                if !logged_first {
                                    crate::log(&format!("touch: first touch received {ev:?}"));
                                    logged_first = true;
                                }
                                on_event(ev);
                                if matches!(ev, TouchEvent::Move(..)) {
                                    break;
                                }
                            }
                        }
                        ticks += 1;
                        if ticks % 375 == 0 && touch_interface_count(id) == 0 {
                            crate::log("touch: Edge touchscreen unplugged; waiting for it to come back");
                            break;
                        }
                    }
                }
                // Let go of these interfaces before looking again.
                for (i, &dev) in devices.iter().enumerate() {
                    if seized[i] {
                        IOHIDDeviceClose(dev, 0);
                    }
                    IOHIDDeviceUnscheduleFromRunLoop(dev, run_loop, kCFRunLoopDefaultMode as Ref);
                    CFRelease(dev);
                }
                *tracker = Tracker::default();
            }
        });
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn counting_services_visits_each_one_without_creating_devices() {
            // Every Mac has one platform expert; the Edge needn't be plugged in.
            let mut count = 0;
            unsafe { super::each_service(c"IOPlatformExpertDevice", None, |service| { assert_ne!(service, 0); count += 1 }) };
            assert_eq!(count, 1);
            // Without an Edge attached both agree, and the count creates nothing to release.
            let edge = super::super::target_device(0, 0);
            let devices = unsafe { super::touch_devices(edge) };
            assert_eq!(unsafe { super::touch_interface_count(edge) }, devices.len());
            for dev in devices {
                unsafe { super::CFRelease(dev) };
            }
        }

        #[test]
        fn listing_touchscreens_reports_each_panel_once_with_valid_ids() {
            let list = super::touchscreens();
            let mut ids: Vec<_> = list.iter().map(|t| (t["vendor"].as_i64().unwrap(), t["product"].as_i64().unwrap())).collect();
            assert!(ids.iter().all(|(v, p)| (1..=0xffff).contains(v) && (1..=0xffff).contains(p)));
            let n = ids.len();
            ids.dedup();
            assert_eq!(ids.len(), n);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A type B multitouch tap as the kernel reports it: slot, tracking ID, position, frame end.
    #[test]
    fn evdev_multitouch_tap_and_drag() {
        use evdev::*;
        let mut t = Tracker::default();
        let mut r = EvdevReader::new(0, true, (0, 4095), (0, 4095));
        for (k, c, v) in [(EV_ABS, ABS_MT_SLOT, 0), (EV_ABS, ABS_MT_TRACKING_ID, 7), (EV_ABS, ABS_MT_POSITION_X, 4095), (EV_ABS, ABS_MT_POSITION_Y, 0)] {
            assert!(!r.feed(&mut t, k, c, v));
        }
        assert!(r.feed(&mut t, EV_SYN, SYN_REPORT, 0));
        assert_eq!(t.flush(2560., 720.), Some(TouchEvent::Down(2559., 0.)));
        // A second finger in slot 1 changes nothing; the first one moving does.
        for (k, c, v) in [(EV_ABS, ABS_MT_SLOT, 1), (EV_ABS, ABS_MT_TRACKING_ID, 8), (EV_ABS, ABS_MT_POSITION_X, 0),
            (EV_ABS, ABS_MT_SLOT, 0), (EV_ABS, ABS_MT_POSITION_X, 2048)] {
            r.feed(&mut t, k, c, v);
        }
        assert!(r.feed(&mut t, EV_SYN, SYN_REPORT, 0));
        assert!(matches!(t.flush(2560., 720.), Some(TouchEvent::Move(x, 0.)) if (x - 1280.3).abs() < 0.5));
        r.feed(&mut t, EV_ABS, ABS_MT_TRACKING_ID, -1);
        assert!(r.feed(&mut t, EV_SYN, SYN_REPORT, 0));
        assert!(matches!(t.flush(2560., 720.), Some(TouchEvent::Up(..))));
    }

    #[test]
    fn evdev_single_touch_uses_btn_touch_and_ignores_slots() {
        use evdev::*;
        let mut t = Tracker::default();
        let mut r = EvdevReader::new(64, false, (0, 1000), (0, 500));
        r.feed(&mut t, EV_ABS, ABS_MT_SLOT, 3);
        r.feed(&mut t, EV_ABS, ABS_X, 500);
        r.feed(&mut t, EV_ABS, ABS_Y, 250);
        r.feed(&mut t, EV_KEY, BTN_TOUCH, 1);
        r.feed(&mut t, EV_SYN, SYN_REPORT, 0);
        assert_eq!(t.flush(1000., 100.), Some(TouchEvent::Down(500., 50.)));
        r.feed(&mut t, EV_KEY, BTN_TOUCH, 0);
        assert_eq!(t.flush(1000., 100.), Some(TouchEvent::Up(500., 50.)));
    }

    #[test]
    fn direct_input_reads_the_last_properties_word() {
        assert!(direct_input("2\n"));
        assert!(direct_input("0 0 2"));
        assert!(!direct_input("1\n")); // a touchpad is a pointer device
        assert!(!direct_input(""));
    }

    #[test]
    fn automatic_means_the_edge_and_a_choice_means_that_panel() {
        assert_eq!(target_device(0, 0), (0x27c0, 0x0859));
        // Half a choice is no choice: never take over a device by vendor alone.
        assert_eq!(target_device(0x0eef, 0), (0x27c0, 0x0859));
        assert_eq!(target_device(0, 0x0001), (0x27c0, 0x0859));
        assert_eq!(target_device(0x0eef, 0x0001), (0x0eef, 0x0001));
    }

    #[test]
    fn portrait_touch_maps_both_panel_rotations(){
        let mut tracker=Tracker::default();
        tracker.update(1,Field::X(0.25)); tracker.update(1,Field::Y(0.75));tracker.update(1,Field::Pressed(true));
        assert_eq!(tracker.flush_rotated(720.,2560.,90),Some(TouchEvent::Down(180.,640.)));
        assert_eq!(tracker.flush_rotated(720.,2560.,270),Some(TouchEvent::Move(540.,1920.)));
    }

    #[test]
    fn normalize_maps_logical_range() {
        assert_eq!(normalize(0, 0, 4095), 0.0);
        assert_eq!(normalize(4095, 0, 4095), 1.0);
        assert!((normalize(2048, 0, 4096) - 0.5).abs() < 1e-9);
        assert_eq!(normalize(5, 10, 10), 0.0);
    }

    #[test]
    fn tap_emits_down_then_up_in_edge_pixels() {
        let mut t = Tracker::default();
        t.update(1, Field::X(0.5));
        t.update(1, Field::Y(0.25));
        t.update(1, Field::Pressed(true));
        assert_eq!(t.flush(2560.0, 720.0), Some(TouchEvent::Down(1280.0, 180.0)));
        assert_eq!(t.flush(2560.0, 720.0), None);
        t.update(1, Field::Pressed(false));
        assert_eq!(t.flush(2560.0, 720.0), Some(TouchEvent::Up(1280.0, 180.0)));
        assert_eq!(t.flush(2560.0, 720.0), None);
    }

    #[test]
    fn drag_emits_moves_and_ignores_second_finger() {
        let mut t = Tracker::default();
        t.update(1, Field::Pressed(true));
        t.update(1, Field::X(0.1));
        t.update(1, Field::Y(0.5));
        assert!(matches!(t.flush(1000.0, 100.0), Some(TouchEvent::Down(..))));
        t.update(2, Field::Pressed(true));
        t.update(1, Field::Y(0.8));
        assert_eq!(t.flush(1000.0, 100.0), Some(TouchEvent::Move(100.0, 80.0)));
        t.update(1, Field::Pressed(false));
        assert_eq!(t.flush(1000.0, 100.0), Some(TouchEvent::Up(100.0, 80.0)));
    }

    fn screen(raw: Option<&str>, x: i32, y: i32, w: u32, h: u32, scale: f64) -> Screen {
        Screen { raw: raw.map(str::to_string), x, y, w, h, scale, main: x == 0 && y == 0 }
    }

    #[test]
    fn windows_displays_are_numbered_like_windows_numbers_them() {
        let list = displays(&[
            screen(Some(r"\\.\DISPLAY1"), 0, 0, 3840, 2160, 1.5),
            screen(Some(r"\\.\DISPLAY2"), -2560, 2160, 2560, 720, 1.0),
        ]);
        let got: Vec<_> = list.iter().map(|d| (d.id.as_str(), d.name.as_str(), d.x, d.y, d.w, d.h, d.main)).collect();
        assert_eq!(got, vec![
            (r"\\.\DISPLAY1", "Display 1", 0., 0., 2560., 1440., true),
            (r"\\.\DISPLAY2", "Display 2", -2560., 2160., 2560., 720., false),
        ]);
        assert_eq!((list[1].px, list[1].py, list[1].index), (-2560, 2160, 1));
    }

    #[test]
    fn linux_displays_use_the_model_and_twins_get_numbers() {
        let list = displays(&[
            screen(Some("XENEON EDGE"), 0, 0, 2560, 720, 1.),
            screen(Some("DELL U2720Q"), 2560, 0, 3840, 2160, 2.),
            screen(Some("DELL U2720Q"), 6400, 0, 3840, 2160, 2.),
            screen(None, 0, 720, 1920, 1080, 1.),
            screen(Some("  "), 0, 1800, 1920, 1080, 0.),
        ]);
        let got: Vec<_> = list.iter().map(|d| (d.id.as_str(), d.name.as_str())).collect();
        assert_eq!(got, vec![
            ("XENEON EDGE", "XENEON EDGE"),
            ("DELL U2720Q", "DELL U2720Q"),
            ("DELL U2720Q#2", "DELL U2720Q (2)"),
            ("display-4", "Display 4"),
            ("display-5", "Display 5"),
        ]);
        assert_eq!((list[1].x, list[1].w), (1280., 1920.));
        assert_eq!(list[4].w, 1920., "a missing scale counts as 1");
    }

    #[test]
    fn the_edge_is_the_chosen_display_or_the_widest_edge_shaped_one() {
        let list = displays(&[
            screen(Some(r"\\.\DISPLAY1"), 0, 0, 2560, 1440, 1.),
            screen(Some(r"\\.\DISPLAY2"), 0, 1440, 1920, 540, 1.),
            screen(Some(r"\\.\DISPLAY3"), 2560, 0, 2560, 720, 1.),
            screen(Some(r"\\.\DISPLAY4"), 5120, 0, 600, 2400, 1.),
        ]);
        assert_eq!(pick_edge(&list, "").map(|d| d.name.as_str()), Some("Display 3"));
        assert_eq!(pick_edge(&list, r"\\.\DISPLAY1").map(|d| d.name.as_str()), Some("Display 1"));
        assert_eq!(pick_edge(&list, r"\\.\DISPLAY9"), None, "the chosen display is unplugged");
        assert_eq!(pick_edge(&list[..1], ""), None, "no Edge-shaped display");
        assert!(edge_shaped(720., 2560.), "an Edge stood on its end");
        assert!(!edge_shaped(0., 2560.));
    }
}
