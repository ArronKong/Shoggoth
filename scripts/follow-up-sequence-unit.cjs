"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  digest,
  normalizeDefinition,
  toolArguments,
} = require("../app/agent-service/condition-watch-protocol");
const { watchNoticeEventId } = require("../app/agent-service/notice-delivery-controller");
const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");
const { fixture, agentId, profileId } = require("./fixtures/follow-up-mail-service.cjs");

const event = (watchId) => ({ kind: "event", watchId });
const time = (at) => ({ kind: "time", at });
const quote = "帮我分阶段跟进版本发布，到点再看一次进展。";
const rule = (h, steps) => ({
  kind: "sequence",
  name: "版本发布",
  timeZone: "Asia/Shanghai",
  deadlineAt: h.service.now() + 60_000,
  steps,
});
const prepare = (h, steps) =>
  h.prepare(h.turn(quote), { sourceQuote: quote, followUp: rule(h, steps) });
const create = async (h, steps) => {
  const setup = await prepare(h, steps);
  assert(setup.needsConfirmation && setup.confirmationQuestionId);
  return (await h.activate(h.turn("确认"), setup)).followUp;
};
const replan = (h, row, steps, sourceQuote = "把接下来的检查时间改到稍后") =>
  h.turn(sourceQuote)("watch_update", {
    sourceQuote,
    watchId: row.id,
    expectedRevision: row.revision,
    followUp: { action: "replan", steps },
  });

// Synthetic source, real watch writer, review reservation and receipt commit.
// Keep its automatic poll outside the test window. Never access the network.
function source(h, override = {}) {
  const store = h.service.store,
    now = h.service.now();
  h.turn("帮我盯版本发布");
  const target = {
    kind: "chat",
    sessionKey: h.session.sessionKey,
    sessionId: h.session.id,
    profileId,
    messageId: h.events.at(-1).id,
    ...override,
  };
  const id = "watch-" + digest(randomUUID());
  const definition = normalizeDefinition({
    name: "版本发布",
    source: { kind: "public_json", url: "https://example.org/" + id, path: ["version"] },
    predicate: { op: "changed" },
    intervalMs: 3600000,
  });
  const draft = store.operation("create:" + id, id, [], () => store.create(id, definition, target));
  const tested = store.saveTest(id, draft.revision, draft.epoch, {
    ok: true,
    expiresAt: now + 10000,
    epoch: draft.epoch,
    version: draft.version,
    binding: { url: definition.source.url },
  });
  const active = store.operation("enable:" + id, id, [], () => store.setEnabled(tested, true));
  store.defer(active, now + 3600000, null);
  const hit = () => {
    const { check } = store.claim(id, h.service.now(), digest(randomUUID()));
    const row = store.settle(check, {
      outcome: "hit",
      evidence: { value: "synthetic" },
      checkpoint: {},
    });
    const claimed = store.claimReview(row.id, { fingerprint: h.state.model });
    return store.settleReview(row.id, claimed.review.operationId, {
      decision: "report",
      note: "new version",
    });
  };
  const publish = (row) =>
    store.settleDelivery(row, {
      receipt: { kind: "chat", messageId: watchNoticeEventId(id, "notice-" + row.id) },
    });
  return { id, hit, publish };
}

test("D1 first published mail or watch fact selects one authorized continuation across restarts", async (t) => {
  for (const alternate of [true, false]) {
    const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
    const mail = await h.create(),
      release = source(h),
      primary = source(h),
      secondary = source(h);
    const steps = [
      { ...event(release.id), orWatchId: mail, orNextWatchId: secondary.id },
      event(primary.id),
    ];
    const task = await create(h, steps);
    const first = await h.detail(task.id);
    assert.match(first.sequence.steps[0].name, /① 版本发布 \/ ② 跟进报价/);
    assert.doesNotMatch(JSON.stringify(first), /orWatch|epoch|orNext/);
    await h.command(first, "pause");
    await h.restart();
    await h.command(await h.detail(task.id), "resume");
    const hit = release.hit();
    if (!alternate) release.publish(hit);
    h.reply();
    h.push();
    await h.tick();
    release.publish(hit);
    const waiting = await h.detail(task.id);
    assert.equal(waiting.stepsDone, 1);
    const [next, ignored] = alternate ? [secondary, primary] : [primary, secondary];
    assert.deepEqual(
      waiting.sequence.steps.map((s) => s.watchId),
      [alternate ? mail : release.id, next.id],
    );
    ignored.publish(ignored.hit());
    h.service.store.delete(h.service.store.get(ignored.id));
    await h.restart();
    assert.deepEqual(await h.detail(task.id), waiting);
    next.publish(next.hit());
    await h.tick();
    const result = await h.detail(task.id);
    assert.equal(result.state, "completed");
    assert.equal(result.sequence.wakes, 2);
    assert.equal(h.seen.length, 1);
    assert.deepEqual(h.observed, []);
  }
});

