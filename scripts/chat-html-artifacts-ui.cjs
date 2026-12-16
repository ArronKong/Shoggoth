"use strict";

// Real packaged ChatPage and HTTP policies, with an isolated OpenClaw transcript.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { _electron } = require("playwright");
const { startStaticServer } = require("../app/static-server");

async function cardGeometry(card) {
  // Use the same hover state in both Electron windows, including after resize.
  await card.locator(":scope > button").hover();
  return card.evaluate((el) => {
    const preview = el.firstElementChild,
      footer = el.querySelector(":scope > button");
    const css = getComputedStyle(el),
      thumbnail = getComputedStyle(preview);
    return {
      width: el.offsetWidth,
      height: el.offsetHeight,
      previewHeight: preview.offsetHeight,
      footerHeight: footer.offsetHeight,
      ratio: thumbnail.aspectRatio,
      padding: css.padding,
      shadow: css.boxShadow,
      radius: css.borderRadius,
      surface: css.backgroundColor,
    };
  });
}

async function readerGeometry(panel) {
  return panel.evaluate(async (el) => {
    while (el.hasAttribute("data-starting-style")) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    el.getBoundingClientRect();
    await Promise.all(el.getAnimations().map((a) => a.finished));
    const { x, y, width, height } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      x,
      y,
      width,
      height,
      radius: style.borderRadius,
      background: style.backgroundColor,
      shadow: style.boxShadow,
    };
  });
}

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "chat-html-preview-"));
  const output = process.argv[2];
  const sessionKey = "agent:main:main";
  const agent = { id: "main", backendId: "openclaw", name: "虾长老" };
  const session = {
    key: sessionKey,
    kind: "direct",
    sessionId: "main",
    backendId: agent.backendId,
    agentId: agent.id,
    agentName: agent.name,
    updatedAt: Date.now(),
  };
  const cards = [
    ["A", "湖边散步", "走白堤，沿途看湖。", "断桥 → 白堤 → 平湖秋月 → 孤山"],
    ["B", "老街漫游", "逛老街，沿路吃点心。", "鼓楼 → 河坊街 → 南宋御街"],
  ].map(
    ([id, name, description, route]) =>
      "<article><h3>" +
      id +
      " · " +
      name +
      "</h3><p>" +
      description +
      "</p><details><summary>展开路线</summary><p>" +
      route +
      "</p></details>" +
      "<button onclick=\"window.sendPrompt('按方案 " +
      id +
      " 继续')\">按方案 " +
      id +
      " 继续</button></article>",
  );
  const html =
    '<!doctype html><html lang="zh-CN"><head><style>*{box-sizing:border-box}body{padding:16px}' +
    "h2,h3,p{margin:0 0 8px}article{border:1px solid var(--border);border-radius:10px;padding:12px;margin-top:8px}" +
    "button{margin-top:8px;padding:5px 12px;color:var(--accent);background:var(--surface);border:0;border-radius:6px}" +
    "</style></head><body><h2>杭州半日游</h2>" +
    cards.join("") +
    "</body></html>";
  const fence = String.fromCharCode(96).repeat(3);
  const fencedCard = fence + "html\n" + html + "\n" + fence;
  const intro = "杭州半日游有两条路线，你可以展开看看，再选一个继续。";
  const history = [
    {
      id: "route-demo",
      role: "assistant",
      timestamp: Date.now(),
      content: [{ type: "text", text: intro + "\n\n" + fencedCard }],
    },
  ];
  const attachmentId = "artifact_managed_media_11fcb0a9-9944-4bec-afda-99db487647c3";
  const attachedHtml =
    html.replace("杭州半日游", "AI 今日简报") + "<!--" + "x".repeat(41000) + "-->";
  const sends = [];
  const server = await startStaticServer(0, { homeDir: temp, userDataRoot: temp });
  let desktop, reportServer;
  try {
    const host = path.join(temp, "host.cjs");
    fs.writeFileSync(
      host,
      'const { app, BrowserWindow } = require("electron");' +
        'app.setPath("userData", ' +
        JSON.stringify(path.join(temp, "profile")) +
        ");" +
        "app.whenReady().then(() => { const win = new BrowserWindow({width:1180,height:850,webPreferences:{sandbox:true}});" +
        'win.loadURL("about:blank"); win.focus(); });',
    );
    desktop = await _electron.launch({ executablePath: require("electron"), args: [host] });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(10_000);
    const origin = new URL(server.url).origin;
    const methods = [];
    page.on("pageerror", (e) => console.error("renderer:", e.message));
    await page.addInitScript(
      ({ agentSession, origin }) => {
        if (parent !== window || location.origin !== origin) return;
        localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify([agentSession]));
        localStorage.setItem("shoggoth.chat.lastActive.v1", agentSession.key);
      },
      { agentSession: session, origin },
    );
    await page.route(origin + "/__api/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const json = {
        "/__api/agents/main/chat-html-attachment": { html: attachedHtml },
        "/__api/config": {
          config: { setupCompletedAt: 1, theme: "light", locale: "zh-CN", disabledBackends: [] },
        },
        "/__api/status": {
          backends: [{ id: agent.backendId, connected: true, info: { readyAgentIds: ["main"] } }],
        },
        "/__api/agents": { agents: [agent] },
        "/__api/chat/cache-scope": { backendId: agent.backendId, cacheScope: "isolated-chat-html" },
        "/__api/models": { models: [] },
        "/__api/chat/capabilities": { attachments: {}, slash: false, maxPromptBytes: 61440 },
        "/__api/backends": {
          backends: [{ id: agent.backendId, surfaces: { chat: true, agents: true } }],
        },
        "/__api/chat/secrets/prepare": {
          text: route.request().postDataJSON()?.text,
          version: 1,
          references: [],
        },
      }[pathname] || { ok: true, items: [], approvals: [] };
      await route.fulfill({ json });
    });
    await page.routeWebSocket(origin.replace(/^http/, "ws") + "/__chatws", (socket) => {
      const send = (frame) => socket.send(JSON.stringify(frame));
      send({
        type: "event",
        event: "gateway.ready",
        payload: {
          protocol: 4,
          features: { methods: [], events: [], capabilities: [] },
          policy: { maxPayload: 64000, maxBufferedBytes: 64000 },
        },
      });
      socket.onMessage((raw) => {
        const { method, params, id } = JSON.parse(raw);
        methods.push(method);
        let payload = {};
        if (method === "agents.list") payload = { agents: [agent] };
        if (method === "sessions.list") payload = { sessions: [session], hasMore: false };
        if (method === "chat.history")
          payload = { messages: history, hasMore: false, nextCursor: null, sourceId: sessionKey };
        if (method === "models.list") payload = { models: [] };
        if (method === "chat.send") {
          sends.push([params.sessionKey, params.message]);
          history.push({
            id: "selection",
            role: "user",
            timestamp: Date.now(),
            content: [{ type: "text", text: params.message }],
          });
          payload = { status: "started", runId: params.idempotencyKey };
        }
        send({ type: "res", id, ok: true, payload });
      });
    });
    const shell = await page.goto(origin + "/#/chat?session=" + sessionKey + "&backend=openclaw");
    assert.match(shell.headers()["content-security-policy"], /script-src 'self';/);
    const frame = page.frameLocator("iframe.chat-html-frame");
    const frameEl = page.locator("iframe.chat-html-frame");
    const choices = frame.getByRole("button");
    try {
      await choices.last().waitFor();
    } catch (error) {
      console.error("Chat fixture", methods, (await page.locator("body").innerText()).slice(-1200));
      throw error;
    }
    const stack = page.locator(".chat-group__stack").filter({ has: frameEl });
    const prose = stack.locator(".chat-bubble");
    assert.equal(await prose.innerText(), intro);
    const card = stack.locator(".chat-html-standalone");
    assert.equal(await card.evaluate((node) => node.closest(".chat-bubble") === null), true);
    const textBox = await prose.boundingBox(),
      cardBox = await card.boundingBox();
    assert.ok(cardBox.y >= textBox.y + textBox.height);
    const dimensions = new Map();
    for (const width of [760, 1180]) {
      await page.setViewportSize({ width, height: 850 });
      await page.mouse.move(0, 0);
      dimensions.set(width, await cardGeometry(card));
    }
    const caption = card.getByRole("button", { name: "展开页面 杭州半日游" });
    await caption.waitFor();
    assert.equal(await card.locator(".chat-html-bar, .chat-html-toggle").count(), 0);
    if (output) {
      fs.mkdirSync(output, { recursive: true });
      await stack.screenshot({ path: path.join(output, "HTML卡片-报告样式.png"), scale: "css" });
    }
    // The whole thumbnail opens the reader, including a click over a painted button.
    const thumb = await card.locator(":scope > div").first().boundingBox();
    await page.mouse.click(thumb.x + thumb.width / 2, thumb.y + 40);
    const dialog = page.getByRole("dialog");
    const reader = dialog.frameLocator("iframe");
    await reader.getByRole("button").first().waitFor();
    const readerSize = await readerGeometry(dialog);
    assert.equal(await card.evaluate((el) => el.offsetHeight), dimensions.get(1180).height);
    assert.deepEqual(sends, []);
    const detail = reader.locator("summary").first();
    await detail.click();
    assert.ok(await detail.evaluate((node) => node.parentElement.open));
    const readerBox = await dialog.locator("iframe").boundingBox();
    await reader.locator("body").evaluate((el) => {
      const block = document.createElement("div");
      block.style.height = "3000px";
      el.append(block);
    });
    assert.equal((await dialog.locator("iframe").boundingBox()).height, readerBox.height);
    assert.ok(await reader.locator("body").evaluate((el) => el.scrollHeight > innerHeight));
    await reader.locator("body").evaluate((el) => el.lastElementChild.remove());
    await dialog.getByRole("button", { name: "固定到导航栏" }).click();
    await dialog.getByRole("button", { name: "取消固定", pressed: true }).waitFor();
    if (output) await page.screenshot({ path: path.join(output, "HTML卡片-阅读窗口.png") });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached" });
    const shortcut = page.locator(".nav-pinned a[data-pin-id^='html:']");
    await shortcut.click();
    const pinned = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "杭州半日游" }) });
    await pinned.frameLocator("iframe").getByRole("button").last().waitFor();
    await page.reload();
    await pinned.frameLocator("iframe").getByRole("button").last().waitFor();
    if (output) await page.screenshot({ path: path.join(output, "HTML卡片-导航固定页.png") });
    await pinned.getByRole("button", { name: "取消固定" }).click();
    await shortcut.waitFor({ state: "detached" });
    await pinned.frameLocator("iframe").getByRole("button").first().click();
    await page.waitForFunction(
      () =>
        document.querySelector("textarea")?.value === "按方案 A 继续" ||
        Array.from(document.querySelectorAll("textarea")).some(
          (el) => el.value === "按方案 A 继续",
        ),
    );
    assert.deepEqual(sends, [], "a pinned action returns its draft to the source chat");
    await caption.click();
    await reader.getByRole("button").last().waitFor();
    await readerGeometry(dialog);
    await reader.getByRole("button").last().click();
    try {
      await page.locator(".is-user .chat-bubble").filter({ hasText: "按方案 B 继续" }).waitFor();
    } catch (error) {
      console.error(
        "reader send",
        sends,
        await page.evaluate(() => ({
          dialogOpen: !!document.querySelector('[role="dialog"]'),
          focused: document.activeElement?.tagName,
          active: localStorage.getItem("shoggoth.chat.lastActive.v1"),
          draft: document.querySelector("textarea")?.value,
        })),
      );
      throw error;
    }
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(sends, [[sessionKey, "按方案 B 继续"]]);
    history.splice(1);
    history[0].content = [
      { type: "text", text: fencedCard },
      {
        type: "attachment",
        attachment: {
          kind: "document",
          artifactId: attachmentId,
          mimeType: "text/html",
          label: "ai-news.html",
          sizeBytes: Buffer.byteLength(attachedHtml),
        },
      },
    ];
    for (const immersive of ["0", "1"]) {
      await page.evaluate(
        (mode) => localStorage.setItem("shoggoth.chat.immersive.v1", mode),
        immersive,
      );
      await page.reload();
      const surface = page
        .locator(immersive === "1" ? '[data-testid="immersive-chat"]' : ".chat-thread")
        .first();
      const standalone = surface.locator(".chat-html-standalone");
      await standalone.nth(1).frameLocator("iframe").getByRole("button").last().waitFor();
      assert.equal(await standalone.count(), 2);
      await standalone.nth(1).getByRole("button", { name: "展开页面 AI 今日简报" }).click();
      const attachmentReader = page.getByRole("dialog", { name: "AI 今日简报" });
      await attachmentReader
        .frameLocator("iframe")
        .getByRole("heading", { name: "AI 今日简报" })
        .waitFor();
      await attachmentReader.getByRole("button", { name: "关闭" }).click();
      await attachmentReader.waitFor({ state: "detached" });
      const row = surface
        .locator(immersive === "1" ? "[data-immersive-message]" : ".chat-group__stack")
        .filter({ has: page.locator(".chat-html-standalone") });
      assert.equal(await row.count(), 1);
      assert.equal(
        await row.locator(immersive === "1" ? "[data-glass-panel]" : ".chat-bubble").count(),
        0,
        "HTML alone must not create a text bubble",
      );
    }
    reportServer = spawn(process.execPath, [path.join(__dirname, "page-preview-server.cjs")], {
      env: {
        ...process.env,
        SHOGGOTH_PAGE_PREVIEW_PORT: "0",
        SHOGGOTH_PAGE_PREVIEW_ID: "shoggoth-runtime-report",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const lines = createInterface({ input: reportServer.stdout });
    const [ready] = await once(lines, "line", { signal: AbortSignal.timeout(30_000) });
    await page.goto(ready.match(/http:\/\/127\.0\.0\.1:\d+\/\S+/)[0]);
    const report = page.locator('[data-page-artifact="shoggoth-runtime-report"]:visible').first();
    await report.locator("iframe").waitFor();
    for (const [width, geometry] of dimensions) {
      await page.setViewportSize({ width, height: 850 });
      await page.mouse.move(0, 0);
      assert.deepEqual(
        await cardGeometry(report),
        geometry,
        "HTML and report dimensions and surfaces at " + width,
      );
    }
    if (output)
      await report.screenshot({ path: path.join(output, "报告卡片-对照.png"), scale: "css" });
    await report.locator(":scope > button").click();
    await page.getByRole("dialog").waitFor();
    assert.deepEqual(
      await readerGeometry(page.getByRole("dialog")),
      readerSize,
      "shared HTML and report reader placement and surface",
    );
    console.log(
      "PASS",
      JSON.stringify({ dimensions: Object.fromEntries(dimensions), readerSize, sends }),
    );
  } finally {
    reportServer?.kill();
    await desktop?.close();
    await server.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
