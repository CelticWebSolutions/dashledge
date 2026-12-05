//! The system's credential store, where the vault key lives: the login Keychain on
//! the Mac. Everything else in the vault is portable; this file is the only part
//! that differs by platform.

/// Why the store didn't hand back a secret.
#[derive(Debug, PartialEq)]
pub enum Error {
    /// The store has no item under that service and account.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    NotFound,
    /// The user declined access, or the store is locked or unavailable.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Locked,
    /// This system has no credential store Dashledge supports yet.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    Unsupported,
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Error;
    use security_framework::passwords::{get_generic_password, set_generic_password};

    /// `errSecItemNotFound`. Every other status, a cancelled prompt included, means
    /// the store is locked to us, so a cancel never looks like a missing key.
    const ITEM_NOT_FOUND: i32 = -25300;

    pub(super) fn classify(code: i32) -> Error {
        if code == ITEM_NOT_FOUND {
            Error::NotFound
        } else {
            Error::Locked
        }
    }
    pub fn read(service: &str, account: &str) -> Result<Vec<u8>, Error> {
        get_generic_password(service, account).map_err(|e| classify(e.code()))
    }
    pub fn write(service: &str, account: &str, secret: &[u8]) -> Result<(), Error> {
        set_generic_password(service, account, secret).map_err(|e| classify(e.code()))
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::Error;
    // Windows and Linux get their stores with the builds that use them. Until then,
    // refuse rather than keep the key somewhere that doesn't last.
    pub fn read(_service: &str, _account: &str) -> Result<Vec<u8>, Error> {
        Err(Error::Unsupported)
    }
    pub fn write(_service: &str, _account: &str, _secret: &[u8]) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub use platform::{read, write};

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn only_a_missing_item_reads_as_not_found() {
        assert_eq!(platform::classify(-25300), Error::NotFound);
        // errSecUserCanceled, errSecAuthFailed, errSecInteractionNotAllowed, errSecNotAvailable.
        for code in [-128, -25293, -25308, -25291] {
            assert_eq!(platform::classify(code), Error::Locked, "status {code}");
        }
    }
}