test("D1 conditional event pairs validate both paths, fence withdrawal and retain the same wake limit", async (t) => {
  const h = await fixture(t);
  const a = source(h),
    b = source(h),
    c = source(h),
    d = source(h);
  const branch = { ...event(a.id), orWatchId: b.id, orNextWatchId: d.id };
  const steps = [branch, event(c.id)];
  for (const invalid of [
    [branch, time(h.service.now() + 200)],
    [{ ...event(a.id), orWatchId: b.id }, event(c.id)],
    [{ ...branch, orWatchId: a.id }, event(c.id)],
    [branch, event(d.id)],
    [branch, branch, event(c.id)],
  ])
    await assert.rejects(prepare(h, invalid), { code: "WATCH_INVALID" });
  await assert.rejects(
    prepare(h, [{ ...branch, orNextWatchId: source(h, { sessionId: "other" }).id }, event(c.id)]),
    { code: "WATCH_SOURCE_DENIED" },
  );
  const followUp = { ...rule(h, steps), maxWakes: 1 };
  const setup = await h.prepare(h.turn(quote), { sourceQuote: quote, followUp });
  const task = (await h.activate(h.turn("确认"), setup)).followUp;
  b.publish(b.hit());
  const paused = await h.detail(task.id);
  assert.equal(paused.reason, "WATCH_BUDGET_EXHAUSTED");
  assert.equal(paused.sequence.steps[1].watchId, d.id);
  await h.command(paused, "resume");
  const pending = await create(h, steps);
  h.service.store.delete(h.service.store.get(d.id));
  for (const id of [task.id, pending.id])
    assert.equal((await h.detail(id)).state, "needs_attention");
});

