//! Links for the tests that check a package can't lead out of its folder.

use std::path::Path;

/// Links `at` to `target`. Windows makes links only in Developer Mode or an elevated
/// shell (GitHub's runners are elevated); without either, the test is skipped with a note.
pub(crate) fn link(target: &Path, at: &Path) -> bool {
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, at);
    #[cfg(windows)]
    let made = if target.is_dir() {
        std::os::windows::fs::symlink_dir(target, at)
    } else {
        std::os::windows::fs::symlink_file(target, at)
    };
    match made {
        Ok(()) => true,
        #[cfg(windows)]
        Err(e) if e.raw_os_error() == Some(1314) => {
            eprintln!("skipped: making a link needs Developer Mode or an elevated shell");
            false
        }
        Err(e) => panic!("link {} -> {}: {e}", at.display(), target.display()),
    }
}
