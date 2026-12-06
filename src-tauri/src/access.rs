//! Settings › Connections › Mac access: what macOS lets Dashledge read and control, and
//! the Privacy & Security pane where each answer is changed. Reading never asks macOS,
//! so no permission prompt appears (see `access.m`).

use crate::touch::TouchStatus;
use serde_json::{json, Value};
use std::ffi::{c_char, c_void, CStr};

extern "C" {
    fn ew_mac_access() -> *mut c_char;
    fn free(ptr: *mut c_void);
}

/// The Privacy & Security panes Settings may open, by the names the UI uses.
pub fn privacy_pane(name: &str) -> Option<&'static str> {
    match name {
        "inputMonitoring" => Some("Privacy_ListenEvent"),
        // Accessibility; macOS 27 calls this list Device Control and Data Access.
        "dockControl" => Some("Privacy_Accessibility"),
        "photos" => Some("Privacy_Photos"),
        "calendars" => Some("Privacy_Calendars"),
        "reminders" => Some("Privacy_Reminders"),
        "automation" => Some("Privacy_Automation"),
        _ => None,
    }
}

/// Input Monitoring, as far as direct touch can tell: it only finds out while touch runs.
pub fn input_monitoring(status: &TouchStatus) -> &'static str {
    match status {
        TouchStatus::On => "allowed",
        TouchStatus::NeedsPermission => "denied",
        TouchStatus::Unsupported => "unsupported",
        TouchStatus::Starting | TouchStatus::Off | TouchStatus::NeedsMapping(_) | TouchStatus::Failed(_) => "unknown",
    }
}

fn native() -> Result<Value, String> {
    unsafe {
        let ptr = ew_mac_access();
        if ptr.is_null() {
            return Err("Could not read Privacy & Security on this Mac.".into());
        }
        let data = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).map_err(|_| "Invalid Privacy & Security answer.".to_string());
        free(ptr.cast());
        data
    }
}

#[tauri::command]
pub async fn mac_access(window: tauri::WebviewWindow) -> Result<Value, String> {
    crate::package_store::settings_only(&window)?;
    let mut answer = tauri::async_runtime::spawn_blocking(native).await.map_err(|e| e.to_string())??;
    let touch = crate::touch::status();
    answer["inputMonitoring"] = json!(input_monitoring(&touch));
    answer["touch"] = serde_json::to_value(&touch).map_err(|e| e.to_string())?;
    answer["dockControl"] = json!(crate::dock_lock::access());
    answer["dockControlName"] = json!(crate::dock_lock::permission_name());
    Ok(answer)
}

/// The System Settings address of one pane from `privacy_pane`. Only the Mac has one.
pub fn privacy_url(name: &str) -> Result<String, String> {
    if !cfg!(target_os = "macos") {
        return Err("Privacy & Security is a Mac setting.".into());
    }
    let pane = privacy_pane(name).ok_or("Unknown Privacy & Security pane")?;
    Ok(format!("x-apple.systempreferences:com.apple.preference.security?{pane}"))
}

/// Opens Privacy & Security at one pane from `privacy_pane`.
#[tauri::command]
pub fn open_privacy(window: tauri::WebviewWindow, pane: String) -> Result<(), String> {
    crate::package_store::settings_only(&window)?;
    std::process::Command::new("/usr/bin/open")
        .arg(privacy_url(&pane)?)
        .status()
        .map_err(|e| e.to_string())
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_privacy_panes_open() {
        assert_eq!(privacy_pane("photos"), Some("Privacy_Photos"));
        assert_eq!(privacy_pane("inputMonitoring"), Some("Privacy_ListenEvent"));
        assert_eq!(privacy_pane("automation"), Some("Privacy_Automation"));
        assert_eq!(privacy_pane("dockControl"), Some("Privacy_Accessibility"));
        for name in ["", "Privacy_Photos", "fullDisk", "photos&x", "../"] {
            assert_eq!(privacy_pane(name), None, "{name}");
        }
    }

    #[test]
    fn privacy_and_security_opens_only_on_the_mac() {
        if cfg!(target_os = "macos") {
            assert_eq!(privacy_url("photos").unwrap(), "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos");
            assert!(privacy_url("../").is_err());
        } else {
            for name in ["photos", "inputMonitoring", "../"] {
                assert_eq!(privacy_url(name).unwrap_err(), "Privacy & Security is a Mac setting.", "{name}");
            }
        }
    }

    #[test]
    fn input_monitoring_follows_what_touch_found() {
        assert_eq!(input_monitoring(&TouchStatus::On), "allowed");
        assert_eq!(input_monitoring(&TouchStatus::NeedsPermission), "denied");
        assert_eq!(input_monitoring(&TouchStatus::Off), "unknown", "touch off can't tell");
        assert_eq!(input_monitoring(&TouchStatus::Failed("x".into())), "unknown");
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn reading_mac_access_never_asks_and_answers_every_item() {
        // macOS can leave an Automation check waiting forever (a terminal, an agent,
        // a git hook, or a stuck app such as Spotify). Each check has a 2 s deadline
        // in access.m, so the whole answer must come back well within 10 s.
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let _ = tx.send(native());
        });
        let answer = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("Privacy & Security answer within the Automation deadlines");
        let answer = answer.expect("native answer");
        for key in ["photos", "calendars", "reminders"] {
            let state = answer[key].as_str().unwrap_or_default();
            assert!(["allowed", "denied", "notAsked"].contains(&state), "{key}: {state}");
        }
        for app in ["mail", "music", "spotify"] {
            let state = answer["automation"][app].as_str().unwrap_or_default();
            assert!(["allowed", "denied", "notAsked", "notRunning", "unknown"].contains(&state), "{app}: {state}");
        }
        // A second read while a check may still be stuck answers just as fast.
        let start = std::time::Instant::now();
        native().expect("second native answer");
        assert!(start.elapsed() < std::time::Duration::from_secs(8));
    }
}
