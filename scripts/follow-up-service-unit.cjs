"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { toolArguments, digest } = require("../app/agent-service/condition-watch-protocol");
const { isPublishedNoticeEvent } = require("../app/agent-service/notice-delivery-controller");
const {
  agentId,
  profileId,
  request,
  body,
  draft,
  analysis,
  fixture,
  approvalRule,
  deliveryFixture,
} = require("./fixtures/follow-up-mail-service.cjs");

test("off and read-only stages, non-chat sessions and fake approval inputs fail closed", async (t) => {
  const off = await fixture(t, { stage: "off" });
  assert.deepEqual(await off.invoke("followUp.list"), { supported: false, items: [] });
  await assert.rejects(off.create(), { code: "WATCH_UNAVAILABLE" });
  const read = await fixture(t, { stage: "A" });
  await assert.rejects(read.create(), { code: "WATCH_REVIEW_UNAVAILABLE" });
  read.state.private = true;
  await assert.rejects(read.create(), { code: "WATCH_ACCESS_DENIED" });
  for (const fields of [
    { action: "approve" },
    { action: "edit", body: "replace" },
    { action: "retry", account: "other" },
  ]) {
    assert.throws(
      () =>
        toolArguments("watch_update", {
          sourceQuote: "同意",
          watchId: "follow-" + "1".repeat(64),
          expectedRevision: 1,
          followUp: fields,
        }),
      { code: "WATCH_INVALID" },
    );
  }
  assert.throws(() =>
    toolArguments("watch_prepare", { sourceQuote: "申请", definition: {}, followUp: read.rule }),
  );
  assert.throws(() =>
    toolArguments("watch_prepare", {
      sourceQuote: "申请",
      followUp: { ...read.rule, ifNoReply: "draft_for_approval" },
    }),
  );
  assert.throws(() =>
    toolArguments("watch_prepare", {
      sourceQuote: "申请",
      followUp: { ...read.rule, timeZone: "+08:00" },
    }),
  );
  assert.deepEqual(read.saved, []);
});

test("cross-thread status requires a user turn, matching workspace and current access to the originating conversation", async (t) => {
  const { service, session, create, state } = await fixture(t);
  await create();
  session.workspace = "/work";
  const report = { ...session, id: randomUUID(), sessionKey: randomUUID() };
  service.sessions.getSession = (key) => (key === report.sessionKey ? report : session);
  service.getRunSessionKey = (run) => run.sourceId;
  service.sessions.getCronSessionOrigin = (key) =>
    key === report.sessionKey ? { cronJobId: "report" } : null;
  const run = {
    source: "chat",
    profileId,
    id: randomUUID(),
    status: "running",
    sourceId: report.sessionKey,
    workspace: report.workspace,
    idempotencyKey: "shoggoth:chat-send:send-" + "a".repeat(64),
  };
  const list = async (overrides = {}) =>
    (await service.tool("watch_list", {}, { run: { ...run, ...overrides }, assertCurrent() {} }))
      .otherConversations?.currentTasks;
  const getEvent = service.transcripts.getEvent;
  const message = {
    kind: "user",
    runId: run.id,
    content: { operationId: run.idempotencyKey.split(":").at(-1) },
  };
  service.transcripts.getEvent = (p, id, eventId) =>
    id === report.id ? message : getEvent(p, id, eventId);
  assert.deepEqual(await list(), [{ kind: "gmail_reply", state: "waiting", count: 1 }]);
  message.contextExcluded = true;
  assert.equal(await list(), undefined);
  message.contextExcluded = false;
  service.recallPolicy = {
    snapshot: () => ({ isEventVisible: (event) => event.runId === run.id }),
  };
  assert.equal(await list(), undefined, "forgetting the commission hides the count");
  service.recallPolicy = undefined;
  assert.equal(await list({ id: randomUUID() }), undefined);
  const original = message.content.operationId;
  for (const prefix of ["ui-operation", "watch-connect", "mcp-request", "bg-send", "bg-steer"]) {
    message.content.operationId = prefix + "-" + randomUUID();
    assert.equal(
      await list({ idempotencyKey: "shoggoth:chat-send:" + message.content.operationId }),
      undefined,
    );
  }
  message.content.operationId = original;
  assert.equal(await list({ idempotencyKey: "shoggoth:cron:example" }), undefined);
  session.workspace = "/other";
  assert.equal(await list(), undefined);
  session.workspace = "/work";
  state.allowed = false;
  assert.equal(await list(), undefined);
  state.allowed = true;
  state.private = true;
  assert.equal(await list(), undefined);
});

test("amending the preview invalidates the old choice, mismatched envelope and ordinary watch creation", async (t) => {
  const h = await fixture(t);
  const one = await h.prepare(h.turn(request));
  const two = await h.prepare(h.turn(request), {
    setupId: one.setupId,
    followUp: { ...h.rule, deadlineAt: h.rule.deadlineAt + 1000 },
  });
  assert.notEqual(one.sourceRef, two.sourceRef);
  assert.notEqual(one.confirmationQuestionId, two.confirmationQuestionId);
  const yes = h.turn("确认");
  await assert.rejects(h.activate(yes, one), { code: "WATCH_SETUP_STALE" });
  await assert.rejects(
    yes("watch_create", {
      setupId: two.setupId,
      sourceQuote: "确认",
      definition: {
        name: "冒用",
        source: { kind: "public_json", url: "https://example.org/a", path: ["a"] },
        predicate: { op: "changed" },
      },
    }),
    { code: "WATCH_SETUP_STALE" },
  );
  h.state.envelope = "changed";
  await assert.rejects(h.activate(yes, two), { code: "WATCH_SETUP_STALE" });
  assert.deepEqual(h.saved, []);
  assert.deepEqual(h.f.list(), []);
});

