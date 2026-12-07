//! Plugin Directory icons kept on disk, so the Plugin Directory shows them at once on its
//! next opening, even offline.
//!
//! A file is named by the sha256 the signed catalog gives for the icon, so a new version's
//! icon (new bytes, new hash) never collides with the old one, and the bytes on disk are
//! checked against their name on every read. Only `marketplace::image` reads the cache,
//! and only after the current catalog lists the icon, so a file the catalog no longer
//! names is never served. After each verified catalog, icons it no longer lists are
//! removed and the folder is held under `MAX_BYTES`, oldest first.
use dashledge_package_core::catalog;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

/// The most the folder may hold. Icons are small (the catalog caps each at 1 MiB), so this
/// keeps every listed icon for a directory of a few hundred plugins.
pub const MAX_BYTES: u64 = 16 * 1024 * 1024;

/// The cache folder for a registry's icons, beside its record.
pub fn folder(dir: &Path, dev: bool) -> PathBuf {
    dir.join(if dev { "marketplace-dev-icons" } else { "marketplace-icons" })
}

/// A cache file's name: exactly 64 lowercase hex digits.
fn is_hash(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The cached bytes for this sha256, if a file holds exactly them. A file whose bytes
/// don't match its name is removed, so the icon downloads again.
pub fn read(folder: &Path, sha256: &str) -> Option<Vec<u8>> {
    if !is_hash(sha256) {
        return None;
    }
    let path = folder.join(sha256);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > crate::marketplace::MAX_IMAGE as u64 {
        let _ = fs::remove_file(&path);
        return None;
    }
    let bytes = fs::read(&path).ok()?;
    if catalog::sha256_hex(&bytes) != sha256 {
        let _ = fs::remove_file(&path);
        return None;
    }
    // Mark it used, so the size bound evicts icons nobody has opened in longest first.
    if let Ok(file) = fs::File::options().write(true).open(&path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(bytes)
}

/// Keep verified bytes under their sha256. Writes go through a temporary file and a
/// rename, so a reader never sees half an icon.
pub fn write(folder: &Path, sha256: &str, bytes: &[u8]) -> Result<(), String> {
    if !is_hash(sha256) || catalog::sha256_hex(bytes) != sha256 {
        return Err("A Plugin Directory icon doesn’t match the catalog.".into());
    }
    fs::create_dir_all(folder).map_err(|_| "Could not save a Plugin Directory icon.".to_string())?;
    let path = folder.join(sha256);
    let tmp = folder.join(format!(".{sha256}.tmp"));
    fs::write(&tmp, bytes).and_then(|_| fs::rename(&tmp, &path)).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Could not save a Plugin Directory icon.".to_string()
    })
}

/// Remove icons the catalog no longer lists, leftovers that aren't cache files, and then
/// the least recently used icons until the folder holds at most `max_bytes`. Links are
/// removed, never followed.
pub fn prune(folder: &Path, keep: &BTreeSet<String>, max_bytes: u64) {
    let Ok(entries) = fs::read_dir(folder) else { return };
    let mut kept = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            continue;
        }
        if !meta.is_file() || !is_hash(&name) || !keep.contains(&name) {
            let _ = fs::remove_file(&path);
            continue;
        }
        kept.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len(), path));
    }
    let mut total: u64 = kept.iter().map(|(_, len, _)| len).sum();
    kept.sort_by_key(|(modified, _, _)| *modified);
    for (_, len, path) in kept {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn put(folder: &Path, bytes: &[u8]) -> String {
        let sha = catalog::sha256_hex(bytes);
        write(folder, &sha, bytes).unwrap();
        sha
    }

    #[test]
    fn icons_are_kept_by_their_hash_and_checked_on_every_read() {
        let dir = tempfile::tempdir().unwrap();
        let folder = folder(dir.path(), false);
        let sha = put(&folder, b"icon one");
        assert_eq!(read(&folder, &sha).as_deref(), Some(&b"icon one"[..]));
        assert!(write(&folder, &sha, b"other bytes").is_err(), "bytes must match the hash they're saved under");
        assert!(read(&folder, "../marketplace.json").is_none(), "only hash names are read");

        fs::write(folder.join(&sha), b"tampered").unwrap();
        assert!(read(&folder, &sha).is_none(), "a file that doesn't match its name isn't served");
        assert!(!folder.join(&sha).exists(), "and is removed so the icon downloads again");
    }

    #[test]
    fn a_new_version_icon_sits_beside_the_old_and_pruning_drops_what_the_catalog_left() {
        let dir = tempfile::tempdir().unwrap();
        let folder = folder(dir.path(), false);
        let old = put(&folder, b"icon 1.0.0");
        let new = put(&folder, b"icon 1.1.0");
        assert_ne!(old, new);
        fs::write(folder.join("stray.txt"), b"x").unwrap();
        fs::write(folder.join(".abc.tmp"), b"x").unwrap();
        prune(&folder, &BTreeSet::from([new.clone()]), MAX_BYTES);
        assert!(read(&folder, &old).is_none(), "the catalog no longer lists the old icon");
        assert!(read(&folder, &new).is_some());
        let left: Vec<_> = fs::read_dir(&folder).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, vec![std::ffi::OsString::from(&new)], "leftovers go too");
    }

    #[test]
    fn the_size_bound_evicts_the_least_recently_used_icons() {
        let dir = tempfile::tempdir().unwrap();
        let folder = folder(dir.path(), true);
        let a = put(&folder, &[1u8; 100]);
        let b = put(&folder, &[2u8; 100]);
        let c = put(&folder, &[3u8; 100]);
        let past = SystemTime::now() - Duration::from_secs(3600);
        for (sha, age) in [(&a, 3), (&b, 1), (&c, 2)] {
            let file = fs::File::options().write(true).open(folder.join(sha)).unwrap();
            file.set_modified(past - Duration::from_secs(age * 60)).unwrap();
        }
        // Reading `a` makes it the most recently used.
        assert!(read(&folder, &a).is_some());
        prune(&folder, &BTreeSet::from([a.clone(), b.clone(), c.clone()]), 200);
        assert!(folder.join(&a).exists(), "just read");
        assert!(folder.join(&b).exists(), "newer than c");
        assert!(!folder.join(&c).exists(), "least recently used goes first");
    }

    #[cfg(unix)]
    #[test]
    fn links_in_the_folder_are_removed_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let folder = folder(dir.path(), false);
        fs::create_dir_all(&folder).unwrap();
        let outside = dir.path().join("secret");
        fs::write(&outside, b"secret").unwrap();
        let sha = catalog::sha256_hex(b"secret");
        std::os::unix::fs::symlink(&outside, folder.join(&sha)).unwrap();
        assert!(read(&folder, &sha).is_none(), "a link isn't served even when its target matches");
        std::os::unix::fs::symlink(&outside, folder.join(&sha)).unwrap();
        prune(&folder, &BTreeSet::from([sha.clone()]), MAX_BYTES);
        assert!(!folder.join(&sha).exists());
        assert!(outside.exists(), "the link's target is left alone");
    }
}
