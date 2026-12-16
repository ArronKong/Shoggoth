// Local, disposable target for the opt-in Companion Live replay. No user data.
import AppKit
import Foundation

func report(_ value: String) {
    FileHandle.standardOutput.write(Data((value + "\n").utf8))
}

final class Fixture: NSObject, NSWindowDelegate {
    let win = NSWindow(contentRect: NSRect(x: 60, y: 130, width: 760, height: 440),
                       styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let title = NSTextField(labelWithString: "")
    var attempts = 0
    var visits = 0
    private var initialMouse = NSEvent.mouseLocation
    private var initialFront: pid_t?
    private var receivedInput = false
    func sampleBackground(_ start: Bool) {
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let mouse = NSEvent.mouseLocation
        if start {
            receivedInput = false
            initialMouse = mouse
            initialFront = front
            report("state:sample")
        } else {
            // Return comparisons only. Never export cursor positions or the foreground application.
            report("sample:\(front != nil && initialFront == front && front != getpid()):\(initialMouse == mouse):\(receivedInput)")
        }
    }
    var duplicate: NSButton?
    func setTestState(_ state: String) {
        guard let homeButton = win.contentView?.subviews.compactMap({ $0 as? NSButton }).first else { return }
        duplicate?.removeFromSuperview()
        duplicate = nil
        homeButton.isEnabled = state != "disabled"
        homeButton.title = state == "alias" ? "返回首页" : state == "caption" ? "主页..." : "主页"
        homeButton.setAccessibilityLabel(homeButton.title)
        if state == "duplicate" {
            let extra = NSButton(title: "主页", target: self, action: #selector(other))
            extra.frame = NSRect(x: 46, y: 40, width: 150, height: 64)
            win.contentView?.addSubview(extra)
            duplicate = extra
        }
        if state == "renamed" { display("不同的窗口") }
        if state == "normal" { display("OpenCode · 测试对话") }
        report("state:" + state)
    }
    func display(_ text: String) {
        win.title = text
        title.stringValue = text
    }
    func control(_ label: String, x: CGFloat, action: Selector) {
        let button = NSButton(title: label, target: self, action: action)
        button.frame = NSRect(x: x, y: 310, width: 150, height: 64)
        button.bezelStyle = .regularSquare
        button.font = .systemFont(ofSize: 26)
        button.setAccessibilityLabel(label)
        win.contentView?.addSubview(button)
    }
    override init() {
        super.init()
        // Only this disposable application's local event queue. Keep no event data.
        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown]) { [weak self] event in
            self?.receivedInput = true
            return event
        }
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.backgroundColor = .white
        title.font = .systemFont(ofSize: 34, weight: .medium)
        title.frame = NSRect(x: 52, y: 160, width: 650, height: 70)
        title.textColor = .black
        win.contentView?.addSubview(title)
        control("主页", x: 46, action: #selector(home))
        control("浏览记录", x: 300, action: #selector(other))
        control("设置", x: 558, action: #selector(settings))
        let menu = NSMenu()
        let item = NSMenuItem()
        menu.addItem(item)
        let actions = NSMenu()
        item.submenu = actions
        for (name, key, sel) in [("刷新", "r", #selector(refresh)), ("撤销", "z", #selector(undo))] {
            let entry = NSMenuItem(title: name, action: sel, keyEquivalent: key)
            entry.target = self
            actions.addItem(entry)
        }
        NSApp.mainMenu = menu
        display("OpenCode · 测试对话")
        show()
    }
    func show() {
        win.orderFrontRegardless()
        report("window:\(win.windowNumber):\(getpid())")
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        attempts += 1
        report("close")
        // Simulate the user's first unsuccessful request without losing data.
        return attempts > 1
    }
    @objc func home() {
        visits += 1
        display("主页 · \(visits)")
        report("home")
    }
    @objc func refresh() { report("refresh") }
    @objc func undo() { report("undo") }
    @objc func other() { report("other") }
    @objc func settings() { report("settings") }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
FileHandle.standardInput.readabilityHandler = { file in
    let text = String(decoding: file.availableData, as: UTF8.self).trimmingCharacters(in: .newlines)
    DispatchQueue.main.async {
        switch text {
        case "open": fixture.display("旅行日记"); fixture.show()
        case "google": fixture.display("Google")
        case "search": fixture.display("GPT - Google 搜索")
        case "disabled", "duplicate", "renamed", "normal", "alias", "caption": fixture.setTestState(text)
        case "sample", "compare": fixture.sampleBackground(text == "sample")
        default: NSApp.terminate(nil)
        }
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 600) { NSApp.terminate(nil) }
app.run()