test("missing history requires explicit coverage, and one confirmation cannot select two pending messages", async (t) => {
  const h = await fixture(t);
  h.state.uncovered = true;
  const call = h.turn(request);
  await assert.rejects(h.prepare(call), { code: "WATCH_FOLLOW_UP_COVERAGE" });
  const rule = { ...h.rule, fromNow: true };
  const first = await h.prepare(call, { sourceQuote: "请跟进原信", followUp: rule });
  assert.equal(first.preview.coverage, "from_activation");
  await h.prepare(call, {
    sourceQuote: "若收到回复就提取交期",
    followUp: { ...rule, messageId: "cc" },
  });
  await assert.rejects(h.activate(h.turn("确认"), first), { code: "WATCH_SETUP_AMBIGUOUS" });
  assert.deepEqual(h.saved, []);
});

test("withdrawal hides a pending preview and prevents a previously confirmed setup from subscribing", async (t) => {
  const h = await fixture(t);
  const setup = await h.prepare(h.turn(request));
  h.state.allowed = false;
  const call = h.turn("确认");
  await assert.rejects(call("watch_list", { setupId: setup.setupId }), {
    code: "WATCH_SOURCE_DENIED",
  });
  await assert.rejects(h.activate(call, setup), { code: "WATCH_SOURCE_DENIED" });
  assert.deepEqual(h.saved, []);
});

test("a positive reply can resolve incomplete coverage, and access loss never delivers data", async (t) => {
  const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
  const id = await h.create();
  h.state.gap = true;
  await h.tick();
  assert.equal(h.f.get(id).state, "needs_attention");
  h.state.gap = false;
  h.reply();
  h.push();
  await h.tick();
  assert.equal(h.f.get(id).reason, "replied");
  assert.equal(h.notices().length, 2);
  assert.deepEqual(h.observed, []);
  const second = await h.create();
  h.state.allowed = false;
  await h.tick();
  assert.equal(h.f.get(second).reason, "WATCH_SOURCE_DENIED");
  assert.equal(h.notices().length, 2);
});

test("D1 defers two distinct push hints across a restart and model change, then analyzes the reply just once", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  await h.tick();
  const before = await h.detail(id);
  assert.equal(before.progress.checks, 1);
  assert.equal(before.progress.notices, 0);
  assert.equal(before.progress.modelCallsToday, 0);
  const checkAt = before.deadlineAt - 60_000;
  h.push("one");
  const deferred = await h.command(before, "defer", { checkAt, timeZone: "Asia/Shanghai" });
  assert.equal(deferred.nextCheckAt, checkAt);
  assert.equal(deferred.reason, "deferred");
  assert.equal(deferred.deadlineAt, before.deadlineAt);
  assert(!Object.hasOwn(deferred, "progress"));
  h.advance(30_000);
  h.reply();
  h.push("two");
  h.push("one");
  h.state.model = "replacement-model";
  await h.restart();
  await h.tick();
  h.advance(89_999);
  await h.tick();
  assert.equal(h.seen.length, 1);
  assert.deepEqual(h.observed, []);
  assert.equal(h.notices().length, 0);
  assert.equal((await h.detail(id)).nextCheckAt, checkAt);
  h.advance(1);
  await h.tick();
  // Initial read, one coalesced wake, one mandatory recheck after the model.
  assert.equal(h.seen.length, 3);
  assert.deepEqual(
    h.seen.slice(1).map((input) => input.force),
    [true, true],
  );
  assert.deepEqual(h.observed, ["bb"]);
  const after = await h.detail(id);
  assert.equal(after.state, "completed");
  assert.deepEqual(after.progress, {
    checks: 2,
    analyses: 1,
    drafts: 0,
    notices: 1,
    lastNoticeAt: checkAt,
    modelCallsToday: 1,
    modelLimit: 30,
  });
  assert.deepEqual(
    (await h.turn("跟进得怎么样了")("watch_get", { watchId: id })).followUp.progress,
    after.progress,
  );
  await h.restart();
  h.push("two");
  h.advance(90_000);
  await h.tick();
  assert.equal(h.notices().length, 1);
  assert.deepEqual(h.observed, ["bb"]);
});

test("D1 counts a multi-page mailbox scan as one completed check", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.state.pages = 2;
  await h.tick();
  assert.equal(h.seen.length, 3);
  assert.equal((await h.detail(id)).progress.checks, 1);
  assert.equal(h.f.get(id).incompleteCheck, undefined);
  assert.equal(h.notices().length, 0);
});

test("D1 the original chat can change a pending check or resume early without moving the deadline", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  await h.tick();
  const before = await h.detail(id);
  const timeZone = "Asia/Shanghai",
    checkAt = before.deadlineAt - 10_000;
  for (const invalid of [before.lastVerifiedAt, before.deadlineAt, before.deadlineAt + 1]) {
    await assert.rejects(h.command(before, "defer", { checkAt: invalid, timeZone }), {
      code: "WATCH_INVALID",
    });
  }
  await assert.rejects(h.command(before, "check_now"), { code: "REVISION_CONFLICT" });
  const sourceQuote = "两分钟后再核对这封邮件，不改截止时间";
  const { followUp: first } = await h.turn(sourceQuote)("watch_update", {
    watchId: id,
    expectedRevision: before.revision,
    sourceQuote,
    followUp: { action: "defer", checkAt: checkAt - 50_000, timeZone },
  });
  const second = await h.command(first, "defer", { checkAt, timeZone });
  assert.equal(second.nextCheckAt, checkAt);
  await assert.rejects(h.command(first, "check_now"), { code: "REVISION_CONFLICT" });
  h.advance(20_000);
  const resumed = await h.command(second, "check_now");
  assert.equal(resumed.reason, null);
  assert.equal(resumed.deadlineAt, before.deadlineAt);
  await h.tick();
  assert.equal(h.seen.length, 2);
  assert.equal(h.notices().length, 0);
  const active = await h.detail(id);
  assert.equal(active.progress.checks, 2);
  assert.equal(active.progress.modelCallsToday, 0);
  h.advance(160_000);
  await h.tick();
  const draftItem = await h.detail(id);
  assert.equal(draftItem.progress.drafts, 1);
  assert.equal(draftItem.progress.modelCallsToday, 2);
  assert.deepEqual(
    h.noticesAuthored.map((note) => note.kind),
    ["draft"],
  );
  assert.equal(draftItem.progress.notices, 1);
  await assert.rejects(h.command(draftItem, "defer", { checkAt, timeZone }), {
    code: "REVISION_CONFLICT",
  });
});

