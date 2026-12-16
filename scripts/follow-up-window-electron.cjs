"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");

if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/follow-up-windows-"));
  try {
    const child = spawnSync(require("electron"), [__filename, "--fixture", root], {
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, NO_PROXY: "127.0.0.1,localhost" },
      timeout: 30_000,
      stdio: "inherit",
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, `Electron exited with ${child.signal ?? child.status}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const root = process.argv[process.argv.indexOf("--fixture") + 1];
  assert.ok(
    root?.startsWith("/private/tmp/follow-up-windows-"),
    "an isolated workspace is required",
  );
  run(root).catch((error) => {
    console.error(error);
    require("electron").app.exit(1);
  });
}

async function run(root) {
  const http = require("node:http");
  const { app, BrowserWindow, ipcMain } = require("electron");
  const { registerDesktopFollowUpIpc } = require("../app/desktop-follow-up-ipc");
  const { approvalKey } = require("../app/agent-service/follow-up-protocol");

  app.setPath("userData", path.join(root, "user"));
  app.setPath("sessionData", path.join(root, "sessions"));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const server = http.createServer((_, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'",
    });
    response.end("<!doctype html><title>Isolated follow-up IPC</title>");
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const windows = [];
  let bridge;

  const agentId = "fixture-agent";
  const id = "follow-" + "1".repeat(64);
  const sessionKey = `agent:${agentId}:00000000-0000-4000-8000-000000000001`;
  const otherSession = `agent:${agentId}:00000000-0000-4000-8000-000000000002`;
  const route = (key) => "/#/chat?" + new URLSearchParams({ backend: "shoggoth", session: key });
  const draft = {
    version: 1,
    body: "Fixture-only reply",
    from: "owner@example.test",
    recipient: "target@example.test",
    subject: "Fixture subject",
    digest: "2".repeat(64),
  };
  const receipt = {
    agentId,
    id,
    sessionKey,
    revision: 3,
    name: "Isolated follow-up",
    state: "completed",
    reason: "sent",
    deadlineAt: 100,
    timeZone: "Asia/Shanghai",
    onReply: "notify",
    ifNoReply: "draft_for_approval",
    createdAt: 10,
    updatedAt: 100,
    lastVerifiedAt: null,
    nextCheckAt: null,
  };
  let clock = Date.now();
  const createReview = (actionDigit) => ({
    ...receipt,
    revision: 2,
    state: "awaiting_user",
    reason: null,
    draft,
    sendReview: {
      actionId: "action-" + actionDigit.repeat(64),
      expiresAt: clock + 30_000,
      threadId: "abc123",
      messageId: "abc456",
    },
  });
  let current = createReview("3");
  const request = (changes = {}) => ({
    backend: "shoggoth",
    agentId,
    id,
    sessionKey,
    expectedRevision: current.revision,
    operationId: randomUUID(),
    actionId: current.sendReview.actionId,
    draftVersion: draft.version,
    digest: draft.digest,
    ...changes,
  });
  const reads = [];
  const submissions = [];
  const dialogCalls = [];
  const scriptedDialogs = [];

  function makeWindow() {
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.resolve(__dirname, "../app/preload.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "follow-up-fixture-" + randomUUID(),
      },
    });
    win.webContents.session.webRequest.onBeforeRequest((details, done) => {
      const local = new URL(details.url).origin === origin;
      done({ cancel: !local });
    });
    windows.push(win);
    return win;
  }
  const invoke = (win, identity) =>
    win.webContents.executeJavaScript(
      `window.openclawDesktop.followUp.confirm(${JSON.stringify(identity)})`,
    );
  const originalNow = Date.now;
  const render = (win, key = sessionKey) =>
    win.webContents.executeJavaScript(`{
    const button = document.createElement('button');
    button.textContent = 'Send reply';
    button.dataset.followUpScope = JSON.stringify(${JSON.stringify(["shoggoth", key, id, current.revision, "confirm"])});
    const otherCard = button.cloneNode(true);
    otherCard.dataset.followUpScope = JSON.stringify(${JSON.stringify(["shoggoth", key, "follow-" + "5".repeat(64), current.revision, "confirm"])});
    button.disabled = true;
    document.body.replaceChildren(otherCard, button);
  }`);
  const preloadErrors = [];
  const config = (event) => {
    event.returnValue = { locale: "en", effectiveLocale: "en" };
  };
  ipcMain.on("openclaw:get-config", config);
  try {
    const main = makeWindow();
    const secondary = makeWindow();
    for (const win of windows)
      win.webContents.on("preload-error", (_event, _file, error) =>
        preloadErrors.push(error.message),
      );
    await Promise.all(windows.map((win) => win.loadURL(origin + route(sessionKey))));
    await Promise.all(windows.map((win) => render(win)));
    assert.notEqual(main.webContents.id, secondary.webContents.id);
    assert.deepEqual(preloadErrors, []);

    const registry = {
      async followUp(backend, method, params) {
        assert.equal(backend, "shoggoth");
        if (method === "followUp.detail") {
          assert.deepEqual(params, { agentId, id });
          reads.push(params);
          return { item: current };
        }
        assert.equal(method, "followUp.approve");
        assert.equal(params.sessionKey, sessionKey);
        assert.equal(params.actionId, current.sendReview.actionId);
        const key = approvalKey(params);
        assert.equal(bridge.checkApproval({ key, consume: false }), true);
        assert.equal(bridge.checkApproval({ key, consume: true }), true);
        assert.equal(bridge.checkApproval({ key, consume: true }), false);
        submissions.push(params);
        current = receipt;
        return { item: receipt };
      },
    };
    Date.now = () => clock;
    bridge = registerDesktopFollowUpIpc({
      ipcMain,
      getMainWindow: () => main,
      getUiOrigin: () => origin,
      getRegistry: () => registry,
      getLocale: () => "en",
      dialog: {
        async showMessageBox(win, options) {
          assert.equal(win, main);
          assert.equal(options.defaultId, 0);
          assert.equal(options.cancelId, 0);
          for (const value of [
            draft.from,
            draft.recipient,
            draft.subject,
            draft.body,
            current.sendReview.threadId,
          ])
            assert.ok(options.detail.includes(value));
          dialogCalls.push(win.webContents.id);
          const reply = scriptedDialogs.shift();
          assert.equal(typeof reply, "function", "all dialog responses must be scripted");
          return { response: await reply() };
        },
      },
    });

    const identity = request();
    const { backend: _backend, ...params } = identity;
    const key = approvalKey(params);
    assert.equal(bridge.checkApproval({ key, consume: false }), false);
    assert.deepEqual(await invoke(secondary, identity), { ok: false, code: "WATCH_ACCESS_DENIED" });
    assert.equal(reads.length, 0);
    assert.deepEqual(await invoke(main, request({ sessionKey: otherSession })), {
      ok: false,
      code: "APPROVAL_STALE",
    });
    await main.loadURL(origin + route(otherSession));
    await render(main);
    assert.deepEqual(await invoke(main, identity), { ok: false, code: "APPROVAL_STALE" });
    await main.loadURL(origin + "/#/chat");
    await render(main, otherSession);
    assert.deepEqual(await invoke(main, identity), { ok: false, code: "APPROVAL_STALE" });
    for (const change of [
      "button.hidden = true",
      "button.style.visibility = 'hidden'",
      "button.style.opacity = '0'",
      "button.style.transform = 'translateY(200vh)'",
      "button.inert = true",
      "button.after(button.cloneNode(true))",
      "const duplicate = button.cloneNode(true); duplicate.hidden = true; button.after(duplicate)",
      "const overlay = document.createElement('div'); overlay.style.position = 'fixed'; overlay.style.inset = '0'; button.after(overlay)",
    ]) {
      await render(main);
      await main.webContents.executeJavaScript(
        `{ const button = document.body.lastElementChild; ${change}; void 0; }`,
      );
      assert.deepEqual(await invoke(main, identity), { ok: false, code: "APPROVAL_STALE" }, change);
    }
    assert.equal(reads.length, 0);
    await render(main);
    assert.equal(dialogCalls.length, 0);

    scriptedDialogs.push(() => 0);
    assert.deepEqual(await invoke(main, identity), { ok: false, code: "USER_CANCELED" });
    assert.equal(submissions.length, 0);

    scriptedDialogs.push(() => {
      clock = current.sendReview.expiresAt;
      return 1;
    });
    assert.deepEqual(await invoke(main, identity), { ok: false, code: "APPROVAL_STALE" });
    assert.equal(submissions.length, 0);
    assert.deepEqual(await invoke(main, identity), { ok: false, code: "APPROVAL_STALE" });
    assert.equal(dialogCalls.length, 2, "an expired preview must fail before dialog");

    current = createReview("4");
    scriptedDialogs.push(async () => {
      const navigated = once(main.webContents, "did-navigate-in-page");
      await main.webContents.executeJavaScript(
        `location.hash = ${JSON.stringify(route(otherSession).slice(1))}; void 0`,
      );
      await navigated;
      return 1;
    });
    assert.deepEqual(await invoke(main, request()), { ok: false, code: "APPROVAL_STALE" });
    assert.equal(submissions.length, 0);
    await main.loadURL(origin + route(sessionKey));
    await render(main);

    current = createReview("5");
    const confirmedRequest = request();
    const open = Promise.withResolvers();
    const decision = Promise.withResolvers();
    scriptedDialogs.push(() => {
      open.resolve();
      return decision.promise;
    });
    const confirmation = invoke(main, confirmedRequest);
    await Promise.race([
      open.promise,
      confirmation.then((result) => {
        throw new Error("Expected a pending modal, received " + JSON.stringify(result));
      }),
    ]);
    try {
      assert.deepEqual(await invoke(secondary, confirmedRequest), {
        ok: false,
        code: "WATCH_ACCESS_DENIED",
      });
      assert.deepEqual(await invoke(main, request()), { ok: false, code: "APPROVAL_STALE" });
      assert.equal(submissions.length, 0);
    } finally {
      decision.resolve(1);
    }
    assert.deepEqual(await confirmation, { ok: true, item: receipt });
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].operationId, confirmedRequest.operationId);
    assert.deepEqual(await invoke(main, confirmedRequest), { ok: false, code: "APPROVAL_STALE" });
    assert.deepEqual(await invoke(secondary, confirmedRequest), {
      ok: false,
      code: "WATCH_ACCESS_DENIED",
    });
    assert.equal(dialogCalls.length, 4);
    assert.equal(submissions.length, 1);
    assert.equal(scriptedDialogs.length, 0);
    assert.deepEqual(preloadErrors, []);
    console.log(
      JSON.stringify({
        passed: true,
        browserWindows: windows.length,
        scriptedDialogs: dialogCalls.length,
        simulatedSubmissions: submissions.length,
        realDialogs: 0,
        externalRequests: 0,
      }),
    );
  } finally {
    Date.now = originalNow;
    bridge?.dispose();
    ipcMain.removeListener("openclaw:get-config", config);
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  app.exit(0);
}
