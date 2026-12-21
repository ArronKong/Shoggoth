"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { readCodexRolloutTerminal } = require("../app/agent-service/codex-rollout-terminal");
const { MAX_HISTORY_BYTES } = require("../app/agent-service/codex-thread-history-reader");
const {
  openFixture,
  sendAndDrain,
  FakeHost,
  recoveryStore,
  waitUntil,
  SESSION_KEY,
} = require("./shoggoth-work-run-coordinator-unit.cjs");

function rollout(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-terminal-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const id = randomUUID(),
    turnId = randomUUID(),
    operationId = "send-" + randomUUID();
  const file = path.join(
    home,
    "sessions",
    "2026",
    "12",
    "03",
    `rollout-2026-12-03T18-06-00-${id}.jsonl`,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const thread = {
    id,
    threadSource: `shoggoth:${SESSION_KEY}:bind-existing`,
    historyMode: "paginated",
    path: file,
    turns: [],
  };
  const text = "Archived final answer";
  const event = (type, fields) => ({
    type: "event_msg",
    payload: { type, turn_id: turnId, ...fields },
  });
  const header = { type: "session_meta", payload: { id, thread_source: thread.threadSource } };
  const started = event("task_started", { root_turn_id: turnId });
  const user = event("item_completed", {
    thread_id: id,
    item: { type: "UserMessage", client_id: operationId },
  });
  const answer = {
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      status: "completed",
      phase: "final_answer",
      id: "final-id",
      content: [{ type: "output_text", text }],
      internal_chat_message_metadata_passthrough: { turn_id: turnId },
    },
  };
  const done = event("task_complete", { root_turn_id: turnId, last_agent_message: text });
  const write = (...rows) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", {
      mode: 0o600,
    });
  const read = (overrides = {}) =>
    readCodexRolloutTerminal(
      home,
      { ...thread, ...overrides },
      turnId,
      operationId,
      MAX_HISTORY_BYTES,
    );
  return {
    home,
    thread,
    id,
    turnId,
    operationId,
    file,
    text,
    event,
    started,
    header,
    user,
    answer,
    done,
    write,
    read,
  };
}

function paginatedHost(f, threads = [f.thread]) {
  const host = new FakeHost([], { threads });
  host.runtimeEnvironment = { home: f.home };
  const start = host.turnStart.bind(host);
  host.turnStart = async (params) => {
    const result = await start(params);
    const acceptedId = host.turnStartCalls === 1 ? f.turnId : randomUUID();
    host.threads[0].turns.at(-1).id = result.turn.id = acceptedId;
    return result;
  };
  host.threadTurnsList = async () => ({
    nextCursor: null,
    data: host.threads[0].turns.map((turn) => ({ ...turn, items: [] })),
  });
  host.threadItemsList = async () => ({ nextCursor: null, data: host.indexedItems || [] });
  return host;
}

async function live(t, f, options = {}) {
  const host = paginatedHost(f);
  const value = await openFixture({
    host,
    sessionStatus: "ready",
    threadId: f.id,
    terminalRetryDelaysMs: [0],
    ...options,
  });
  t.after(() => value.coordinator.close());
  const { ack } = await sendAndDrain(value, { operationId: f.operationId });
  assert.equal(
    value.dispatcher.getRun(ack.run.id).status,
    "running",
    "an empty starting index must allow execution",
  );
  const identity = { known: true, threadId: f.id, turnId: f.turnId };
  return {
    ...value,
    runId: ack.run.id,
    complete: (status = "completed") =>
      host.emit({
        ...identity,
        type: "complete",
        method: "turn/completed",
        status,
        terminalEvidence: { id: f.turnId, status },
      }),
    final: () =>
      host.emit({
        ...identity,
        type: "text",
        method: "item/completed",
        itemId: "final-id",
        phase: "final_answer",
        text: f.text,
      }),
  };
}

