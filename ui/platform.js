// The system Dashledge runs on, named as Rust's `std::env::consts::OS` names it: `macos`,
// `windows` or `linux`. Each system's webview says so in its user agent: WebKit on the Mac
// says Macintosh, WebView2 says Windows and WebKitGTK says Linux (X11 or Wayland alike).
export function systemOf(agent = globalThis.navigator?.userAgent || '') {
  if (/\bWindows\b/.test(agent)) return 'windows';
  if (/\bLinux\b|\bX11\b/.test(agent)) return 'linux';
  return 'macos';
}
export const system = systemOf();
export const onMac = system === 'macos';
// What Settings calls the computer Dashledge runs on, capitalized and mid-sentence.
export const thisComputer = onMac ? 'This Mac' : 'This computer';
export const thisComputerLower = onMac ? 'this Mac' : 'this computer';
