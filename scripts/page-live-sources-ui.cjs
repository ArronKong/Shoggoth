"use strict";

// Run against the built management UI. Only the live data response is controlled by the test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, "page-preview-server.cjs")], {
    env: { ...process.env, SHOGGOTH_PAGE_PREVIEW_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const output = process.argv[2];
  const lines = createInterface({ input: server.stdout });
  let browser;
  try {
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(30000) });
    const origin = new URL(line.match(/http:\/\/127\.0\.0\.1:\d+/)[0]).origin;
    const id = "live-report";
    const spec = {
      id,
      source: fs.readFileSync(path.join(__dirname, "fixtures/page-live-report.canvas.tsx"), "utf8"),
      dataSources: [
        {
          id: "activity",
          kind: "https-json",
          url: "https://metrics.example/activity",
          refreshSeconds: 10,
        },
      ],
    };
    const saved = await (
      await fetch(origin + "/__api/pages/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec),
      })
    ).json();
    assert.ok(saved.ok, JSON.stringify(saved.diagnostics));
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({
      viewport: { width: 1250, height: 820 },
      reducedMotion: "reduce",
    });
    let reads = 0,
      fail = false,
      release;
    const initial = [12, 16, 18, 8, 15, 17],
      updated = [12, 16, 18, 8, 29, 43];
    await page.route("**/__api/pages/source", async (route) => {
      assert.deepEqual(route.request().postDataJSON(), { id, revision: 1, sourceId: "activity" });
      const n = ++reads;
      if (n === 2)
        await new Promise((resolve) => {
          release = resolve;
        });
      const values = n === 1 ? initial : updated.map((v, i) => v + (n > 2 && i === 5 ? 12 : 0));
      await route.fulfill({
        json: fail
          ? { ok: false, error: "Unavailable" }
          : {
              ok: true,
              asOf: new Date().toISOString(),
              value: {
                values,
                count: values.reduce((a, b) => a + b),
                batches: Array.from({ length: n === 1 ? 3 : 7 }, (_, i) => "工作批次 " + (i + 1)),
              },
            },
      });
    });
    await page.goto(origin + "/#/pinned-pages/" + id);
    const reader = page.locator('iframe[title="任务处理报告"]');
    await reader.waitFor();
    const frame = await (await reader.elementHandle()).contentFrame();
    await frame.getByText("86", { exact: true }).waitFor();
    const sampleCheck = (root) =>
      root.locator("#details").getByRole("checkbox", { name: /核对采样/ });
    const rangeCheck = (root) => root.getByRole("checkbox", { name: "确认时间范围" });
    assert.equal(await rangeCheck(frame).isChecked(), true);
    await rangeCheck(frame).press("Space");
    await frame.locator("#details").getByText("核对采样", { exact: true }).click();
    assert.equal(await sampleCheck(frame).isChecked(), true);
    await sampleCheck(frame).click();
    assert.equal(await sampleCheck(frame).isChecked(), false);
    await sampleCheck(frame).press("Space");
    assert.equal(await frame.locator("#overview").getByRole("checkbox").isChecked(), false);
    await frame.getByRole("button", { name: "处理趋势", exact: true }).click();
    await frame.getByText("累计", { exact: true }).click();
    await frame.waitForFunction(
      () => document.querySelector('[aria-current="location"]')?.textContent === "处理趋势",
    );
    await frame.evaluate(() => {
      document.documentElement.style.overflowAnchor = "none";
    });
    const position = () =>
      frame.evaluate(() => ({
        time: performance.timeOrigin,
        top: document.getElementById("trend").getBoundingClientRect().top,
        active: document.querySelector('[aria-current="location"]')?.textContent,
        x: document.querySelector(".spk-toc-list").scrollLeft,
      }));
    const capture = async (name) => {
      if (output) {
        fs.mkdirSync(output, { recursive: true });
        await reader.screenshot({ path: path.join(output, name + ".png") });
      }
    };
    await frame.getByRole("button", { name: "刷新数据" }).click();
    await frame.getByText("正在更新…").waitFor();
    // The reader moves while the request is pending. Preserve its latest reading position.
    await frame.evaluate(() => window.scrollBy(0, 20));
    const before = await position();
    await capture("before");
    const chart = frame.locator("#trend .spk-chart-card svg").first();
    const originalChart = await chart.innerHTML();
    release();
    await frame.getByText("126", { exact: true }).waitFor();
    const after = await position();
    assert.equal(after.time, before.time);
    assert.equal(after.active, before.active);
    assert.equal(after.x, before.x);
    assert.ok(Math.abs(after.top - before.top) <= 1, JSON.stringify({ before, after }));
    assert.notEqual(await chart.innerHTML(), originalChart);
    assert.equal(
      await frame.getByRole("tab", { name: "累计" }).getAttribute("aria-selected"),
      "true",
    );
    await capture("after");
    // No button click for this next refresh.
    await frame.getByText("138", { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(reads, 3);
    await capture("automatic");
    assert.ok(Math.abs((await position()).top - before.top) <= 1);
    fail = true;
    await new Promise((resolve) => setTimeout(resolve, 1050));
    await frame.getByRole("button", { name: "刷新数据" }).click();
    await frame.getByText(/更新失败/).waitFor();
    assert.equal(await frame.getByText("138", { exact: true }).count(), 1);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /导出.*HTML/i }).click();
    const html = fs.readFileSync(await (await download).path(), "utf8");
    const offline = await browser.newPage();
    await offline.setContent(html);
    await offline.getByText("138", { exact: true }).waitFor();
    assert.equal(await sampleCheck(offline).isChecked(), true);
    assert.equal(await rangeCheck(offline).isChecked(), false);
    await sampleCheck(offline).uncheck();
    assert.equal(await sampleCheck(frame).isChecked(), true);
    assert.equal(reads, 4);
    console.log(
      "PASS live reader: first read, manual refresh, chart, foreground polling, section/scroll, selected view, last good value, offline HTML",
    );
    await page.reload();
    const reopened = page.frameLocator('iframe[title="任务处理报告"]');
    await reopened
      .locator("#details")
      .getByRole("checkbox", { name: /核对采样/, checked: true })
      .waitFor();
    assert.equal(await rangeCheck(reopened).isChecked(), false);
    const updatedPage = await (
      await fetch(origin + "/__api/pages/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          dataSources: [],
          source: spec.source.replace("任务处理报告", "修订后的报告"),
        }),
      })
    ).json();
    assert.equal(updatedPage.page.revision, 2);
    await page.reload();
    const revised = page.frameLocator('iframe[title="修订后的报告"]');
    assert.equal(await sampleCheck(revised).isChecked(), false);
    assert.equal(await rangeCheck(revised).isChecked(), true);
    console.log(
      "PASS checklist: box, label, Space, independent lists, live refresh, reopen, revision isolation and offline snapshot",
    );
  } finally {
    await browser?.close();
    lines.close();
    server.kill();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
