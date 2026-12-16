"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");
const { fixture } = require("./fixtures/follow-up-watch.cjs");

const source = {
  kind: "public_html",
  url: "https://first.example.com/releases",
  elementId: "latest",
};
const additionalPage = {
  kind: "public_html",
  url: "https://other.example.com/news",
  elementId: "news",
};
const initialRequest =
  "帮我盯 https://first.example.com/releases 的 #latest，每分钟检查，有变化就提醒我";
const addPage = "再帮我盯一个网站 https://other.example.com/news 的 #news，有变化就提醒我";
const removePage = "取消对附加网站 https://other.example.com/news 的监听，继续监控原网站";

async function createWatch(t) {
  const f = await fixture(t);
  f.service.readProbe = (definition, options) =>
    probe(definition, {
      ...options,
      request: async (url) => {
        assert.equal(url, source.url);
        return {
          url,
          status: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from('<div id="latest">release-1</div>'),
        };
      },
    });
  const definition = {
    name: "发布动态",
    source,
    predicate: { op: "changed" },
    confirmation: 1,
    action: "rule_notify",
    intervalMs: 60_000,
  };
  const { watch } = await f.turn(initialRequest)("watch_create", {
    sourceQuote: initialRequest,
    definition,
  });
  f.id = watch.id;
  assert.equal(watch.state, "enabled");
  t.after(() => {
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.reviews, []);
  });
  return f;
}

async function amendPage(f, sourceQuote, page) {
  const { setupId, watchId, expectedRevision, definition } = await f.turn(sourceQuote)(
    "watch_prepare",
    { sourceQuote, amend: { additionalPage: page } },
  );
  const { watch } = await f.turn("确认")("watch_update", {
    sourceQuote: "确认",
    setupId,
    watchId,
    expectedRevision,
    definition,
  });
  assert.equal(watch.id, f.id);
  assert.deepEqual(f.store.get(f.id).definition.additionalPage, page ?? undefined);
}

async function endWatch(f) {
  const method = "followUp.command";
  const args = validateParams(method, {
    action: "watch_cancel",
    id: f.id,
    agentId: "fixture-agent",
    expectedRevision: f.store.get(f.id).revision,
    operationId: randomUUID(),
  });
  return validateResult(method, await f.service.followUps.handle(method, args), args);
}

test("detail preserves the first request through two edits, restart and history", async (t) => {
  const f = await createWatch(t);
  await f.tick(null, 0);
  const checkOriginal = async (group) => {
    const detail = await f.detail();
    assert.equal(detail.id, f.id);
    assert.equal(detail.tracking.group, group);
    assert.equal(detail.tracking.instruction, initialRequest);
  };

  await checkOriginal("active");
  await amendPage(f, addPage, additionalPage);
  await checkOriginal("active");
  await amendPage(f, removePage, null);
  await checkOriginal("active");
  await f.restart("B");
  await checkOriginal("active");
  await endWatch(f);
  await checkOriginal("history");
});

async function startPendingCheck(f) {
  let didStart;
  const started = new Promise((resolve) => {
    didStart = resolve;
  });
  f.service.readProbe = async (_, { signal }) => {
    const aborted = new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
    didStart();
    await aborted;
  };
  f.time = f.store.get(f.id).nextDueAt;
  f.service.tick();
  assert.ok(f.service.tasks.has(f.id), "The scheduler started the persisted check");
  await started;
}

test("detail distinguishes successful, failed, canceled and interrupted checks", async (t) => {
  const f = await createWatch(t);
  await f.tick(null, 0);
  await f.tick(null);
  const successfullyCheckedAt = f.time;

  f.service.readProbe = async () => {
    throw Object.assign(new Error("private probe error"), { code: "WATCH_TIMEOUT" });
  };
  await f.tick(null);
  const failedAt = f.time;

  await startPendingCheck(f);
  f.time++;
  const interruptedAt = f.time;
  await f.restart("B");
  assert.equal(f.store.latestObservation(f.store.get(f.id)).outcome, "interrupted");

  await startPendingCheck(f);
  f.time++;
  const canceledAt = f.time;
  await endWatch(f);
  const detail = await f.detail();
  assert.equal(detail.tracking.group, "history");
  const checkTimes = [successfullyCheckedAt, failedAt, interruptedAt, canceledAt];
  assert.deepEqual(
    detail.tracking.timeline.filter(
      (event) => checkTimes.includes(event.at) && /^(?:checked|check_)/u.test(event.kind),
    ),
    [
      { at: canceledAt, kind: "check_canceled" },
      { at: interruptedAt, kind: "check_interrupted" },
      { at: failedAt, kind: "check_failed" },
      { at: successfullyCheckedAt, kind: "checked" },
    ],
  );
  assert.ok(!JSON.stringify(detail.tracking.timeline).includes("private probe error"));
});
