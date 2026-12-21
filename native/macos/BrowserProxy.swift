import Foundation
import Security
import SystemConfiguration

// Run as the logged-in user. configd decides whether macOS needs to request authorization.
// Only the two PAC fields of an otherwise unproxied physical service may be changed.
let enableKey = "ProxyAutoConfigEnable"
let urlKey = "ProxyAutoConfigURLString"
let conflicts = [
  "HTTPEnable", "HTTPSEnable", "SOCKSEnable", "FTPEnable",
  "RTSPEnable", "GopherEnable", "ProxyAutoDiscoveryEnable", enableKey,
]
typealias Config = [String: Any]
enum Problem: String, Error {
  case unavailable, denied, busy, existing, changed, failed, restore, invalid, scoped
}

func primary(_ store: SCDynamicStore) throws -> String {
  for family in ["IPv4", "IPv6"] {
    let state =
      SCDynamicStoreCopyValue(store, "State:/Network/Global/\(family)" as CFString) as? Config
    if let service = state?["PrimaryService"] as? String { return service }
  }
  throw Problem.unavailable
}

func hasProxy(_ config: Config) -> Bool {
  conflicts.contains { (config[$0] as? NSNumber)?.boolValue == true }
}

func serviceProxy(_ prefs: SCPreferences, _ id: String) throws -> SCNetworkProtocol {
  guard let service = SCNetworkServiceCopy(prefs, id as CFString),
    let interface = SCNetworkServiceGetInterface(service),
    let type = SCNetworkInterfaceGetInterfaceType(interface) as String?,
    ["IEEE80211", "Ethernet"].contains(type),
    let proxies = SCNetworkServiceCopyProtocol(service, kSCNetworkProtocolTypeProxies),
    SCNetworkProtocolGetEnabled(proxies)
  else { throw Problem.unavailable }
  return proxies
}

func validate(_ config: Config, in store: SCDynamicStore) throws {
  guard !hasProxy(config), (config[urlKey] as? String ?? "").isEmpty,
    config["ProxyAutoConfigJavaScript"] == nil,
    let current = SCDynamicStoreCopyProxies(store) as? Config, !hasProxy(current)
  else { throw Problem.existing }
}

func preferences(_ auth: AuthorizationRef?) throws -> SCPreferences {
  guard let prefs = SCPreferencesCreateWithAuthorization(nil, "F__K Blocks" as CFString, nil, auth)
  else {
    print("PREFS \(SCError())")
    throw Problem.denied
  }
  return prefs
}

func update(_ auth: AuthorizationRef, id: String, transform: (inout Config) throws -> Void) throws {
  let prefs = try preferences(auth)
  guard SCPreferencesLock(prefs, false) else {
    print("LOCK \(SCError())")
    throw SCError() == kSCStatusPrefsBusy ? Problem.busy : Problem.denied
  }
  defer { SCPreferencesUnlock(prefs) }
  let proxy = try serviceProxy(prefs, id)
  var config = SCNetworkProtocolGetConfiguration(proxy) as? Config ?? [:]
  let old = config as NSDictionary
  try transform(&config)
  if old.isEqual(to: config) { return }
  guard SCNetworkProtocolSetConfiguration(proxy, config as CFDictionary) else {
    print("SET \(SCError())")
    throw Problem.failed
  }
  guard SCPreferencesCommitChanges(prefs) else {
    print("COMMIT \(SCError())")
    throw Problem.failed
  }
  guard SCPreferencesApplyChanges(prefs) else {
    print("APPLY \(SCError())")
    throw Problem.failed
  }
}

