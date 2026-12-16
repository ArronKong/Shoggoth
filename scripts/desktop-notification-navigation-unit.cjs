"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const native = require("../app/agent-service/native-notification-sender");
const { createDesktopCronNotification } = require("../app/desktop-cron-notification");

const entry = fs.readFileSync(path.join(__dirname, "../app/ui-entry.js"), "utf8");
const start = entry.indexOf("// Desktop notifications. The renderer-side Notifier");
const end = entry.indexOf("// --- App lifecycle", start);
assert.ok(start >= 0 && end > start);
const navigationStart = entry.indexOf('mainWindow.webContents.on("did-start-navigation"');
const navigationEnd = entry.indexOf("// Renderer text/source URLs", navigationStart);
assert.ok(navigationStart >= 0 && navigationEnd > navigationStart);
const origin = "http://127.0.0.1:41888";
const preferences = { notifications: { chat: true, cron: true, task: true, proactive: true } };
const payload = (category = "chat", target = "agent:fixture:main") => ({
  category,
  target,
  title: "Fixture",
  body: "Reply",
});
const tick = () => new Promise(setImmediate);

function desktopFixture() {
  const weak = [],
    sent = [],
    handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  class Notification extends EventEmitter {
    static isSupported() {
      return true;
    }
    constructor(options) {
      super();
      this.options = options;
      weak.push(new WeakRef(this));
    }
    show() {}
  }
  function windowFixture(loading = false) {
    const webContents = new EventEmitter();
    webContents.mainFrame = { url: `${origin}/#/settings` };
    webContents.loading = loading;
    webContents.isLoadingMainFrame = () => webContents.loading;
    webContents.isDestroyed = () => false;
    webContents.send = (...args) => sent.push({ window, args });
    const window = {
      webContents,
      restored: 0,
      shown: 0,
      focused: 0,
      minimized: false,
      isDestroyed: () => false,
      isFocused: () => false,
      isMinimized: () => window.minimized,
      restore() {
        window.restored++;
        window.minimized = false;
      },
      show() {
        window.shown++;
      },
      focus() {
        window.focused++;
      },
    };
    return window;
  }
  const backend = {
    id: "shoggoth",
    getCronJob: async (id) => ({
      id,
      backendId: "shoggoth",
      name: "Trusted job",
      lastRunAt: 100,
      lastStatus: "ok",
    }),
  };
  const context = vm.createContext({
    appBackendRegistry: {
      getBackend: (id) => id === backend.id && backend,
      claimDesktopCron: async () => ({ accepted: true }),
    },
    notifyDesktopCron: createDesktopCronNotification(),
    resolveLocale: () => "en",
    nativeT: (_locale, _key, params) => params?.name || "Ran once",
    ipcMain,
    Notification,
    process: { argv: [] },
    mainWindow: windowFixture(),
    appIsQuitting: false,
    serverOrigin: origin,
    trustedRenderer: require("../app/desktop-model-operation-recovery-ipc").trustedRenderer,
    boardWidgetNavigation: { isBoardFrame: () => false },
    desktopSystemIssues: null,
    desktopBoardWidgetIpc: { revokeOwner() {} },
    showNativeNotification: native.showNativeNotification,
    readConfig: () => preferences,
    notificationPolicy: require("../app/agent-service/notification-policy").notificationPolicy,
    isInternalUrl: (url) => {
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    },
    showMainWindow() {
      if (!context.mainWindow) {
        context.mainWindow = windowFixture(true);
        attachNavigation();
      }
      if (context.mainWindow.isMinimized()) context.mainWindow.restore();
      context.mainWindow.show();
      context.mainWindow.focus();
    },
  });
  vm.runInContext(entry.slice(start, end), context, { filename: "ui-entry-notifications.js" });
  function attachNavigation() {
    vm.runInContext(
      `{ const windowWebContentsId = 1; ${entry.slice(navigationStart, navigationEnd)} }`,
      context,
    );
  }
  attachNavigation();
  return {
    context,
    weak,
    sent,
    ipcMain,
    windowFixture,
    handlers,
    backend,
    notify(value = payload(), event = {}) {
      const trustedEvent = {
        sender: context.mainWindow.webContents,
        senderFrame: context.mainWindow.webContents.mainFrame,
        ...event,
      };
      const emitted = handlers.get("openclaw:notify")(trustedEvent, value);
      if (value.category === "cron")
        return emitted.then((result) => {
          assert.equal(result, true);
          return weak.at(-1);
        });
      assert.equal(emitted, true);
      return weak.at(-1);
    },
    ready(window = context.mainWindow, event = {}) {
      ipcMain.emit("openclaw:open-target-ready", {
        sender: window.webContents,
        senderFrame: window.webContents.mainFrame,
        ...event,
      });
    },
  };
}

