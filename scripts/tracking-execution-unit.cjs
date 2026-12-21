"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { ConditionWatchService } = require("../app/agent-service/condition-watch-service");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const {
  validateParams,
  validateResult,
  normalizeDefinition,
} = require("../app/agent-service/condition-watch-protocol");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { ComposioWatch } = require("../app/agent-service/composio-watch");
const { publicReadKey } = require("../app/agent-service/tracking-execution");

async function harness(t, options = {}) {
  let time = Date.now();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracking-execution-")));
  const workspace = path.join(root, "work"),
    stateDir = path.join(root, "state");
  for (const dir of [stateDir, workspace]) fs.mkdirSync(dir, { mode: 0o700 });
  const now = () => time;
  const store = new ConditionWatchStore({ paths: { trustedRoot: root, stateDir }, now }).open();
  const session = { sessionKey: "test-chat", id: "s", profileId: "p", status: "ready", workspace };
  const messages = new Map(),
    errors = [];
  const service = new ConditionWatchService({
    store,
    now,
    setTimer: () => ({}),
    clearTimer() {},
    products: { getAgentProfile: () => ({ enabled: true, agentId: "agent" }) },
    groups: { store: { isInternalSessionKey: () => false } },
    sessions: { getSession: () => session, touchSession() {} },
    transcripts: {
      ensureSession() {},
      getEvent: (_p, _s, id) => messages.get(id),
      appendEvent(row) {
        assert(!messages.has(row.id));
        messages.set(row.id, row);
        return row;
      },
    },
    allowDirectory: () => true,
    sanitize: (text) => text,
    onError: (error) => errors.push(error),
    ...options,
  });
  await service.open();
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const call = async (method, args) =>
    validateResult(method, await service.handle(method, validateParams(method, args)));
  async function create(definition) {
    const { watch } = await call("watch.create", {
      definition,
      operationId: randomUUID(),
      target: { sessionKey: session.sessionKey },
    });
    const tested = await call("watch.test", {
      watchId: watch.id,
      expectedRevision: watch.revision,
    });
    assert(tested.watch.preview.ok, tested.watch.preview.reason);
    return watch.id;
  }
  const enable = (watchId, enabled = true) =>
    call("watch.setEnabled", {
      watchId,
      operationId: randomUUID(),
      expectedRevision: store.get(watchId).revision,
      enabled,
    });
  async function tick(delta = 0) {
    time += delta;
    service.tick();
    await Promise.all([...service.tasks.values()].map((task) => task.promise));
  }
  return { now, store, service, messages, session, workspace, tick, call, create, enable };
}

const missing = (at) => ({
  name: "核对日报",
  source: { kind: "directory", path: "." },
  predicate: { op: "missing_at", value: "日报.md", at },
});

test("a verified deadline survives restart and identifies automatic delivery without a model route", async (t) => {
  const h = await harness(t);
  const at = h.now() + 90000;
  const id = await h.create(missing(at));
  const replay = await h.call("watch.replay", { watchId: id, scenario: "hit" });
  assert.equal(replay.next, "rule_notify");
  await h.enable(id);
  await h.tick();
  await h.tick(60000);
  assert.equal(h.store.get(id).nextDueAt, at);
  await h.tick(30000);
  const [pending] = h.store.pending(at);
  assert.equal(pending.review.mode, "rule_notify");
  assert.deepEqual(pending.evidence, {
    fromAt: at - 90000,
    deadlineAt: at,
    verifiedAt: at,
    present: false,
  });
  await h.service.close();
  await h.service.open();
  await h.tick();
  await h.tick();
  assert.equal(h.messages.size, 1);
  const [message] = h.messages.values();
  assert.match(message.content.text, /日报.md/u);
  assert.match(message.content.text, /模型暂时不可用，本条由程序自动发送。$/u);
  assert.equal(message.content.watchProgress.fallbackReason, "model_unavailable");
  assert.deepEqual(message.content.watchProgress.completed, ["condition_verified"]);
  assert.deepEqual(message.content.watchProgress.pending, []);
  assert(h.service.verifyHistoricalPublication("p", h.session, message));
  assert.equal(h.store.get(id).state, "completed");
  assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM review_attempts").get().n, 0);
});

