"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const {
  CodexJsonlRpcClient,
  DEFAULT_MAX_FRAME_BYTES,
} = require("../app/agent-service/codex-jsonl-rpc");
const {
  FakeHost,
  openFixture,
  sendAndDrain,
  SESSION_KEY,
  waitUntil,
  directRuntimeManager,
} = require("./shoggoth-work-run-coordinator-unit.cjs");

const MiB = 1024 * 1024;
const image = (id, bytes) => ({
  type: "imageGeneration",
  id,
  status: "completed",
  result: "iVBORw0KGgoA" + "A".repeat(bytes - 12),
  savedPath: "/tmp/图片 " + id + ".png",
  failure: null,
  revisedPrompt: null,
  generationId: null,
});

function client(t, options) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    stdout: new PassThrough(),
  });
  const rpc = new CodexJsonlRpcClient(child, options);
  t.after(() => rpc.terminate());
  function emit(value) {
    const frame = Buffer.from(JSON.stringify(value) + "\n");
    for (let start = 0; start < frame.length; start += 65533)
      child.stdout.write(frame.subarray(start, start + 65533));
  }
  return { rpc, child, emit };
}

test("a single large image streams across the limit without retaining the body or losing the next frame", async (t) => {
  const { rpc, child } = client(t);
  const seen = [];
  rpc.subscribe((m) => seen.push(m));
  const item = image("saved", 20 * 1024);
  const [prefix, suffix] = JSON.stringify({
    method: "item/completed",
    params: { item, value: "完成" },
  }).split(item.result);
  child.stdout.write(prefix);
  const chunk = Buffer.alloc(256 * 1024, 65);
  for (let i = 0; i < 144; i++) {
    child.stdout.write(chunk);
    assert.ok(rpc.stdoutBuffer.length <= DEFAULT_MAX_FRAME_BYTES);
  }
  const tail = Buffer.from(suffix + '\n{"method":"next"}\n');
  const cut = tail.indexOf(Buffer.from("图")) + 1;
  child.stdout.write(tail.subarray(0, cut));
  child.stdout.write(tail.subarray(cut));
  assert.equal(rpc.fatalError, null);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].params.item.savedPath, item.savedPath);
  assert.equal(seen[0].params.value, "完成");
  assert.ok(JSON.stringify(seen).length < 500);
  assert.equal(seen[1].method, "next");
  assert.equal(rpc.stdoutBuffer.length, 0);
});

test("compact repeated images before the accumulated history and notification budgets", async (t) => {
  const { rpc, emit } = client(t, { maxBufferedNotificationBytes: 2048 });
  const item = image("repeated", 128 * 1024);
  const turn = {
    id: "t",
    items: [item, { ...item, result: "image-result" }, { type: "agentMessage", text: "原文" }],
  };
  emit({ method: "turn/completed", params: { turn } });
  const received = (await rpc.waitFor("turn/completed")).params.turn;
  assert.ok(received.items[0].result.length < 100);
  assert.deepEqual(received.items.slice(1), turn.items.slice(1));
  const history = rpc.request("thread/read", { threadId: "s", includeTurns: true });
  emit({ id: 1, result: { thread: { turns: [turn] } } });
  assert.deepEqual((await history).thread.turns[0], received);
  const ordinary = rpc.request("tools/call", {});
  emit({ id: 2, result: { data: [{ item }] } });
  assert.deepEqual((await ordinary).data[0].item, item);
});

for (const kind of [
  "unrelated",
  "nested tool",
  "forged server request",
  "remaining text",
  "duplicate result",
  "invalid utf8",
]) {
  test("an image cannot bypass JSONL validation: " + kind, async (t) => {
    const { rpc, emit, child } = client(t, { maxFrameBytes: 65536 });
    const item = image("oversize", 128 * 1024);
    const message = { method: "item/completed", params: { item } };
    if (kind === "unrelated") message.method = "unknown";
    if (kind === "nested tool") message.params.item = { type: "mcpToolCall", arguments: { item } };
    if (kind === "forged server request") message.id = 3;
    if (kind === "remaining text") item.revisedPrompt = "x".repeat(65536);
    if (kind === "duplicate result")
      child.stdout.write(
        JSON.stringify(message).replace('"savedPath":', '"result":"other","savedPath":') + "\n",
      );
    else if (kind === "invalid utf8") {
      const frame = Buffer.from(JSON.stringify(message) + "\n");
      frame[frame.indexOf(Buffer.from("图"))] = 0xff;
      child.stdout.write(frame);
    } else emit(message);
    await assert.rejects(rpc.terminated, {
      code: kind === "invalid utf8" ? "RPC_MALFORMED_UTF8" : "RPC_FRAME_TOO_LARGE",
    });
    assert.equal(rpc.notifications.length, 0);
  });
}

