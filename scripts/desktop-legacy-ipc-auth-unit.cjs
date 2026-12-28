#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");

function makeCanaryBinary(dir) {
  const canaryFile = path.join(dir, "canary-executed.txt");
  const markerBin = path.join(dir, "canary-cli");
  fs.writeFileSync(
    markerBin,
    `#!/bin/sh\nprintf 'executed' > "${canaryFile}"\necho "canary 9.9.9"\n`,
    { mode: 0o755 },
  );
  return { markerBin, canaryFile };
}

function loadUiEntryWithStub({ userDataDir, inertToken, scanStub }) {
  const ipcHandlers = new Map();
  const ipcListeners = new Map();
  let notificationsCreated = 0;

  const ipcMain = {
    handle(channel, fn) { ipcHandlers.set(channel, fn); },
    removeHandler(channel) { ipcHandlers.delete(channel); },
    on(channel, fn) { ipcListeners.set(channel, fn); },
    removeListener(channel, fn) {
      if (ipcListeners.get(channel) === fn) ipcListeners.delete(channel);
    },
  };

  class Notification {
    static isSupported() { return true; }
    constructor() { notificationsCreated += 1; }
    on() { return this; }
    show() {}
  }

  const electronStub = {
    app: {
      isPackaged: false,
      name: "Shoggoth",
      getPath(key) { return key === "userData" ? userDataDir : os.tmpdir(); },
      getAppPath() { return ROOT; },
      getLocale() { return "en-US"; },
      hasSingleInstanceLock() { return false; },
      quit() {},
      on() {},
      whenReady() { return new Promise(() => {}); },
      setActivationPolicy() {},
    },
    BrowserWindow: class BrowserWindow {},
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    shell: { openExternal: async () => {}, showItemInFolder() {}, openPath: async () => "" },
    ipcMain,
    dialog: { showErrorBox() {}, showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    Notification,
    nativeTheme: { themeSource: "system", shouldUseDarkColors: false, on() {} },
    powerMonitor: { on() {} },
    Tray: class Tray {},
    nativeImage: { createFromPath: () => ({}) },
    globalShortcut: { register: () => false, unregister() {}, unregisterAll() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), on() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    systemPreferences: { getMediaAccessStatus: () => "not-determined", askForMediaAccess: async () => false },
    clipboard: { availableFormats: () => [], readText: () => "", writeText() {} },
    ClipboardItem: class ClipboardItem {},
    desktopCapturer: { getSources: async () => [] },
  };

  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "config.json"),
    JSON.stringify({
      gatewayUrl: "ws://127.0.0.1:18789",
      token: inertToken,
      locale: "en",
      theme: "dark",
      disabledBackends: ["hermes"],
      notifications: { chat: true, cron: true, task: true, proactive: true },
    }),
    { mode: 0o600 },
  );

  const uiEntryPath = require.resolve("../app/ui-entry.js");
  const cliScannerPath = require.resolve("../app/cli-scanner.js");
  const realCliScanner = require(cliScannerPath);

  const originalLoad = Module._load;
  delete require.cache[uiEntryPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "electron") return electronStub;
    if (scanStub && parent?.filename === uiEntryPath && request === "./cli-scanner") {
      return {
        ...realCliScanner,
        scanInstalledClis: scanStub,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    require(uiEntryPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[uiEntryPath];
  }

  return {
    ipcHandlers,
    ipcListeners,
    getNotificationsCreated: () => notificationsCreated,
  };
}

test("legacy root main.js is removed", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "main.js")), false);
});