for (const cause of [
  "pause",
  "restart",
  "deleted",
  "sleep",
  "present",
  "symlink",
  "denied",
  "failure",
]) {
  test("deadline never invents absence after " + cause, async (t) => {
    let permitted = true,
      outage = false;
    const h = await harness(t, {
      allowDirectory: () => permitted,
      readProbe: (...args) => {
        if (outage) throw new Error("offline");
        return probe(...args);
      },
    });
    const id = await h.create(missing(h.now() + 90000));
    await h.enable(id);
    await h.tick();
    const target = path.join(h.workspace, "日报.md");
    if (cause === "restart") {
      await h.service.close();
      await h.service.open();
    }
    if (cause === "pause") {
      await h.enable(id, false);
      await h.enable(id);
    }
    if (cause === "present" || cause === "deleted") fs.writeFileSync(target, "fixture");
    if (cause === "deleted") fs.unlinkSync(target);
    if (cause === "symlink") fs.symlinkSync("unreadable", target);
    if (cause === "denied") permitted = false;
    if (cause === "failure") outage = true;
    if (cause !== "sleep") await h.tick(60000);
    outage = false;
    await h.tick(cause === "sleep" ? 240000 : 30000);
    await h.tick(60000);
    const row = h.store.get(id);
    assert.equal(row.state, cause === "present" ? "completed" : "blocked", JSON.stringify(row));
    assert.equal(h.messages.size, 0);
    assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM events").get().n, 0);
    if (cause === "pause") await assert.rejects(h.enable(id), { code: "WATCH_CONFLICT" });
  });
}

test("only an exact leaf and direct rule notification are valid for a deadline", () => {
  const input = missing(Date.now() + 60000);
  for (const value of ["../x", "/path", "sub/x", "x:y", ".hidden", ""]) {
    assert.throws(() =>
      normalizeDefinition({ ...input, predicate: { ...input.predicate, value } }),
    );
  }
  for (const patch of [
    { reviewInstruction: "read" },
    { action: "agent_review" },
    { deadlineAt: Date.now() },
    { stopAfterDelivery: false },
  ])
    assert.throws(() => normalizeDefinition({ ...input, ...patch }));
});

const rule = (value) => ({
  name: "Test",
  source: { kind: "public_json", url: "https://example.org/test", path: ["value"] },
  predicate: { op: "lt", value, unit: "USD" },
  action: "rule_notify",
  notifyIfInitiallyMatched: true,
});

test("two rules share one physical request, retain independent outcomes, validator and agent boundaries", async (t) => {
  let reads = 0;
  const h = await harness(t, {
    readProbe: async (definition, opts) => {
      if (!opts.preview) reads++;
      return { binding: { url: definition.source.url }, value: 15 };
    },
  });
  const a = await h.create(rule(10)),
    b = await h.create(rule(20));
  await h.enable(a);
  await h.enable(b);
  await h.tick();
  await h.tick();
  assert.equal(reads, 1);
  assert.equal(h.messages.size, 1);
  const row = h.store.get(a);
  assert.equal(row.checkpoint.baseline.matched, false);
  assert.equal(h.store.get(b).checkpoint.baseline.matched, true);
  assert.notEqual(
    publicReadKey(row),
    publicReadKey({ ...row, target: { ...row.target, profileId: "other" } }),
  );
  assert.notEqual(
    publicReadKey(row),
    publicReadKey({ ...row, checkpoint: { validator: { etag: "other" } } }),
  );
});

test("pausing the first consumer during a read preserves the second", async (t) => {
  let resume, signal;
  const h = await harness(t, {
    readProbe: async (definition, opts) => {
      if (!opts.preview) {
        signal = opts.signal;
        await new Promise((resolve) => {
          resume = resolve;
        });
      }
      return { binding: { url: definition.source.url }, value: 1 };
    },
  });
  const ids = [await h.create(rule(10)), await h.create(rule(20))].sort();
  for (const id of ids) await h.enable(id);
  h.service.tick();
  const jobs = [...h.service.tasks.values()].map((task) => task.promise);
  await Promise.resolve();
  await h.enable(ids[0], false);
  assert(!signal.aborted);
  resume();
  await Promise.allSettled(jobs);
  await h.tick();
  assert.equal(h.messages.size, 1);
  assert.equal(h.store.get(ids[0]).state, "paused");
  assert.equal(h.store.get(ids[1]).checkpoint.baseline.matched, true);
});

