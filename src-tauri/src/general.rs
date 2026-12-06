//! Shared display preferences for the dashboard, Settings and previews.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::Path,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct General {
    pub primary: String,
    pub accent: String,
    pub vertical: bool,
    pub show_seconds: bool,
    pub focus_minutes: u16,
    pub direct_touch: bool,
    pub display: String,
    pub auto_updates: bool,
    /// Keep the macOS Dock off the Edge (see `dock_lock.rs`).
    pub dock_lock: bool,
    /// USB vendor and product IDs of the touchscreen to take over; 0 means the
    /// Edge's own (see `touch::target_device`).
    pub touch_vendor: u16,
    pub touch_product: u16,
}
impl Default for General {
    fn default() -> Self {
        Self {
            primary: "#edf0e6".into(),
            accent: "#f88d4f".into(),
            vertical: false,
            show_seconds: false,
            focus_minutes: 25,
            direct_touch: true,
            display: String::new(),
            auto_updates: true,
            dock_lock: false,
            touch_vendor: 0,
            touch_product: 0,
        }
    }
}
fn color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}
impl General {
    fn validate(&self) -> Result<(), String> {
        if !color(&self.primary)
            || !color(&self.accent)
            || !(1..=240).contains(&self.focus_minutes)
            || self.display.len() > 64
        {
            return Err("Invalid General setting".into());
        }
        Ok(())
    }

}
static PREFS: LazyLock<Mutex<General>> = LazyLock::new(Default::default);
pub fn init(app: &tauri::AppHandle) -> Result<(), String> {
    let file = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("general.json");
    let settings = match fs::read(&file) {
        Ok(data) => serde_json::from_slice::<General>(&data).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let settings = General::default();
            persist(&file, &settings)?;
            settings
        }
        Err(e) => return Err(e.to_string()),
    };
    settings.validate()?;
    *PREFS.lock().unwrap() = settings;
    Ok(())
}
fn persist(file: &Path, p: &General) -> Result<(), String> {
    persist_json(file, p)
}
/// Writes JSON atomically: a temporary file beside it, then a rename.
pub(crate) fn persist_json<T: Serialize>(file: &Path, value: &T) -> Result<(), String> {
    let dir = file.parent().ok_or("Settings directory unavailable")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut out = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut out, value).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    out.persist(file).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub fn general_settings() -> General {
    PREFS.lock().unwrap().clone()
}
#[tauri::command]
pub fn save_general(
    window: WebviewWindow,
    app: tauri::AppHandle,
    settings: General,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Open Settings to change preferences".into());
    }
    settings.validate()?;
    let mut p = PREFS.lock().unwrap();
    let file = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("general.json");
    persist(&file, &settings)?;
    let rotate = p.vertical != settings.vertical;
    let ask = settings.dock_lock && !p.dock_lock;
    let rebind = (p.touch_vendor, p.touch_product) != (settings.touch_vendor, settings.touch_product);
    *p = settings;
    let vertical = p.vertical;
    drop(p);
    crate::sync_touch(&app);
    if rebind {
        // Let go of the old touchscreen and look for the new one.
        crate::touch::retry();
    }
    crate::sync_dock_lock(ask);
    if rotate {
        if let Some(win) = app.get_webview_window("preview") {
            size_preview(&win, vertical)?;
        }
    }
    Ok(())
}

