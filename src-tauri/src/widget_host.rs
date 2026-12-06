//! Run widget collectors while a dashboard or live preview is subscribed.
//! Each virtual directory serves the package's view plus only the output files its
//! manifest declares. Bundled packages come from `widgets/packages/`; Market Watch
//! keeps its built-in collector in `widgets/collectors/`.
use crate::connections::{endpoint, resolve, widget_credentials};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    http::{Request, Response},
    Manager,
};
use tempfile::TempDir;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    name: String,
    address: String,
    #[serde(default)]
    gpu_guests: Value,
    /// The manifest's connection type this connection was made for, if it has types.
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    source_type: Option<String>,
}

struct Feed {
    kind: String,
    sources: Vec<Source>,
    /// The package's view folder. Empty for built-in feeds, which have no view.
    assets: PathBuf,
    outputs: Vec<String>,
    commands: Vec<String>,
    directory: TempDir,
    /// The collector process; `None` for a bundled view-only package.
    child: Option<Child>,
    viewers: HashMap<String, String>,
    watchlists: HashMap<String, Vec<String>>,
    last_attached: Instant,
}
impl Drop for Feed {
    fn drop(&mut self) {
        // Kill before removing the snapshots. The pipe also closes on abnormal app exit.
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
impl Feed {
    /// A view-only feed is always running; a collector feed while its process is.
    fn running(&mut self) -> bool {
        self.child.as_mut().map_or(true, |child| child.try_wait().ok() == Some(None))
    }
    fn stdin(&mut self) -> Result<&mut std::process::ChildStdin, String> {
        self.child.as_mut().and_then(|child| child.stdin.as_mut()).ok_or_else(|| "Collector disconnected".to_string())
    }
}
static FEEDS: LazyLock<Mutex<HashMap<String, Feed>>> = LazyLock::new(Default::default);

pub fn reap_idle(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(15));
        let windows=app.webview_windows();
        FEEDS.lock().unwrap().retain(|_, feed| {
            feed.viewers.retain(|_,label| windows.contains_key(label));
            let before=feed.watchlists.len();
            feed.watchlists.retain(|v,_| feed.viewers.contains_key(v));
            if before!=feed.watchlists.len(){let _=send_watchlists(feed);}
            if !feed.viewers.is_empty(){feed.last_attached=Instant::now();}
            feed.last_attached.elapsed()<Duration::from_secs(90) && feed.running()
        });
    });
}
pub fn invalidate(kind: &str, base: &reqwest::Url) {
    crate::connections::invalidate_reading(kind,base);
    FEEDS.lock().unwrap().retain(|_, feed| {
        feed.kind != kind
            || !feed
                .sources
                .iter()
                .any(|s| endpoint(&s.address).as_ref() == Ok(base))
    });
}
pub fn restart_markets() {
    FEEDS.lock().unwrap().retain(|_, feed| feed.kind != "markets");
}
pub fn shutdown() {
    FEEDS.lock().unwrap().clear();
}
/// The Node runtime bundled with the app, which prepare-widget-runtime puts there.
const NODE: &str = if cfg!(windows) { "runtime/node.exe" } else { "runtime/node" };
fn assets(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let root = app.path().resource_dir().map_err(|e| e.to_string())?;
    let node = root.join(NODE);
    if node.is_file() {
        return Ok((root.join("widgets"), node));
    }
    #[cfg(debug_assertions)]
    {
        let project = Path::new(env!("CARGO_MANIFEST_DIR"));
        let node = project.join(NODE);
        return Ok((
            project.join("../widgets"),
            if node.is_file() { node } else { "node".into() },
        ));
    }
    #[cfg(not(debug_assertions))]
    Err("The app is missing its widget runtime.".into())
}

