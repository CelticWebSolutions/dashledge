//! Installs an update on Windows and Linux, where the Mac's updater helper doesn't run.
//!
//! The Mac trusts a download by its HORIZN INC Developer ID. The Windows installer and the
//! Linux packages aren't code-signed, so each release signs its checksum files instead
//! (`scripts/sign-update.mjs`): `<asset>.sha256.sig` is an Ed25519 signature of
//! `<asset>.sha256`, checked against the public key in `update-key.pub`, built in here. The
//! signed line names the asset, so a signature can't vouch for another file, and the
//! download must then match its SHA-256.
//!
//! How the new version goes in depends on how this copy was installed ([`Install`]):
//! - **Windows:** the NSIS installer runs in passive mode (`/P /UPDATE /R`). It closes
//!   Dashledge, installs for this user without a UAC prompt, and opens the new version.
//! - **AppImage:** the new file replaces the one at `$APPIMAGE`, then opens.
//! - **.deb and .rpm:** the system owns them, so the package manager installs the new
//!   package through `pkexec`, which asks for the user's password. Then the new version opens.
//! - **Anything else** (a build run from a folder): the release page opens instead.
//!
//! Every process starts from an argument list, never a shell, and has a time limit.
// The Mac installs through its updater helper; only the tests use the install path there.
#![cfg_attr(target_os = "macos", allow(dead_code))]
use base64::Engine;
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const UPDATE_KEY: &str = include_str!("../update-key.pub");
const DOWNLOADS: &str = "https://github.com/dgruhin-hrizn/dashledge/releases/download/";
/// A checksum or signature file is one short line; an installer is well under this.
const SMALL_FILE: u64 = 4 * 1024;
const LARGEST_DOWNLOAD: u64 = 1024 * 1024 * 1024;
/// The new copy waits this long for the old one to quit before it starts (`wait_for_previous`).
const RELAUNCH_ENV: &str = "DASHLEDGE_AFTER_UPDATE";

/// How this copy of Dashledge was installed, which decides how an update goes in.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Install {
    Windows,
    AppImage(PathBuf),
    Deb(PathBuf),
    Rpm(PathBuf),
    /// Run from a folder, or a system this can't update: the release page opens.
    Manual,
}

impl Install {
    pub(crate) fn detect() -> Self {
        if cfg!(windows) {
            return Self::Windows;
        }
        if !cfg!(target_os = "linux") {
            return Self::Manual;
        }
        // The AppImage runtime sets APPIMAGE to the file it runs from.
        if let Some(path) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
            if path.is_absolute() && path.is_file() {
                return Self::AppImage(path);
            }
        }
        let Ok(exe) = std::env::current_exe() else {
            return Self::Manual;
        };
        if !exe.starts_with("/usr") {
            return Self::Manual;
        }
        let owned_by = |tool: &str, args: &[&str]| {
            Path::new(tool).exists() && run(tool, args, &[], Duration::from_secs(10)).is_ok()
        };
        let path = exe.to_string_lossy().into_owned();
        if owned_by("/usr/bin/rpm", &["-qf", &path]) {
            Self::Rpm(exe)
        } else if owned_by("/usr/bin/dpkg-query", &["-S", &path]) {
            Self::Deb(exe)
        } else {
            Self::Manual
        }
    }

    /// The name `general::release_asset` knows this system by.
    pub(crate) fn system(&self) -> &'static str {
        match self {
            Self::Windows => "windows",
            Self::Deb(_) => "linux-deb",
            Self::Rpm(_) => "linux-rpm",
            Self::AppImage(_) => "linux",
            Self::Manual if cfg!(windows) => "windows",
            Self::Manual => std::env::consts::OS,
        }
    }

    /// What the dialog and Settings say about installing: the new version replaces this one
    /// (`replace`), the package manager installs it with the user's password (`package`), or
    /// the release page opens (`page`).
    pub(crate) fn method(&self) -> &'static str {
        match self {
            Self::Windows | Self::AppImage(_) => "replace",
            Self::Deb(_) | Self::Rpm(_) => "package",
            Self::Manual => "page",
        }
    }
}