test("Composio revalidates each consumer, coalesces concurrent subscriptions and releases the last local reference", async (t) => {
  const account = {
    profileId: "p",
    alias: "work",
    toolkit: "github",
    userId: "owner",
    connectedAccountId: "ca_owner",
  };
  const config = {
    mode: "connect",
    userApiKey: "uak_example_test",
    orgId: "org",
    projectId: "pr",
    userId: "owner",
    accounts: [account],
  };
  let checks = 0,
    upserts = 0;
  const slug = "GITHUB_PULL_REQUEST_EVENT";
  const provider = new ComposioWatch({
    allowed: () => true,
    secretStore: { get: async () => JSON.stringify(config) },
    openStream: () => ({ online: true, close: async () => {} }),
    fetchImpl: async (url) => {
      if (url.endsWith("/" + slug))
        return Response.json({ slug, toolkit: { slug: "github" }, types: ["webhook"] });
      if (url.includes("/connected_accounts?")) {
        checks++;
        return Response.json({
          items: [
            {
              id: provider.config.accounts[0].connectedAccountId,
              user_id: "owner",
              toolkit: { slug: "github" },
              status: "ACTIVE",
            },
          ],
        });
      }
      assert(url.endsWith("/upsert"));
      return Response.json({ trigger_id: "ti_" + ++upserts, type: "webhook" });
    },
  });
  const h = await harness(t, {
    composio: provider,
    resolveReview: () => ({ fingerprint: "fake" }),
    generateReview: assert.fail,
  });
  const create = (equals) =>
    h.create({
      name: equals,
      source: { kind: "composio_trigger", account: "work", slug },
      predicate: { op: "new_event", field: "action", equals },
    });
  const a = await create("opened"),
    b = await create("edited");
  await Promise.all([h.enable(a), h.enable(b)]);
  assert.equal(checks, 4);
  assert.equal(upserts, 1);
  assert.equal(h.store.eventWatches("ti_1").length, 2);
  const push = {
    accountId: "ca_owner",
    userId: "owner",
    id: "one",
    triggerId: "ti_1",
    slug,
    occurredAt: h.now(),
    data: { action: "edited" },
  };
  for (let i = 0; i < 10; i++) h.service.acceptComposioEvent(push);
  assert.equal(h.store.history(a, {}).checks.length, 1);
  assert.equal(h.store.history(b, {}).checks.length, 1);
  assert.equal(h.store.history(b, {}).checks[0].outcome, "hit");
  await h.enable(a, false);
  assert.equal(h.store.eventWatches("ti_1").length, 1);
  await h.enable(b, false);
  assert.equal(h.store.eventWatches("ti_1").length, 0);
  await h.enable(a);
  assert.equal(upserts, 2);
  provider.config.accounts[0].connectedAccountId = "ca_replacement";
  await h.enable(await create("closed"));
  assert.equal(upserts, 3);
  assert(!provider.authorized(h.store.get(a)));
});

test("a foreground chat delays a large ordinary queue without consuming checks or starving it", async (t) => {
  let reads = 0;
  const h = await harness(t, {
    readProbe: async (definition, opts) => {
      if (!opts.preview) reads++;
      return { binding: { url: definition.source.url }, value: 2 };
    },
  });
  const ids = [];
  for (const value of [3, 4, 5, 6]) {
    const definition = rule(value);
    definition.source.url = "https://example" + value + ".org/test";
    ids.push(await h.create(definition));
  }
  for (const id of ids) await h.enable(id);
  const { runner } = h.service.followUps;
  runner.noteChat();
  const until = runner.chatUntil;
  await h.tick();
  assert.equal(reads, 0);
  runner.noteChat(until - 1);
  assert.equal(runner.chatUntil, until);
  for (const id of ids) assert.equal(h.store.history(id, {}).checks.length, 0);
  runner.chatUntil = 0;
  await h.tick();
  assert.equal(reads, 4);
});

