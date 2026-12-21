"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  readContextStats,
  validContextStats,
} = require("../app/agent-service/native-extension-context");

const session = {
  id: "session-a",
  profileId: "alpha",
  sessionKey: "key-a",
  status: "ready",
  title: "演示",
  updatedAt: 100,
  runtimeSessionId: "private-thread",
};
const composition = {
  historyDelivered: true,
  toolExposure: "all",
  toolCount: 4,
  toolTokens: 250,
  historyTokens: 30,
  skillTokens: 20,
  rulesTokens: 30,
  definitionTokens: 50,
  memoryTokens: 40,
  messageTokens: 10,
};
const context = { usedTokens: 750, windowTokens: 4096, quality: "exact" };
const metadata = {
  models: ["gpt-5.4"],
  modelSource: "reported",
  context,
  usage: { inputTokens: 400, outputTokens: 50, totalTokens: 450, cachedInputTokens: 0 },
};
const absent = { code: "EXTENSION_NOT_FOUND" };
function fixture() {
  const sessions = [structuredClone(session)],
    runs = new Map(),
    events = [],
    snapshots = [];
  const deps = {
    chatSessionStore: {
      listProfileSessions: () => sessions,
      findSessionById: (id) => sessions.find((item) => item.id === id),
      getCronSessionOrigin: (key) => (key === "group-cron" ? { cronJobId: "job" } : null),
    },
    isGroupCronJob: (id) => id === "job",
    assertSecretSafe: (text) => {
      if (text.includes("canary")) throw Error("secret");
    },
    coordinator: {
      getRunSessionKey: (run) => run.sourceId,
      isInternalChatSession: (key) => key === "internal",
      isBackgroundTaskSession: (key) => key === "background",
      getCronOutput: (run) => run.cronOutput,
      getRuntimeContext: () => null,
    },
    workDispatcher: { getRunReadOnly: (id) => runs.get(id) },
    transcriptStore: {
      eventsView(profileId, sessionId) {
        assert.equal(profileId, session.profileId);
        assert.equal(sessionId, session.id);
        return events;
      },
    },
    contextBreakdownReader: {
      forRun(run) {
        snapshots.push(run.id);
        return { runId: run.id, snapshotId: run.contextSnapshotId, composition };
      },
    },
  };
  function event(runId, kind, content, extra = {}) {
    events.push({
      sessionId: session.id,
      runId,
      kind,
      content,
      seq: events.length + 1,
      occurredAt: events.length + 11,
      ...extra,
    });
  }
  function turn(id, overrides = {}, responseMetadata = metadata) {
    runs.set(id, {
      id,
      profileId: session.profileId,
      source: "chat",
      sourceId: session.sessionKey,
      contextSnapshotId: "ctx-" + "a".repeat(64),
      status: "completed",
      ...overrides,
    });
    event(id, "user", { text: "private-input" });
    event(id, "assistant", { text: "private-activity", phase: "commentary" });
    event(id, "tool_call", { tool: { name: "read_file", arguments: { path: "private-args" } } });
    event(id, "tool_result", { tool: { name: "read_file", resultSummary: "private-output" } });
    event(id, "assistant", { text: "private-answer", phase: "final_answer" });
    event(id, "status", { transcriptType: "terminal", status: "completed", responseMetadata });
  }
  const read = (runId = null, sessionId = session.id) =>
    readContextStats(deps, { profileId: session.profileId, sessionId, runId });
  return { sessions, runs, events, snapshots, deps, event, turn, read };
}

test("session picker uses only explicit titles and filters inaccessible sessions before reading transcripts", () => {
  const { sessions, deps, read } = fixture();
  deps.transcriptStore.eventsView = () => {
    throw Error("not a picker dependency");
  };
  for (const status of ["archived", "delete_pending", "deleted"])
    sessions.push({ ...session, id: status, status });
  for (const sessionKey of ["internal", "background", "group-cron"])
    sessions.push({ ...session, id: sessionKey, sessionKey });
  sessions.push({ ...session, id: "foreign", profileId: "beta" });
  for (const item of sessions.slice(1)) assert.throws(() => read(null, item.id), absent);
  sessions.push(
    { ...session, id: "s2", title: "x".repeat(80) + "canary", updatedAt: 150 },
    { ...session, id: "s3", title: "y".repeat(81), updatedAt: 200 },
    { ...session, id: "s4", title: "sk-" + "x".repeat(32), updatedAt: 120 },
  );
  assert.deepEqual(read(null, null), {
    profileId: "alpha",
    sessionId: null,
    truncated: false,
    sessions: [
      { id: "s3", title: "y".repeat(80), updatedAt: 200 },
      { id: "s2", title: null, updatedAt: 150 },
      { id: "s4", title: null, updatedAt: 120 },
      { id: session.id, title: "演示", updatedAt: 100 },
    ],
  });
  assert.throws(() => read("r", null), absent);
  for (let i = 0; i < 63; i++) sessions.push({ ...session, id: "recent-" + i, updatedAt: 300 + i });
  const page = read(null, null);
  assert.equal(page.truncated, true);
  assert.equal(page.sessions.length, 60);
  assert.equal(page.sessions.at(-1).id, "recent-3");
});

