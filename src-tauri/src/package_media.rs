//! The `images` capability. A package view asks for an image its manifest's `images`
//! patterns allow; Dashledge fetches it (with the connection's credential when it is on
//! the connection, without one on a declared host), checks that the bytes really are a
//! raster image, caches it, and returns the bytes. The bridge hands them to the frame,
//! which shows them from a `blob:` URL. The view itself still can't reach the network.
//!
//! Images live 10 minutes in memory. A view that knows how long an image stays right,
//! such as a matchup card for tonight's game, passes `keepUntil`: Dashledge then keeps
//! the image, in memory and on disk, until that moment (at most 8 days ahead), so the
//! server is asked once however often the view or the app restarts.
use crate::package_connector::{self, Request, Target};
use crate::package_manifest::{self, Permission};
use reqwest::Url;
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const CACHE_LIMIT: usize = 64 * 1024 * 1024;
const CACHE_AGE: Duration = Duration::from_secs(600);
/// The furthest ahead a view may ask to keep an image: a week's fixture plus its day.
pub(crate) const KEEP_LIMIT: Duration = Duration::from_secs(8 * 24 * 3600);
/// Disk space for kept images, per package.
const KEPT_LIMIT: u64 = 64 * 1024 * 1024;
/// Which device a discovering widget's next image request goes to.
static DEVICE_TURN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

struct Cached {
    key: String,
    at: Instant,
    /// Kept until this time (milliseconds since the epoch), beyond the usual age.
    until: u64,
    bytes: Arc<Vec<u8>>,
}
static CACHE: LazyLock<Mutex<VecDeque<Cached>>> = LazyLock::new(Default::default);

pub(crate) fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The keep time a view asked for, capped at `KEEP_LIMIT` ahead; none if already past.
pub(crate) fn keep_until(asked: Option<f64>, now: u64) -> Option<u64> {
    let asked = asked.filter(|t| t.is_finite() && *t > now as f64)? as u64;
    Some(asked.min(now + KEEP_LIMIT.as_millis() as u64))
}

/// A cached image and the time it's kept until (0 when it isn't kept).
fn cached(key: &str) -> Option<(Arc<Vec<u8>>, u64)> {
    let mut cache = CACHE.lock().unwrap();
    let index = cache.iter().position(|c| c.key == key)?;
    let entry = cache.remove(index)?;
    if entry.at.elapsed() > CACHE_AGE && entry.until <= now_ms() {
        return None;
    }
    let found = (entry.bytes.clone(), entry.until);
    cache.push_back(entry); // most recently used last
    Some(found)
}

fn remember(key: String, bytes: Arc<Vec<u8>>, until: u64) {
    let mut cache = CACHE.lock().unwrap();
    let until = cache.iter().find(|c| c.key == key).map_or(until, |c| c.until.max(until));
    cache.retain(|c| c.key != key);
    cache.push_back(Cached { key, at: Instant::now(), until, bytes });
    let mut total: usize = cache.iter().map(|c| c.bytes.len()).sum();
    while total > CACHE_LIMIT {
        let Some(oldest) = cache.pop_front() else { break };
        total -= oldest.bytes.len();
    }
}

/// Kept images on disk: one file per image in `<app data>/image-cache/<package>/`, named
/// by a hash of its URL and holding the keep time (8 bytes, big-endian milliseconds)
/// followed by the image.
mod kept {
    use super::*;

    pub fn dir(root: &Path, kind: &str) -> PathBuf {
        root.join(kind)
    }

    fn file(dir: &Path, key: &str) -> PathBuf {
        let digest = ring::digest::digest(&ring::digest::SHA256, key.as_bytes());
        dir.join(format!("{}.img", digest.as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>()))
    }

    fn until(bytes: &[u8]) -> Option<u64> {
        Some(u64::from_be_bytes(bytes.get(..8)?.try_into().ok()?))
    }