test("mail pages share the agent budget with ordinary checks until canceled work actually settles", async (t) => {
  const gate = Promise.withResolvers();
  const reads = new Set();
  const h = await harness(t, {
    followUpStage: "B",
    readProbe: async (definition, opts) => {
      if (!opts.preview) {
        reads.add(definition.source.url);
        await gate.promise;
      }
      return { binding: { url: definition.source.url }, value: 99 };
    },
  });
  const ids = [];
  for (const value of [3, 4, 5, 6]) {
    const definition = rule(value);
    definition.source.url = "https://example" + value + ".org/test";
    ids.push(await h.create(definition));
  }
  for (const id of ids) await h.enable(id);
  const { followUps } = h.service;
  const { runner } = followUps;
  followUps.checkAccess = () => {};
  followUps.reader = (row) => ({
    async check() {
      await gate.promise;
      return { status: "more", mail: row.source };
    },
  });
  for (let n = 0; n <= 16; n++) {
    const profileId = n < 16 ? "p" : "q";
    h.store.followUps.create({
      id: "follow-" + n.toString(16).padStart(64, "0"),
      state: "waiting",
      nextDueAt: h.now() - 1,
      target: {
        kind: "chat",
        profileId,
        sessionKey: "session",
        sessionId: "chat",
        messageId: "prompt",
      },
      definition: { source: { kind: "composio_trigger" } },
      followUp: { name: "fixture", deadlineAt: h.now() + 60000 },
      source: { messageId: "abc", historyId: "92", email: "fixture@example.org" },
    });
  }
  const drain = () =>
    Promise.all([...runner.jobs.values(), ...h.service.tasks.values()].map((task) => task.promise));
  try {
    h.service.tick();
    await new Promise(setImmediate);
    const running = [...runner.jobs.values()];
    assert.equal(running.filter((job) => job.profileId === "p").length, 3);
    assert.equal(running.filter((job) => job.profileId === "q").length, 1);
    assert.equal(reads.size, 1);
    runner.abort(running.find((job) => job.profileId === "p").row.id);
    assert.equal(h.service.trackingCapacity("p"), false);
    assert.equal(h.service.trackingCapacity("q"), true);
  } finally {
    gate.resolve();
    await drain();
  }
  assert.equal(h.service.trackingCapacity("p"), true);
  for (let i = 0; i < 5 && reads.size < 4; i++) {
    h.service.tick();
    await drain();
  }
  assert.equal(reads.size, 4);
  assert.equal(h.messages.size, 0);
});

test("frequent wake calls can advance a timer but cannot keep pushing a blocked check back", async (t) => {
  let now = Date.now(),
    timer,
    ticks = 0;
  const h = await harness(t, {
    followUpStage: "B",
    now: () => now,
    setTimer: (run, delay) => (timer = { run, at: now + delay }),
    clearTimer: (old) => {
      if (timer === old) timer = null;
    },
  });
  const { service } = h;
  const { runner } = service.followUps;
  let due = now + 30000;
  runner.store.nextWake = () => due;
  runner.tick = () => {
    ticks++;
    due = null;
  };
  service.wake();
  assert.equal(timer.at, now + 30000);
  due = now;
  runner.capacityBlocked = true;
  service.wake();
  const deadline = now + 500;
  assert.equal(timer.at, deadline);
  for (let i = 0; i < 5; i++) {
    now += 100;
    service.wake();
    assert.equal(timer.at, deadline);
  }
  const { run } = timer;
  timer = null;
  run();
  assert.equal(ticks, 1);
  assert.equal(timer, null);
});

test("U47 long-run gate requires a real post-start kernel sleep/wake pair and both clocks", () => {
  const { verdict, realCycle, REQUIRED_MS } = require("./tracking-execution-soak.cjs");
  const complete = {
    elapsedMs: REQUIRED_MS,
    monotonicMs: REQUIRED_MS,
    recoveredCycles: 1,
    selfTest: false,
  };
  assert.equal(verdict(complete), "PASS");
  assert.equal(verdict({ ...complete, selfTest: true }), "SELF_TEST_ONLY");
  for (const patch of [
    { elapsedMs: REQUIRED_MS - 1 },
    { monotonicMs: REQUIRED_MS - 1 },
    { recoveredCycles: 0 },
  ]) {
    assert.equal(verdict({ ...complete, ...patch }), "INCOMPLETE");
  }
  assert(realCycle({ sleepAt: 12, wakeAt: 21 }, 10, 40, 11));
  for (const [sleepAt, wakeAt] of [
    [0, 0],
    [8, 11],
    [14, 12],
    [12, 41],
    [11, 21],
  ]) {
    assert(!realCycle({ sleepAt, wakeAt }, 10, 40, 21));
  }
});

