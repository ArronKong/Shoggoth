"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { CHANNELS, registerDesktopTelemetryIpc } = require("../app/desktop-telemetry-ipc");
const { createConfigStore } = require("../app/core/config-store");
const { tempProfile, fakeClock } = require("./helpers/product-telemetry-fixtures.cjs");

function fixture(diagnostics = {}) {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  ipcMain.removeHandler = (channel) => handlers.delete(channel);
  const powerMonitor = new EventEmitter();
  const state = {
    visible: true,
    focused: true,
    minimized: false,
    destroyed: false,
    idle: "active",
  };
  powerMonitor.getSystemIdleState = () => state.idle;
  const webContents = {
    mainFrame: { url: "http://127.0.0.1:18888/#/chat" },
    isDestroyed: () => state.destroyed,
  };
  const w = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
  });
  const clock = fakeClock();
  const calls = [],
    preferenceCalls = [];
  const signalValue = { kind: "activity", collectionEpoch: randomUUID(), payload: {} };
  const { dispose, observeWindow } = registerDesktopTelemetryIpc({
    ipcMain,
    powerMonitor,
    getMainWindow: () => w,
    getUiOrigin: () => "http://127.0.0.1:18888",
    now: clock.now,
    ...diagnostics,
    telemetry: {
      recordActivity() {
        calls.push("open");
      },
      recordSignal(value) {
        calls.push(value);
      },
      getSettings() {
        return { enabled: true };
      },
      setPreference(field, enabled) {
        preferenceCalls.push([field, enabled]);
        return { error: null };
      },
    },
  });
  const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
  const signal = (value = signalValue) => ipcMain.emit(CHANNELS.signal, trusted, value);
  return {
    ipcMain,
    powerMonitor,
    state,
    webContents,
    w,
    clock,
    calls,
    dispose,
    observeWindow,
    trusted,
    signal,
    signalValue,
    handlers,
    preferenceCalls,
  };
}

test("visible main window counts at attachment and on return without renderer input", () => {
  const f = fixture();
  try {
    f.observeWindow(f.w);
    assert.deepEqual(f.calls, ["open"]);
    f.state.visible = false;
    f.w.emit("focus");
    f.state.visible = true;
    f.powerMonitor.emit("suspend");
    f.w.emit("show");
    f.powerMonitor.emit("resume");
    f.w.webContents.mainFrame.url = "about:blank"; // A renderer reload has no window-open effect.
    assert.deepEqual(f.calls, ["open"]);
    f.w.emit("focus");
    assert.deepEqual(f.calls, ["open"], "restoring the pre-sleep window is not another open");
    f.w.emit("blur");
    f.w.emit("focus");
    f.w.emit("closed");
    f.w.emit("focus");
    assert.deepEqual(f.calls, ["open", "open"]);
  } finally {
    f.dispose();
  }
});

test("only the current main frame at the exact UI origin can submit an empty signal", () => {
  const f = fixture();
  try {
    for (const untrusted of [
      {},
      { sender: {}, senderFrame: f.webContents.mainFrame },
      { sender: f.webContents, senderFrame: {} },
      { sender: f.webContents },
    ])
      f.ipcMain.emit(CHANNELS.signal, untrusted, f.signalValue);
    for (const raw of [
      {},
      { ...f.signalValue, payload: { page: "chat" } },
      { distinct_id: "SECRET_CANARY" },
      null,
      "activity",
      new Array(10000),
    ])
      f.signal(raw);
    for (const url of [
      "http://evil.test/#/chat",
      "http://127.0.0.1:18889/#/chat",
      "http://127.0.0.1:18888/__widget/x",
      "about:blank",
    ]) {
      f.webContents.mainFrame.url = url;
      f.signal();
    }
    assert.equal(f.calls.length, 0);
    f.webContents.mainFrame.url = "http://127.0.0.1:18888/#/settings";
    f.signal();
    assert.deepEqual(f.calls, [f.signalValue]);
  } finally {
    f.dispose();
  }
});

test("hidden/unfocused/minimized/destroyed/locked/unknown/inactive/suspended states never produce activity", () => {
  const f = fixture();
  try {
    for (const [key, value] of [
      ["visible", false],
      ["focused", false],
      ["minimized", true],
      ["destroyed", true],
      ["idle", "locked"],
      ["idle", "unknown"],
    ]) {
      const prev = f.state[key];
      f.state[key] = value;
      f.signal();
      f.state[key] = prev;
    }
    for (const [off, on] of [
      ["lock-screen", "unlock-screen"],
      ["suspend", "resume"],
      ["user-did-resign-active", "user-did-become-active"],
    ]) {
      f.powerMonitor.emit(off);
      f.signal();
      f.powerMonitor.emit(on);
    }
    assert.equal(f.calls.length, 0, "waking/unlocking also does not create activity");
    f.signal();
    assert.equal(f.calls.length, 1);
    for (let n = 0; n < 500; n++) f.signal();
    assert.equal(f.calls.length, 1);
    f.clock.advance(1000);
    f.signal();
    assert.equal(f.calls.length, 2);
    f.clock.set("2026-09-10T23:59:59.999Z");
    f.signal();
    f.clock.advance(1);
    f.signal();
    assert.equal(f.calls.length, 4, "throttle cannot swallow the first next-day interaction");
    f.dispose();
    f.dispose();
    assert.equal(f.powerMonitor.eventNames().length, 0);
    assert.equal(f.ipcMain.listenerCount(CHANNELS.signal), 0);
    assert.equal(f.handlers.size, 0);
  } finally {
    f.dispose();
  }
});