/// Runs `program` with `args` and waits up to `limit`. Errors carry fixed text only.
fn run(program: &str, args: &[&str], env_remove: &[&str], limit: Duration) -> Result<(), String> {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    for name in env_remove {
        command.env_remove(name);
    }
    let mut child = command.spawn().map_err(|_| format!("Could not start {program}."))?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return match status.code() {
                Some(0) => Ok(()),
                // pkexec: no permission. The prompt was cancelled or refused, or nothing could
                // show one (a desktop with no polkit agent), so the text doesn't assume which.
                Some(126) | Some(127) if program.ends_with("pkexec") => Err(
                    "Dashledge didn’t get permission to install the update. Try again, or download it from Dashledge’s releases on GitHub."
                        .into(),
                ),
                _ => Err(format!("{program} could not finish the update.")),
            };
        }
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{program} took too long."));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn update_key() -> Result<[u8; 32], String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(UPDATE_KEY.trim())
        .map_err(|_| "The update key is damaged.")?;
    raw.try_into().map_err(|_| "The update key is damaged.".into())
}

/// Checks `signature` (base64, as `sign-update.mjs` writes it) over the checksum file's
/// exact bytes, and that the file is the one line `<sha256>  <asset>`. Returns the digest.
pub(crate) fn verified_digest(checksum: &[u8], signature: &[u8], asset: &str, key: &[u8; 32]) -> Result<[u8; 32], String> {
    let signature = std::str::from_utf8(signature)
        .ok()
        .and_then(|text| base64::engine::general_purpose::STANDARD.decode(text.trim()).ok())
        .filter(|bytes| bytes.len() == 64)
        .ok_or("The update’s signature is damaged.")?;
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key)
        .verify(checksum, &signature)
        .map_err(|_| "The update isn’t signed by Dashledge.")?;
    let line = std::str::from_utf8(checksum).map_err(|_| "The update’s checksum is damaged.")?;
    let (hex, name) = line
        .strip_suffix('\n')
        .unwrap_or(line)
        .split_once("  ")
        .ok_or("The update’s checksum is damaged.")?;
    if name != asset {
        return Err("The update’s checksum names another file.".into());
    }
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("The update’s checksum is damaged.".into());
    }
    let mut digest = [0u8; 32];
    for (i, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|_| "The update’s checksum is damaged.")?;
    }
    Ok(digest)
}

/// GitHub sends release downloads on to its file host. Only HTTPS, and only a few hops.
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Dashledge")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(900))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || attempt.url().scheme() != "https" {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

async fn fetch_small(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut res = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "Could not download the update’s signature.")?;
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "Could not download the update’s signature.")? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > SMALL_FILE {
            return Err("The update’s signature is too large.".into());
        }
    }
    Ok(body)
}

/// Streams `url` into `file`, hashing as it goes. Refuses more than `size` bytes when the
/// release said how big the asset is, and more than `LARGEST_DOWNLOAD` in any case.
async fn fetch_file(client: &reqwest::Client, url: &str, file: &mut std::fs::File, size: u64, report: &dyn Fn(&str)) -> Result<[u8; 32], String> {
    let limit = if size > 0 { size.min(LARGEST_DOWNLOAD) } else { LARGEST_DOWNLOAD };
    let mut res = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "Could not download the update.")?;
    let mut hash = Sha256::new();
    let mut done = 0u64;
    let mut shown = Instant::now() - Duration::from_secs(1);
    report("download 0");
    while let Some(chunk) = res.chunk().await.map_err(|_| "The update’s download was interrupted.")? {
        done += chunk.len() as u64;
        if done > limit {
            return Err("The update is larger than the release says.".into());
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|_| "Could not save the update.")?;
        if shown.elapsed() >= Duration::from_millis(200) {
            shown = Instant::now();
            report(&format!("download {done}"));
        }
    }
    report(&format!("download {done}"));
    file.sync_all().map_err(|_| "Could not save the update.")?;
    Ok(hash.finalize().into())
}

/// Downloads `asset` from release `tag` to `path`, and checks it against its signed checksum.
fn download_verified(tag: &str, asset: &str, size: u64, path: &Path, report: &dyn Fn(&str)) -> Result<(), String> {
    let key = update_key()?;
    tauri::async_runtime::block_on(async {
        let client = client()?;
        let base = format!("{DOWNLOADS}{tag}/{asset}");
        let checksum = fetch_small(&client, &format!("{base}.sha256")).await?;
        let signature = fetch_small(&client, &format!("{base}.sha256.sig")).await?;
        // Checked before the large download, so an unsigned release costs nothing.
        let expected = verified_digest(&checksum, &signature, asset, &key)?;
        let mut file = std::fs::File::create(path).map_err(|_| "Could not save the update.")?;
        let actual = fetch_file(&client, &base, &mut file, size, report).await?;
        report("verify");
        if actual != expected {
            return Err("The downloaded update doesn’t match its signed checksum.".into());
        }
        Ok(())
    })
    .inspect_err(|_| {
        let _ = std::fs::remove_file(path);
    })
}