test("D1 two real receipt transactions, a revised timer, model switch and restarts advance one plan in order", async (t) => {
  const h = await fixture(t),
    s = source(h),
    now = h.service.now();
  const first = await create(h, [event(s.id), time(now + 1000), event(s.id)]);
  assert.equal(first.nextStep, "event");
  assert.equal(first.stepsTotal, 3);
  const [plan, sourceItem] = (await h.invoke("followUp.list")).items;
  const { tracking, ...base } = plan;
  assert.deepEqual(base, first);
  assert.equal(tracking.group, "active");
  assert.equal(sourceItem.id, s.id);
  const hit = s.hit();
  assert.equal((await h.detail(first.id)).stepsDone, 0);
  s.publish(hit);
  s.publish(hit);
  const one = await h.detail(first.id);
  assert.equal(one.stepsDone, 1);
  assert.equal(one.nextCheckAt, now + 1000);
  h.advance(20);
  const amended = (await replan(h, one, [time(now + 2500), event(s.id)])).followUp;
  assert.equal(amended.nextCheckAt, now + 2500);
  await assert.rejects(replan(h, one, [event(s.id)]), { code: "REVISION_CONFLICT" });
  h.state.model = "new-model";
  const early = s.hit();
  await h.restart();
  h.advance(2479);
  await h.tick();
  assert.equal(h.notices().length, 0);
  h.advance(1);
  await h.tick();
  const two = await h.detail(first.id);
  assert.equal(two.stepsDone, 2);
  assert.equal(two.nextStep, "event");
  assert.equal(h.notices().length, 1);
  assert.match(h.notices()[0].content.text, /2\/3/);
  s.publish(early);
  assert.equal((await h.detail(first.id)).stepsDone, 2);
  h.advance(1);
  s.publish(s.hit());
  await h.restart();
  await h.tick();
  const done = await h.detail(first.id);
  assert.equal(done.state, "completed");
  assert.equal(done.stepsDone, 3);
  assert.equal(done.nextStep, null);
  assert.equal(done.sequence.wakes, 3);
  assert.deepEqual(
    done.sequence.steps.map((s) => s.completedAt),
    [now, now + 2500, now + 2501],
  );
  assert.equal(h.notices().length, 2);
  assert.match(h.notices()[1].content.text, /3\/3/);
  const call = h.turn("我的计划怎样了");
  const { tracking: finalTracking, ...completed } = done;
  assert.equal(finalTracking.group, "history");
  assert.equal(finalTracking.timeline.filter((e) => e.kind === "step").length, 3);
  assert.deepEqual((await call("watch_get", { watchId: first.id })).followUp, completed);
  const page = await call("watch_history", { watchId: first.id, limit: 1 });
  assert.equal(page.steps[0].completedAt, now + 2501);
  assert.equal(page.nextCursor, 2);
  await h.restart();
  await h.tick();
  assert.equal(h.notices().length, 2);
  assert.deepEqual(h.observed, []);
  assert.deepEqual(h.seen, []);
  assert.deepEqual(
    (await h.invoke("followUp.list")).items.map((row) => row.id),
    [s.id],
  );
  assert.deepEqual(
    (await h.invoke("followUp.list", { view: "history" })).items.map((row) => row.id),
    [first.id],
  );
});

test("D1 times are bounded and ordered, no step can request a tool, body or new source", async (t) => {
  const h = await fixture(t),
    now = h.service.now(),
    s = source(h);
  for (const steps of [
    [time(now + 1)],
    [time(now + 2), time(now + 1)],
    [time(now - 1), event(s.id)],
    [event(s.id), time(now + 60000)],
    [event(s.id), { kind: "send" }],
    [{ ...event(s.id), body: "text" }, time(now + 1)],
    Array(13).fill(event(s.id)),
  ])
    await assert.rejects(prepare(h, steps), { code: "WATCH_INVALID" });
  const task = await create(h, [event(s.id), time(now + 1)]);
  assert.throws(() =>
    validateParams("followUp.command", {
      agentId,
      id: task.id,
      action: "replan",
      expectedRevision: 1,
      operationId: randomUUID(),
      steps: [time(now + 2)],
    }),
  );
  assert.throws(() =>
    toolArguments("watch_update", {
      watchId: task.id,
      expectedRevision: 1,
      sourceQuote: quote,
      followUp: { action: "replan", steps: [time(now + 2)], account: "other" },
    }),
  );
  const detail = await h.detail(task.id);
  for (const extra of [
    { draft: {} },
    { stepsDone: 1 },
    { nextStep: "time" },
    { sequence: { ...detail.sequence, maxWakes: 999 } },
    {
      sequence: {
        ...detail.sequence,
        steps: [{ ...detail.sequence.steps[0], epoch: 1 }, detail.sequence.steps[1]],
      },
    },
  ])
    assert.throws(() =>
      validateResult(
        "followUp.detail",
        { item: { ...detail, ...extra } },
        { agentId, id: task.id },
      ),
    );
  assert.equal(h.f.signal(task.id, 1, "spoof"), false);
  assert.equal(h.f.claim(h.f.get(task.id), now), null);
  await assert.rejects(h.command(task, "edit", { body: "x" }), { code: "REVISION_CONFLICT" });
  await assert.rejects(prepare(h, [event(task.id), time(now + 2)]), {
    code: "WATCH_SOURCE_DENIED",
  });
});