test("lost access between a deadline and publication blocks that epoch atomically", async (t) => {
  let allowed = true;
  const h = await harness(t, { allowDirectory: () => allowed });
  const id = await h.create(missing(h.now() + 90000));
  await h.enable(id);
  await h.tick();
  await h.tick(60000);
  await h.tick(30000);
  const [event] = h.store.pending(h.now());
  assert.equal(h.store.get(id).state, "finishing");
  allowed = false;
  await h.tick();
  const watch = h.store.get(id);
  assert.equal(watch.state, "blocked");
  assert.equal(watch.reason, "WATCH_SOURCE_DENIED");
  assert.equal(watch.epoch, event.epoch + 1);
  assert.equal(h.store.event(event.id).state, "canceled");
  assert.equal(h.messages.size, 0);
});

for (const uncertain of [false, true]) {
  test(
    "exhausted delivery surfaces once and manual retry reconciles the original receipt, uncertain=" +
      uncertain,
    async (t) => {
      const h = await harness(t, {
        readProbe: async (definition) => ({ binding: { url: definition.source.url }, value: 1 }),
      });
      const id = await h.create({ ...rule(10), stopAfterDelivery: true });
      await h.enable(id);
      await h.tick();
      const watch = h.store.get(id);
      const [event] = h.store.pending(h.now());
      for (let i = 0; i < 4; i++) {
        assert.equal(h.store.trackingIssue(watch), null);
        h.store.settleDelivery(event, { reason: "WATCH_DELIVERY_UNAVAILABLE", uncertain });
      }
      assert.equal(h.store.trackingIssue(watch), "WATCH_DELIVERY_UNAVAILABLE");
      assert.equal(h.store.trackingIssue({ ...watch, epoch: watch.epoch + 1 }), null);
      assert.equal(h.store.event(event.id).state, uncertain ? "needs_verification" : "blocked");
      if (uncertain) {
        const panel = retryPanel(h, id, event.id);
        assert.equal((await panel.detail()).retryEventId, undefined);
        await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
      }
      await h.tick(86400000);
      assert.equal(h.messages.size, 0);
      if (uncertain) {
        const { watchNoticeEventId } = require("../app/agent-service/notice-delivery-controller");
        const noticeId = "notice-" + event.id;
        const messageId = watchNoticeEventId(id, noticeId);
        h.messages.set(messageId, {
          id: messageId,
          content: { proactiveNotice: { id: noticeId } },
        });
      }
      await h.call("watch.retryEvent", {
        watchId: id,
        eventId: event.id,
        expectedRevision: watch.revision,
        operationId: randomUUID(),
      });
      assert.equal(h.store.trackingIssue(watch), null);
      await h.tick();
      await h.tick();
      assert.equal(h.messages.size, 1);
      assert.equal(h.store.event(event.id).state, "published");
      assert.equal(h.store.get(id).state, "completed");
    },
  );
}

test("a failed review retains its evidence until explicit retry", async (t) => {
  const h = await harness(t, {
    resolveReview: () => ({ fingerprint: "mock" }),
    generateReview: async () => assert.fail(),
    readProbe: async (definition) => ({ binding: { url: definition.source.url }, value: 1 }),
  });
  const id = await h.create({ ...rule(10), action: "agent_review", stopAfterDelivery: true });
  await h.enable(id);
  await h.tick();
  const watch = h.store.get(id);
  const [event] = h.store.pendingReviews(h.now(), 1);
  h.store.claimReview(event.id, null, "WATCH_REVIEW_LIMITED");
  assert.equal(h.store.trackingIssue(watch), "WATCH_REVIEW_LIMITED");
  h.service.products.listAgentProfilesReadOnly = () => [
    { id: "p", enabled: true, agentId: "agent" },
  ];
  const { item } = await h.service.followUps.handle("followUp.detail", { agentId: "agent", id });
  const scoped = await h.service.followUps.handle("followUp.detail", {
    agentId: "agent",
    id,
    sessionKey: item.sessionKey,
  });
  assert.deepEqual(scoped.item, item);
  await assert.rejects(
    h.service.followUps.handle("followUp.detail", {
      agentId: "agent",
      id,
      sessionKey: "other-chat",
    }),
    { code: "WATCH_NOT_FOUND" },
  );
  assert.equal(item.state, "needs_attention");
  assert.equal(item.tracking.group, "attention");
  assert.equal(item.reason, "WATCH_REVIEW_LIMITED");
  await h.call("watch.retryEvent", {
    watchId: id,
    eventId: event.id,
    expectedRevision: watch.revision,
    operationId: randomUUID(),
  });
  assert.equal(h.store.trackingIssue(watch), null);
  assert.deepEqual(h.store.pendingReviews(h.now(), 1), [event]);
  h.store.claimReview(event.id, { fingerprint: "mock" });
  await h.service.close();
  await h.service.open();
  assert.equal(h.store.trackingIssue(watch), "WATCH_REVIEW_UNCERTAIN");
  assert.deepEqual(h.store.pendingReviews(h.now(), 1), []);
});