/// What a feed runs and serves: its collector script (none for a view-only bundled
/// package), view folder, outputs and commands.
struct Plan {
    entry: Option<PathBuf>,
    view: PathBuf,
    outputs: Vec<String>,
    commands: Vec<String>,
}
fn plan(kind: &str, assets: &Path) -> Result<Plan, String> {
    if let Some((info, dir)) = crate::package_store::lookup(kind).filter(|(info, _)| info.origin == "bundled") {
        let view_root = Path::new(&info.manifest.view.entry).parent().map(Path::to_path_buf).unwrap_or_default();
        let collector = info.manifest.collector;
        return Ok(Plan {
            entry: collector.as_ref().map(|c| dir.join(&c.entry)),
            view: dir.join(view_root),
            outputs: collector.as_ref().map(|c| c.outputs.clone()).unwrap_or_default(),
            commands: collector.map(|c| c.commands).unwrap_or_default(),
        });
    }
    let outputs: &[&str] = match kind {
        "markets" => &["market.json", "logos/*.png"],
        _ => return Err("Unknown widget".into()),
    };
    Ok(Plan {
        entry: Some(assets.join("collectors").join(kind).join("collect.mjs")),
        view: PathBuf::new(),
        outputs: outputs.iter().map(|s| s.to_string()).collect(),
        commands: Vec::new(),
    })
}
/// Start a collector and hand it its setup on the first stdin line.
fn start_collector(entry: &Path, node: &Path, directory: &Path, settings: &[Value]) -> Result<Child, String> {
    let mut child = Command::new(node)
        .arg("--disable-warning=ExperimentalWarning")
        .arg(entry)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_TLS_REJECT_UNAUTHORIZED")
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start the widget collector: {e}"))?;
    let setup = json!({"directory":directory,"sources":settings});
    if let Err(e) = writeln!(child.stdin.as_mut().unwrap(), "{setup}") {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Could not initialize the widget collector: {e}"));
    }
    Ok(child)
}
/// A private folder for a collector's outputs. On Unix it is owner-only, under `/tmp` so
/// OpenSSH control socket paths stay below macOS's sockaddr_un limit. On Windows it is in
/// the user's own temp folder, which only that user can open.
fn collector_dir() -> std::io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("edge-widget-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
        builder.tempdir_in("/tmp")
    }
    #[cfg(not(unix))]
    builder.tempdir()
}
fn launch(kind: &str, sources: &[Source], assets: &Path, node: &Path) -> Result<Feed, String> {
    let plan = plan(kind, assets)?;
    let mut settings = Vec::new();
    if kind == "markets" { settings.push(crate::markets::credentials()?); }
    for source in sources {
        // Credentials are keyed by the address as saved; requests use the resolved base,
        // the same one Test uses.
        let (key, ca) = widget_credentials(kind, &endpoint(&source.address)?)?;
        let base = resolve(kind, &source.address)?;
        settings.push(json!({"address":base.as_str(),"name":source.name,"key":key,"ca":ca,"gpuGuests":source.gpu_guests,"type":source.source_type}));
    }
    let directory = collector_dir().map_err(|e| e.to_string())?;
    let child = match &plan.entry {
        Some(entry) => Some(start_collector(entry, node, directory.path(), &settings)?),
        None => None,
    };
    Ok(Feed {
        kind: kind.into(),
        sources: sources.to_vec(),
        assets: plan.view,
        outputs: plan.outputs,
        commands: plan.commands,
        directory,
        child,
        viewers: HashMap::new(),
        watchlists: HashMap::new(),
        last_attached: Instant::now(),
    })
}
fn attach_existing(kind: &str, sources: &[Source], viewer: &str, label: &str) -> Option<String> {
    let mut feeds = FEEDS.lock().unwrap();
    for (id, feed) in feeds.iter_mut() {
        if feed.kind == kind && feed.sources == sources && feed.running()
        {
            feed.viewers.insert(viewer.to_string(),label.into());
            feed.last_attached=Instant::now();
            return Some(id.clone());
        }
    }
    None
}
#[tauri::command]
pub async fn widget_open(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    kind: String,
    sources: Vec<Source>,
    viewer: String,
) -> Result<String, String> {
    let count = match crate::package_store::lookup(&kind) {
        // A bundled package, with a collector or view-only. Installed packages open
        // through package_open instead.
        Some((info, _)) if info.origin == "bundled" => {
            info.manifest.sources.map_or(0..=0, |s| (s.min as usize)..=(s.max as usize))
        }
        Some(_) => return Err("This widget opens as an installed package.".into()),
        None if kind == "markets" => 0..=0,
        None => return Err("Unknown widget".into()),
    };
    if !count.contains(&sources.len()) || viewer.len() > 80 {
        return Err("Check the widget connections in Settings.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Serialize starts without holding the resource-serving lock during Keychain access.
        static START: Mutex<()> = Mutex::new(());
        let _start = START.lock().unwrap();
        if let Some(id) = attach_existing(&kind, &sources, &viewer, window.label()) {
            return Ok(id);
        }
        let (assets, node) = assets(&app)?;
        let mut feed = launch(&kind, &sources, &assets, &node)?;
        feed.viewers.insert(viewer,window.label().into());
        let id = feed
            .directory
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        FEEDS.lock().unwrap().insert(id.clone(), feed);
        Ok(id)
    })
    .await
    .map_err(|_| "Widget startup interrupted".to_string())?
}
#[tauri::command]
pub fn widget_ping(id: String, viewer: String) -> bool {
    let mut feeds = FEEDS.lock().unwrap();
    if let Some(feed) = feeds.get_mut(&id) {
        if feed.viewers.contains_key(&viewer) {
            return feed.running();
        }
    }
    false
}
fn send_watchlists(feed: &mut Feed) -> Result<(), String> {
    let symbols: std::collections::BTreeSet<_> = feed.watchlists.values().flatten().collect();
    if symbols.len() > 30 {return Err("Alpaca Basic supports 30 distinct symbols across open placements.".into());}
    let message = json!({"symbols":symbols});
    writeln!(feed.stdin()?, "{message}")
        .map_err(|_| "Collector disconnected".to_string())
}

