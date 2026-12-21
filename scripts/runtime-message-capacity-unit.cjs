"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  runtimeData,
  validateRuntimeEvent,
  validateRuntimeHandleResult,
} = require("../app/agent-service/runtime-handle-v1");
const {
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
} = require("../app/agent-service/runtime-capacity");
const { contextToolContent } = require("../app/agent-service/context-tool-content");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");
const { readCodexOperationThread } = require("../app/agent-service/codex-thread-history-reader");
const { CodexImageFrame } = require("../app/agent-service/codex-image-frame");
const {
  FakeHost,
  openFixture,
  sendAndDrain,
  SESSION_KEY,
  waitUntil,
  directRuntimeManager,
} = require("./shoggoth-work-run-coordinator-unit.cjs");

const MiB = 1024 * 1024;
const invalid = { code: "RUNTIME_PROTOCOL_INVALID" };

for (const [runtime, code] of Object.entries({
  codex: "RPC_FRAME_TOO_LARGE",
  pi: "PI_RPC_FRAME_TOO_LARGE",
  "deepseek-harness": "DEEPSEEK_HARNESS_STREAM_TOO_LARGE",
  "grok-build": "GROK_ACP_TURN_OUTPUT_TOO_LARGE",
  antigravity: "ANTIGRAVITY_ACP_FRAME_TOO_LARGE",
  opencode: "OPENCODE_HTTP_RESPONSE_TOO_LARGE",
  "claude-code": "CLAUDE_CODE_TURN_OUTPUT_TOO_LARGE",
  "ext-coordinator": "RUNTIME_OUTPUT_LIMIT_EXCEEDED",
}))
  for (const group of [false, true]) {
    test(
      runtime +
        (group ? " group" : " direct") +
        " follows a capacity interruption and recovers a verified new answer once",
      async (t) => {
        const old = {
          id: "old",
          status: "interrupted",
          errorCode: "RUNTIME_OUTPUT_LIMIT_EXCEEDED",
          items: [
            { type: "userMessage", clientId: "previous" },
            { type: "agentMessage", text: "partial" },
          ],
        };
        const thread = {
          id: "thread-old",
          threadSource: "shoggoth:" + SESSION_KEY + ":bind-existing",
          turns: [old],
        };
        const host = new FakeHost([], { threads: [thread] });
        const v = await openFixture({
          host,
          runtime,
          sessionStatus: "ready",
          threadId: thread.id,
          runtimeManager: directRuntimeManager(host, runtime),
        });
        t.after(() => v.coordinator.close());
        v.coordinator.isInternalChatSession = (key) => group && key === SESSION_KEY;
        const operationId = group ? "group-turn-follow" : "send-follow";
        const { ack } = await sendAndDrain(v, { operationId });
        const started = v.dispatcher.getRun(ack.run.id);
        assert.equal(started.status, "running", started.errorCode);
        assert.equal(started.runtimeSessionRef.sessionId, thread.id);
        const turn = host.threads[0].turns.at(-1);
        assert.equal(turn.items[0].clientId, operationId);
        turn.status = "completed";
        turn.items.push({
          type: "agentMessage",
          id: "final",
          phase: "final_answer",
          text: "新回复",
        });
        host.terminate(Object.assign(new Error("capacity"), { code }));
        const current = () => v.dispatcher.getRun(ack.run.id);
        await waitUntil(
          () => ["completed", "failed", "interrupted"].includes(current().status),
          6000,
          "reconcile",
        );
        assert.equal(current().status, "completed", current().errorCode);
        assert.equal(current().resultSummary, "新回复");
        assert.deepEqual(host.threads[0].turns[0], old);
        assert.equal(host.threadStartCalls, 0);
        assert.equal(host.turnStartCalls, 1);
      },
    );
  }

test("ordinary data, events and read-only history have independent bounded budgets", () => {
  assert.deepEqual(
    [MESSAGE_BYTES, LARGE_RESULT_BYTES, MEDIA_BYTES],
    [16 * MiB, 32 * MiB, 64 * MiB],
  );
  const data = "a".repeat(16 * MiB);
  assert.equal(runtimeData(data), data);
  assert.throws(() => runtimeData(data + "b"), invalid);
  assert.equal(
    validateRuntimeEvent({ known: true, type: "text", sessionId: "s", text: data }).text,
    data,
  );
  assert.throws(
    () => validateRuntimeEvent({ known: true, type: "text", sessionId: "s", text: data + "b" }),
    invalid,
  );
  const page = { session: { id: "s", turns: [{ items: [{ text: data }] }] } };
  assert.equal(
    validateRuntimeHandleResult("sessionRead", page, { sessionId: "s" }).session.id,
    "s",
  );
  assert.throws(
    () => validateRuntimeHandleResult("turnStart", { turn: { id: "t" }, data }),
    invalid,
  );
  assert.throws(
    () => validateRuntimeHandleResult("sessionRead", page, { sessionId: "other" }),
    invalid,
  );
  assert.throws(
    () =>
      validateRuntimeEvent({
        get type() {
          throw Error("accessor");
        },
      }),
    invalid,
  );
});

