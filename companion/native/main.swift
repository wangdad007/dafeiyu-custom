import AppKit
import ApplicationServices
import ScreenCaptureKit

// One request per process. No image files, history, input contents, or telemetry.
let args = Array(CommandLine.arguments.dropFirst())
func option(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}
func emit(_ value: [String: Any]) -> Never {
    guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { exit(1) }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
    exit(0)
}
func stopped(_ reason: String, permission: Bool? = nil) -> [String: Any] {
    return ["permission": permission ?? CGPreflightScreenCaptureAccess(), "eligible": false, "reason": reason]
}
let requiredExclusions = [
    "com.agilebits.*", "com.1password.*", "com.bitwarden.*", "com.dashlane.*", "com.lastpass.*", "org.keepassxc.*", "org.keepassx.*",
    "com.apple.keychainaccess", "com.apple.passwords", "com.apple.systempreferences", "com.apple.loginwindow", "com.apple.securityagent",
    "io.github.seawhilt.agent-dafeiyu.helper", "local.dafeiyu.screen-awareness"
]
let suppliedExclusions = (option("--exclude").flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String]) ?? []
let exclusions = (requiredExclusions + suppliedExclusions).map { $0.lowercased() }
func excluded(_ bundle: String) -> Bool {
    let id = bundle.lowercased()
    return exclusions.contains { rule in
        rule.hasSuffix(".*") ? (id == String(rule.dropLast(2)) || id.hasPrefix(String(rule.dropLast()))) : id == rule
    }
}
struct Target {
    let pid: pid_t
    let window: CGWindowID
    let bundle: String
    let bounds: CGRect
    var identity: String { "\(pid):\(window)" }
}
enum Gate {
    case allowed(Target)
    case blocked(String)
}
func frontTarget() -> Gate {
    // Unknown/non-console/login-incomplete sessions fail closed. A missing locked
    // key means unlocked only when the independent console/login checks pass.
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
          session[kCGSessionOnConsoleKey as String] as? Bool == true,
          session[kCGSessionLoginDoneKey as String] as? Bool == true else { return .blocked("session") }
    if let locked = session["CGSSessionScreenIsLocked"] {
        guard let flag = locked as? Bool, flag == false else { return .blocked("session") }
    }
    guard let anyInput = CGEventType(rawValue: UInt32.max) else { return .blocked("session") }
    let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput)
    guard idle.isFinite, idle >= 0 else { return .blocked("session") }
    guard idle < 300 else { return .blocked("away") }
    guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated,
          let bundle = app.bundleIdentifier, !bundle.isEmpty else { return .blocked("session") }
    if excluded(bundle) { return .blocked("excluded") }
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return .blocked("no_window") }
    // The first normal window belonging to the foreground application, in z-order.
    // No title, URL, application name, or text leaves this function.
    for row in list {
        guard (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier,
              (row[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              (row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 0 > 0.9,
              let window = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
              let dictionary = row[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: dictionary),
              bounds.width >= 120, bounds.height >= 80,
              bounds.width <= 20000, bounds.height <= 20000 else { continue }
        return .allowed(Target(pid: app.processIdentifier, window: window, bundle: bundle, bounds: bounds))
    }
    return .blocked("no_window")
}
func status() -> [String: Any] {
    let permission = CGPreflightScreenCaptureAccess()
    guard permission else { return stopped("permission", permission: false) }
    switch frontTarget() {
    case .blocked(let reason): return stopped(reason, permission: true)
    case .allowed(let target): return ["permission": true, "eligible": true, "reason": "ready", "identity": target.identity]
    }
}
func imageResult(_ image: CGImage, identity: String, permission: Bool) -> [String: Any] {
    guard image.width > 0, image.height > 0, image.width <= 1280, image.height <= 1280 else { return stopped("capture_failed", permission: permission) }
    var pixels = [UInt8](repeating: 0, count: 16 * 12 * 4)
    let drew = pixels.withUnsafeMutableBytes { ptr -> Bool in
        guard let context = CGContext(data: ptr.baseAddress, width: 16, height: 12, bitsPerComponent: 8, bytesPerRow: 64,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        context.interpolationQuality = .low
        context.draw(image, in: CGRect(x: 0, y: 0, width: 16, height: 12))
        return true
    }
    guard drew else { return stopped("capture_failed", permission: permission) }
    var signature = Data()
    var luminance = [Double]()
    for i in stride(from: 0, to: pixels.count, by: 4) {
        signature.append(contentsOf: pixels[i..<(i + 3)])
        luminance.append(0.299 * Double(pixels[i]) + 0.587 * Double(pixels[i + 1]) + 0.114 * Double(pixels[i + 2]))
    }
    let average = luminance.reduce(0, +) / Double(luminance.count)
    let variance = luminance.map { ($0 - average) * ($0 - average) }.reduce(0, +) / Double(luminance.count)
    guard variance >= 4 else { return stopped("empty", permission: permission) }
    let rep = NSBitmapImageRep(cgImage: image)
    var encoded: Data?
    for quality in [0.65, 0.45, 0.25] {
        if let data = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]), data.count <= 500 * 1024 {
            encoded = data; break
        }
    }
    guard let data = encoded else { return stopped("capture_failed", permission: permission) }
    return ["permission": permission, "eligible": true, "reason": "ready", "identity": identity,
            "image": data.base64EncodedString(), "signature": signature.base64EncodedString(),
            "width": image.width, "height": image.height]
}
@available(macOS 14.0, *)
func capture() async -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else { return stopped("permission", permission: false) }
    let before: Target
    switch frontTarget() {
    case .blocked(let reason): return stopped(reason)
    case .allowed(let target): before = target
    }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard case .allowed(let current) = frontTarget(), current.identity == before.identity, current.bundle == before.bundle else { return stopped("stale") }
        guard let window = content.windows.first(where: { $0.windowID == before.window && $0.owningApplication?.processID == before.pid && $0.isOnScreen }) else { return stopped("no_window") }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let scale = min(1, 1280 / max(before.bounds.width, before.bounds.height))
        config.width = max(1, Int(before.bounds.width * scale))
        config.height = max(1, Int(before.bounds.height * scale))
        config.showsCursor = false
        config.scalesToFit = true
        config.preservesAspectRatio = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard CGPreflightScreenCaptureAccess(), case .allowed(let after) = frontTarget(),
              after.identity == before.identity, after.bundle == before.bundle else { return stopped("stale") }
        return imageResult(image, identity: before.identity, permission: true)
    } catch {
        return stopped("capture_failed")
    }
}
func synthetic() -> [String: Any] {
    // Generated pixels only; deliberately does not query a session, window list,
    // screen permission, or ScreenCaptureKit.
    let number = option("--number") ?? "0000"
    guard number.count == 4, number.allSatisfy({ $0.isNumber }) else { return stopped("capture_failed", permission: false) }
    let image = NSImage(size: NSSize(width: 640, height: 420))
    image.lockFocus()
    NSColor.white.setFill(); NSRect(x: 0, y: 0, width: 640, height: 420).fill()
    NSColor.systemRed.setFill(); NSBezierPath(rect: NSRect(x: 70, y: 180, width: 150, height: 150)).fill()
    NSColor.systemBlue.setFill(); NSBezierPath(ovalIn: NSRect(x: 420, y: 180, width: 150, height: 150)).fill()
    (number as NSString).draw(at: NSPoint(x: 225, y: 50), withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 64, weight: .bold), .foregroundColor: NSColor.black])
    image.unlockFocus()
    var rect = CGRect(x: 0, y: 0, width: 640, height: 420)
    guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { return stopped("capture_failed", permission: false) }
    // NSImage can be Retina-backed. Normalize to fixed, bounded pixels.
    guard let context = CGContext(data: nil, width: 640, height: 420, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return stopped("capture_failed", permission: false) }
    context.draw(cg, in: rect)
    guard let normalized = context.makeImage() else { return stopped("capture_failed", permission: false) }
    return imageResult(normalized, identity: "0:0", permission: false)
}
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
if args.contains("--synthetic") { emit(synthetic()) }
if args.contains("--authorize") {
    _ = CGRequestScreenCaptureAccess()
    emit(status())
}
if args.contains("--status") { emit(status()) }
if args.contains("--capture") {
    if #available(macOS 14.0, *) {
        Task { emit(await capture()) }
        application.run()
    } else { emit(stopped("helper_unavailable")) }
} else { emit(stopped("capture_failed", permission: false)) }