for (const group of [false, true]) {
  test(
    (group ? "group" : "direct") +
      " continues an interrupted image thread and verifies the new answer once",
    async (t) => {
      const { rpc, emit } = client(t);
      const thread = {
        id: "thread-old",
        threadSource: "shoggoth:" + SESSION_KEY + ":bind-existing",
        historyMode: "paginated",
        turns: [{ id: "old", status: "interrupted", items: [] }],
      };
      const host = new FakeHost([], { threads: [thread] });
      host.threadTurnsList = async () => ({
        nextCursor: null,
        data: host.threads[0].turns.map((turn) => ({ ...turn, items: [] })),
      });
      const old = [
        { type: "userMessage", clientId: "previous" },
        { type: "agentMessage", text: "progress" },
        { type: "commandExecution" },
        image("1", 3700000),
        image("2", 3800000),
        image("3", 3800000),
        { type: "agentMessage", text: "more progress" },
        image("4", 3700000),
        image("5", 3700000),
      ];
      let requestId = 0,
        pages = 0;
      host.threadItemsList = async (params) => {
        const answer = rpc.request("thread/items/list", params);
        const offset = Number(params.cursor);
        const rows = old
          .map((item) => ({ turnId: "old", item }))
          .concat(
            host.threads[0].turns
              .slice(1)
              .flatMap((turn) => turn.items.map((item) => ({ turnId: turn.id, item }))),
          );
        const data = rows.slice(offset, offset + params.limit);
        const next = offset + data.length;
        emit({
          id: ++requestId,
          result: { data, nextCursor: next >= rows.length ? null : String(next) },
        });
        const page = await answer;
        assert.ok(JSON.stringify(page).length < 4096);
        pages++;
        return page;
      };
      const v = await openFixture({ host, sessionStatus: "ready", threadId: thread.id });
      t.after(() => v.coordinator.close());
      v.coordinator.isInternalChatSession = (key) => group && key === SESSION_KEY;
      const operationId = group ? "group-turn-new" : "send-new";
      const { ack } = await sendAndDrain(v, { operationId });
      const started = v.dispatcher.getRun(ack.run.id);
      assert.equal(started.status, "running", started.errorCode);
      assert.equal(started.runtimeSessionRef.sessionId, thread.id);
      assert.ok(pages >= 3);
      const turn = host.threads[0].turns.at(-1);
      assert.equal(turn.items[0].clientId, operationId);
      turn.items.push({ type: "agentMessage", id: "final", phase: "final_answer", text: "新回复" });
      turn.status = "completed";
      host.emit({
        known: true,
        method: "turn/completed",
        type: "complete",
        threadId: thread.id,
        turnId: turn.id,
      });
      const done = await v.coordinator.waitForIdle(ack.run.id);
      assert.equal(done.status, "completed");
      assert.equal(done.resultSummary, "新回复");
      assert.equal(host.threads[0].turns[0].status, "interrupted");
      assert.equal(host.threadStartCalls, 0);
      assert.equal(host.turnStartCalls, 1);
    },
  );
}