test("D1 a late hit from a paused or superseded time window cannot count even within one clock tick", async (t) => {
  const h = await fixture(t),
    s = source(h);
  const previous = s.hit();
  const task = await create(h, [event(s.id), event(s.id)]);
  s.publish(previous);
  assert.equal((await h.detail(task.id)).stepsDone, 0);
  const operationId = randomUUID();
  const paused = await h.command(task, "pause", { operationId });
  assert.deepEqual(await h.command(task, "pause", { operationId }), paused);
  await assert.rejects(h.command(task, "cancel", { operationId }), {
    code: "FOLLOW_UP_OPERATION_CONFLICT",
  });
  const late = s.hit();
  await h.restart();
  const resumed = await h.command(paused, "resume");
  s.publish(late);
  assert.equal((await h.detail(task.id)).stepsDone, 0);
  const old = s.hit(),
    newer = s.hit();
  s.publish(newer);
  s.publish(old);
  const one = await h.detail(task.id);
  assert.equal(one.stepsDone, 1);
  await assert.rejects(h.command(resumed, "cancel"), { code: "REVISION_CONFLICT" });
  const canceled = await h.command(one, "cancel");
  s.publish(s.hit());
  h.advance(80_000);
  await h.tick();
  assert.equal(canceled.state, "canceled");
  assert.equal((await h.detail(task.id)).stepsDone, 1);
  assert.equal(h.notices().length, 0);
});

test("D1 the sequence waits for the chat receipt, authors progress without rereading Gmail", async (t) => {
  const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
  const id = await h.create(),
    now = h.service.now();
  const task = await create(h, [event(id), time(now + 40_000)]);
  h.state.interrupt = true;
  h.reply();
  h.push();
  await h.tick();
  assert.equal(h.notices().length, 1);
  assert.equal((await h.detail(task.id)).stepsDone, 0);
  h.state.interrupt = false;
  h.advance(30_000);
  await h.restart();
  await h.tick();
  assert.equal((await h.detail(task.id)).stepsDone, 1);
  assert.equal(h.notices().length, 1);
  h.advance(10_000);
  await h.tick();
  assert.equal((await h.detail(task.id)).state, "completed");
  assert.equal(h.notices().length, 2);
  assert.deepEqual(
    h.noticesAuthored.map((n) => n.kind),
    ["reply", "sequence"],
  );
  assert.deepEqual(h.notices()[1].content.watchProgress.steps, {
    done: 2,
    total: 2,
    next: "finished",
  });
  assert.deepEqual(h.notices()[1].content.proactiveNotice.sources, []);
  assert.deepEqual(h.observed, []);
  assert.equal(h.seen.length, 1);
  assert.deepEqual(h.saved, ["subscribe"]);
});

test("D1 rejects stale confirmation, foreign/private sessions, unauthorized grants, withdrawn quotes and silent sources", async (t) => {
  const h = await fixture(t, { rule: { onReply: "close_quietly", ifNoReply: "remind" } });
  const silent = await h.create(),
    now = h.service.now();
  for (const id of [
    silent,
    source(h, { sessionId: "foreign" }).id,
    source(h, { profileId: "foreign" }).id,
    source(h, { sessionKey: "another" }).id,
    source(h, { messageId: null }).id,
  ]) {
    await assert.rejects(prepare(h, [event(id), time(now + 500)]), { code: "WATCH_SOURCE_DENIED" });
  }
  const s = source(h);
  const setup = await prepare(h, [event(s.id), time(now + 500)]);
  h.state.private = true;
  await assert.rejects(h.activate(h.turn("确认"), setup), { code: "WATCH_ACCESS_DENIED" });
  h.state.private = false;
  const store = h.service.store;
  store.operation("stop:" + s.id, s.id, [], () => store.setEnabled(store.get(s.id), false));
  await assert.rejects(h.activate(h.turn("确认"), setup), { code: "WATCH_SOURCE_DENIED" });
  const task = await create(h, [time(now + 10), time(now + 50)]);
  const newSource = source(h);
  await assert.rejects(replan(h, task, [event(newSource.id)]), { code: "WATCH_SETUP_QUOTE" });
  const changed = (await replan(h, task, [event(newSource.id)], "改为等版本发布")).followUp;
  h.service.withdrawSource({ profileId, sessionId: h.session.id, eventId: h.events.at(-1).id });
  assert.equal((await h.detail(changed.id)).state, "canceled");
  const mail = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
  const mailId = await mail.create();
  mail.state.allowed = false;
  await assert.rejects(prepare(mail, [event(mailId), time(mail.service.now() + 2000)]), {
    code: "WATCH_SOURCE_DENIED",
  });
});