    /// A kept image and its keep time, while that hasn't passed.
    pub fn read(dir: &Path, key: &str, now: u64) -> Option<(Vec<u8>, u64)> {
        let path = file(dir, key);
        let mut bytes = std::fs::read(&path).ok()?;
        let until = until(&bytes)?;
        if until <= now || image_kind(&bytes[8..]).is_none() {
            let _ = std::fs::remove_file(path);
            return None;
        }
        Some((bytes.split_off(8), until))
    }

    /// Keep an image until `until` (or longer, if it's already kept longer), then trim
    /// the package's folder: expired images go first, then those due to expire soonest.
    pub fn write(dir: &Path, key: &str, image: &[u8], until: u64, now: u64) -> u64 {
        let path = file(dir, key);
        let until = std::fs::read(&path).ok().and_then(|b| super::kept::until(&b)).map_or(until, |u| u.max(until));
        if std::fs::create_dir_all(dir).is_err() {
            return until;
        }
        let mut bytes = until.to_be_bytes().to_vec();
        bytes.extend_from_slice(image);
        let staged = path.with_extension("tmp");
        if std::fs::write(&staged, &bytes).is_ok() {
            let _ = std::fs::rename(&staged, &path);
        }
        trim(dir, now);
        until
    }

    fn trim(dir: &Path, now: u64) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut files: Vec<(PathBuf, u64, u64)> = entries.flatten().filter_map(|e| {
            let path = e.path();
            let size = e.metadata().ok()?.len();
            let mut head = [0u8; 8];
            use std::io::Read;
            std::fs::File::open(&path).ok()?.read_exact(&mut head).ok()?;
            Some((path, u64::from_be_bytes(head), size))
        }).collect();
        files.sort_by_key(|(_, until, _)| *until);
        let mut total: u64 = files.iter().map(|(_, _, size)| size).sum();
        for (path, until, size) in files {
            if until > now && total <= KEPT_LIMIT {
                break;
            }
            if std::fs::remove_file(&path).is_ok() {
                total -= size;
            }
        }
    }
}

/// Where kept images live for every package: `<app data>/image-cache`.
pub fn kept_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("image-cache"))
}

/// Forget a package's kept images, when it's removed.
pub fn forget(app: &tauri::AppHandle, kind: &str) {
    if let Some(root) = kept_root(app) {
        let _ = std::fs::remove_dir_all(kept::dir(&root, kind));
    }
    CACHE.lock().unwrap().retain(|c| !c.key.starts_with(&format!("{kind}|")));
}

