"use strict";
// Run with Electron, after build:manage and build:companion-glass. Only capture this fixture's windows.
// Never enumerate the user's windows or request TCC access. Only the explicitly
// opted-in Gemini barge-in fixture connects to an external voice service.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { app, BrowserWindow, Menu, ipcMain, screen, session } = require("electron");
const { createDesktopCompanionController } = require("../app/desktop-companion-controller");
const { createConfigStore } = require("../app/core/config-store");
const { companionFixture } = require("./screen-companion-smoke.cjs");
const { startProxyGateway } = require("../app/core/proxy-gateway");
const { createAuthResolver } = require("../app/core/device-auth");
const { startStaticServer } = require("../app/static-server");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-companion-ui-")));
const out = process.env.COMPANION_PREVIEW_DIR || tmp;
const openAIScreen = process.env.COMPANION_OPENAI_SCREEN_SMOKE === "1";
const voiceTest = openAIScreen
  ? require("./desktop-companion-openai-screen-fixture.cjs")
  : process.env.COMPANION_BARGE_IN === "gemini-live"
    ? require("./desktop-companion-barge-in-live.cjs")
    : process.env.COMPANION_TASK_SMOKE === "1"
      ? require("./desktop-companion-task-fixture.cjs")
      : process.env.COMPANION_DIRECT_SMOKE === "1"
        ? require("./desktop-companion-direct-fixture.cjs")
        : process.env.COMPANION_REALTIME_SMOKE === "1"
          ? require("./desktop-companion-realtime-fixture.cjs")
          : process.env.COMPANION_VOICE_SMOKE === "1"
            ? require("./desktop-companion-voice-fixture.cjs")
            : null;
if (voiceTest) {
  app.commandLine.appendSwitch("mute-audio");
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
}
app.setPath("userData", tmp);
// The system keychain binds the saved voice profile to the product name.
app.setName(
  !openAIScreen && process.env.COMPANION_BARGE_IN === "gemini-live"
    ? require("../package.json").productName
    : "Shoggoth companion test",
);
app.on("window-all-closed", () => {});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evalUI = (win, expr) =>
  win.webContents.executeJavaScript(expr, true).catch((error) => {
    throw new Error("Companion fixture failed at " + expr.slice(0, 150), { cause: error });
  });
const visible = (expr) => "document.body.innerText.includes(" + JSON.stringify(expr) + ")";
async function until(win, expr) {
  for (let i = 0; i < 100; i++) {
    if (await evalUI(win, expr)) return;
    await delay(80);
  }
  throw new Error(
    expr + " not found in " + (await evalUI(win, "document.body.innerText.slice(0,900)")),
  );
}
async function shot(win, name, section) {
  await delay(360);
  let box;
  if (section)
    box = await evalUI(
      win,
      "(() => { const {x,y,width,height} = document.querySelector('" +
        section +
        "').getBoundingClientRect(); return {x:Math.floor(x)-9,y:Math.floor(y)-9,width:Math.ceil(width)+18,height:Math.ceil(height)+18}; })()",
    );
  const image = await win.webContents.capturePage(box);
  assert.ok(!image.isEmpty());
  fs.writeFileSync(path.join(out, name + ".png"), image.toPNG());
  // capturePage omits the glass drawn by AppKit. An optional native preview
  // targets this test panel only, with pre-existing screen access.
  if (
    process.env.COMPANION_NATIVE_SHOTS === "1" &&
    process.platform === "darwin" &&
    [
      "companion-focus",
      "companion-mini",
      "companion-resized",
      "companion-reopened",
      "companion-approval",
      "companion-confirm",
      "companion-input",
      "companion-file",
      "companion-first",
      "companion-chat",
      "companion-pending",
      "companion-manual",
      "voice-start",
      "voice-listening",
      "voice-reply",
      "voice-typed",
      "voice-ready",
      "voice-conversation",
      "voice-retry",
      "voice-progress",
      "voice-progress-final",
    ].includes(name) &&
    require("electron").systemPreferences.getMediaAccessStatus("screen") === "granted"
  ) {
    const id = win.getMediaSourceId().split(":")[1];
    assert.match(id, /^[1-9]\d*$/);
    require("node:child_process").execFileSync(
      "/usr/sbin/screencapture",
      ["-x", "-o", "-l" + id, path.join(out, name + "-native.png")],
      { timeout: 5000 },
    );
  }
}
async function promptPreview(view, name) {
  await until(
    view,
    `(() => {
    const log = document.querySelector('[role=log]')?.getBoundingClientRect();
    const actions = document.querySelector('.chat-prompt__actions')?.getBoundingClientRect();
    return log && actions && actions.height && actions.top >= log.top && actions.bottom <= log.bottom + 1;
  })()`,
  );
  await shot(view, name);
}

async function verifyFileCard({ view, main, controller, server, registry, backend }) {
  const { randomUUID } = require("node:crypto");
  const { registerDesktopDeferredWriteIpc } = require("../app/desktop-deferred-write-ipc");
  const row = await evalUI(view, "window.companionPanel.request('session').then(v => v.result)");
  const state = await evalUI(view, "window.companionPanel.request('get').then(v => v.result)");
  const item = {
    requestId: "deferred-" + randomUUID(),
    backendId: backend.id,
    agentId: state.agentId,
    sessionId: row.sessionId,
    toolName: "Write",
    serverId: "pi",
    reason: "fixture",
    argumentsPreview: JSON.stringify(
      { file_path: "/tmp/preview.txt", content: "放映时间 20:30" },
      null,
      2,
    ),
    argumentDigest: "1".repeat(64),
    createdAt: Date.now(),
    expiresAt: Date.now() + 60000,
  };
  const other = { ...item, requestId: "deferred-" + randomUUID(), sessionId: "other-session" };
  const original = backend.connectorRequest;
  let parent,
    writes = 0;
  backend.connectorRequest = async function (method, params) {
    if (method === "connector.mcp.approvals.list") return { items: [item, other], generation: 1 };
    if (method === "connector.mcp.approvals.resolve") {
      writes++;
      throw new Error("Unexpected write");
    }
    return original.call(this, method, params);
  };
  const ipc = registerDesktopDeferredWriteIpc({
    ipcMain,
    getMainWindow: () => main,
    getCompanionChat: (event) => controller.chatForEvent(event),
    getUiOrigin: () => server.url,
    getRegistry: () => registry,
    getLocale: () => "zh-CN",
    dialog: {
      async showMessageBox(win) {
        parent = win;
        return { response: 0 };
      },
    },
  });
  const request = ({ requestId, argumentDigest }) =>
    evalUI(
      view,
      "window.companionPanel.deferredWrite.resolve(" +
        JSON.stringify({ requestId, argumentDigest, approved: true }) +
        ").then(v => v.code)",
    );
  try {
    await focusComposer(view);
    await until(view, "document.querySelectorAll('[data-deferred-approval]').length === 1");
    assert.equal(
      await evalUI(
        view,
        "document.querySelector('[data-deferred-approval]').dataset.deferredApproval",
      ),
      item.requestId,
    );
    assert.equal(await request(other), "MCP_EXTERNAL_APPROVAL_INVALID");
    assert.equal(parent, undefined);
    await evalUI(
      view,
      "document.querySelector('[data-deferred-approval]').scrollIntoView({block:'end'})",
    );
    await shot(view, "companion-file");
    // The shared file card only accepts a trusted user gesture. Exercise
    // hit testing and stop at the (simulated) native cancel button.
    const [deny, allow] = await evalUI(
      view,
      `Array.from(document.querySelectorAll('[data-deferred-approval] button'), button => {
      const {x, y, width, height} = button.getBoundingClientRect();
      return [Math.round(x + width / 2), Math.round(y + height / 2)];
    })`,
    );
    assert.equal(deny[1], allow[1]);
    mouse(view, "mouseDown", "left", ...allow);
    mouse(view, "mouseUp", "left", ...allow);
    for (let attempt = 0; !parent && attempt < 40; attempt++) await delay(50);
    assert.equal(parent, view);
    await until(view, "!!document.querySelector('[data-deferred-approval] button:enabled')");
    await click(view, "button[aria-label=收起]");
    assert.equal(await request(item), "MCP_REQUEST_ACCESS_DENIED");
    assert.equal(writes, 0);
  } finally {
    backend.connectorRequest = original;
    ipc.dispose();
  }
}

