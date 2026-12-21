"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { PiRpcJsonlDecoder } = require("../app/agent-service/pi-rpc-jsonl");
const { DeepSeekHarnessJsonlDecoder } = require("../app/agent-service/deepseek-harness-jsonl");
const { PiRpcProcess } = require("../app/agent-service/pi-rpc-process");
const { DeepSeekHarnessProcess } = require("../app/agent-service/deepseek-harness-process");
const { ClaudeCodeRuntimeHost } = require("../app/agent-service/claude-code-runtime-host");
const { CodexJsonlRpcClient } = require("../app/agent-service/codex-jsonl-rpc");
const { AcpJsonlClient } = require("../app/agent-service/acp-jsonl-client");
const { OpenCodeHttpClient } = require("../app/agent-service/opencode-http-client");
const MiB = 1024 * 1024;
const {
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
} = require("../app/agent-service/runtime-capacity");
const { JsonlFrameBuffer } = require("../app/agent-service/jsonl-frame-buffer");

// Exercise partial input using a reusable pipe-sized chunk. Do not allocate
// extra full-size copies in the sender.
function sendFragments(push, start, bytes, end) {
  const block = Buffer.alloc(64 * 1024, 65);
  push(Buffer.from(start));
  for (let i = 0; i < bytes; i += block.length) push(block.subarray(0, bytes - i));
  return push(Buffer.from(end));
}

test("JSONL carries only the unfinished line, with bounded growth and exact byte limits", () => {
  const buffer = new JsonlFrameBuffer(2048, () => Error("exceeded"));
  const lines = [];
  const push = (chunk) => buffer.push(chunk, (line) => lines.push(line.length));
  push("a\n" + "x".repeat(1023));
  for (let i = 0; i < 1025; i++) push("a");
  assert.equal(buffer.length, 2048);
  push("\nmore\n");
  assert.deepEqual(lines, [1, 2048, 4]);
  assert.equal(buffer.length, 0);
  assert.throws(() => push("x".repeat(2049)), /exceeded/u);
  assert.equal(buffer.length, 0);
});

for (const [name, Decoder, prefix] of [
  ["Pi", PiRpcJsonlDecoder, "PI_RPC"],
  ["DeepSeek", DeepSeekHarnessJsonlDecoder, "DEEPSEEK_HARNESS"],
]) {
  test(`${name} accepts exactly 16 MiB but rejects an oversized ordinary frame without waiting for LF`, () => {
    const decoder = new Decoder();
    const start = '{"type":"event","text":"';
    const bytes = MESSAGE_BYTES - start.length - 2;
    const messages = sendFragments(
      (chunk) => decoder.push(chunk),
      start,
      bytes,
      '"}\n{"type":"next"}\n',
    );
    assert.equal(messages[0].text.length, bytes);
    assert.equal(messages[1].type, "next");
    assert.throws(() => sendFragments((chunk) => decoder.push(chunk), start, bytes + 1, '"}'), {
      code: prefix + "_FRAME_TOO_LARGE",
    });
    assert.equal(decoder.buffer.length, 0);
  });
}

