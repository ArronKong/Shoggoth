// Run with the repository's Electron after build:manage. Use only generated UI,
// an isolated profile and in-memory API responses. Optional argv[2] receives PNGs.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, ipcMain, nativeImage, session } = require("electron");

const dist = path.resolve(__dirname, "../app/manage-ui/dist");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "sg-settings-workspace-"));
const output = process.argv[2];
app.setPath("userData", scratch);
const preload = path.join(scratch, "preload.cjs");
fs.writeFileSync(
  preload,
  `
  const { contextBridge, ipcRenderer } = require("electron");
  const update = {
    supported: true, status: "idle", currentVersion: "0.8.426",
    automaticUpdates: false, canCheck: true, canInstall: false
  };
  contextBridge.exposeInMainWorld("openclawDesktop", {
    getConfig: () => ({ setupCompleted: true, theme: "light", locale: "zh-CN" }),
    onNavigate: listener => {
      const receive = (_event, url) => listener(url);
      ipcRenderer.on("fixture:navigate", receive);
      return () => ipcRenderer.removeListener("fixture:navigate", receive);
    },
    getComputerState: async () => ({ ok: true, value: {
      supported: true, available: true, driverVersion: "0.22.0",
      permissions: { accessibility: false, screenRecording: true }, sessions: []
    } }),
    desktopCompanion: {
      onChange: () => () => {},
      request: async () => ({ result: {
        enabled: false, agent: "primary", selection: { model: "gpt-6.2-sol", bindingId: "codex" },
        agents: [{ key: "primary", id: "primary", name: "Shoggoth", backendId: "shoggoth", backendName: "Shoggoth" }],
        catalog: { models: [{ id: "gpt-6.2-sol", name: "GPT-6.2-Sol · ChatGPT", provider: "codex",
          bindingId: "codex", backendId: "shoggoth", runtime: "codex", runtimeName: "ChatGPT" }] }, catalogError: false
      } }),
    },
    storage: {
      read: async () => ({
        total: 4096,
        groups: { workspaces: 2048, background: 2048, integration: 0, agents: 0, programs: 0, accounts: 0, other: 0 }
      }),
      open: kind => ipcRenderer.invoke("fixture:open", kind),
    },
    appUpdate: {
      getState: async () => update,
      onState: () => () => {},
      check: () => ipcRenderer.invoke("fixture:check", update),
      setAutomatic: async enabled => ({ ...update, automaticUpdates: enabled }),
    }
  });
`,
);

const config = {
  locale: "zh-CN",
  theme: "light",
  setupCompletedAt: 1,
  gatewayUrl: "ws://127.0.0.1:1",
  hermesRemotes: [],
  disabledBackends: [],
  notifications: { chat: true, cron: true, task: true },
};
const status = {
  service: {
    healthy: true,
    serviceVersion: "0.8.426",
    pendingCommandsLocked: false,
    domainAvailability: { kanban: true, cron: true },
  },
  background: { supported: true, loaded: true, installed: true, enabled: true, needsRepair: false },
};
// Failed results survive reopening the dialog on the real update service.
const updates = ["hermes", "openclaw"].map((id) => ({
  id,
  supported: true,
  actions: ["update"],
  status: { running: false, ok: false },
}));
const responses = {
  "/__api/config": { config },
  "/__api/shoggoth/status": status,
  "/__api/backends": { backends: [] },
  "/__api/status": {
    backends: ["shoggoth", "hermes", "openclaw"].map((id, index) => ({
      id,
      name: ["Shoggoth", "Hermes", "OpenClaw"][index],
      connected: true,
      info: { connectionMode: "local", agents: 1 },
    })),
  },
  "/__api/versions": {
    versions: updates.map(({ id }) => ({
      id,
      current: "2026.9.9",
      latest: "2026.12.11",
      updateAvailable: true,
    })),
  },
  "/__api/updates": { updates },
  "/__api/runtime-status": { runtimes: [] },
};
const requests = [];
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/avatar/primary") {
    response.setHeader("content-type", "image/jpeg");
    fs.createReadStream(
      path.join(__dirname, "../app/assets/agent-avatars/builtin/Shoggoth.jpg"),
    ).pipe(response);
    return;
  }
  if (url.pathname.startsWith("/__api/")) {
    requests.push(url.pathname);
    if (request.method === "POST" && url.pathname === "/__api/updates/run") {
      const row = updates.find((item) => item.id === url.searchParams.get("backend"));
      if (!row) return response.writeHead(404).end();
      // Hermes fails immediately. OpenClaw reports the failure on the next poll.
      const update = row.id === "hermes" ? row : { ...row, status: { running: true } };
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ update }));
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    const payload = responses[url.pathname];
    response.writeHead(payload ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(payload ?? { error: "outside settings fixture" }));
    return;
  }
  const file = path.resolve(dist, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  const mime = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
  };
  response.setHeader("content-type", mime[path.extname(file)] ?? "application/octet-stream");
  fs.createReadStream(file).pipe(response);
});

