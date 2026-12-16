import Foundation

// Both the desktop and its LaunchAgent run Contents/MacOS/Shoggoth. A Finder
// copy cannot coordinate them. Run this transaction from the separate DMG app.
enum InstallFailure: Error {
    case busy, invalid, newer, changed, quit, service, replace, launch
    case recovery(URL)
    case insufficientSpace(required: Int64, available: Int64)
}

enum InstallPhase { case checking, staging, verifying, quitting, replacing, opening }

private func run(_ executable: String, _ arguments: [String], timeout: TimeInterval,
                 failure: InstallFailure) throws -> (Int32, String) {
    let process = Process(), output = Pipe()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    process.standardOutput = output
    process.standardError = output
    process.standardInput = FileHandle.nullDevice
    try process.run()
    let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
    defer { timer.cancel() }
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationReason == .exit else { throw failure }
    return (process.terminationStatus, String(decoding: data, as: UTF8.self))
}

struct AgentJob {
    let label: String
    let executable: URL
    var launchctl: ([String]) throws -> (Int32, String) = {
        try run("/bin/launchctl", $0, timeout: 8, failure: .service)
    }
    var domain: String { "gui/\(getuid())" }
    var target: String { "\(domain)/\(label)" }

    private func control(_ command: String, _ argument: String) throws -> String {
        let (code, output) = try launchctl([command, argument])
        if command == "print" && code == 113 && output.contains("Could not find service") { return "" }
        guard code == 0, !command.hasPrefix("print") || !output.isEmpty else { throw InstallFailure.service }
        return output
    }

    // Refuse to unload a job belonging to another installation. Never read
    // chat/run state, and never signal unrelated processes by name.
    func loaded() throws -> Bool {
        let info = try control("print", target)
        if info.isEmpty { return false }
        guard info.split(separator: "\n").contains(where: {
            $0.trimmingCharacters(in: .whitespaces) == "program = " + executable.path
        }), info.contains("--shoggoth-internal-role=agent-service") else { throw InstallFailure.service }
        return true
    }

    func disabled() throws -> Bool {
        let info = try control("print-disabled", domain)
        let pattern = #"(?m)^\s*"?\#(NSRegularExpression.escapedPattern(for: label))"?\s*=>\s*(disabled|true)\s*$"#
        return info.range(of: pattern, options: .regularExpression) != nil
    }

    func stop() throws {
        _ = try control("disable", target)
        // bootout may time out even though launchd has accepted the request.
        // Only disabled AND unloaded constitutes a successful stop.
        if try loaded() { _ = try? control("bootout", target) }
        let until = ProcessInfo.processInfo.systemUptime + 10
        repeat {
            if try !loaded() && disabled() { return }
            Thread.sleep(forTimeInterval: 0.1)
        } while ProcessInfo.processInfo.systemUptime < until
        throw InstallFailure.service
    }

    func restore(wasLoaded: Bool, wasDisabled: Bool) throws {
        if !wasDisabled, try disabled() { _ = try control("enable", target) }
        if wasLoaded, !wasDisabled, try !loaded() {
            let plist = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/LaunchAgents/\(label).plist")
            let (code, _) = try launchctl(["bootstrap", domain, plist.path])
            guard code == 0 else { throw InstallFailure.service }
        }
    }
}