test("D1 changing the deadline respects the existing wait and checks at an earlier deadline", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  const timeZone = "UTC",
    before = await h.detail(id);
  const checkAt = before.deadlineAt - 60_000;
  const deferred = await h.command(before, "defer", { checkAt, timeZone });
  h.push("one");
  const extended = await h.command(deferred, "reschedule", {
    deadlineAt: before.deadlineAt + 1000,
    timeZone,
  });
  assert.equal(extended.reason, "deferred");
  assert.equal(extended.nextCheckAt, checkAt);
  const earlier = await h.command(extended, "reschedule", {
    deadlineAt: checkAt - 10_000,
    timeZone,
  });
  assert.equal(earlier.nextCheckAt, earlier.deadlineAt);
  await h.restart();
  h.advance(109_999);
  h.reply();
  h.push("two");
  await h.tick();
  assert.equal(h.seen.length, 0);
  h.advance(1);
  await h.tick();
  assert.deepEqual(h.observed, ["bb"]);
  assert.equal((await h.detail(id)).reason, "replied");
});

test("D1 a missed check replays only after access is revalidated and a pause cancels the old wake", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  const timeZone = "UTC",
    before = await h.detail(id);
  const later = await h.command(before, "defer", { checkAt: before.deadlineAt - 20_000, timeZone });
  h.push();
  const paused = await h.command(later, "pause");
  assert.equal(paused.nextCheckAt, null);
  h.advance(190_000);
  await h.restart();
  await h.tick();
  assert.equal(h.seen.length, 0);
  h.state.allowed = false;
  await assert.rejects(h.command(await h.detail(id), "resume"), { code: "WATCH_SOURCE_DENIED" });
  h.state.allowed = true;
  h.reply(before.deadlineAt - 500);
  await h.command(await h.detail(id), "resume");
  await h.tick();
  assert.deepEqual(h.observed, ["bb"]);
  assert.equal(h.notices().length, 1);
});

test("dormant checks, reply analysis, evidence validation and session-scoped history", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  await h.tick();
  assert.deepEqual(h.observed, []);
  const call = h.turn("还有什么要跟进");
  assert.equal((await call("watch_list", {})).followUps[0].id, id);
  assert.equal((await call("watch_get", { watchId: id })).followUp.id, id);
  h.reply();
  h.push();
  h.push();
  await h.tick();
  assert.equal(h.f.get(id).state, "completed");
  assert.deepEqual(h.observed, ["bb"]);
  assert.equal(h.notices().length, 1);
  const [notice] = h.notices();
  assert(isPublishedNoticeEvent(notice));
  assert.deepEqual(notice.content.watchProgress.completed, ["reply_verified", "reply_analyzed"]);
  assert.deepEqual(notice.content.watchProgress.pending, []);
  assert(notice.content.text.includes(analysis));
  assert.equal(notice.content.proactiveNotice.sources[0].href.endsWith("#all/bb"), true);
  assert.equal(JSON.stringify(h.desktop).includes(analysis), false);
  const history = await call("watch_history", { watchId: id, limit: 1 });
  assert.equal(history.steps[0].inputTokens, 30);
  assert.equal(history.steps[0].kind, "analysis");
  assert.ok(history.nextCursor);
  await h.restart();
  await h.tick();
  assert.equal(h.notices().length, 1);
  assert.deepEqual(h.observed, ["bb"]);
});

test("local drafts are encrypted, restartable, versioned, access-checked and invalidated on late reply", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.advance(180_000);
  await h.tick();
  assert.equal(h.f.get(id).state, "awaiting_user");
  assert.deepEqual(h.observed, ["aa"]);
  assert.equal(h.notices().length, 1);
  const item = await h.detail(id);
  assert.equal(item.draft.body, draft);
  assert.equal(item.draft.recipient, "vendor@example.org");
  const edit = { body: "PRIVATE_EDIT_V2", operationId: randomUUID() };
  const changed = await h.command(item, "edit", edit);
  assert.deepEqual(await h.command(item, "edit", edit), changed);
  await assert.rejects(h.command(item, "edit", { ...edit, body: "different" }), {
    code: "FOLLOW_UP_OPERATION_CONFLICT",
  });
  await assert.rejects(h.command(item, "edit", { body: "old" }), { code: "REVISION_CONFLICT" });
  await assert.rejects(h.command(changed, "send"), { code: "WATCH_INVALID" });
  const publicData = JSON.stringify([
    h.f.get(id),
    h.f.history(id),
    await h.invoke("followUp.list"),
    h.events,
    changed,
    h.desktop,
  ]);
  for (const text of [draft, body, edit.body]) assert.equal(publicData.includes(text), false);
  await h.restart();
  await h.tick();
  const latest = await h.detail(id);
  assert.equal(latest.draft.version, 2);
  assert.equal(latest.draft.body, edit.body);
  assert.notEqual(latest.draft.digest, item.draft.digest);
  assert.equal(h.api.runner.jobs.size, 0);
  assert.deepEqual(h.observed, ["aa"]);
  h.advance(1);
  h.reply();
  await assert.rejects(h.detail(id), { code: "REVISION_CONFLICT" });
  await assert.rejects(h.command(latest, "edit", { body: "stale" }), { code: "REVISION_CONFLICT" });
  await h.tick();
  assert.equal(h.f.get(id).reason, "late");
  assert.equal((await h.detail(id)).draft, undefined);
  assert.equal(h.notices().length, 2);
  assert.deepEqual(h.observed, ["aa", "bb"]);
});

test("a late commit cannot overwrite cancellation and a stale owner cannot read the result", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.state.inFlight = async () => {
    const row = await h.detail(id);
    assert.equal(row.state, "processing");
    await h.command(row, "cancel");
  };
  h.advance(180_000);
  await h.tick();
  assert.equal(h.f.get(id).state, "canceled");
  assert.equal(h.notices().length, 0);
  h.session.id = randomUUID();
  await assert.rejects(h.detail(id), { code: "WATCH_TARGET_INVALID" });
});

