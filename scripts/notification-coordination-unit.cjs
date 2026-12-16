"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { ProactiveStore } = require("../app/agent-service/proactive-store");
const { NoticeDeliveryController } = require("../app/agent-service/notice-delivery-controller");
const { BackgroundTaskService } = require("../app/agent-service/background-task-service");
const {
  createNativeNotificationSender,
} = require("../app/agent-service/native-notification-sender");
const {
  RETENTION,
  pullRequestFact,
  claimDesktopCron,
} = require("../app/agent-service/notification-coordination");
const { createDesktopCronNotification } = require("../app/desktop-cron-notification");

const all = "condition_watch,heartbeat,cron,background_task";
const now = Date.UTC(2026, 11, 12, 12);
const session = {
  profileId: "private-profile",
  id: "chat-id",
  sessionKey: "private-session",
  status: "ready",
};
const target = {
  kind: "chat",
  profileId: session.profileId,
  sessionId: session.id,
  sessionKey: session.sessionKey,
};
const pull = {
  accountId: "github-public",
  repository: "Example/Secret-Canary",
  number: 21,
  sha: "b".repeat(40),
  change: "reviewed",
};
const fact = pullRequestFact(pull);
function notice(source, noticeId, patch = {}) {
  const category = { cron: "cron", background_task: "task" }[source] ?? "proactive";
  return {
    noticeId,
    category,
    title: "Private heading",
    body: "Private body",
    coordination: { source, target, fact, ...patch },
  };
}
function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-notification-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  const ctx = {
    now,
    visible: false,
    shown: [],
    decisions: [],
    clicks: [],
    attempts: 0,
    config: { notifications: { cron: true, task: true, proactive: true } },
  };
  const store = new ProactiveStore({ paths, now: () => ctx.now });
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  store.open();
  class Notification extends EventEmitter {
    static isSupported() {
      return true;
    }
    constructor(payload) {
      super();
      this.payload = payload;
    }
    show() {
      ctx.attempts++;
      if (ctx.fail) throw Error("submission unknown");
      ctx.shown.push(this);
      this.emit("click");
    }
  }
  const sender = (enabledSources) =>
    createNativeNotificationSender({
      Notification,
      getStore: () => store,
      now: () => ctx.now,
      readConfig: () => ctx.config,
      isFocused: async () => ctx.visible,
      enabledSources,
      openTarget: (value) => ctx.clicks.push(value),
      onComparison: (value) => ctx.decisions.push(value),
    });
  return Object.assign(ctx, {
    store,
    sender,
    rows: () => store.db.prepare("SELECT * FROM native_notification_history").all(),
  });
}

test("labeled desktop replay measures unique useful alerts, misses and duplicates with and without coordination", async (t) => {
  // Labels are the expected distinct obligations, independent of the fact digests.
  // Multiple producers may know the same fact. An explicit repeat or approval
  // must each keep its own OS submission, even when the resource is identical.
  const cases = [
    ["head", "condition_watch", {}],
    ["head", "heartbeat", {}],
    ["head", "cron", {}],
    ["head", "background_task", {}],
    ["updated", "condition_watch", { fact: pullRequestFact({ ...pull, sha: "a".repeat(40) }) }],
    ["updated", "heartbeat", { fact: pullRequestFact({ ...pull, sha: "a".repeat(40) }) }],
    ["other chat", "background_task", { target: { ...target, sessionId: "other" } }],
    ["other account", "heartbeat", { fact: { ...fact, accountId: "other" } }],
    ["repeat one", "cron", { repeat: true }],
    ["repeat two", "cron", { repeat: true }],
    ["approve first", "condition_watch", { approval: true }],
    ["approve second", "condition_watch", { approval: true }],
  ];
  const required = new Set(cases.map(([label]) => label));
  const replay = async (enabled) => {
    const f = setup(t);
    let send = f.sender(enabled);
    for (const [index, [, source, overrides]] of cases.entries()) {
      if (index === 2) {
        f.store.close();
        f.store.open();
        send = f.sender(enabled);
      }
      await send(notice(source, String(index), overrides));
    }
    const submitted = f.clicks.map((entry) => cases[Number(entry.noticeId)][0]);
    assert.equal(f.shown.length, submitted.length);
    const useful = new Set(submitted);
    assert.deepEqual(useful, required);
    return {
      required: required.size,
      submitted: submitted.length,
      missed: required.size - useful.size,
      duplicate: submitted.length - useful.size,
      recall: useful.size / required.size,
      precision: useful.size / submitted.length,
    };
  };
  const baseline = await replay(""),
    enabled = await replay(all);
  assert.equal(baseline.duplicate, 4);
  assert.equal(enabled.duplicate, 0);
  assert.equal(enabled.precision, 1);
  t.diagnostic(
    JSON.stringify({
      label: "synthetic verified facts with simulated native delivery",
      baseline,
      enabled,
    }),
  );
});