struct Installation {
    let destination: URL
    let identifier: String
    let requirement: String
    let job: AgentJob
    let quitDesktop: () throws -> Void
    let stillRunning: () -> Bool
    let open: () throws -> Void
    let report: (InstallPhase) -> Void
    var availableBytes: (URL) -> Int64? = { directory in
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: directory.path)
        return (attributes?[.systemFreeSize] as? NSNumber)?.int64Value
    }

    // A mounted DMG is compressed. Stage the full app alongside the existing
    // version and leave space for filesystem metadata and concurrent writes.
    private func checkSpace(for payload: URL, in directory: URL) throws {
        guard let free = availableBytes(directory) else { return }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey]
        var required: Int64 = 64 * 1024 * 1024
        guard let files = FileManager.default.enumerator(at: payload,
                includingPropertiesForKeys: Array(keys)) else { throw InstallFailure.invalid }
        for case let file as URL in files {
            let values = try file.resourceValues(forKeys: keys)
            if values.isRegularFile == true {
                required += Int64(values.fileSize ?? 0)
            }
        }
        if free < required { throw InstallFailure.insufficientSpace(required: required, available: free) }
    }

    private func inode(_ url: URL) throws -> ino_t? {
        var info = stat()
        if lstat(url.path, &info) != 0 {
            if errno == ENOENT { return nil }
            throw InstallFailure.invalid
        }
        guard info.st_mode & S_IFMT == S_IFDIR else { throw InstallFailure.invalid }
        return info.st_ino
    }

    // Check the designated requirement on the outer code only. Nested runtimes
    // have other signing identities and are covered by the deep verification.
    private func version(_ app: URL, deep: Bool) throws -> String {
        guard try inode(app) != nil else { throw InstallFailure.invalid }
        for flags in [["-R=" + requirement]] + (deep ? [["--deep"]] : []) {
            let (code, _) = try run("/usr/bin/codesign", ["--verify", "--strict"] + flags + [app.path],
                                    timeout: 180, failure: .invalid)
            guard code == 0 else { throw InstallFailure.invalid }
        }
        // Bundle caches metadata by path, which is stale after an upgrade.
        let data = try Data(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
        guard let info = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              info["CFBundleIdentifier"] as? String == identifier,
              info["CFBundleExecutable"] as? String == "Shoggoth",
              let value = info["CFBundleShortVersionString"] as? String,
              value.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil
        else { throw InstallFailure.invalid }
        return value
    }

    func install(payload: URL, version expected: String) throws {
        let fm = FileManager.default
        let lock = fm.temporaryDirectory.appendingPathComponent(identifier + ".install.lock")
        let fd = Darwin.open(lock.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw InstallFailure.busy }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure.busy }

        let original = try inode(destination)
        if original != nil {
            let old = try version(destination, deep: false)
            switch old.compare(expected, options: .numeric) {
            case .orderedDescending: throw InstallFailure.newer
            case .orderedSame: report(.opening); try open(); return
            default: break
            }
        }

        let directory = destination.deletingLastPathComponent()
        guard fm.isWritableFile(atPath: directory.path) else { throw InstallFailure.replace }
        try checkSpace(for: payload, in: directory)
        report(.staging)
        let scratch = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                 appropriateFor: directory, create: true)
        var preserveBackup = false
        defer { if !preserveBackup { try? fm.removeItem(at: scratch) } }
        let staged = scratch.appendingPathComponent("Shoggoth.app")
        try fm.copyItem(at: payload, to: staged)
        report(.verifying)
        guard try version(staged, deep: true) == expected else { throw InstallFailure.invalid }
        let candidate = try inode(staged)
        guard try inode(destination) == original else { throw InstallFailure.changed }

        var previous: (loaded: Bool, disabled: Bool)?
        do {
            if original != nil {
                report(.quitting)
                previous = try (job.loaded(), job.disabled())
                try quitDesktop()
                guard try inode(destination) == original else { throw InstallFailure.changed }
                try job.stop()
                let until = ProcessInfo.processInfo.systemUptime + 10
                while stillRunning() {
                    if ProcessInfo.processInfo.systemUptime >= until { throw InstallFailure.quit }
                    Thread.sleep(forTimeInterval: 0.1)
                }
                guard try !job.loaded() && job.disabled() else { throw InstallFailure.service }
            }
            report(.replacing)
            guard try inode(destination) == original, try inode(staged) == candidate,
                  original == nil || !stillRunning() else { throw InstallFailure.changed }
            // One same-volume swap keeps the old bundle intact until launch.
            let flags = original == nil ? RENAME_EXCL : RENAME_SWAP
            guard renamex_np(staged.path, destination.path, UInt32(flags)) == 0 else { throw InstallFailure.replace }
            report(.opening)
            do { try open() }
            catch {
                if let original {
                    preserveBackup = true
                    guard (try? inode(destination)) == candidate, (try? inode(staged)) == original,
                          !stillRunning(), renamex_np(staged.path, destination.path, UInt32(RENAME_SWAP)) == 0
                    else {
                        throw InstallFailure.recovery(staged)
                    }
                    preserveBackup = false
                }
                throw InstallFailure.launch
            }
        } catch {
            if let previous, (try? inode(destination)) == original {
                try job.restore(wasLoaded: previous.loaded, wasDisabled: previous.disabled)
            }
            throw error
        }
    }
}
