#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict"), { EventEmitter } = require("node:events");
const { installManagedPluginHostQuitGate } = require("../app/managed-plugin-host-quit");
async function main() {
  const app = new EventEmitter(); let quits = 0, prevented = 0, stops = 0, failures = 0;
  app.quit = () => { quits += 1; };
  let release, fail = false, managed = false;
  const host = { isManaged: () => managed,
    close: async input => { stops += 1; assert.deepEqual(input, { operationId: "desktop-before-quit", timeoutMs: 60000 });
      await new Promise(resolve => { release = resolve; }); if (fail) throw new Error("own writer not confirmed"); return { state: "stopped" }; } };
  const gate = installManagedPluginHostQuitGate({ app, getHost: () => host, onFailure: () => { failures += 1; } });
  const event = () => ({ preventDefault: () => { prevented += 1; } });
  app.emit("before-quit", event()); assert.equal(prevented, 0); assert.equal(stops, 0);
  managed = true; fail = true;
  app.emit("before-quit", event()); app.emit("before-quit", event()); await Promise.resolve();
  assert.equal(prevented, 2); assert.equal(stops, 1); assert.equal(quits, 0);
  release(); await gate.pending(); assert.equal(gate.complete(), false); assert.equal(failures, 1); assert.equal(quits, 0);
  fail = false; app.emit("before-quit", event()); await Promise.resolve(); release(); await gate.pending();
  assert.equal(stops, 2); assert.equal(quits, 1); assert.equal(gate.complete(), true);
  const old = prevented; app.emit("before-quit", event()); assert.equal(prevented, old);
  const dualApp = new EventEmitter(); let dualQuits = 0, dualFailures = 0; dualApp.quit = () => { dualQuits += 1; };
  let endFirst, endSecond;
  const first = { isManaged: () => true, close: () => new Promise(resolve => { endFirst = resolve; }) };
  const second = { isManaged: () => true, close: () => new Promise(resolve => { endSecond = resolve; }) };
  const dualGate = installManagedPluginHostQuitGate({ app: dualApp, getHosts: () => [first, second, null], onFailure: () => { dualFailures += 1; } });
  dualApp.emit("before-quit", event()); await Promise.resolve();
  endFirst({ state: "stopped" }); await Promise.resolve(); assert.equal(dualQuits, 0);
  endSecond({ state: "needs_verification" }); await dualGate.pending(); assert.equal(dualGate.complete(), false); assert.equal(dualFailures, 1);
  dualApp.emit("before-quit", event()); await Promise.resolve(); endFirst({ state: "stopped" }); endSecond({ state: "stopped" }); await dualGate.pending();
  assert.equal(dualGate.complete(), true); assert.equal(dualQuits, 1);

  // Quit-abort recovery while updater is in installing state: concurrent before-quit
  // stays single-flight and restores launchd + suspended managed hosts exactly once.
  const { createDesktopAppInstallPreparation } = require("../app/desktop-app-install-preparation");
  const { CHANNELS, createDesktopAppUpdateController } = require("../app/desktop-app-update");
  const recoveryApp = new EventEmitter();
  recoveryApp.isPackaged = true;
  recoveryApp.getVersion = () => "0.8.125";
  recoveryApp.quit = () => {};
  const handlers = new Map();
  const ipcMain = { handle: (k, fn) => handlers.set(k, fn), removeHandler: (k) => handlers.delete(k) };
  const webContents = { mainFrame: {}, send: () => {}, isDestroyed: () => false };
  const window = { webContents, isDestroyed: () => false };
  const fakeUpdater = new EventEmitter();
  fakeUpdater.checkForUpdates = () => Promise.resolve(null);
  fakeUpdater.quitAndInstall = () => {};
  let launchdStarts = 0;
  let hostPrepares = 0;
  let releaseClose;
  const managedHost = {
    isManaged: () => true,
    getStatus: () => ({ state: "running" }),
    suspend: async () => ({ state: "stopped" }),
    prepare: () => { hostPrepares += 1; return { state: "preparing" }; },
    close: () => new Promise(resolve => { releaseClose = resolve; }),
  };
  const preparation = createDesktopAppInstallPreparation({
    launchAgent: {
      whenIdle: async () => {},
      status: async () => ({ supported: true, loaded: true }),
      stop: async () => {},
      start: async () => { launchdStarts += 1; },
    },
    suspendBackgroundActions: () => () => {},
    getManagedHosts: () => [managedHost],
  });
  const controller = createDesktopAppUpdateController({
    app: recoveryApp,
    platform: "darwin",
    ipcMain,
    getMainWindow: () => window,
    resourcesPath: "/app/Resources",
    existsSync: (target) => target.endsWith("app-update.yml"),
    readFileSync: () => JSON.stringify({ schemaVersion: 1, distribution: "official", signingMode: "developer-id", updateChannel: "stable" }),
    loadUpdater: () => fakeUpdater,
    loadNativeUpdater: () => null,
    setTimeoutFn: () => ({ unref() {} }),
    clearTimeoutFn: () => {},
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
    defer: (cb) => cb(),
    checkInstallSpace: async () => null,
    recordFailure: () => {},
    ...preparation,
  });
  let recoveryPromise = null;
  const recoveryGate = installManagedPluginHostQuitGate({
    app: recoveryApp,
    getHosts: () => [managedHost],
    onFailure: () => { recoveryPromise = controller.recoverFromQuitAbort(); },
  });
  fakeUpdater.emit("update-downloaded", { version: "0.8.126", downloadedFile: "/cache/update.zip" });
  assert.equal(await handlers.get(CHANNELS.install)({ sender: webContents, senderFrame: webContents.mainFrame }), true);
  assert.equal(controller.getState().status, "installing");
  recoveryApp.emit("before-quit", event());
  recoveryApp.emit("before-quit", event());
  await Promise.resolve();
  releaseClose({ state: "needs_verification" });
  await recoveryGate.pending();
  assert.ok(recoveryPromise);
  const stateAfterAbort = await recoveryPromise;
  assert.equal(stateAfterAbort.status, "downloaded");
  assert.equal(stateAfterAbort.canCheck, true);
  assert.equal(stateAfterAbort.canInstall, true);
  assert.equal(stateAfterAbort.installBlockReason, "install-failed");
  assert.equal(launchdStarts, 1);
  assert.equal(hostPrepares, 1);
  controller.dispose();

  console.log("Managed Host quit gate: PASS (existing mode untouched, concurrent quit single-flight, unconfirmed exit retained, real stop receipt required)");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
