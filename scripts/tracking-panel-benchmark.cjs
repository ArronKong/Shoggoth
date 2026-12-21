"use strict";
// Run with node scripts/follow-up-app-electron.cjs --panel-benchmark [built checkout].
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

// Same temporary database population as tracking-performance.cjs. Neither
// checkout has to admit 100 new live subscriptions to run this read test.
function seed(store, id, digest) {
  const base = store.db.prepare("SELECT * FROM watches WHERE id=?").get(id);
  const put = store.db.prepare("INSERT INTO watches VALUES(?,?,?,?,?,?,?)");
  for (let i = 1; i < 100; i++) {
    const row = JSON.parse(base.data);
    row.id =
      "watch-" +
      createHash("sha256")
        .update("bench-" + i)
        .digest("hex");
    row.definition.name = "价格提醒 " + i;
    row.definition.predicate.value += i;
    const { name, intervalMs, ...spec } = row.definition;
    put.run(
      row.id,
      base.profile_id,
      base.destination_key,
      digest(spec),
      row.state,
      row.nextDueAt,
      JSON.stringify(row),
    );
  }
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM watches").get().n, 100);
}

// Serialized into a freshly reloaded renderer. Both clicks and the endpoint
// use one performance clock, without the main process's polling interval.
async function measure(selector) {
  const button = document.querySelector(selector);
  const tab = () => document.querySelector("button[role=tab][value=follow-ups]:enabled");
  if (!button?.getClientRects().length || tab())
    throw Error("Expected a closed panel and visible launcher");
  const rows = () => [
    ...document.querySelectorAll("[role=tabpanel]:not([hidden]) button[data-follow-up-id]:enabled"),
  ];
  function clickUntil(element, check) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(done);
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(Error("Panel timeout, usable rows: " + rows().length));
      }, 6000);
      function done() {
        if (!check()) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(performance.now());
      }
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      element.click();
      done();
    });
  }
  const start = performance.now();
  await clickUntil(
    button,
    () => tab() && document.querySelector("[role=tab][value=cron][aria-selected=true]"),
  );
  const follow = performance.now();
  const end = await clickUntil(tab(), () => {
    const list = rows();
    return (
      list.length === 100 &&
      new Set(list.map((row) => row.dataset.followUpId)).size === 100 &&
      list.every((row) => row.getClientRects().length)
    );
  });
  return { panelMs: end - start, followUpsMs: end - follow };
}

function summary(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const percentile = (fraction) => +sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2);
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

module.exports = async function benchmark({
  web,
  ready,
  requests,
  watch,
  profile,
  service,
  load,
  checkout,
}) {
  const store = service.conditionWatchService.store;
  for (let i = 0; i < 100 && !store.get(watch.id).checkpoint; i++) await delay(20);
  assert.ok(store.get(watch.id).checkpoint);
  seed(store, watch.id, load("./app/agent-service/condition-watch-protocol").digest);
  const metrics = { standard: [], immersive: [] };
  for (let i = 0; i <= 20; i++) {
    for (const layout of i % 2 ? ["immersive", "standard"] : ["standard", "immersive"]) {
      const immersive = layout === "immersive";
      const selector = immersive
        ? "button[title=定时任务]:not(.chat-headbtn):enabled"
        : ".chat-header__tools button[title=定时任务]:enabled";
      await web.executeJavaScript(
        "localStorage.setItem('shoggoth.chat.immersive.v1','" + Number(immersive) + "')",
      );
      const loaded = once(web, "did-finish-load");
      web.reload();
      await loaded;
      await ready(
        "document.body.innerText.includes('已启用跟进。') && !!document.querySelector(" +
          JSON.stringify(selector) +
          ")?.getClientRects().length",
        layout + " chat",
      );
      await delay(100);
      const first = requests.length;
      const result = await web.executeJavaScript(
        "(" + measure.toString() + ")(" + JSON.stringify(selector) + ")",
      );
      const pages = requests
        .slice(first)
        .map((url) => new URL(url).searchParams)
        .filter((page) => !page.has("sessionKey"));
      assert.ok(pages.length && pages.every((page) => page.get("agentId") === profile.agentId));
      assert.equal(pages[0].has("cursor"), false);
      if (pages[0].get("limit") === "50") {
        assert.equal(pages.length, 2);
        assert.ok(pages[1].get("cursor"));
      }
      // Verify the original task opens with its actual observation outside the timed interval.
      await web.executeJavaScript(
        "document.querySelector(" +
          JSON.stringify('button[data-follow-up-id="' + watch.id + '"]') +
          ").click()",
      );
      await ready(
        "Array.from(document.querySelectorAll('[role=dialog]')).some(el => el.innerText.includes('615.00'))",
        layout + " detail",
      );
      if (i) metrics[layout].push({ ...result, listRequests: pages.length });
    }
  }
  for (const [layout, measurements] of Object.entries(metrics)) {
    console.log(
      JSON.stringify({
        checkout,
        layout,
        electron: process.versions.electron,
        count: 100,
        samples: measurements.length,
        warmupsExcluded: 1,
        detailVerified: true,
        panelToUsableMs: summary(measurements.map((row) => row.panelMs)),
        followUpTabToUsableMs: summary(measurements.map((row) => row.followUpsMs)),
        measurements,
      }),
    );
  }
};
