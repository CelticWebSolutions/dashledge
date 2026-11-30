// Lutron bridges (lutron-leap auth): the connection form asks for the bridge's address
// and pairs instead of taking a key. Rust (src-tauri/src/leap/) runs the pairing and
// keeps the certificate the bridge signs; the form only shows where it is.

// The address as saved: `leap://host[:port]`. The user types a host name or IP address.
export function leapAddress(text) {
  const raw = String(text || '').trim();
  if (!raw) throw Error('Enter the bridge’s address, such as 192.168.1.20.');
  let url;
  try { url = new URL(/^leap:\/\//i.test(raw) ? raw : 'leap://' + raw); } catch { url = null; }
  if (!url || !url.hostname || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    throw Error('Enter the bridge’s address, such as 192.168.1.20.');
  }
  // Host names ignore case; one spelling keeps one vault entry.
  return 'leap://' + url.host.toLowerCase();
}

// The address as the form shows it: without the scheme.
export const leapShown = address => String(address || '').replace(/^leap:\/\//i, '');

// The status line for each step of pairing.
export const pairingText = {
  unpaired: 'Not paired yet. Pair before you save.',
  waiting: 'Press the small black button on the back of the bridge. Dashledge waits for 3 minutes.',
  paired: version => 'Paired' + (version != null ? ' · LEAP ' + version : '') + '.',
  saved: 'Paired. Pair again only if you reset the bridge or removed Dashledge in the Lutron app.',
  moved: 'The address changed. Pair with the bridge at the new address.',
};
