"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");

const main = {
  kind: "public_html",
  url: "https://first.example.com/releases",
  elementId: "latest",
};
const extra = { kind: "public_html", url: "https://other.example.com/news", elementId: "news" };
const add = "再帮我盯一个网站 https://other.example.com/news 的 #news，有变化就提醒我";
const remove = "取消对附加网站 https://other.example.com/news 的监听，继续监控原网站";
const denied = { code: /^WATCH_(?:INVALID|ACCESS_DENIED|SETUP_CRITERIA)$/u };

async function pages(t, confirmation = 1) {
  const f = await fixture(t);
  const values = new Map([
    [main.url, "release-1"],
    [extra.url, "news-1"],
  ]);
  const reads = [];
  // Exercise HTML extraction and conditional requests without using the network.
  const inject = () => {
    f.service.readProbe = (definition, options) =>
      probe(definition, {
        ...options,
        request: async (url, { headers }) => {
          reads.push(url);
          if (f.unavailable === url) return { url, status: 403 };
          const page = url === main.url ? main : extra;
          const value = values.get(url);
          assert.ok(value);
          const etag = '"' + value + '"';
          if (headers["If-None-Match"] === etag) return { url, status: 304 };
          return {
            url,
            status: 200,
            headers: { "content-type": "text/html", etag },
            body: Buffer.from('<div id="' + page.elementId + '">' + value + "</div>"),
          };
        },
      });
  };
  inject();
  const sourceQuote =
    "帮我盯 https://first.example.com/releases 的 #latest，每分钟检查，有变化就提醒我";
  const definition = {
    name: "发布动态",
    source: main,
    predicate: { op: "changed" },
    confirmation,
    action: "rule_notify",
    intervalMs: 60_000,
  };
  const { watch } = await f.turn(sourceQuote)("watch_create", { sourceQuote, definition });
  f.id = watch.id;
  await f.tick(null, 0);
  assert.equal(f.store.get(f.id).checkpoint.baseline.value, values.get(main.url));
  const notices = () =>
    f.events
      .filter((e) => e.kind === "assistant")
      .map((e) => {
        assert.equal(e.content.proactiveNotice.watchId, f.id);
        return e.content.proactiveNotice.sources.map((source) => source.href).sort();
      });
  assert.deepEqual(notices(), []);
  t.after(() => {
    assert.deepEqual(f.reviews, []);
    assert.deepEqual(f.requests, []);
  });
  return Object.assign(f, { values, reads, notices, inject });
}

function prepare(f, additionalPage = extra, sourceQuote = add) {
  return f.turn(sourceQuote)("watch_prepare", { sourceQuote, amend: { additionalPage } });
}

function confirm(f, { setupId, watchId, expectedRevision, definition }, sourceQuote = "确认") {
  return f.turn(sourceQuote)("watch_update", {
    sourceQuote,
    setupId,
    watchId,
    expectedRevision,
    definition,
  });
}

async function amend(f, page = extra) {
  const before = f.store.get(f.id);
  const reads = f.reads.slice();
  const pending = await prepare(f, page, page ? add : remove);
  assert.equal(pending.watchId, f.id);
  assert.equal(pending.expectedRevision, before.revision);
  assert.ok(pending.needsConfirmation && pending.confirmationQuestionId);
  assert.deepEqual(pending.changes, ["additionalPage"]);
  const expected = { ...before.definition };
  if (page) expected.additionalPage = page;
  else delete expected.additionalPage;
  assert.deepEqual(pending.definition, expected);
  assert.deepEqual(f.store.get(f.id), before);
  assert.deepEqual(f.reads, reads);
  const { watch } = await confirm(f, pending);
  assert.equal(watch.id, f.id);
  const after = f.store.get(f.id);
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.state, before.state);
  assert.equal(after.target.sessionId, before.target.sessionId);
  assert.deepEqual(after.checkpoint.baseline, before.checkpoint.baseline);
  assert.equal(after.checkpoint.additional, undefined);
  assert.deepEqual(after.definition, expected);
  assert.deepEqual(
    (await f.list()).map((item) => item.id),
    [f.id],
  );
}