/// A folder only this user can read, for the download. Replaces the last update's.
fn work_folder() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("dashledge-update-{}", whoami()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|_| "Could not make a folder for the update.")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let meta = std::fs::symlink_metadata(&dir).map_err(|_| "Could not make a folder for the update.")?;
        if meta.file_type().is_symlink() || meta.uid() != unsafe { libc::getuid() } {
            return Err("The update folder belongs to someone else.".into());
        }
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).map_err(|_| "Could not make a folder for the update.")?;
    }
    Ok(dir)
}

fn whoami() -> String {
    #[cfg(unix)]
    return unsafe { libc::getuid() }.to_string();
    #[cfg(not(unix))]
    return std::env::var("USERNAME").unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
}

/// Starts the new copy, which waits for this one to quit (`wait_for_previous`), then quits.
fn relaunch(program: &Path) -> Result<(), String> {
    let mut command = Command::new(program);
    command
        .args(std::env::args_os().skip(1))
        .env(RELAUNCH_ENV, std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // The new AppImage sets these for itself.
    for name in ["APPIMAGE", "APPDIR", "ARGV0", "OWD"] {
        command.env_remove(name);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command.spawn().map_err(|_| "The update installed, but Dashledge could not reopen. Open it again yourself.")?;
    quit();
    Ok(())
}

fn quit() {
    if let Some(app) = crate::updater::app() {
        app.exit(0);
    } else {
        std::process::exit(0);
    }
}

/// Called first thing at launch: a copy an update opened waits until the copy that opened
/// it has quit, so the two never hold the Edge or its touch panel at once.
pub fn wait_for_previous() {
    let Some(pid) = std::env::var(RELAUNCH_ENV).ok().and_then(|v| v.parse::<u32>().ok()) else {
        return;
    };
    std::env::remove_var(RELAUNCH_ENV);
    #[cfg(unix)]
    {
        let started = Instant::now();
        // kill(pid, 0) says whether the process is still there, without signalling it.
        while started.elapsed() < Duration::from_secs(15) && unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    #[cfg(not(unix))]
    let _ = pid;
}

/// Downloads, verifies and installs release `tag`'s `asset`, then reopens Dashledge.
/// `report` gets the updater helper's progress lines: `download <bytes>`, `verify`, `install`.
pub(crate) fn install(install: &Install, tag: &str, asset: &str, size: u64, report: &dyn Fn(&str)) -> Result<(), String> {
    match install {
        Install::Manual => Err("This copy of Dashledge can’t update itself.".into()),
        Install::Windows => {
            let path = work_folder()?.join(asset);
            download_verified(tag, asset, size, &path, report)?;
            report("install");
            let mut command = Command::new(&path);
            // Passive: a progress bar only. /UPDATE keeps shortcuts as the user left them, and
            // /R opens the new version. The installer closes this copy itself.
            command.args(["/P", "/UPDATE", "/R"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const DETACHED_PROCESS: u32 = 0x0000_0008;
                const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
                command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            }
            command.spawn().map_err(|_| "Could not start the installer.")?;
            std::thread::sleep(Duration::from_secs(1));
            quit();
            Ok(())
        }
        Install::AppImage(target) => {
            let dir = target.parent().ok_or("Could not find the AppImage’s folder.")?;
            let name = target.file_name().ok_or("Could not find the AppImage.")?.to_string_lossy();
            // Downloaded beside it, so the swap is one rename on the same file system.
            let staged = dir.join(format!(".{name}.update-{}", std::process::id()));
            if std::fs::File::create(&staged).is_err() {
                return Err(format!("Dashledge can’t write to {}, so it can’t replace its AppImage. Download the new one from the release page.", dir.display()));
            }
            download_verified(tag, asset, size, &staged, report)?;
            report("install");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755))
                    .map_err(|_| "Could not make the new AppImage executable.")?;
            }
            std::fs::rename(&staged, target).map_err(|_| {
                let _ = std::fs::remove_file(&staged);
                "Could not replace the AppImage."
            })?;
            relaunch(target)
        }
        Install::Deb(exe) | Install::Rpm(exe) => {
            let path = work_folder()?.join(asset);
            download_verified(tag, asset, size, &path, report)?;
            report("install-package");
            let path = path.to_string_lossy().into_owned();
            let (tool, args): (&str, Vec<&str>) = match install {
                Install::Deb(_) => ("/usr/bin/apt-get", vec!["install", "-y", &path]),
                _ if Path::new("/usr/bin/dnf").exists() => ("/usr/bin/dnf", vec!["install", "-y", &path]),
                _ if Path::new("/usr/bin/zypper").exists() => {
                    ("/usr/bin/zypper", vec!["--non-interactive", "install", "--allow-unsigned-rpm", &path])
                }
                _ => ("/usr/bin/rpm", vec!["-U", &path]),
            };
            let mut pkexec_args = vec![tool];
            pkexec_args.extend(args);
            // The password prompt waits for the user, so allow time to answer it.
            run("/usr/bin/pkexec", &pkexec_args, &[], Duration::from_secs(15 * 60))?;
            relaunch(exe)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys() -> (ring::signature::Ed25519KeyPair, [u8; 32]) {
        use ring::signature::KeyPair;
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = ring::signature::Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let pair = ring::signature::Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let public: [u8; 32] = pair.public_key().as_ref().try_into().unwrap();
        (pair, public)
    }

    fn signed(pair: &ring::signature::Ed25519KeyPair, body: &str) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD.encode(pair.sign(body.as_bytes())).into_bytes()
    }

    const ASSET: &str = "Dashledge-v1.2.3-linux-x64.AppImage";

    #[test]
    fn a_signed_checksum_gives_its_digest() {
        let (pair, public) = keys();
        let line = format!("{}  {ASSET}\n", "0f".repeat(32));
        let digest = verified_digest(line.as_bytes(), &signed(&pair, &line), ASSET, &public).unwrap();
        assert_eq!(digest, [0x0f; 32]);
    }

    #[test]
    fn an_unsigned_moved_or_damaged_checksum_is_refused() {
        let (pair, public) = keys();
        let (other, _) = keys();
        let line = format!("{}  {ASSET}\n", "ab".repeat(32));
        assert!(verified_digest(line.as_bytes(), &signed(&other, &line), ASSET, &public).unwrap_err().contains("isn’t signed"));
        let tampered = line.replace("ab", "cd");
        assert!(verified_digest(tampered.as_bytes(), &signed(&pair, &line), ASSET, &public).is_err());
        assert!(verified_digest(line.as_bytes(), &signed(&pair, &line), "Dashledge-v1.2.3-linux-x64.deb", &public)
            .unwrap_err()
            .contains("another file"));
        assert!(verified_digest(line.as_bytes(), b"not base64!", ASSET, &public).unwrap_err().contains("damaged"));
        let upper = format!("{}  {ASSET}\n", "AB".repeat(32));
        assert!(verified_digest(upper.as_bytes(), &signed(&pair, &upper), ASSET, &public).is_err());
        let short = format!("{}  {ASSET}\n", "ab".repeat(31));
        assert!(verified_digest(short.as_bytes(), &signed(&pair, &short), ASSET, &public).is_err());
    }

    #[test]
    fn the_built_in_key_is_a_raw_ed25519_key() {
        assert_eq!(update_key().unwrap().len(), 32);
    }

    #[test]
    fn each_install_names_its_system_and_method() {
        assert_eq!((Install::Windows.system(), Install::Windows.method()), ("windows", "replace"));
        let app = Install::AppImage("/home/me/Dashledge.AppImage".into());
        assert_eq!((app.system(), app.method()), ("linux", "replace"));
        let deb = Install::Deb("/usr/bin/edge-starter".into());
        assert_eq!((deb.system(), deb.method()), ("linux-deb", "package"));
        let rpm = Install::Rpm("/usr/bin/edge-starter".into());
        assert_eq!((rpm.system(), rpm.method()), ("linux-rpm", "package"));
        assert_eq!(Install::Manual.method(), "page");
    }

    #[cfg(unix)]
    #[test]
    fn a_process_that_runs_too_long_is_stopped() {
        let started = Instant::now();
        assert!(run("/bin/sleep", &["5"], &[], Duration::from_millis(300)).unwrap_err().contains("too long"));
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(run("/usr/bin/true", &[], &[], Duration::from_secs(5)).is_ok() || run("/bin/true", &[], &[], Duration::from_secs(5)).is_ok());
    }
}
