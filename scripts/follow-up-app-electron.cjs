"use strict";

// npm run build:manage first. Use the built management app, preload, loopback
// proxy and a real temporary Service. No account, provider or merchant access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  // --panel-benchmark [built checkout] runs the same measurement on both builds.
  const benchmark = process.argv[2] === "--panel-benchmark";
  const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sg-fu-app-"));
  try {
    const result = require("node:child_process").spawnSync(
      require("electron"),
      [
        __filename,
        "--fixture",
        root,
        ...(benchmark
          ? ["--panel-benchmark", path.resolve(process.argv[3] || path.join(__dirname, ".."))]
          : process.argv[2]
            ? [path.resolve(process.argv[2])]
            : []),
      ],
      {
        env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, NO_PROXY: "127.0.0.1,localhost" },
        stdio: "inherit",
        timeout: benchmark ? 200_000 : 100_000,
      },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0, "Electron exited with " + (result.signal || result.status));
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
} else {
  const [root, screenshot, checkout] = process.argv.slice(process.argv.indexOf("--fixture") + 1);
  assert.ok(root?.startsWith("/private/tmp/sg-fu-app-") && root === process.env.HOME);
  run(root, screenshot, checkout).then(
    () => require("electron").app.exit(0),
    (error) => {
      console.error(error);
      require("electron").app.exit(1);
    },
  );
}

async function wait(check, label) {
  const deadline = Date.now() + 10_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(40);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + label);
}