test("a published mail chat and its OS result stay separate across policy, duplicate facts, access changes and restart", async (t) => {
  const { fixture } = require("./fixtures/follow-up-mail-service.cjs");
  const { mailArrivalFact } = require("../app/agent-service/notification-coordination");
  for (const reason of [
    null,
    "quiet_hours",
    "foreground",
    "notifications_disabled",
    "duplicate_fact",
    "source_or_monitor_changed",
  ]) {
    const f = setup(t),
      send = f.sender(all);
    const h = await fixture(t, { rule: { onReply: "notify", ifNoReply: "remind" } });
    const id = await h.create();
    const row = h.f.get(id);
    if (reason === "duplicate_fact") {
      const prior = notice("condition_watch", "ordinary-mail", {
        target: row.target,
        fact: mailArrivalFact(row.binding, "bb"),
      });
      assert.equal((await send(prior)).state, "submitted");
    }
    if (reason === "notifications_disabled") f.config.notifications.proactive = false;
    if (reason === "foreground") f.visible = true;
    if (reason === "quiet_hours")
      f.config.notificationPolicy = {
        quietHours: { start: "11:00", end: "13:00", timezone: "UTC" },
      };
    const count = f.shown.length;
    h.service.sendSystemNotice = async (input) => {
      assert.doesNotMatch(input.body, /example|单一目标|报价|答复/u);
      if (reason === "source_or_monitor_changed") h.state.allowed = false;
      return send(input);
    };
    h.advance(10_000);
    h.reply();
    h.push();
    await h.tick();
    h.state.allowed = true;
    await h.restart();
    h.push("duplicate");
    await h.tick();
    assert.equal(h.notices().length, 1);
    const outcome = h.f.db
      .prepare(`SELECT n.state,n.reason FROM follow_up_outbox o
      JOIN follow_up_system_notices n ON n.notice_id=o.id WHERE o.follow_id=? AND o.event_id=?`)
      .get(id, h.notices()[0].id);
    assert.deepEqual({ ...outcome }, { state: reason ? "suppressed" : "submitted", reason });
    assert.equal(f.shown.length - count, reason ? 0 : 1);
  }
});

test("desktop Cron shadow preserves legacy decisions and enabled claims survive a writer restart", (t) => {
  const f = setup(t);
  const claim = (enabledSources, receipt = "1".repeat(64)) =>
    claimDesktopCron({
      store: f.store,
      now: f.now,
      enabledSources,
      receipt,
    }).accepted;
  assert.equal(claim("", "invalid"), false);
  assert.equal(claim(""), true);
  assert.equal(claim(""), true);
  assert.equal(f.rows()[0].proposed, 0);
  assert.equal(claim("cron"), true);
  f.store.close();
  f.store.open();
  assert.equal(claim("cron"), false);
  assert.equal(claim("cron", "2".repeat(64)), true);
  assert.ok(
    f.rows().every((row) => row.source === "cron" && row.submitted === 0 && row.fact === null),
  );
  assert.equal(f.rows().length, 2);
  f.now += RETENTION + 1;
  assert.equal(claim("cron"), true);
});