test("terminal usage, current reading and the selected composition have distinct sources", () => {
  const { turn, event, deps, snapshots, read } = fixture();
  turn("first", { createdAt: 4, finishedAt: 16 });
  event(
    null,
    "status",
    { transcriptType: "context.native.compacted", runtimeSessionId: session.runtimeSessionId },
    { contextExcluded: true },
  );
  turn("second", { createdAt: 100, startedAt: 18 });
  deps.coordinator.getRuntimeContext = () => ({
    contextUsage: {
      runtimeSessionId: session.runtimeSessionId,
      usedTokens: 543,
      contextWindow: 5000,
      quality: "estimated",
      observedAt: 50,
    },
  });
  const result = read("first");
  assert.deepEqual(snapshots, ["first"]);
  assert.deepEqual(result.composition, composition);
  assert.deepEqual(result.current, { usedTokens: 543, windowTokens: 5000, quality: "estimated" });
  assert.deepEqual(result.counts, { userMessages: 2, replies: 2, toolCalls: 2, compactions: 1 });
  assert.deepEqual(result.tools, [{ name: "read_file", count: 2 }]);
  assert.deepEqual(result.turns[0], {
    runId: "first",
    at: 16,
    durationMs: 12,
    model: "gpt-5.4",
    toolCalls: 1,
    context,
    ...metadata.usage,
    cacheWriteInputTokens: null,
  });
  assert.equal(result.turns[1].durationMs, 5);
  assert.doesNotMatch(JSON.stringify(result), /private|snapshotId|sessionKey|arguments|content/);
  assert.equal(read().runId, "second");
  assert.deepEqual(snapshots, ["first", "second"]);
});

test("cross-session, cross-profile, missing, silent and maintenance runs cannot select a snapshot", () => {
  const { turn, event, read, snapshots } = fixture();
  turn("other-profile", { profileId: "beta" });
  turn("other-session", { sourceId: "key-b" });
  turn("silent", { source: "cron", cronOutput: { disposition: "silent" } });
  turn("maintenance", { source: "compaction" });
  event("missing", "status", { transcriptType: "terminal", responseMetadata: metadata });
  event(null, "user", { text: "private" }, { sessionId: "session-b" });
  for (const id of ["other-profile", "other-session", "silent", "maintenance", "missing"])
    assert.throws(() => read(id), absent);
  assert.deepEqual(snapshots, []);
  const result = read();
  assert.equal(result.runId, null);
  assert.equal(result.current, null);
  assert.deepEqual(result.counts, { userMessages: 0, replies: 0, toolCalls: 0, compactions: 0 });
});

test("absent and stale measurements stay null, and malformed snapshots never expose data", () => {
  const { turn, event, deps, read } = fixture();
  turn("r1");
  deps.coordinator.getRuntimeContext = () => ({
    contextUsage: {
      runtimeSessionId: session.runtimeSessionId,
      usedTokens: 50,
      contextWindow: 4000,
      quality: "exact",
      observedAt: 1,
    },
  });
  assert.deepEqual(read().current, context);
  event(null, "status", { transcriptType: "context.native.compacted" }, { contextExcluded: true });
  deps.coordinator.getRuntimeContext = () => ({
    contextUsage: {
      runtimeSessionId: "retired",
      usedTokens: 700,
      contextWindow: 5000,
      quality: "exact",
      observedAt: 50,
    },
  });
  assert.equal(read().current, null);
  deps.contextBreakdownReader.forRun = (run) => ({
    runId: "other",
    snapshotId: run.contextSnapshotId,
    composition,
  });
  turn("r2", {}, { models: ["canary"] });
  event("r2", "tool_call", { toolName: "canary" });
  const result = read();
  assert.equal(result.composition, null);
  assert.equal(result.current, null);
  assert.equal(result.turns.at(-1).totalTokens, null);
  assert.doesNotMatch(JSON.stringify(result), /canary/);
  deps.transcriptStore.eventsView = () => {
    throw Error("private");
  };
  assert.throws(
    () => read(),
    (e) => e.code === "EXTENSION_UNAVAILABLE" && !e.message.includes("private"),
  );
});

test("recent turns are bounded, session totals are not clipped, and unexplained IPC fields fail closed", () => {
  const { turn, read } = fixture();
  for (let i = 0; i < 61; i++) turn("run-" + i);
  const result = read();
  assert.equal(result.turns.length, 60);
  assert.equal(result.truncated, true);
  assert.equal(result.turnOffset, 1);
  assert.equal(validContextStats({ ...result, turnOffset: 0 }), false);
  assert.equal(result.counts.userMessages, 61);
  assert.equal(result.turns[0].runId, "run-1");
  assert.throws(() => read("run-0"), absent);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 60 * 1024);
  assert.equal(validContextStats(result), true);
  for (const patch of [
    { text: "secret" },
    { runId: "no-such-run" },
    { current: { ...context, display: "private" } },
    { composition: { ...composition, body: "private" } },
    { tools: [{ name: "read", count: -1 }] },
    { turns: [{ ...result.turns.at(-1), inputTokens: -1 }] },
    { turns: [...result.turns, result.turns[0]] },
  ]) {
    assert.equal(validContextStats({ ...result, ...patch }), false);
  }
});