async function run(root, screenshot, checkout) {
  const benchmark = screenshot === "--panel-benchmark";
  const load = require("node:module").createRequire(
    path.join(benchmark ? checkout : path.join(__dirname, ".."), "package.json"),
  );
  const { app, BrowserWindow, ipcMain } = require("electron");
  const { startOfferFixture } = load("./scripts/follow-up-rest-smoke.cjs");
  const { finishTurn } = load("./scripts/fixtures/follow-up-chat.cjs");
  const { DEFAULT_AGENT_PROFILE_ID } = load("./app/agent-service/product-store");
  const { createConfigStore } = load("./app/core/config-store");
  app.setPath("userData", path.join(root, "user"));
  app.setPath("sessionData", path.join(root, "sessions"));
  app.on("window-all-closed", () => {});
  app.disableHardwareAcceleration();
  await app.whenReady();
  const configStore = createConfigStore(path.join(root, "config.json"), {
    defaultGatewayUrl: "ws://127.0.0.1:1",
  });
  const config = configStore.write({
    locale: "zh-CN",
    setupCompletedAt: Date.now(),
    disabledBackends: ["openclaw", "hermes"],
  });
  // Serve the featured catalog locally. Once navigation is complete, issue
  // four deliberately slow reads over real Service sockets. They should
  // drain on stop without exhausting the renderer HTTP connection pool.
  const { McpRegistryClient } = load("./app/agent-service/mcp-registry-client");
  let started = 0,
    canceled = 0;
  const pending = [];
  const mcpRegistryClient = new McpRegistryClient({
    fetch: async (url, { signal }) => {
      if (!new URL(url).searchParams.get("search")?.startsWith("shutdown-test-"))
        return new Response(JSON.stringify({ servers: [], metadata: {} }));
      started++;
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            canceled++;
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
  });
  const { fixture, reads, sourceQuote, create } = await startOfferFixture({
    tempDir: "/private/tmp",
    configStore,
    mcpRegistryClient,
  });
  let win;
  try {
    const { service, backend } = fixture;
    const provider = service.productStore.putModelProvider({
      id: "fixture-follow-up",
      kind: "custom-responses",
      name: "本地测试",
      baseUrl: "http://127.0.0.1:1/v1",
      model: "gpt-4.1",
      models: ["gpt-4.1"],
      credentialRef: null,
      headers: null,
      awsRegion: null,
      awsProfile: null,
      validationStatus: "protocol_valid",
    });
    const profile = service.productStore.putAgentProfile({
      ...service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID),
      providerRef: provider.id,
      defaultModel: provider.model,
    });
    if (!benchmark) {
      service.productStore.putModelProvider({
        id: "fixture-alternate",
        kind: "custom-responses",
        name: "备用来源",
        baseUrl: "http://127.0.0.1:2/v1",
        model: "gpt-4.1-mini",
        models: ["gpt-4.1-mini", "o4-mini"],
        credentialRef: null,
        headers: null,
        awsRegion: null,
        awsProfile: null,
        validationStatus: "protocol_valid",
      });
      service.conditionWatchService.resolveReview = (id, choice) =>
        service.workRunCoordinator.resolveConditionWatchReview(id, choice);
    }
    const workspace = path.join(fixture.root, "workspace");
    fs.mkdirSync(workspace, { mode: 0o700 });
    const key = await backend.createSession(profile.agentId, { workspace });
    const { selection } = await backend.getSessionRuntimeModels(profile.agentId, key);
    assert.ok(selection.bindingId && selection.model);
    ipcMain.on("openclaw:get-config", (event) => {
      event.returnValue = config;
    });
    ipcMain.handle("shoggoth:app-update:get-state", () => null);
    ipcMain.handle("shoggoth:telemetry:get-settings", () => ({ enabled: false, detailed: false }));
    ipcMain.handle("openclaw:notify", () => false);
    ipcMain.handle("shoggoth:desktop-inspiration:preferences", () => ({
      accelerator: "",
      registered: false,
    }));
    for (const tool of ["browser", "computer"]) {
      ipcMain.handle("shoggoth:" + tool + ":state", () => ({
        ok: false,
        error: { code: "DESKTOP_BRIDGE_REQUIRED", message: "隔离环境未连接桌面设备" },
      }));
    }
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 910,
      webPreferences: {
        preload: load.resolve("./app/preload.js"),
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
        partition: "follow-up-app",
      },
    });
    const web = win.webContents;
    const js = (code) => web.executeJavaScript(code);
    const ready = (expr, label) => wait(() => js(expr), label);
    const requests = [];
    web.setWindowOpenHandler(() => ({ action: "deny" }));
    web.session.webRequest.onBeforeRequest(({ url }, done) => {
      const target = new URL(url);
      const local =
        target.host === new URL(fixture.url).host && ["http:", "ws:"].includes(target.protocol);
      if (local && target.pathname === "/__api/follow-ups") requests.push(url);
      done({ cancel: !local && !["blob:", "data:"].includes(target.protocol) });
    });
    await win.loadURL(fixture.url);
    const sessions = [
      {
        key,
        agentId: profile.agentId,
        agentName: profile.name,
        backendId: backend.id,
        updatedAt: Date.now(),
        kind: "direct",
      },
    ];
    await js(
      "localStorage.setItem('shoggoth.chat.sessions.v1'," +
        JSON.stringify(JSON.stringify(sessions)) +
        ");" +
        "localStorage.setItem('shoggoth.chat.immersive.v1','0');" +
        "localStorage.setItem('shoggoth.chat.lastActive.v1'," +
        JSON.stringify(key) +
        ");" +
        "location.hash=" +
        JSON.stringify("/chat?backend=shoggoth&session=" + encodeURIComponent(key)),
    );
    const loaded = require("node:events").once(web, "did-finish-load");
    web.reload();
    await loaded;
    await ready(
      "document.querySelector('.chat-thread')?.dataset.historyLoaded === 'true' && document.body.innerText.includes(" +
        JSON.stringify(selection.model) +
        ")",
      "native chat history and model",
    );
    await js(
      "(() => { const field = document.querySelector('textarea.chat-composer__input'); field.focus();" +
        "Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field," +
        JSON.stringify(sourceQuote) +
        ");" +
        "field.dispatchEvent(new Event('input',{bubbles:true})); })()",
    );
    const send = "document.querySelector('[data-send-entry=composerButton]:enabled')";
    await ready("!!" + send, "send button");
    await js(send + ".click()");
    const run = await wait(
      () =>
        service.workDispatcher
          .listRuns()
          .find((item) => item.source === "chat" && item.status === "running"),
      "renderer chat run",
    );
    assert.equal("agent:" + profile.agentId + ":" + run.sourceId, key);
    const { watch } = await finishTurn(fixture, profile, run, create);
    await ready(
      "document.querySelector('.chat-thread')?.innerText.includes('已启用跟进。')",
      "assistant reply",
    );
    await wait(() => reads.length >= 2, "first scheduled observation");
    assert.deepEqual(reads, [true, false]);
    if (benchmark) {
      return await require("./tracking-panel-benchmark.cjs")({
        web,
        ready,
        requests,
        watch,
        profile,
        service,
        load,
        checkout,
      });
    }
    const card =
      "document.querySelector(" + JSON.stringify('[data-tracking-card="' + watch.id + '"]') + ")";
    await ready("!!" + card, "task card bound to the real chat run");
    const trigger = await js(card + ".querySelector('[data-tracking-trigger]')?.innerText");
    assert.match(trigger, /不高于\s*CNY\s*500\.00/u);
    assert.match(trigger, /每\s*5\s*分钟/u);
    assert.equal(await js("document.querySelectorAll('[data-tracking-card]').length"), 1);
    // The task card can refresh while a screenshot is being captured. Only
    // the panel queries every conversation for the active Agent.
    const panelQueries = () =>
      requests.map((url) => new URL(url).searchParams).filter((q) => !q.has("sessionKey"));
    if (screenshot) {
      await delay(200);
      fs.writeFileSync(screenshot + ".task.png", (await web.capturePage()).toPNG(), {
        mode: 0o600,
      });
    }
    await js("document.querySelector('.chat-header__tools button[title=定时任务]').click()");
    await ready(
      "document.querySelector('[role=tab][value=cron]')?.getAttribute('aria-selected') === 'true'",
      "default Cron tab",
    );
    assert.equal(panelQueries().length, 0, "the default Cron tab must not read the tracking panel");
    assert.ok(
      requests.length &&
        requests.every((url) => {
          const q = new URL(url).searchParams;
          return q.get("agentId") === profile.agentId && q.get("sessionKey") === key;
        }),
      "card refreshes must remain in the original chat",
    );
    await js("document.querySelector('[role=tab][value=follow-ups]').click()");
    const row =
      "document.querySelector(" +
      JSON.stringify('[role=tabpanel]:not([hidden]) button[data-follow-up-id="' + watch.id + '"]') +
      ")";
    await ready("!!" + row, "scoped follow-up item");
    assert.deepEqual(
      panelQueries().map((q) => q.get("agentId")),
      [profile.agentId],
    );
    await js(row + ".click()");
    await ready(
      "document.querySelector('[role=dialog]')?.innerText.includes('615.00')",
      "actual price in detail",
    );
    if (screenshot) {
      await delay(350);
      fs.writeFileSync(screenshot, (await web.capturePage()).toPNG(), { mode: 0o600 });
    }
    console.log(
      "PASS renderer → chat → MCP → observation → original chat → default Cron → follow-up detail",
    );
    const selector = "document.querySelector('[data-follow-up-model] [aria-haspopup=listbox]')";
    const choice = "document.querySelector('[role=dialog] [role=option][title=\"gpt-4.1-mini\"]')";
    const save =
      "Array.from(document.querySelectorAll('[role=dialog] footer button')).find(b => b.innerText === '保存')";
    const store = service.conditionWatchStore;
    const prior = store.get(watch.id);
    await ready(selector + "?.innerText.includes('gpt-4.1')", "inherited task model");
    await js(selector + ".click()");
    await ready("!!" + choice, "other configured model");
    if (screenshot) {
      await delay(300);
      fs.writeFileSync(screenshot + ".models.png", (await web.capturePage()).toPNG(), {
        mode: 0o600,
      });
    }
    await js(choice + ".click()");
    await ready("!!" + save, "pending task model");
    assert.equal(store.get(watch.id).revision, prior.revision);
    await js(save + ".click()");
    await wait(() => store.get(watch.id).revision > prior.revision, "model write via REST");
    const changed = store.get(watch.id);
    assert.deepEqual(changed.modelSelection, {
      model: "gpt-4.1-mini",
      bindingId: selection.bindingId,
      modelProviderRef: "fixture-alternate",
    });
    assert.equal(
      service.conditionWatchService.resolveReview(profile.id, changed.modelSelection).model,
      "gpt-4.1-mini",
    );
    for (const key of ["definition", "epoch", "version", "binding", "checkpoint", "nextDueAt"])
      assert.deepEqual(changed[key], prior[key], key);
    assert.equal(service.productStore.getAgentProfile(profile.id).defaultModel, provider.model);
    assert.equal(service.productStore.getAgentProfile(profile.id).providerRef, provider.id);
    await ready(
      selector + "?.innerText.includes('gpt-4.1-mini') && !(" + save + ")",
      "saved task model",
    );
    if (screenshot) {
      await delay(350);
      fs.writeFileSync(screenshot + ".saved.png", (await web.capturePage()).toPNG(), {
        mode: 0o600,
      });
    }
    console.log(
      "PASS follow-up model stored with provider and binding, price history and agent default retained",
    );
    await js(
      "Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.innerText === '回到原对话').click()",
    );
    await ready(
      "!document.querySelector('[role=dialog]') && !!document.querySelector('.chat-thread')",
      "open original chat",
    );
    const visiblePage =
      "Array.from(document.querySelectorAll('main.content > *')).find(n => n.getClientRects().length" +
      " && !n.classList.contains('page-loading') && n.innerText.trim().length > 2)";
    const headings = {
      dashboard: "总览",
      inspirations: "灵感便签",
      cron: "定时任务",
      tasks: "Kanban",
      agents: "AI 助理",
      token: "Token 用量",
      connectors: "连接器",
      models: "模型",
      settings: "设置",
    };
    for (const [route, heading] of Object.entries(headings)) {
      // React may retain the previous page while the new route chunk loads.
      await js("window.previousPage = " + visiblePage + "; location.hash = '#/" + route + "'");
      const page = await ready(
        "location.hash.startsWith('#/" +
          route +
          "') && !window.previousPage?.isConnected && " +
          visiblePage +
          "?.innerText",
        route,
      );
      assert.equal(page.trim().split("\n")[0].trim(), heading);
      assert.doesNotMatch(page, /页面加载失败|无法加载此页面|Something went wrong/);
      console.log("PASS", route, page.slice(0, 24).replace(/\s+/g, " "));
    }
    await js("delete window.previousPage; location.hash = '#/chat'");
    await ready(
      "document.querySelector('.chat-thread')?.getClientRects().length && " +
        "document.querySelector('.chat-thread').innerText.includes('已启用跟进。')",
      "return to chat",
    );
    assert.equal(
      service.workDispatcher.listRuns().filter((item) => item.source === "chat").length,
      1,
    );
    console.log("PASS returned to original reply without repeating the turn");
    for (let i = 0; i < 4; i++) {
      pending.push(
        fixture.ipc("connector.mcp.registry.list", { search: "shutdown-test-" + i }).then(
          () => "unexpected result",
          (error) => error.code,
        ),
      );
    }
    await wait(() => started === pending.length, "registry reads admitted");
  } catch (error) {
    if (win && !win.isDestroyed())
      console.error(await win.webContents.executeJavaScript("document.body.innerText.slice(-800)"));
    throw error;
  } finally {
    win?.destroy();
    await fixture.close();
  }
  assert.equal(started, 4);
  assert.deepEqual(await Promise.all(pending), Array(4).fill("MCP_REGISTRY_UNAVAILABLE"));
  assert.equal(canceled, started, "shutdown canceled every pending registry read");
  console.log("PASS stopped cleanly with", canceled, "pending registry reads");
}