test("desktop-only Cron RPC under the Service writer rejects malformed hints and survives desktop recreation", async (t) => {
  const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
  const f = await startInspirationFixture({
    tempDir: os.tmpdir(),
    isolatedHome: true,
    nativeOnly: true,
    serviceOptions: { autoSparkNotes: false, notificationCoordinationSources: "cron" },
  });
  t.after(() => f.close());
  const method = "notification.cron.claim",
    receipt = "b".repeat(64);
  await assert.rejects(f.registry.proactiveCall(method, { receipt }), {
    code: "PROACTIVE_INVALID",
  });
  await assert.rejects(f.ipc(method, { receipt, fact }), { code: "INVALID_REQUEST" });
  await assert.rejects(f.ipc(method, { receipt: "invalid" }), { code: "INVALID_REQUEST" });
  const target = { kind: "cron", backendId: f.backend.id, jobId: "job-fixture" };
  const job = {
    id: target.jobId,
    backendId: target.backendId,
    agentId: "agent-a",
    name: "Verified",
    lastRunAt: now,
    lastStatus: "ok",
  };
  // Keep the real facade, request envelope, Service and DB; simulate only the
  // completed job read and Electron UI. No task is created or run.
  f.backend.getCronJob = async () => ({ ...job });
  const shown = [];
  const run = () =>
    createDesktopCronNotification()({
      registry: f.registry,
      target,
      lastRunAt: job.lastRunAt,
      current: () => true,
      show: (...fields) => shown.push(fields),
    });
  assert.deepEqual(await Promise.all([run(), run()]).then((results) => results.sort()), [
    false,
    true,
  ]);
  assert.equal(await run(), false);
  assert.deepEqual(shown, [[target, "Verified", "ok"]]);
  job.lastRunAt++;
  assert.equal(await run(), true);
  job.agentId = "agent-b";
  assert.equal(await run(), true);
  assert.equal(shown.length, 3);
});

test("follow-up stages coordinate all producers unless explicitly restricted or set to shadow", async (t) => {
  const { coordinationSources } = require("../app/agent-service/notification-policy");
  const { mailArrivalFact } = require("../app/agent-service/notification-coordination");
  assert.equal(coordinationSources(undefined, "off"), "");
  assert.equal(coordinationSources(undefined, undefined), "");
  assert.equal(coordinationSources(undefined, undefined, "A"), all);
  assert.equal(coordinationSources(undefined, "off", "B"), "");
  assert.equal(coordinationSources(undefined, undefined, "C"), "");
  assert.equal(coordinationSources("", undefined, "B"), "");
  for (const stage of ["A", "B", "C"]) {
    assert.equal(coordinationSources(undefined, stage), all);
    assert.equal(coordinationSources("", stage), "");
    assert.equal(coordinationSources("heartbeat", stage), "heartbeat");
  }
  const f = setup(t);
  const route = { accountId: "private-account", userId: "private-owner", scope: "private-scope" };
  const arrival = mailArrivalFact(route, "abc123");
  assert.ok(arrival);
  assert.equal(mailArrivalFact({}, "abc123"), null);
  assert.equal(mailArrivalFact(route, "unverified"), null);
  const send = f.sender(coordinationSources(undefined, "A"));
  const a = notice("condition_watch", "mail-watch", { fact: arrival });
  await send(a);
  assert.equal(
    (await send(notice("condition_watch", "mail-reply", { fact: arrival }))).reason,
    "duplicate_fact",
  );
  await send(
    notice("condition_watch", "new-account", {
      fact: mailArrivalFact({ ...route, scope: "new" }, "abc123"),
    }),
  );
  await send(notice("condition_watch", "draft", { fact: arrival, approval: true }));
  assert.equal(f.shown.length, 3);
  await f.sender("")(a);
  assert.equal(
    (await f.sender(all)(notice("condition_watch", "new-id", { fact: arrival }))).reason,
    "duplicate_fact",
  );
  assert.doesNotMatch(JSON.stringify(f.rows()), /abc123|private-/u);
});