test("missing SQLite items reconcile the exact completed send once, preserving its single reply", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.answer, f.done);
  v.final();
  v.complete();
  v.complete();
  const run = await v.coordinator.waitForIdle(v.runId);
  assert.equal(run.status, "completed");
  assert.equal(run.resultSummary, f.text);
  assert.equal(v.inbox.get(f.operationId).state, "completed");
  const replay = v.coordinator.subscribeRun(run.id, { streamId: null, afterSeq: 0 }, () => {});
  assert.equal(replay.events.filter((e) => e.type === "terminal").length, 1);
  assert.deepEqual(
    replay.events.filter((e) => e.type === "text").map((e) => e.payload.text),
    [f.text],
  );
  replay.unsubscribe();
  assert.equal(v.host.turnStartCalls, 1);
  const next = await sendAndDrain(v, { operationId: "next-" + randomUUID() });
  assert.equal(v.dispatcher.getRun(next.ack.run.id).status, "running");
  assert.notEqual(v.dispatcher.getRun(next.ack.run.id).runtimeTurnRef.turnId, f.turnId);
  assert.equal(v.host.turnStartCalls, 2);
});

test("service restart confirms the original send even when SQLite has no turn row and sends nothing", async (t) => {
  const f = rollout(t),
    store = recoveryStore(),
    first = await live(t, f, { runExecutionStore: store });
  await first.coordinator.close();
  f.write(f.header, f.started, f.user, f.answer, f.done);
  const host = paginatedHost(f);
  const second = await openFixture({
    runExecutionStore: store,
    host,
    dispatcher: first.dispatcher,
    inbox: first.inbox,
    sessions: first.sessions,
  });
  t.after(() => second.coordinator.close());
  assert.equal(second.dispatcher.getRun(first.runId).status, "completed");
  assert.equal(second.inbox.get(f.operationId).state, "completed");
  assert.equal(host.turnStartCalls, 0);
  assert.equal(host.threadStartCalls, 0);
  assert.equal(store.records.has(first.runId), false);
});

test("a lost completion notification and a delayed durable receipt reconcile without blocking or resending", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.answer);
  let reads = 0;
  v.host.threadItemsList = async () => {
    reads++;
    return { data: [], nextCursor: null };
  };
  v.final();
  await waitUntil(() => reads > 0, 5000, "first passive check");
  assert.equal((await v.coordinator.waitForIdle(v.runId)).status, "running");
  fs.appendFileSync(f.file, JSON.stringify(f.done) + "\n");
  await waitUntil(
    () => v.dispatcher.getRun(v.runId).status === "completed",
    8000,
    "delayed completion check",
  );
  assert.equal(v.host.turnStartCalls, 1);
});

test("a final item without a native terminal keeps the run active; unconfirmed completion stops after bounded checks", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.answer);
  let reads = 0;
  v.host.threadItemsList = async () => {
    reads++;
    return { data: [], nextCursor: null };
  };
  v.final();
  await waitUntil(() => reads > 0, 5000, "passive history read");
  assert.equal((await v.coordinator.waitForIdle(v.runId)).status, "running");
  v.complete();
  const terminal = await v.coordinator.waitForIdle(v.runId);
  assert.equal(terminal.status, "interrupted");
  assert.equal(terminal.errorCode, "CODEX_TERMINAL_RECONCILIATION_FAILED");
  assert.equal(v.host.turnStartCalls, 1);
});

test("a recovered index binding permits the live terminal; a failed later read cannot erase a known gap", async (t) => {
  for (const restored of [true, false]) {
    const f = rollout(t),
      v = await live(t, f);
    let reads = 0;
    v.host.threadItemsList = async () => {
      if (++reads === 1) return { data: [], nextCursor: null };
      if (!restored) throw new Error("history unavailable");
      return {
        nextCursor: null,
        data: [{ turnId: f.turnId, item: { type: "userMessage", clientId: f.operationId } }],
      };
    };
    v.complete();
    const run = await v.coordinator.waitForIdle(v.runId);
    assert.equal(run.status, restored ? "completed" : "interrupted");
    assert.equal(v.host.turnStartCalls, 1);
  }
});

test("positive SQLite binding conflicts cannot be overwritten by a matching rollout", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.answer, f.done);
  v.host.indexedItems = [
    { turnId: f.turnId, item: { type: "userMessage", clientId: "other-operation" } },
  ];
  v.complete();
  await assert.rejects(v.coordinator.waitForIdle(v.runId), {
    code: "CODEX_TERMINAL_OPERATION_MISMATCH",
  });
  assert.equal(v.dispatcher.getRun(v.runId).status, "running");
  assert.equal(v.host.turnStartCalls, 1);
});

test("contradictory live and durable outcomes cannot close the operation as successful", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.event("task_complete", { error: "failed" }));
  v.complete();
  await assert.rejects(v.coordinator.waitForIdle(v.runId), {
    code: "CODEX_TERMINAL_TURN_CONFLICT",
  });
  assert.equal(v.inbox.get(f.operationId).state, "dispatching");
});

