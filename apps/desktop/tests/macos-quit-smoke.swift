// Run with swift macos-quit-smoke.swift /absolute/path/to/QA.app after granting
// Accessibility access to the terminal. Only isolated Chinese-language QA builds.
import Cocoa

func require(_ success: Bool, _ description: String) {
    if !success { print("FAIL", description); exit(1) }
}

let bundle = Bundle(path: CommandLine.arguments[1])!
let identifier = bundle.bundleIdentifier!
require(identifier.hasPrefix("com.markdownbuddy.local.qa."), "expected a QA bundle identifier")
require(AXIsProcessTrusted(), "Accessibility permission")
func instances() -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
}
require(instances().isEmpty, "QA already running")
let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
let doc = dir.appendingPathComponent("quit-check.md")
let initial = "# Quit check\n"
try initial.write(to: doc, atomically: true, encoding: .utf8)
func read() throws -> String { try String(contentsOf: doc, encoding: .utf8) }

func wait(_ label: String, _ condition: () -> Bool) {
    let deadline = Date().addingTimeInterval(15)
    while !condition() {
        require(Date() < deadline, label)
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
    }
    print("PASS", label)
}
func launch() throws -> NSRunningApplication {
    let process = Process()
    process.executableURL = bundle.executableURL
    process.arguments = [doc.path]
    try process.run()
    wait("QA started") { instances().contains { $0.processIdentifier == process.processIdentifier } }
    let app = NSRunningApplication(processIdentifier: process.processIdentifier)!
    app.activate()
    wait("QA window accessible") {
        return (attribute(AXUIElementCreateApplication(app.processIdentifier), "AXWindows") as? [AXUIElement])?.isEmpty == false
    }
    return app
}
func attribute(_ item: AXUIElement, _ name: String) -> AnyObject? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(item, name as CFString, &value)
    return value
}
func find(_ app: NSRunningApplication, _ role: String, _ text: String) -> AXUIElement? {
    func scan(_ node: AXUIElement) -> AXUIElement? {
        if attribute(node, "AXRole") as? String == role,
           ["AXTitle", "AXDescription", "AXValue"].contains(where: {
               (attribute(node, $0) as? String)?.contains(text) == true
           }) { return node }
        for child in attribute(node, "AXChildren") as? [AXUIElement] ?? [] {
            if let result = scan(child) { return result }
        }
        return nil
    }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    for window in attribute(root, "AXWindows") as? [AXUIElement] ?? [] {
        if let found = scan(window) { return found }
    }
    return nil
}
func press(_ app: NSRunningApplication, _ name: String, role: String = "AXButton") {
    wait(name) {
        guard let item = find(app, role, name) else { return false }
        return AXUIElementPerformAction(item, "AXPress" as CFString) == .success
    }
}
func key(_ app: NSRunningApplication, _ code: CGKeyCode, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
        event.flags = flags
        event.postToPid(app.processIdentifier)
    }
}
let first = try launch()
press(first, "编辑", role: "AXCheckBox")
press(first, "源码", role: "AXCheckBox")
wait("editor ready") { find(first, "AXTextArea", "Quit check") != nil }
// The webview can expose its text before the mode change has focused it.
// Confirm the actual insertion point before the intentional type → quit race.
wait("editor caret at end") {
    guard let editor = find(first, "AXTextArea", "Quit check") else { return false }
    if let value = attribute(editor, "AXSelectedTextRange"), CFGetTypeID(value) == AXValueGetTypeID() {
        var selection = CFRange()
        if AXValueGetValue(value as! AXValue, .cfRange, &selection),
           selection.location == initial.utf16.count && selection.length == 0 { return true }
    }
    key(first, 125, .maskCommand)
    return false
}
key(first, 18) // 1, immediately followed by Command-Q
key(first, 12, .maskCommand)
press(first, "继续使用")
wait("cancel preserved edit") { find(first, "AXTextArea", "1") != nil }
key(first, 12, .maskCommand)
press(first, "保留草稿并退出")
wait("quit after draft persisted") { instances().isEmpty }
require(try read() == initial, "disk after Keep Draft")
let second = try launch()
press(second, "恢复草稿")
wait("draft recovered") { find(second, "AXTextArea", "1") != nil }
require(try read() == initial, "disk after recovery")
key(second, 12, .maskCommand)
press(second, "保存并退出")
wait("quit after save") { instances().isEmpty }
require(try read() == initial + "1", "saved bytes")
print("PASS saved bytes", doc.path)
