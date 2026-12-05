//! The system's credential store, where the vault key lives: the login Keychain on
//! the Mac, and the Secret Service (GNOME Keyring, KWallet) on Linux. Everything else
//! in the vault is portable; this file is the only part that differs by platform.

/// Why the store didn't hand back a secret.
#[derive(Debug, PartialEq)]
pub enum Error {
    /// The store has no item under that service and account.
    #[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
    NotFound,
    /// The user declined access, or the store is locked or unavailable.
    #[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
    Locked,
    /// This system has no credential store Dashledge supports yet.
    #[cfg_attr(any(target_os = "macos", target_os = "linux"), allow(dead_code))]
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

#[cfg(target_os = "linux")]
mod platform {
    //! The freedesktop Secret Service over D-Bus, as GNOME Keyring and KWallet offer it.
    //! The secret travels encrypted (`EncryptionType::Dh`), and zbus runs its own
    //! executor, so these blocking calls work from any thread, a Tokio one included.
    use super::Error;
    use secret_service::{blocking::SecretService, EncryptionType, Error as Failure};
    use std::collections::HashMap;

    /// The attributes an item is found by. `application` keeps Dashledge's items apart
    /// from another app's that use the same service and account names.
    fn attributes<'a>(service: &'a str, account: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([("application", "dev.edgeworkbench.desktop"), ("service", service), ("account", account)])
    }

    /// Only "no such item" reads as missing. A dismissed unlock prompt, a locked or
    /// absent keyring, or a D-Bus failure is `Locked`, so it never looks like a lost key.
    pub(super) fn classify(error: &Failure) -> Error {
        match error {
            Failure::NoResult => Error::NotFound,
            _ => Error::Locked,
        }
    }

    fn connect() -> Result<SecretService<'static>, Error> {
        SecretService::connect(EncryptionType::Dh).map_err(|e| classify(&e))
    }

    pub fn read(service: &str, account: &str) -> Result<Vec<u8>, Error> {
        let store = connect()?;
        let found = store.search_items(attributes(service, account)).map_err(|e| classify(&e))?;
        let item = found.unlocked.first().or(found.locked.first()).ok_or(Error::NotFound)?;
        // A locked item asks the keyring to unlock, which may show its own prompt.
        item.ensure_unlocked().map_err(|e| classify(&e))?;
        item.get_secret().map_err(|e| classify(&e))
    }

    pub fn write(service: &str, account: &str, secret: &[u8]) -> Result<(), Error> {
        let store = connect()?;
        let collection = store.get_default_collection().or_else(|_| store.get_any_collection()).map_err(|_| Error::Locked)?;
        collection.ensure_unlocked().map_err(|e| classify(&e))?;
        let label = format!("Dashledge: {service}");
        // `replace` swaps an item with the same attributes instead of adding a second.
        collection
            .create_item(&label, attributes(service, account), secret, true, "application/octet-stream")
            .map(|_| ())
            .map_err(|e| classify(&e))
    }

    /// Remove an item, for tests that leave the keyring as they found it.
    #[cfg(test)]
    pub fn delete(service: &str, account: &str) {
        if let Ok(store) = connect() {
            if let Ok(found) = store.search_items(attributes(service, account)) {
                for item in found.unlocked.iter().chain(found.locked.iter()) {
                    let _ = item.delete();
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod platform {
    use super::Error;
    // Windows gets its store with the build that uses it. Until then,
    // refuse rather than keep the key somewhere that doesn't last.
    pub fn read(_service: &str, _account: &str) -> Result<Vec<u8>, Error> {
        Err(Error::Unsupported)
    }
    pub fn write(_service: &str, _account: &str, _secret: &[u8]) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub use platform::{read, write};

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::*;
    use secret_service::Error as Failure;

    #[test]
    fn only_a_missing_item_reads_as_not_found() {
        assert_eq!(platform::classify(&Failure::NoResult), Error::NotFound);
        for failure in [Failure::Locked, Failure::Prompt, Failure::PromptDisconnected, Failure::Unavailable, Failure::Crypto("bad")] {
            assert_eq!(platform::classify(&failure), Error::Locked, "{failure}");
        }
    }

    /// Needs a running Secret Service: CI's Linux job starts GNOME Keyring for it.
    #[test]
    #[ignore = "needs a Secret Service on the session bus"]
    fn a_key_is_written_read_back_and_replaced() {
        let service = format!("Dashledge test {}", std::process::id());
        let account = "Local vault";
        platform::delete(&service, account);
        assert_eq!(read(&service, account), Err(Error::NotFound), "nothing there yet");
        write(&service, account, &[1, 2, 3]).unwrap();
        assert_eq!(read(&service, account).unwrap(), [1, 2, 3]);
        write(&service, account, &[9; 32]).unwrap();
        assert_eq!(read(&service, account).unwrap(), [9; 32], "a second write replaces the first");
        assert_eq!(read(&service, "Another account"), Err(Error::NotFound), "items are found by account too");
        platform::delete(&service, account);
        assert_eq!(read(&service, account), Err(Error::NotFound));
    }
}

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
