"use strict";

// Exercise the production App shell and ChatPage against the isolated preview server.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createInterface } = require("node:readline");
const { _electron } = require("playwright");

async function run() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-chat-location-"));
  const output = process.argv[2] && path.resolve(process.argv[2]);
  const server = spawn(process.execPath, [path.join(__dirname, "page-preview-server.cjs")], {
    env: {
      ...process.env,
      SHOGGOTH_PAGE_PREVIEW_PORT: "0",
      SHOGGOTH_PAGE_PREVIEW_ID: "shoggoth-runtime-report",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: server.stdout });
  let app;
  try {
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(30_000) }),
      once(server, "exit").then(([code]) => {
        throw Error("Preview exited: " + code);
      }),
    ]);
    const url = new URL(line.match(/http:\/\/127\.0\.0\.1:\d+\/\S+/)[0]);
    const host = path.join(scratch, "host.cjs");
    fs.writeFileSync(
      host,
      `
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.LOCATION_TEST_PROFILE);
      app.whenReady().then(() => new BrowserWindow({ show: false, width: 1240, height: 800,
        webPreferences: { backgroundThrottling: false } }).loadURL("about:blank"));
    `,
    );
    app = await _electron.launch({
      executablePath: require("electron"),
      args: [host],
      env: { ...process.env, LOCATION_TEST_PROFILE: path.join(scratch, "profile") },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    let misplaced = true,
      healthy = false,
      sends = 0,
      historyFailures = 0;
    const history = new EventEmitter();
    await page.route(url.origin + "/__api/shoggoth/status", (route) => {
      return route.fulfill({
        json: {
          service: {
            healthy,
            pendingCommandsLocked: !healthy,
            domainAvailability: { kanban: healthy, cron: healthy },
          },
          background: misplaced
            ? { supported: false, reason: "unstable-install-location" }
            : { supported: true, installed: true, enabled: true, loaded: true, needsRepair: false },
        },
      });
    });
    await page.route(url.origin + "/__api/status", (route) =>
      route.fulfill({
        json: {
          backends: [
            {
              id: "shoggoth",
              connected: healthy,
              info: { readyAgentIds: healthy ? ["shoggoth-page-preview"] : [] },
            },
          ],
        },
      }),
    );
    await page.routeWebSocket("**/__chatws", (socket) => {
      const remote = socket.connectToServer();
      socket.onMessage((raw) => {
        const request = JSON.parse(String(raw));
        if (!healthy && request.method === "chat.history") {
          historyFailures++;
          socket.send(
            JSON.stringify({
              type: "res",
              id: request.id,
              ok: false,
              error: { code: "PROTOCOL_VERSION_MISMATCH", message: "Protocol version mismatch" },
            }),
          );
        } else {
          if (request.method === "chat.send") sends++;
          if (request.method === "chat.history") history.emit("read");
          remote.send(raw);
        }
      });
    });
    const notice = page.getByTestId("chat-install-location-notice");
    const refresh = async function refresh() {
      const result = page.waitForResponse(url.origin + "/__api/shoggoth/status");
      await page.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      });
      await result;
    };
    if (output) fs.mkdirSync(output, { recursive: true });
    for (const immersive of [false, true]) {
      misplaced = true;
      healthy = false;
      await page.goto(url.href);
      await page.evaluate(
        (value) => localStorage.setItem("shoggoth.chat.immersive.v1", value),
        immersive ? "1" : "0",
      );
      await page.reload();
      const composer = page
        .locator(immersive ? '[data-testid="immersive-chat"] textarea' : ".chat-composer__input")
        .first();
      await composer.fill("保留这条草稿");
      await notice.waitFor({ state: "visible" });
      assert.match(await notice.innerText(), /应用程序/);
      assert.equal(await page.getByText("正在恢复 Shoggoth…", { exact: true }).isVisible(), false);
      assert.equal(await page.getByTestId("chat-history-loading").isVisible(), false);
      const send = page.locator(
        `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]`,
      );
      assert.equal(await send.isDisabled(), true);
      if (output)
        await page.screenshot({
          path: path.join(output, immersive ? "immersive.png" : "chat.png"),
          scale: "css",
        });
      misplaced = false;
      await refresh();
      await notice.waitFor({ state: "detached" });
      assert.equal(await send.isDisabled(), true);
      misplaced = true;
      healthy = true;
      await Promise.all([
        once(history, "read", { signal: AbortSignal.timeout(12_000) }),
        refresh(),
      ]);
      await page.waitForFunction(
        (selector) => document.querySelector(selector)?.disabled === false,
        `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]`,
      );
      assert.equal(await notice.count(), 0);
      assert.equal(await composer.inputValue(), "保留这条草稿");
      const thread = page.locator(immersive ? '[data-testid="immersive-chat"]' : ".chat-thread");
      await thread
        .getByText(/预览使用示例数据/)
        .first()
        .waitFor({ state: "visible" });
    }
    assert.ok(historyFailures > 0);
    assert.equal(sends, 0);
    console.log(
      "PASS ordinary and immersive chat, unstable location, supported startup, healthy external copy, and draft preservation",
    );
  } finally {
    try {
      await app?.close();
    } finally {
      lines.close();
      server.kill();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