function preloadFixture() {
  const ipcRenderer = new EventEmitter();
  ipcRenderer.sendSync = () => ({});
  ipcRenderer.invoke = async () => true;
  const signals = [];
  ipcRenderer.send = (...args) => signals.push(args);
  let desktop;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../app/preload.js"), "utf8"), {
    require(name) {
      assert.equal(name, "electron");
      return {
        ipcRenderer,
        contextBridge: {
          exposeInMainWorld(_name, value) {
            desktop = value;
          },
        },
      };
    },
    process: { platform: "linux" },
    localStorage: { removeItem() {}, setItem() {} },
  });
  return { desktop, ipcRenderer, signals };
}

async function gcFixture() {
  assert.equal(typeof global.gc, "function");
  const f = desktopFixture();
  f.ready();
  const ui = f.notify();
  const weak = [];
  class Notification extends EventEmitter {
    static isSupported() {
      return true;
    }
    constructor() {
      super();
      weak.push(new WeakRef(this));
    }
    show() {
      if (Notification.fail) throw new Error("show failed");
    }
  }
  const opened = [];
  const send = native.createNativeNotificationSender({
    Notification,
    readConfig: () => preferences,
    openTarget: async (value) => {
      opened.push(value);
    },
  });
  const input = { ...payload("proactive"), noticeId: "notice-fixture" };
  await send(input);
  await send(input);
  assert.equal(weak.length, 1, "retention must preserve service deduplication");
  await tick();
  global.gc();
  assert.ok(ui.deref(), "desktop notifications must survive GC until the user interacts");
  assert.ok(weak[0].deref(), "background Service notifications must survive GC");
  ui.deref().emit("click");
  weak[0].deref().emit("click");
  await tick();
  global.gc();
  assert.equal(ui.deref(), undefined, "clicked desktop notifications must be released");
  assert.equal(weak[0].deref(), undefined, "clicked Service notifications must be released");
  assert.equal(f.sent.length, 1);
  assert.deepEqual(opened, [input]);

  const closed = f.notify();
  const failed = f.notify();
  const remaining = await f.notify(
    payload("cron", { kind: "cron", backendId: "shoggoth", jobId: "job-1" }),
  );
  closed.deref().emit("close");
  failed.deref().emit("failed", "fixture failure");
  await tick();
  global.gc();
  assert.equal(closed.deref(), undefined, "dismissed notifications must be released");
  assert.equal(failed.deref(), undefined, "failed notifications must be released");
  assert.ok(remaining.deref(), "closing one notification must preserve the others");
  remaining.deref().emit("click");
  await tick();
  global.gc();
  assert.equal(remaining.deref(), undefined);

  Notification.fail = true;
  await assert.rejects(send(payload()), /show failed/);
  await tick();
  global.gc();
  assert.equal(
    weak.at(-1).deref(),
    undefined,
    "synchronous show failure must release the notification",
  );
}

