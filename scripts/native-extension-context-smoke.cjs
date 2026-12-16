"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { seedContextSample } = require("./fixtures/native-extension-context-sample.cjs");
const manifest = require("../app/core/extensions/context-meter.shoggoth.json");
const ui = process.argv.includes("--ui");

async function exerciseApi(f, sample) {
  const { profileId, sessionId, secondSessionId, secondRunId, runId } = sample;
  const origin = new URL(f.url).origin;
  const request = async (operation, body, status = 200) => {
    const response = await fetch(origin + "/__api/extensions/" + operation, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, operation + ": " + JSON.stringify(data).slice(0, 150));
    return data;
  };
  const { id } = manifest;
  const query = { id, profileId, sessionId, runId: null, expectedRevision: 1 };
  await request("context", { ...query, expectedRevision: 0 }, 404);
  const installed = await request("install", { expectedRevision: 0, manifest });
  assert.deepEqual(installed.items[0].profileIds, []);
  const other = installed.agents.find((a) => a.id !== profileId);
  const list = await request("context", { ...query, sessionId: null });
  assert.deepEqual(
    list.stats.sessions.slice(0, 2).map((s) => s.id),
    [sessionId, secondSessionId],
  );
  assert.equal(list.summary, null);
  await request("context", { ...query, sessionId: null, runId }, 400);
  await request("context", { ...query, runId: secondRunId }, 404);
  await request("context", { ...query, profileId: other.id }, 404);
  await request("context", { ...query, id: "other-plugin" }, 400);
  await request("context", { ...query, includeText: true }, 400);
  await request("context", { ...query, expectedRevision: 0 }, 409);
  const { stats, summary } = await request("context", query);
  assert.equal(stats.runId, runId);
  assert.equal(stats.turns.length, 14);
  assert.equal(stats.counts.toolCalls, 23);
  assert.equal(stats.counts.compactions, 1);
  assert.equal(stats.composition.historyTokens, 51857);
  assert.deepEqual(stats.current, { usedTokens: 80640, windowTokens: 128000, quality: "exact" });
  assert.equal(summary.total, 692380);
  assert.equal(summary.input, 681252);
  assert.equal(summary.output, 11128);
  assert.equal(summary.cached, 441011);
  assert.equal(summary.hitRate, 441011 / 681252);
  assert.equal(summary.peak, 86720);
  assert.deepEqual(summary.split, [240241, 441011, 0, 11128]);
  assert.doesNotMatch(
    JSON.stringify(stats),
    /工作台|助手|冷启动|"text"|"source"|runtimeSessionId|"arguments"/u,
  );
  const before = await request("context", { ...query, runId: stats.turns[7].runId });
  assert.notEqual(before.stats.composition.historyTokens, stats.composition.historyTokens);
  assert.deepEqual(before.summary, summary);
  const mixed = await request("test", {
    id,
    expectedRevision: 1,
    toolName: "analyze_tokens",
    arguments: { readings: "[[null,null,null,null,null,null,null],[10,2,6,1,12,100,250]]" },
  });
  assert.deepEqual(mixed.output, {
    total: 12,
    input: 10,
    output: 2,
    cached: 6,
    written: 1,
    hitRate: 0.6,
    complete: 1,
    split: [3, 6, 1, 2],
    peak: 100,
    duration: 250,
    timed: 1,
    reported: 1,
  });
  const substitute = {
    ...manifest,
    version: "1.0.1",
    tools: [{ ...manifest.tools[0], source: "module.exports = () => 1;" }],
  };
  await request("install", { expectedRevision: 1, manifest: substitute });
  await request("context", { ...query, expectedRevision: 2 }, 503);
  await request("rollback", { id, expectedRevision: 2 });
  assert.equal(
    (await request("context", { ...query, expectedRevision: 3, sessionId: secondSessionId }))
      .summary.total,
    77150,
  );
  await request("remove", { id, expectedRevision: 3 });
  await request("context", { ...query, expectedRevision: 4 }, 404);
}