test("context bodies survive restart; only recognized media use the extended tool budget", () => {
  const f = contextFixture();
  try {
    const text = ("a".repeat(79) + "\n").repeat(Math.floor(MESSAGE_BYTES / 80));
    const output = "r".repeat(17 * MiB);
    const media = [
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "a".repeat(33 * MiB) },
      },
    ];
    f.append({ id: "large-reply", kind: "assistant", content: { text } });
    for (const [id, body] of [
      ["large-result", output],
      ["media-result", media],
    ]) {
      const event = validateRuntimeEvent({
        known: true,
        type: "tool_result",
        sessionId: "s",
        tool: { name: "capture" },
        ...contextToolContent({ output: body }),
      });
      assert.deepEqual(event.contextTool.output, body);
      f.append({
        id,
        kind: "tool_result",
        content: { transcriptType: "tool.result" },
        contextContent: {
          transcriptType: "tool.result",
          contextComplete: true,
          tool: { output: body },
        },
      });
    }
    assert.deepEqual(contextToolContent({ output: media[0].source.data }), {});
    assert.throws(
      () =>
        validateRuntimeEvent({
          known: true,
          sessionId: "s",
          type: "tool_result",
          contextTool: { output: { arguments: media } },
        }),
      invalid,
    );
    f.transcripts.close();
    f.transcripts.open();
    const content = (id) =>
      f.transcripts.contextEvent(
        f.profile.id,
        f.transcriptSessionId,
        f.transcripts.getEvent(f.profile.id, f.transcriptSessionId, id),
      ).content;
    assert.equal(content("large-reply").text, text);
    assert.equal(content("large-result").tool.output, output);
    assert.deepEqual(content("media-result").tool.output, media);
  } finally {
    f.cleanup();
  }
});

test("Codex bounds retained history rather than summing unrelated prior turns", async () => {
  const text = "x".repeat(12 * MiB);
  const host = {
    threadTurnsList: async () => ({ data: [{ id: "past" }, { id: "next" }], nextCursor: null }),
    threadItemsList: async ({ cursor }) =>
      cursor === "last"
        ? {
            data: [{ turnId: "next", item: { type: "userMessage", clientId: "follow" } }],
            nextCursor: null,
          }
        : {
            data: [{ turnId: "past", item: { type: "agentMessage", text } }],
            nextCursor: cursor === "2" ? "last" : String(Number(cursor) + 1),
          },
  };
  const response = { thread: { id: "same" } };
  const { thread } = await readCodexOperationThread(host, response, {
    turnId: "next",
    operationId: "follow",
  });
  assert.equal(thread.turns[0].items.length, 0);
  assert.equal(thread.turns[1].items[0].clientId, "follow");
  assert.equal(thread.historyScope.complete, true);
  await assert.rejects(
    readCodexOperationThread(host, response, { turnId: "past", operationId: "follow" }),
    { code: "CODEX_HISTORY_INPUT_INVALID" },
  );
});

test("Codex permits a 17 MiB tool reply or history page but not an oversized request or spoofed result", () => {
  const data = "a".repeat(17 * MiB);
  function receive(message, method) {
    const frame = new CodexImageFrame(MESSAGE_BYTES);
    frame.append(Buffer.from(JSON.stringify(message)));
    return frame.finish(new TextDecoder("utf-8", { fatal: true }), () => method);
  }
  const tool = {
    method: "item/completed",
    params: { item: { type: "commandExecution", aggregatedOutput: data } },
  };
  assert.equal(receive(tool).params.item.aggregatedOutput.length, data.length);
  const response = { id: 1, result: { data: [{ item: { type: "agentMessage", text: data } }] } };
  assert.equal(receive(response, "thread/items/list").result.data.length, 1);
  const mixed = receive(
    {
      id: 1,
      result: {
        data: [
          {
            item: { type: "imageGeneration", result: "a".repeat(MiB), savedPath: "/tmp/test.png" },
          },
          { item: tool.params.item },
        ],
      },
    },
    "thread/items/list",
  );
  assert.equal(mixed.result.data[1].item.aggregatedOutput, data);
  assert.ok(mixed.result.data[0].item.result.length < 64);
  for (const m of [
    { ...tool, id: 5 },
    response,
    {
      method: "item/completed",
      params: {
        item: {
          type: "mcpToolCall",
          result: {},
          arguments: { data },
        },
      },
    },
  ]) {
    assert.throws(() => receive(m, "turn/start"), { code: "RPC_FRAME_TOO_LARGE" });
  }
});

