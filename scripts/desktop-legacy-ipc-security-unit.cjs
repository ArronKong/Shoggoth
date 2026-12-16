#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  createCliExecutionGate,
  scanInstalledClis,
  resolveCliVersion,
} = require("../app/cli-scanner");
const { trustedRenderer } = require("../app/desktop-model-operation-recovery-ipc");
const { startStaticServer } = require("../app/static-server");
const { notificationPolicy } = require("../app/agent-service/notification-policy");
const nativeNotifications = require("../app/agent-service/native-notification-sender");

const uiEntrySource = fs.readFileSync(path.join(__dirname, "../app/ui-entry.js"), "utf8");
const preloadSource = fs.readFileSync(path.join(__dirname, "../app/preload.js"), "utf8");

function sliceSource(startMarker, endMarker) {
  const start = uiEntrySource.indexOf(startMarker);
  const end = uiEntrySource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing slice markers: ${startMarker} -> ${endMarker}`);
  return uiEntrySource.slice(start, end);
}

const getConfigSlice = sliceSource('ipcMain.on("openclaw:get-config",', "const followUpIpc =");
const cliHandlersSlice = sliceSource(
  'ipcMain.handle("openclaw:scan-cli-tools",',
  "// Desktop notifications. The renderer-side Notifier",
);
const notifySlice = sliceSource(
  "// Desktop notifications. The renderer-side Notifier",
  "// --- App lifecycle",
);

const UI_ORIGIN = "http://127.0.0.1:41999";
const plain = (value) => JSON.parse(JSON.stringify(value));

function createLegacyIpcFixture(overrides = {}) {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);

  const notifications = [];
  class Notification extends EventEmitter {
    static isSupported() {
      return true;
    }
    constructor(opts) {
      super();
      this.opts = opts;
      notifications.push(this);
    }
    show() {}
  }

  function makeWindow(url = `${UI_ORIGIN}/#/settings`) {
    const webContents = new EventEmitter();
    webContents.mainFrame = { url };
    webContents.isLoadingMainFrame = () => false;
    webContents.isDestroyed = () => false;
    webContents.send = () => {};
    return {
      webContents,
      isDestroyed: () => false,
      isFocused: () => false,
      isMinimized: () => false,
      restore() {},
      show() {},
      focus() {},
    };
  }

  const mainWindow = makeWindow();
  const cliExecutionGate = overrides.cliExecutionGate || createCliExecutionGate();
  let scanCalls = 0;
  let resolveCalls = 0;

  const configData = overrides.config || {
    theme: "dark",
    locale: "zh-CN",
    setupCompletedAt: 12345,
    disabledBackends: ["hermes"],
    gatewayUrl: "ws://127.0.0.1:18789",
    token: "super-secret-gateway-token",
    hermesRemotes: [{ profile: "prod", baseUrl: "https://remote.invalid", token: "remote-secret" }],
    notifications: { chat: true, cron: true, task: true, proactive: true },
  };

  const context = vm.createContext({
    ipcMain,
    Notification,
    process: { argv: [] },
    mainWindow,
    serverOrigin: UI_ORIGIN,
    gatewayProxyUrl: "ws://127.0.0.1:18799",
    appIsQuitting: false,
    trustedRenderer,
    cliExecutionGate,
    loginShellEnvReady: Promise.resolve(),
    readConfig: () => configData,
    resolveLocale: (locale) => locale || "en",
    nativeT: (_locale, key) => key,
    scanInstalledClis: async () => {
      scanCalls += 1;
      if (overrides.scanInstalledClis) return overrides.scanInstalledClis();
      return scanInstalledClis();
    },
    resolveCliVersion: async (cliPath) => {
      resolveCalls += 1;
      if (overrides.resolveCliVersion) return overrides.resolveCliVersion(cliPath);
      return resolveCliVersion(cliPath);
    },
    notificationPolicy,
    showNativeNotification: nativeNotifications.showNativeNotification,
    isInternalUrl: (url) => {
      try {
        return new URL(url).origin === UI_ORIGIN;
      } catch {
        return false;
      }
    },
    showMainWindow() {},
  });

  vm.runInContext(getConfigSlice, context, { filename: "ui-entry-get-config.js" });
  vm.runInContext(cliHandlersSlice, context, { filename: "ui-entry-cli.js" });
  vm.runInContext(notifySlice, context, { filename: "ui-entry-notify.js" });

  function trustedEvent() {
    return {
      sender: context.mainWindow.webContents,
      senderFrame: context.mainWindow.webContents.mainFrame,
    };
  }

  function untrustedEvents() {
    const otherWindow = makeWindow();
    return [
      { label: "empty event", event: {} },
      {
        label: "wrong sender webContents",
        event: {
          sender: otherWindow.webContents,
          senderFrame: context.mainWindow.webContents.mainFrame,
        },
      },
      {
        label: "subframe (not mainFrame)",
        event: {
          sender: context.mainWindow.webContents,
          senderFrame: { url: `${UI_ORIGIN}/#/settings` },
        },
      },
      {
        label: "evil origin",
        event: {
          sender: context.mainWindow.webContents,
          senderFrame: Object.assign(context.mainWindow.webContents.mainFrame, {}),
        },
      },
    ].slice(0, 3);
  }

  return {
    context,
    ipcMain,
    handlers,
    notifications,
    cliExecutionGate,
    makeWindow,
    trustedEvent,
    untrustedEvents,
    get scanCalls() {
      return scanCalls;
    },
    get resolveCalls() {
      return resolveCalls;
    },
    getConfig(event) {
      const evt = { ...event };
      ipcMain.emit("openclaw:get-config", evt);
      return evt.returnValue;
    },
  };
}