test("matching native failure closes the original send as failed", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.event("task_complete", { error: "failed" }));
  v.complete("failed");
  assert.equal((await v.coordinator.waitForIdle(v.runId)).status, "failed");
  assert.equal(v.host.turnStartCalls, 1);
});

test("a full Product store cannot acknowledge a verified terminal before it is durable", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  f.write(f.header, f.started, f.user, f.answer, f.done);
  const transition = v.dispatcher.transition.bind(v.dispatcher);
  v.dispatcher.transition = (id, status, patch) => {
    if (status === "completed")
      throw Object.assign(new Error("commit uncertain"), {
        code: "STORE_COMMIT_UNCERTAIN",
        cause: Object.assign(new Error("no space"), { code: "ENOSPC" }),
      });
    return transition(id, status, patch);
  };
  v.complete();
  await assert.rejects(
    v.coordinator.waitForIdle(v.runId),
    (error) =>
      error.code === "STORE_COMMIT_UNCERTAIN" &&
      require("../app/system-issue").storageIssueCode(error) === "STORAGE_FULL",
  );
  assert.equal(v.dispatcher.getRun(v.runId).status, "running");
  assert.equal(v.inbox.get(f.operationId).state, "dispatching");
  assert.equal(v.host.turnStartCalls, 1);
});

test("matching indexed terminal takes precedence without needing the rollout", async (t) => {
  const f = rollout(t),
    v = await live(t, f);
  v.host.threads[0].turns[0].status = "completed";
  v.host.indexedItems = [
    { turnId: f.turnId, item: { type: "userMessage", clientId: f.operationId } },
    { turnId: f.turnId, item: { type: "agentMessage", phase: "final_answer", text: "indexed" } },
  ];
  v.complete();
  assert.equal((await v.coordinator.waitForIdle(v.runId)).resultSummary, "indexed");
});

test("raw terminal proof requires unique, ordered native identity, preserves failure and excludes unverified text", async (t) => {
  const f = rollout(t);
  const writeTurn = (...body) => f.write(f.header, f.started, ...body);
  writeTurn(
    f.user,
    f.event("item_completed", {
      thread_id: f.id,
      item: { type: "UserMessage", client_id: "steer-other" },
    }),
    f.answer,
    f.done,
  );
  assert.equal((await f.read()).items[0].text, f.text);
  for (const rows of [
    [f.user, f.user, f.done],
    [f.user, f.done, f.event("item_completed", { ...f.user.payload, turn_id: randomUUID() })],
    [f.user, f.done, f.done],
    [f.user, f.event("task_complete", { root_turn_id: randomUUID() })],
    [f.event("item_completed", { ...f.user.payload, thread_id: randomUUID() }), f.done],
    [f.user, f.done, f.event("thread_rolled_back", {})],
  ]) {
    writeTurn(...rows);
    assert.deepEqual(await f.read(), { conflict: true });
  }
  writeTurn(f.user, {
    type: "response_item",
    payload: { type: "message", role: "assistant", content: [{ text: JSON.stringify(f.done) }] },
  });
  assert.equal(await f.read(), null);
  writeTurn(f.user, f.answer, f.event("task_complete", { last_agent_message: "different" }));
  assert.deepEqual((await f.read()).items, []);
  writeTurn(
    f.user,
    f.answer,
    f.event("task_complete", { error: "private upstream error", last_agent_message: f.text }),
  );
  assert.deepEqual(await f.read(), { id: f.turnId, status: "failed", items: [] });
  writeTurn(f.user, f.event("turn_aborted", { reason: "interrupted" }));
  assert.deepEqual(await f.read(), { id: f.turnId, status: "interrupted", items: [] });
});

test("raw proof ignores incomplete writes, unexpected session files and paths outside the selected account", async (t) => {
  const f = rollout(t);
  f.write(f.header, f.started, f.user, f.done);
  fs.appendFileSync(f.file, "{");
  assert.equal(await f.read(), null);
  f.write(f.header, f.started, f.user, f.done);
  const outside = path.join(f.home, path.basename(f.file));
  fs.renameSync(f.file, outside);
  assert.equal(await f.read({ path: outside }), null);
  fs.symlinkSync(outside, f.file);
  assert.equal(await f.read(), null);
});
