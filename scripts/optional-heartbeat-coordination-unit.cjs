"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { ProactiveStore } = require("../app/agent-service/proactive-store");
const { ProactiveService } = require("../app/agent-service/proactive-service");
const { TranscriptStore } = require("../app/agent-service/transcript-store");
const { NoticeDeliveryController } = require("../app/agent-service/notice-delivery-controller");
const { InspirationReminderService } = require("../app/agent-service/inspiration-reminder-service");
const { defaultConfig } = require("../app/agent-service/proactive-service-protocol");
const { optionalHeartbeatFact } = require("../app/agent-service/notification-coordination");
const HEARTBEAT = require("../app/agent-service/data/heartbeat-v7.json");

const NOW = Date.UTC(2026, 11, 19, 10);
function task(id) {
  return {
    id,
    title: "同名推广任务",
    revision: 1,
    body: "推广",
    attachments: [],
    execution: {
      id: randomUUID(),
      ideaId: id,
      runId: randomUUID(),
      profileId: "owner",
      backendId: "shoggoth",
      status: "interrupted",
      errorCode: null,
    },
  };
}
async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "optional-heartbeat-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  let clock = NOW,
    service;
  const now = () => clock;
  const store = new ProactiveStore({ paths, now }).open(),
    transcripts = new TranscriptStore({ paths, now });
  transcripts.open();
  t.after(async () => {
    await service?.close();
    transcripts.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const board = [task("one")],
    prompts = [],
    banners = [],
    sessions = new Map(),
    docs = new Map(),
    runs = new Map();
  const reminders = new InspirationReminderService({
    proactiveStore: store,
    now,
    inspirationStore: {
      listPage: () => ({ rows: board, total: board.length }),
      latestExecution: (id) => board.find((note) => note.id === id).execution,
    },
    inspirationService: { executionStatus: ({ status, errorCode }) => ({ status, errorCode }) },
  });
  const productStore = {
    getAgentProfile: (id) => ({
      id,
      agentId: id,
      runtime: "codex",
      backendId: "shoggoth",
      enabled: true,
    }),
  };
  const delivery = new NoticeDeliveryController({
    store,
    productStore,
    transcriptStore: transcripts,
    now,
    chatSessionStore: { getSession: (key) => sessions.get(key), touchSession() {} },
    validateNotice: (notice) => service.validateNotice(notice),
    readConfig: () => ({ notifications: { proactive: true } }),
    sendSystemNotice: async (payload) => {
      banners.push(payload);
      return { state: "submitted" };
    },
  });
  const replies = new Map();
  service = new ProactiveService({
    store,
    productStore,
    reminders,
    delivery,
    now,
    getCapability: () => ({ semanticVerified: true }),
    getProfileAvailability: () => true,
    getCoordinator: () => ({ isProactiveStatusOnly: (id) => runs.get(id)?.statusOnly }),
    heartbeatDocuments: {
      read(profileId) {
        const content = docs.get(profileId);
        return { content, revision: createHash("sha256").update(content).digest("hex") };
      },
    },
    dispatcher: {
      listRuns: () => [],
      getRun: (id) => runs.get(id),
      enqueue(run) {
        run.status = "running";
        runs.set(run.id, run);
        return run;
      },
    },
    executor: {
      async schedule({ run, prompt }) {
        prompts.push({ profile: run.profileId, prompt });
        await Promise.resolve();
        const text = await replies.get(run.profileId)?.(run);
        run.resultSummary = text || "私有表达-" + run.profileId + "-" + now();
        run.status = "completed";
        return run;
      },
    },
  });
  await service.open();
  async function check(
    profileId,
    { custom = "", explicit = false, language = "en", reply, statusOnly = true } = {},
  ) {
    const sessionKey = "key-" + profileId;
    const config = defaultConfig("heartbeat", profileId, NOW, "UTC");
    if (explicit) config.target = { mode: "explicit", sessionKey };
    docs.set(profileId, HEARTBEAT[language].join("\n") + custom);
    if (!sessions.has(sessionKey)) {
      sessions.set(sessionKey, { profileId, sessionKey, id: "main-" + profileId, status: "ready" });
      store.setTarget(profileId, {
        operationId: randomUUID(),
        profileId,
        sessionKey,
        createdAt: now(),
        deleted: false,
      });
      store.setMonitor({ operationId: randomUUID(), expectedRevision: 0, config });
    }
    replies.set(profileId, (run) => {
      run.statusOnly = statusOnly;
      return reply?.(run);
    });
    return service.check(store.claimOccurrence(config.id, now(), now()));
  }
  async function recover() {
    await delivery.recover();
    for (const entry of store.pendingOccurrences()) await service.check(entry, { recovery: true });
  }
  async function restart() {
    await service.close();
    transcripts.close();
    store.close();
    store.open();
    transcripts.open();
    await service.open();
  }
  function events() {
    return [...sessions.values()].flatMap((s) => transcripts.listEvents(s.profileId, s.id));
  }
  return {
    board,
    prompts,
    banners,
    events,
    service,
    transcripts,
    store,
    check,
    advance: (ms) => (clock += ms),
    recover,
    restart,
  };
}

test("three default checks share one app receipt, prefer the running owner and share no message text on restart", async (t) => {
  const ctx = await setup(t);
  const results = await Promise.all([
    ctx.check("a"),
    ctx.check("b"),
    ctx.check("owner", { language: "zh-CN" }),
  ]);
  assert.deepEqual(
    results.map((item) => item.state),
    ["deferred", "deferred", "published"],
  );
  await ctx.recover();
  assert.deepEqual(
    results.map((item) => ctx.store.getOccurrence(item.id).state),
    ["silent", "silent", "published"],
  );
  assert.equal(ctx.prompts.length, 3);
  assert.equal(ctx.events().length, 1);
  assert.match(ctx.events()[0].content.text, /私有表达-owner/u);
  assert.equal(ctx.banners.length, 1);
  assert.equal(ctx.banners[0].target.profileId, "owner");
  await ctx.restart();
  ctx.advance(3_601_000);
  assert.equal((await ctx.check("a")).reason, "duplicate_fact");
  assert.equal(ctx.events().length, 1);
  assert.equal(ctx.banners.length, 1);
  assert.match(ctx.prompts.at(-1).prompt, /"alreadyReported":true/u);
  assert.doesNotMatch(ctx.prompts.at(-1).prompt, /私有表达-|heartbeat-[a-f0-9]{64}.*"owner":/u);
});

test("parallel checks without the owner cannot race, and an unrelated favorite toggle does not renew the fact", async (t) => {
  const ctx = await setup(t);
  const group = await Promise.all(["a", "b", "c"].map((id) => ctx.check(id)));
  assert.equal(group.filter((value) => value.state === "published").length, 1);
  assert.equal(group.filter((value) => value.reason === "duplicate_fact").length, 2);
  ctx.board[0].favorite = true;
  ctx.board[0].revision++;
  ctx.advance(3_601_000);
  assert.equal((await ctx.check("owner")).reason, "duplicate_fact");
  assert.equal(ctx.events().length, 1);
  assert.equal(ctx.banners.length, 1);
});

test("history without a verified shared receipt is still a baseline, not a reason to suppress", async (t) => {
  const ctx = await setup(t);
  const old = await ctx.check("a", { reply: () => "NO_REPLY" });
  delete old.candidates[0].evidence[0].inspiration.failure;
  ctx.store.updateOccurrence(old.id, { candidates: old.candidates });
  await ctx.restart();
  ctx.advance(3_601_000);
  assert.equal((await ctx.check("a")).state, "published");
  const prompt = ctx.prompts.at(-1).prompt;
  assert.match(prompt, /"unchanged":true/u);
  assert.match(prompt, /"changed":false/u);
  assert.doesNotMatch(prompt, /"alreadyReported":true/u);
  assert.equal(ctx.events().length, 1);
  assert.equal(ctx.banners.length, 1);
});

test("ordinary replies based on tools or without a reliable review record stay independent", async (t) => {
  const ctx = await setup(t);
  await ctx.check("a");
  for (const [profile, statusOnly] of [
    ["used-tool", false],
    ["unknown", null],
  ]) {
    const extra = await ctx.check(profile, {
      statusOnly,
      reply: () => "文件已恢复，周三前可以交付。",
    });
    assert.equal(extra.response.reason, "agent_final_reply");
    assert.equal(optionalHeartbeatFact(extra), null);
    assert.equal(extra.state, "published");
  }
  assert.equal(ctx.events().length, 3);
  assert.equal(ctx.banners.length, 3);
});

test("an optional heartbeat publication cannot consume a separate daily Spark Notes review", async (t) => {
  const ctx = await setup(t);
  await ctx.check("owner");
  assert.equal((await ctx.check("a")).reason, "duplicate_fact");
  const note = ctx.board[0];
  const { reminders } = ctx.service;
  reminders.ideas.reminderPage = (bucket) => ({
    ideas: bucket === "active" ? [note] : [],
    nextCursor: null,
  });
  reminders.inspiration.refreshReminderProjection = () => {};
  reminders.inspiration.reminderView = () => ({
    ...note,
    archivedAt: null,
    favorite: false,
    latestExecution: { ...note.execution, finishedAt: NOW - 60_000 },
  });
  const config = { ...defaultConfig("inspiration", "owner", NOW, "UTC"), enabled: true };
  ctx.store.setMonitor({ operationId: randomUUID(), expectedRevision: 0, config });
  const daily = await ctx.service.check(ctx.store.claimOccurrence(config.id, NOW, NOW));
  assert.equal(daily.state, "published");
  assert.equal(daily.candidates[0].ideaId, note.id);
  assert.equal(ctx.events().length, 2);
  assert.equal(ctx.banners.length, 2);
  assert.equal(ctx.events().at(-1).content.proactiveNotice.kind, "inspiration");
});

test("independent mandates, distinct recipients, ambiguous sources and same-title distinct objects are never collapsed", async (t) => {
  const ctx = await setup(t);
  const a = await ctx.check("a");
  assert.ok(optionalHeartbeatFact(a));
  for (const agent of ["custom1", "custom2"]) {
    const report = await ctx.check(agent, { custom: "\nReport this separately every day." });
    assert.equal(report.state, "published");
    assert.equal(optionalHeartbeatFact(report), null);
  }
  const directed = await ctx.check("direct", { explicit: true });
  assert.equal(directed.state, "published");
  assert.equal(optionalHeartbeatFact(directed), null);
  ctx.board[0] = task("two");
  const b = await ctx.check("b");
  assert.notEqual(optionalHeartbeatFact(b).key, optionalHeartbeatFact(a).key);
  assert.equal(b.state, "published");
  ctx.board.push(task("three"));
  ctx.board[1].execution.status = "waiting_approval";
  const mixed = await ctx.check("mixed");
  assert.equal(mixed.state, "published");
  assert.equal(optionalHeartbeatFact(mixed), null);
  ctx.board.pop();
  ctx.board[0].execution.errorCode = "RUNTIME_ACCEPTANCE_UNCERTAIN";
  assert.equal(optionalHeartbeatFact(await ctx.check("uncertain")), null);
  assert.equal(ctx.events().length, 7);
  assert.equal(ctx.banners.length, 7);
});

test("unchanged status stays quiet but recovered files, changed deadlines and independent progress can be delivered", async (t) => {
  const ctx = await setup(t);
  await ctx.check("a");
  ctx.advance(60_000);
  assert.equal((await ctx.check("a")).state, "silent");
  const note = ctx.board[0];
  note.attachments.push({ id: "recovered-file" });
  note.revision++;
  ctx.advance(60_000);
  assert.equal((await ctx.check("a")).state, "published");
  assert.match(ctx.prompts.at(-1).prompt, /"changed":true/u);
  note.body += " 截止时间改为周三";
  note.revision++;
  ctx.advance(60_000);
  assert.equal((await ctx.check("a")).state, "published");
  const extra = await ctx.check("b", {
    reply: (run) => {
      const candidates = ctx.store
        .occurrenceForRun(run.id)
        .candidates.map(({ id, evidenceVersion }) => ({ id, evidenceVersion }));
      ctx.service.respond(run, {
        runId: run.id,
        outcome: "notice",
        candidates,
        reason: "additional_progress",
        body: "另外找到缺失的资料。",
      });
    },
  });
  assert.equal(extra.state, "published");
  assert.equal(optionalHeartbeatFact(extra), null);
  assert.equal(ctx.events().length, 4);
  assert.equal(ctx.banners.length, 4);
});

test("a failed append can be taken over only after expiry and a negative receipt check", async (t) => {
  const ctx = await setup(t);
  const original = ctx.transcripts.appendEvent.bind(ctx.transcripts);
  ctx.transcripts.appendEvent = () => {
    throw new Error("simulated append failure");
  };
  assert.equal((await ctx.check("owner")).state, "failed");
  ctx.transcripts.appendEvent = original;
  const pending = await ctx.check("b");
  assert.equal(pending.state, "deferred");
  await ctx.restart();
  assert.equal(ctx.events().length, 0);
  assert.equal(ctx.banners.length, 0);
  ctx.advance(16_000);
  await ctx.recover();
  assert.equal(ctx.store.getOccurrence(pending.id).state, "published");
  assert.equal(ctx.events().length, 1);
  assert.equal(ctx.banners.length, 1);
  assert.equal(ctx.prompts.length, 2);
});

test("a durable transcript receipt blocks takeover after an uncertain commit and restart", async (t) => {
  const ctx = await setup(t);
  const original = ctx.transcripts.appendEvent.bind(ctx.transcripts);
  ctx.transcripts.appendEvent = (input) => {
    original(input);
    throw Object.assign(new Error("uncertain"), { committedUncertain: true });
  };
  assert.equal((await ctx.check("owner")).state, "needs_verification");
  ctx.transcripts.appendEvent = original;
  await ctx.restart();
  ctx.advance(16_000);
  assert.equal((await ctx.check("b")).reason, "duplicate_fact");
  assert.equal(ctx.events().length, 1);
  assert.equal(ctx.banners.length, 0);
});

test("the optional coordination switch leaves ordinary independent deliveries intact", async (t) => {
  const prior = process.env.SHOGGOTH_OPTIONAL_NOTICE_COORDINATION;
  t.after(() => {
    if (prior === undefined) delete process.env.SHOGGOTH_OPTIONAL_NOTICE_COORDINATION;
    else process.env.SHOGGOTH_OPTIONAL_NOTICE_COORDINATION = prior;
  });
  process.env.SHOGGOTH_OPTIONAL_NOTICE_COORDINATION = "0";
  const ctx = await setup(t);
  const results = await Promise.all([ctx.check("a"), ctx.check("b"), ctx.check("owner")]);
  assert.deepEqual(
    results.map((item) => item.state),
    ["published", "published", "published"],
  );
  assert.equal(ctx.events().length, 3);
  assert.equal(ctx.banners.length, 3);
});
