import AppKit
import Network
import WebKit

// Isolated WebKit smoke test. No Safari profile, system proxy change or visible window.
guard #available(macOS 14.0, *), CommandLine.arguments.count > 3,
  let page = URL(string: CommandLine.arguments[1]), page.scheme == "http",
  page.host == "127.0.0.1", let port = UInt16(CommandLine.arguments[2]),
  let socksPort = NWEndpoint.Port(rawValue: port)
else { exit(2) }
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
var proxy = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: socksPort))
proxy.matchDomains = Array(CommandLine.arguments.dropFirst(3))
config.websiteDataStore.proxyConfigurations = [proxy]
config.mediaTypesRequiringUserActionForPlayback = []
config.preferences.isElementFullscreenEnabled = false
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 500), configuration: config)
view.load(URLRequest(url: page))
DispatchQueue.main.asyncAfter(deadline: .now() + 100) { exit(1) }
app.run()