test("only the trusted visible document can modify boolean preferences", () => {
  const f = fixture();
  try {
    const get = f.handlers.get(CHANNELS.getSettings),
      set = f.handlers.get(CHANNELS.setEnabled);
    assert.equal(get({ sender: f.webContents, senderFrame: {} }), null);
    assert.equal(set({ sender: f.webContents, senderFrame: {} }, true), null);
    assert.equal(set(f.trusted, "true"), null);
    assert.equal(set(f.trusted, true, false), null);
    f.state.focused = false;
    assert.equal(set(f.trusted, true), null);
    f.state.focused = true;
    assert.deepEqual(get(f.trusted), { enabled: true });
    assert.deepEqual(set(f.trusted, false), { error: null });
    assert.deepEqual(f.preferenceCalls, [["enabled", false]]);
  } finally {
    f.dispose();
  }
});

test("diagnostic export rechecks the main frame after the native dialog and rejects concurrent requests", async () => {
  const profile = tempProfile();
  const destination = path.join(profile.root, "chosen.txt");
  let choose;
  let dialogs = 0;
  let reads = 0;
  const f = fixture({
    dialog: {
      showSaveDialog() {
        dialogs++;
        return new Promise((resolve) => {
          choose = resolve;
        });
      },
    },
    diagnosticSummary() {
      reads++;
      return "diagnosis";
    },
  });
  const save = f.handlers.get(CHANNELS.saveDiagnosticFile);
  try {
    assert.equal(await save({ sender: f.webContents, senderFrame: {} }), "failed");
    assert.equal(await save(f.trusted, destination), "failed");
    assert.equal(dialogs, 0);
    const pending = save(f.trusted);
    assert.equal(await save(f.trusted), "failed");
    assert.equal(dialogs, 1);
    const oldFrame = f.webContents.mainFrame;
    f.webContents.mainFrame = { url: oldFrame.url };
    choose({ canceled: false, filePath: destination });
    assert.equal(await pending, "failed");
    assert.equal(reads, 0);
    assert.equal(fs.existsSync(destination), false);
    const next = save({ sender: f.webContents, senderFrame: f.webContents.mainFrame });
    choose({ canceled: false, filePath: destination });
    assert.equal(await next, "saved");
    assert.equal(reads, 1);
    assert.equal(fs.readFileSync(destination, "utf8"), "diagnosis");
  } finally {
    f.dispose();
    profile.cleanup();
  }
});

test("the actual preload exposes only the typed signal, preference, and diagnostic bridge", () => {
  let desktop;
  const messages = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../app/preload.js"), "utf8"), {
    require(name) {
      assert.equal(name, "electron");
      return {
        contextBridge: {
          exposeInMainWorld(_name, bridge) {
            desktop = bridge;
          },
        },
        ipcRenderer: {
          sendSync: () => ({}),
          send: (...args) => messages.push(args),
          invoke: (...args) => messages.push(args),
        },
      };
    },
    process: { platform: "linux" },
    localStorage: { removeItem() {}, setItem() {} },
  });
  assert.deepEqual(Object.keys(desktop.productTelemetry), [
    "record",
    "getSettings",
    "setEnabled",
    "saveDiagnosticFile",
  ]);
  desktop.productTelemetry.setEnabled(false);
  desktop.productTelemetry.getSettings();
  assert.deepEqual(messages, [[CHANNELS.setEnabled, false], [CHANNELS.getSettings]]);
});

test("HTTP has no event endpoint; generic config updates cannot re-enable telemetry", async () => {
  const { startStaticServer } = require("../app/static-server");
  const { BackendRegistry } = require("../app/core/backend-registry");
  const p = tempProfile();
  const configStore = createConfigStore(p.configPath);
  configStore.ensure();
  configStore.writeTelemetryPreferences("enabled", false);
  const server = await startStaticServer(0, { configStore, registry: new BackendRegistry() });
  try {
    const put = await fetch(`${server.url}/__api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        locale: "en",
        telemetry: { enabled: true, detailedEnabled: true, policyVersion: 2 },
        exportEnabled: true,
      }),
    });
    assert.equal(put.status, 200);
    const payload = await put.json();
    assert.equal(payload.config.locale, "en");
    assert.equal(payload.config.telemetry.enabled, false);
    assert.equal(Object.hasOwn(payload.config, "exportEnabled"), false);
    for (const route of ["telemetry", "telemetry/activity", "telemetry/settings"]) {
      const reply = await fetch(`${server.url}/__api/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(reply.status, 404);
      await reply.arrayBuffer();
    }
    assert.equal(fs.existsSync(p.statePath), false);
  } finally {
    await server.close();
    p.cleanup();
  }
});

test("composition starts only in locked UI lifecycle and shuts down before asynchronous business cleanup", () => {
  const source = fs.readFileSync(path.join(__dirname, "../app/ui-entry.js"), "utf8");
  const lock = source.indexOf("const gotLock = app.hasSingleInstanceLock()");
  const ready = source.indexOf("app.whenReady().then", lock);
  const create = source.indexOf("productTelemetry = createProductTelemetry(", ready);
  const ensure = source.indexOf("ensureConfigFile({", ready);
  assert.ok(lock >= 0 && ready > lock && create > ready && ensure > create);
  const quitting = source.slice(source.indexOf('app.on("before-quit"'));
  assert.ok(quitting.indexOf("productTelemetry?.close()") < quitting.indexOf("await "));
  assert.match(source, /isPackaged: app\.isPackaged/u);
  for (const file of ["app/bootstrap.js", "app/bootstrap-role.js", "app/agent-service.js"]) {
    assert.doesNotMatch(
      fs.readFileSync(path.join(__dirname, "..", file), "utf8"),
      /require\([^)]*product-telemetry/u,
    );
  }
});