test("D1 source withdrawal prevents stale delivery, user may replace remaining steps with a new authorized plan", async (t) => {
  const h = await fixture(t),
    s = source(h),
    now = h.service.now();
  const task = await create(h, [time(now + 10), event(s.id)]);
  h.advance(10);
  await h.tick();
  const store = h.service.store;
  store.operation("stop:" + s.id, s.id, [], () => store.setEnabled(store.get(s.id), false));
  const stopped = await h.detail(task.id);
  assert.equal(stopped.state, "needs_attention");
  assert.equal(stopped.nextCheckAt, null);
  await assert.rejects(h.command(stopped, "retry"), { code: "WATCH_SOURCE_DENIED" });
  await replan(h, stopped, [time(now + 20)]);
  h.advance(10);
  await h.tick();
  const done = await h.detail(task.id);
  assert.equal(done.state, "completed");
  assert.deepEqual(
    done.sequence.steps.map((s) => s.completedAt),
    [now + 10, now + 20],
  );
});

test("D1 direct watch edits and dependent plan invalidation share one rollback boundary", async (t) => {
  for (const action of ["update", "pause", "delete"]) {
    const h = await fixture(t),
      s = source(h),
      store = h.service.store;
    const task = await create(h, [event(s.id), time(h.service.now() + 2000)]);
    const original = store.get(s.id),
      before = h.f.get(task.id);
    const mutate = () =>
      action === "delete"
        ? store.delete(original)
        : action === "pause"
          ? store.setEnabled(original, false)
          : store.update(original, {
              ...original.definition,
              source: { ...original.definition.source, path: ["newVersion"] },
            });
    store.db.exec(`CREATE TEMP TRIGGER interrupt_watch_write BEFORE ${action === "delete" ? "DELETE" : "UPDATE"} ON watches
      BEGIN SELECT RAISE(ABORT, 'interrupted source write'); END`);
    assert.throws(mutate, /interrupted source write/);
    assert.deepEqual(store.get(s.id), original);
    assert.deepEqual(h.f.get(task.id), before);
    assert.equal(store.isDeleted(s.id), false);
    store.db.exec("DROP TRIGGER interrupt_watch_write");
    mutate();
    assert.equal(h.f.get(task.id).state, "needs_attention");
    assert.equal(h.f.get(task.id).reason, "WATCH_SOURCE_DENIED");
    assert.equal(store.isDeleted(s.id), action === "delete");
  }
});

test("D1 bounded wakes require explicit continuation and deadline never marks missing work done", async (t) => {
  const h = await fixture(t),
    s = source(h),
    now = h.service.now();
  const followUp = { ...rule(h, [event(s.id), time(now + 2000), event(s.id)]), maxWakes: 1 };
  const setup = await h.prepare(h.turn(quote), { sourceQuote: quote, followUp });
  assert.equal(setup.preview.maxWakes, 1);
  const task = (await h.activate(h.turn("确认"), setup)).followUp;
  s.publish(s.hit());
  await h.restart();
  const paused = await h.detail(task.id);
  assert.equal(paused.reason, "WATCH_BUDGET_EXHAUSTED");
  assert.equal(paused.state, "paused");
  assert.equal(paused.sequence.wakes, 1);
  await h.command(paused, "resume");
  assert.equal((await h.detail(task.id)).sequence.wakes, 0);
  h.advance(60_010);
  await h.tick();
  const done = await h.detail(task.id);
  assert.equal(done.state, "completed");
  assert.equal(done.reason, "deadline");
  assert.equal(done.stepsDone, 2);
  assert.equal(done.sequence.steps[2].completedAt, null);
  assert.equal(h.notices().length, 1);
  assert.match(h.notices()[0].content.text, /剩余步骤未完成/);
  assert.deepEqual(h.notices()[0].content.watchProgress.steps, {
    done: 2,
    total: 3,
    next: "expired",
  });
  assert.deepEqual(h.notices()[0].content.watchProgress.pending, ["remaining_steps_expired"]);
  s.publish(s.hit());
  await h.tick();
  assert.deepEqual(await h.detail(task.id), done);
});