func matches(_ url: String) -> Bool {
  guard let components = URLComponents(string: url), let port = components.port,
    (1024...65535).contains(port)
  else { return false }
  return url.range(
    of: #"^http://127\.0\.0\.1:[0-9]{4,5}/[a-f0-9]{32}\.pac$"#, options: .regularExpression) != nil
}

// Capture only the original PAC fields. Do not copy passwords or unrelated proxy settings.
struct Lease: Codable {
  let service: String
  let url: String
  let oldEnable: Int?
  let oldURL: String?
}
func restore(_ auth: AuthorizationRef, lease: Lease, file: URL) throws {
  guard matches(lease.url), (lease.oldURL ?? "").isEmpty, (lease.oldEnable ?? 0) == 0 else {
    throw Problem.invalid
  }
  var last: Error = Problem.restore
  for attempt in 0..<3 {
    if attempt > 0 { Thread.sleep(forTimeInterval: 0.3) }
    do {
      try update(auth, id: lease.service) { config in
        guard config[urlKey] as? String == lease.url else { return }
        config[urlKey] = lease.oldURL
        config[enableKey] = lease.oldEnable
      }
      try FileManager.default.removeItem(at: file)
      return
    } catch {
      last = error
    }
  }
  throw last
}

func authorize() throws -> AuthorizationRef {
  var reference: AuthorizationRef?
  let status = AuthorizationCreate(nil, nil, [], &reference)
  guard status == errAuthorizationSuccess, let auth = reference else {
    print("CREATE \(status)")
    throw Problem.denied
  }
  let rightsStatus = "system.preferences.network".withCString { name in
    var item = AuthorizationItem(name: name, valueLength: 0, value: nil, flags: 0)
    return withUnsafeMutablePointer(to: &item) { pointer in
      var rights = AuthorizationRights(count: 1, items: pointer)
      return AuthorizationCopyRights(auth, &rights, nil, [.extendRights, .interactionAllowed], nil)
    }
  }
  guard rightsStatus == errAuthorizationSuccess else {
    print("AUTH \(rightsStatus)")
    AuthorizationFree(auth, [])
    throw Problem.denied
  }
  return auth
}

// Rolls back a lease left by a helper that was killed. Does nothing when no lease file exists.
func restoreLeftover(file: URL) throws {
  guard FileManager.default.fileExists(atPath: file.path) else { return }
  let auth = try authorize()
  defer { AuthorizationFree(auth, []) }
  try restore(auth, lease: JSONDecoder().decode(Lease.self, from: Data(contentsOf: file)), file: file)
}

func run() throws {
  let args = CommandLine.arguments
  let file = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
    "browser-proxy.json")
  if args.count == 2, args[1] == "--restore" {
    try restoreLeftover(file: file)
    return
  }
  // The PAC address carries a secret path, so it comes through stdin and not through argv (visible in `ps`).
  var pacUrl = ""
  if args.count == 1 {
    pacUrl = readLine(strippingNewline: true) ?? ""
    guard matches(pacUrl) else { throw Problem.invalid }
  } else {
    guard args.count == 2, args[1] == "--check" else { throw Problem.invalid }
  }
  // Keep the configd session open, but always read fresh network and proxy settings.
  guard let store = SCDynamicStoreCreate(nil, "F__K Blocks" as CFString, nil, nil) else {
    throw Problem.unavailable
  }
  let id = try primary(store)
  if args.count == 2 {
    let prefs = try preferences(nil)
    let proxy = try serviceProxy(prefs, id)
    try validate(SCNetworkProtocolGetConfiguration(proxy) as? Config ?? [:], in: store)
    print("AVAILABLE")
    return
  }

  if !FileManager.default.fileExists(atPath: file.path) {
    let proxy = try serviceProxy(preferences(nil), id)
    try validate(SCNetworkProtocolGetConfiguration(proxy) as? Config ?? [:], in: store)
  }
  // During the authorization dialog we own no settings yet. Quit if the parent
  // disappears. Serialize cancellation with the transition to the restore path.
  let queue = DispatchQueue(label: "browser-proxy.authorization")
  let cancellation = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: queue)
  cancellation.setEventHandler { _exit(0) }
  cancellation.resume()
  let auth = try authorize()
  defer { AuthorizationFree(auth, []) }
  cancellation.cancel()
  queue.sync {}
  var fd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
  guard poll(&fd, 1, 0) == 0 else { return }
  if FileManager.default.fileExists(atPath: file.path) {
    try restore(
      auth, lease: JSONDecoder().decode(Lease.self, from: Data(contentsOf: file)), file: file)
  }
  var lease: Lease?
  var result: Error?
  do {
    try update(auth, id: id) { config in
      guard try primary(store) == id else { throw Problem.changed }
      try validate(config, in: store)
      let saved = Lease(
        service: id, url: pacUrl, oldEnable: config[enableKey] as? Int,
        oldURL: config[urlKey] as? String)
      try JSONEncoder().encode(saved).write(to: file, options: .atomic)
      lease = saved
      config[enableKey] = 1
      config[urlKey] = pacUrl
    }
    var active = false
    for _ in 0..<100 {
      if let state = SCDynamicStoreCopyProxies(store) as? Config, state[urlKey] as? String == pacUrl,
        (state[enableKey] as? NSNumber)?.boolValue == true
      {
        active = true
        break
      }
      if poll(&fd, 1, 100) != 0 { break }
    }
    guard active else {
      if let setup = SCDynamicStoreCopyValue(
          store, "Setup:/Network/Service/\(id)/Proxies" as CFString) as? Config,
        setup[urlKey] as? String == pacUrl
      {
        throw Problem.scoped
      }
      throw Problem.failed
    }
    print("READY")
    fflush(stdout)
    // The parent closes stdin on stop. EOF also works when Electron exits unexpectedly.
    while poll(&fd, 1, 1500) == 0 {
      guard try primary(store) == id,
        let state = SCDynamicStoreCopyProxies(store) as? Config, state[urlKey] as? String == pacUrl,
        (state[enableKey] as? NSNumber)?.boolValue == true
      else { throw Problem.changed }
    }
  } catch { result = error }
  if let saved = lease {
    do { try restore(auth, lease: saved, file: file) } catch { throw Problem.restore }
  }
  if let error = result { throw error }
}

signal(SIGPIPE, SIG_IGN)
do { try run() } catch {
  print("ERROR \((error as? Problem)?.rawValue ?? "failed")")
  exit(1)
}