test("shadow observes duplicates without changing existing submissions or introducing alerts", async (t) => {
  const f = setup(t),
    send = f.sender();
  for (const source of ["condition_watch", "heartbeat", "cron", "background_task"])
    await send(notice(source, source, { introduced: source === "background_task" }));
  assert.equal(f.shown.length, 3);
  assert.deepEqual(
    f.decisions.map((item) => item.proposed),
    [true, false, false, false],
  );
  assert.equal(f.rows().length, 4);
  assert.ok(f.rows().every((row) => row.mode === "shadow"));
  assert.doesNotMatch(JSON.stringify(f.rows()), /private|canary|github|chat-id|bbbbbbb/iu);
  assert.ok(f.clicks.every((input) => !input.coordination));
  const partial = f.sender("condition_watch,heartbeat");
  assert.equal((await partial(notice("condition_watch", "live-watch"))).state, "submitted");
  assert.equal((await partial(notice("heartbeat", "live-beat"))).reason, "duplicate_fact");
  assert.equal((await partial(notice("cron", "shadow-cron"))).state, "submitted");
});

test("one submitted PR head across concurrent producers and restart, even with different wording", async (t) => {
  const f = setup(t),
    send = f.sender(all);
  const inputs = all
    .split(",")
    .map((source, index) => ({ ...notice(source, source), title: String(index) }));
  const decisions = await Promise.all(inputs.map(send));
  assert.equal(f.shown.length, 1);
  assert.deepEqual(
    decisions.slice(1),
    Array(3).fill({ state: "suppressed", reason: "duplicate_fact" }),
  );
  assert.equal(f.rows().length, 4);
  f.store.close();
  f.store.open();
  assert.equal(f.store.db.prepare("PRAGMA user_version").get().user_version, 1);
  const restart = f.sender(all);
  assert.equal((await restart(inputs[0])).state, "submitted");
  assert.equal((await restart(inputs[1])).state, "suppressed");
  assert.equal((await restart(notice("cron", "later"))).reason, "duplicate_fact");
  assert.equal(f.shown.length, 1);
  f.now += RETENTION + 1;
  assert.equal((await restart(notice("cron", "after-retention"))).state, "submitted");
  assert.equal(f.rows().length, 1);
});

test("different user, visibility, destination, profile, credential, version, change or resource stays independent", async (t) => {
  const f = setup(t),
    send = f.sender(all);
  const group = {
    kind: "group",
    profileId: session.profileId,
    groupId: "group",
    ownerScope: "owner",
    memberId: "member",
  };
  const variants = [
    {},
    { userId: "another-user" },
    { visibility: "members" },
    { target: { ...target, profileId: "second" } },
    { target: { ...target, sessionKey: "other" } },
    { target: { ...target, sessionId: "recreated" } },
    { target: group },
    { target: { ...group, ownerScope: "another-owner" } },
    { target: { ...group, memberId: "new-member" } },
    { target: { ...group, groupId: "group2" } },
    ...[
      { accountId: "authorized-account" },
      { repository: "Example/different" },
      { number: 22 },
      { sha: "c".repeat(40) },
      { change: "closed" },
    ].map((patch) => ({ fact: pullRequestFact({ ...pull, ...patch }) })),
  ];
  for (const patch of variants) await send(notice("cron", "same-local-id", patch));
  assert.equal(f.shown.length, variants.length);
  assert.equal(
    (
      await send(
        notice("heartbeat", "alias", {
          fact: pullRequestFact({
            ...pull,
            repository: pull.repository.toUpperCase(),
            sha: pull.sha.toUpperCase(),
          }),
        }),
      )
    ).reason,
    "duplicate_fact",
  );
  assert.equal(pullRequestFact({ ...pull, sha: "abbreviated" }), null);
  for (const patch of [
    { approval: true },
    { repeat: true },
    { target: { ...target, sessionId: null } },
    { fact: null },
  ]) {
    for (const id of ["one", "two"]) {
      const input = notice("heartbeat", JSON.stringify(patch) + id, patch);
      assert.equal((await send(input)).state, "submitted");
    }
  }
  assert.equal(f.shown.length, variants.length + 8);
});

