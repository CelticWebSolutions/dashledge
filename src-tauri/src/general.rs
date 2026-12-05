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
        .app_data_dir()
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
        .app_data_dir()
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
    let tag = release["tag_name"]
        .as_str()
        .ok_or("Missing release version.")?;
    let latest = semver::Version::parse(tag.strip_prefix('v').unwrap_or(tag))
        .map_err(|_| "Unrecognized release version.")?;
    let current = current_version();
    Ok(if latest > current {
        // The archive's size lets the updater show how much of the download is done.
        let asset = format!("Dashledge-{tag}-macOS-arm64.zip");
        let size = release["assets"]
            .as_array()
            .and_then(|assets| assets.iter().find(|a| a["name"] == asset.as_str()))
            .and_then(|a| a["size"].as_u64())
            .unwrap_or(0);
        serde_json::json!({"message":format!("Version {latest} is available."),"available":true,"tag":tag,"size":size})
    } else {
        serde_json::json!({"message":format!("You’re up to date. Dashledge {current} is the latest version."),"current":true})
    })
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
}
