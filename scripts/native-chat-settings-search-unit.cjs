"use strict";
const assert = require("node:assert/strict");
const { randomUUID: id } = require("node:crypto");
const { test } = require("node:test");
const { fixture } = require("./fixtures/inspiration-coordinator-fixture.cjs");
const { createChatServiceController } = require("../app/agent-service/chat-service-controller");
const { modelCapabilities } = require("../app/agent-service/chat-model-settings");
const { validateProfileServiceResult } = require("../app/agent-service/profile-service-protocol");
const { validateChatServiceParams } = require("../app/agent-service/chat-service-protocol");
const { PendingCommandInbox } = require("../app/agent-service/pending-command-inbox");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { computeCatalogRevision } = require("../app/core/model-catalog-revision");
const { normalizeSession } = require("../app/agent-service/chat-session-store");
const model = {
  id: "catalog-model",
  displayName: "Catalog model",
  description: "",
  isDefault: true,
  capabilities: {
    thinkingOptions: ["low", "medium", "high", "ultra"],
    thinkingDefault: "medium",
    fastTier: "fast",
  },
};
const page = { models: [model], nextCursor: null, hasMore: false };
const makeSession = (f, profileId = f.profile.id) =>
  f.sessions.createSession({
    operationId: id(),
    profileId,
    workspace: f.root,
    createdAt: Date.now(),
  });
async function controllerFor(t, f, extra = {}) {
  const controller = createChatServiceController({
    paths: f.paths,
    productStore: f.productStore,
    chatSessionStore: f.sessions,
    coordinator: f.coordinator,
    transcriptStore: f.transcript,
    cursorSecret: Buffer.alloc(32, 7),
    listProfileModels: async () => page,
    ...extra,
  });
  await controller.open();
  t.after(() => controller.close());
  return controller;
}

test("model catalog retains only runtime-advertised effort and speed capabilities", () => {
  const caps = modelCapabilities({
    supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "ultra" }],
    defaultReasoningEffort: "medium",
    serviceTiers: [{ id: "priority" }],
  });
  assert.deepEqual(caps, {
    thinkingOptions: ["medium", "ultra"],
    thinkingDefault: "medium",
    fastTier: "priority",
  });
  assert.deepEqual(modelCapabilities({ model: "gpt-fast-reasoning" }), {
    thinkingOptions: [],
    thinkingDefault: null,
    fastTier: null,
  });
  assert.deepEqual(validateProfileServiceResult("profile.models.list", page), page);
  const revision = (options) =>
    computeCatalogRevision({ runtime: [{ id: "same-model", ...options }] });
  assert.notEqual(revision({ fast: false }), revision({ fast: true }));
  assert.notEqual(
    revision({ thinkingOptions: ["high"] }),
    revision({ thinkingOptions: ["high", "ultra"] }),
  );
  assert.notEqual(revision({ thinkingDefault: "high" }), revision({ thinkingDefault: "medium" }));
  assert.throws(
    () =>
      validateChatServiceParams("chat.session.settings.set", {
        sessionKey: id(),
        patch: { fastMode: "yes" },
      }),
    { code: "INVALID_PARAMS" },
  );
});

test("onboarding sends one greeting only to an empty conversation and keeps an existing history intact", async (t) => {
  const f = await fixture(t),
    session = makeSession(f),
    controller = await controllerFor(t, f);
  const verify = () =>
    controller.ensureGreetings({ profileIds: [f.profile.id], textFor: () => "Hello" });
  assert.deepEqual(verify(), { greeted: [f.profile.id], settled: [f.profile.id] });
  const journal = () => f.transcript.listEvents(f.profile.id, session.id);
  const initial = journal();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].content.text, "Hello");
  f.transcript.close();
  f.transcript.open();
  assert.deepEqual(verify(), { greeted: [], settled: [f.profile.id] });
  assert.deepEqual(journal(), initial);
});

