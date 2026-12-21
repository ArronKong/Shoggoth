"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const { ConditionWatchService } = require("../app/agent-service/condition-watch-service");
const { transcriptEventId } = require("../app/agent-service/transcript-store");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const { compareListings } = require("../app/agent-service/tracking-plan-offers");

const rule = {
  name: "Apple",
  source: { kind: "public_json", url: "https://apple.example/new", path: ["name"] },
  predicate: { op: "changed" },
  action: "rule_notify",
};
const product = {
  kind: "product_offer",
  url: "https://store.example/sku",
  sku: "M-1",
  currency: "CNY",
  seller: "Store",
  condition: "NewCondition",
  requireInStock: true,
};
const price = {
  name: "Mac",
  source: product,
  predicate: { op: "lt", value: 900000, unit: "CNY" },
  action: "rule_notify",
};
const extra = { ...product, url: "https://jd.example/sku", seller: "JD" };

async function fixture(t, now = Date.now) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracking-plan-")));
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  const store = new ConditionWatchStore({ paths, now }).open();
  const events = [];
  const session = {
    id: "s1",
    sessionKey: "chat",
    workspace: null,
    profileId: "p1",
    status: "ready",
  };
  const service = new ConditionWatchService({
    store,
    now,
    setTimer() {},
    clearTimer() {},
    sanitize: (value) => value,
    sessions: { touchSession() {}, getSession: (key) => (key === "chat" ? session : null) },
    groups: { store: { isInternalSessionKey: () => false } },
    transcripts: {
      ensureSession() {},
      appendEvent(event) {
        events.push(event);
        return event;
      },
      eventsView: () => events,
      getEvent: (_p, _s, id) => events.find((row) => row.id === id),
    },
    products: {
      getWorkRun: () => null,
      getAgentProfile: () => ({ id: "p1", enabled: true, agentId: "a" }),
    },
    getRunSessionKey: (run) => run.sourceId,
    resolveReview: () => ({ fingerprint: "test" }),
    generateReview() {},
    followUpStage: "B",
    readProbe: async ({ source }) => ({
      value: source.sku ? 920000 : "v1",
      binding: { url: source.url },
    }),
  });
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await service.open();
  function turn(text) {
    const operationId = randomUUID();
    const run = {
      id: randomUUID(),
      sourceId: "chat",
      source: "chat",
      status: "running",
      profileId: "p1",
      startedAt: now(),
      workspace: null,
      idempotencyKey: "shoggoth:chat-send:" + operationId,
    };
    const event = {
      kind: "user",
      id: transcriptEventId("chat-user", operationId),
      runId: run.id,
      seq: events.length + 1,
      content: { text, operationId },
    };
    events.push(event);
    const call = (name, args) =>
      service.tool(
        name,
        { sourceQuote: text, ...args },
        { run, operationId: randomUUID(), assertCurrent() {} },
      );
    return { run, event, call };
  }
  async function create(definition = rule) {
    const { call, run, event } = turn("监控 " + definition.source.url);
    const { watch } = await call("watch_create", { definition });
    assert.equal(watch.state, "enabled");
    return { watch, run, event };
  }
  return { turn, create, service, store, events };
}

const update = ({ setupId, watchId, expectedRevision, definition }) => ({
  setupId,
  watchId,
  expectedRevision,
  definition,
});

test("interruption receipt requires the original active task, exact turn and visible commission", async (t) => {
  const { create, service, store } = await fixture(t);
  const { run, event, watch } = await create();
  assert.equal(service.confirmedActivation(run), true);
  assert.equal(service.confirmedActivation(run, { requireLatest: true }), false);
  assert.equal(service.confirmedActivation({ ...run, profileId: "other" }), false);
  event.contextExcluded = true;
  assert.equal(service.confirmedActivation(run), false);
  event.contextExcluded = false;
  store.setEnabled(store.get(watch.id), false);
  assert.equal(service.confirmedActivation(run), false);
});