test("unverified, invalid and uncertain generation never declare absence or rerun automatically", async (t) => {
  for (const [flag, expected] of [
    ["gap", "history_gap"],
    ["wrongId", "WATCH_REVIEW_INVALID"],
    ["failModel", "WATCH_REVIEW_UNCERTAIN"],
  ]) {
    const h = await fixture(t);
    const id = await h.create();
    h.state[flag] = true;
    h.advance(180_000);
    await h.tick();
    assert.equal(h.f.get(id).reason, expected);
    assert.equal(h.f.get(id).state, "needs_attention");
    assert.equal(h.f.get(id).draft, null);
    await h.restart();
    h.advance(360_000);
    h.push();
    await h.tick();
    assert.equal(h.notices().length, 1);
    assert(!h.notices()[0].content.text.includes("尚未收到"));
    assert.equal(h.observed.length, flag === "gap" ? 0 : 1);
    assert.equal(
      h.notices()[0].content.text.endsWith("模型暂时不可用，本条由程序自动发送。"),
      flag !== "gap",
    );
    const progress = h.notices()[0].content.watchProgress;
    assert.deepEqual(
      progress.completed,
      flag === "gap" ? ["check_attempted"] : ["no_reply_verified_at_deadline"],
    );
    assert.deepEqual(
      progress.pending,
      flag === "gap" ? ["verify_mail_status"] : ["prepare_local_draft"],
    );
    if (flag === "failModel") assert.equal(progress.fallbackReason, "outcome_unknown");
    assert.equal(h.noticesAuthored.length, flag === "gap" ? 1 : 0);
    if (flag === "gap")
      assert.deepEqual(h.noticesAuthored[0].detail, {
        reason: "history_gap",
        retryScheduled: false,
      });
  }
});

test("new signals during an ambiguous model submission never schedule another automatic attempt", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.state.inFlight = h.push;
  h.state.failModel = true;
  h.advance(180_000);
  await h.tick();
  assert.equal(h.f.get(id).reason, "WATCH_REVIEW_UNCERTAIN");
  assert.equal(h.f.nextWake(), null);
  await h.restart();
  await h.tick();
  assert.deepEqual(h.observed, ["aa"]);
  assert.equal(h.notices().length, 1);
});

test("disabled scheduler retains access to in-scope drafts and cancellation without new work", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.advance(180_000);
  await h.tick();
  h.api.enabled = false;
  h.api.stage = "off";
  await h.restart();
  assert.equal(h.api.nextWake(), null);
  const item = await h.detail(id);
  assert.equal(item.draft.body, draft);
  assert.equal(item.reason, "FOLLOW_UP_DISABLED");
  await assert.rejects(h.command(item, "edit", { body: "more" }), { code: "WATCH_UNAVAILABLE" });
  await h.command(item, "cancel");
  assert.equal(h.f.get(id).state, "canceled");
});

test("backoff preserves verified timestamps, reschedule fences stale commands, revoked drafts disappear", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  await h.tick();
  const before = await h.detail(id);
  const later = await h.command(before, "reschedule", {
    deadlineAt: before.deadlineAt + 60_000,
    timeZone: "UTC",
  });
  assert.equal(later.timeZone, "UTC");
  h.state.fault = "WATCH_SOURCE_UNAVAILABLE";
  await h.tick();
  assert.equal((await h.detail(id)).lastVerifiedAt, before.lastVerifiedAt);
  assert.equal(h.notices().length, 0);
  h.state.fault = null;
  h.advance(180_000);
  await h.tick();
  assert.deepEqual(h.observed, []);
  h.advance(60_000);
  await h.tick();
  assert.equal((await h.detail(id)).draft.body, draft);
  h.state.allowed = false;
  await assert.rejects(h.detail(id), { code: "WATCH_SOURCE_DENIED" });
  h.service.refreshEventAccess();
  assert.equal(h.f.get(id).draft, null);
  assert.equal((await h.detail(id)).state, "needs_attention");
});

test("crash between transcript append and receipt cannot duplicate a reminder after restart", async (t) => {
  const h = await fixture(t, { rule: { ifNoReply: "remind" } });
  const id = await h.create();
  h.state.interrupt = true;
  h.advance(180_000);
  await h.tick();
  assert.equal(h.f.get(id).outbox.state, "pending");
  assert.equal(h.notices().length, 1);
  await h.restart();
  h.advance(32_000);
  await h.tick();
  assert.equal(h.f.get(id).outbox.eventId, h.notices()[0].id);
  assert.equal(h.notices().length, 1);
  assert.equal(h.noticesAuthored.length, 1);
  assert.equal(h.desktop.length, 0);
  const recovered = h.f.db
    .prepare("SELECT state,reason FROM follow_up_system_notices WHERE notice_id=?")
    .get(h.f.get(id).outbox.id);
  assert.deepEqual({ ...recovered }, { state: "suppressed", reason: "chat_recovered" });
});

test("desktop failures and lost telemetry cannot retry a published reminder or store arbitrary error text", async (t) => {
  for (const outcome of ["unavailable", "exception", "rejected", "lost", "interrupted"]) {
    const h = await fixture(t, { rule: { ifNoReply: "remind" } });
    const id = await h.create();
    let attempts = 0;
    h.service.sendSystemNotice =
      outcome === "unavailable"
        ? undefined
        : async () => {
            attempts++;
            if (outcome === "exception") throw Error("private error");
            if (outcome === "rejected")
              throw Object.assign(Error("private error"), { submitted: false });
            if (outcome === "interrupted") return { state: "submitted" };
          };
    if (outcome === "interrupted")
      h.f.recordSystemNotice = () => {
        throw Error("after notification");
      };
    h.advance(180_000);
    await h.tick();
    await h.restart();
    h.advance(120_000);
    await h.tick();
    assert.equal(h.notices().length, 1);
    assert.equal(h.f.get(id).outbox.state, "published");
    assert.equal(attempts, outcome === "unavailable" ? 0 : 1);
    if (outcome === "interrupted") continue;
    const actual = h.f.db.prepare("SELECT state,reason FROM follow_up_system_notices").get();
    assert.deepEqual(
      { ...actual },
      outcome === "unavailable"
        ? { state: "failed", reason: "notification_host_unavailable" }
        : outcome === "rejected"
          ? { state: "failed", reason: "not_submitted" }
          : { state: "needs_verification", reason: "submission_unknown" },
    );
  }
});