test("session settings validate the profile catalog, persist across reopen, and reset on model change", async (t) => {
  const f = await fixture(t),
    session = makeSession(f),
    controller = await controllerFor(t, f);
  const set = (patch) =>
    controller.handle("chat.session.settings.set", { sessionKey: session.sessionKey, patch });
  assert.equal(
    Object.hasOwn(session, "modelSettings"),
    false,
    "a new session has no settings until one is chosen",
  );
  // 0.8.136 removed pre-baseline schema migrations; only the current shape is accepted.
  assert.equal(
    normalizeSession({ ...session, modelSettings: { thinkingLevel: "high", serviceTier: null } })
      .modelSettings.thinkingLevel,
    "high",
  );
  assert.throws(
    () => normalizeSession({ ...session, modelSettings: { thinkingLevel: "high" } }),
    { code: "CHAT_SESSION_INVALID" },
    "partial settings are rejected",
  );
  await assert.rejects(set({ thinkingLevel: "xhigh" }), {
    code: "CHAT_SESSION_MODEL_SETTINGS_INVALID",
  });
  await set({ thinkingLevel: "high" });
  await set({ fastMode: true });
  f.sessions.close();
  f.sessions.open();
  assert.deepEqual(f.sessions.getSession(session.sessionKey).modelSettings, {
    thinkingLevel: "high",
    serviceTier: "fast",
  });
  await set({ thinkingLevel: null });
  assert.equal(f.sessions.getSession(session.sessionKey).modelSettings.serviceTier, "fast");
  await set({ fastMode: false });
  assert.equal(f.sessions.getSession(session.sessionKey).modelSettings.serviceTier, null);
  f.sessions.setModelOverride(session.sessionKey, "other-model");
  assert.deepEqual(f.sessions.getSession(session.sessionKey).modelSettings, {
    thinkingLevel: null,
    serviceTier: null,
  });
  await assert.rejects(set({ thinkingLevel: "high" }), {
    code: "CHAT_SESSION_MODEL_NOT_AVAILABLE",
  });
});

// Since 7142a98a settings are conversation defaults captured by the next run,
// so they may change while a run is in flight; a concurrent model change still wins.
test("settings apply during an in-flight run and refuse a model changed during catalog lookup", async (t) => {
  const f = await fixture(t),
    session = makeSession(f);
  let busy = false,
    changeModel = false;
  const controller = await controllerFor(t, f, {
    coordinator: {
      listRuns: () =>
        busy ? [{ source: "chat", sourceId: session.sessionKey, status: "queued" }] : [],
      getRun() {},
      send() {},
      subscribeRun() {},
    },
    listProfileModels: async () => {
      if (changeModel) f.sessions.setModelOverride(session.sessionKey, "new-model");
      return page;
    },
  });
  busy = true;
  await controller.handle("chat.session.settings.set", {
    sessionKey: session.sessionKey,
    patch: { fastMode: true },
  });
  assert.deepEqual(f.sessions.getSession(session.sessionKey).modelSettings, {
    thinkingLevel: null,
    serviceTier: "fast",
  });
  busy = false;
  changeModel = true;
  await assert.rejects(
    controller.handle("chat.session.settings.set", {
      sessionKey: session.sessionKey,
      patch: { thinkingLevel: "high" },
    }),
    { code: "CHAT_SESSION_NOT_READY" },
  );
  assert.deepEqual(
    f.sessions.getSession(session.sessionKey).modelSettings,
    { thinkingLevel: null, serviceTier: null },
    "the concurrent model change resets the earlier settings and the stale patch is not applied",
  );
});

test("persisted effort and fast settings reach Codex turn/start and inherited effort clears the old override", async (t) => {
  let f, inbox;
  t.after(async () => {
    await f?.coordinator.close();
    await inbox?.close();
  });
  f = await fixture(t);
  inbox = await new PendingCommandInbox({
    paths: f.paths,
    cryptoBroker: {
      async encrypt(bytes) {
        return Buffer.from(bytes);
      },
      async decrypt(bytes) {
        return Buffer.from(bytes);
      },
    },
  }).open();
  f.coordinator.inbox = inbox;
  const session = makeSession(f),
    inputs = [];
  const start = f.host.turnStart.bind(f.host);
  f.host.turnStart = (input) => {
    inputs.push(input);
    return start(input);
  };
  f.host.modelList = async () => ({
    data: [{ model: "catalog-model", isDefault: true, defaultReasoningEffort: "medium" }],
    nextCursor: null,
  });
  f.sessions.setModelSettings(session.sessionKey, { thinkingLevel: "high", serviceTier: "fast" });
  const first = await f.coordinator.send({
    operationId: id(),
    sessionKey: session.sessionKey,
    prompt: "hello",
  });
  await f.coordinator.waitForIdle(first.run.id);
  assert.equal(inputs[0].effort, "high");
  assert.equal(inputs[0].serviceTier, "fast");
  f.host.complete(f.dispatcher.getRun(first.run.id));
  await f.coordinator.waitForIdle(first.run.id);
  f.sessions.setModelSettings(session.sessionKey, { thinkingLevel: null, serviceTier: null });
  const second = await f.coordinator.send({
    operationId: id(),
    sessionKey: session.sessionKey,
    prompt: "again",
  });
  await f.coordinator.waitForIdle(second.run.id);
  assert.equal(inputs[1].effort, "medium");
  assert.equal(inputs[1].serviceTier, null);
});