for (const evidence of [
  "verified",
  "other runtime",
  "wrong operation",
  "later match",
  "answer before user",
  "incomplete",
  "empty final",
  "not internal",
  "legacy task",
]) {
  test("group capacity recovery never replays or guesses: " + evidence, async (t) => {
    const host = new FakeHost([]);
    const v = await openFixture(
      evidence === "other runtime"
        ? { runtime: "pi", host, runtimeManager: directRuntimeManager(host, "pi") }
        : { host },
    );
    t.after(() => v.coordinator.close());
    v.coordinator.isInternalChatSession = (key) =>
      key === SESSION_KEY && evidence !== "not internal";
    const { ack } = await sendAndDrain(v, {
      operationId: evidence === "legacy task" ? "group-task-one" : "group-turn-recover",
    });
    const turn = v.host.threads[0].turns[0];
    if (evidence === "wrong operation") turn.items[0].clientId = "other";
    if (evidence === "later match") turn.items.unshift({ type: "userMessage", clientId: "other" });
    if (evidence === "empty final")
      turn.items.push({ type: "agentMessage", id: "early", phase: null, text: "Checking…" });
    turn.status = "completed";
    turn.items.push({
      type: "agentMessage",
      id: "answer",
      phase: "final_answer",
      text: evidence === "empty final" ? "" : "已完成",
      contextIncomplete: evidence === "incomplete",
    });
    if (evidence === "answer before user") turn.items.unshift(turn.items.pop());
    v.host.terminate(Object.assign(new Error("capacity"), { code: "RPC_FRAME_TOO_LARGE" }));
    await waitUntil(
      () => ["completed", "interrupted"].includes(v.dispatcher.getRun(ack.run.id).status),
      6000,
      "reconcile",
    );
    const settled = v.dispatcher.getRun(ack.run.id);
    const verified = evidence === "verified" || evidence === "other runtime";
    assert.equal(settled.status, verified ? "completed" : "interrupted");
    assert.equal(settled.resultSummary ?? null, verified ? "已完成" : null);
    assert.equal(v.host.turnStartCalls, 1);
  });
}

test("an ordinary inline-only image stays intact and mixed pages keep all tool arguments", async (t) => {
  const { rpc, emit } = client(t, { maxFrameBytes: 65536 });
  const inline = image("inline", 20000);
  delete inline.savedPath;
  const ordinary = rpc.request("thread/items/list", {});
  emit({ id: 1, result: { data: [{ item: inline }] } });
  assert.deepEqual((await ordinary).data[0].item, inline);
  const tool = {
    type: "mcpToolCall",
    arguments: { result: "y".repeat(59000), hint: '{"type":"imageGeneration"}' },
  };
  const mixed = rpc.request("thread/items/list", {});
  emit({ id: 2, result: { data: [{ item: tool }, { item: image("big", 100000) }] } });
  const page = await mixed;
  assert.deepEqual(page.data[0].item, tool);
  assert.ok(page.data[1].item.result.length < 100);
});

test("retired image requests cannot interrupt a different pending response", async (t) => {
  const { rpc, emit } = client(t, { maxFrameBytes: 65536 });
  const control = new AbortController();
  const first = rpc.request("thread/items/list", {}, { signal: control.signal });
  const next = rpc.request("other", {});
  control.abort();
  await assert.rejects(first, { code: "RPC_REQUEST_ABORTED" });
  emit({ id: 1, result: { data: [{ item: image("late", 150000) }] } });
  emit({ id: 2, result: "ready" });
  assert.equal(await next, "ready");
  assert.equal(rpc.fatalError, null);
});

test("invalid padding and unending non-image results stop before a newline", async (t) => {
  for (const prefix of [
    '{"method":"other","params":{"result":"',
    '{"method":"item/completed","params":{"item":{"type":"imageGeneration","result":"',
  ]) {
    const { rpc, child } = client(t, { maxFrameBytes: 65536 });
    child.stdout.write(prefix + "A".repeat(80000));
    if (prefix.includes("imageGeneration")) {
      assert.equal(rpc.fatalError, null);
      child.stdout.write("==");
      child.stdout.write("A");
    }
    assert.equal(rpc.fatalError?.code, "RPC_FRAME_TOO_LARGE");
  }
});

test("even an image cannot keep a never-ending frame open", async (t) => {
  const { rpc, child } = client(t);
  child.stdout.write(
    '{"method":"item/completed","params":{"item":{"type":"imageGeneration","result":"',
  );
  const chunk = Buffer.alloc(MiB, 65);
  for (let i = 0; i < 64; i++) child.stdout.write(chunk);
  assert.equal(rpc.fatalError?.code, "RPC_FRAME_TOO_LARGE");
});