extern "C" {
    fn ew_preview_size(window: *mut std::ffi::c_void, vertical: bool);
}
fn size_preview(win: &WebviewWindow, vertical: bool) -> Result<(), String> {
    let native = win.clone();
    win.run_on_main_thread(move || {
        if let Some(ptr) = crate::ns_window(&native) {
            unsafe { ew_preview_size(ptr, vertical) }
        }
    })
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn open_preview(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("preview") {
        win.unminimize().map_err(|e| e.to_string())?;
        win.show().map_err(|e| e.to_string())?;
        return win.set_focus().map_err(|e| e.to_string());
    }
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        "preview",
        tauri::WebviewUrl::App("preview.html".into()),
    )
    .on_web_resource_request(crate::widget_host::serve)
    .title("Dashledge Preview")
    .decorations(false)
    .always_on_top(true)
    .inner_size(960., 270.)
    .center()
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
    size_preview(&win, general_settings().vertical)?;
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn preview_control(window: WebviewWindow, action: String) -> Result<(), String> {
    if window.label() != "preview" {
        return Err("Open the floating preview".into());
    }
    match action.as_str() {
        "move" => window.start_dragging(),
        "close" => window.close(),
        _ => return Err("Unknown preview action".into()),
    }
    .map_err(|e| e.to_string())
}
/// The version update checks compare against. A debug build can pretend to be older with
/// `DASHLEDGE_PRETEND_VERSION=0.1.0 npm run dev`, to try the update dialog; a release can't.
pub(crate) fn current_version() -> semver::Version {
    #[cfg(debug_assertions)]
    if let Some(version) = std::env::var("DASHLEDGE_PRETEND_VERSION")
        .ok()
        .and_then(|v| semver::Version::parse(&v).ok())
    {
        return version;
    }
    semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap()
}
/// The release assets that carry Dashledge for `os` and `arch` (`std::env::consts` names),
/// best first. The Mac's is the ZIP the updater installs; Windows and Linux download theirs
/// from the release page. Windows on Arm runs x64 apps by emulation, so it falls back to the
/// x64 installer; an x64 AppImage can't run on Arm Linux, so Linux has no fallback. A system
/// with none of its assets in the release is never offered an update.
pub(crate) fn release_asset(os: &str, arch: &str, tag: &str) -> Vec<String> {
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return Vec::new(),
    };
    match os {
        "macos" if arch == "arm64" => vec![format!("Dashledge-{tag}-macOS-arm64.zip")],
        "windows" if arch == "arm64" => vec![
            format!("Dashledge-{tag}-windows-arm64-setup.exe"),
            format!("Dashledge-{tag}-windows-x64-setup.exe"),
        ],
        "windows" => vec![format!("Dashledge-{tag}-windows-{arch}-setup.exe")],
        "linux" => vec![format!("Dashledge-{tag}-linux-{arch}.AppImage")],
        _ => Vec::new(),
    }
}

/// What the release check makes of GitHub's latest release for this system.
pub(crate) fn release_answer(release: &Value, current: &semver::Version, os: &str, arch: &str) -> Result<Value, String> {
    let tag = release["tag_name"]
        .as_str()
        .ok_or("Missing release version.")?;
    let latest = semver::Version::parse(tag.strip_prefix('v').unwrap_or(tag))
        .map_err(|_| "Unrecognized release version.")?;
    if latest <= *current {
        return Ok(serde_json::json!({"message":format!("You’re up to date. Dashledge {current} is the latest version."),"current":true}));
    }
    // The asset's size lets the updater show how much of the download is done.
    let assets = release["assets"].as_array().map(Vec::as_slice).unwrap_or_default();
    let asset = release_asset(os, arch, tag)
        .into_iter()
        .find_map(|name| assets.iter().find(|a| a["name"] == name.as_str()).cloned());
    if asset.is_none() && os != "macos" {
        return Ok(serde_json::json!({"message":format!("Dashledge {latest} isn’t available for this system yet.")}));
    }
    let size = asset.and_then(|a| a["size"].as_u64()).unwrap_or(0);
    Ok(serde_json::json!({"message":format!("Version {latest} is available."),"available":true,"tag":tag,"size":size}))
}