test("activation proof is independent of list position and closed history does not consume the profile's active quota", async (t) => {
  const { create, service, store } = await fixture(t);
  const { run, watch } = await create();
  const row = store.get(watch.id);
  // Make the real receipt the last of 100 in the chat, regardless of the
  // generated task's UUID. None of the fixture rows belong to its turn.
  const insert = store.db.prepare("INSERT INTO watches VALUES(?,?,?,?,?,?,?)");
  const { destination_key } = store.db
    .prepare("SELECT destination_key FROM watches WHERE id=?")
    .get(watch.id);
  for (let i = 1; i < 100; ++i) {
    const id = "watch-" + i.toString(16).padStart(64, "0");
    const target = { ...row.target, messageId: "unrelated-" + i };
    insert.run(
      id,
      target.profileId,
      destination_key,
      "fixture-" + i,
      row.state,
      row.nextDueAt,
      JSON.stringify({ ...row, id, target }),
    );
  }
  assert.equal(
    store.list({ scope: row.target, limit: 32 }).watches.some((w) => w.id === watch.id),
    false,
  );
  assert.equal(service.confirmedActivation(run), true);
  const other = { ...rule, source: { ...rule.source, url: "https://different.example/test" } };
  await assert.rejects(create(other), { code: "WATCH_CAPACITY" });
  store.finishWatch(store.get("watch-" + "1".padStart(64, "0")));
  assert.equal((await create(other)).watch.state, "enabled");
  assert.equal(store.trackingRows(row.target.profileId, true).length, 1);
});

test("same-ID rule upgrade, confirmed proposal replay and removal preserve live binding and prior checks", async (t) => {
  const { turn, create, store } = await fixture(t);
  const { watch } = await create();
  const { check } = store.claim(watch.id, Date.now());
  store.settle(check, {
    outcome: "seed",
    reason: "baseline",
    checkpoint: { baseline: { value: "v1", matched: null } },
  });
  const request = turn("发布后分析与上一代的区别");
  await assert.rejects(
    request.call("watch_prepare", { amend: { reviewInstruction: "invented" } }),
    { code: "WATCH_SETUP_CRITERIA" },
  );
  const pending = await request.call("watch_prepare", {
    amend: { reviewInstruction: "分析与上一代的区别" },
  });
  assert.equal(pending.addsReview, true);
  assert.equal(store.get(watch.id).revision, watch.revision);
  await assert.rejects(request.call("watch_update", update(pending)), {
    code: "WATCH_SETUP_CONFIRM",
  });
  const yes = turn("确认");
  await assert.rejects(
    yes.call("watch_create", { definition: pending.definition, setupId: pending.setupId }),
    { code: "WATCH_SETUP_STALE" },
  );
  const updated = await yes.call("watch_update", update(pending));
  assert.equal(updated.watch.id, watch.id);
  assert.equal(store.get(watch.id).target.updateMessageId, yes.event.id);
  assert.equal(updated.watch.state, "enabled");
  assert.equal(updated.watch.definition.action, "agent_review");
  assert.equal(
    (await yes.call("watch_update", update(pending))).watch.revision,
    updated.watch.revision,
  );
  const remove = await turn("只需要通知").call("watch_prepare", {
    amend: { action: "rule_notify", reviewInstruction: null },
  });
  const done = await turn("好").call("watch_update", update(remove));
  assert.equal(done.watch.definition.reviewInstruction, undefined);
  assert.equal(done.watch.definition.action, "rule_notify");
  assert.equal(store.get(watch.id).checkpoint.baseline.value, "v1");
  assert.equal(store.getCheck(check.id).outcome, "seed");
  assert.equal(store.list({}).watches.length, 1);
  store.close();
  store.open();
  assert.equal(store.get(watch.id).state, "enabled");
});

