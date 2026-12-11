import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let root = URL(fileURLWithPath: "/Users/hacker/.local/lib/node_modules/agent-dafeiyu/assets")
let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("pet-manifest.json"))) as! [String:Any]
let controller = PetController(model: ClipPlayer(manifest: manifest), manifest: manifest,
    assetRoot: root.appendingPathComponent("pet"), layoutURL: URL(fileURLWithPath: CommandLine.arguments[1]),
    webuiURL: "http://127.0.0.1/", eventLogURL:nil, snapshotURL:nil)
let checks = controller.runBubbleLayoutAssertions()
print("Native bubble assertions: \(checks) passed")