const followProtocol = require("../app/agent-service/follow-up-protocol");
function retryPanel(h, id, eventId) {
  h.service.products.listAgentProfilesReadOnly = () => [
    { id: "p", enabled: true, agentId: "agent" },
    { id: "other", enabled: true, agentId: "other-agent" },
  ];
  const request = async (method, input) => {
    const args = followProtocol.validateParams(method, { agentId: "agent", id, ...input });
    return followProtocol.validateResult(
      method,
      await h.service.followUps.handle(method, args),
      args,
    ).item;
  };
  const expectedRevision = h.store.get(id).revision;
  return {
    detail: () => request("followUp.detail"),
    retry: (patch) =>
      request("followUp.command", {
        action: "watch_retry",
        expectedRevision,
        operationId: randomUUID(),
        eventId,
        ...patch,
      }),
  };
}

test("panel retry rejects stale ownership, authorization, late notices and duplicate delivery", async (t) => {
  let allowed = true;
  const h = await harness(t, { allowDirectory: () => allowed });
  const id = await h.create(missing(h.now() + 90000));
  await h.enable(id);
  await h.tick();
  await h.tick(60000);
  await h.tick(30000);
  const [event] = h.store.pending(h.now());
  for (let n = 0; n < 4; n++)
    h.store.settleDelivery(event, { reason: "WATCH_DELIVERY_UNAVAILABLE" });
  const panel = retryPanel(h, id, event.id);
  const item = await panel.detail();
  assert.equal(item.retryEventId, event.id);
  assert(item.tracking.actions.includes("watch_retry"));
  const watch = h.store.get(id);
  assert.equal(h.store.trackingProblem({ ...watch, version: watch.version + 1 }), null);
  assert.equal(
    h.store.trackingProblem({ ...watch, target: { ...watch.target, sessionId: "replaced" } })
      .retryEventId,
    undefined,
  );
  await assert.rejects(panel.retry({ eventId: "bad" }), { code: "WATCH_INVALID" });
  await assert.rejects(panel.retry({ eventId: "0".repeat(64) }), { code: "REVISION_CONFLICT" });
  await assert.rejects(panel.retry({ agentId: "other-agent" }), { code: "WATCH_NOT_FOUND" });
  allowed = false;
  assert(!(await panel.detail()).tracking.actions.includes("watch_retry"));
  await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
  allowed = true;
  const { watchNoticeEventId } = require("../app/agent-service/notice-delivery-controller");
  const notice = watchNoticeEventId(id, "notice-" + event.id);
  h.messages.set(notice, { id: notice });
  await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
  h.messages.delete(notice);
  const operationId = randomUUID();
  const [one, two] = await Promise.all([
    panel.retry({ operationId }),
    panel.retry({ operationId }),
  ]);
  assert.deepEqual(one, two);
  assert.equal(one.revision, item.revision + 1);
  assert.equal(one.retryEventId, undefined);
  await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
  await h.tick();
  await h.tick();
  assert.equal(h.messages.size, 1);
  assert.equal(h.store.event(event.id).state, "published");
});