async function exerciseUi(f) {
  const origin = new URL(f.url).origin;
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await require("playwright").chromium.launch({
    headless: true,
    ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}),
  });
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 1360, height: 1000 },
    colorScheme: "light",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const shot = async (name) => {
    const out = process.env.EXTENSION_SCREENSHOTS;
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    await page.mouse.move(12, 12);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const meter = page.locator("[data-extension-meter]");
  const window = page.locator("[data-context-window]");
  const breakdown = page.locator("[data-breakdown]");
  const wait = async () => page.locator('[data-extension-meter][aria-busy="false"]').waitFor();
  try {
    await page.goto(origin + "/#/extensions");
    const item = page.locator("article").filter({ hasText: manifest.name });
    await item.getByRole("button", { name: "预览安装" }).click();
    await page.getByText(/沙箱只接收数字/).waitFor();
    await shot("install");
    await button("安装插件").click();
    await page.waitForURL(origin + "/#/extensions/context-meter");
    await window.getByText("63%").waitFor();
    await wait();
    await page.getByText("已安装 上下文统计", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await page.locator("[data-modal-variant]").count(), 0);
    assert.equal(await page.locator('.nav-link[href="#/extensions"]').count(), 0);
    assert.match(await meter.innerText(), /692\.4K/);
    assert.match(await meter.innerText(), /64\.7%/);
    assert.match(await breakdown.innerText(), /51,857/);
    await shot("overview");
    await page.getByRole("combobox", { name: "占用提醒线" }).selectOption("60");
    await window.getByText(/已达提醒线/).waitFor();
    await page.getByRole("combobox", { name: "占用提醒线" }).selectOption("80");
    await button("增量").click();
    await button("第 9 轮").click();
    await breakdown.getByText(/第 9 轮/).waitFor();
    await wait();
    assert.match(await page.locator("[data-timeline]").innerText(), /−60,380/);
    await shot("delta");
    await button("用量").click();
    await button("耗时").click();
    await button("总量").click();
    await button("上下文").click();
    await page.getByRole("combobox", { name: "会话", exact: true }).click();
    await page.getByRole("option", { name: "示例 · 发布检查" }).click();
    await window.getByText("21%").waitFor();
    await wait();
    assert.match(await breakdown.innerText(), /12,201/);
    assert.doesNotMatch(await meter.innerText(), /51,857|692\.4K/);
    const refreshed = page.waitForResponse(
      (res) =>
        res.url().endsWith("/extensions/context") && JSON.parse(res.request().postData()).sessionId,
    );
    await button("刷新统计").click();
    assert.equal((await refreshed).status(), 200);
    await wait();
    await window.getByText("21%").waitFor();
    await page.setViewportSize({ width: 440, height: 750 });
    assert.ok(await meter.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await shot("compact");
    await page.setViewportSize({ width: 1360, height: 1000 });
    await button("返回插件").click();
    await button("打开 上下文统计").waitFor();
    await shot("plugins");
    await button("打开 上下文统计").click();
    await window.getByText("63%").waitFor();
    await page.reload();
    await window.getByText("63%").waitFor();
    await button("插件管理").click();
    assert.equal(await page.getByRole("switch").first().getAttribute("aria-checked"), "false");
    await button("卸载").click();
    await button("卸载").last().click();
    await item.getByRole("button", { name: "预览安装" }).waitFor();
    await page.goto(origin + "/#/extensions/context-meter");
    await page.getByText(/此插件尚未安装/).waitFor();
    assert.equal(await meter.count(), 0);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(page.url(), errors, (await page.locator("body").innerText()).slice(-1000));
    await shot("failure");
    throw error;
  } finally {
    await browser.close();
  }
}

test(ui
  ? "context app: install, timeline, session isolation, reload, uninstall"
  : "context meter: scoped REST, reviewed package, sandbox math, rollback and revocation", {
  skip: process.platform !== "darwin",
  timeout: 90000,
}, async (t) => {
  const f = await startInspirationFixture({
    isolatedHome: true,
    nativeOnly: true,
    agentCount: 2,
    tempDir: "/private/tmp",
  });
  t.after(() => f.close());
  const sample = await seedContextSample(f);
  await (ui ? exerciseUi(f) : exerciseApi(f, sample));
});