test("ambiguous tasks require selection and a paused task defeats stale confirmation", async (t) => {
  const { turn, create, store } = await fixture(t);
  const { watch } = await create();
  await create({
    ...rule,
    name: "Beta",
    source: { ...rule.source, url: "https://beta.example/news" },
  });
  const amend = { intervalMs: 600000 };
  assert.equal((await turn("改为十分钟").call("watch_prepare", { amend })).choices.length, 2);
  const pending = await turn("Apple 改为十分钟").call("watch_prepare", { amend });
  assert.equal(pending.watchId, watch.id);
  store.setEnabled(store.get(watch.id), false);
  await assert.rejects(turn("是").call("watch_update", update(pending)), {
    code: "WATCH_CONFLICT",
  });
  assert.equal(store.get(watch.id).state, "paused");
});

test("additional sellers are consent-bound, only comparable fresh in-stock evidence yields differences", async (t) => {
  const { turn, create, store } = await fixture(t);
  const { watch } = await create(price);
  const amend = { compareOffers: [extra] };
  await assert.rejects(turn("比价 JD https://jd.example/sku2").call("watch_prepare", { amend }), {
    code: "WATCH_ACCESS_DENIED",
  });
  assert.throws(() =>
    normalizeDefinition({
      ...price,
      action: "agent_review",
      compareOffers: [{ ...extra, sku: "M-2" }],
    }),
  );
  const pending = await turn("增加比价 JD https://jd.example/sku").call("watch_prepare", { amend });
  assert.equal(pending.additions.length, 1);
  const yes = turn("确认");
  await assert.rejects(yes.call("watch_update", { ...update(pending), setupId: undefined }), {
    code: "WATCH_SETUP_CONFIRM",
  });
  const updated = await yes.call("watch_update", update(pending));
  const offer = { ...product, priceBasis: "regular", amount: 800000, availability: "in_stock" };
  const row = { createdAt: 1000, evidence: { offer } };
  const options = {
    now: () => 2000,
    current() {},
    read: async () => ({
      cacheAge: 0,
      freshAt: 2000,
      offer: { ...offer, seller: "JD", amount: 780000 },
    }),
  };
  const compared = await compareListings(updated.watch, row, options);
  assert.equal(compared.evidence.comparisons[0].difference, -20000);
  assert.equal(
    (await compareListings(updated.watch, row, { ...options, now: () => 9999999 })).evidence
      .comparisons[0].status,
    "unverified",
  );
  const remove = await turn("只取消比价").call("watch_prepare", { amend: { compareOffers: null } });
  await turn("确认").call("watch_update", update(remove));
  assert.equal(store.get(watch.id).definition.compareOffers, undefined);
  assert.equal(store.list({}).watches.length, 1);
});

async function drain(service) {
  service.tick();
  for (let i = 0; i < 6; i++) {
    const tasks = [
      ...service.tasks.values(),
      ...service.reviews.values(),
      ...service.deliveryChecks.values(),
    ];
    if (!tasks.length) return;
    await Promise.all(tasks.map((task) => task.promise));
  }
  assert.fail("watch work did not settle");
}

function reviews(service, observed) {
  service.generateReview = async ({ prompt, recordModel }) => {
    recordModel("test");
    const evidence = JSON.parse(prompt.split("Evidence (JSON): ").at(-1));
    observed.push(evidence.observation);
    return {
      model: "test",
      text: JSON.stringify({
        decision: "report",
        evidenceIds: [evidence.id],
        note: "结果 " + observed.length,
      }),
    };
  };
}