#[tauri::command]
pub fn markets_watch(id: String, viewer: String, symbols: Vec<String>) -> Result<(), String> {
    if symbols.is_empty() || symbols.len()>30 || symbols.iter().any(|s| s.is_empty() || s.len()>12 ||
        !s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b==b'.' || b==b'-')) {
        return Err("Choose between 1 and 30 valid ticker symbols.".into());
    }
    let mut feeds = FEEDS.lock().unwrap();
    let feed=feeds.get_mut(&id).filter(|f| f.kind=="markets" && f.viewers.contains_key(&viewer)).ok_or("Market feed disconnected")?;
    let old=feed.watchlists.insert(viewer.clone(),symbols);
    if let Err(error)=send_watchlists(feed) {
        feed.watchlists.remove(&viewer);
        if let Some(previous)=old {feed.watchlists.insert(viewer,previous);}
        return Err(error);
    }
    Ok(())
}
#[tauri::command]
pub fn widget_close(id: String, viewer: String) {
    let mut feeds = FEEDS.lock().unwrap();
    if let Some(feed) = feeds.get_mut(&id) {
        feed.viewers.remove(&viewer);
        if feed.watchlists.remove(&viewer).is_some(){let _=send_watchlists(feed);}
        feed.last_attached=Instant::now();
    }
}
/// A command the collector's manifest declares, other than oMLX's `model`, sent to its
/// stdin as `{"command": name, "args": args}`. Only a viewer of the feed may send one.
#[tauri::command]
pub fn widget_command(id: String, viewer: String, name: String, args: Option<Value>) -> Result<(), String> {
    let mut feeds = FEEDS.lock().unwrap();
    let feed = feeds
        .get_mut(&id)
        .filter(|f| name != "model" && f.commands.contains(&name) && f.viewers.contains_key(&viewer))
        .ok_or("Unknown widget command")?;
    let message = json!({"command": name, "args": args.unwrap_or(Value::Null)});
    if message.to_string().len() > 4096 {
        return Err("Widget command too large".into());
    }
    writeln!(feed.stdin()?, "{message}")
        .map_err(|_| "Collector disconnected".into())
}
#[tauri::command]
pub fn widget_model_action(id: String, viewer: String, command: Value) -> Result<(), String> {
    let mut feeds = FEEDS.lock().unwrap();
    let feed = feeds
        .get_mut(&id)
        .filter(|f| f.commands.iter().any(|c| c == "model") && f.viewers.contains_key(&viewer))
        .ok_or("Model controls disconnected")?;
    let message = json!({"instance":format!("omlx-dashboard@{viewer}"),"command":command});
    writeln!(
        feed.stdin()?,
        "{message}"
    )
    .map_err(|_| "Collector disconnected".into())
}
fn resource(id: &str, path: &str) -> Option<(Vec<u8>, &'static str)> {
    // Every allowed filename is a simple component. A feed cannot request another
    // connection's files, its action mailbox, collector code, or arbitrary host files.
    let parts = path.split('/').collect::<Vec<_>>();
    if !parts.iter().all(|p| {
        !p.is_empty()
            && !p.starts_with('.')
            && p.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    }) {
        return None;
    }
    let feeds = FEEDS.lock().unwrap();
    let Some(feed) = feeds.get(id) else {
        // An installed package's feed serves its view folder only.
        drop(feeds);
        let (root, ui) = crate::package_connector::view_root(id)?;
        return view_file(&root, path, ui);
    };
    // Declared collector outputs come from the feed's private directory; everything
    // else from the package's view folder. Collector code and other files are never served.
    let root = if crate::package_manifest::matches_output(&feed.outputs, path) {
        feed.directory.path()
    } else if !feed.assets.as_os_str().is_empty() && parts.len() <= 8 {
        &feed.assets
    } else {
        return None;
    };
    let root = root.to_path_buf();
    let kind = feed.kind.clone();
    drop(feeds);
    let ui = crate::package_store::lookup(&kind)
        .is_some_and(|(info, _)| info.manifest.permissions.contains(&crate::package_manifest::Permission::Ui));
    view_file(&root, path, ui)
}
/// `path` under `root`, only when it names a file a package check would have read: no
/// part of it is a link or a folder the reader skips (`node_modules`, hidden entries),
/// and it resolves inside `root`. An unpacked folder is live, so a link added after it
/// was checked must not lead a view out of it.
fn contained(root: &Path, path: &str) -> Option<std::path::PathBuf> {
    let mut file = root.to_path_buf();
    for part in path.split('/') {
        // `\\` and `:` would be a separator, a drive or an NTFS stream on Windows.
        if part.is_empty() || part.starts_with('.') || part == "node_modules" || part.contains(['\\', ':']) {
            return None;
        }
        file.push(part);
        if fs::symlink_metadata(&file).ok()?.file_type().is_symlink() {
            return None;
        }
    }
    let (real, base) = (file.canonicalize().ok()?, root.canonicalize().ok()?);
    (real.starts_with(&base) && real.is_file()).then_some(real)
}
/// A file from a view folder or feed directory. HTML pages get the package SDK, and
/// Dashledge's UI kit when the manifest declares `ui`.
fn view_file(root: &Path, path: &str, ui: bool) -> Option<(Vec<u8>, &'static str)> {
    if path.split('/').any(|p| p.is_empty() || p.starts_with('.')) {
        return None;
    }
    let mime = match Path::new(path).extension()?.to_str()? {
        "json" => "application/json",
        "html" => "text/html; charset=utf-8",
        "css" => "text/css",
        "js" => "text/javascript",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => return None,
    };
    let file = contained(root, path)?;
    let data = if path.ends_with(".html") {
        let html = fs::read_to_string(file).ok()?;
        let kit = if ui { "<link rel=\"stylesheet\" href=\"/package-ui.css\">" } else { "" };
        html.replacen(
            "<head>",
            &format!("<head>{kit}<link rel=\"stylesheet\" href=\"/scrollbars.css\"><script src=\"/package-sdk.js\"></script>"),
            1,
        )
        .into_bytes()
    } else {
        fs::read(file).ok()?
    };
    Some((data, mime))
}
pub fn serve(req: Request<Vec<u8>>, res: &mut Response<Cow<'static, [u8]>>) {
    if let Some(kind) = req.uri().path().strip_prefix("/widget-icon/") {
        let icon = crate::package_store::lookup(kind).and_then(|(info, dir)| {
            let mime = if info.manifest.icon.ends_with(".svg") { "image/svg+xml" } else { "image/png" };
            fs::read(dir.join(&info.manifest.icon)).ok().map(|bytes| (bytes, mime))
        });
        *res = match icon {
            Some((bytes, mime)) => Response::builder().header("Content-Type", mime)
                .header("X-Content-Type-Options", "nosniff").body(Cow::Owned(bytes)).unwrap(),
            None => Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap(),
        };
        return;
    }
    // A page's wallpaper, by the ID Pages & layouts saved (`wallpaper.rs`).
    if let Some(id) = req.uri().path().strip_prefix("/page-wallpaper/") {
        *res = match crate::wallpaper::serve(id) {
            Some((bytes, mime)) => Response::builder().header("Content-Type", mime)
                .header("X-Content-Type-Options", "nosniff").body(Cow::Owned(bytes)).unwrap(),
            None => Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap(),
        };
        return;
    }
    // A view's audio or video file (the `media` capability), from disk in byte ranges.
    if let Some(token) = req.uri().path().strip_prefix("/widget-media/") {
        let range = req.headers().get("range").and_then(|v| v.to_str().ok());
        let (status, headers, body) = crate::package_playback::serve(token, range);
        let mut builder = Response::builder().status(status).header("X-Content-Type-Options", "nosniff");
        for (name, value) in headers {
            builder = builder.header(name, value);
        }
        *res = builder.body(Cow::Owned(body)).unwrap();
        return;
    }
    let Some(route) = req.uri().path().strip_prefix("/widget-view/") else {
        return;
    };
    let asset = route
        .split_once('/')
        .and_then(|(id, path)| resource(id, path));
    let builder = Response::builder().header("Cache-Control","no-store")
        .header("X-Content-Type-Options","nosniff")
        .header("Content-Security-Policy", view_csp());
    *res = if let Some((data, mime)) = asset {
        builder
            .header("Content-Type", mime)
            .body(Cow::Owned(data))
            .unwrap()
    } else {
        builder.status(404).body(Cow::Borrowed(&[][..])).unwrap()
    };
}

