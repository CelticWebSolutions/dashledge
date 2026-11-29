// A macOS WKWebView window that loads a widget view the way Dashledge does: inside a
// sandbox="allow-scripts" frame with an opaque origin. It reports how many of its
// snapshots changed each second, which is what actually reached the screen, and passes
// on any {probe: …} message the view posts to its parent.
//
// Chromium and Playwright's WebKit don't reproduce how Dashledge's WebKit renders. Use
// this to check an animated view before shipping it, and see docs/widget-packages.md →
// Rendering performance for how to profile WebKit's GPU process while it runs.
//
//   swiftc -O scripts/wk-probe.swift -o /tmp/wk-probe
//   /tmp/wk-probe 'http://localhost:5191/?mode=wargames' 12 --edge
//
// Arguments: the view's URL, how many seconds to run (default 12), and --edge to put
// the window on the widest connected screen (the XENEON EDGE) instead of the main one.
import AppKit
import WebKit

let args = CommandLine.arguments
guard args.count > 1 else { print("usage: wk-probe <url> [seconds] [--edge]"); exit(2) }
let url = args[1]
let seconds = args.count > 2 ? Double(args[2]) ?? 12 : 12
let onEdge = args.contains("--edge")

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

final class Relay: NSObject, WKScriptMessageHandler {
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { print(m.body); fflush(stdout) }
}
let config = WKWebViewConfiguration()
config.userContentController.add(Relay(), name: "probe")
let screen = onEdge ? NSScreen.screens.max { $0.frame.width / $0.frame.height < $1.frame.width / $1.frame.height } : NSScreen.main
let frame = screen.map { onEdge ? $0.frame : NSRect(x: $0.frame.minX + 40, y: $0.frame.minY + 200, width: 1920, height: 540) }
  ?? NSRect(x: 40, y: 200, width: 1920, height: 540)
let web = WKWebView(frame: NSRect(origin: .zero, size: frame.size), configuration: config)
let window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
// Above everything, Dashledge's own Edge window included: WebKit stops animation frames
// in a window that macOS reports as covered.
window.level = .screenSaver
window.orderFrontRegardless()
print("{\"screen\": \"\(screen?.localizedName ?? "main") \(Int(frame.width))x\(Int(frame.height))\"}")

let escaped = url.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
web.loadHTMLString("""
<!doctype html><body style="margin:0;background:#000">
<iframe sandbox="allow-scripts" style="border:0;width:100vw;height:100vh" src="\(escaped)"></iframe>
<script>addEventListener('message', e => { if (e.data && e.data.probe) webkit.messageHandlers.probe.postMessage(JSON.stringify(e.data.probe)); });</script>
</body>
""", baseURL: URL(string: url))

// Ten snapshots a second; count those that differ from the one before.
var last = 0, changed = 0, shots = 0
Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
  web.takeSnapshot(with: nil) { image, _ in
    guard let data = image?.tiffRepresentation else { return }
    if data.hashValue != last { changed += 1 }
    last = data.hashValue; shots += 1
    if shots % 10 == 0 { print("{\"screenChanges\": \(changed), \"of\": 10}"); fflush(stdout); changed = 0 }
  }
}
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { app.terminate(nil) }
app.run()