test("Pi permits bounded native history, repeated deltas and media while keeping controls strict", () => {
  const decoder = new PiRpcJsonlDecoder();
  const push = (chunk) => decoder.push(chunk);
  const header =
    '{"type":"response","id":"id","success":true,"command":"get_messages","data":{"messages":[';
  const [history] = sendFragments(push, header + '{"role":"user","content":"', 17 * MiB, '"}]}}\n');
  assert.equal(history.data.messages[0].content.length, 17 * MiB);
  const [delta] = sendFragments(
    push,
    '{"type":"message_update","message":{"role":"assistant","text":"',
    9 * MiB,
    '"},"assistantMessageEvent":{"type":"text_delta","delta":"d","partial":{"role":"assistant","text":"' +
      "A".repeat(9 * MiB) +
      '"}}}\n',
  );
  assert.deepEqual(delta.assistantMessageEvent, { type: "text_delta", delta: "d" });
  const [result] = sendFragments(
    push,
    '{"type":"tool_execution_end","toolCallId":"call-1","result":{"content":[{"type":"image","mimeType":"image/png","data":"',
    33 * MiB,
    '"}]}}\n',
  );
  assert.equal(result.result.content[0].data.length, 33 * MiB);
  assert.throws(
    () => sendFragments(push, header + '{"role":"user","content":"', LARGE_RESULT_BYTES, '"}]}}\n'),
    { code: "PI_RPC_FRAME_TOO_LARGE" },
  );
  assert.throws(
    () =>
      sendFragments(
        push,
        '{"type":"extension_ui_request","command":"get_messages","payload":"',
        MESSAGE_BYTES,
        '"}\n',
      ),
    { code: "PI_RPC_FRAME_TOO_LARGE" },
  );
  const small = new PiRpcJsonlDecoder({ maxFrameBytes: 1024 });
  assert.throws(() => sendFragments((chunk) => small.push(chunk), header, 1025, ""), {
    code: "PI_RPC_FRAME_TOO_LARGE",
  });
});

test("DeepSeek bridge and decoder agree on ordinary and tool-result capacities", async () => {
  const { BridgeRuntime } = await import("../resources/deepseek-harness/shoggoth-dsh-bridge.mjs");
  let delivered = 0;
  const receive = (line) =>
    BridgeRuntime.prototype.onLine.call(
      {
        onServerResponse() {
          delivered++;
        },
        fatal(error) {
          throw error;
        },
      },
      line,
    );
  const line = '{"type":"server_response","data":"';
  receive(line + "a".repeat(MESSAGE_BYTES - line.length - 2) + '"}');
  assert.equal(delivered, 1);
  assert.throws(() => receive("a".repeat(MESSAGE_BYTES + 1)), {
    code: "DEEPSEEK_HARNESS_FRAME_TOO_LARGE",
  });
  const decoder = new DeepSeekHarnessJsonlDecoder();
  const start =
    '{"type":"event","event":{"known":true,"type":"tool_result","method":"deepseek-harness/tool_result","tool":{"output":"';
  const [message] = sendFragments((chunk) => decoder.push(chunk), start, 17 * MiB, '"}}}\n');
  assert.equal(message.event.tool.output.length, 17 * MiB);
  assert.throws(
    () => sendFragments((chunk) => decoder.push(chunk), start, LARGE_RESULT_BYTES, ""),
    { code: "DEEPSEEK_HARNESS_FRAME_TOO_LARGE" },
  );
});