function requestJson(baseUrl, pathname, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(pathname, baseUrl), { method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          /* ignore */
        }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test("openclaw:get-config returns non-secret startup projection without token for trusted caller and null for untrusted callers", () => {
  const f = createLegacyIpcFixture();

  const trusted = f.getConfig(f.trustedEvent());
  assert.deepEqual(plain(trusted), {
    theme: "dark",
    locale: "zh-CN",
    effectiveLocale: "zh-CN",
    setupCompleted: true,
    disabledBackends: ["hermes"],
    gatewayUrl: "ws://127.0.0.1:18789",
    proxyUrl: "ws://127.0.0.1:18799",
  });
  assert.equal("token" in trusted, false, "plaintext token must never be returned");
  assert.equal("hermesRemotes" in trusted, false, "remote credentials must never be returned");
  const firstRun = createLegacyIpcFixture({ config: { setupCompletedAt: 0 } });
  assert.equal(firstRun.getConfig(firstRun.trustedEvent()).setupCompleted, false);

  for (const { label, event } of f.untrustedEvents()) {
    assert.equal(f.getConfig(event), null, `expected null for ${label}`);
  }

  for (const badUrl of [
    "https://evil.invalid/",
    "http://127.0.0.1:41998/",
    `${UI_ORIGIN}/__plugin/app`,
    `${UI_ORIGIN}/?extra=1`,
    "file:///tmp/index.html",
  ]) {
    f.context.mainWindow.webContents.mainFrame.url = badUrl;
    assert.equal(f.getConfig(f.trustedEvent()), null, `expected null for origin ${badUrl}`);
  }

  f.context.mainWindow.webContents.mainFrame.url = `${UI_ORIGIN}/#/chat`;
  f.context.appIsQuitting = true;
  assert.equal(f.getConfig(f.trustedEvent()), null, "expected null while quitting");
});

test("openclaw:scan-cli-tools, openclaw:resolve-cli-version, and openclaw:notify reject untrusted senders, subframes, bad origins, and quitting", async () => {
  const f = createLegacyIpcFixture({
    scanInstalledClis: async () => [],
    resolveCliVersion: async () => "1.0.0",
  });

  const notifyPayload = {
    category: "chat",
    title: "Test",
    body: "Hello",
    target: "agent:test:main",
  };

  for (const { label, event } of f.untrustedEvents()) {
    const scanRes = await f.handlers.get("openclaw:scan-cli-tools")(event);
    assert.equal(scanRes.ok, false, `scan should fail for ${label}`);
    assert.deepEqual(plain(scanRes.tools), []);

    const versionRes = await f.handlers.get("openclaw:resolve-cli-version")(event, "/bin/sh");
    assert.equal(versionRes.ok, false, `resolve-cli-version should fail for ${label}`);
    assert.equal(versionRes.version, null);

    const notifyRes = await f.handlers.get("openclaw:notify")(event, notifyPayload);
    assert.equal(notifyRes, false, `notify should return false for ${label}`);
  }

  for (const badUrl of [
    "https://evil.invalid/",
    "http://127.0.0.1:41998/",
    `${UI_ORIGIN}/subpath`,
    `${UI_ORIGIN}/?q=1`,
  ]) {
    f.context.mainWindow.webContents.mainFrame.url = badUrl;
    assert.equal((await f.handlers.get("openclaw:scan-cli-tools")(f.trustedEvent())).ok, false);
    assert.equal(
      (await f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), "/bin/sh")).ok,
      false,
    );
    assert.equal(await f.handlers.get("openclaw:notify")(f.trustedEvent(), notifyPayload), false);
  }

  f.context.mainWindow.webContents.mainFrame.url = `${UI_ORIGIN}/#/settings`;
  f.context.appIsQuitting = true;
  assert.equal((await f.handlers.get("openclaw:scan-cli-tools")(f.trustedEvent())).ok, false);
  assert.equal(
    (await f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), "/bin/sh")).ok,
    false,
  );
  assert.equal(await f.handlers.get("openclaw:notify")(f.trustedEvent(), notifyPayload), false);

  assert.equal(f.scanCalls, 0, "untrusted callers must never invoke scanInstalledClis");
  assert.equal(f.resolveCalls, 0, "untrusted callers must never invoke resolveCliVersion");
  assert.equal(f.notifications.length, 0, "untrusted callers must never show notifications");

  f.context.appIsQuitting = false;
  assert.equal(await f.handlers.get("openclaw:notify")(f.trustedEvent(), notifyPayload), true);
  assert.equal(f.notifications.length, 1);
});