test("additional page seeds independently, reports changed sources once and stops reading after removal", async (t) => {
  const f = await pages(t);
  await amend(f);
  await f.tick(null);
  assert.ok(f.reads.includes(extra.url));
  const count = (await f.detail()).tracking.usage.checks;
  assert.equal(f.store.get(f.id).checkpoint.additional.baseline.value, "news-1");
  assert.deepEqual(f.notices(), []);
  f.values.set(extra.url, "news-2");
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url]]);
  assert.equal((await f.detail()).tracking.usage.checks, count + 2);
  assert.equal(f.store.get(f.id).checkpoint.baseline.value, "release-1");
  f.values.set(main.url, "release-2");
  f.values.set(extra.url, "news-3");
  await f.tick(null);
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url], [main.url, extra.url]]);
  await amend(f, null);
  f.reads.length = 0;
  f.values.set(extra.url, "news-4");
  await f.tick(null);
  assert.equal(f.notices().length, 2);
  f.values.set(main.url, "release-3");
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url], [main.url, extra.url], [main.url]]);
  assert.ok(f.reads.length && f.reads.every((url) => url === main.url));
});

test("a second-page hit wakes delivery immediately, without another full polling period", async (t) => {
  const f = await pages(t);
  await amend(f);
  await f.tick(null);
  f.values.set(extra.url, "news-2");
  f.time += 60_000;
  f.service.tick();
  // No follow-up ticks until the scheduler asks for one. The fixture's
  // probes finish on the microtask queue and use no network or timers.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.store.get(f.id).checkpoint.additional.baseline.value, "news-2");
  assert.equal(f.service.timerAt, f.time + 10);
  f.time = f.service.timerAt;
  f.service.tick();
  await Promise.all([...f.service.deliveryChecks.values()].map((task) => task.promise));
  assert.deepEqual(f.notices(), [[extra.url]]);
});

test("only the originating chat card and bound detail disclose the extra URL and element", async (t) => {
  const f = await pages(t);
  await amend(f);
  const key = f.store.get(f.id).target.sessionKey;
  const list = async (sessionKey) => {
    const args = validateParams("followUp.list", { agentId: "fixture-agent", sessionKey });
    const result = await f.service.followUps.handle("followUp.list", args);
    return validateResult("followUp.list", result, args).items;
  };
  const expected = { url: extra.url, elementId: extra.elementId };
  assert.deepEqual((await list(key))[0].tracking.additionalPage, expected);
  assert.deepEqual((await f.detail()).tracking.additionalPage, expected);
  assert.deepEqual(await list("another-chat"), []);
  assert.equal(JSON.stringify(await f.list()).includes(extra.url), false);
  await amend(f, null);
  assert.equal((await list(key))[0].tracking.additionalPage, undefined);
  assert.equal((await f.detail()).tracking.additionalPage, undefined);
});

test("pausing freezes both pages and a restart retains both baselines", async (t) => {
  const f = await pages(t);
  await amend(f);
  await f.tick(null);
  await f.change("watch.setEnabled", { enabled: false });
  f.reads.length = 0;
  f.values.set(extra.url, "news-2");
  await f.restart("B");
  f.inject();
  await f.tick(null);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.notices(), []);
  await f.change("watch.setEnabled", { enabled: true });
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url]]);
  f.values.set(main.url, "release-2");
  await f.tick(null);
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url], [main.url]]);
});

test("consecutive matches count separately and a pause breaks a pending streak", async (t) => {
  const f = await pages(t, 2);
  await amend(f);
  await f.tick(null);
  f.values.set(extra.url, "news-2");
  await f.tick(null);
  assert.equal(f.store.get(f.id).checkpoint.additional.pending.count, 1);
  await f.change("watch.setEnabled", { enabled: false });
  await f.change("watch.setEnabled", { enabled: true });
  await f.tick(null);
  assert.deepEqual(f.notices(), []);
  f.values.set(main.url, "release-2");
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url]]);
  await f.tick(null);
  assert.deepEqual(f.notices(), [[extra.url], [main.url]]);
});