test("website comparison is quote-bound, changes trigger one fresh review and removal cancels queued evidence", async (t) => {
  const { turn, create, store, service, events } = await fixture(t);
  const { watch } = await create();
  const comparePage = { kind: "public_html", url: "https://prior.example/old", elementId: "specs" };
  await assert.rejects(turn("请对比").call("watch_prepare", { amend: { comparePage } }), {
    code: "WATCH_ACCESS_DENIED",
  });
  const request = turn("对照 https://prior.example/old 分析上一代区别");
  const initial = await request.call("watch_prepare", { amend: { comparePage } });
  const pending = await request.call("watch_prepare", {
    setupId: initial.setupId,
    amend: { comparePage, reviewInstruction: "分析上一代区别" },
  });
  assert.notEqual(initial.confirmationQuestionId, pending.confirmationQuestionId);
  const yes = turn("确认");
  await assert.rejects(yes.call("watch_update", update(initial)), { code: "WATCH_SETUP_STALE" });
  await yes.call("watch_update", update(pending));
  const observed = [];
  reviews(service, observed);
  const pages = ["旧内容", "已更新", "已更新", "已更新"];
  service.readProbe = async ({ source }, opts) => {
    assert.equal(source.url, comparePage.url);
    assert.equal(opts.forceFresh, true);
    return { value: pages.shift(), binding: { url: source.url } };
  };
  const hit = () => {
    const { check } =
      store.claim(watch.id, Date.now()) ??
      store.claim(watch.id, Date.now(), randomUUID(), randomUUID());
    return store.settle(check, {
      outcome: "hit",
      reason: "matched",
      checkpoint: { baseline: { value: "v2" } },
      evidence: { value: "v2" },
    });
  };
  const event = hit();
  await drain(service);
  assert.equal(store.event(event.id).state, "review_queued", JSON.stringify(store.event(event.id)));
  assert.equal(events.filter((row) => row.kind === "assistant").length, 0);
  await drain(service);
  assert.deepEqual(
    observed.map((row) => row.comparisonPage.value),
    ["旧内容", "已更新"],
  );
  assert.equal(store.event(event.id).state, "published");
  assert.equal(events.at(-1).content.proactiveNotice.sources[1].href, comparePage.url);
  assert.equal(JSON.stringify(store.event(event.id)).includes("已更新"), false);
  const old = hit();
  const remove = await turn("移除对照").call("watch_prepare", {
    amend: { comparePage: null, reviewInstruction: null, action: "rule_notify" },
  });
  await turn("确认").call("watch_update", update(remove));
  await drain(service);
  assert.equal(store.event(old.id).state, "canceled");
  assert.equal(events.filter((row) => row.kind === "assistant").length, 1);
  assert.equal(store.list({}).watches.length, 1);
});

test("a real hit reads the extra seller once and publishes a linked price to the originating chat", async (t) => {
  const { turn, create, store, service, events } = await fixture(t);
  const { watch } = await create(price);
  const pending = await turn("比价 JD https://jd.example/sku").call("watch_prepare", {
    amend: { compareOffers: [extra] },
  });
  await turn("确认").call("watch_update", update(pending));
  const offer = {
    ...product,
    priceBasis: "regular",
    shipping: null,
    amount: 800000,
    availability: "in_stock",
  };
  const observed = [];
  reviews(service, observed);
  let reads = 0;
  service.readProbe = async ({ source }) => {
    assert.equal(source.url, extra.url);
    reads++;
    return {
      cacheAge: 0,
      freshAt: Date.now(),
      offer: { ...offer, seller: source.seller, amount: 780000 },
    };
  };
  const { check } = store.claim(watch.id, Date.now());
  const event = store.settle(check, {
    outcome: "hit",
    reason: "matched",
    checkpoint: { baseline: { value: offer.amount } },
    evidence: { value: offer.amount, offer, target: price.predicate.value },
  });
  await drain(service);
  assert.equal(reads, 1);
  assert.equal(observed[0].comparisons[0].difference, -20000);
  assert.equal(store.event(event.id).state, "published");
  assert.equal(events.at(-1).content.proactiveNotice.sources[1].href, extra.url);
});

test("confirmed setup skips only a redundant read in its own run, even after a restart", async (t) => {
  const { turn, store, service } = await fixture(t);
  const pending = await turn("监控 https://apple.example/new").call("watch_prepare", {
    definition: rule,
  });
  const { call, run } = turn("确认");
  const { watch } = await call("watch_create", { setupId: pending.setupId, definition: rule });
  assert.equal(store.hasSetupActivation(watch.id, randomUUID(), run.startedAt), false);
  store.close();
  store.open();
  assert.equal(service.confirmedActivation(run, { requireLatest: true }), true);
  turn("另一个请求");
  assert.equal(service.confirmedActivation(run, { requireLatest: true }), false);
  assert.equal(service.confirmedActivation(run), true);
});