/// The origin the app and its widget views load from: Tauri's own scheme on the Mac and
/// Linux, and the `http://tauri.localhost` stand-in WebView2 uses on Windows.
#[cfg(not(windows))]
pub(crate) const APP_ORIGIN: &str = "tauri://localhost";
#[cfg(windows)]
pub(crate) const APP_ORIGIN: &str = "http://tauri.localhost";

/// A view's CSP. Package frames are sandboxed with an opaque origin, where 'self' matches
/// nothing, so the app origin is named. No network or nested frames.
///
/// `media-src` adds `blob:` so a view can play its own `MediaSource` from an object URL
/// where the engine refuses one as `srcObject` (Chromium, so WebView2 on Windows). The URL
/// only names bytes the view already holds; `connect-src` stays closed.
fn view_csp() -> String {
    let o = APP_ORIGIN;
    format!("default-src {o}; script-src {o}; style-src {o} 'unsafe-inline'; img-src {o} data: blob:; media-src {o} blob:; font-src {o}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_may_load_only_from_the_app_origin() {
        let csp = view_csp();
        assert!(!csp.contains("'self'") && !csp.contains('*'), "{csp}");
        assert_eq!(csp.matches(APP_ORIGIN).count(), 6);
        for closed in ["connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"] {
            assert!(csp.contains(closed), "{closed}");
        }
        #[cfg(target_os = "macos")]
        assert_eq!(csp, "default-src tauri://localhost; script-src tauri://localhost; style-src tauri://localhost 'unsafe-inline'; img-src tauri://localhost data: blob:; media-src tauri://localhost blob:; font-src tauri://localhost; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    }

    #[test]
    fn a_view_plays_its_own_blob_media_but_nothing_from_elsewhere() {
        let csp = view_csp();
        let sources = |name: &str| -> Vec<String> {
            let found: Vec<_> = csp.split(';').map(str::trim).filter(|d| d.split_whitespace().next() == Some(name)).collect();
            assert_eq!(found.len(), 1, "{name} once in {csp}");
            found[0].split_whitespace().skip(1).map(str::to_owned).collect()
        };
        assert_eq!(sources("media-src"), [APP_ORIGIN, "blob:"]);
        assert_eq!(sources("connect-src"), ["'none'"]);
        assert_eq!(sources("default-src"), [APP_ORIGIN]);
    }

    #[test]
    fn unpacked_views_never_follow_links_out_of_their_folder() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.js"), "stolen").unwrap();
        let root = tempfile::tempdir().unwrap();
        let view = root.path().join("view");
        fs::create_dir_all(view.join("node_modules/pkg")).unwrap();
        fs::write(view.join("app.js"), "ok").unwrap();
        fs::write(view.join("node_modules/pkg/index.js"), "unchecked").unwrap();
        // `read_folder` skips node_modules and hidden entries, so links there were never checked.
        let link = crate::test_links::link;
        if !(link(outside.path(), &view.join("node_modules/escape"))
            && link(&outside.path().join("secret.js"), &view.join("linked.js"))
            && link(outside.path(), &view.join("dir")))
        {
            return;
        }

        assert_eq!(view_file(&view, "app.js", false).map(|(b, _)| b), Some(b"ok".to_vec()));
        assert!(view_file(&view, "node_modules/escape/secret.js", false).is_none(), "a link in a skipped folder");
        assert!(view_file(&view, "node_modules/pkg/index.js", false).is_none(), "a file the check skipped");
        assert!(view_file(&view, "linked.js", false).is_none(), "a linked file");
        assert!(view_file(&view, "dir/secret.js", false).is_none(), "a linked folder");
        assert!(view_file(&view, "../view/app.js", false).is_none());
        assert!(view_file(&view, "missing.js", false).is_none());
    }

    #[test]
    fn a_view_path_has_no_windows_separators_drives_or_streams() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.js"), "stolen").unwrap();
        let root = tempfile::tempdir().unwrap();
        let view = root.path().join("view");
        fs::create_dir_all(&view).unwrap();
        fs::write(view.join("app.js"), "ok").unwrap();
        let away = outside.path().join("secret.js").to_string_lossy().replace('/', "\\");
        for path in ["..\\..\\secret.js", "sub\\app.js", "app.js:stream", "C:\\Windows\\win.ini", away.as_str()] {
            assert!(view_file(&view, path, false).is_none(), "{path}");
        }
        assert!(view_file(&view, "app.js", false).is_some());
    }
}