test("native search returns durable message anchors and filenames, respects profile ownership and limits", async (t) => {
  const f = await fixture(t),
    session = makeSession(f),
    foreign = makeSession(f, "different-profile");
  const controller = await controllerFor(t, f);
  const append = (target, kind, text, attachments) => {
    f.transcript.ensureSession({ profileId: target.profileId, sessionId: target.id });
    const messageId = id();
    f.transcript.appendEvent({
      id: messageId,
      profileId: target.profileId,
      sessionId: target.id,
      kind,
      content: { text, ...(attachments ? { attachments } : {}) },
    });
    return messageId;
  };
  append(foreign, "user", "不能泄露 中文需求");
  const first = append(session, "user", "🙂".repeat(45) + "中文需求 alpha");
  append(session, "assistant", "确认 ALPHA 中文需求");
  const fileId = append(session, "user", "", [
    { id: id(), name: "附件说明.pdf", mimeType: "application/pdf", size: 5 },
  ]);
  f.transcript.importHistoryItems({
    profileId: session.profileId,
    sessionId: session.id,
    items: [
      {
        id: "imported-message",
        runId: null,
        role: "assistant",
        type: "text",
        fragment: null,
        createdAt: 30,
        payload: {
          message: {
            id: "imported-message",
            role: "assistant",
            content: [
              { type: "text", text: "legacy line" },
              { type: "thinking", thinking: "unsearchable thought" },
              { type: "text", text: "second line" },
            ],
          },
        },
      },
    ],
  });
  f.transcript.appendEvent({
    id: id(),
    profileId: session.profileId,
    sessionId: session.id,
    kind: "user",
    contextExcluded: true,
    content: { text: "hidden resume token", transcriptType: "chat.context.resumed" },
  });
  const find = (query, limit = 50) =>
    controller.handle("chat.search", { profileId: f.profile.id, query, limit });
  const result = await find("中文需求");
  assert.equal(result.results.length, 2);
  assert.equal(result.truncated, false);
  assert.ok(
    result.results.every(
      (item) => item.sessionKey === session.sessionKey && item.snippet.isWellFormed(),
    ),
  );
  assert.ok(result.results.some((item) => item.messageId === first));
  assert.equal((await find("alpha", 1)).truncated, true);
  assert.equal((await find("附件说明")).results[0].messageId, fileId);
  assert.equal((await find("legacy line\nsecond line")).results[0].messageId, "imported-message");
  assert.deepEqual((await find("unsearchable thought")).results, []);
  assert.deepEqual((await find("hidden resume token")).results, []);
  assert.deepEqual((await find("cannot find")).results, []);
  assert.equal(f.host.turnStarts, 0);
});

test("search checks only visited Runs, rechecks Cron visibility and preserves Unicode snippet boundaries", async (t) => {
  const f = await fixture(t),
    session = makeSession(f);
  const visited = new Set();
  let disposition = "silent";
  const controller = await controllerFor(t, f, {
    coordinator: {
      listRuns: () => [],
      getRun() {},
      send() {},
      subscribeRun() {},
      getCronOutput(runId) {
        visited.add(runId);
        return runId === "cron" ? { disposition } : null;
      },
    },
  });
  const append = (runId, text) =>
    f.transcript.appendEvent({
      id: runId,
      runId,
      profileId: session.profileId,
      sessionId: session.id,
      kind: "user",
      content: { text },
    });
  for (let i = 0; i < 12; i++) append(`old-${i}`, "needle");
  const text = "head🙂" + "a".repeat(59) + "needle" + "🙂ab".repeat(150);
  append("newest-chat", text);
  append("cron", "needle");
  const search = () =>
    controller.handle("chat.search", { profileId: session.profileId, query: "needle", limit: 1 });
  f.transcript.listEvents = () => assert.fail("search cloned the whole transcript");
  const first = await search();
  const offset = Array.from(text.slice(0, text.indexOf("needle") - 60)).length;
  assert.equal(
    first.results[0].snippet,
    `…${Array.from(text)
      .slice(offset, offset + 180)
      .join("")}…`,
  );
  assert.equal(first.truncated, true);
  assert.deepEqual([...visited], ["cron", "newest-chat", "old-11"]);
  disposition = "deliver";
  visited.clear();
  assert.equal((await search()).results[0].messageId, "cron");
  assert.deepEqual([...visited], ["cron", "newest-chat"]);
});