test("disabled, focused, quiet, stale, failed or unavailable submissions never consume another source's fact", async (t) => {
  const f = setup(t),
    send = f.sender(all);
  const input = notice("cron", "one");
  f.visible = true;
  assert.equal((await send(input)).reason, "foreground");
  f.visible = false;
  f.config.notifications.cron = false;
  assert.equal((await send(input)).reason, "notifications_disabled");
  f.config.notifications.cron = true;
  f.config.notificationPolicy = { quietHours: { start: "11:00", end: "13:00", timezone: "UTC" } };
  assert.equal((await send(input)).reason, "quiet_hours");
  f.config.notificationPolicy = {};
  assert.equal(
    (await send(notice("cron", "stale", { isCurrent: () => false }))).reason,
    "source_or_monitor_changed",
  );
  f.fail = true;
  await assert.rejects(send(input), /submission unknown/u);
  assert.equal(f.attempts, 1);
  assert.equal(f.rows().length, 0);
  f.store.close();
  await assert.rejects(send(input), /submission unknown/u);
  assert.equal(f.attempts, 2, "a native exception cannot trigger a fallback retry");
  f.store.open();
  f.fail = false;
  await send(notice("heartbeat", "beat"));
  assert.equal(f.shown.length, 1);
});

test("heartbeat suppression never alters chat publication; pending approvals stay independent", async (t) => {
  const f = setup(t),
    events = [];
  const notices = new Map(
    ["one", "two", "approval", "same-approval"].map((id) => [
      id,
      {
        id,
        occurrenceId: "occ-" + id,
        profileId: session.profileId,
        createdAt: now,
        title: "Review",
        kind: "heartbeat",
        appState: "pending",
        systemState: "pending",
        target: { mode: "explicit", sessionKey: session.sessionKey },
        items: [
          {
            eventKey: "run:1",
            evidenceVersion: "0".repeat(64),
            title: "Result",
            reason: "execution_failed",
            requestId: id.includes("approval") ? "approval" : null,
            href: "/agents",
          },
        ],
      },
    ]),
  );
  const store = {
    getNotice: (id) => notices.get(id),
    getOccurrence: () => null,
    updateNotice: (id, patch) => Object.assign(notices.get(id), patch),
    beginSystemSubmission: (id) => store.updateNotice(id, { systemState: "submitting" }),
  };
  const controller = new NoticeDeliveryController({
    store,
    now: () => now,
    productStore: { getAgentProfile: () => ({}) },
    readConfig: () => f.config,
    validateNotice: () => true,
    sendSystemNotice: f.sender(all),
    chatSessionStore: { getSession: () => session, touchSession() {} },
    transcriptStore: {
      ensureSession() {},
      listEvents: () => events,
      appendEvent: (event) => events.push(event),
    },
  });
  for (const id of notices.keys()) await controller.deliver(id);
  assert.equal(f.shown.length, 3);
  assert.equal(events.length, 4);
  assert.ok([...notices.values()].every((item) => item.appState === "published"));
  assert.equal(notices.get("two").systemReason, "duplicate_fact");
});