test("withdrawn permissions and failed setup commit leave the original watch unchanged", async (t) => {
  const { turn, create, service, store } = await fixture(t);
  const { watch } = await create();
  const comparePage = { kind: "public_html", url: "https://prior.example/v1", elementId: "spec" };
  const pending = await turn("增加对照 https://prior.example/v1").call("watch_prepare", {
    amend: { comparePage },
  });
  const yes = turn("确认");
  service.followUps.privateSession = () => true;
  await assert.rejects(yes.call("watch_update", update(pending)), { code: "WATCH_ACCESS_DENIED" });
  service.followUps.privateSession = () => false;
  const complete = store.completeSetup;
  store.completeSetup = () => {
    throw new Error("forced setup failure");
  };
  await assert.rejects(yes.call("watch_update", update(pending)), /forced setup failure/);
  assert.equal(store.get(watch.id).revision, watch.revision);
  assert.equal(store.get(watch.id).definition.comparePage, undefined);
  assert.equal(store.get(watch.id).state, "enabled");
  store.completeSetup = complete;
  const changed = await yes.call("watch_update", update(pending));
  assert.equal(changed.watch.revision, watch.revision + 1);
  const { check } = store.claim(watch.id, Date.now());
  const event = store.settle(check, {
    outcome: "hit",
    reason: "matched",
    checkpoint: { baseline: { value: "v2" } },
    evidence: { value: "v2" },
  });
  let calls = 0;
  service.readProbe = async () => {
    throw Object.assign(new Error("offline"), { code: "WATCH_TIMEOUT" });
  };
  service.generateReview = () => {
    calls++;
  };
  await drain(service);
  const retry = store.event(event.id);
  assert.equal(retry.state, "review_queued");
  assert.equal(retry.evidenceFailures, 1);
  assert.ok(retry.nextAt >= event.createdAt + 30000);
  assert.equal(calls, 0);
});

const dailyDigest = { at: "18:00", timeZone: "Asia/Shanghai" };

test("daily delivery uses one local cutoff across DST gaps and repeated hours", () => {
  const { dailyCutoff } = require("../app/agent-service/tracking-plan-digest");
  const cutoff = (at, iso) =>
    new Date(dailyCutoff({ at, timeZone: "America/New_York" }, Date.parse(iso))).toISOString();
  assert.equal(cutoff("01:30", "2026-11-01T05:29:00Z"), "2026-11-01T05:30:00.000Z");
  assert.equal(cutoff("01:30", "2026-11-01T06:05:00Z"), "2026-11-02T06:30:00.000Z");
  assert.equal(cutoff("02:30", "2026-03-08T07:05:00Z"), "2026-03-08T07:30:00.000Z");
  for (const change of [
    { stopAfterDelivery: true },
    { action: "agent_review" },
    { dailyDigest: { ...dailyDigest, at: "24:00" } },
    { dailyDigest: { ...dailyDigest, timeZone: "Unknown/Zone" } },
  ]) {
    assert.throws(() => normalizeDefinition({ ...rule, dailyDigest, ...change }), {
      code: "WATCH_INVALID",
    });
  }
});