test("openclaw:resolve-cli-version enforces shared cliExecutionGate allowlist and concurrency limit with static-server", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-legacy-ipc-cli-"));
  const scanDir = path.join(tempRoot, "scan-bin");
  const rogueDir = path.join(tempRoot, "rogue-bin");
  const execLog = path.join(tempRoot, "exec.log");
  fs.mkdirSync(scanDir);
  fs.mkdirSync(rogueDir);

  const safePath = path.join(scanDir, "safe-cli");
  const roguePath = path.join(rogueDir, "rogue-cli");
  const script =
    "#!/bin/sh\nprintf 'x' >> \"$CLI_EXEC_LOG\"\n/bin/sleep 0.25\nprintf 'safe-cli 2.3.4\\n'\n";
  fs.writeFileSync(safePath, script, { mode: 0o755 });
  fs.writeFileSync(roguePath, script, { mode: 0o755 });

  const originalPath = process.env.PATH;
  const originalLog = process.env.CLI_EXEC_LOG;
  process.env.PATH = scanDir;
  process.env.CLI_EXEC_LOG = execLog;

  const sharedGate = createCliExecutionGate();
  const f = createLegacyIpcFixture({ cliExecutionGate: sharedGate });
  const server = await startStaticServer(0, {
    registry: { backends: new Map() },
    cliExecutionGate: sharedGate,
  });

  try {
    // Before any scan, both safe and rogue paths must be rejected without execution.
    const beforeScan = await f.handlers.get("openclaw:resolve-cli-version")(
      f.trustedEvent(),
      safePath,
    );
    assert.deepEqual(plain(beforeScan), {
      ok: false,
      error: "CLI path not in latest scan",
      version: null,
    });
    assert.equal(fs.existsSync(execLog), false, "unscanned binary must not execute");

    // Scan via IPC populates the shared gate for both IPC and HTTP.
    const scanRes = await f.handlers.get("openclaw:scan-cli-tools")(f.trustedEvent());
    assert.equal(scanRes.ok, true);
    assert.ok(scanRes.tools.some((tool) => tool.path === safePath));

    // Rogue path outside latest scan is still rejected.
    const rogueRes = await f.handlers.get("openclaw:resolve-cli-version")(
      f.trustedEvent(),
      roguePath,
    );
    assert.deepEqual(plain(rogueRes), {
      ok: false,
      error: "CLI path not in latest scan",
      version: null,
    });
    assert.equal(fs.existsSync(execLog), false, "rogue binary must not execute");

    // Scanned path succeeds via IPC and via HTTP sharing the same gate.
    const ipcVersion = await f.handlers.get("openclaw:resolve-cli-version")(
      f.trustedEvent(),
      safePath,
    );
    assert.deepEqual(plain(ipcVersion), { ok: true, version: "safe-cli 2.3.4" });
    assert.equal(fs.readFileSync(execLog, "utf8"), "x");

    const httpVersion = await requestJson(server.url, "/__api/cli/version", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { path: safePath },
    });
    assert.equal(httpVersion.status, 200);
    assert.equal(httpVersion.json?.version, "safe-cli 2.3.4");

    // Shared concurrency cap (CLI_EXECUTION_LIMIT = 2) applies across IPC + HTTP combined.
    const concurrent = await Promise.all([
      f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), safePath),
      f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), safePath),
      requestJson(server.url, "/__api/cli/version", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { path: safePath },
      }),
    ]);
    const ipcOkCount = concurrent.slice(0, 2).filter((item) => item.ok).length;
    const httpOkCount = concurrent[2].status === 200 ? 1 : 0;
    assert.equal(
      ipcOkCount + httpOkCount,
      2,
      "only 2 concurrent executions allowed across IPC + HTTP",
    );
    if (httpOkCount === 0) {
      assert.equal(concurrent[2].status, 429);
    } else {
      assert.ok(
        concurrent
          .slice(0, 2)
          .some((item) => item.ok === false && item.error === "too many CLI executions"),
      );
    }

    // Slots must be released in finally after completion (even after an error).
    const afterConcurrent = await f.handlers.get("openclaw:resolve-cli-version")(
      f.trustedEvent(),
      safePath,
    );
    assert.equal(afterConcurrent.ok, true);
  } finally {
    await server.close();
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalLog === undefined) delete process.env.CLI_EXEC_LOG;
    else process.env.CLI_EXEC_LOG = originalLog;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("openclaw:resolve-cli-version releases execution gate slot when resolveCliVersion throws", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-legacy-ipc-err-"));
  const binPath = path.join(tempRoot, "err-cli");
  fs.writeFileSync(binPath, "#!/bin/sh\necho 1.0\n", { mode: 0o755 });

  let shouldThrow = true;
  const gate = createCliExecutionGate();
  gate.remember([{ name: "err-cli", path: binPath }]);
  const f = createLegacyIpcFixture({
    cliExecutionGate: gate,
    resolveCliVersion: async () => {
      if (shouldThrow) throw new Error("boom");
      return "1.0";
    },
  });

  try {
    const failed1 = await f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), binPath);
    const failed2 = await f.handlers.get("openclaw:resolve-cli-version")(f.trustedEvent(), binPath);
    assert.equal(failed1.ok, false);
    assert.equal(failed2.ok, false);

    shouldThrow = false;
    const recovered = await f.handlers.get("openclaw:resolve-cli-version")(
      f.trustedEvent(),
      binPath,
    );
    assert.deepEqual(plain(recovered), { ok: true, version: "1.0" });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("preload.js does not seed token into sessionStorage, strips token from getConfig(), and handles null response safely", () => {
  function runPreload(ipcReturnValue) {
    const localStore = new Map();
    const sessionStore = new Map();
    const ipcRenderer = new EventEmitter();
    ipcRenderer.sendSync = (channel) => {
      assert.equal(channel, "openclaw:get-config");
      return ipcReturnValue;
    };
    ipcRenderer.invoke = async () => true;
    ipcRenderer.send = () => {};
    let exposed = null;
    vm.runInNewContext(preloadSource, {
      require(name) {
        assert.equal(name, "electron");
        return {
          ipcRenderer,
          webUtils: { getPathForFile: () => "" },
          contextBridge: {
            exposeInMainWorld(_name, value) {
              exposed = value;
            },
          },
        };
      },
      process: { platform: "linux" },
      location: { protocol: "http:", host: "127.0.0.1:41999", pathname: "/" },
      localStorage: {
        getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
        setItem: (k, v) => localStore.set(k, String(v)),
        removeItem: (k) => localStore.delete(k),
      },
      sessionStorage: {
        getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
        setItem: (k, v) => sessionStore.set(k, String(v)),
        removeItem: (k) => sessionStore.delete(k),
      },
    });
    return { exposed, localStore, sessionStore };
  }

  // Case 1: Trusted startup config (even if a legacy stub includes token, it must be stripped and never written to sessionStorage).
  const loaded = runPreload({
    theme: "light",
    locale: "en",
    effectiveLocale: "en",
    disabledBackends: ["openclaw"],
    gatewayUrl: "ws://127.0.0.1:18789",
    proxyUrl: "ws://127.0.0.1:18799",
    token: "must-not-be-stored",
  });
  assert.equal(
    loaded.sessionStore.size,
    0,
    "preload must not write any token key to sessionStorage",
  );
  const cfg = loaded.exposed.getConfig();
  assert.deepEqual(plain(cfg), {
    theme: "light",
    locale: "en",
    effectiveLocale: "en",
    disabledBackends: ["openclaw"],
    gatewayUrl: "ws://127.0.0.1:18789",
    proxyUrl: "ws://127.0.0.1:18799",
  });
  assert.equal("token" in cfg, false, "window.openclawDesktop.getConfig() must not expose token");
  assert.equal(loaded.localStore.get("openclaw.i18n.locale"), "en");

  // Case 2: Untrusted frame receives null from openclaw:get-config; preload must fall back cleanly without crashing or exposing token.
  const rejected = runPreload(null);
  assert.equal(rejected.sessionStore.size, 0);
  const fallbackCfg = rejected.exposed.getConfig();
  assert.deepEqual(plain(fallbackCfg), { gatewayUrl: "", locale: "", effectiveLocale: "" });
  assert.equal("token" in fallbackCfg, false);
});
