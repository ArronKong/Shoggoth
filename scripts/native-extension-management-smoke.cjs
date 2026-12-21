"use strict";
// Production REST, backend, Service and OS sandbox in a disposable home.
// With --ui, use the built renderer and a temporary Playwright browser profile.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const manifest = require("../app/manage-ui/src/examples/text-kit.shoggoth.json");
const tableKit = require("../app/manage-ui/src/examples/table-kit.shoggoth.json");
const { id } = manifest;
const newer = { ...manifest, version: "1.1.0" };
const ui = process.argv.includes("--ui");

async function exerciseApi(url) {
  const request = async (action, body, status = 200, headers = {}) => {
    const res = await fetch(url + "/__api/extensions/" + action, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      headers: { origin: url, "content-type": "application/json", ...headers },
    });
    const data = await res.json();
    assert.equal(res.status, status, action + ": " + JSON.stringify(data).slice(0, 160));
    return data;
  };
  const list = await request("list");
  assert.equal(list.revision, 0);
  assert.equal(list.items.length, 0);
  assert.equal(list.available, true);
  assert.equal(list.agents.length, 2);
  const grant = [list.agents[0].id];
  const initial = { manifest, expectedRevision: 0 };
  assert.equal(
    (
      await fetch(url + "/__api/extensions/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(initial),
      })
    ).status,
    403,
  );
  await request("install", initial, 403, { "sec-fetch-site": "same-site" });
  await request("install", initial, 403, { origin: "http://127.0.0.1:1" });
  await request("install", initial, 403, { "content-type": "text/plain" });
  await request("list?bad=1", null, 400);
  await request("unknown", null, 404);
  for (const change of [
    { schemaVersion: 2 },
    { id: "../plugin" },
    { version: "01.2.3" },
    { permissions: ["network"] },
    { tools: [...manifest.tools, manifest.tools[0]] },
    { tools: [{ ...manifest.tools[0], source: "x".repeat(16384) }] },
    {
      tools: [
        {
          ...manifest.tools[0],
          inputSchema: { ...manifest.tools[0].inputSchema, additionalProperties: true },
        },
      ],
    },
  ]) {
    assert.equal(
      (await request("install", { ...initial, manifest: { ...manifest, ...change } }, 400)).code,
      "EXTENSION_INVALID",
    );
  }
  const installed = await request("install", initial);
  assert.deepEqual(installed.items[0].manifest, manifest);
  assert.deepEqual(installed.items[0].profileIds, []);
  const base = { id, expectedRevision: installed.revision };
  assert.equal((await request("install", initial, 409)).code, "EXTENSION_REVISION_CONFLICT");
  assert.equal(
    (await request("install", { manifest, expectedRevision: installed.revision }, 409)).code,
    "EXTENSION_VERSION_CONFLICT",
  );
  assert.equal(
    (await request("assign", { ...base, profileIds: ["missing"] }, 409)).code,
    "EXTENSION_PROFILE_INVALID",
  );
  assert.equal(
    (await request("test", { ...base, toolName: "count_text", arguments: { text: 9 } }, 400)).code,
    "EXTENSION_ARGUMENTS_INVALID",
  );
  assert.deepEqual(
    await request("test", { ...base, toolName: "count_text", arguments: { text: "你好\n🍎" } }),
    { output: { characters: 4, han: 2, lines: 2 } },
  );
  assert.deepEqual(
    await request("test", {
      ...base,
      toolName: "tidy_text",
      arguments: { text: "hello   \n\n\nworld \n" },
    }),
    { output: "hello\n\nworld" },
  );
  const assigned = await request("assign", { ...base, profileIds: grant });
  assert.deepEqual(assigned.items[0].profileIds, grant);
  const updated = await request("install", {
    manifest: newer,
    expectedRevision: assigned.revision,
  });
  assert.deepEqual(updated.items[0].profileIds, []);
  assert.equal(updated.items[0].previousVersion, manifest.version);
  const assignedAgain = await request("assign", {
    id,
    expectedRevision: updated.revision,
    profileIds: grant,
  });
  const rolledBack = await request("rollback", { id, expectedRevision: assignedAgain.revision });
  assert.deepEqual(rolledBack.items[0], installed.items[0]);
  const removed = await request("remove", { id, expectedRevision: rolledBack.revision });
  assert.deepEqual(removed.items, []);
  assert.equal((await fetch(url + "/__api/plugins/list")).status, 410);
}