for (const [name, type] of [
  ["pi", "Pi"],
  ["deepseek-harness", "DeepSeekHarness"],
  ["grok-build", "GrokBuild"],
  ["antigravity-acp", "AntigravityAcp"],
  ["opencode", "OpenCode"],
  ["claude-code", "ClaudeCode"],
]) {
  test(
    name + " reopens a ledger with >32 MiB of prior replies and reads only the verified turn",
    async (t) => {
      const module = require("../app/agent-service/" + name + "-runtime-ledger");
      const Ledger = module[type + "RuntimeLedger"];
      const Host = require("../app/agent-service/" + name + "-runtime-host")[type + "RuntimeHost"];
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-ledger-content-")));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const options = {
        runtimeProfileId: "profile",
        runtimeAccountId: "account",
        workspaceShardId: "a".repeat(64),
        trustedRoot: root,
        stateDir: path.join(root, "state"),
        stateRoot: path.join(root, "state"),
      };
      const ledger = new Ledger(options).open();
      const id = "ses_session123";
      const session = {
        id,
        source: "conversation",
        title: null,
        cwd: root,
        archived: false,
        createdAt: 1,
        updatedAt: 2,
        turns: [],
      };
      if (["pi", "deepseek-harness", "claude-code"].includes(name)) session.remoteSessionId = id;
      if (name === "pi") session.sessionFile = null;
      if (name === "opencode") session.created = true;
      const body = "答".repeat(4 * MiB);
      for (let i = 0; i < 4; i++) {
        const turn = {
          id: "t" + i,
          operationId: "op" + i,
          fingerprint: "a".repeat(64),
          acceptance: "accepted",
          status: i === 0 ? "interrupted" : "completed",
          errorCode: i === 0 ? "RUNTIME_OUTPUT_LIMIT_EXCEEDED" : null,
          assistantMessages: [{ id: "answer" + i, text: i < 3 ? body : "继续" }],
          createdAt: 1,
          updatedAt: 2,
        };
        if (["antigravity-acp", "grok-build"].includes(name))
          turn.dispatchState = "write_attempted";
        if (name === "grok-build") turn.fingerprintVersion = 2;
        if (name === "opencode") turn.messageId = "msg_message00" + i;
        if (name === "claude-code")
          Object.assign(turn, { responseId: null, userMessageUuid: crypto.randomUUID() });
        if (["pi", "deepseek-harness"].includes(name))
          Object.assign(turn, {
            provider: null,
            model: null,
            responseId: null,
            usage: module["empty" + type + "Usage"](),
            ...(name === "pi" ? { executionEndedAt: 2 } : { usageResponseIds: [] }),
          });
        session.turns.push(turn);
      }
      ledger.update((data) => data.sessions.push(structuredClone(session)));
      const file = ledger.file ?? ledger.ledgerPath;
      assert.ok(fs.statSync(file).size < 8192);
      const host = Object.assign(Object.create(Host.prototype), {
        state: "stopped",
        ledger: new Ledger(options).open(),
      });
      async function read(operationId, turnId) {
        const input = { sessionId: id, includeTurns: true, operationId, turnId };
        return validateRuntimeHandleResult("sessionRead", await host.sessionRead(input), input)
          .session;
      }
      assert.equal((await read("op1", "t1")).turns[1].items[1].text, body);
      const rootDir = path.join(path.dirname(file), "runtime-content");
      const dir = path.join(rootDir, fs.readdirSync(rootDir)[0]);
      const saved = path.join(dir, fs.readdirSync(dir)[0]);
      assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
      fs.writeFileSync(saved, "corrupt");
      const next = await read("op3", "t3");
      assert.equal(next.turns[0].itemsView, "notLoaded");
      assert.equal(next.turns[0].status, "interrupted");
      assert.equal(next.turns[3].items[1].text, "继续");
      assert.equal(next.historyScope.complete, true);
      assert.deepEqual((await read("op1", null)).turns[1].items, [
        { type: "userMessage", clientId: "op1" },
      ]);
      await assert.rejects(read("op1", "t1"), { code: "RUNTIME_LEDGER_CONTENT_INVALID" });
      host.ledger.update((data) => {
        data.sessions = [];
      });
      assert.equal(fs.existsSync(saved), false);
    },
  );
}