pub async fn check_release() -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("Dashledge")
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get("https://api.github.com/repos/dgruhin-hrizn/dashledge/releases/latest")
        .send()
        .await
        .map_err(|_| "Could not reach GitHub Releases.")?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(
            serde_json::json!({"message":"No public release is available for this repository."}),
        );
    }
    let release: Value = res
        .error_for_status()
        .map_err(|_| "GitHub could not complete the update check.")?
        .json()
        .await
        .map_err(|_| "Could not read the release details.")?;
    release_answer(&release, &current_version(), std::env::consts::OS, std::env::consts::ARCH)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_general_preferences_survive_upgrades() {
        let saved = serde_json::json!({"vertical": true, "accent": "#123456", "focusMinutes": 40});
        let settings: General = serde_json::from_value(saved).unwrap();
        assert!(settings.validate().is_ok());
        assert!(settings.vertical);
        assert_eq!(settings.focus_minutes, 40);
        assert_eq!(settings.accent, "#123456");
    }

    fn release(tag: &str, assets: &[(&str, u64)]) -> Value {
        let assets: Vec<Value> = assets.iter().map(|(name, size)| serde_json::json!({"name": name, "size": size})).collect();
        serde_json::json!({"tag_name": tag, "assets": assets})
    }

    #[test]
    fn each_system_looks_for_its_own_asset() {
        assert_eq!(release_asset("macos", "aarch64", "v1.2.0"), ["Dashledge-v1.2.0-macOS-arm64.zip"]);
        assert_eq!(release_asset("windows", "x86_64", "v1.2.0"), ["Dashledge-v1.2.0-windows-x64-setup.exe"]);
        assert_eq!(
            release_asset("windows", "aarch64", "v1.2.0"),
            ["Dashledge-v1.2.0-windows-arm64-setup.exe", "Dashledge-v1.2.0-windows-x64-setup.exe"],
            "Windows on Arm runs the x64 installer when there is no Arm one"
        );
        assert_eq!(release_asset("linux", "x86_64", "v1.2.0"), ["Dashledge-v1.2.0-linux-x64.AppImage"]);
        assert_eq!(release_asset("linux", "aarch64", "v1.2.0"), ["Dashledge-v1.2.0-linux-arm64.AppImage"], "an x64 AppImage can't run on Arm");
        assert!(release_asset("macos", "x86_64", "v1.2.0").is_empty(), "no Intel Mac build");
        assert!(release_asset("freebsd", "x86_64", "v1.2.0").is_empty());
        assert!(release_asset("linux", "riscv64", "v1.2.0").is_empty());
    }

    #[test]
    fn windows_on_arm_falls_back_to_the_x64_installer() {
        let current = semver::Version::new(1, 1, 0);
        let x64_only = release("v1.2.0", &[("Dashledge-v1.2.0-macOS-arm64.zip", 42), ("Dashledge-v1.2.0-windows-x64-setup.exe", 7), ("Dashledge-v1.2.0-linux-x64.AppImage", 9)]);
        let arm = release_answer(&x64_only, &current, "windows", "aarch64").unwrap();
        assert_eq!((arm["available"].as_bool(), arm["size"].as_u64()), (Some(true), Some(7)));
        let both = release("v1.2.0", &[("Dashledge-v1.2.0-windows-x64-setup.exe", 7), ("Dashledge-v1.2.0-windows-arm64-setup.exe", 5)]);
        let arm = release_answer(&both, &current, "windows", "aarch64").unwrap();
        assert_eq!((arm["available"].as_bool(), arm["size"].as_u64()), (Some(true), Some(5)), "its own build first");
        let linux = release_answer(&x64_only, &current, "linux", "aarch64").unwrap();
        assert_eq!(linux["available"], Value::Null);
        assert_eq!(linux["message"], "Dashledge 1.2.0 isn’t available for this system yet.");
        let mac_only = release("v1.2.0", &[("Dashledge-v1.2.0-macOS-arm64.zip", 42)]);
        let arm = release_answer(&mac_only, &current, "windows", "aarch64").unwrap();
        assert_eq!(arm["available"], Value::Null);
    }

    #[test]
    fn an_update_is_offered_only_where_the_release_has_a_build() {
        let current = semver::Version::new(1, 1, 0);
        let mac_only = release("v1.2.0", &[("Dashledge-v1.2.0-macOS-arm64.zip", 42)]);
        let mac = release_answer(&mac_only, &current, "macos", "aarch64").unwrap();
        assert_eq!((mac["available"].as_bool(), mac["size"].as_u64()), (Some(true), Some(42)));
        for (os, arch) in [("windows", "x86_64"), ("linux", "x86_64"), ("freebsd", "x86_64")] {
            let answer = release_answer(&mac_only, &current, os, arch).unwrap();
            assert_eq!(answer["available"], Value::Null, "{os}");
            assert_eq!(answer["message"], "Dashledge 1.2.0 isn’t available for this system yet.");
        }
        let both = release("v1.2.0", &[("Dashledge-v1.2.0-macOS-arm64.zip", 42), ("Dashledge-v1.2.0-windows-x64-setup.exe", 7)]);
        let windows = release_answer(&both, &current, "windows", "x86_64").unwrap();
        assert_eq!((windows["available"].as_bool(), windows["size"].as_u64()), (Some(true), Some(7)));
        let current = release_answer(&both, &semver::Version::new(1, 2, 0), "windows", "x86_64").unwrap();
        assert_eq!(current["current"], true);
        assert!(release_answer(&release("nightly", &[]), &semver::Version::new(1, 2, 0), "linux", "x86_64").is_err());
    }
}