test("the same failure from a background report and heartbeat gets two chat receipts but one OS notification", async (t) => {
  const f = setup(t),
    events = [],
    send = f.sender(all);
  const run = {
    id: "run-1",
    source: "chat",
    sourceId: "child",
    profileId: session.profileId,
    status: "failed",
    eventSeq: 8,
    finishedAt: now,
  };
  const record = {
    id: "bgt-" + "7".repeat(48),
    profileId: session.profileId,
    childSessionKey: "child",
    sourceSessionKey: session.sessionKey,
    title: "Helper",
    generations: [
      {
        n: 1,
        runId: run.id,
        terminal: { status: run.status, finishedAt: now, errorCode: "E" },
        report: { state: "pending" },
      },
    ],
  };
  const getRun = (id) => (id === run.id ? run : null);
  const chatSessionStore = {
    getSession: (key) => (key === session.sessionKey ? session : null),
    touchSession() {},
  };
  const transcriptStore = {
    getEvent: () => null,
    ensureSession() {},
    listEvents: () => events,
    appendEvent: (event) => events.push(event),
  };
  const productStore = { getAgentProfile: () => ({ enabled: true, backendId: "shoggoth" }) };
  const service = new BackgroundTaskService({
    store: {
      get: () => record,
      findByChildSession: () => null,
      update: (_id, mutate) => {
        mutate(record);
        return record;
      },
    },
    productStore,
    paths: {},
    chatSessionStore,
    transcriptStore,
    now: () => now,
    workDispatcher: { getRun },
    getChatServiceController: () => null,
    getWorkRunCoordinator: () => null,
    sendSystemNotice: send,
  });
  service.open();
  t.after(() => service.close());
  await service.deliver(record.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.shown.length, 1);
  const { digest } = require("../app/agent-service/proactive-service-protocol");
  const item = {
    runId: run.id,
    eventKey: "run:run-1:execution_failed",
    title: "Task failed",
    reason: "execution_failed",
    evidenceVersion: digest([run.id, run.status, run.eventSeq, null, null]),
    requestId: null,
    href: "/agents",
  };
  const rows = new Map(
    ["failed", "more"].map((id) => [
      id,
      {
        id,
        occurrenceId: "occ-" + id,
        profileId: session.profileId,
        createdAt: now,
        title: "Review",
        kind: "heartbeat",
        appState: "pending",
        systemState: "pending",
        target: { mode: "explicit", sessionKey: session.sessionKey },
        items: id === "failed" ? [item] : [item, { ...item, eventKey: "run:2", runId: "2" }],
      },
    ]),
  );
  const store = {
    getNotice: (id) => rows.get(id),
    getOccurrence: () => null,
    updateNotice: (id, patch) => Object.assign(rows.get(id), patch),
    beginSystemSubmission: (id) => store.updateNotice(id, { systemState: "submitting" }),
  };
  const controller = new NoticeDeliveryController({
    store,
    getRun,
    now: () => now,
    productStore,
    chatSessionStore,
    transcriptStore,
    readConfig: () => f.config,
    validateNotice: () => true,
    sendSystemNotice: send,
  });
  await controller.deliver("failed");
  assert.equal(events.length, 2);
  assert.equal(rows.get("failed").appState, "published");
  assert.equal(rows.get("failed").systemReason, "duplicate_fact");
  assert.equal(f.shown.length, 1);
  await controller.deliver("more");
  assert.equal(f.shown.length, 2, "do not hide another actionable item in the same report");
});

test("background report is committed before a generic alert, even during rollout and failure", async (t) => {
  const f = setup(t);
  for (const [index, mode] of ["shadow", "enabled", "failed"].entries()) {
    const events = [];
    const record = {
      id: "bgt-" + String(index).repeat(48),
      profileId: session.profileId,
      sourceSessionKey: session.sessionKey,
      title: "Private task title",
      generations: [
        {
          n: 1,
          runId: null,
          terminal: { status: "failed", finishedAt: now, errorCode: "E" },
          report: { state: "pending" },
        },
      ],
    };
    const sender = f.sender(mode === "shadow" ? "" : all);
    f.fail = mode === "failed";
    const service = new BackgroundTaskService({
      store: {
        get: () => record,
        findByChildSession: () => null,
        update: (_id, mutate) => {
          mutate(record);
          return record;
        },
      },
      productStore: { getAgentProfile: () => ({ enabled: true, backendId: "shoggoth" }) },
      paths: {},
      chatSessionStore: { getSession: () => session, touchSession() {} },
      transcriptStore: {
        getEvent: () => events[0],
        ensureSession() {},
        appendEvent: (event) => events.push(event),
      },
      now: () => now,
      workDispatcher: {},
      getChatServiceController: () => null,
      getWorkRunCoordinator: () => null,
      sendSystemNotice: sender,
    });
    service.open();
    await service.deliver(record.id);
    await service.deliver(record.id);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(record.generations[0].report.state, "delivered");
    assert.equal(events.length, 1);
    assert.equal(f.shown.length, index === 0 ? 0 : 1);
    await service.close();
  }
  assert.equal(f.attempts, 2);
  assert.doesNotMatch(JSON.stringify(f.shown[0].payload), /private/iu);
});