let opened;
let checked = 0;
ipcMain.handle("fixture:open", (_event, kind) => {
  opened = kind;
  return true;
});
ipcMain.handle("fixture:check", (_event, update) => {
  checked += 1;
  return { ...update, status: "up-to-date" };
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app
  .whenReady()
  .then(async () => {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => {
      done({ cancel: /^https?:|^wss?:/u.test(url) && !url.startsWith(origin + "/") });
    });
    const win = new BrowserWindow({
      show: false,
      width: 1240,
      height: 820,
      webPreferences: { preload, backgroundThrottling: false },
    });
    const web = win.webContents;
    web.on("console-message", ({ level, message, sourceId, lineNumber }) => {
      if (level === "error") console.error(message, sourceId, lineNumber);
    });
    web.on("render-process-gone", (_event, details) => console.error("Renderer exited", details));
    web.on("did-fail-load", (_event, code, description) =>
      console.error("Load failed", code, description),
    );
    const rendered = (expression) => web.executeJavaScript(expression, true);
    async function wait(expression, description) {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (await rendered(expression)) return;
        await pause(25);
      }
      throw Error(
        `Missing ${description}: ${await rendered("location.hash + ' ' + document.body.innerText.slice(0, 500)")}`,
      );
    }
    async function click(selector) {
      const element = `document.querySelector(${JSON.stringify(selector)})`;
      await wait(`${element}?.getClientRects().length`, selector);
      await rendered(`${element}.click()`);
    }
    async function pressEscape() {
      for (const type of ["keyDown", "keyUp"]) {
        await web.debugger.sendCommand("Input.dispatchKeyEvent", {
          type,
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
        });
      }
    }
    async function select(id) {
      await click(`.settings-directory [data-section="${id}"]`);
      await wait(`!document.querySelector('.settings-topic[data-topic="${id}"]').hidden`, id);
    }
    async function checkDirectorySlide() {
      // Sample the composited pixels: computed color alone can't detect a missing blend backdrop.
      await web.debugger.sendCommand("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
      });
      await wait(
        "getComputedStyle(document.querySelector('[data-modal-variant=settings]')).opacity === '1'",
        "open dialog",
      );
      await web.debugger.sendCommand("Animation.setPlaybackRate", { playbackRate: 0 });
      try {
        await select("computer");
        const clip = await rendered(`(() => {
        const nav = document.querySelector('.settings-directory');
        if (!nav.hasAttribute('data-sliding')) throw Error("Expected a settings navigation animation");
        for (const animation of nav.getAnimations({ subtree: true })) animation.currentTime = 80;
        const { x, y, width, height } = nav.querySelector('[data-section=about] span').getBoundingClientRect();
        return { x, y, width, height, scale: 1 };
      })()`);
        const { data } = await web.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
          clip,
        });
        const pixels = nativeImage.createFromBuffer(Buffer.from(data, "base64")).toBitmap();
        const darkPixels = pixels.filter((channel, index) => index % 4 === 1 && channel < 80);
        assert.ok(darkPixels.length > 20, "uncovered settings label stays dark during the slide");
      } finally {
        await web.debugger.sendCommand("Animation.setPlaybackRate", { playbackRate: 1 });
        await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
      }
    }
    async function selectNarrow(label) {
      await click(".settings-category-trigger");
      await wait(
        `document.querySelector('.settings-category-trigger[aria-expanded=true]')
      && document.querySelector('[role=listbox] [role=option]')`,
        "narrow category menu",
      );
      if (label === "通用") await snapshot("settings-narrow");
      await rendered(
        `[...document.querySelectorAll('[role=option]')].find(item => item.offsetWidth && item.innerText.trim() === '${label}').click()`,
      );
      await wait(
        "document.querySelector('.settings-category-trigger[aria-expanded=false]')",
        "category menu closed",
      );
    }
    async function checkPermissions() {
      await wait(
        `document.querySelector('[data-permission=accessibility][data-state=false]')?.offsetWidth
      && document.querySelector('[data-permission=screenRecording][data-state=true]')?.offsetWidth`,
        "permission status",
      );
      const rows =
        await rendered(`Array.from(document.querySelectorAll('#settings-computer-use .settings-list-row'), row => {
      const copy = row.querySelector('.settings-list-copy').getBoundingClientRect();
      const status = row.querySelector('[data-permission]').getBoundingClientRect();
      const button = row.querySelector('button').getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      return { width: bounds.width, copy: copy.width, leftGap: copy.left - bounds.left,
        rightGap: bounds.right - button.right, statusGap: button.left - status.right };
    })`);
      assert.equal(rows.length, 2);
      for (const row of rows) {
        assert.ok(row.copy >= row.width / 2 && Math.abs(row.leftGap) < 1, JSON.stringify(row));
        assert.ok(Math.abs(row.rightGap) < 1 && row.statusGap >= 8, JSON.stringify(row));
      }
    }
    async function checkCompanion() {
      await wait(
        "document.querySelector('#companion-choice .chat-pill--model')?.offsetWidth",
        "configured companion pickers",
      );
      const gaps = await rendered(`(() => {
      const row = document.querySelector('#settings-companion');
      const bounds = row.getBoundingClientRect();
      const agent = row.querySelector('#companion-choice button.field-input').getBoundingClientRect();
      const model = row.querySelector('.chat-pill--model').getBoundingClientRect();
      return [agent.left - bounds.left, bounds.right - model.right];
    })()`);
      assert.ok(
        gaps.every((gap) => Math.abs(gap) < 1),
        JSON.stringify(gaps),
      );
    }
    async function snapshot(name) {
      if (!output) return;
      await wait(
        `!document.querySelector('[data-modal-variant=settings]')?.hasAttribute('data-starting-style')
      && !document.querySelector('.settings-directory')?.hasAttribute('data-sliding')`,
        "settled settings motion",
      );
      await wait(
        `!document.querySelector('.settings-topic:not([hidden])')?.getAnimations().some(a => a.playState === 'running')`,
        "settled pane",
      );
      await rendered(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      );
      const { data } = await web.debugger.sendCommand("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(output, name + ".png"), Buffer.from(data, "base64"));
    }
    web.debugger.attach("1.3");
    try {
      await win.loadURL(origin + "/#/chat");
      await wait("document.querySelector('.chat-shell')", "normal chat behind settings");
      await rendered("window.originalChat = document.querySelector('.chat-shell')");
      await click('a[href="#/settings"]');
      await wait("document.querySelector('[data-modal-variant=settings]')", "settings dialog");
      await wait(
        "document.querySelector('#settings-appearance [role=combobox]:not(:disabled)')",
        "real language control",
      );
      assert.equal(
        await rendered(
          "originalChat === document.querySelector('.chat-shell') && originalChat.getClientRects().length > 0",
        ),
        true,
      );
      assert.equal(await rendered("document.querySelector('.settings-service-jump')"), null);
      assert.equal(
        await rendered("document.querySelector('#settings-workspace-title').textContent"),
        "通用",
      );
      await snapshot("settings-general");

      await checkDirectorySlide();
      await checkPermissions();
      await snapshot("settings-computer");

      await select("data");
      await click("#settings-storage button");
      await wait(
        "document.querySelector('.settings-manage-modal')?.textContent.includes('4 KiB')",
        "storage read",
      );
      await click(".settings-manage-modal li button");
      assert.equal(opened, "workspaces");
      await pressEscape();
      await wait(
        "!document.querySelector('.settings-manage-modal') && !document.querySelector('[data-topic=data]').hidden",
        "Escape returns from detail",
      );
      assert.equal(
        await rendered("document.activeElement.closest('#settings-storage')?.id"),
        "settings-storage",
      );

      await select("connections");
      assert.equal(
        await rendered("document.querySelector('#settings-workspace-title').textContent"),
        "连接",
      );
      const updateButtons = "#settings-conn .settings-cli-update:enabled";
      const failures = "#settings-conn .settings-backend-notice.status-error";
      await wait(
        `document.querySelectorAll('${updateButtons}').length === 2`,
        "backend updates available",
      );
      assert.equal(
        await rendered(`document.querySelectorAll('${failures}').length`),
        0,
        "old failures stay hidden",
      );
      await snapshot("settings-connections");
      await click('[data-backend="hermes"] .settings-cli-update');
      await wait(
        `document.querySelector('[data-backend=hermes] .settings-backend-notice')?.textContent.includes('更新失败')`,
        "immediate failure",
      );
      await click('[data-backend="openclaw"] .settings-cli-update');
      await wait(
        `document.querySelector('[data-backend=openclaw] .settings-cli-update[aria-busy=true]')`,
        "update in progress",
      );
      await wait(`document.querySelectorAll('${failures}').length === 2`, "polled failure");
      await snapshot("settings-update-failed");
      await pressEscape();
      await wait(
        "location.hash === '#/chat' && !document.querySelector('[data-modal-variant=settings]')",
        "close after failure",
      );
      await click('a[href="#/settings"]');
      await select("connections");
      await wait(
        `document.querySelectorAll('${updateButtons}').length === 2`,
        "retry buttons after reopen",
      );
      assert.equal(
        await rendered(`document.querySelectorAll('${failures}').length`),
        0,
        "closing clears update failures",
      );
      await snapshot("settings-updates-reopened");
      await select("about");
      await click("#settings-app-update .settings-app-update-actions button");
      assert.equal(checked, 1);
      await snapshot("settings-about");
      await pressEscape();
      await wait(
        "location.hash === '#/chat' && !document.querySelector('[data-modal-variant=settings]')",
        "Escape restores prior route",
      );
      assert.equal(await rendered("originalChat === document.querySelector('.chat-shell')"), true);

      web.send("fixture:navigate", "/settings?section=companion");
      await wait(
        "document.querySelector('[data-topic=companion]:not([hidden]) #settings-companion')",
        "native companion deep link",
      );
      await checkCompanion();
      await snapshot("settings-companion");
      await pressEscape();
      await wait("location.hash === '#/chat'", "native settings returns to chat");

      win.setContentSize(480, 740);
      await win.loadURL(origin + "/?cold=1#/settings#settings-app-update");
      await wait(
        "document.querySelector('[data-topic=about]:not([hidden]) #settings-app-update')",
        "direct update link",
      );
      assert.equal(await rendered("!!document.querySelector('.chat-shell')"), false);
      await selectNarrow("通用");
      await wait(
        "document.querySelector('[data-topic=general]:not([hidden]) #settings-appearance')",
        "narrow category selection",
      );
      assert.ok(
        await rendered(`['#settings-app-icon', '#settings-desktop-printer'].every(id => {
      const row = document.querySelector(id);
      return row.querySelector('.settings-list-copy').offsetWidth >= row.offsetWidth / 2;
    })`),
        "narrow preference labels use the available space",
      );
      assert.equal(
        await rendered(
          "document.querySelector('.settings-workspace-pane').scrollWidth <= document.querySelector('.settings-workspace-pane').clientWidth + 1",
        ),
        true,
      );
      for (const [label, check, name] of [
        ["电脑操作", checkPermissions, "computer"],
        ["陪伴模式", checkCompanion, "companion"],
      ]) {
        await selectNarrow(label);
        await check();
        await snapshot("settings-narrow-" + name);
      }
      assert.ok(requests.includes("/__api/config") && requests.includes("/__api/shoggoth/status"));
      console.log(
        "PASS production settings workspace: modal, retained chat, storage and return focus, native and update links, updater, wide and narrow permission rows and companion pickers",
      );
    } finally {
      win.destroy();
    }
  })
  .then(
    () => {
      app.exit(0);
    },
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
app.on("quit", () => {
  server.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});