test("a pending private-body deletion retries on restart and cannot break other sessions", (t) => {
  const { PiRuntimeLedger, emptyPiUsage } = require("../app/agent-service/pi-runtime-ledger");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-cleanup-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const opts = {
    runtimeProfileId: "profile",
    workspaceShardId: "b".repeat(64),
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
  };
  const ledger = new PiRuntimeLedger(opts).open();
  const session = (id) => ({
    id,
    remoteSessionId: id,
    sessionFile: null,
    source: id,
    cwd: root,
    title: null,
    archived: false,
    createdAt: 1,
    updatedAt: 2,
    turns: [
      {
        id: "turn-" + id,
        operationId: "op",
        fingerprint: "b".repeat(64),
        acceptance: "accepted",
        status: "completed",
        errorCode: null,
        assistantMessages: [{ id: "m", text: "x".repeat(100000) }],
        usage: emptyPiUsage(),
        responseId: null,
        provider: null,
        model: null,
        createdAt: 1,
        updatedAt: 2,
        executionEndedAt: 2,
      },
    ],
  });
  ledger.update((data) => data.sessions.push(session("first"), session("second")));
  const dir = (id) =>
    path.join(
      path.dirname(ledger.ledgerPath),
      "runtime-content",
      crypto.createHash("sha256").update(id).digest("hex"),
    );
  const remaining = (id) => fs.readdirSync(dir(id)).filter((f) => f.endsWith(".txt")).length;
  ledger.fs = new Proxy(fs, {
    get(target, key) {
      if (key !== "unlinkSync") return target[key];
      return (file) => {
        if (file.endsWith(".txt")) throw Error("simulated unlink failure");
        target.unlinkSync(file);
      };
    },
  });
  assert.throws(() => ledger.update((data) => data.sessions.shift()), {
    code: "RUNTIME_LEDGER_CLEANUP_FAILED",
  });
  assert.equal(remaining("first"), 1);
  ledger.update((data) => {
    data.sessions[0].title = "other chat";
  });
  const reopened = new PiRuntimeLedger(opts).open();
  assert.equal(remaining("first"), 0);
  assert.equal(remaining("second"), 1);
  assert.equal(reopened.snapshot().sessions[0].title, "other chat");
});

test("a 33 MiB MCP image reaches its tool event and does not block operation reconciliation", async () => {
  const block = { type: "image", mimeType: "image/png", data: "A".repeat(33 * MiB) };
  const item = {
    id: "mcp",
    type: "mcpToolCall",
    result: { content: [block] },
    status: "completed",
  };
  function receive(value) {
    const frame = new CodexImageFrame(MESSAGE_BYTES);
    const wire = Buffer.from(JSON.stringify(value));
    for (let index = 0; index < wire.length; index += 65536)
      frame.append(wire.subarray(index, index + 65536));
    return frame.finish(new TextDecoder("utf-8", { fatal: true }), () => "thread/items/list");
  }
  assert.equal(
    receive({ method: "item/completed", params: { item } }).params.item.result.content[0].data,
    block.data,
  );
  const page = receive({
    id: 1,
    result: { data: [{ turnId: "t", item }], nextCursor: null },
  }).result;
  const response = await readCodexOperationThread(
    {
      threadTurnsList: async () => ({ data: [{ id: "t" }], nextCursor: null }),
      threadItemsList: async (params) => {
        assert.equal(params.limit, 1);
        return page;
      },
    },
    { thread: { id: "s" } },
    { operationId: "o", turnId: "t" },
  );
  assert.equal(response.thread.turns[0].items[0].id, "mcp");
  assert.equal(response.thread.turns[0].items[0].contextIncomplete, true);
  assert.equal(page.data[0].item.result.content[0].data, block.data);
});

test("DeepSeek preserves the bounded original and sends only a preview to chat", async () => {
  const { BridgeRuntime } = await import("../resources/deepseek-harness/shoggoth-dsh-bridge.mjs");
  const { DeepSeekHarnessJsonlDecoder } = require("../app/agent-service/deepseek-harness-jsonl");
  const {
    DeepSeekHarnessRuntimeHost,
  } = require("../app/agent-service/deepseek-harness-runtime-host");
  const active = { sessionId: "s", turnId: "t", toolCalls: new Map() };
  const text = "a".repeat(17 * MiB);
  const [event] = new BridgeRuntime({}).mapEvent(active, {
    type: "tool/result",
    data: {
      message: {
        source: { callId: "call" },
        content: [{ type: "tool-result", content: [{ type: "text", text }] }],
      },
    },
  });
  const [decoded] = new DeepSeekHarnessJsonlDecoder().push(
    JSON.stringify({ type: "event", event }) + "\n",
  );
  const events = [];
  DeepSeekHarnessRuntimeHost.prototype._handleEvent.call(
    { _publish: (value) => events.push(value) },
    active,
    decoded.event,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].contextOutput, undefined);
  assert.equal(events[0].contextTool.output, text);
  assert.ok(events[0].tool.output.length < 65536);
});