test("D1 stage rollback pauses the plan, restore needs an explicit resume, interrupted publication is idempotent", async (t) => {
  const h = await fixture(t),
    now = h.service.now();
  const task = await create(h, [time(now + 1000), time(now + 2000)]);
  h.api.canDraft = false;
  await h.restart();
  h.advance(1500);
  await h.tick();
  assert.equal((await h.detail(task.id)).reason, "FOLLOW_UP_DISABLED");
  h.api.canDraft = true;
  await h.restart();
  const paused = await h.detail(task.id);
  assert.equal(paused.state, "paused");
  assert.equal(paused.reason, "paused");
  await h.command(paused, "resume");
  h.state.interrupt = true;
  h.advance(1000);
  await h.tick();
  assert.equal(h.notices().length, 1);
  h.state.interrupt = false;
  h.advance(30_000);
  await h.restart();
  await h.tick();
  assert.equal(h.f.get(task.id).outbox.state, "published");
  assert.equal(h.notices().length, 1);
  assert.deepEqual(h.desktop, []);
});

test("D1 original chat creates a watch and a plan, a dismissed hit is ignored, and two reports complete across a model switch", async (t) => {
  const h = await fixture(t);
  const { probe } = require("../app/agent-service/condition-watch-probe");
  const url = "https://example.org/releases.json";
  const sourceQuote = "盯着 " + url + " 的版本号变化";
  const observed = [];
  let version = 0;
  h.service.readProbe = (definition, options) =>
    probe(definition, {
      ...options,
      request: async (requested) => {
        assert.equal(requested, url);
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ version })),
        };
      },
    });
  const author = h.service.generateReview;
  h.service.generateReview = async (input) => {
    if (input.operationId.startsWith("watch-notice-")) return author(input);
    assert(!input.tools);
    const { id } = JSON.parse(input.prompt.split("Evidence (JSON): ").at(-1));
    input.assertCurrent();
    input.recordModel(h.state.model);
    observed.push(h.state.model);
    return {
      model: h.state.model,
      text: JSON.stringify({
        decision: version === 1 ? "dismiss" : "report",
        evidenceIds: [id],
        note: "发布版本 " + version,
      }),
    };
  };
  const { watch } = await h.turn(sourceQuote)("watch_create", {
    sourceQuote,
    definition: {
      name: "版本发布",
      source: { kind: "public_json", url, path: ["version"] },
      predicate: { op: "changed" },
      intervalMs: 60_000,
    },
  });
  assert.equal(watch.state, "enabled");
  const now = h.service.now();
  const followUp = {
    ...rule(h, [event(watch.id), time(now + 180000), event(watch.id)]),
    deadlineAt: now + 900000,
  };
  const setup = await h.prepare(h.turn(quote), { sourceQuote: quote, followUp });
  const yes = h.turn("确认");
  const { followUp: task } = await h.activate(yes, setup);
  assert.equal((await h.activate(yes, setup)).followUp.id, task.id);
  const step = async (newVersion, interval) => {
    version = newVersion;
    h.advance(interval);
    for (let cycle = 0; cycle < 4; cycle++) {
      h.service.tick();
      await Promise.all(
        [
          ...h.service.tasks.values(),
          ...h.service.reviews.values(),
          ...h.api.runner.jobs.values(),
        ].map((job) => job.promise),
      );
    }
    return h.detail(task.id);
  };
  await step(0, 1000);
  assert.equal((await step(1, 59000)).stepsDone, 0);
  assert.equal((await step(2, 60000)).stepsDone, 1);
  h.state.model = "changed";
  await h.restart();
  assert.equal((await step(2, 60000)).stepsDone, 2);
  assert.equal((await step(3, 60000)).state, "completed");
  assert.deepEqual(observed, ["model", "model", "changed"]);
  assert.equal(h.notices().length, 4);
  assert.equal(
    h.notices().every((n) => n.sessionId === h.session.id),
    true,
  );
  assert.equal(h.f.progress(h.f.get(task.id)).notices, 2);
  assert.equal(h.f.progress(h.f.get(task.id)).modelCallsToday, 2);
  assert.deepEqual(
    h.noticesAuthored.map((n) => n.model),
    ["changed", "changed"],
  );
});

