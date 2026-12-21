import AppKit

private let language = Locale.Language(identifier: Locale.preferredLanguages.first ?? "en")
private func local(_ zh: String, _ en: String) -> String {
    guard language.languageCode?.identifier == "zh" else { return en }
    if language.script?.identifier == "Hant" {
        return zh.applyingTransform(StringTransform("Hans-Hant"), reverse: false) ?? zh
    }
    return zh
}

private func message(_ error: Error) -> String {
    switch error as? InstallFailure {
    case .busy: return local("另一个安装程序正在运行。", "Another installation is in progress.")
    case .invalid: return local("无法验证 Shoggoth。请检查已安装的应用，或重新下载官方安装包。",
                                "Cannot verify Shoggoth. Check the installed app or download a fresh official copy.")
    case .newer: return local("已安装的 Shoggoth 版本更新，请直接打开它。", "A newer version is already installed. Open it from Applications.")
    case .changed: return local("安装期间应用发生变化，请重试。", "The app changed during installation. Please try again.")
    case .insufficientSpace(let required, let available):
        let missingMB = (required - available + 999_999) / 1_000_000
        return local("磁盘空间不足。请再腾出至少 \(missingMB) MB 空间，然后重新打开安装器。",
                     "Not enough disk space. Free at least \(missingMB) MB more, then reopen the installer.")
    case .quit, .service: return local("未能确认旧版已退出。请稍后重试。", "Could not confirm that the previous version quit. Please try again.")
    case .replace: return local("无法写入「应用程序」。请检查安装权限后重试。", "Cannot write to Applications. Check your permissions and try again.")
    case .launch: return local("无法打开新版 Shoggoth。请从「应用程序」重新打开。", "Could not launch the new version. Open Shoggoth from Applications.")
    case .recovery(let url): return local("无法恢复旧版。旧版保存在", "Could not restore the previous version. It is saved at") + "\n" + url.path
    case nil:
        // Space can also run out during staging, after the initial estimate.
        let failure = error as NSError
        if (failure.domain == NSCocoaErrorDomain && failure.code == NSFileWriteOutOfSpaceError)
            || (failure.domain == NSPOSIXErrorDomain && failure.code == Int(ENOSPC)) {
            return local("磁盘空间不足。请腾出更多空间后重新打开安装器。",
                         "Not enough disk space. Free more space, then reopen the installer.")
        }
        return error.localizedDescription
    }
}

// Run the transaction off the main thread. Launch Services needs a live
// application run loop to report termination and complete the subsequent open.
struct Desktop {
    let destination: URL
    let identifier: String

    // Launch Services and FileManager may spell the same path differently
    // (for example /private/tmp and /tmp). Normalize both sides.
    func matches(_ app: NSRunningApplication) -> Bool {
        app.bundleIdentifier == identifier && app.bundleURL?.standardizedFileURL.path == destination.standardizedFileURL.path
    }

    func instances() -> [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: identifier).filter {
            !$0.isTerminated && matches($0)
        }
    }

    func quit() throws {
        let windows = instances().filter { $0.activationPolicy == .regular }
        for app in windows { _ = app.terminate() }
        let deadline = ProcessInfo.processInfo.systemUptime + 65
        while windows.contains(where: { !$0.isTerminated }) {
            if ProcessInfo.processInfo.systemUptime >= deadline { throw InstallFailure.quit }
            Thread.sleep(forTimeInterval: 0.1)
        }
    }

    func open() throws {
        let finished = DispatchSemaphore(value: 0)
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        config.createsNewApplicationInstance = !instances().contains { $0.activationPolicy == .regular }
        var launched = false
        NSWorkspace.shared.openApplication(at: destination, configuration: config) { app, error in
            launched = error == nil && app.map(matches) == true
            finished.signal()
        }
        guard finished.wait(timeout: .now() + 60) == .success, launched else { throw InstallFailure.launch }
    }
}

@main
private final class InstallerApp: NSObject, NSApplicationDelegate {
    private let status = NSTextField(labelWithString: "")
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 132),
                                  styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    private var running = true

    static func main() {
        let app = NSApplication.shared
        let delegate = InstallerApp()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        running ? .terminateCancel : .terminateNow
    }

    private func show(_ phase: InstallPhase) {
        switch phase {
        case .checking: status.stringValue = local("正在检查版本和磁盘空间…", "Checking version and disk space…")
        case .staging: status.stringValue = local("正在复制 Shoggoth…", "Copying Shoggoth…")
        case .verifying: status.stringValue = local("正在验证应用签名…", "Verifying the app signature…")
        case .quitting: status.stringValue = local("正在退出旧版和后台服务…", "Closing Shoggoth and its services…")
        case .replacing: status.stringValue = local("正在安装新版…", "Installing Shoggoth…")
        case .opening: status.stringValue = local("正在打开 Shoggoth…", "Opening Shoggoth…")
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = local("安装 Shoggoth", "Install Shoggoth")
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        let icon = NSImageView(frame: NSRect(x: 20, y: 28, width: 76, height: 76))
        icon.image = NSApp.applicationIconImage
        let title = NSTextField(labelWithString: window.title)
        title.font = .boldSystemFont(ofSize: 16)
        title.frame = NSRect(x: 112, y: 79, width: 268, height: 22)
        status.frame = NSRect(x: 112, y: 54, width: 268, height: 20)
        status.textColor = .secondaryLabelColor
        let bar = NSProgressIndicator(frame: NSRect(x: 114, y: 31, width: 254, height: 14))
        bar.isIndeterminate = true
        bar.startAnimation(nil)
        for view in [icon, title, status, bar] { window.contentView?.addSubview(view) }
        show(.checking)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.global(qos: .userInitiated).async {
            let desktop = Desktop(destination: installDestination, identifier: appIdentifier)
            let job = AgentJob(label: agentLabel, executable: installDestination.appendingPathComponent("Contents/MacOS/Shoggoth"))
            let installer = Installation(destination: installDestination, identifier: appIdentifier,
                requirement: appRequirement, job: job, quitDesktop: desktop.quit,
                stillRunning: { !desktop.instances().isEmpty }, open: desktop.open,
                report: { phase in DispatchQueue.main.async { self.show(phase) } })
            let result = Result {
                guard let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                else { throw InstallFailure.invalid }
                try installer.install(payload: Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/Shoggoth.app"),
                                      version: version)
            }
            DispatchQueue.main.async {
                self.window.orderOut(nil)
                if case .failure(let error) = result {
                    let alert = NSAlert()
                    alert.messageText = local("未能完成安装", "Installation did not finish")
                    alert.informativeText = message(error)
                    NSApp.activate(ignoringOtherApps: true)
                    alert.runModal()
                }
                self.running = false
                NSApp.terminate(nil)
            }
        }
    }
}