async function click(win, selector) {
  const q = "document.querySelector(" + JSON.stringify(selector) + ")";
  await until(win, q + " && !" + q + ".disabled");
  await evalUI(win, q + ".click()");
  await delay(100);
  if (/aria-label=(展开|收起)/.test(selector)) await settled(win);
}
const settled = (win) =>
  until(win, "!!document.querySelector('section[data-compact]:not([data-motion])')");
// A scripted DOM click does not activate the window like a real click does.
// The companion rejects sends from a non-focused panel, including after a resize.
async function focusComposer(view) {
  view.show();
  await until(view, "!!document.querySelector('textarea:not([readonly])')");
  for (let i = 0; i < 12; i++) {
    view.focus();
    view.webContents.focus();
    await delay(60);
    if (view.isFocused() && (await evalUI(view, "document.hasFocus()"))) return;
  }
  throw new Error("Companion did not regain focus");
}
async function submit(view, text) {
  await focusComposer(view);
  await evalUI(view, "document.querySelector('textarea').select()");
  await view.webContents.insertText(text);
  await delay(100);
  view.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  view.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
}
function mouse(view, type, button, x = 32, y = 24) {
  const [left, top] = view.getPosition();
  view.webContents.sendInputEvent({
    type,
    button,
    x,
    y,
    globalX: left + x,
    globalY: top + y,
    clickCount: 1,
    modifiers: type === "mouseUp" ? [] : [button + "buttondown"],
  });
}

// Exercise Chromium hit testing and pointer capture, including motion beyond
// the starting window. The corner opposite a dragged corner must stay put.
async function dragEdge(view, edge, dx, dy) {
  const before = view.getBounds();
  const [x, y, cursor] = await evalUI(
    view,
    `(() => {
    const handle = document.querySelector('[data-resize-edge="${edge}"]');
    const b = handle.getBoundingClientRect();
    const x = Math.round(b.x + b.width / 2), y = Math.round(b.y + b.height / 2);
    return [x, y, getComputedStyle(document.elementFromPoint(x, y)).cursor];
  })()`,
  );
  assert.equal(cursor, edge + "-resize");
  mouse(view, "mouseDown", "left", x, y);
  await delay(35);
  mouse(view, "mouseMove", "left", x + dx, y + dy);
  const expected = {
    x: before.x + (edge.includes("w") ? dx : 0),
    y: before.y + (edge.includes("n") ? dy : 0),
    width: before.width + (edge.includes("w") ? -dx : dx),
    height: before.height + (edge.includes("n") ? -dy : dy),
  };
  for (let i = 0; i < 50 && view.getSize().join() !== [expected.width, expected.height].join(); i++)
    await delay(25);
  mouse(view, "mouseUp", "left", x + dx + before.x - expected.x, y + dy + before.y - expected.y);
  assert.deepEqual(view.getBounds(), expected, "resize " + edge);
  await until(view, "innerWidth === " + expected.width + " && innerHeight === " + expected.height);
}

