//! One update check per app launch, then daily while the menu bar app is running.
//! Settings polls `update_status` to show what the check is doing and how far a download has got.
use serde::Serialize;
use std::{
    io::{BufRead, BufReader, Read},
    process::{Command, Stdio},
    sync::{LazyLock, Mutex},
    time::{Duration, SystemTime},
};
use tauri::WebviewWindow;

static RUNNING: Mutex<()> = Mutex::new(());
static STATUS: LazyLock<Mutex<Status>> = LazyLock::new(|| Mutex::new(Status::default()));
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// `state` is one of idle, checking, current, available, off, downloading, verifying,
/// installing or failed. `progress` runs from 0 to 1 while the archive downloads.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Status {
    state: &'static str,
    message: String,
    progress: Option<f64>,
}

impl Default for Status {
    fn default() -> Self {
        Self::new("idle", "")
    }
}

impl Status {
    fn new(state: &'static str, message: &str) -> Self {
        Self {
            state,
            message: message.to_owned(),
            progress: None,
        }
    }
}

fn set(status: Status) {
    *STATUS.lock().unwrap() = status;
}

#[tauri::command]
pub fn update_status() -> Status {
    STATUS.lock().unwrap().clone()
}

fn megabytes(bytes: u64) -> String {
    format!("{:.0} MB", bytes as f64 / 1_000_000.0)
}

/// Turns one line the updater helper prints into the status Settings shows.
fn helper_line(line: &str, version: &str, size: u64) -> Option<Status> {
    let mut words = line.split_whitespace();
    match (words.next()?, words.next()) {
        ("download", Some(bytes)) => {
            let bytes: u64 = bytes.parse().ok()?;
            let mut status = Status::new("downloading", &format!("Downloading Dashledge {version}…"));
            if size > 0 {
                let done = bytes.min(size);
                status.progress = Some(done as f64 / size as f64);
                status.message = format!(
                    "Downloading Dashledge {version}… {} of {}",
                    megabytes(done),
                    megabytes(size)
                );
            }
            Some(status)
        }
        ("verify", None) => Some(Status::new("verifying", &format!("Verifying Dashledge {version}…"))),
        ("install", None) => Some(Status::new(
            "installing",
            &format!("Installing Dashledge {version}. Dashledge will quit and reopen."),
        )),
        _ => None,
    }
}

fn check(automatic: bool) {
    let Ok(_guard) = RUNNING.try_lock() else {
        return;
    };
    set(Status::new("checking", "Checking for updates…"));
    let result = (|| -> Result<(), String> {
        let release = tauri::async_runtime::block_on(crate::general::check_release())?;
        let message = release["message"].as_str().unwrap_or("No update available.");
        if release["available"] != true {
            let state = if release["current"] == true { "current" } else { "idle" };
            set(Status::new(state, message));
            return Ok(());
        }
        if automatic && !crate::general::general_settings().auto_updates {
            set(Status::new("available", &format!("{message} Automatic updates are off.")));
            return Ok(());
        }
        let tag = release["tag"].as_str().ok_or("Missing release tag.")?;
        let version = tag
            .strip_prefix('v')
            .ok_or("Expected a versioned release tag.")?;
        let size = release["size"].as_u64().unwrap_or(0);
        let helper = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .parent()
            .ok_or("Missing app executable directory.")?
            .join("../Helpers/DashledgeUpdater");
        set(helper_line("download 0", version, size).unwrap());
        let mut child = Command::new(helper)
            .args(["--update", version])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not launch the updater: {e}"))?;
        let mut stderr = child.stderr.take().ok_or("Missing updater output.")?;
        let errors = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text);
            text
        });
        let stdout = child.stdout.take().ok_or("Missing updater output.")?;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(status) = helper_line(&line, version, size) {
                set(status);
            }
        }
        let exit = child.wait().map_err(|e| e.to_string())?;
        let errors = errors.join().unwrap_or_default();
        if !exit.success() {
            return Err(errors.trim().to_owned());
        }
        Ok(())
    })();
    if let Err(error) = result {
        crate::log(&format!("update: {error}"));
        set(Status::new("failed", &format!("Update failed. {error}")));
    }
}

#[tauri::command]
pub async fn check_and_install(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Open Settings to install an update.".into());
    }
    tauri::async_runtime::spawn_blocking(|| check(false))
        .await
        .map_err(|e| e.to_string())
}

fn due(last: Option<SystemTime>, now: SystemTime) -> bool {
    last.is_none_or(|then| {
        now.duration_since(then)
            .map_or(true, |elapsed| elapsed >= DAY)
    })
}

pub fn start() {
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            if crate::general::general_settings().auto_updates {
                let now = SystemTime::now();
                if due(last, now) {
                    last = Some(now);
                    check(true);
                }
            } else {
                last = None;
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_on_launch_then_daily_and_after_a_missed_day() {
        let launch = SystemTime::UNIX_EPOCH + DAY;
        assert!(due(None, launch));
        assert!(!due(Some(launch), launch + DAY - Duration::from_secs(1)));
        assert!(due(Some(launch), launch + DAY));
        assert!(due(Some(launch), launch + DAY * 3));
    }

    #[test]
    fn helper_lines_become_download_progress_and_phases() {
        let half = helper_line("download 24000000", "1.2.3", 48_000_000).unwrap();
        assert_eq!(half.state, "downloading");
        assert_eq!(half.progress, Some(0.5));
        assert_eq!(half.message, "Downloading Dashledge 1.2.3… 24 MB of 48 MB");
        let over = helper_line("download 60000000", "1.2.3", 48_000_000).unwrap();
        assert_eq!(over.progress, Some(1.0), "a longer download than the release said never passes 100%");
        let unknown = helper_line("download 5", "1.2.3", 0).unwrap();
        assert_eq!(unknown.progress, None, "without a size the bar stays indeterminate");
        assert_eq!(helper_line("verify", "1.2.3", 1).unwrap().state, "verifying");
        assert_eq!(helper_line("install", "1.2.3", 1).unwrap().state, "installing");
        for odd in ["", "download", "download lots", "Installed and opened /Applications/Dashledge.app", "verify now"] {
            assert_eq!(helper_line(odd, "1.2.3", 1), None, "{odd:?} is ignored");
        }
    }
}