test("daily delivery records >32 hits silently, merges across midnight, survives sleep/restart and cancels the next batch", async (t) => {
  let now = Date.parse("2026-12-12T11:00:00Z");
  const { turn, create, store, service, events } = await fixture(t, () => now);
  const { watch } = await create();
  const plan = await turn("不用每次通知，北京时间每天18:00汇总").call("watch_prepare", {
    amend: { dailyDigest },
  });
  const active = await turn("确认").call("watch_update", update(plan));
  assert.deepEqual(active.watch.definition.dailyDigest, dailyDigest);
  const notices = () => events.filter((event) => event.kind === "assistant");
  const calls = [];
  service.generateReview = (input) =>
    require("./fixtures/watch-notification.cjs").noticeModel(input, calls);
  await drain(service);
  assert.equal(store.pending(Number.MAX_SAFE_INTEGER).length, 0);
  function hit() {
    const { check } = store.claim(watch.id, now, randomUUID(), randomUUID());
    return store.settle(check, {
      outcome: "hit",
      reason: "matched",
      checkpoint: { baseline: { value: "v1", matched: null } },
      evidence: { value: "v1" },
    });
  }
  const first = hit();
  assert.equal(first.nextAt, Date.parse("2026-12-13T10:00:00Z"));
  assert.throws(() => store.retry(store.get(watch.id), first.id), { code: "WATCH_CONFLICT" });
  now = Date.parse("2026-12-13T07:00:00Z");
  let last;
  for (let i = 0; i < 39; i++) last = hit();
  assert.equal(last.leaderId, first.id);
  assert.equal(store.pending(first.nextAt - 1).length, 0);
  assert.equal(store.pending(first.nextAt).length, 1);
  assert.equal(calls.length, 0);
  assert.equal(notices().length, 0);
  store.close();
  store.open();
  store.recover();
  now = Date.parse("2026-12-14T01:00:00Z");
  await drain(service);
  assert.equal(notices().length, 1);
  assert.match(notices()[0].content.text, /共命中 40 次/);
  assert.equal(notices()[0].content.watchProgress.stage, "digest");
  assert.deepEqual(notices()[0].content.watchProgress.pending, []);
  assert.deepEqual(
    calls.map((call) => call.kind),
    ["daily_digest"],
  );
  assert.equal(notices()[0].occurredAt, first.nextAt);
  assert.equal(store.event(last.id).state, "published");
  assert.deepEqual(store.event(first.id).receipt, store.event(last.id).receipt);
  await drain(service);
  assert.equal(notices().length, 1);
  const next = hit();
  assert.equal(next.nextAt, Date.parse("2026-12-14T10:00:00Z"));
  const revoke = await turn("恢复逐次通知").call("watch_prepare", { amend: { dailyDigest: null } });
  await turn("确认").call("watch_update", update(revoke));
  assert.equal(store.event(next.id).state, "canceled");
  now += 86400000;
  await drain(service);
  assert.equal(notices().length, 1);
  hit();
  await drain(service);
  assert.equal(notices().length, 2);
  assert.doesNotMatch(notices().at(-1).content.text, /每日汇总/);
  assert.deepEqual(
    calls.map((call) => call.kind),
    ["daily_digest", "public_json"],
  );
});

test("daily summary reconciles a committed chat write with a missing acknowledgement without another publication", async (t) => {
  let now = Date.parse("2026-12-12T09:50:00Z");
  const { turn, create, store, service, events } = await fixture(t, () => now);
  const { watch } = await create();
  const pending = await turn("每天北京时间18:00汇总").call("watch_prepare", {
    amend: { dailyDigest },
  });
  await turn("确认").call("watch_update", update(pending));
  const { check } = store.claim(watch.id, now);
  const event = store.settle(check, {
    outcome: "hit",
    reason: "matched",
    checkpoint: { baseline: { value: "v1" } },
    evidence: { value: "v1" },
  });
  const append = service.transcripts.appendEvent;
  service.transcripts.appendEvent = (row) => {
    append(row);
    throw Object.assign(new Error("lost ack"), { committedUncertain: true });
  };
  now = event.nextAt;
  await drain(service);
  assert.equal(store.event(event.id).state, "needs_verification");
  store.close();
  store.open();
  store.recover();
  now += 30001;
  await drain(service);
  assert.equal(store.event(event.id).state, "published");
  const notices = events.filter((row) => row.kind === "assistant");
  assert.equal(notices.length, 1);
  assert.equal(
    service.verifyHistoricalPublication("p1", { id: "s1", sessionKey: "chat" }, notices[0]),
    true,
  );
});
