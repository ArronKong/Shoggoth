import Foundation

// Link the production transaction, never the production target or UI. The only
// launchctl is this in-memory model, including on failure and recovery paths.
@main
struct DmgInstallFixture {
    static func main() throws {
        if CommandLine.arguments[1] == "--finder-label" {
            let hint = FileManager.default.displayName(atPath: CommandLine.arguments[2])
            print(hint, Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "", separator: "|")
            return
        }
        let root = URL(fileURLWithPath: CommandLine.arguments[1])
        let scenario = CommandLine.arguments[2]
        let version = CommandLine.arguments[3]
        let destination = root.appendingPathComponent("Applications/Shoggoth.app")
        let executable = destination.appendingPathComponent("Contents/MacOS/Shoggoth")
        let id = "ai.shoggoth.fixture"
        let label = "ai.shoggoth.fixture.background"
        var loaded = true, disabled = false
        var events: [String] = []
        let service = AgentJob(label: label, executable: executable) { args in
            switch args[0] {
            case "print":
                if !loaded { return (113, "Could not find service") }
                let program = scenario == "another-job" ? "/other.app/MacOS/other" : executable.path
                return (0, "  program = \(program)\n  --shoggoth-internal-role=agent-service\n")
            case "print-disabled": return (0, "\"\(label)\" => " + (disabled ? "disabled" : "enabled"))
            case "disable":
                if scenario == "refused" { return (1, "failed") }
                disabled = true
            case "bootout":
                precondition(disabled)
                loaded = false
                if scenario == "delayed" { throw InstallFailure.service }
            case "enable": disabled = false
            case "bootstrap": loaded = true
            default: fatalError("Unexpected command")
            }
            events.append(args[0])
            return (0, "")
        }
        var installer = Installation(destination: destination, identifier: id,
            requirement: "identifier \"ai.shoggoth.fixture\"", job: service, quitDesktop: {
                events.append("quit")
                if scenario == "quit-refused" { throw InstallFailure.quit }
            }, stillRunning: { false }, open: {
                events.append("open")
                if scenario == "launch-failed" { throw InstallFailure.launch }
            }, report: { events.append(String(describing: $0)) })
        if scenario == "no-space" || scenario == "no-space-fresh" || scenario == "same" {
            installer.availableBytes = { directory in
                precondition(directory.path == destination.deletingLastPathComponent().path)
                events.append("capacity")
                return 64 * 1024 * 1024 + 1_000_000
            }
        }
        do {
            try installer.install(payload: root.appendingPathComponent("Payload.app"), version: version)
        } catch InstallFailure.insufficientSpace(let required, let available) {
            precondition(required - available >= 1_000_000 && loaded && !disabled)
            events.append("error-space")
        } catch {
            events.append("error-\(error)")
        }
        print(events.joined(separator: ","))
    }
}