test("a desktop notice resolves only the published original chat and cannot approve", async (t) => {
  const h = await deliveryFixture(t);
  const eventId = h.desktop.at(-1).noticeId.slice("condition-watch-".length);
  const lookup = (id) =>
    Promise.resolve().then(() => h.service.handle("watch.noticeTarget", { eventId: id }));
  assert.deepEqual(await lookup(eventId), { agentId, sessionKey: h.session.sessionKey });
  await assert.rejects(lookup("f".repeat(64)), { code: "WATCH_NOT_FOUND" });
  const message = h.notices().at(-1);
  message.contextExcluded = true;
  await assert.rejects(lookup(eventId), { code: "WATCH_NOT_FOUND" });
  message.contextExcluded = false;
  assert.deepEqual(h.calls, []);
  assert.equal((await h.detail(h.id)).state, "awaiting_user");
  h.session.id = randomUUID();
  await assert.rejects(lookup(eventId), { code: "WATCH_TARGET_INVALID" });
  assert.deepEqual(h.calls, []);
});

test("withdrawing an original request permanently invalidates pending setup, preview and late callbacks", async (t) => {
  const waiting = await deliveryFixture(t, true);
  const setup = await waiting.prepare(waiting.turn(request));
  const key = { profileId, sessionId: waiting.session.id, eventId: waiting.events.at(-1).id };
  waiting.service.withdrawSource(key);
  await assert.rejects(waiting.activate(waiting.turn("确认"), setup));
  assert.deepEqual(waiting.saved, []);
  for (const submit of [false, true]) {
    const h = await deliveryFixture(t);
    const before = h.f.get(h.id);
    const source = {
      profileId,
      sessionId: h.session.id,
      eventId: before.target.sourceMessageIds[0],
    };
    h.service.withdrawSource({ ...source, sessionId: randomUUID() });
    assert.equal(h.f.get(h.id).epoch, before.epoch);
    if (submit) {
      h.transport.mode = "timeout";
      assert.equal((await h.approve(h.identity(h.item))).reason, "SEND_UNCERTAIN");
    }
    h.service.withdrawSource(source);
    const withdrawn = h.f.get(h.id);
    assert.equal(withdrawn.epoch, before.epoch + 1);
    assert.equal(withdrawn.draft, null);
    assert.equal(withdrawn.nextDueAt, null);
    assert.equal(withdrawn.action?.state, submit ? "uncertain" : undefined);
    assert.equal(withdrawn.state, submit ? "paused" : "canceled");
    h.service.withdrawSource(source);
    await h.restart();
    await h.tick();
    assert.equal(h.f.get(h.id).epoch, withdrawn.epoch);
    await assert.rejects(h.approve(h.identity(h.item)));
    assert.equal(h.calls.length, Number(submit));
  }
});

test("C requires an explicit recipient, eligible route and the same account grant at activation", async (t) => {
  for (const stage of ["A", "B", "C"]) {
    const h = await fixture(t, { stage, rule: approvalRule });
    await assert.rejects(h.create(), {
      code: stage === "C" ? "WATCH_UNAVAILABLE" : "WATCH_SEND_UNAVAILABLE",
    });
    assert.equal(h.saved.length, 0);
  }
  const h = await deliveryFixture(t, true);
  const setup = await h.prepare(h.turn(request));
  h.transport.grant = "different";
  await assert.rejects(h.activate(h.turn("确认"), setup), { code: "WATCH_SETUP_STALE" });
  assert.equal(h.saved.length, 0);
});

test("C01 native identity, original session, content, operation and revision fence a single submission", async (t) => {
  const h = await deliveryFixture(t);
  const params = h.identity(h.item);
  assert.equal((await h.invoke("followUp.list")).items[0].sendReview, undefined);
  assert.equal((await h.invoke("followUp.list")).items[0].draft, undefined);
  await assert.rejects(h.invoke("followUp.approve", params), { code: "WATCH_ACCESS_DENIED" });
  for (const bad of [
    { sessionKey: "agent:" + agentId + ":" + randomUUID() },
    { actionId: "action-" + "a".repeat(64) },
    { digest: "a".repeat(64) },
    { draftVersion: 10 },
    { expectedRevision: 1 },
    { body: "untrusted replacement" },
    { account: "another" },
  ]) {
    await assert.rejects(h.approve({ ...params, ...bad }));
  }
  assert.equal(h.calls.length, 0);
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  h.transport.duringSend = () => {
    assert.equal(h.f.get(h.id).action.state, "submitting");
    pending.resolve();
    return release.promise;
  };
  const first = h.approve(params);
  await pending.promise;
  await assert.rejects(h.approve(h.identity(h.item)), { code: "APPROVAL_STALE" });
  await assert.rejects(h.approve(params), { code: "APPROVAL_STALE" });
  release.resolve();
  const result = await first;
  assert.equal(result.state, "completed");
  assert.equal(result.reason, "sent");
  await h.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].retries, 0);
  assert.equal(h.f.get(h.id).action.receipt.threadId, "ff");
  assert.equal(h.f.get(h.id).action.receipt.messageId, "ff99");
  assert.equal(h.f.get(h.id).draft, null);
  assert.doesNotMatch(
    JSON.stringify([result, h.notices(), h.desktop, h.f.get(h.id).action]),
    /LOCAL_UNSENT_DRAFT|MAIL_BODY_IGNORE|vendor@example/,
  );
  assert.match(h.notices().at(-1).content.text, /已核对发件记录/);
  assert.deepEqual(
    h.noticesAuthored.map((n) => n.kind),
    ["draft", "sent"],
  );
  assert.match(h.notices().at(-1).content.text, /^我刚帮你核对了/u);
  await h.restart();
  await h.tick();
  await assert.rejects(h.approve(params));
  assert.equal(h.calls.length, 1);
  assert.deepEqual((await h.invoke("followUp.list")).items, []);
});

