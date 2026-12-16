"use strict";
// Run only from the checkout. This does not edit, disable or replace a user's
// installed LaunchAgent. Restore its registration after the preview exits.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");
const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const { resolveCanonicalServicePaths } = require("../app/agent-service/paths");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { SERVICE_PROTOCOL_VERSION } = require("../app/agent-service/service-protocol-version");
const paths = resolveCanonicalServicePaths();
const uid = "gui/" + process.getuid();
const label = "com.shoggoth.agent-service";
const plist = path.join(os.homedir(), "Library/LaunchAgents", label + ".plist");
const call = (method) =>
  requestService(paths, {
    id: randomUUID(),
    method,
    token: readClientToken(paths),
    version: SERVICE_PROTOCOL_VERSION,
  });
function version() {
  const hash = createHash("sha256");
  const inputs = [
    "package.json",
    "scripts/companion-dev.cjs",
    "app/agent-service.js",
    "app/ui-entry.js",
    "app/agent-service/server.js",
    "app/agent-service/screen-companion.js",
    "app/agent-service/companion-direct.js",
    "app/agent-service/computer-use-controller.js",
    "resources/companion-ax/companion-ax.m",
    ".vendor/companion-ax/companion-ax.node",
    "app/core/companion-actions.js",
    "app/core/companion-intent.js",
    "app/core/companion-search.js",
    "app/manage-ui/dist/index.html",
    ".vendor/local-media/manifest.json",
    "resources/local-media/secret-media.swift",
    ...fs
      .readdirSync(path.join(root, "app"))
      .filter((n) => n.startsWith("desktop-companion-") && n.endsWith(".js"))
      .map((n) => "app/" + n),
  ];
  for (const input of inputs.sort())
    hash
      .update(input)
      .update("\0")
      .update(fs.readFileSync(path.join(root, input)));
  return pkg.version + "-dev." + hash.digest("hex").slice(0, 16);
}
async function service() {
  const { app } = require("electron");
  if (!process.defaultApp || app.isPackaged) throw Error("Development only");
  // Electron fixes the macOS safeStorage namespace before ready. The
  // Service and UI use different stores, even with the same userData root.
  app.setName(require("../app/mcp-crypto-worker").SHOGGOTH_AGENT_SERVICE_NAME);
  const { safeStorage } = require("electron");
  if (typeof app.setAppPath === "function") app.setAppPath(root);
  if (app.getAppPath() !== root) throw Error("Unexpected source root");
  const stamp = version();
  if (!process.send || process.argv[2] !== "--source-service")
    throw Error("Use npm run start:companion");
  // Check in the same process that will own the Service. Keep its browser
  // cache separate while the installed Service still owns the profile.
  app.setPath("userData", process.argv[3]);
  app.setPath("sessionData", process.argv[3]);
  app.disableHardwareAcceleration();
  require("../app/background-role-activation").prohibitBackgroundActivation(app);
  await app.whenReady();
  if (fs.existsSync(paths.mcpAuthPath)) {
    const { McpAuthSecretStore } = require("../app/agent-service/mcp-auth-secret-store");
    const reader = new McpAuthSecretStore({ paths, access: "helper", safeStorage });
    try {
      reader.open().readForHelper().fill(0);
    } finally {
      await reader.close();
    }
  }
  const start = once(process, "message");
  process.send({ checked: stamp, pid: process.pid });
  if ((await start)[0]?.start !== stamp || version() !== stamp)
    throw Error("Development source changed");
  // Use the existing source-mode broker backed by macOS Keychain. The
  // installed helper authenticates a packaged launchd parent, which this
  // checkout does not have. Keep packaged identity validation unchanged.
  await require("../app/agent-service").startAgentServiceProcess({
    version: stamp,
    safeStorage,
    exitOnStop: true,
  });
  process.send({ ready: stamp, pid: process.pid });
}
function launchctl(...args) {
  return execFileSync("/bin/launchctl", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function registered() {
  try {
    return launchctl("print", uid + "/" + label);
  } catch (e) {
    if (e.status === 113 || e.status === 3) return "";
    throw e;
  }
}
async function waitFor(fn, ms) {
  const until = Date.now() + ms;
  do {
    if (await fn()) return;
    await delay(250);
  } while (Date.now() < until);
  throw Error("Timed out waiting for the local service");
}
async function preview() {
  process.chdir(root);
  const electron = require("electron");
  execFileSync(process.execPath, ["scripts/build-secret-media.cjs", "--check"], {
    stdio: "inherit",
  });
  const stamp = version();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "companion-check-"));
  let restore = false,
    backend,
    ui,
    stopping = false,
    verified = false;
  const stop = () => {
    stopping = true;
    ui?.kill("SIGTERM");
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    backend = spawn(electron, [__filename, "--source-service", profile], {
      cwd: root,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    let ready;
    backend.on("message", (message) => {
      ready = message;
    });
    backend.once("exit", () => {
      if (ui && !stopping) stop();
    });
    const waitForPhase = (phase, ms) =>
      waitFor(() => {
        if (backend.exitCode !== null || backend.signalCode || stopping)
          throw Error("Development Service exited");
        return ready?.[phase] === stamp && ready.pid === backend.pid;
      }, ms);
    await waitForPhase("checked", 600000);
    if (version() !== stamp) throw Error("Development source changed during preflight");
    const loaded = registered();
    if (loaded) {
      const status = await call("service.status");
      if (
        !process.argv.includes("--switch-service") ||
        !loaded.includes("path = " + plist + "\n") ||
        !loaded.includes("program = /Applications/Shoggoth.app/Contents/MacOS/Shoggoth\n") ||
        !loaded.includes("pid = " + status.pid + "\n") ||
        status.maintenanceQuiesced ||
        (await call("service.stopImpact")).totalCount !== 0
      )
        throw Error("Existing Service not idle or not the installed LaunchAgent");
      console.log(
        "[companion-dev] suspending idle installed Service",
        status.pid,
        status.serviceVersion,
      );
      launchctl("bootout", uid + "/" + label);
      restore = true;
      await waitFor(() => {
        try {
          process.kill(status.pid, 0);
          return false;
        } catch (e) {
          return e.code === "ESRCH";
        }
      }, 30000);
    } else if (fs.existsSync(paths.socketPath)) throw Error("Existing unowned Service socket");
    if (stopping) return;
    backend.send({ start: stamp });
    await waitForPhase("ready", 90000);
    const status = await call("service.status");
    if (
      status.pid !== backend.pid ||
      !status.healthy ||
      status.serviceVersion !== stamp ||
      version() !== stamp
    )
      throw Error("Development Service build mismatch");
    verified = true;
    console.log("[companion-dev] verified Service", status.pid, stamp);
    ui = spawn(electron, ["."], {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, SHOGGOTH_COMPANION_DEV_SERVICE: status.pid + "/" + stamp },
    });
    console.log("[companion-dev] starting UI", ui.pid, stamp);
    const [code] = await once(ui, "exit");
    if (code && !stopping) process.exitCode = code;
  } finally {
    stopping = true;
    if (backend?.pid && backend.exitCode === null && !backend.signalCode) {
      // Never cut off a task started during the preview when closing the UI.
      await waitFor(async () => {
        if (backend.exitCode !== null || backend.signalCode || !verified) return true;
        try {
          return (await call("service.stopImpact")).totalCount === 0;
        } catch {
          return false;
        }
      }, Number.MAX_SAFE_INTEGER);
      if (backend.exitCode === null && !backend.signalCode) {
        const exited = once(backend, "exit");
        backend.kill("SIGTERM");
        await exited;
      }
    }
    if (restore && !registered()) {
      launchctl("bootstrap", uid, plist);
      console.log("[companion-dev] restored installed Service");
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
if (
  require.main === module ||
  (process.versions.electron && path.resolve(process.argv[1] || "") === __filename)
) {
  (process.versions.electron ? service() : preview()).catch((error) => {
    console.error("[companion-dev]", error.code || error.message);
    if (process.versions.electron) require("electron").app.exit(1);
    else process.exitCode = 1;
  });
}
module.exports = { version };