test("ACP permits tool output and native media only on notifications, never reverse requests", async () => {
  const child = childFixture();
  const rpc = new AcpJsonlClient(child);
  const delivered = [];
  rpc.subscribe((message) => {
    const output = message.params.update.rawOutput;
    delivered.push(typeof output === "string" ? output.length : output.content[0].data.length);
  });
  const start =
    '"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"tool_call_update","toolCallId":"t","rawOutput":"';
  const push = (chunk) => child.stdout.write(chunk);
  sendFragments(push, '{"jsonrpc":"2.0",' + start, 17 * MiB, '"}}}\n');
  const media =
    '{"jsonrpc":"2.0",' +
    start.slice(0, -1) +
    '{"content":[{"type":"image","mimeType":"image/png","data":"';
  sendFragments(push, media, 33 * MiB, '"}]}}}}\n');
  assert.deepEqual(delivered, [17 * MiB, 33 * MiB]);
  sendFragments(push, '{"jsonrpc":"2.0","id":"reverse",' + start, 17 * MiB, '"}}}\n');
  await assert.rejects(rpc.terminated, { code: "ACP_FRAME_TOO_LARGE" });
  assert.equal(rpc.stdoutBuffer.length, 0);
  child.emit("close", 0, null);
  const overflow = childFixture(),
    bounded = new AcpJsonlClient(overflow);
  sendFragments((chunk) => overflow.stdout.write(chunk), media, MEDIA_BYTES + 1 - media.length, "");
  await assert.rejects(bounded.terminated, { code: "ACP_FRAME_TOO_LARGE" });
  assert.equal(bounded.stdoutBuffer.length, 0);
  overflow.emit("close", 0, null);
});
for (const [name, Decoder, prefix] of [
  ["Pi", PiRpcJsonlDecoder, "PI_RPC"],
  ["DeepSeek", DeepSeekHarnessJsonlDecoder, "DEEPSEEK_HARNESS"],
]) {
  test(`${name}: more than 256 MiB of consumed frames retains only an incomplete frame`, () => {
    const decoder = new Decoder();
    const frame = Buffer.from(
      JSON.stringify({ type: "event", text: "x".repeat(256 * 1024) }) + "\n",
    );
    for (let i = 0; i < 1040; i++) {
      const messages = decoder.push(frame);
      assert.equal(messages.length, 1);
      assert.equal(decoder.buffer.length, 0);
    }
    assert(frame.length * 1040 > 256 * MiB);
    const tail = Buffer.from('{"type":"event","text":"汉字"}\n');
    const split = tail.indexOf(Buffer.from("汉")) + 1;
    assert.deepEqual(decoder.push(tail.subarray(0, split)), []);
    assert.equal(decoder.push(tail.subarray(split))[0].text, "汉字");
    assert.deepEqual(decoder.finish(), []);
  });
  test(`${name}: frame, truncation, malformed data and explicit finite budgets remain bounded`, () => {
    assert.throws(() => new Decoder({ maxFrameBytes: 1024 }).push("x".repeat(1025)), {
      code: `${prefix}_FRAME_TOO_LARGE`,
    });
    assert.throws(() => new Decoder().push("{broken}\n"), { code: `${prefix}_FRAME_INVALID` });
    const partial = new Decoder();
    partial.push('{"type":"event"}');
    assert.throws(() => partial.finish(), { code: `${prefix}_FRAME_TRUNCATED` });
    const capped = new Decoder({ maxFrameBytes: 1024, maxStreamBytes: 2048 });
    const line = JSON.stringify({ type: "event", text: "x".repeat(700) }) + "\n";
    capped.push(line);
    capped.push(line);
    assert.throws(() => capped.push(line), { code: `${prefix}_STREAM_TOO_LARGE` });
    for (const limits of [
      { maxFrameBytes: 257 * MiB },
      { maxStreamBytes: -1 },
      { maxStreamBytes: NaN },
    ])
      assert.throws(() => new Decoder(limits), { code: `${prefix}_DECODER_OPTIONS_INVALID` });
  });
}
function childFixture() {
  const child = new EventEmitter();
  child.pid = 72_002; // kill is mocked; no OS process is signaled.
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.writes = [];
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      child.writes.push(JSON.parse(chunk.toString()));
      done();
    },
  });
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    return true;
  };
  return child;
}
for (const [name, Process] of [
  ["Pi", PiRpcProcess],
  ["DeepSeek", DeepSeekHarnessProcess],
]) {
  test(`${name}: real transport delivers progress beyond 32 MiB and still settles its original request`, async () => {
    const child = childFixture(),
      failures = [];
    let events = 0;
    const rpc = new Process({
      child,
      onEvent: () => events++,
      onFatal: (error) => failures.push(error.code),
    });
    if (name === "DeepSeek")
      child.stdout.write(
        JSON.stringify({ type: "ready", protocol: "shoggoth-dsh-runtime", protocolVersion: 1 }) +
          "\n",
      );
    const answer = rpc.request("get_state");
    const command = child.writes[0];
    const frame = Buffer.from(
      JSON.stringify(
        name === "Pi"
          ? {
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "x".repeat(256 * 1024) },
            }
          : { type: "event", event: { type: "text_delta", delta: "x".repeat(256 * 1024) } },
      ) + "\n",
    );
    for (let i = 0; i < 140; i++) child.stdout.write(frame);
    child.stdout.write(
      JSON.stringify({
        type: "response",
        id: command.id,
        command: "get_state",
        success: true,
        data: { done: true },
      }) + "\n",
    );
    assert.deepEqual(await answer, { done: true });
    assert.equal(events, 140);
    assert.equal(Boolean(rpc.failure), false);
    assert.deepEqual(failures, []);
    assert.deepEqual(child.kills, []);
    child.emit("close", 0, null);
    await rpc.closedPromise;
  });
}
test("Claude Code: consumed text and thinking do not exhaust a task budget, individual chunks stay bounded", () => {
  const host = Object.create(ClaudeCodeRuntimeHost.prototype);
  let count = 0;
  host._publish = () => count++;
  const active = { sessionId: "session", turnId: "turn" };
  for (let i = 0; i < 140; i++) {
    host._onStreamEvent(active, {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "x".repeat(256 * 1024) },
    });
    host._onStreamEvent(active, {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "y".repeat(256 * 1024) },
    });
  }
  assert.equal(count, 280);
  host._onStreamEvent(active, {
    type: "content_block_delta",
    delta: { type: "text_delta", text: "x".repeat(16 * MiB) },
  });
  assert.equal(count, 281);
  assert.throws(
    () =>
      host._onStreamEvent(active, {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "x".repeat(16 * MiB + 1) },
      }),
    { code: "CLAUDE_CODE_TURN_OUTPUT_TOO_LARGE" },
  );
});
for (const name of ["Codex", "Grok", "Antigravity"]) {
  test(`${name}: consumed JSON-RPC notifications have no lifetime byte cap`, () => {
    const child = childFixture();
    const rpc = name === "Codex" ? new CodexJsonlRpcClient(child) : new AcpJsonlClient(child);
    let count = 0;
    rpc.subscribe(() => count++);
    const frame = Buffer.from(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { text: "x".repeat(256 * 1024) },
      }) + "\n",
    );
    for (let i = 0; i < 140; i++) child.stdout.write(frame);
    assert.equal(count, 140);
    assert.equal(rpc.stdoutBuffer.length, 0);
    assert.equal(rpc.ended, false);
    rpc.terminate();
    child.emit("close", 0, null);
  });
}
test("Claude Code: accumulated retained command output still has a memory bound", async () => {
  const host = Object.create(ClaudeCodeRuntimeHost.prototype);
  host._acceptActive = () => {};
  host._publish = () => {};
  const active = {
    sessionId: "session",
    turnId: "turn",
    seenInit: true,
    localCommandOutputs: [],
    localCommandOutputBytes: 0,
  };
  for (let i = 0; i < 16; i++)
    await host._onSdkMessage(active, {
      type: "system",
      subtype: "local_command_output",
      content: "x".repeat(MiB),
    });
  await assert.rejects(
    host._onSdkMessage(active, {
      type: "system",
      subtype: "local_command_output",
      content: "overflow",
    }),
    { code: "CLAUDE_CODE_TURN_OUTPUT_TOO_LARGE" },
  );
  assert.equal(active.localCommandOutputs.length, 16);
  assert.equal(active.localCommandOutputBytes, 16 * MiB);
  await assert.rejects(
    host._onSdkMessage(active, {
      type: "system",
      subtype: "local_command_output",
      content: "x".repeat(16 * MiB + 1),
    }),
    { code: "CLAUDE_CODE_TURN_OUTPUT_TOO_LARGE" },
  );
});
test("OpenCode: each HTTP response has its own budget across a long session", async () => {
  const body = JSON.stringify({ text: "x".repeat(MiB) });
  const client = new OpenCodeHttpClient({
    url: "http://127.0.0.1:12345",
    password: "fixture".repeat(8),
    fetch: async () => new Response(body),
  });
  for (let i = 0; i < 40; i++)
    assert.equal((await client.request("GET", "/session")).data.text.length, MiB);
});