test("app/ui-entry.js rejects untrusted senders on all legacy openclaw:* IPC handlers", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-ipc-auth-"));
  try {
    const inertToken = "inert-gateway-token-fixture-0001";
    const { markerBin, canaryFile } = makeCanaryBinary(tmpDir);
    let scanCalls = 0;
    const { ipcHandlers, ipcListeners, getNotificationsCreated } = loadUiEntryWithStub({
      userDataDir: path.join(tmpDir, "userData"),
      inertToken,
      scanStub: async () => {
        scanCalls += 1;
        return [];
      },
    });

    const untrustedEvent = {
      sender: { id: 99999, isDestroyed: () => false },
      senderFrame: { url: "https://untrusted.example/subframe" },
      returnValue: undefined,
    };

    // 1. openclaw:resolve-cli-version must not execute non-$PATH binary or return version
    const resolveHandler = ipcHandlers.get("openclaw:resolve-cli-version");
    assert.equal(typeof resolveHandler, "function");
    const resolveRes = await resolveHandler(untrustedEvent, markerBin);
    assert.equal(fs.existsSync(canaryFile), false, "canary binary must never execute");
    assert.notEqual(resolveRes?.ok, true);

    // 2. openclaw:get-config must not leak gateway token to untrusted sender
    const getConfigListener = ipcListeners.get("openclaw:get-config");
    assert.equal(typeof getConfigListener, "function");
    getConfigListener(untrustedEvent);
    assert.equal(untrustedEvent.returnValue, null);
    assert.notEqual(untrustedEvent.returnValue?.token, inertToken);

    // 3. openclaw:scan-cli-tools must fail closed without scanning $PATH
    const scanHandler = ipcHandlers.get("openclaw:scan-cli-tools");
    assert.equal(typeof scanHandler, "function");
    const scanRes = await scanHandler(untrustedEvent);
    assert.equal(scanRes?.ok, false);
    assert.equal(scanCalls, 0, "untrusted scan-cli-tools must not scan $PATH");

    // 4. openclaw:notify must fail closed without showing a notification
    const notifyHandler = ipcHandlers.get("openclaw:notify");
    assert.equal(typeof notifyHandler, "function");
    const notifyRes = await notifyHandler(untrustedEvent, {
      category: "chat",
      title: "Untrusted",
      body: "Should not appear",
    });
    assert.equal(notifyRes, false);
    assert.equal(getNotificationsCreated(), 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cliExecutionGate and openclaw:get-config enforce allowlist and token omission for trusted callers", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-ipc-trusted-"));
  try {
    const { markerBin, canaryFile } = makeCanaryBinary(tmpDir);
    const allowedBin = path.join(tmpDir, "allowed-cli");
    fs.writeFileSync(allowedBin, "#!/bin/sh\necho 'allowed-cli 1.2.3'\n", { mode: 0o755 });

    const { createCliExecutionGate } = require("../app/static-server");
    const { resolveCliVersion } = require("../app/cli-scanner");
    const { trustedRenderer } = require("../app/desktop-model-operation-recovery-ipc");

    // Verify gate blocks non-allowlisted binaries even when executable
    const gate = createCliExecutionGate();
    assert.equal(gate.resolve(markerBin), null);
    assert.equal(gate.resolve(allowedBin), null);
    assert.equal(fs.existsSync(canaryFile), false);

    // After scan remembers allowedBin, only allowedBin resolves
    gate.remember([{ name: "allowed-cli", path: allowedBin }]);
    assert.equal(gate.resolve(markerBin), null);
    const resolved = gate.resolve(allowedBin);
    assert.ok(resolved);
    const release = gate.acquire();
    assert.equal(typeof release, "function");
    try {
      const version = await resolveCliVersion(resolved.path);
      assert.equal(version, "allowed-cli 1.2.3");
    } finally {
      release();
    }

    // Verify trustedRenderer accepts mainWindow.webContents.mainFrame on loopback origin and rejects subframes
    const origin = "http://127.0.0.1:18799";
    const mainFrame = { url: `${origin}/` };
    const webContents = { id: 1, isDestroyed: () => false, mainFrame };
    const mainWindow = { isDestroyed: () => false, webContents };
    assert.equal(trustedRenderer({ sender: webContents, senderFrame: mainFrame }, () => mainWindow, () => origin), true);
    assert.equal(trustedRenderer({ sender: webContents, senderFrame: { url: `${origin}/subframe` } }, () => mainWindow, () => origin), false);
    assert.equal(trustedRenderer({ sender: { id: 2 }, senderFrame: mainFrame }, () => mainWindow, () => origin), false);

    // Verify ui-entry.js omits token from openclaw:get-config and enforces cliExecutionGate in hostOps.resolveCliVersion
    const uiEntrySrc = fs.readFileSync(path.join(ROOT, "app", "ui-entry.js"), "utf8");
    const getConfigMatch = uiEntrySrc.match(/ipcMain\.on\("openclaw:get-config"[\s\S]*?\n\}\);/);
    assert.ok(getConfigMatch, "openclaw:get-config handler should exist");
    assert.doesNotMatch(getConfigMatch[0], /\btoken\b/);
    assert.match(uiEntrySrc, /ipcMain\.on\("openclaw:get-config"[\s\S]*?trustedRenderer\(event, \(\) => mainWindow, \(\) => serverOrigin\)/);
    assert.match(uiEntrySrc, /ipcMain\.handle\("openclaw:scan-cli-tools"[\s\S]*?trustedRenderer\(event, \(\) => mainWindow, \(\) => serverOrigin\)/);
    assert.match(uiEntrySrc, /ipcMain\.handle\("openclaw:resolve-cli-version"[\s\S]*?trustedRenderer\(event, \(\) => mainWindow, \(\) => serverOrigin\)/);
    assert.match(uiEntrySrc, /ipcMain\.handle\("openclaw:notify"[\s\S]*?trustedRenderer\(event, \(\) => mainWindow, \(\) => serverOrigin\)/);
    assert.match(uiEntrySrc, /resolveCliVersion:\s*async \(p\) => \{[\s\S]*?cliExecutionGate\.resolve\(target\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