for (const failed of [main, extra]) {
  const healthy = failed === main ? extra : main;
  const reason = failed === main ? "primary_page_unavailable" : "additional_page_unavailable";
  test(
    reason + " resets only the failed page's streak and still publishes the other hit",
    async (t) => {
      const f = await pages(t, 2);
      await amend(f);
      await f.tick(null);
      f.values.set(main.url, "release-2");
      f.values.set(extra.url, "news-2");
      await f.tick(null);
      assert.deepEqual(f.notices(), []);
      f.unavailable = failed.url;
      await f.tick(null);
      assert.deepEqual(f.notices(), [[healthy.url]]);
      assert.ok(
        f.store
          .history(f.id)
          .checks.some((c) => c.reason === reason && c.event?.state === "published"),
      );
      f.unavailable = null;
      await f.tick(null);
      assert.deepEqual(f.notices(), [[healthy.url]]);
      await f.tick(null);
      assert.deepEqual(f.notices(), [[healthy.url], [failed.url]]);
    },
  );
}

test("removing an extra page fences its late result without losing the main baseline", async (t) => {
  const f = await pages(t);
  await amend(f);
  await f.tick(null);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const readProbe = f.service.readProbe;
  f.service.readProbe = async (definition, options) => {
    const sample = await readProbe(definition, options);
    if (definition.source.url === extra.url) {
      started.resolve();
      await release.promise;
    }
    return sample;
  };
  f.values.set(extra.url, "news-late");
  // The fixture also awaits the individual probe, which rejects when revoked.
  const running = f.tick(null).catch((error) => assert.equal(error.code, "WATCH_CANCELED"));
  try {
    await Promise.race([
      started.promise,
      running.then(() => assert.fail("expected an extra page check")),
    ]);
    await amend(f, null);
  } finally {
    release.resolve();
    await running;
  }
  assert.deepEqual(f.notices(), []);
  f.values.set(main.url, "release-2");
  await f.tick(null);
  assert.deepEqual(f.notices(), [[main.url]]);
});

test("a page requires explicit authority for the URL and element and a separate confirmation", async (t) => {
  const f = await pages(t);
  const before = f.store.get(f.id);
  f.reads.length = 0;
  await assert.rejects(prepare(f, { ...extra, url: "https://third.example.com/news" }), denied);
  await assert.rejects(prepare(f, { ...extra, elementId: "secret" }), denied);
  await assert.rejects(
    f.turn("不要" + add)("watch_prepare", { sourceQuote: add, amend: { additionalPage: extra } }),
    denied,
  );
  await assert.rejects(
    f.turn(add)("watch_create", {
      sourceQuote: add,
      definition: { ...before.definition, additionalPage: extra },
    }),
    { code: "WATCH_SETUP_CONFIRM" },
  );
  const pending = await prepare(f);
  await assert.rejects(confirm(f, pending, "再想想"), { code: "WATCH_SETUP_CONFIRM" });
  await assert.rejects(
    confirm(f, { ...pending, definition: { ...pending.definition, additionalPage: main } }),
    { code: /^WATCH_(?:INVALID|SETUP_STALE)$/u },
  );
  assert.deepEqual(f.store.get(f.id), before);
  assert.deepEqual(f.reads, []);
});

test("pausing a watch invalidates an unconfirmed page addition", async (t) => {
  const f = await pages(t);
  f.reads.length = 0;
  const pending = await prepare(f);
  await f.change("watch.setEnabled", { enabled: false });
  await assert.rejects(confirm(f, pending), { code: "WATCH_CONFLICT" });
  assert.equal(f.store.get(f.id).state, "paused");
  assert.equal(f.store.get(f.id).definition.additionalPage, undefined);
  assert.deepEqual(f.reads, []);
});