test("D1 mail received while the plan was paused cannot advance it on later reconciliation", async (t) => {
  const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
  const mail = await h.create(),
    task = await create(h, [event(mail), time(h.service.now() + 50_000)]);
  const paused = await h.command(task, "pause");
  h.advance(1000);
  h.reply();
  h.advance(1000);
  await h.command(paused, "resume");
  h.push();
  await h.tick();
  assert.equal((await h.detail(mail)).state, "completed");
  assert.equal((await h.detail(task.id)).state, "needs_attention");
  assert.equal((await h.detail(task.id)).stepsDone, 0);
  assert.equal(h.notices().length, 1);
});

test("D1 withdrawing a bound mail request stops dependent automatic wakes", async (t) => {
  const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
  const mail = await h.create(),
    task = await create(h, [event(mail), time(h.service.now() + 50_000)]);
  h.service.withdrawSource({
    profileId,
    sessionId: h.session.id,
    eventId: h.f.get(mail).target.messageId,
  });
  await h.restart();
  h.advance(61_000);
  await h.tick();
  assert.equal((await h.detail(task.id)).state, "needs_attention");
  assert.equal((await h.detail(task.id)).nextCheckAt, null);
  assert.equal(h.notices().length, 0);
});

test("A cadence amendment preserves the sequence and a subsequent panel edit keeps its original chat receipt", async (t) => {
  const h = await fixture(t),
    primary = source(h),
    other = source(h);
  const plan = await create(h, [event(primary.id), event(other.id)]);
  const store = h.service.store;
  const before = store.get(primary.id);
  h.turn("改成每隔十二分钟检查一次");
  const amended = store.replan(
    before,
    { ...before.definition, intervalMs: 720000 },
    h.events.at(-1).id,
    ["intervalMs"],
  );
  assert.equal(amended.epoch, before.epoch);
  assert.equal(amended.version, before.version);
  assert.equal(store.followUps.get(plan.id).state, "waiting");
  const renamed = store.update(amended, { ...amended.definition, name: "更名" });
  assert.deepEqual(store.trackingChanges(primary.id), ["intervalMs"]);
  const history = store.trackingDetail(renamed).timeline.filter((e) => e.kind === "updated");
  assert.deepEqual(
    history.map((e) => e.summary),
    ["name", "intervalMs"],
  );
  await h.restart();
  assert.equal((await h.detail(plan.id)).tracking.group, "active");
  assert.deepEqual(store.trackingChanges(primary.id), ["intervalMs"]);
});

test("Amending a source invalidates dependent steps in the same transaction and requires rebinding", async (t) => {
  const h = await fixture(t),
    primary = source(h),
    other = source(h);
  const plan = await create(h, [event(primary.id), event(other.id)]);
  const store = h.service.store;
  const prior = store.get(primary.id);
  h.turn("改成只监控符合条件的版本");
  const id = h.events.at(-1).id;
  const updated = { ...prior.definition, predicate: { op: "equals", value: "v2" } };
  const apply = () => store.replan(prior, updated, id, ["predicate"]);
  assert.throws(
    () =>
      store.operation("rollback-epoch", primary.id, [], () => {
        apply();
        assert.equal(store.followUps.get(plan.id).state, "needs_attention");
        throw Error("abort");
      }),
    /abort/,
  );
  assert.equal(store.followUps.get(plan.id).state, "waiting");
  assert.equal(store.get(primary.id).epoch, prior.epoch);
  apply();
  assert.equal(store.get(primary.id).epoch, prior.epoch + 1);
  assert.equal((await h.detail(plan.id)).tracking.group, "attention");
  await h.restart();
  const suspended = await h.detail(plan.id);
  assert.equal(suspended.reason, "WATCH_SOURCE_DENIED");
  assert.equal(suspended.stepsDone, 0);
});