test("a busy mailbox gives chat a bounded head start without starving the next batch", () => {
  const { FollowUpRunner } = require("../app/agent-service/follow-up-runner");
  let size = 8;
  const claimed = [];
  const runner = new FollowUpRunner({
    host: { now: () => 10 },
    store: {
      nextWake: () => 10,
      due: () => Array.from({ length: size }, (_, id) => ({ id, force: true })),
      outgoing: () => [],
      claim: (row) => {
        claimed.push(row.id);
        return null;
      },
    },
  });
  runner.noteChat(100);
  runner.tick(10, 101);
  runner.noteChat(799);
  runner.tick(10, 899);
  assert.equal(claimed.length, 0);
  runner.tick(10, 900);
  assert.equal(claimed.length, 8);
  runner.noteChat(901);
  size = 1;
  runner.tick(10, 902);
  assert.equal(claimed.length, 9);
});

test("F13 simulated approvals survive contention, lost replies, downgrade and reactivation", async (t) => {
  const ms = [],
    recovery = [],
    ids = new Set();
  const rounds = 20,
    contenders = 5;
  for (let index = 0; index < rounds; index++) {
    const cleanup = [];
    try {
      const h = await deliveryFixture({ after: (task) => cleanup.push(task) });
      const timeout = index % 2 === 1;
      h.transport.mode = timeout ? "timeout" : "ok";
      const params = h.identity(h.item);
      const start = performance.now();
      const results = await Promise.allSettled(
        Array.from({ length: contenders }, (_, n) =>
          h.approve(n % 2 ? h.identity(h.item) : params),
        ),
      );
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      assert.equal(fulfilled.length, 1);
      assert.equal(fulfilled[0].value.reason, timeout ? "SEND_UNCERTAIN" : "sent");
      for (const result of results)
        if (result.status === "rejected") assert.equal(result.reason.code, "APPROVAL_STALE");
      if (!timeout) ms.push(performance.now() - start);
      await h.tick();
      h.api.stage = "B";
      await h.restart();
      await h.tick();
      await assert.rejects(h.approve(params));
      h.api.stage = "C";
      await h.restart();
      await h.tick();
      if (timeout) {
        const item = await h.detail(h.id);
        assert.equal(item.reason, "SEND_UNCERTAIN");
        const checking = performance.now();
        assert.equal((await h.reconcile(item)).reason, "sent");
        recovery.push(performance.now() - checking);
      }
      await assert.rejects(h.approve(params));
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].retries, 0);
      assert.equal(h.calls[0].threadId, h.item.sendReview.threadId);
      const mime = Buffer.from(h.calls[0].raw, "base64url").toString("ascii");
      const [headers, encoded] = mime.split("\r\n\r\n");
      assert.deepEqual(headers.match(/^(?:To|Cc|Bcc): .*$/gmu), ["To: " + h.item.draft.recipient]);
      assert.equal(Buffer.from(encoded, "base64").toString("utf8"), h.item.draft.body);
      const id = headers.match(/^Message-ID: (.+)$/mu)?.[1];
      assert.ok(id && !ids.has(id));
      ids.add(id);
    } finally {
      for (const task of cleanup.reverse()) await task();
    }
  }
  const percentile = (values) => {
    values.sort((a, b) => a - b);
    const at = (p) => +values[Math.ceil(p * values.length) - 1].toFixed(2);
    return { samples: values.length, p50: at(0.5), p95: at(0.95) };
  };
  t.diagnostic(
    JSON.stringify({
      rounds,
      contenders,
      submissions: ids.size,
      simulatedReceiptMs: percentile(ms),
      simulatedReconciliationMs: percentile(recovery),
    }),
  );
});

test("C01 edit, preview expiry and process generation require fresh user approval", async (t) => {
  const h = await deliveryFixture(t);
  const original = h.identity(h.item);
  await h.command(h.item, "edit", { body: "revised body" });
  const edited = await h.detail(h.id);
  await assert.rejects(h.approve(original));
  assert.notEqual(edited.sendReview.actionId, original.actionId);
  assert.equal(edited.draft.version, 2);
  h.advance(86_400_000);
  await assert.rejects(h.approve(h.identity(edited)), { code: "APPROVAL_STALE" });
  const renewed = await h.detail(h.id);
  assert.notEqual(renewed.sendReview.actionId, edited.sendReview.actionId);
  await h.restart();
  await h.tick();
  await assert.rejects(h.approve(h.identity(renewed)));
  const fresh = await h.detail(h.id);
  assert.notEqual(fresh.sendReview.actionId, renewed.sendReview.actionId);
  assert.equal(fresh.draft.body, "revised body");
  assert.equal(h.calls.length, 0);
  await h.approve(h.identity(fresh));
  assert.equal(h.calls.length, 1);
  const sent = Buffer.from(h.calls[0].raw, "base64url").toString("ascii");
  assert.equal(Buffer.from(sent.split("\r\n\r\n")[1], "base64").toString(), "revised body");
});

test("C02 rejection, reply at final read, permission change and revoked caller cannot dispatch", async (t) => {
  for (const scenario of ["decline", "reply", "grant", "owner", "caller", "push", "stage"]) {
    const h = await deliveryFixture(t);
    if (scenario === "decline") await h.command(h.item, "cancel");
    if (scenario === "grant") h.transport.grant = "new";
    let alive = true;
    h.state.onCheck = async () => {
      if (scenario === "reply") h.reply();
      if (scenario === "owner") h.session.id = randomUUID();
      if (scenario === "caller") alive = false;
      if (scenario === "stage") h.api.stage = "B";
      if (scenario === "push") h.push();
    };
    await assert.rejects(
      h.approve(h.identity(h.item), () => assert.ok(alive)),
      scenario === "reply" ? { code: "WATCH_ALREADY_REPLIED" } : undefined,
    );
    assert.equal(h.calls.length, 0, scenario);
    assert.notEqual(h.f.get(h.id).action?.state, "submitting");
  }
});

