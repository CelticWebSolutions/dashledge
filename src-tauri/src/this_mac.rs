//! This computer's own private IPv4 addresses, for the `{thisMac}` placeholder in a
//! connection form's setup commands (`setup.commands` in package-core's `setup.rs`).
//! A socket proxy on a server, for example, lets only these addresses in. The Mac and
//! Linux list them with getifaddrs, Windows with GetAdaptersAddresses.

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

/// An IPv4 address as a `sockaddr_in` holds it: four bytes in network order, read as a
/// native `u32`.
fn from_network_order(s_addr: u32) -> Ipv4Addr {
    Ipv4Addr::from(u32::from_be(s_addr))
}

/// Every IPv4 address on an interface that is up: getifaddrs, on the Mac and Linux.
#[cfg(unix)]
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
                found.push(from_network_order(addr.sin_addr.s_addr));
            }
        }
        node = entry.ifa_next;
    }
    // SAFETY: `head` came from a successful getifaddrs and is freed exactly once.
    unsafe { libc::freeifaddrs(head) };
    found
}

/// Every IPv4 address on an adapter that is up, on Windows: GetAdaptersAddresses.
#[cfg(windows)]
fn interface_addresses() -> Vec<Ipv4Addr> {
    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_FRIENDLY_NAME,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    let mut found = Vec::new();
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_SKIP_FRIENDLY_NAME;
    // 15 KB is Microsoft's suggested first size; a buffer too small is told the size it needs.
    // The list is built of u64s so it is aligned for the adapter structs.
    let mut size: u32 = 15 * 1024;
    let mut buffer: Vec<u64>;
    let mut tries = 0;
    loop {
        buffer = vec![0u64; (size as usize).div_ceil(8)];
        let head = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: `head` points at `size` writable bytes, aligned for the struct; the call
        // writes at most that and updates `size`.
        let result = unsafe { GetAdaptersAddresses(u32::from(AF_INET), flags, std::ptr::null(), head, &mut size) };
        match result {
            NO_ERROR => break,
            ERROR_BUFFER_OVERFLOW if tries < 3 => tries += 1,
            _ => return found,
        }
    }
    let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while !adapter.is_null() {
        // SAFETY: `adapter` is the list's head or a `Next` link inside `buffer`, which lives
        // until the end of this function.
        let entry = unsafe { &*adapter };
        if entry.OperStatus == IfOperStatusUp {
            let mut unicast = entry.FirstUnicastAddress;
            while !unicast.is_null() {
                // SAFETY: a unicast entry in the same buffer.
                let address = unsafe { &*unicast };
                let sockaddr = address.Address.lpSockaddr;
                // SAFETY: lpSockaddr is non-null; sa_family says whether it is a SOCKADDR_IN.
                if !sockaddr.is_null() && unsafe { (*sockaddr).sa_family } == AF_INET {
                    // SAFETY: an AF_INET address is a SOCKADDR_IN; S_addr is its plain u32 view.
                    let s_addr = unsafe { (*sockaddr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr };
                    found.push(from_network_order(s_addr));
                }
                unicast = address.Next;
            }
        }
        adapter = entry.Next;
    }
    found
}

#[cfg(not(any(unix, windows)))]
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

    #[test]
    fn a_sockaddr_address_reads_in_network_order() {
        assert_eq!(from_network_order(u32::from_ne_bytes([192, 168, 1, 96])), ip("192.168.1.96"));
        assert_eq!(from_network_order(u32::from_ne_bytes([100, 101, 2, 3])), ip("100.101.2.3"));
    }

    /// The Mac's lo0, Linux's lo and Windows' Loopback Pseudo-Interface.
    #[cfg(any(unix, windows))]
    #[test]
    fn this_computer_has_a_loopback_interface() {
        assert!(interface_addresses().contains(&Ipv4Addr::LOCALHOST), "the interface list has loopback");
    }
}