/// The image format of `bytes` by signature: JPEG, PNG, GIF or WebP. SVG and anything
/// else is refused, because only raster images are inert.
pub fn image_kind(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// Where an image request goes, if the manifest allows it.
fn image_url(manifest: &package_manifest::Manifest, target: Option<&Target>, path: &str) -> Result<Url, String> {
    declared_url(manifest, &manifest.images, "image", target, path)
}

/// Where a request for one of the manifest's declared `patterns` goes (its `images` or its
/// `media`): a path under the connection, or a full URL on a connector host, query included.
pub(crate) fn declared_url(manifest: &package_manifest::Manifest, patterns: &[String], what: &str, target: Option<&Target>, path: &str) -> Result<Url, String> {
    let refused = || format!("This widget didn’t declare the {what} “{path}”.");
    let (route, query) = path.split_once('?').map_or((path, None), |(p, q)| (p, Some(q)));
    if query.is_some_and(|q| !package_manifest::image_query(q)) {
        return Err(refused());
    }
    if let Some((origin, rest)) = package_manifest::split_origin(route) {
        let declared = patterns.iter().filter_map(|p| package_manifest::split_origin(p))
            .any(|(o, pattern)| o.eq_ignore_ascii_case(origin) && package_manifest::image_allows(pattern, rest, query));
        let host = manifest.connector.as_ref().is_some_and(|c| c.hosts.iter().any(|h| h.eq_ignore_ascii_case(origin)));
        if !declared || !host {
            return Err(refused());
        }
        return Url::parse(path).map_err(|_| refused());
    }
    let declared = patterns.iter().filter(|p| package_manifest::split_origin(p).is_none())
        .any(|pattern| package_manifest::image_allows(pattern, route, query));
    let target = target.ok_or("Choose a connection for this widget.")?;
    if !declared {
        return Err(refused());
    }
    Ok(package_connector::route_url(&target.base, path))
}

/// Fetch an image a package view asked for. `fresh` skips the cache (a camera snapshot).
/// `keep_until` (milliseconds since the epoch) keeps it, on disk too, until then.
#[tauri::command]
pub async fn package_image(app: tauri::AppHandle, id: String, viewer: String, path: String, fresh: Option<bool>,
    connection: Option<usize>, keep_until: Option<f64>) -> Result<tauri::ipc::Response, String> {
    let (kind, connection) = package_connector::feed_connection(&id, &viewer, connection)?;
    let manifest = package_connector::installed_manifest(&kind)?;
    if !manifest.permissions.contains(&Permission::Images) {
        return Err("This widget didn’t declare the images permission.".into());
    }
    let target = connection.as_ref().map(|c| Target::new(&kind, &c.address)).transpose()?;
    // A discovering widget has no connection: its relative routes are on a device it found,
    // which gets no credential.
    // Its images take turns across the devices, and are cached by path, not by device.
    let device = match (&target, package_connector::Devices::for_manifest(&manifest)) {
        (None, Some(devices)) => devices.base_at(DEVICE_TURN.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
            .map(|base| Target { account: base.clone(), base }),
        _ => None,
    };
    let url = image_url(&manifest, target.as_ref().or(device.as_ref()), &path)?;
    let key = if device.is_some() && package_manifest::split_origin(&path).is_none() { format!("{kind}|device|{path}") } else { format!("{kind}|{url}") };
    let now = now_ms();
    let keep = self::keep_until(keep_until, now);
    let kept_dir = kept_root(&app).map(|root| kept::dir(&root, &kind));
    if fresh != Some(true) {
        if let Some((bytes, kept_until)) = cached(&key) {
            // A longer keep than the one cached: write it through to disk.
            if let (Some(until), Some(dir)) = (keep, &kept_dir) {
                if until > kept_until {
                    let until = kept::write(dir, &key, &bytes, until, now);
                    remember(key, bytes.clone(), until);
                }
            }
            return Ok(tauri::ipc::Response::new(bytes.to_vec()));
        }
        if let Some((bytes, until)) = kept_dir.as_deref().and_then(|dir| kept::read(dir, &key, now)) {
            let until = match (keep, &kept_dir) {
                (Some(asked), Some(dir)) if asked > until => kept::write(dir, &key, &bytes, asked, now),
                _ => until,
            };
            let bytes = Arc::new(bytes);
            remember(key, bytes.clone(), until);
            return Ok(tauri::ipc::Response::new(bytes.to_vec()));
        }
    }
    let auth = manifest.auth_for(connection.as_ref().and_then(|c| c.source_type.as_deref()));
    let request = Request { url, method: "GET".into(), headers: vec![("Accept".into(), "image/*".into())], body: None, timeout: None, range: None };
    let response = package_connector::exchange(&kind, target.as_ref(), &auth, request).await?;
    if !(200..300).contains(&response.status) {
        return Err(format!("Server returned HTTP {}", response.status));
    }
    if image_kind(&response.body).is_none() {
        return Err("That isn’t a JPEG, PNG, GIF or WebP image.".into());
    }
    let bytes = Arc::new(response.body);
    let until = match (keep, &kept_dir) {
        (Some(until), Some(dir)) => kept::write(dir, &key, &bytes, until, now),
        _ => 0,
    };
    remember(key, bytes.clone(), until);
    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manifest() -> package_manifest::Manifest {
        let raw = json!({"apiVersion": 2, "id": "plugin.posters", "title": "Posters", "icon": "i.png", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "auth": {"header": "X-Api-Key"}},
            "permissions": ["images"], "images": ["api/v3/mediacover/*/*.jpg", "https://images.example.com/t/p/*/*"],
            "connector": {"entry": "connector.js", "hosts": ["https://images.example.com"]}});
        package_manifest::validate(&raw, package_manifest::Origin::Installed).unwrap()
    }

    #[test]
    fn only_declared_images_on_the_connection_or_a_declared_host_are_fetched() {
        let m = manifest();
        let base = Url::parse("http://radarr.local:7878/radarr/").unwrap();
        let target = Target { base: base.clone(), account: Url::parse("http://radarr.local:7878/radarr").unwrap() };
        assert_eq!(image_url(&m, Some(&target), "api/v3/mediacover/12/poster-250.jpg?lastWrite=6381").unwrap().as_str(),
            "http://radarr.local:7878/radarr/api/v3/mediacover/12/poster-250.jpg?lastWrite=6381");
        assert_eq!(image_url(&m, Some(&target), "https://images.example.com/t/p/w342/abc.jpg").unwrap().host_str(), Some("images.example.com"));
        for bad in ["api/v3/system/status", "api/v3/mediacover/12/../../config.jpg", "https://evil.example.com/t/p/w342/a.jpg",
                    "https://images.example.com/other/a.jpg", "api/v3/mediacover/12/a.jpg?x=<y>"] {
            assert!(image_url(&m, Some(&target), bad).is_err(), "{bad}");
        }
        assert!(image_url(&m, None, "api/v3/mediacover/1/a.jpg").is_err(), "connection images need a connection");
        // Percent-escapes reach the server as sent, neither decoded nor escaped twice.
        assert_eq!(image_url(&m, Some(&target), "api/v3/mediacover/TA%26M/a%20b.jpg").unwrap().as_str(),
            "http://radarr.local:7878/radarr/api/v3/mediacover/TA%26M/a%20b.jpg");
        assert_eq!(image_url(&m, None, "https://images.example.com/t/p/W%26M/Jos%C3%A9?h=1").unwrap().as_str(),
            "https://images.example.com/t/p/W%26M/Jos%C3%A9?h=1");
        assert!(image_url(&m, Some(&target), "api/v3/mediacover/..%2F..%2Fconfig/a.jpg").is_err());
    }

    #[test]
    fn a_pinned_query_keeps_an_api_image_route_to_its_one_command() {
        // Tautulli's posters come from its API; the grant must not reach any other command.
        let raw = json!({"apiVersion": 2, "id": "plugin.stats", "title": "Stats", "icon": "i.png", "view": {"entry": "index.html"},
            "sources": {"min": 1, "max": 1, "auth": {"query": "apikey"}},
            "permissions": ["images"], "images": ["api/v2?cmd=pms_image_proxy"]});
        let m = package_manifest::validate(&raw, package_manifest::Origin::Installed).unwrap();
        let target = Target { base: Url::parse("http://tautulli.local:8181/").unwrap(), account: Url::parse("http://tautulli.local:8181").unwrap() };
        assert_eq!(image_url(&m, Some(&target), "api/v2?cmd=pms_image_proxy&rating_key=153037&width=300&height=450").unwrap().as_str(),
            "http://tautulli.local:8181/api/v2?cmd=pms_image_proxy&rating_key=153037&width=300&height=450");
        assert_eq!(image_url(&m, Some(&target), "api/v2?cmd=pms_image_proxy&img=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2").unwrap().query(),
            Some("cmd=pms_image_proxy&img=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2"), "escapes pass through as sent");
        for bad in ["api/v2", "api/v2?cmd=delete_all_history", "api/v2?cmd=pms_image_proxy&cmd=restart", "api/v2?c%6Dd=restart&cmd=pms_image_proxy"] {
            assert!(image_url(&m, Some(&target), bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_raster_images_pass_and_the_cache_keeps_the_newest() {
        assert_eq!(image_kind(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        assert_eq!(image_kind(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_kind(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), None);
        assert_eq!(image_kind(b"{\"error\":\"nope\"}"), None);
        remember("t|a".into(), Arc::new(vec![1; 10]), 0);
        remember("t|b".into(), Arc::new(vec![2; 10]), 0);
        assert_eq!(cached("t|a").unwrap().0[0], 1);
        remember("t|huge".into(), Arc::new(vec![3; CACHE_LIMIT]), 0);
        assert!(cached("t|b").is_none(), "the oldest entries make room");
        assert!(cached("t|huge").is_some());
        CACHE.lock().unwrap().clear();

        // A kept entry outlives the usual age; an unkept one doesn't; a shorter keep
        // never shortens a longer one.
        let old = Instant::now().checked_sub(CACHE_AGE * 2).unwrap();
        let later = now_ms() + 3_600_000;
        CACHE.lock().unwrap().extend([
            Cached { key: "t|kept".into(), at: old, until: later, bytes: Arc::new(vec![4]) },
            Cached { key: "t|stale".into(), at: old, until: 0, bytes: Arc::new(vec![5]) },
        ]);
        assert_eq!(cached("t|kept").unwrap().1, later);
        assert!(cached("t|stale").is_none());
        remember("t|kept".into(), Arc::new(vec![4]), later - 1000);
        assert_eq!(cached("t|kept").unwrap().1, later);
        CACHE.lock().unwrap().clear();
    }

    #[test]
    fn keep_times_are_capped_and_past_ones_ignored() {
        let now = 1_000_000_000_000;
        assert_eq!(keep_until(None, now), None);
        assert_eq!(keep_until(Some(now as f64 - 1.0), now), None);
        assert_eq!(keep_until(Some(f64::NAN), now), None);
        assert_eq!(keep_until(Some(f64::INFINITY), now), None);
        assert_eq!(keep_until(Some(now as f64 + 5_000.0), now), Some(now + 5_000));
        assert_eq!(keep_until(Some(now as f64 * 2.0), now), Some(now + KEEP_LIMIT.as_millis() as u64));
    }

    #[test]
    fn kept_images_survive_on_disk_until_their_time_and_the_folder_stays_bounded() {
        const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        let dir = std::env::temp_dir().join(format!("dashledge-kept-{}-{}", std::process::id(), now_ms()));
        let now = 1_000_000_000_000;
        assert!(kept::read(&dir, "k|a", now).is_none(), "nothing kept yet");
        assert_eq!(kept::write(&dir, "k|a", PNG, now + 60_000, now), now + 60_000);
        assert_eq!(kept::read(&dir, "k|a", now), Some((PNG.to_vec(), now + 60_000)));
        // A shorter keep leaves the longer one; a longer keep extends it.
        assert_eq!(kept::write(&dir, "k|a", PNG, now + 1_000, now), now + 60_000);
        assert_eq!(kept::write(&dir, "k|a", PNG, now + 120_000, now), now + 120_000);
        // Past its time the file is gone, and so is one that isn't an image.
        assert!(kept::read(&dir, "k|a", now + 120_000).is_none());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "an expired file is removed on read");
        kept::write(&dir, "k|b", b"<svg/>", now + 60_000, now);
        assert!(kept::read(&dir, "k|b", now).is_none());
        // Over the limit, images due to expire soonest go first.
        let big = [PNG, &vec![0u8; (KEPT_LIMIT / 3) as usize]].concat();
        kept::write(&dir, "k|soon", &big, now + 10_000, now);
        kept::write(&dir, "k|late", &big, now + 90_000, now);
        kept::write(&dir, "k|mid", &big, now + 50_000, now);
        assert!(kept::read(&dir, "k|soon", now).is_none(), "soonest out");
        assert!(kept::read(&dir, "k|mid", now).is_some() && kept::read(&dir, "k|late", now).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