async function exerciseUi(url) {
  const { chromium } = require("playwright");
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    headless: true,
    ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}),
  });
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 1220, height: 848 },
    colorScheme: "light",
  });
  const errors = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const tab = (name) => page.getByRole("link", { name, exact: true });
  const hiddenFromNav = async () => {
    assert.equal(await page.locator('.nav-link[href="#/extensions"]').count(), 0);
    assert.equal(await tab("插件").count(), 0);
  };
  const active = async (name) => {
    await page.locator(".nav-link[aria-current=page]").and(tab(name)).waitFor();
    assert.equal(await page.locator(".nav-link.active").count(), 1);
    await page.waitForFunction(() => {
      const { top, height } = document.querySelector(".nav-link.active").getBoundingClientRect();
      const blob = document.querySelector(".nav-blob").getBoundingClientRect();
      return Math.abs(top + height / 2 - blob.top - blob.height / 2) < 1;
    });
  };
  const shot = async (name) => {
    const out = process.env.EXTENSION_SCREENSHOTS;
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    await page.mouse.move(12, 12);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
  };
  const state = async () => (await fetch(url + "/__api/extensions/list")).json();
  const tablePreview = page
    .locator("article")
    .filter({ hasText: tableKit.name })
    .getByRole("button", { name: "预览安装", exact: true });
  const form = page.locator("#extension-test");
  const input = form.locator("textarea");
  const result = form.locator("[data-extension-result]");
  const toolTab = (name) => page.getByRole("tab", { name, exact: true });
  const sw = page.locator("[role=dialog][data-modal-variant]").getByRole("switch").first();
  let executions = 0;
  page.on("request", (req) => {
    if (req.url() === url + "/__api/extensions/test") executions++;
  });
  const appPage = async (plugin) => {
    await page.waitForURL(url + "/#/extensions/" + plugin.id);
    await page.locator("[role=dialog][data-modal-variant]").waitFor({ state: "hidden" });
    await button("插件管理").waitFor();
    await input.waitFor();
    await hiddenFromNav();
    assert.equal(await result.count(), 0);
    assert.equal(await input.inputValue(), plugin.tools[0].view.sample);
  };
  const pick = async (label, value) => {
    const chooser = page.waitForEvent("filechooser");
    await click(label);
    await (await chooser).setFiles({
      name: value.id + ".shoggoth.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(value)),
    });
  };
  try {
    await page.goto(url + "/#/connectors");
    await page.getByText("推荐", { exact: true }).first().waitFor();
    await active("连接器");
    await page.locator(".nav-link.is-refreshing").first().waitFor({ state: "hidden" });
    await shot("00-connectors");
    await hiddenFromNav();
    await page.goto(url + "/#/extensions");
    await button("预览示例").waitFor();
    await hiddenFromNav();
    await shot("01-start");
    await page.setViewportSize({ width: 420, height: 500 });
    await hiddenFromNav();
    const boxes = await page
      .locator(".nav-link")
      .evaluateAll((links) => links.map((a) => a.getBoundingClientRect().toJSON()));
    assert.ok(boxes.every((box, i) => box.top >= (boxes[i - 1]?.bottom || 0) && box.bottom <= 500));
    await shot("06-compact");
    await page.setViewportSize({ width: 1220, height: 848 });
    const refresh = page.waitForResponse(url + "/__api/extensions/list");
    await page.reload();
    assert.equal((await refresh).status(), 200);
    await hiddenFromNav();
    const download = page.waitForEvent("download");
    await click("导出示例");
    assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path(), "utf8")), manifest);
    await click("预览示例");
    await page.getByText("查看参数和源码").first().click();
    await page
      .getByText(/module.exports/)
      .first()
      .waitFor();
    assert.equal((await state()).revision, 0);
    await click("取消");
    await pick("导入 JSON", manifest);
    await button("安装插件").waitFor();
    await shot("02-review");
    await click("安装插件");
    await appPage(manifest);
    assert.deepEqual((await state()).items[0].profileIds, []);
    assert.equal(executions, 0, "Installing and opening a plugin must not execute its code");
    const draft = "你好，Shoggoth！\n我的第一个插件";
    await input.fill(draft);
    await click("开始统计");
    await result.waitFor();
    const counts = { characters: 20, han: 9, lines: 2 };
    assert.deepEqual(JSON.parse(await result.locator("pre").textContent()), counts);
    if (process.env.EXTENSION_SCREENSHOTS) {
      await page.getByText("已安装 Text Kit", { exact: true }).first().waitFor({ state: "hidden" });
    }
    await shot("03-result");
    await toolTab("整理空白").click();
    await click("整理文本");
    await result.waitFor();
    assert.equal(await result.locator("pre").textContent(), "第一行文字\n\n第二行文字");
    await toolTab("字数统计").click();
    assert.equal(await input.inputValue(), draft);
    assert.deepEqual(JSON.parse(await result.locator("pre").textContent()), counts);
    assert.equal(executions, 2);
    await click("插件管理");
    await sw.click();
    await button("全部停用").waitFor();
    const enabled = await state();
    assert.deepEqual(enabled.items[0].profileIds, [enabled.agents[0].id]);
    await shot("04-grants");
    await page.reload();
    await appPage(manifest);
    await click("返回插件");
    await button("管理 Text Kit").waitFor();
    await shot("05-list");
    await tab("连接器").click();
    await active("连接器");
    await page.getByText("推荐", { exact: true }).first().waitFor();
    assert.equal(await button("管理 Text Kit").count(), 0);
    await hiddenFromNav();
    await page.goto(url + "/#/extensions");
    await click("管理 Text Kit");
    await button("全部停用").waitFor();
    await pick("从文件更新", newer);
    await click("更新插件");
    const rollback = "回滚到 v" + manifest.version;
    await button(rollback).waitFor();
    assert.deepEqual((await state()).items[0].profileIds, []);
    await click(rollback);
    await button(rollback).last().click();
    await page.getByText("text-kit · v" + manifest.version, { exact: true }).waitFor();
    assert.deepEqual((await state()).items[0].manifest, manifest);
    await sw.click();
    await click("全部停用");
    await button("全部停用").waitFor({ state: "detached" });
    assert.deepEqual((await state()).items[0].profileIds, []);
    await click("卸载");
    await button("卸载").last().click();
    await button("预览示例").waitFor();
    assert.deepEqual((await state()).items, []);

    // Both the bundled item and the exported file traverse the same install path.
    await page.reload();
    await tablePreview.click();
    await button("安装插件").waitFor();
    await shot("table-review");
    const save = page.waitForEvent("download");
    await click("导出 JSON");
    const file = await save;
    assert.equal(file.suggestedFilename(), "table-kit.shoggoth.json");
    const exported = JSON.parse(fs.readFileSync(await file.path(), "utf8"));
    assert.deepEqual(exported, tableKit);
    await click("安装插件");
    await appPage(tableKit);
    assert.deepEqual((await state()).items[0].profileIds, []);
    await click("插件管理");
    await sw.click();
    await button("全部停用").waitFor();
    await page.reload();
    await appPage(tableKit);
    await click("返回插件");
    await button("管理 表格速算").waitFor();
    await shot("table-list");
    await click("管理 表格速算");
    await button("全部停用").waitFor();
    await shot("table-access");
    await click("打开");
    await appPage(tableKit);
    await click("返回插件");
    await click("打开 表格速算");
    await appPage(tableKit);
    assert.equal(executions, 2);
    await click("计算合计");
    await result.waitFor();
    assert.match(
      await result.textContent(),
      /816\.00.*5 条记录.*小红书.*399\.00.*官网.*218\.00.*微信.*199\.00/s,
    );
    assert.deepEqual(await result.locator("tbody td").allTextContents(), [
      "小红书",
      "2",
      "399.00",
      "官网",
      "2",
      "218.00",
      "微信",
      "1",
      "199.00",
    ]);
    await shot("table-totals");
    const checkTable = async (table, expected, action = "计算合计") => {
      await input.fill(table);
      await result.waitFor({ state: "detached" });
      await click(action);
      await result.waitFor();
      assert.match(await result.textContent(), expected);
    };
    const csv = '渠道,订单,金额\r\n"销售,直营","A""1","1,234.10"\r\n代理,B,0.20\r\n代理,C,-0.10';
    const amounts = /1234\.20.*销售,直营.*1234\.10.*代理.*0\.10/s;
    await checkTable(csv, amounts);
    await toolTab("重复检查").click();
    assert.equal(await result.count(), 0);
    assert.equal(await input.inputValue(), tableKit.tools[1].view.sample);
    await click("查找重复");
    await result.waitFor();
    assert.match(await result.textContent(), /重复订单号2.*5 条记录.*涉及 4 行/s);
    const duplicates = ["A01", "2", "2、4", "A02", "2", "3、6"];
    assert.deepEqual(await result.locator("tbody td").allTextContents(), duplicates);
    await shot("table-duplicates");
    const calls = executions;
    await toolTab("分组汇总").click();
    assert.equal(await input.inputValue(), csv.replaceAll("\r\n", "\n"));
    assert.match(await result.textContent(), amounts);
    assert.equal(
      executions,
      calls,
      "Switching tools must restore results without running the plugin again",
    );
    await checkTable("渠道,金额\n官网,4.50\n门店,待确认", /第 3 行.*未计算合计/);
    await result.getByRole("alert").waitFor();
    await checkTable("渠道,金额\n官网,4.50,2", /第 2 行列数/);
    await click("清空");
    assert.equal(await input.inputValue(), "");
    assert.equal(await result.count(), 0);
    await click("填入示例");
    assert.equal(await input.inputValue(), tableKit.tools[0].view.sample);
    await toolTab("重复检查").click();
    assert.deepEqual(await result.locator("tbody td").allTextContents(), duplicates);
    await checkTable("编号\n001\n01\n1", /未发现重复值/, "查找重复");
    await click("插件管理");
    await click("卸载");
    await button("卸载").last().click();
    await tablePreview.waitFor();
    assert.equal(new URL(page.url()).hash, "#/extensions");
    await pick("导入 JSON", exported);
    await click("安装插件");
    await appPage(tableKit);
    assert.deepEqual((await state()).items[0].manifest, tableKit);
    assert.deepEqual((await state()).items[0].profileIds, []);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(page.url(), errors, (await page.locator("body").innerText()).slice(-700));
    await shot("failure");
    throw error;
  } finally {
    await browser.close();
  }
}

test(ui
  ? "real renderer: preview, import, test, grant, reload, upgrade, rollback, revoke and remove"
  : "real management REST: origin, schema, secret-free execution and version lifecycle", {
  skip: process.platform !== "darwin",
  timeout: 90000,
}, async (t) => {
  const f = await startInspirationFixture({
    isolatedHome: true,
    agentCount: 2,
    nativeOnly: true,
    tempDir: "/private/tmp",
  });
  t.after(() => f.close());
  await (ui ? exerciseUi : exerciseApi)(new URL(f.url).origin);
});