if (process.argv.includes("--gc-fixture")) {
  gcFixture().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  test("desktop and Service notification click handlers survive GC and release completed objects", () => {
    const result = spawnSync(process.execPath, ["--expose-gc", __filename, "--gc-fixture"], {
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });

  test("only foreground Chat suppresses desktop and Service notifications", () => {
    const f = desktopFixture();
    const win = f.context.mainWindow,
      sender = win.webContents;
    const notify = (category) =>
      f.handlers.get("openclaw:notify")(
        { sender, senderFrame: sender.mainFrame },
        payload(category),
      );
    win.isFocused = () => true;
    for (const hash of ["", "#/", "#/chat", "#/chat/?agent=demo", "#/chat?session=demo#last"]) {
      sender.mainFrame.url = origin + "/" + hash;
      assert.equal(f.context.isChatInForeground(), true, hash);
      assert.equal(notify("chat"), false);
      assert.equal(notify("task"), false);
      assert.equal(notify("proactive"), false);
    }
    win.minimized = true;
    assert.equal(notify("chat"), true);
    win.minimized = false;
    win.isFocused = () => false;
    assert.equal(notify("chat"), true);
    win.isFocused = () => true;
    for (const hash of [
      "#/settings?section=about",
      "#/agents",
      "#/cron",
      "#/inspiration",
      "#/dashboard",
    ]) {
      sender.mainFrame.url = origin + "/" + hash;
      assert.equal(f.context.isChatInForeground(), false, hash);
      assert.equal(notify("chat"), true);
      assert.equal(notify("task"), true);
      assert.equal(notify("proactive"), true);
    }
    f.context.readConfig = () => ({ notifications: { chat: false } });
    assert.equal(notify("chat"), false);
  });

  test("every category restores the main window and delivers its original target exactly once", async () => {
    const f = desktopFixture();
    f.ready();
    for (const value of [
      payload(),
      payload("cron", { kind: "cron", backendId: "shoggoth", jobId: "job&1" }),
      payload("task", "inspiration:note-1"),
      payload("proactive", {
        kind: "chat",
        backendId: "shoggoth",
        agentId: "fixture",
        sessionKey: "session-1",
      }),
    ]) {
      f.context.mainWindow.minimized = true;
      (await f.notify(value)).deref().emit("click");
      assert.equal(f.context.mainWindow.minimized, false);
      assert.deepEqual(JSON.parse(JSON.stringify(f.sent.at(-1).args)), [
        "openclaw:open-target",
        { category: value.category, target: value.target },
      ]);
    }
    assert.equal(f.sent.length, 4);
    assert.equal(f.context.mainWindow.shown, 4);
    assert.equal(f.context.mainWindow.focused, 4);
  });

  test("follow-up notification clicks resolve only a published chat through the private Service method", async () => {
    const f = desktopFixture();
    f.ready();
    const id = "f".repeat(64);
    const arg = "--shoggoth-open-notice=condition-watch-" + id;
    const target = {
      kind: "chat",
      backendId: "shoggoth",
      agentId: "fixture",
      sessionKey: "agent:fixture:original",
    };
    const calls = [];
    f.context.registry = {
      async watchNoticeTarget(value) {
        calls.push(value);
        return target;
      },
    };
    vm.runInContext("proactiveUiRegistry = registry", f.context);
    for (const input of [
      arg + "&approve",
      arg.slice(0, -1),
      arg + "a",
      arg.replace("condition-watch", "action"),
    ])
      assert.equal(f.context.proactiveNoticeArgument([input]), null);
    await f.context.openProactiveNotice(f.context.proactiveNoticeArgument([arg]));
    assert.deepEqual(calls, [id]);
    assert.deepEqual(JSON.parse(JSON.stringify(f.sent[0].args)), [
      "openclaw:open-target",
      { category: "proactive", target },
    ]);
    f.context.registry.watchNoticeTarget = async () => {
      throw Error("no longer available");
    };
    await assert.rejects(
      f.context.openProactiveNotice("condition-watch-" + id),
      /no longer available/,
    );
    assert.equal(f.sent.length, 1);
  });

  test("Cron re-reads the owning backend and ignores renderer wording, extra target fields and injected facts", async () => {
    const f = desktopFixture();
    f.context.mainWindow.isFocused = () => true;
    const sender = f.context.mainWindow.webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    const target = { kind: "cron", backendId: "shoggoth", jobId: "job&1" };
    const input = {
      ...payload("cron", { ...target, owner: "fake" }),
      lastRunAt: 100,
      coordination: { source: "heartbeat" },
    };
    const notify = (value = input) => f.handlers.get("openclaw:notify")(event, value);
    const claims = [];
    f.context.appBackendRegistry.claimDesktopCron = async (receipt) => {
      claims.push(receipt);
      return { accepted: true };
    };
    const get = f.backend.getCronJob;
    for (const patch of [
      { id: "other" },
      { backendId: "other" },
      { lastRunAt: 101 },
      { lastStatus: "running" },
      { outputDisposition: "pending" },
      { outputDisposition: "silent" },
      { deliveryTarget: "group" },
    ]) {
      f.backend.getCronJob = async (id) => ({ ...(await get(id)), ...patch });
      assert.equal(await notify(), false);
    }
    assert.equal(claims.length, 0);
    f.backend.getCronJob = get;
    assert.deepEqual(await Promise.all([notify(), notify()]), [true, false]);
    assert.equal(claims.length, 1);
    assert.match(claims[0], /^[a-f0-9]{64}$/u);
    const note = f.weak.at(-1).deref();
    assert.equal(note.options.title, "Trusted job");
    assert.equal(note.options.body, "Ran once · ok");
    f.ready();
    note.emit("click");
    assert.deepEqual(JSON.parse(JSON.stringify(f.sent[0].args[1])), { category: "cron", target });
    f.backend.getCronJob = async (id) => ({ ...(await get(id)), lastRunAt: 200 });
    f.context.appBackendRegistry.claimDesktopCron = async () => {
      sender.mainFrame.url = `${origin}/#/chat`;
      return { accepted: true };
    };
    assert.equal(await notify({ ...input, lastRunAt: 200 }), false);
    assert.equal(f.weak.length, 1);
  });

  test("legacy Cron inventories remain scoped and locally deduplicated if the writer is unavailable", async () => {
    const submit = createDesktopCronNotification(),
      shown = [];
    const target = { kind: "cron", backendId: "hermes", jobId: "hermes-main:1" };
    const job = {
      id: target.jobId,
      backendId: target.backendId,
      lastRunAt: 500,
      name: "Job",
      deliver: "group",
    };
    let rows = [job, job];
    const backend = { id: target.backendId, getCronJobs: async () => rows };
    const registry = {
      getBackend: () => backend,
      claimDesktopCron: async () => {
        throw Error("older Service");
      },
    };
    const run = () =>
      submit({
        registry,
        target,
        lastRunAt: 500,
        current: () => true,
        show: (destination, name) => shown.push({ destination, name }),
      });
    assert.equal(await run(), false, "ambiguous ownership");
    rows = [job];
    assert.equal(await run(), true);
    assert.equal(await run(), false);
    assert.deepEqual(shown, [{ destination: target, name: "Job" }]);
  });

  test("a click recreates a closed window and waits for the renderer subscription", () => {
    const f = desktopFixture();
    const note = f.notify();
    f.context.mainWindow = null;
    note.deref().emit("click");
    assert.ok(f.context.mainWindow, "a closed main window must be recreated");
    assert.equal(
      f.sent.length,
      0,
      "load completion alone does not prove the React listener is ready",
    );
    f.context.mainWindow.webContents.loading = false;
    f.context.mainWindow.webContents.emit("did-finish-load");
    assert.equal(f.sent.length, 0);
    f.ready();
    f.ready();
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].args[1].target, "agent:fixture:main");
  });

  test("the newest click wins during bootstrap; unrelated windows and frames cannot consume it", () => {
    const f = desktopFixture();
    f.notify(payload("chat", "agent:first:main")).deref().emit("click");
    f.notify(payload("chat", "agent:last:main")).deref().emit("click");
    assert.equal(f.sent.length, 0);
    f.ready(f.windowFixture());
    f.ready(f.context.mainWindow, { senderFrame: { url: `${origin}/#/chat` } });
    f.context.mainWindow.webContents.mainFrame.url = "https://untrusted.invalid/";
    f.ready();
    assert.equal(f.sent.length, 0);
    f.context.mainWindow.webContents.mainFrame.url = `${origin}/#/chat`;
    f.ready();
    f.ready();
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].args[1].target, "agent:last:main");
  });

  test("readiness before load completion flushes once; a renderer reload requires a new subscriber", () => {
    const f = desktopFixture(),
      wc = f.context.mainWindow.webContents;
    wc.loading = true;
    f.notify().deref().emit("click");
    f.ready();
    assert.equal(f.sent.length, 0);
    wc.loading = false;
    wc.emit("did-finish-load");
    assert.equal(f.sent.length, 1);
    wc.loading = true;
    wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    const note = f.notify(payload("chat", "agent:after-reload:main"));
    note.deref().emit("click");
    note.deref().emit("click");
    wc.loading = false;
    wc.emit("did-finish-load");
    assert.equal(
      f.sent.length,
      1,
      "the previous renderer's readiness must not consume the new target",
    );
    f.ready();
    f.ready();
    assert.equal(f.sent.length, 2);
    assert.equal(f.sent.at(-1).args[1].target, "agent:after-reload:main");
  });

  test("a Service proactive notice uses the same ready handoff after reopening the window", async () => {
    const f = desktopFixture();
    f.context.fixtureRegistry = {
      async proactiveCall(method) {
        if (method === "proactive.notice.get")
          return { notice: { profileId: "profile-1", sessionKey: "notice-session" } };
        assert.equal(method, "proactive.agents.list");
        return {
          agents: [{ id: "profile-1", backendId: "shoggoth", agentId: "shoggoth-fixture" }],
        };
      },
    };
    vm.runInContext("proactiveUiRegistry = fixtureRegistry", f.context);
    f.context.mainWindow = null;
    await f.context.openProactiveNotice("notice-fixture");
    assert.ok(f.context.mainWindow);
    assert.equal(f.sent.length, 0);
    f.context.mainWindow.webContents.loading = false;
    f.ready();
    assert.equal(f.sent.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(f.sent[0].args[1])), {
      category: "proactive",
      target: {
        kind: "chat",
        backendId: "shoggoth",
        agentId: "shoggoth-fixture",
        sessionKey: "notice-session",
      },
    });
  });

  test("preload registers the click callback before announcing readiness and unsubscribes cleanly", () => {
    const f = preloadFixture(),
      received = [];
    f.ipcRenderer.send = (channel) => {
      f.signals.push([channel]);
      f.ipcRenderer.emit("openclaw:open-target", {}, payload());
    };
    const off = f.desktop.onOpenTarget((value) => received.push(value));
    assert.deepEqual(f.signals, [["openclaw:open-target-ready"]]);
    assert.equal(
      received.length,
      1,
      "pending targets may be delivered synchronously during readiness",
    );
    off();
    f.ipcRenderer.emit("openclaw:open-target", {}, payload());
    assert.equal(received.length, 1);
    assert.equal(f.ipcRenderer.listenerCount("openclaw:open-target"), 0);
  });
}