// Two views of the same test page, so a stale or repeated frame is visible.
async function exampleFrames() {
  const source = new BrowserWindow({
    show: false,
    frame: false,
    width: 820,
    height: 420,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  try {
    const html = `<!doctype html><meta charset="UTF-8"><style>
      body{margin:0;padding:54px 56px;background:#f9f6ef;color:#172d2c;font:24px system-ui}
      b{font-size:17px;letter-spacing:3px}h1{font-size:62px;margin:20px 0 10px}
      aside{position:absolute;right:46px;top:55px;width:240px;height:310px;border-radius:140px 140px 8px 8px;
        background:radial-gradient(circle at 52% 32%,#fcd295 16%,transparent 16.5%),
          radial-gradient(ellipse 140% 80% at 70% 127%,#183e3b 99%,transparent 100%),
          radial-gradient(ellipse 120% 80% at 5% 106%,#398178 80%,transparent 81%),#85bcb8}
      button{margin:48px 14px 0 0;padding:14px 40px;border:2px solid #172d2c;border-radius:40px;
        background:#172d2c;color:white;font:600 24px system-ui}
      .outline{background:transparent;color:#172d2c}
      </style><aside></aside><b>SUMMER CINEMA</b><h1>夏日放映会</h1>7 月 18 日 · 19:30　滨江草坪<br>
      <button>购票</button><button>查看日程</button>`;
    await source.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    const frames = [];
    for (const style of ["", "outline"]) {
      await evalUI(
        source,
        "document.querySelector('button:last-child').className=" + JSON.stringify(style),
      );
      await delay(80);
      frames.push((await source.webContents.capturePage()).toJPEG(86).toString("base64"));
    }
    assert.ok(frames[0] && frames[1] && frames[0] !== frames[1]);
    return frames;
  } finally {
    source.destroy();
  }
}
app
  .whenReady()
  .then(async () => {
    const configStore = createConfigStore(path.join(tmp, "config.json"));
    configStore.write({
      locale: "zh-CN",
      setupCompletedAt: Date.now(),
      notifications: { chat: false, cron: false, task: false },
    });
    ipcMain.on("openclaw:get-config", (e) => {
      e.returnValue = { ...configStore.read(), effectiveLocale: "zh-CN" };
    });
    ipcMain.handle("shoggoth:desktop-inspiration:preferences", () => ({
      accelerator: "Alt+S",
      registered: true,
    }));
    for (const name of [
      "browser:state",
      "app-update:get-state",
      "computer:state",
      "telemetry:get-settings",
    ]) {
      ipcMain.handle("shoggoth:" + name, () => null);
    }
    const f = await companionFixture(undefined, true, voiceTest?.serviceOptions?.(configStore));
    const { registry } = f;
    let controller;
    const proxy = await startProxyGateway({
      port: 0,
      origin: "http://127.0.0.1",
      getUpstreamUrl: () => "",
      registry,
      observeChatSend: (...args) => controller?.observeChatSend(...args),
    });
    const authResolver = createAuthResolver({
      getConfig: () => ({ gatewayUrl: proxy.url, token: "" }),
      credentialsDir: path.join(tmp, "credentials"),
      operatorIdentityDir: path.join(tmp, "operator"),
    });
    const server = await startStaticServer(0, {
      registry,
      configStore,
      homeDir: tmp,
      userDataRoot: tmp,
      chatUpstreamUrl: proxy.url,
      chatOrigin: "http://127.0.0.1",
      authResolver,
    });
    for (const partition of [session.defaultSession, session.fromPartition("companion")]) {
      partition.webRequest.onBeforeRequest((details, done) => {
        const url = new URL(details.url);
        done({
          cancel:
            !["data:", "blob:", "devtools:"].includes(url.protocol) &&
            url.origin.replace(/^ws:/, "http:") !== server.url,
        });
      });
    }
    const frames = await exampleFrames();
    const main = new BrowserWindow({
      width: 1150,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.resolve(__dirname, "../app/preload.js"),
        sandbox: true,
        contextIsolation: true,
      },
    });
    const history = async () =>
      (
        await registry.openCompanion({
          ...(
            await registry.listCompanionAgents()
          )[0],
          label: "陪伴",
        })
      ).history;
    const power = new EventEmitter();
    let captures = 0,
      missing = false,
      allowed = false,
      reduced = false;
    // Actually right-click the renderer and build the native menu. Intercept only
    // popup so the smoke test can activate the item without OS accessibility access.
    let popup;
    const chooseFromMenu = async (view, label) => {
      popup = null;
      const compact = view.getSize()[0] === 50;
      view.focus();
      mouse(view, "mouseDown", "right");
      mouse(view, "mouseUp", "right");
      for (let i = 0; i < 40 && !popup; i++) await delay(50);
      assert.equal(popup?.options.window, view);
      const labels = popup.menu.items
        .filter((item) => item.type !== "separator")
        .map((item) => item.label);
      if (compact) assert.deepEqual(labels, ["关闭陪伴"]);
      else {
        const paused = await evalUI(
          view,
          "!!document.querySelector('button[aria-label=继续陪伴]')",
        );
        assert.deepEqual(labels, ["收起", ...(paused ? [] : ["暂停陪伴"]), "陪伴设置", "关闭陪伴"]);
      }
      const item = popup.menu.items.find((item) => item.label === label);
      assert.ok(item);
      item.click();
      if (label === "收起")
        await until(view, "!!document.querySelector('button[aria-label=展开]')");
      if (label === "关闭陪伴") {
        for (let i = 0; i < 30 && !view.isDestroyed(); i++) await delay(40);
        assert.ok(view.isDestroyed());
      }
    };
    controller = createDesktopCompanionController({
      app,
      BrowserWindow,
      screen,
      ipcMain,
      configStore,
      powerMonitor: power,
      safeStorage: voiceTest?.safeStorage,
      socketFactory: voiceTest?.socketFactory,
      rtcFactory: voiceTest?.rtcFactory,
      dictation: voiceTest?.dictation,
      Menu: {
        buildFromTemplate(template) {
          const menu = Menu.buildFromTemplate(template);
          return {
            popup(options) {
              popup = { menu, options };
            },
          };
        },
      },
      getMainWindow: () => main,
      getUiOrigin: () => server.url,
      getLocale: () => configStore.read().locale,
      systemPreferences: {
        getMediaAccessStatus: (type) =>
          type === "microphone" ? voiceTest?.microphone.status : allowed ? "granted" : "denied",
        askForMediaAccess: (type) => voiceTest.microphone.ask(type),
        getAnimationSettings: () => ({ prefersReducedMotion: reduced }),
      },
      desktopCapturer: {
        async getSources(options) {
          assert.equal(options.thumbnailSize.width, 0);
          return [];
        },
      },
      registry,
      async capture(input) {
        if (voiceTest?.focus && input.action === "list") {
          return { windows: [{ id: "window:7:42", app: "备忘录", title: "旅行清单" }] };
        }
        assert.equal(input.action, "capture");
        // A pre-input target check reads only window metadata, never an image.
        if (!input.metadataOnly) captures++;
        const panel = BrowserWindow.getAllWindows().find((win) => win !== main);
        assert.equal(
          input.id,
          voiceTest?.pinned
            ? "window:7:42"
            : "screen:" + screen.getDisplayMatching(panel.getBounds()).id,
        );
        assert.ok(input.panel > 0);
        if (missing) throw Object.assign(new Error("missing"), { code: "SOURCE" });
        if (input.metadataOnly) {
          assert.equal(input.resolveTarget, true);
          return { focus: voiceTest?.focus };
        }
        return {
          data: frames[openAIScreen ? (captures - 1) % frames.length : Math.min(captures - 1, 1)],
          frame: [0, 0, 820, 420],
          ...(input.resolveTarget
            ? {
                focus: voiceTest?.focus,
                windows: voiceTest?.windows,
                labelPoint: voiceTest?.locate?.(input.locate),
              }
            : {}),
          ...(input.readText ? { screenText: voiceTest?.screenText() } : {}),
        };
      },
    });
    try {
      await main.loadURL(server.url + "/#/settings?section=companion");
      await until(main, "!!document.querySelector('#settings-companion')");
      const scroll = async () => {
        await evalUI(
          main,
          "document.querySelector('#settings-companion').scrollIntoView({block:'center',behavior:'instant'})",
        );
        await delay(180);
      };
      await scroll();
      if (!voiceTest) {
        await until(main, "!!document.querySelector('#companion-realtime')");
        assert.equal(await evalUI(main, "document.querySelectorAll('#companion-voice').length"), 0);
      }
      await shot(main, "companion-off", "#settings-companion");
      const toggle =
        "#settings-companion [role=switch]:not([aria-disabled=true]):not([data-disabled])";
      await until(main, "!!document.querySelector('#companion-choice [aria-haspopup=listbox]')");
      await click(main, toggle);
      await until(main, visible("请在系统设置中允许"));
      assert.equal(captures, 0);
      allowed = true;
      await click(main, toggle);
      await until(
        main,
        "document.querySelector('#settings-companion [role=switch]')?.ariaChecked === 'true'",
      );
      await scroll();
      assert.equal(configStore.read().companion.saveScreenshots, true);
      assert.equal(
        await evalUI(main, "document.querySelectorAll('#settings-companion [role=switch]').length"),
        1,
      );
      assert.equal(
        await evalUI(
          main,
          "document.querySelectorAll('#companion-choice button[aria-haspopup]').length",
        ),
        2,
      );
      assert.doesNotMatch(
        await evalUI(main, "document.querySelector('#settings-companion').innerText"),
        /选择共享画面|独立会话|开始陪伴|在会话中保留截图/,
      );
      await shot(main, "companion-settings", "#settings-companion");
      assert.equal(captures, 0);
      const view = BrowserWindow.getAllWindows().find((win) => win !== main);
      const expand = "button[aria-label=展开]";
      await until(view, "!!document.querySelector('button[aria-label=展开] img')?.naturalWidth");
      const startOrb = view.getBounds();
      assert.deepEqual(view.getSize(), [50, 50]);
      assert.equal(
        await evalUI(view, "window.companionPanel.request('send', 'folded').then(v=>v.error)"),
        "BUSY",
      );
      assert.equal(captures, 0);
      const animated = !(await evalUI(
        view,
        "matchMedia('(prefers-reduced-motion: reduce)').matches",
      ));
      await evalUI(view, "document.querySelector('button[aria-label=展开]').click()");
      if (animated) {
        await until(view, "!!document.querySelector('[data-motion=opening]')");
        assert.ok(
          await evalUI(
            view,
            "document.querySelector('section[data-compact]').getAnimations().length === 1",
          ),
        );
      }
      await settled(view);
      await until(view, "!!document.querySelector('textarea')");
      assert.equal(await evalUI(view, "typeof window.openclawDesktop"), "undefined");
      await shot(view, "companion-empty");
      if (voiceTest) {
        return await voiceTest.run({
          view,
          main,
          configStore,
          history,
          power,
          registry,
          backend: f.backend,
          captures: () => captures,
          controller,
          proxyUrl: proxy.url,
          finishSearch: f.finishSearch,
          setScreenPermission(granted) {
            allowed = granted;
          },
          currentPanel: () => BrowserWindow.getAllWindows().find((win) => win !== main),
          loseSource: () => {
            missing = true;
          },
          async pinWindow() {
            popup = null;
            await click(view, "button[aria-label=选择共享窗口或屏幕]");
            for (let i = 0; i < 50 && !popup; i++) await delay(25);
            assert.equal(popup?.options.window, view);
            const item = popup.menu.items.find((it) => it.label === "备忘录 · 旅行清单");
            assert.ok(item);
            item.click();
            voiceTest.pinned = true;
          },
          attachment: (id) => f.service.inspirationStore.media.read({ id, offset: 0 }).attachment,
          evalUI,
          shot,
          focusComposer,
          submit,
          until,
          visible,
          click,
          delay,
        });
      }
      if (process.env.COMPANION_CHAT_SMOKE === "1") {
        // Use the Service, proxy, desktop bridge and both actual Chat renderers.
        // Only the model replies, approvals and captured pixels are fixtures.
        const key = await evalUI(
          view,
          "window.companionPanel.request('get').then(v => v.result.sessionKey)",
        );
        await f.backend.setSessionPermission(key, { mode: "request-approval" });
        const approval = ".chat-prompt--approval .chat-prompt__actions";
        const idle =
          "!document.querySelector('.chat-prompt__actions') && !document.querySelector('textarea').readOnly";
        await submit(view, "继续刚才的页面向下滚动");
        await until(view, "!!document.querySelector('.chat-prompt__actions')");
        await promptPreview(view, "companion-confirm");
        assert.equal(
          await evalUI(view, "window.companionPanel.request('chat').then(v => v.error)"),
          "DENIED",
        );
        assert.ok(!(await evalUI(view, visible("在聊天中处理请求"))));
        await click(view, "button[aria-label=收起]");
        await click(view, expand);
        await until(view, "document.querySelectorAll('.chat-prompt__actions').length === 1");
        await click(view, ".chat-prompt__actions .is-primary");
        await until(view, visible("已确认本次操作") + " && " + idle);
        assert.equal(captures, 1);
        await submit(view, "改一下放映时间");
        await until(view, "!!document.querySelector('.chat-prompt__input')");
        await evalUI(view, "document.querySelector('.chat-prompt__input').focus()");
        await view.webContents.insertText("20:30");
        await click(view, "button[aria-label=收起]");
        await click(view, expand);
        await until(view, "document.querySelector('.chat-prompt__input')?.value === '20:30'");
        await promptPreview(view, "companion-input");
        await click(view, ".chat-prompt__actions .is-primary");
        await until(view, visible("已收到，放映时间改到") + " && " + idle);
        assert.equal(captures, 2);
        await submit(view, "审批测试");
        await until(view, "!!document.querySelector('" + approval + "')");
        await promptPreview(view, "companion-approval");
        await click(view, approval + " button:last-child");
        await until(view, visible("已拒绝，未执行命令") + " && " + idle);
        assert.equal(captures, 3);
        // A stale deep link cannot displace the normal chat or move an approval out of the panel.
        await submit(view, "再做一次审批测试");
        await until(view, "!!document.querySelector('" + approval + "')");
        main.webContents.send("openclaw:open-target", {
          category: "proactive",
          target: {
            kind: "chat",
            backendId: f.backend.id,
            sessionKey: key,
          },
        });
        await until(
          main,
          "location.hash === '#/chat' && !!document.querySelector('.chat-session-select')",
        );
        assert.equal(
          await evalUI(
            main,
            visible("再做一次审批测试") + " || !!document.querySelector('" + approval + "')",
          ),
          false,
        );
        await click(view, approval + " button:last-child");
        await until(view, idle);
        assert.equal(await evalUI(main, visible("已拒绝，未执行命令")), false);
        assert.equal(captures, 4);
        await f.waitForCompletions();
        await verifyFileCard({ view, main, controller, server, registry, backend: f.backend });
        assert.equal(captures, 4);
        console.log(
          "PASS companion inline Computer Use confirmation, collapse, input, denial, scoped file dialog, no extra capture",
        );
        return;
      }
      for (const model of ["other-model", "fixture-model"]) {
        await click(main, "#companion-choice .chat-pill--model");
        await until(main, "!!document.querySelector('.model-menu__search')");
        await click(main, '.model-menu [role=option][title="' + model + '"]');
        await until(
          main,
          "document.querySelector('#companion-choice .chat-pill__label').textContent === " +
            JSON.stringify(model),
        );
        assert.equal(
          await evalUI(view, "window.companionPanel.request('get').then(v=>v.result.model)"),
          model,
        );
      }
      assert.equal(captures, 0);
      const questions = "Array.from(document.querySelectorAll('.chat-group.is-user .chat-md'))";
      const noScreens =
        "!document.querySelector('.chat-group.is-user img, button[aria-label=查看截图], [aria-label=截图预览]')";
      const panelReady = (n) => questions + ".length === " + n + " && " + noScreens;
      // Catch even a transient thumbnail between the optimistic question and Chat history.
      const observeScreens = (win) =>
        evalUI(
          win,
          `(() => {
      window.testScreens = 0;
      new MutationObserver(changes => {
        for (const change of changes) for (const node of change.addedNodes) {
          if (node instanceof Element && (node.matches('.is-user img, [aria-label=查看截图]')
            || node.querySelector('.is-user img, [aria-label=查看截图]'))) window.testScreens++;
        }
      }).observe(document.body, { childList: true, subtree: true });
    })()`,
        );
      await observeScreens(view);
      await observeScreens(main);
      const panelColor =
        "getComputedStyle(document.querySelector('section[data-compact]')).backgroundColor";
      const glass =
        process.platform === "darwin" && Number.parseInt(process.getSystemVersion(), 10) >= 26;
      const background = glass ? "rgba(0, 0, 0, 0)" : "rgb(233, 240, 244)";
      const panelState = (win) =>
        evalUI(win, "window.companionPanel.request('get').then(v => v.result)");
      assert.equal((await panelState(view)).glass, glass);
      assert.equal(await evalUI(view, panelColor), background);
      assert.equal(
        await evalUI(
          view,
          `[document.querySelector('section[data-compact]'), document.querySelector('textarea')].every(node => {
      const style = getComputedStyle(node);
      return style.borderWidth === "0px" && style.boxShadow === "none";
    })`,
        ),
        true,
      );
      assert.deepEqual(view.getSize(), [368, 108]);
      const layout = `(() => {
      const panel = document.querySelector('section[data-compact]');
      const field = panel.querySelector('textarea').parentElement;
      const box = field.getBoundingClientRect(), style = getComputedStyle(field);
      return [getComputedStyle(panel).borderRadius, box.x, innerHeight - box.bottom, box.width,
        Math.round(box.height), style.borderRadius, style.backgroundImage.startsWith('linear-gradient')];
    })()`;
      const integrated = ["28px", 13, 13, 342, 44, "22px", true];
      assert.deepEqual(await evalUI(view, layout), integrated);
      assert.deepEqual(await evalUI(view, "[innerWidth,innerHeight]"), view.getSize());
      const avatar = "document.querySelector('[data-avatar-state=loaded] img')";
      const agentId = (await registry.listCompanionAgents())[0].agentId;
      assert.equal(
        await evalUI(view, "document.querySelector('header').innerText.trim()"),
        (await panelState(view)).name,
      );
      await until(view, avatar + "?.naturalWidth > 0");
      assert.equal(
        await evalUI(view, avatar + ".getAttribute('src')"),
        "/avatar/" + encodeURIComponent(agentId),
      );
      assert.deepEqual(
        await evalUI(
          view,
          "Array.from(document.querySelectorAll('header button'), b => b.ariaLabel)",
        ),
        ["收起"],
      );
      const [toggleX, toggleY] = await evalUI(
        view,
        `(() => {
      const rect = selector => document.querySelector('header ' + selector).getBoundingClientRect();
      const avatar = rect('img'), title = rect('strong'), collapse = rect('button');
      if (avatar.right >= title.left || title.right >= collapse.left || innerWidth - collapse.right > 16) return [];
      return [Math.round(collapse.x + collapse.width / 2), Math.round(collapse.y + collapse.height / 2)];
    })()`,
      );
      assert.ok(toggleX && toggleY);
      view.focus();
      mouse(view, "mouseDown", "left", toggleX, toggleY);
      mouse(view, "mouseUp", "left", toggleX, toggleY);
      await until(view, "!!document.querySelector('button[aria-label=展开]')");
      assert.deepEqual(view.getSize(), [50, 50]);
      assert.deepEqual(view.getBounds(), startOrb);
      assert.equal(await evalUI(view, "document.querySelectorAll('[data-resize-edge]').length"), 0);
      assert.equal(
        await evalUI(
          view,
          "window.companionPanel.request('resize', {edge:'se',width:500,height:450}).then(v=>v.error)",
        ),
        "DENIED",
      );
      // Even at the bottom left the capsule must come back to the avatar's position.
      const display = screen.getDisplayMatching(startOrb).workArea;
      const corner = { x: display.x + 2, y: display.y + display.height - 52 };
      await evalUI(view, "window.companionPanel.request('move'," + JSON.stringify(corner) + ")");
      const cornerOrb = view.getBounds();
      await click(view, expand);
      if (animated) {
        await evalUI(view, "document.querySelector('button[aria-label=收起]').click()");
        await until(view, "!!document.querySelector('[data-motion=closing]')");
        const motion = (await panelState(view)).motion;
        assert.equal(motion.x + view.getBounds().x, cornerOrb.x);
        assert.equal(motion.y + view.getBounds().y, cornerOrb.y);
        await evalUI(view, "window.companionPanel.request('compact')");
        await settled(view);
        assert.deepEqual(view.getSize(), [368, 108]);
      }
      reduced = true;
      await evalUI(view, "window.companionPanel.request('compact')");
      assert.deepEqual(view.getBounds(), cornerOrb);
      assert.equal((await panelState(view)).motion, undefined);
      await evalUI(view, "window.companionPanel.request('move'," + JSON.stringify(startOrb) + ")");
      await click(view, expand);
      reduced = false;
      await until(view, "!!document.querySelector('textarea')");
      const sendAppearance = `(() => {
      const button = document.querySelector('.chat-send:disabled');
      const style = getComputedStyle(button), icon = button.querySelector('svg');
      return [style.width, style.height, style.backgroundColor, style.color, getComputedStyle(icon).width, icon.innerHTML];
    })()`;
      const panelSend = await evalUI(view, sendAppearance);
      const spacing = `(() => {
      const button = document.querySelector('.chat-send'), b = button.getBoundingClientRect();
      const field = button.parentElement.getBoundingClientRect();
      return [b.width, b.height, b.top - field.top - 1, field.right - b.right - 1, field.bottom - b.bottom - 1,
        document.elementFromPoint(b.right + 5, b.top + b.height / 2) === button];
    })()`;
      assert.deepEqual(panelSend.slice(0, 2), ["26px", "26px"]);
      assert.equal(panelSend[4], "14px");
      const plainInput =
        "document.querySelector('textarea').parentElement.textContent.trim() === '' && !document.querySelector('textarea').parentElement.querySelector(':scope > svg')";
      assert.ok(await evalUI(view, plainInput));
      await chooseFromMenu(view, "暂停陪伴");
      await until(view, visible("已暂停"));
      await click(view, "button[aria-label=继续陪伴]");
      assert.ok(await evalUI(view, "!document.querySelector('section canvas')"));
      await focusComposer(view);
      const [tx, ty] = await evalUI(
        view,
        `(() => {
      const field = document.querySelector('textarea').getBoundingClientRect();
      return [Math.round(field.x + 10), Math.round(field.y + field.height / 2)];
    })()`,
      );
      mouse(view, "mouseDown", "left", tx, ty);
      mouse(view, "mouseUp", "left", tx, ty);
      const focused = `(() => {
      const area = document.querySelector('textarea');
      return document.activeElement === area && getComputedStyle(area).caretColor === 'rgb(0, 0, 0)'
        && getComputedStyle(area.parentElement).boxShadow.includes('rgb(0, 0, 0) 0px 0px 0px 1px inset');
    })()`;
      await until(view, focused);
      assert.deepEqual(await evalUI(view, spacing), [26, 26, 8, 8, 8, true]);
      await view.webContents.insertText("第一行\n第二行\n第三行");
      assert.ok(await evalUI(view, focused));
      await until(view, "document.querySelector('textarea').value.includes('第三行')");
      await until(
        view,
        "getComputedStyle(document.querySelector('.chat-send')).backgroundColor === 'rgb(255, 239, 132)'",
      );
      assert.ok(
        await evalUI(
          view,
          "document.querySelector('button[aria-label=发送]').getBoundingClientRect().bottom < innerHeight",
        ),
      );
      await evalUI(view, "document.querySelector('textarea').select()");
      await submit(view, "这里是不是有点乱？");
      await until(
        view,
        panelReady(1) + " && !!document.querySelector('[data-live-activity-bubble=waiting] svg')",
      );
      await until(view, "window.companionPanel.request('get').then(v => v.result.accepted)");
      const pending = await panelState(view);
      assert.deepEqual(view.getSize(), [368, 397]);
      const waiting = "[data-live-activity-bubble=waiting] svg";
      assert.equal(
        await evalUI(view, "document.querySelectorAll('" + waiting + " circle').length"),
        2,
      );
      assert.deepEqual(await evalUI(view, layout), integrated);
      assert.ok(
        await evalUI(view, plainInput),
        await evalUI(
          view,
          "document.querySelector('textarea').parentElement.outerHTML.slice(0,700)",
        ),
      );
      assert.ok(
        await evalUI(view, "!!document.querySelector('.chat-send.chat-stop[aria-label=停止回答]')"),
      );
      assert.deepEqual(await evalUI(view, spacing), [26, 26, 8, 8, 8, true]);
      assert.ok(pending.userEventId);
      assert.equal(pending.screenshotId, undefined);
      assert.equal(await evalUI(view, questions + "[0].innerText.trim()"), "这里是不是有点乱？");
      assert.ok(!JSON.stringify(pending).includes("base64"));
      await shot(view, "companion-pending");
      // A user can switch back to the source app while the response is being generated.
      view.blur();
      await until(view, visible("改成描边"));
      assert.ok(await evalUI(view, "!document.querySelector('[data-live-activity-bubble]')"));
      await until(view, panelReady(1) + " && !document.querySelector('textarea').readOnly");
      view.focus();
      await until(view, "document.activeElement === document.querySelector('textarea')");
      await until(view, "!!document.querySelector('.chat-group.is-assistant .chat-md')");
      assert.equal(
        await evalUI(
          view,
          "window.companionPanel.request('session', 'another-session').then(v => v.error)",
        ),
        "DENIED",
      );
      assert.equal(
        await evalUI(view, "window.companionPanel.request('session').then(v => v.result.key)"),
        pending.sessionKey,
      );
      assert.deepEqual(view.getSize(), [368, 397]);
      assert.deepEqual(await evalUI(view, "[innerWidth,innerHeight]"), view.getSize());
      assert.deepEqual(await evalUI(view, layout), integrated);
      assert.equal(await evalUI(view, "window.testScreens"), 0);
      assert.deepEqual(
        await evalUI(
          view,
          `['.is-user', '.is-assistant'].map(role =>
      getComputedStyle(document.querySelector(role + ' .chat-bubble')).backgroundColor)`,
        ),
        ["rgb(255, 255, 255)", "rgb(255, 255, 255)"],
      );
      await shot(view, "companion-first");
      assert.equal(
        await evalUI(
          view,
          "window.companionPanel.request('image', 'temporary:old').then(v => v.error)",
        ),
        "DENIED",
      );
      await submit(view, "现在呢？");
      await until(view, visible("唯一的实心按钮"));
      await until(view, panelReady(2) + " && !document.querySelector('textarea').readOnly");
      await until(
        view,
        questions +
          ".at(-1).getBoundingClientRect().top >= document.querySelector('[role=log]').getBoundingClientRect().top",
      );
      const previousAbove =
        "document.querySelector('[role=log] .chat-group.is-assistant').getBoundingClientRect().bottom <= document.querySelector('[role=log]').getBoundingClientRect().top + 1";
      assert.ok(await evalUI(view, previousAbove));
      assert.ok(await evalUI(view, "document.querySelector('[role=log]').scrollTop > 0"));
      assert.deepEqual(await evalUI(view, questions + ".map(node => node.innerText.trim())"), [
        "这里是不是有点乱？",
        "现在呢？",
      ]);
      assert.equal(captures, 2);
      assert.ok(f.turns.every((turn, index) => turn.companionImage.data === frames[index]));
      await shot(view, "companion-chat");
      // Compare shared message styles across the two windows.
      const typography = `['.chat-group.is-user .chat-bubble p', '.chat-group.is-assistant .chat-bubble p', 'textarea'].map(selector => {
      const s = getComputedStyle(document.querySelector(selector));
      return [s.fontFamily, s.fontSize, s.fontWeight, s.lineHeight, s.letterSpacing, s.webkitFontSmoothing, s.color];
    })`;
      const panelTypography = await evalUI(view, typography);
      assert.deepEqual(
        panelTypography.map((style) => style[1]),
        ["13px", "13px", "13px"],
      );
      await submit(view, "标题还需要调吗？");
      await until(view, visible("标题还需要调吗"));
      power.emit("lock-screen");
      await delay(360);
      await until(view, visible("已暂停"));
      assert.deepEqual(view.getSize(), [368, 388]);
      assert.ok(await evalUI(view, previousAbove));
      assert.equal((await history()).length, 4);
      assert.equal(await evalUI(view, "window.testScreens"), 0);
      await shot(view, "companion-paused");
      await evalUI(
        view,
        "document.querySelector('header').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
      );
      await until(
        view,
        "!!document.querySelector('button[aria-label=展开]') && " + avatar + "?.naturalWidth > 0",
      );
      assert.equal(await evalUI(view, panelColor), "rgba(0, 0, 0, 0)");
      assert.deepEqual(view.getSize(), [50, 50]);
      assert.equal((await panelState(view)).glass, false);
      assert.deepEqual(await evalUI(view, "[innerWidth,innerHeight]"), view.getSize());
      assert.equal(await evalUI(view, "document.body.innerText.trim()"), "");
      assert.deepEqual(
        await evalUI(view, "Array.from(document.querySelectorAll('button'), b => b.ariaLabel)"),
        ["展开"],
      );
      assert.equal(
        await evalUI(view, avatar + ".getAttribute('src')"),
        "/avatar/" + encodeURIComponent(agentId),
      );
      assert.deepEqual(
        await evalUI(
          view,
          `(() => {
      const orb = document.querySelector('button'), style = getComputedStyle(orb);
      return [style.borderRadius, style.borderTopWidth, style.borderStyle, style.borderColor, style.backgroundImage,
        style.boxShadow, getComputedStyle(orb, '::after').content, orb.querySelector('img').offsetWidth];
    })()`,
        ),
        ["50%", "2px", "solid", "rgb(255, 255, 255)", "none", "none", "none", 46],
      );
      await shot(view, "companion-mini");
      view.focus();
      const beforeDrag = view.getPosition();
      mouse(view, "mouseDown", "left");
      await delay(35);
      mouse(view, "mouseMove", "left", 20, 36);
      await delay(80);
      assert.notDeepEqual(view.getPosition(), beforeDrag);
      mouse(view, "mouseUp", "left");
      await delay(100);
      assert.deepEqual(view.getSize(), [50, 50]);
      mouse(view, "mouseDown", "left");
      mouse(view, "mouseUp", "left");
      await until(view, "!!document.querySelector('button[aria-label=继续陪伴]')");
      await settled(view);
      assert.deepEqual(view.getSize(), [368, 388]);
      assert.equal((await panelState(view)).glass, glass);
      assert.deepEqual(await evalUI(view, "[innerWidth,innerHeight]"), view.getSize());
      assert.equal(captures, 3);
      await click(view, "button[aria-label=继续陪伴]");
      missing = true;
      await focusComposer(view);
      await click(view, "button[aria-label=发送]");
      await until(view, visible("当前屏幕不可用"));
      missing = false;
      await click(view, "button[aria-label=继续陪伴]");
      await until(view, "!!document.querySelector('textarea')");
      assert.equal((await panelState(view)).source, "当前屏幕");
      assert.equal(
        await evalUI(view, "document.querySelector('textarea').value"),
        "标题还需要调吗？",
      );
      await shot(view, "companion-switched");
      assert.equal(configStore.read().companion.panelSize, undefined);
      const work = screen.getDisplayMatching(view.getBounds()).workArea;
      view.setPosition(work.x + 60, work.y + 42);
      await focusComposer(view);
      await until(view, focused);
      await shot(view, "companion-focus");
      assert.deepEqual(await evalUI(view, spacing), [26, 26, 8, 8, 8, true]);
      for (const edge of ["w", "e", "n", "s", "nw", "ne", "sw", "se"]) {
        await dragEdge(
          view,
          edge,
          edge.includes("w") ? 8 : edge.includes("e") ? -8 : 0,
          edge.includes("n") ? 8 : edge.includes("s") ? -8 : 0,
        );
      }
      const custom = { width: 472, height: 464 };
      await dragEdge(
        view,
        "se",
        custom.width - view.getSize()[0],
        custom.height - view.getSize()[1],
      );
      // The nonactivating macOS panel can lose OS focus during a native preview.
      // Activate the window, leaving the renderer to keep its own focused control.
      await focusComposer(view);
      await until(view, focused);
      await shot(view, "companion-resized");
      assert.deepEqual(createConfigStore(configStore.path).read().companion.panelSize, custom);
      assert.equal(
        await evalUI(view, "document.querySelector('textarea').value"),
        "标题还需要调吗？",
      );
      assert.equal(await evalUI(view, "window.testScreens"), 0);
      await click(view, "button[aria-label=收起]");
      assert.deepEqual(view.getSize(), [50, 50]);
      await click(view, "button[aria-label=展开]");
      assert.deepEqual(view.getSize(), [custom.width, custom.height]);
      assert.deepEqual(configStore.read().companion.panelSize, custom);
      await chooseFromMenu(view, "关闭陪伴");
      const ordinary = await f.backend.createSession(pending.agentId);
      const message = "帮我安排一下周六的行程。";
      await f.backend.sendMessage(ordinary, message, require("node:crypto").randomUUID());
      await f.waitForCompletions();
      await f.backend.renameSession(ordinary, "周末出行计划");
      // Upgrade from an unmarked cache with Companion as the last active chat.
      const oldRow = {
        ...f.backend.getSessionRows().find((row) => row.key === pending.sessionKey),
      };
      assert.equal(oldRow.source, "companion");
      delete oldRow.source;
      await evalUI(
        main,
        `localStorage.removeItem("shoggoth.chat.sessions.v2");
      localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify([${JSON.stringify(oldRow)}]));
      localStorage.setItem("shoggoth.chat.lastActive.v1", ${JSON.stringify(pending.sessionKey)});
      location.hash = "#/chat"`,
      );
      const reloaded = require("node:events").once(main.webContents, "did-finish-load");
      main.webContents.reloadIgnoringCache();
      await reloaded;
      await observeScreens(main);
      await until(main, "!!document.querySelector('.chat-session-select')");
      const assertHidden = async () => {
        assert.doesNotMatch(
          await evalUI(main, "document.body.innerText"),
          /这里是不是有点乱|现在主次清楚|手动添加同一张图片|你搜一下这个功能/,
        );
        assert.notEqual(
          await evalUI(main, "localStorage.getItem('shoggoth.chat.lastActive.v1')"),
          pending.sessionKey,
        );
      };
      await assertHidden();
      await click(main, ".chat-session-select");
      const item = ".session-menu [role=option][title='" + ordinary + "']";
      await until(main, "!!document.querySelector(" + JSON.stringify(item) + ")");
      const menuKeys = () =>
        evalUI(
          main,
          "Array.from(document.querySelectorAll('.session-menu [role=option]'), row => row.title)",
        );
      assert.ok(!(await menuKeys()).includes(pending.sessionKey));
      await click(main, item);
      await until(main, visible("上午去看展") + " && " + panelReady(1));
      assert.deepEqual(await evalUI(main, questions + ".map(node => node.innerText.trim())"), [
        message,
      ]);
      const mainTypography = await evalUI(main, typography);
      assert.deepEqual(
        mainTypography.map((style) => style[1]),
        ["14px", "14px", "14px"],
      );
      assert.deepEqual(
        panelTypography,
        mainTypography.map((style) => style.with(1, "13px")),
      );
      assert.deepEqual(
        panelSend.with(0, "40px").with(1, "40px").with(4, "18px"),
        await evalUI(main, sendAppearance),
      );
      await click(main, ".chat-session-select");
      await until(main, "!!document.querySelector(" + JSON.stringify(item) + ")");
      assert.ok(!(await menuKeys()).includes(pending.sessionKey));
      await shot(main, "companion-hidden-main");
      await click(main, ".chat-session-select");
      await assertHidden();
      assert.equal(await evalUI(main, "window.testScreens"), 0);
      assert.equal(captures, 4);
      assert.equal((await history()).length, 4);
      // Reopening the switch resumes the selected agent's dedicated conversation.
      await evalUI(main, "location.hash = '#/settings?section=companion'");
      await until(main, "!!document.querySelector('#companion-choice [aria-haspopup=listbox]')");
      await scroll();
      assert.equal(
        await evalUI(
          main,
          "document.querySelector('#settings-companion [role=switch]').ariaChecked",
        ),
        "false",
      );
      await click(main, toggle);
      await until(
        main,
        "document.querySelector('#settings-companion [role=switch]')?.ariaChecked === 'true'",
      );
      const resumed = BrowserWindow.getAllWindows().find((win) => win !== main);
      await until(resumed, "!!document.querySelector('button[aria-label=展开]')");
      assert.deepEqual(resumed.getSize(), [50, 50]);
      await observeScreens(resumed);
      await click(resumed, expand);
      await until(resumed, panelReady(2));
      assert.deepEqual(resumed.getSize(), [custom.width, custom.height]);
      await shot(resumed, "companion-reopened");
      assert.ok(await evalUI(resumed, plainInput));
      assert.equal(await evalUI(resumed, "window.testScreens"), 0);
      assert.deepEqual(await evalUI(resumed, questions + ".map(node => node.innerText.trim())"), [
        "这里是不是有点乱？",
        "现在呢？",
      ]);
      await submit(resumed, "你搜一下这个功能");
      await until(resumed, "!!document.querySelector('" + waiting + "')");
      await evalUI(
        resumed,
        "window.waitLoader = document.querySelector('" + waiting + "'); void 0",
      );
      const activity = "[data-live-activity-bubble=activity] [data-chat-activity-preview]";
      await until(resumed, "!!document.querySelector('" + activity + "')");
      assert.ok(
        await evalUI(
          resumed,
          "window.waitLoader === document.querySelector('[data-live-activity-bubble=activity] svg')",
        ),
      );
      await shot(resumed, "companion-search");
      await click(resumed, activity);
      await until(resumed, "!!document.querySelector('[role=dialog]')");
      resumed.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      resumed.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await until(
        resumed,
        "!document.querySelector('[role=dialog]') && !!document.querySelector('textarea')",
      );
      await until(
        resumed,
        "!!document.querySelector('.chat-cursor') && !document.querySelector('[data-live-activity-bubble]')",
      );
      await shot(resumed, "companion-stream");
      f.finishSearch();
      await until(resumed, panelReady(3) + " && !document.querySelector('textarea').readOnly");
      assert.deepEqual(resumed.getSize(), [custom.width, custom.height]);
      await until(
        resumed,
        "!!document.querySelector('[data-chat-footer-icon][aria-haspopup=dialog]') && !document.querySelector('.chat-cursor')",
      );
      assert.deepEqual(
        f.tools.map((item) => item.name),
        ["web_search", "web_fetch"],
      );
      const saved = (await history()).at(-2).screenshotId;
      assert.ok(!JSON.stringify(await panelState(resumed)).includes(saved));
      assert.ok(saved && !saved.startsWith("temporary:"));
      assert.equal(captures, 5);
      // Add rich display parts to this fixture's history page only. The compact text
      // snapshot has no such content, so a standalone text renderer cannot pass.
      const getHistoryPage = f.backend.getHistoryPage;
      const example = "const title = '" + "购票".repeat(48) + "';";
      try {
        f.backend.getHistoryPage = async function (...args) {
          const page = await getHistoryPage.apply(this, args);
          const reply = {
            role: "assistant",
            content: [
              {
                type: "text",
                text:
                  "| 内容 | 建议 |\n| --- | --- |\n| **购票** | 主按钮 |\n\n```js\n" +
                  example +
                  "\n```",
              },
              { type: "plan", planEntries: [{ content: "确认购票入口", status: "in_progress" }] },
            ],
          };
          return { ...page, messages: [...page.messages, reply] };
        };
        await chooseFromMenu(resumed, "收起");
        await click(resumed, "button[aria-label=展开]");
        await until(
          resumed,
          "!!document.querySelector('.chat-group.is-assistant .chat-md table strong')",
        );
        await until(resumed, panelReady(3));
        assert.equal(await evalUI(resumed, "window.testScreens"), 0);
        assert.ok(
          await evalUI(
            resumed,
            "document.querySelector('pre code').innerText.trim() === " + JSON.stringify(example),
          ),
        );
        assert.ok(
          await evalUI(
            resumed,
            "document.querySelector('[role=log]').scrollWidth <= document.querySelector('[role=log]').clientWidth",
          ),
        );
        // Don't change the user's clipboard during the test.
        await evalUI(
          resumed,
          "navigator.clipboard.writeText = async text => { window.testCopy = text; }; void 0",
        );
        await click(resumed, ".code-block-copy");
        assert.equal(await evalUI(resumed, "window.testCopy.trim()"), example);
        await click(resumed, ".chat-plan-dock__toggle");
        await until(
          resumed,
          "!!document.querySelector('.chat-plan-dock__toggle[aria-expanded=true]')",
        );
        assert.equal(captures, 5);
      } finally {
        f.backend.getHistoryPage = getHistoryPage;
      }
      // Explicit attachments remain usable in the panel. Main Chat stays on the regular session.
      const file = f.service.inspirationStore.media.read({ id: saved, offset: 0 }).attachment;
      await f.backend.sendMessage(
        pending.sessionKey,
        "手动添加同一张图片",
        require("node:crypto").randomUUID(),
        {},
        {
          attachments: [{ nativeRef: file }],
        },
      );
      await f.waitForCompletions();
      await chooseFromMenu(resumed, "收起");
      await evalUI(main, "location.hash = '#/chat'");
      await until(main, visible("上午去看展"));
      await assertHidden();
      await click(resumed, expand);
      const thumb = ".chat-group.is-user img.chat-att-thumb";
      await until(
        resumed,
        visible("手动添加同一张图片") +
          " && document.querySelector('" +
          thumb +
          "')?.naturalWidth > 0",
      );
      assert.equal(await evalUI(resumed, "document.querySelectorAll('" + thumb + "').length"), 1);
      assert.ok(
        await evalUI(
          resumed,
          "document.querySelector('" +
            thumb +
            "').closest('.chat-group').innerText.includes('手动添加同一张图片')",
        ),
      );
      assert.equal(
        await evalUI(
          resumed,
          "new URL(document.querySelector('" + thumb + "').src).searchParams.get('id')",
        ),
        saved,
      );
      await shot(resumed, "companion-manual");
      assert.equal(
        await evalUI(
          resumed,
          "fetch(document.querySelector('" +
            thumb +
            "').src).then(res => res.headers.get('cache-control'))",
        ),
        "no-store",
      );
      await click(resumed, thumb);
      await until(resumed, "document.querySelector('img.chat-lightbox__img')?.naturalWidth > 0");
      await click(resumed, ".chat-lightbox__close");
      assert.equal(captures, 5);
      // Close before the deferred write. Only the final expanded size should survive.
      assert.equal(
        await evalUI(
          resumed,
          "window.companionPanel.request('resize', {edge:'bad',width:400,height:300}).then(v=>v.error)",
        ),
        "DENIED",
      );
      await evalUI(
        resumed,
        "window.companionPanel.request('resize', {edge:'se',width:80,height:80})",
      );
      assert.deepEqual(resumed.getSize(), [280, 220]);
      await chooseFromMenu(resumed, "关闭陪伴");
      assert.deepEqual(createConfigStore(configStore.path).read().companion.panelSize, {
        width: 280,
        height: 220,
      });
      const retained = await history();
      assert.equal(retained.length, 8);
      assert.equal(retained.at(-4).screenshotId, saved);
      assert.equal(retained.filter((item) => item.screenshotId).length, 3);
      assert.ok(!fs.readFileSync(configStore.path, "utf8").includes("Figma"));
      console.log(
        "PASS Companion hidden in main Chat across reload and panel activity, normal session picker, retained history and attachments in panel, settings, 13px text, 44px composer, buttons, resize, lock, glass, 50px avatar, drag, motion, both context menus, lost source",
      );
    } catch (error) {
      // Preserve a renderer assertion if disposing the panel cancels an active fixture turn.
      console.error(error);
      throw error;
    } finally {
      f.finishSearch();
      main.destroy();
      controller.dispose();
      await server.close();
      await proxy.close();
      await registry.stop();
      await f.close();
    }
  })
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