for (const reason of [
  "WATCH_REVIEW_INVALID",
  "WATCH_REVIEW_LIMITED",
  "WATCH_REVIEW_UNCERTAIN",
  "WATCH_SOURCE_DENIED",
  "WATCH_REVIEW_USAGE_UNKNOWN",
]) {
  test("panel retry only requeues definitively failed review evidence: " + reason, async (t) => {
    const h = await harness(t, {
      resolveReview: () => ({ fingerprint: "mock" }),
      generateReview: async () => assert.fail(),
      readProbe: async (definition) => ({ binding: { url: definition.source.url }, value: 1 }),
    });
    const id = await h.create({ ...rule(10), action: "agent_review", stopAfterDelivery: true });
    await h.enable(id);
    await h.tick();
    const [event] = h.store.pendingReviews(h.now(), 1);
    const claimed = h.store.claimReview(event.id, { fingerprint: "mock" });
    h.store.settleReview(event.id, claimed.review.operationId, {
      reason,
      uncertain: reason === "WATCH_REVIEW_UNCERTAIN",
    });
    const panel = retryPanel(h, id, event.id);
    const item = await panel.detail();
    const retryable = reason === "WATCH_REVIEW_INVALID";
    assert.equal(item.tracking.actions.includes("watch_retry"), retryable);
    if (!retryable) {
      await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
      assert.deepEqual(h.store.pendingReviews(h.now(), 1), []);
      return;
    }
    const operationId = randomUUID();
    await panel.retry({ operationId });
    const [next] = h.store.pendingReviews(h.now(), 1);
    assert.equal(next.id, event.id);
    assert.deepEqual(next.evidence, event.evidence);
    const second = h.store.claimReview(event.id, { fingerprint: "mock" });
    h.store.settleReview(event.id, second.review.operationId, { reason });
    await panel.retry({ operationId });
    await assert.rejects(panel.retry(), { code: "REVISION_CONFLICT" });
    assert.equal(h.store.event(event.id).state, "review_failed");
    const fresh = retryPanel(h, id, event.id);
    assert.equal((await fresh.detail()).retryEventId, event.id);
    const quota = h.store.db.prepare(
      "INSERT INTO review_attempts(operation_id,watch_id,profile_id,started_at) VALUES(?,?,?,?)",
    );
    for (let n = 0; n < 28; n++) quota.run(randomUUID(), id, "p", h.now());
    assert.equal((await fresh.detail()).retryEventId, undefined);
    await assert.rejects(fresh.retry(), { code: "REVISION_CONFLICT" });
  });
}

test("panel retry cannot resubmit an investigation version after an invalid model receipt", async (t) => {
  const { fixture } = require("./fixtures/follow-up-watch.cjs");
  const f = await fixture(t);
  await f.create({
    name: "诊断日志",
    source: { kind: "workspace_file", mode: "diagnose", path: "build.log" },
    predicate: { op: "stable_version" },
  });
  let calls = 0;
  f.service.generateReview = async (input) => {
    calls++;
    input.recordModel("fixture");
    return { model: "fixture", text: "invalid" };
  };
  await f.tick(null, 0);
  fs.writeFileSync(path.join(f.root, "build.log"), "isolated fixture\n");
  await f.tick();
  await f.tick();
  assert.equal(calls, 1);
  const item = await f.detail();
  assert.equal(item.reason, "WATCH_REVIEW_INVALID");
  assert(!item.tracking.actions.includes("watch_retry"));
  const event = f.store.db
    .prepare("SELECT id FROM events WHERE watch_id=? AND state='review_failed'")
    .get(f.id);
  assert(f.store.get(f.id).checkpoint.submitted.includes(f.store.event(event.id).evidence.version));
  await assert.rejects(
    f.service.followUps.handle("followUp.command", {
      agentId: item.agentId,
      id: f.id,
      expectedRevision: item.revision,
      operationId: randomUUID(),
      action: "watch_retry",
      eventId: event.id,
    }),
    { code: "REVISION_CONFLICT" },
  );
  await f.tick();
  assert.equal(calls, 1);
});