test("Run-aligned history pages match full-journal pagination across retries, interleaved Runs and hidden tails", async (t) => {
  const f = await fixture(t),
    session = makeSession(f);
  const transcript = f.transcript;
  const full = Object.create(transcript);
  full.historyWindow = undefined;
  let disposition = "silent";
  const visited = new Set();
  const coordinator = {
    listRuns: () => [],
    send() {},
    subscribeRun() {},
    getRun: () => null,
    getCronOutput(runId) {
      visited.add(runId);
      return runId === "scheduled" ? { disposition } : null;
    },
  };
  const paged = await controllerFor(t, f, { coordinator });
  const reference = await controllerFor(t, f, { coordinator, transcriptStore: full });
  let seq = 0;
  const append = (runId, kind, content, contextExcluded = false) =>
    transcript.appendEvent({
      id: `edge-${++seq}`,
      runId,
      profileId: session.profileId,
      sessionId: session.id,
      kind,
      content,
      contextExcluded,
    });
  const message = (runId) => append(runId, "user", { text: `Message ${seq}` });
  message(null);
  for (let i = 0; i < 10; i++) message(`early-${i}`);
  append("timeout", "error", {
    transcriptType: "terminal",
    text: "timed out",
    errorCode: "PRODUCT_COMPACTION_TIMEOUT",
  });
  append("interleaved", "assistant", { text: "old snapshot", segmentId: "shared" });
  for (let i = 0; i < 10; i++) message(`middle-${i}`);
  append("crossing", "assistant", { text: "commentary", phase: "commentary" });
  append("interleaved", "assistant", { text: "updated snapshot", segmentId: "shared" });
  append(
    "retry",
    "user",
    { transcriptType: "chat.context.resumed", retryOf: "timeout", text: "resume" },
    true,
  );
  append("crossing", "assistant", { text: "final", phase: "final_answer" });
  for (let i = 0; i < 15; i++) message("scheduled");
  for (let i = 0; i < 15; i++) message(`recent-${i}`);
  const read = (controller, cursor, limit) =>
    controller.handle("chat.history", { sessionKey: session.sessionKey, cursor, limit }, "page");
  await read(paged, null, 5);
  assert(
    visited.size <= 12 && !visited.has("early-0"),
    "a full recent page should read only nearby Runs",
  );
  for (const visible of ["silent", "deliver"]) {
    disposition = visible;
    for (const limit of [1, 5, 12]) {
      let cursor = null;
      const ids = new Set();
      do {
        const page = await read(paged, cursor, limit);
        assert.deepEqual(page, await read(reference, cursor, limit));
        for (const row of page.messages) {
          assert(!ids.has(row.id));
          ids.add(row.id);
          assert.notEqual(row.runId, "timeout");
          if (visible === "silent") assert.notEqual(row.runId, "scheduled");
        }
        cursor = page.nextCursor;
      } while (cursor !== null);
      assert(ids.has("edge-1"));
    }
  }
});

test("backend exposes settings and native search through existing generic chat routes", async (t) => {
  const f = await fixture(t),
    session = makeSession(f),
    controller = await controllerFor(t, f);
  const backend = new ShoggothBackend({ paths: f.paths });
  backend._profilesByAgent.set(f.profile.agentId, f.profile);
  backend._sessionsByKey.set(session.sessionKey, session);
  backend._call = (method, params) => controller.handle(method, params);
  const key = `agent:${f.profile.agentId}:${session.sessionKey}`;
  assert.deepEqual(await backend.setSessionThinking(key, { level: "high" }), {
    level: "high",
    scope: "session",
  });
  assert.deepEqual(await backend.setSessionFast(key, { fast: true }), {
    fast: true,
    scope: "session",
  });
  assert.equal(backend._rows[0].thinkingLevel, "high");
  assert.equal(backend._rows[0].fastMode, true);
  f.transcript.ensureSession({ profileId: f.profile.id, sessionId: session.id });
  f.transcript.appendEvent({
    id: id(),
    profileId: f.profile.id,
    sessionId: session.id,
    kind: "user",
    content: { text: "native search" },
  });
  const found = await backend.searchChat(f.profile.agentId, "native", { limit: 100 });
  assert.equal(found.supported, true);
  assert.equal(found.results[0].key, key);
  assert.equal((await backend.searchChat("other-agent", "native")).supported, false);
});
