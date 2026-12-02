//! This Mac's own private IPv4 addresses, for the `{thisMac}` placeholder in a
//! connection form's setup commands (`setup.commands` in package-core's `setup.rs`).
//! A socket proxy on a server, for example, lets only these addresses in.

use std::net::Ipv4Addr;

/// The addresses a home server sees this Mac at: RFC 1918 (10/8, 172.16/12,
/// 192.168/16) and 100.64/10, the shared range Tailscale uses. Not loopback,
/// link-local or anything public.
pub fn wanted(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_private() || (o[0] == 100 && o[1] & 0xC0 == 64)
}

/// The wanted addresses as comma-separated /32 CIDRs, sorted and without repeats.
pub fn cidrs(addresses: impl IntoIterator<Item = Ipv4Addr>) -> Vec<String> {
    let mut list: Vec<Ipv4Addr> = addresses.into_iter().filter(|ip| wanted(*ip)).collect();
    list.sort();
    list.dedup();
    list.into_iter().map(|ip| format!("{ip}/32")).collect()
}

/// Every IPv4 address on an interface that is up.
#[cfg(target_os = "macos")]
fn interface_addresses() -> Vec<Ipv4Addr> {
    let mut found = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list we walk read-only and free once below.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return found;
    }
    let mut node = head;
    while !node.is_null() {
        // SAFETY: `node` is a list entry from getifaddrs, valid until freeifaddrs.
        let entry = unsafe { &*node };
        let up = entry.ifa_flags & libc::IFF_UP as u32 != 0;
        if up && !entry.ifa_addr.is_null() {
            // SAFETY: ifa_addr is non-null; sa_family says whether it is a sockaddr_in.
            let family = unsafe { (*entry.ifa_addr).sa_family };
            if i32::from(family) == libc::AF_INET {
                // SAFETY: an AF_INET address is a sockaddr_in.
                let addr = unsafe { &*(entry.ifa_addr as *const libc::sockaddr_in) };
                found.push(Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr)));
            }
        }
        node = entry.ifa_next;
    }
    // SAFETY: `head` came from a successful getifaddrs and is freed exactly once.
    unsafe { libc::freeifaddrs(head) };
    found
}

#[cfg(not(target_os = "macos"))]
fn interface_addresses() -> Vec<Ipv4Addr> {
    Vec::new()
}

/// This Mac's private IPv4 addresses as /32 CIDRs, for the connection form. Empty when
/// none is found; the form then shows a placeholder to replace by hand.
#[tauri::command]
pub fn this_mac_addresses(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    crate::package_store::settings_only(&window)?;
    Ok(cidrs(interface_addresses()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    #[test]
    fn private_and_tailscale_addresses_are_wanted() {
        for s in ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.254", "192.168.1.96", "100.64.0.1", "100.100.5.7", "100.127.255.255"] {
            assert!(wanted(ip(s)), "{s}");
        }
    }

    #[test]
    fn loopback_link_local_and_public_addresses_are_not() {
        for s in ["127.0.0.1", "169.254.10.2", "8.8.8.8", "0.0.0.0", "255.255.255.255", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.169.0.1", "224.0.0.251"] {
            assert!(!wanted(ip(s)), "{s}");
        }
    }

    #[test]
    fn addresses_become_sorted_unique_host_cidrs() {
        let list = cidrs([ip("192.168.1.115"), ip("127.0.0.1"), ip("192.168.1.96"), ip("169.254.3.4"), ip("192.168.1.115"), ip("100.101.2.3")]);
        assert_eq!(list, ["100.101.2.3/32", "192.168.1.96/32", "192.168.1.115/32"]);
        assert!(cidrs([ip("127.0.0.1")]).is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn this_mac_has_a_loopback_interface() {
        assert!(interface_addresses().contains(&Ipv4Addr::LOCALHOST), "getifaddrs lists lo0");
    }
}