test("three consecutive checks are available to scalar tools and replay only", () => {
  const {
    toolDefinitions,
    toolArguments,
  } = require("../app/agent-service/condition-watch-protocol");
  const { evaluate, replayProbe } = require("../app/agent-service/condition-watch-probe");
  const sourceQuote = "连续三次变化到同一个新值才提醒";
  const definition = normalizeDefinition({
    ...rule(10),
    notifyIfInitiallyMatched: false,
    confirmation: 3,
    predicate: { op: "changed" },
  });
  for (const name of ["watch_prepare", "watch_create", "watch_update"]) {
    const { properties } = toolDefinitions.find((t) => t.name === name).inputSchema;
    assert.deepEqual(properties.definition.properties.confirmation.enum, [1, 2, 3]);
    if (name === "watch_prepare")
      assert.deepEqual(properties.amend.properties.confirmation.enum, [1, 2, 3]);
  }
  assert.equal(
    toolArguments("watch_create", { sourceQuote, definition }).definition.confirmation,
    3,
  );
  assert.equal(
    toolArguments("watch_prepare", { sourceQuote, amend: { confirmation: 3 } }).amend.confirmation,
    3,
  );
  for (const confirmation of [0, 4, 2.5, "3"]) {
    assert.throws(() => normalizeDefinition({ ...definition, confirmation }));
    assert.throws(() => toolArguments("watch_prepare", { sourceQuote, amend: { confirmation } }));
  }
  for (const other of [
    missing(Date.now() + 90000),
    { source: { kind: "feed", url: "https://example.org/rss" }, predicate: { op: "new_item" } },
    {
      source: { kind: "heartbeat_file", path: "beat" },
      predicate: { op: "stale_for", durationMs: 60000 },
    },
    {
      source: { kind: "log_file", path: "build.log" },
      predicate: { op: "new_line", contains: "error" },
    },
  ]) {
    normalizeDefinition({ name: "test", ...other });
    assert.throws(() => normalizeDefinition({ name: "test", ...other, confirmation: 3 }));
  }
  let checkpoint;
  const values = ["A", "B", "B", "C", "C", "A", "D", "D", "D", "D"];
  const outcomes = values.map((value, i) => {
    const result = evaluate(definition, checkpoint, { value }, 60000 * i);
    checkpoint = result.checkpoint;
    if (result.evidence)
      assert.deepEqual(result.evidence, { previous: "A", value: "D", unit: null });
    return result.outcome;
  });
  assert.deepEqual(outcomes, [
    "seed",
    "silent",
    "silent",
    "silent",
    "silent",
    "silent",
    "silent",
    "silent",
    "hit",
    "silent",
  ]);
  assert.equal(replayProbe(definition, "hit", Date.now()).outcome, "hit");
  assert.equal(replayProbe(definition, "silent", Date.now()).outcome, "silent");
});

for (const interruption of ["restart", "interrupted", "failure", "invalid", "recovered"]) {
  test("three consecutive threshold matches with " + interruption, async (t) => {
    let value = 8;
    const h = await harness(t, {
      readProbe: async (definition) => {
        if (value === "offline") throw new Error("offline");
        return { binding: { url: definition.source.url }, value, validator: { etag: '"price"' } };
      },
    });
    const id = await h.create({ ...rule(10), intervalMs: 60000, confirmation: 3 });
    await h.enable(id);
    await h.tick();
    value = 7;
    await h.tick(60000);
    assert.equal(h.store.get(id).checkpoint.pending.count, 2);
    assert.equal(h.store.get(id).checkpoint.validator, null);
    if (interruption === "restart" || interruption === "interrupted") {
      await h.service.close();
      if (interruption === "interrupted")
        assert(h.store.claim(id, h.now(), randomUUID(), randomUUID()).start);
      h.store.close();
      h.store.open();
      await h.service.open();
    } else {
      value =
        interruption === "failure" ? "offline" : interruption === "invalid" ? "wrong type" : 11;
      await h.tick(60000);
    }
    if (interruption !== "restart") {
      assert.equal(h.store.get(id).checkpoint.pending, null);
      value = 9;
      await h.tick(60000);
      value = 8;
      await h.tick(60000);
    }
    assert.equal(h.store.get(id).checkpoint.pending.count, 2);
    assert.equal(h.store.pending(h.now()).length, 0);
    value = 6;
    await h.tick(60000);
    assert.equal(h.store.pending(h.now()).length, 1);
    await h.tick();
    await h.tick(60000);
    await h.tick();
    assert.equal(h.messages.size, 1);
  });
}