test("C03 abrupt writer death on either side of a simulated Gmail write never restores send authority", (t) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
  const fixturePath = require.resolve("./fixtures/follow-up-mail-service.cjs");
  for (const phase of ["before", "after", "acknowledged"]) {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sg-send-kill-")),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    // The child owns its temporary database. Interrupt after approval has
    // been durably consumed, before the caller can observe a response.
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const { deliveryFixture } = require(process.argv[1]);
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const path = require("node:path");
      (async () => {
        const h = await deliveryFixture({ after() {} });
        assert.equal(path.dirname(h.root), process.env.TMPDIR);
        const interrupt = () => {
          const row = h.f.get(h.id);
          assert.equal(row.action.state, "submitting");
          fs.writeFileSync(path.join(process.env.TMPDIR, "observation.json"), JSON.stringify({
            id: row.id, action: row.action.id, calls: h.calls.length, root: path.basename(h.root)
          }), { mode: 0o600, flag: "wx" });
          process.kill(process.pid, "SIGKILL");
        };
        const send = h.transport.send.bind(h.transport);
        h.transport.send = async request => {
          assert.equal(request.retries, 0);
          if (process.argv[2] === "before") interrupt();
          const result = await send(request);
          if (process.argv[2] === "after") interrupt();
          h.transport.get = interrupt;
          return result;
        };
        await h.approve(h.identity(h.item));
        assert.fail("transport hook not reached");
      })().catch(error => { console.error(error); process.exit(1); });
    `,
        fixturePath,
        phase,
      ],
      {
        timeout: 12_000,
        encoding: "utf8",
        env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH },
      },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr);
    const observation = JSON.parse(fs.readFileSync(path.join(dir, "observation.json"), "utf8"));
    assert.equal(observation.calls, Number(phase !== "before"));
    const trustedRoot = path.join(dir, observation.root);
    const paths = { trustedRoot, stateDir: path.join(trustedRoot, "state") };
    for (let attempt = 0; attempt < 2; attempt++) {
      const store = new ConditionWatchStore({ paths }).open();
      try {
        store.recover();
        const f = store.followUps;
        const row = f.get(observation.id);
        assert.equal(row.reason, "SEND_UNCERTAIN");
        assert.equal(row.action.id, observation.action);
        assert.equal(row.action.state, "uncertain");
        assert.equal(row.action.messageId, phase === "acknowledged" ? "ff99" : undefined);
        assert.equal(!!row.action.ack, phase === "acknowledged");
        assert.equal(row.draft, null);
        assert.equal(f.claim(row), null);
        assert.deepEqual(f.due(Date.now() + 86_400_000), []);
        assert.throws(
          () =>
            f.patch(
              row,
              { state: "executing", action: { ...row.action, state: "submitting" } },
              "approve:" + randomUUID(),
            ),
          { code: "APPROVAL_STALE" },
        );
      } finally {
        store.close();
      }
    }
  }
});

test("C04 an acknowledged reply can complete automatically when Gmail removes the client Message-ID", async (t) => {
  const h = await deliveryFixture(t);
  h.transport.rewritten = true;
  h.transport.internalDate = String(h.service.now() + 500);
  const get = h.transport.get.bind(h.transport);
  h.transport.get = async (request) => {
    const result = await get(request);
    if (request.format === "raw") {
      const current = h.f.get(h.id);
      assert.equal(current.action.messageId, request.id);
      assert.ok(current.action.ack);
      assert.equal(current.draft, null);
      const mime = Buffer.from(result.raw, "base64url")
        .toString("ascii")
        .replace(/^X-Google-Original-Message-ID: [^\r\n]+\r\n/mu, "");
      assert.ok(!mime.includes("<follow."));
      result.raw = Buffer.from(mime).toString("base64url");
    }
    return result;
  };
  const args = h.identity(h.item);
  const done = await h.approve(args);
  assert.equal(done.state, "completed");
  assert.equal(done.reason, "sent");
  assert.deepEqual(h.f.get(h.id).action.receipt, { messageId: "ff99", threadId: "ff" });
  await h.restart();
  await assert.rejects(h.approve(args));
  assert.equal(h.calls.length, 1);
});

test("C04 a rewritten ID can reconcile after restart only with the persisted approval and unique SENT result", async (t) => {
  const h = await deliveryFixture(t);
  const args = h.identity(h.item);
  h.transport.rewritten = true;
  h.transport.mode = "missing";
  h.transport.internalDate = String(h.service.now() + 500);
  assert.equal((await h.approve(args)).reason, "SEND_UNCERTAIN");
  const row = h.f.get(h.id);
  assert.equal(row.draft, null);
  assert.equal(row.action.messageId, "ff99");
  assert.deepEqual(Object.keys(row.action.ack).sort(), ["bodyMac", "tag"]);
  assert.ok(!JSON.stringify(row).includes(h.item.draft.body));
  assert.ok(!JSON.stringify(row).includes(h.calls[0].raw));
  assert.throws(() => h.f.acknowledgeSubmission(row, "c1", row.action.ack));
  assert.throws(() => h.f.patch(row, { action: { ...row.action, messageId: "c1" } }));
  await h.tick();
  await h.restart();
  h.api.delivery.sender = h.adapter();
  await h.tick();
  const pending = await h.detail(h.id);
  assert.equal(pending.canReconcile, true);
  assert.ok(!JSON.stringify(pending).includes(row.action.ack.tag));
  await assert.rejects(h.approve(args));
  h.transport.mode = "ok";
  const original = h.calls[0].raw;
  const head = Buffer.from(original, "base64url").toString("ascii").split("\r\n\r\n")[0];
  h.calls[0].raw = Buffer.from(
    head + "\r\n\r\n" + Buffer.from("different").toString("base64"),
  ).toString("base64url");
  assert.equal((await h.reconcile(pending)).reason, "SEND_UNCERTAIN");
  h.calls[0].raw = original;
  assert.equal((await h.reconcile(pending)).reason, "sent");
  assert.deepEqual(h.f.get(h.id).action.receipt, { messageId: "ff99", threadId: "ff" });
  assert.equal(h.calls.length, 1);
});

test("C03 lost POST response survives restart, unresolved is read-only, recovery requires positive evidence", async (t) => {
  const h = await deliveryFixture(t);
  h.transport.mode = "timeout";
  assert.equal((await h.approve(h.identity(h.item))).reason, "SEND_UNCERTAIN");
  await h.tick();
  assert.match(h.notices().at(-1).content.text, /不会自动重发/);
  assert.deepEqual(
    h.noticesAuthored.map((n) => n.kind),
    ["draft", "uncertain"],
  );
  assert.match(h.notices().at(-1).content.text, /^我刚帮你核对了/u);
  await h.restart();
  h.api.delivery.sender = h.adapter();
  h.push();
  await h.tick();
  const unknown = await h.detail(h.id);
  assert.equal(unknown.canReconcile, true);
  assert.equal(unknown.draft, undefined);
  assert.equal(unknown.sendReview, undefined);
  for (const action of ["cancel", "retry", "resume", "pause"])
    await assert.rejects(h.command(unknown, action));
  await assert.rejects(h.approve(h.identity(h.item)));
  h.transport.mode = "missing";
  assert.equal((await h.reconcile(unknown)).reason, "SEND_UNCERTAIN");
  h.transport.mode = "ok";
  const sent = await h.reconcile(unknown);
  assert.equal(sent.reason, "sent");
  await h.tick();
  assert.match(h.notices().at(-1).content.text, /已核对发件记录/);
  assert.equal(h.calls.length, 1);
});

test("C03 stopping the Service during submission cancels waiting, persists uncertainty and never retries", async (t) => {
  const h = await deliveryFixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  h.transport.duringSend = () => {
    started.resolve();
    return release.promise;
  };
  const submission = h.approve(h.identity(h.item));
  await started.promise;
  const stopped = assert.rejects(submission);
  await h.restart();
  await stopped;
  release.resolve();
  await h.tick();
  assert.equal((await h.detail(h.id)).reason, "SEND_UNCERTAIN");
  assert.equal(h.calls.length, 1);
});

test("C05 disabling send keeps the encrypted draft readable, restore strips the prior approval", async (t) => {
  const h = await deliveryFixture(t);
  const old = h.identity(h.item);
  h.api.stage = "B";
  const readOnly = await h.detail(h.id);
  assert.equal(readOnly.draft.body, draft);
  assert.equal(readOnly.sendReview, undefined);
  await assert.rejects(h.approve(old));
  h.api.stage = "C";
  await h.service.close();
  h.service.store.recover({ restore: true });
  await h.service.open();
  const restored = await h.detail(h.id);
  assert.equal(restored.state, "paused");
  assert.equal(restored.sendReview, undefined);
  await assert.rejects(h.approve(old));
  assert.equal(h.calls.length, 0);
});

test("C05 disabled or restored sends reconcile only with the original authority, without subscribing or reopening execution", async (t) => {
  for (const mode of ["B", "off", "restore"]) {
    const h = await deliveryFixture(t);
    const old = h.identity(h.item);
    const { accountId, userId, scope } = h.f.get(h.id).binding;
    h.transport.mode = "timeout";
    assert.equal((await h.approve(old)).reason, "SEND_UNCERTAIN");
    await h.tick();
    const notices = h.notices().length,
      subscriptions = h.saved.length;
    await h.service.close();
    if (mode === "restore") h.service.store.recover({ restore: true });
    else {
      h.api.stage = mode;
      h.api.enabled = mode !== "off";
    }
    const adapter = h.adapter();
    h.api.delivery.sender =
      mode === "restore"
        ? adapter
        : {
            receiptBinding: (input) => adapter.receiptBinding(input),
            verify: (input, signal) => adapter.verify(input, signal),
          };
    let resolved = { accountId, userId, scope };
    h.transport.resolve = () => resolved;
    h.transport.receiptClaim = ({ profileId, account, binding }) => ({
      ...binding,
      profileId,
      account,
      email: "me@example.org",
      version: "v1",
      grant: h.transport.grant,
      sendRaw: false,
      readRaw: true,
      exactMessageId: true,
      noRetries: true,
    });
    h.transport.authorize = async (input) => {
      assert.equal(input.readOnly, true);
      return h.transport.receiptClaim(input);
    };
    await h.service.open();
    h.push();
    await h.tick();
    const pending = await h.detail(h.id);
    assert.equal(pending.state, "needs_attention");
    assert.equal(pending.reason, "SEND_UNCERTAIN");
    assert.equal(pending.canReconcile, true);
    assert.equal(pending.sendReview, undefined);
    assert.equal(pending.nextCheckAt, null);
    await assert.rejects(h.approve(old));
    await assert.rejects(h.command(pending, "resume"));
    await assert.rejects(h.invoke("followUp.reconcile", h.identity(pending, false)));
    if (mode === "restore") {
      assert.equal(h.f.get(h.id).state, "paused");
      assert.equal(h.f.get(h.id).binding, null);
      for (const changed of [
        null,
        { scope: digest("other") },
        { accountId: "other" },
        { userId: "other" },
      ]) {
        resolved = changed && { accountId, userId, scope, ...changed };
        assert.equal((await h.detail(h.id)).canReconcile, undefined);
        await assert.rejects(h.reconcile(pending));
      }
      resolved = { accountId, userId, scope };
    }
    h.transport.grant = "different";
    assert.equal((await h.detail(h.id)).canReconcile, undefined);
    await assert.rejects(h.reconcile(pending));
    h.transport.grant = "demo";
    h.state.allowed = false;
    assert.equal((await h.detail(h.id)).canReconcile, undefined);
    await assert.rejects(h.reconcile(pending));
    h.state.allowed = true;
    h.transport.mode = "missing";
    assert.equal((await h.reconcile(pending)).reason, "SEND_UNCERTAIN");
    h.transport.mode = "ok";
    assert.equal((await h.reconcile(pending)).reason, "sent");
    const done = h.f.get(h.id);
    assert.equal(done.state, "completed");
    assert.equal(done.outbox, null);
    assert.equal(done.nextDueAt, null);
    if (mode === "restore") assert.equal(done.binding, null);
    assert.deepEqual(done.action.receipt, { messageId: "ff99", threadId: "ff" });
    h.api.stage = "C";
    h.api.enabled = true;
    h.api.delivery.sender = adapter;
    await h.restart();
    await h.tick();
    await assert.rejects(h.approve(old));
    await assert.rejects(h.reconcile(pending));
    assert.equal(h.notices().length, notices);
    assert.equal(h.saved.length, subscriptions);
    assert.equal(h.calls.length, 1);
  }
});
