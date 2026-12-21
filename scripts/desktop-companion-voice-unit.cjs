"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { PassThrough } = require("node:stream");
const { createConfigStore } = require("../app/core/config-store");
const {
  createCompanionVoice,
  createCompanionDictation,
  createProgressReader,
  spokenParts,
} = require("../app/desktop-companion-voice");
const { createChatStreamHooks } = require("../app/core/chat-stream-hooks");
const { safeStorage } = require("./desktop-companion-voice-fixture.cjs");

const draft = {
  url: "https://voice.example.com/",
  speechModel: "mimo-v2.5-tts",
  voice: "sample",
  apiKey: "fixture-private-value",
};
const create = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-voice-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configStore = createConfigStore(path.join(root, "config.json"));
  return { configStore, voice: createCompanionVoice({ configStore, safeStorage }) };
};

test("voice config survives other changes, never projects the key and binds it to one base URL", async (t) => {
  const { configStore, voice } = create(t);
  await voice.save(draft);
  const { apiKey, ...publicFields } = draft;
  assert.deepEqual(voice.saved(), {
    ...publicFields,
    url: "https://voice.example.com/v1",
    enabled: false,
  });
  configStore.write({ companion: { enabled: true, panelSize: { width: 380, height: 460 } } });
  assert.equal(JSON.stringify(configStore.read()).includes("sealed"), false);
  assert.equal(fs.readFileSync(configStore.path, "utf8").includes(apiKey), false);
  const reloaded = createCompanionVoice({
    configStore: createConfigStore(configStore.path),
    safeStorage,
  });
  await reloaded.save({ ...reloaded.saved(), voice: "updated", apiKey: "" });
  assert.equal((await voice.load()).apiKey, apiKey);
  assert.equal(voice.saved().voice, "updated");
  const other = "https://voice.example.com/v2";
  await assert.rejects(voice.save({ ...voice.saved(), url: other }), { code: "VOICE_KEY" });
  configStore.writeCompanionVoice({ ...configStore.readCompanionVoice(), url: other });
  await assert.rejects(voice.load(), { code: "VOICE_KEY" });
  voice.remove();
  assert.equal(voice.saved(), null);
  assert.equal(fs.readFileSync(configStore.path, "utf8").includes("companionVoice"), false);
  assert.equal(configStore.read().companion.panelSize.width, 380);
});

test("automatic voice is opt-in, survives restart, and can be switched off without re-entering a key", async (t) => {
  const { configStore, voice } = create(t);
  assert.throws(() => voice.setEnabled(true), { code: "VOICE_KEY" });
  await voice.save({ ...draft, enabled: true });
  const { enabled, ...legacy } = configStore.readCompanionVoice();
  assert.equal(enabled, true);
  configStore.writeCompanionVoice(legacy);
  assert.equal(voice.saved().enabled, false);
  assert.throws(() => voice.setEnabled("true"), { code: "VOICE_KEY" });
  voice.setEnabled(true);
  const reopened = createCompanionVoice({
    configStore: createConfigStore(configStore.path),
    safeStorage,
  });
  assert.equal(reopened.saved().enabled, true);
  reopened.setEnabled(false);
  assert.equal(voice.saved().enabled, false);
  assert.equal(configStore.readCompanionVoice().sealed, legacy.sealed);
  assert.equal((await voice.load()).apiKey, draft.apiKey);
  voice.remove();
  assert.equal(reopened.saved(), null);
});

test("rejects insecure remote URLs, embedded credentials and unavailable encryption", async (t) => {
  const { voice, configStore } = create(t);
  for (const url of [
    "",
    "file:///tmp",
    "http://remote.test",
    "https://a:b@remote.test",
    "https://remote.test?key=value",
    "https://remote.test#demo",
    "https://remote.test\nx",
  ]) {
    await assert.rejects(voice.save({ ...draft, url }), { code: "VOICE_URL" });
  }
  await assert.rejects(voice.save({ ...draft, apiKey: "multi\nline" }), { code: "VOICE_KEY" });
  await assert.rejects(createCompanionVoice({ configStore }).save(draft), {
    code: "VOICE_STORAGE",
  });
  assert.equal(voice.saved(), null);
  await voice.save({ ...draft, url: "http://127.0.0.1:8080/openai/v1/chat/completions" });
  assert.equal(voice.saved().url, "http://127.0.0.1:8080/openai/v1");
});

test("bounded audio requests fail closed on invalid data, provider errors, redirects and cancellation", async (t) => {
  const { voice } = create(t);
  const controller = new AbortController();
  const speech = () => voice.speech(draft, "sample", controller.signal);
  let result;
  const fetch = t.mock.method(globalThis, "fetch", async () => result);
  for (const [status, code] of [
    [401, "VOICE_AUTH"],
    [402, "VOICE_BALANCE"],
    [403, "VOICE_AUTH"],
    [429, "VOICE_RATE"],
    [500, "VOICE_SPEECH"],
  ]) {
    result = new Response(draft.apiKey, { status });
    await assert.rejects(speech(), { code, message: "Companion audio unavailable" });
  }
  result = new Response("<html>Wrong endpoint</html>");
  await assert.rejects(speech(), { code: "VOICE_SPEECH" });
  result = new Response("{}", { headers: { "content-length": "25000000" } });
  await assert.rejects(speech(), { code: "VOICE_SPEECH" });
  result = new Response(JSON.stringify({ choices: [{ message: { audio: { data: "invalid" } } }] }));
  await assert.rejects(speech(), { code: "VOICE_SPEECH" });
  const [, init] = fetch.mock.calls.at(-1).arguments;
  assert.equal(init.redirect, "error");
  assert.deepEqual(JSON.parse(init.body), {
    model: "mimo-v2.5-tts",
    messages: [{ role: "assistant", content: "sample" }],
    audio: { format: "wav", voice: "sample" },
  });
  fetch.mock.mockImplementation(async (_url, { signal }) => signal.throwIfAborted());
  controller.abort();
  await assert.rejects(speech(), { code: "VOICE_STOPPED" });
});

test("only local dictation handles microphone bytes and stops on denied permission or cancel", async (t) => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network request"));
  const pcm = new Uint8Array(24000);
  pcm.set([0, 255, 127, 1]);
  let invoked = 0;
  const dictation = createCompanionDictation("fixture", {
    permission: async () => ({ authorized: false }),
    run(binary, args, options, done) {
      invoked++;
      assert.equal(binary, "fixture");
      assert.deepEqual(args, ["--companion-dictate", "zh-CN"]);
      assert.deepEqual(Object.keys(options.env).sort(), ["LANG", "PATH"]);
      assert.equal(options.signal, controller.signal);
      const stdin = new PassThrough();
      const chunks = [];
      stdin.on("data", (chunk) => chunks.push(chunk));
      stdin.once("end", () => {
        assert.deepEqual(Buffer.concat(chunks), Buffer.from(pcm));
        done(null, JSON.stringify({ transcript: "  你好  " }));
      });
      return { stdin };
    },
  });
  await assert.rejects(dictation.authorize(), { code: "VOICE_DICTATION" });
  const read = (data) => dictation.recognize(data, "zh-CN", controller.signal);
  await assert.rejects(read(new Uint8Array(3)), { code: "VOICE_INPUT" });
  await assert.rejects(read(new Uint8Array(24_001)), { code: "VOICE_INPUT" });
  await assert.rejects(read(new Uint8Array(24_000 * 2 * 60 + 2)), { code: "VOICE_INPUT" });
  await assert.rejects(read(new Uint8Array(4_000_000)), { code: "VOICE_INPUT" });
  assert.equal(await read(pcm), "你好");
  controller.abort();
  await assert.rejects(read(pcm), { code: "VOICE_STOPPED" });
  assert.equal(invoked, 1);
  assert.equal(fetch.mock.calls.length, 0);
});

test("silence sends nothing, only known dictation errors escape the helper, and a late result cannot send", async () => {
  const controller = new AbortController();
  let reply;
  const voice = createCompanionDictation("fixture", {
    run(binary, args, options, done) {
      const stdin = new PassThrough();
      stdin.resume();
      stdin.once("end", () => done(null, JSON.stringify(reply)));
      return { stdin };
    },
  });
  const read = () => voice.recognize(new Uint8Array(9600), "en-US", controller.signal);
  reply = { transcript: " " };
  assert.equal(await read(), "");
  for (const error of ["VOICE_DICTATION", "VOICE_OFFLINE", "VOICE_DICTATION_DISABLED"]) {
    reply = { error };
    await assert.rejects(read(), { code: error });
  }
  for (const bad of [
    { error: "private text" },
    { transcript: "x".repeat(8193) },
    { transcript: "abc\0" },
    null,
  ]) {
    reply = bad;
    await assert.rejects(read(), {
      code: "VOICE_TRANSCRIBE",
      message: "Companion audio unavailable",
    });
  }
  reply = { transcript: "do not send" };
  const late = read();
  controller.abort();
  await assert.rejects(late, { code: "VOICE_STOPPED" });
});

// Opt-in on an already authorized Mac. The renderer fixture cannot detect
// whether the OS speech engine can actually consume the worklet's sample format.
if (process.platform === "darwin" && process.env.COMPANION_NATIVE_SPEECH === "1") {
  test("Apple offline speech recognizes a synthetic Mandarin question and ignores silence", async (t) => {
    const { execFileSync } = require("node:child_process");
    const { localMediaPermission } = require("../app/local-media-permission");
    const binary = path.resolve(__dirname, "../.vendor/local-media/shoggoth-secret-media");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-dictation-fixture-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const aiff = path.join(root, "sample.aiff"),
      wav = path.join(root, "sample.wav");
    execFileSync("/usr/bin/say", ["-v", "Tingting", "-o", aiff, "请帮我看一下当前的屏幕。"]);
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@24000", "-c", "1", aiff, wav]);
    const file = fs.readFileSync(wav);
    let pos = 12;
    while (pos + 8 <= file.length && file.toString("ascii", pos, pos + 4) !== "data") {
      const length = file.readUInt32LE(pos + 4);
      pos += 8 + length + (length % 2);
    }
    assert.ok(pos + 8 < file.length);
    const pcm = file.subarray(pos + 8, pos + 8 + file.readUInt32LE(pos + 4));
    assert.ok(pcm.length > 24_000);
    if (!(await localMediaPermission(binary)).authorized)
      return t.skip("No prior speech recognition authorization");
    const voice = createCompanionDictation(binary);
    const read = (bytes) => voice.recognize(bytes, "zh-CN", AbortSignal.timeout(25_000));
    assert.match(await read(pcm), /屏幕/);
    assert.equal(await read(Buffer.alloc(48_000)), "");
  });
}

const frame = (encoded) =>
  "data: " + JSON.stringify({ choices: [{ delta: { audio: { data: encoded } } }] }) + "\r\n\r\n";
const activity = (toolCallId, phase, args, name = "web_search") => ({
  event: "session.tool",
  payload: {
    data: {
      toolCallId,
      phase,
      name,
      args,
      partialResult: "internal output",
      result: "result body",
    },
  },
});

test("a live turn speaks only sealed commentary and the first public title per tool call in arrival order", () => {
  const read = createProgressReader();
  const heard = [];
  const chat = createChatStreamHooks(
    (state, payload) => heard.push(...read({ event: "chat", payload: { state, ...payload } })),
    "run",
  );
  const note = "我查一下公开的实现细节。";
  chat.thinking("private reasoning");
  chat.status({ text: "preparing" });
  chat.delta(note.slice(0, 4), { replyPhase: "commentary" });
  chat.delta(note, { replyPhase: "commentary" });
  assert.deepEqual(heard, []);
  chat.interim(note, { activityId: "a" });
  chat.interim(note, { activityId: "a" });
  const tool = (id, phase, args) => heard.push(...read(activity(id, phase, args)));
  tool("one", "start", { activityTitle: "查找公开资料", query: "not to read" });
  tool("one", "update", { activityTitle: "查找公开资料" });
  tool("two", "start", { query: "a query", description: "some message" });
  tool("two", "update", { nativeActivityTitle: "阅读接口说明" });
  tool("one", "result", { activityTitle: "查找公开资料" });
  chat.interim("找到了参考资料。", { activityId: "b" });
  chat.delta("还没写完", { replyPhase: "final_answer" });
  chat.final("另有完整答复");
  assert.deepEqual(heard, [note, "查找公开资料", "阅读接口说明", "找到了参考资料。"]);
  assert.deepEqual(
    createProgressReader()(activity("one", "start", { activityTitle: "查找公开资料" })),
    ["查找公开资料"],
  );
});

test("structured replies announce only the newly sealed activity, never a partial or a previous card", async () => {
  const { ShoggothBackend } = require("../app/core/shoggoth-backend");
  const backend = new ShoggothBackend({
    requestService: async () => {
      throw Error("offline fixture");
    },
  });
  const read = createProgressReader();
  const heard = [];
  const hooks = createChatStreamHooks(
    () => {},
    "run",
    (frame) => heard.push(...read(frame)),
  );
  const context = { run: { id: "run" }, hooks };
  const state = {
    text: "",
    nativeContent: {
      runId: "run",
      byId: new Map(),
      hasUi: true,
      parts: [{ type: "text", text: "旧说明", segmentId: "old", activity: true }],
    },
  };
  const item = { phase: "commentary", segmentId: "new", itemId: "note" };
  await backend._consumeEvent(context, state, {
    type: "text.delta",
    payload: { ...item, delta: "新的" },
  });
  assert.deepEqual(heard, []);
  await backend._consumeEvent(context, state, {
    type: "text",
    payload: { ...item, text: "新的进度说明。" },
  });
  await backend._consumeEvent(context, state, {
    type: "text.delta",
    payload: { phase: "final_answer", segmentId: "answer", delta: "结论" },
  });
  assert.deepEqual(heard, ["新的进度说明。"]);
});

test("the progress reader skips credentials, raw commands, internal tool names, arguments and non-public events", () => {
  const read = createProgressReader();
  const token = "sk-" + "x".repeat(32);
  const chat = (part) =>
    read({
      event: "chat",
      payload: { state: "interim", message: { role: "assistant", content: [part] } },
    });
  assert.deepEqual(chat({ type: "text", text: "unmarked" }), []);
  assert.deepEqual(chat({ type: "thinking", text: "private", activity: true }), []);
  assert.deepEqual(
    chat({ type: "text", text: "正文。".repeat(42) + " " + token, segmentId: "a", activity: true }),
    [],
  );
  for (const [i, args] of [
    { description: "description", title: "title", query: "query" },
    { activityTitle: token },
    { activityTitle: "shoggoth_web_search" },
    { activityTitle: "web_search" },
    { activityTitle: "a".repeat(121) },
    { nativeActivityTitle: "run this", command: "run this --private" },
    { activityTitle: "multiline\ntext" },
    { activityTitle: "https://example.org/?token=private" },
  ].entries())
    assert.deepEqual(read(activity(String(i), "start", args)), []);
  assert.deepEqual(read(activity("safe", "start", { activityTitle: "继续检查" })), ["继续检查"]);
});

test("MiMo streams ordered PCM before completion, across split events and without WAV framing", async (t) => {
  const { voice } = create(t);
  let stream;
  const body = new ReadableStream({
    start(c) {
      stream = c;
    },
  });
  const request = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const playback = voice.stream(draft, "first", new AbortController().signal);
  const first = playback.next();
  const sse = Buffer.from(
    ': ping\r\ndata: {"choices":[]}\r\n\r\n' + frame("AQD//w==") + frame("AgA="),
  );
  for (let i = 0; i < sse.length; i += 7) stream.enqueue(sse.subarray(i, i + 7));
  assert.deepEqual((await first).value, { pcm: true, audio: Buffer.from([1, 0, 255, 255]) });
  assert.deepEqual((await playback.next()).value.audio, Buffer.from([2, 0]));
  stream.enqueue(Buffer.from("data: [DONE]\n\n"));
  assert.ok((await playback.next()).done);
  const [, init] = request.mock.calls[0].arguments;
  assert.equal(init.redirect, "error");
  assert.deepEqual(JSON.parse(init.body), {
    model: draft.speechModel,
    messages: [{ role: "assistant", content: "first" }],
    audio: { format: "pcm16", voice: draft.voice },
    stream: true,
  });
  assert.equal(request.mock.callCount(), 1);
});

test("interrupted, malformed or empty streams fail without leaking provider errors or resending text", async (t) => {
  const { voice } = create(t);
  let body;
  const request = t.mock.method(globalThis, "fetch", async () => new Response(body));
  const cases = [
    "data: [DONE]\n",
    "data: " + draft.apiKey + "\n",
    frame("AAAA"),
    frame("??"),
    frame("AAA="),
    'data: {"error":{"message":"private"}}\n\n',
    frame("AAA=") + 'data: {"choices":[{"finish_reason":"length"}]}\n',
  ];
  for (body of cases) {
    const playback = voice.stream(draft, "sample", new AbortController().signal);
    await assert.rejects(Array.fromAsync(playback), {
      code: "VOICE_SPEECH",
      message: "Companion audio unavailable",
    });
  }
  assert.equal(request.mock.callCount(), cases.length);
});

test("MiMo timer excludes queued playback, restarts after audio, and stops on cancellation", async (t) => {
  const { voice } = create(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = t.mock.method(
    globalThis,
    "fetch",
    async (_, { signal }) =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(Buffer.from(frame("AAA=")));
            signal.addEventListener("abort", () => c.error(signal.reason), { once: true });
          },
        }),
      ),
  );
  for (const cancelled of [false, true]) {
    const controller = new AbortController();
    const playback = voice.stream(draft, "sample", controller.signal);
    const first = await playback.next();
    assert.equal(first.value.audio.length, 2);
    t.mock.timers.tick(60_000);
    const signal = request.mock.calls.at(-1).arguments[1].signal;
    assert.equal(signal.aborted, false);
    const next = playback.next();
    if (cancelled) controller.abort();
    else t.mock.timers.tick(15_001);
    await assert.rejects(next, { code: cancelled ? "VOICE_STOPPED" : "VOICE_TIMEOUT" });
    assert.equal(signal.aborted, true);
  }
});

test("legacy gateways can reject streaming before audio, but authentication failures never retry", async (t) => {
  const { voice } = create(t);
  let status = 415;
  const audio = Buffer.alloc(52);
  audio.write("RIFF");
  audio.write("WAVE", 8);
  const request = t.mock.method(globalThis, "fetch", async (_, init) =>
    JSON.parse(init.body).stream
      ? new Response(null, { status })
      : Response.json({ choices: [{ message: { audio: { data: audio.toString("base64") } } }] }),
  );
  const play = () => Array.fromAsync(voice.stream(draft, "sample", new AbortController().signal));
  assert.deepEqual(await play(), [{ audio }]);
  status = 403;
  await assert.rejects(play(), { code: "VOICE_AUTH" });
  assert.equal(request.mock.callCount(), 3);
});

test("spoken replies omit code, links and media, reject secrets, and split by complete characters", () => {
  const md =
    "先看[示例](https://example.org)。\n~~~\ncode\n~~~\n![图片](data:image/png;base64,abc)";
  assert.equal(spokenParts(md).join(""), "先看示例。");
  assert.throws(() => spokenParts("sk-" + "x".repeat(30)), { code: "VOICE_PRIVATE" });
  const long = "这是一段测试语音。🎵".repeat(112);
  const parts = spokenParts(long);
  assert.ok(Array.from(parts[0]).length <= 80);
  assert.ok(
    parts.length > 1 && parts.every((p) => p.isWellFormed() && Array.from(p).length <= 240),
  );
  assert.throws(() => spokenParts(long + " sk-" + "x".repeat(30)), { code: "VOICE_PRIVATE" });
  assert.equal(parts.join(""), long);
});

test("worklet keeps only pre-roll during silence, ignores brief noise, respects pause and rejects overlong commands", () => {
  let processor;
  const sent = [];
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "../app/manage-ui/src/pages/companion-voice-processor.js"),
      "utf8",
    ),
    {
      AudioWorkletProcessor: class {
        port = { postMessage: (msg) => sent.push(msg) };
      },
      registerProcessor(_name, Processor) {
        processor = new Processor();
      },
    },
  );
  const feed = (frames, level = 0) => {
    const buffer = new Float32Array(480).fill(level);
    for (let i = 0; i < frames; i++) processor.process([[buffer]]);
  };
  feed(500);
  feed(4, 0.25);
  feed(100);
  assert.equal(sent.length, 0);
  assert.ok(processor.frames.length <= 15);
  feed(15, 0.12);
  feed(44);
  assert.deepEqual(
    sent.map((x) => x.type),
    ["speaking"],
  );
  feed(1);
  assert.equal(sent[1].type, "turn");
  assert.equal(sent[1].pcm.length, (15 + 15 + 45) * 480 * 2);
  feed(100, 0.4);
  feed(50);
  assert.equal(sent.length, 2);
  processor.port.onmessage({ data: "resume" });
  feed(15, 0.2);
  processor.port.onmessage({ data: "pause" });
  feed(15, 0.2);
  feed(60);
  assert.equal(processor.frames.length, 0);
  processor.port.onmessage({ data: "resume" });
  feed(60);
  feed(3000, 0.2);
  assert.deepEqual(
    sent.map((x) => x.type),
    ["speaking", "turn", "speaking", "speaking", "tooLong"],
  );
});

function interruptibleMic(duplex = false) {
  let processor;
  const sent = [];
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "../app/manage-ui/src/pages/companion-voice-processor.js"),
      "utf8",
    ),
    {
      AudioWorkletProcessor: class {
        port = { postMessage: (msg) => sent.push(msg) };
      },
      registerProcessor(_name, Processor) {
        processor = new Processor({
          processorOptions: { rate: 16000, realtime: true, bargeIn: true, duplex },
        });
      },
    },
  );
  const feed = (mic, speaker) => processor.process([[mic], [speaker]]);
  return { sent, feed, control: (data) => processor.port.onmessage({ data }) };
}
test("real-time speech ends adaptively while hesitant and duplex speech retain a longer pause", () => {
  for (const [segments, wait, duplex] of [
    [[12], 16],
    [[70], 21],
    [[10, 10, 10], 26],
    [[12], 26, true],
  ]) {
    const { sent, feed } = interruptibleMic(duplex);
    const quiet = new Float32Array(320),
      voice = quiet.map(() => 0.17);
    segments.forEach((frames, i) => {
      for (let n = 0; n < frames; n++) feed(i % 2 ? quiet : voice);
    });
    for (let i = 0; i < wait - 1; i++) feed(quiet);
    assert.equal(
      sent.some((msg) => msg.type === "turn"),
      false,
    );
    feed(quiet);
    assert.equal(sent.at(-1).type, "turn");
    assert.equal(sent.at(-1).quietMs, wait * 20);
  }
});
test("barge-in suppresses delayed playback leakage, but hears a different voice during that playback", () => {
  const { sent, feed, control } = interruptibleMic();
  const quiet = new Float32Array(320);
  const sound = (i, freq) =>
    Float32Array.from(quiet, (_, j) => 0.25 * Math.sin((320 * i + j) * freq));
  for (let i = 0; i < 12; i++) feed(sound(i, 0.062));
  for (let i = 0; i < 26; i++) feed(quiet);
  assert.equal(sent.at(-1).type, "turn");
  sent.length = 0;
  control("playback");
  for (let i = 0; i < 40; i++) {
    const echo = i < 4 ? quiet : sound(i - 4, 0.081).map((x) => x * 0.3);
    feed(echo, sound(i, 0.081));
  }
  assert.equal(sent.length, 0, "80 ms echo did not interrupt");
  for (let i = 0; i < 12; i++) feed(sound(i, 0.155), sound(i + 40, 0.081));
  assert.equal(sent[0].type, "speaking");
  assert.equal(sent[1].type, "chunk");
  assert.equal(sent[1].pcm.length, 320 * 2 * (15 + 8), "onset and pre-roll preserved");
  control("pause");
  const count = sent.length;
  for (let i = 0; i < 60; i++) feed(sound(i, 0.155));
  assert.equal(sent.length, count);
});
test("native Live clocks the microphone after local silence and stops transmitting when idle", () => {
  const { sent, feed, control } = interruptibleMic(true);
  const quiet = new Float32Array(320),
    voice = quiet.map(() => 0.17);
  for (let i = 0; i < 30; i++) feed(quiet);
  assert.equal(sent.length, 0);
  for (let i = 0; i < 10; i++) feed(voice);
  for (let i = 0; i < 26; i++) feed(quiet);
  assert.equal(sent.at(-1).type, "turn");
  sent.length = 0;
  feed(quiet);
  feed(voice);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "chunk");
  assert.ok(sent[0].pcm.some(Boolean));
  control("idle");
  for (let i = 0; i < 30; i++) feed(quiet);
  assert.equal(sent.length, 1);
});

test("disconnect drops partial user speech and duplex tail without muting the next sentence", () => {
  for (const duplex of [false, true]) {
    const { sent, feed, control } = interruptibleMic(duplex);
    const quiet = new Float32Array(320),
      voice = quiet.map(() => 0.17);
    for (let i = 0; i < 15; i++) feed(voice);
    assert.equal(sent[0].type, "speaking");
    control("discard");
    if (duplex) {
      control("pause");
      control("resume");
    }
    sent.length = 0;
    for (let i = 0; i < 30; i++) feed(voice);
    for (let i = 0; i < 3100; i++) feed(quiet);
    assert.equal(sent.length, 0);
    for (let i = 0; i < 11; i++) feed(voice);
    for (let i = 0; i < 28; i++) feed(quiet);
    assert.equal(sent[0].type, "speaking");
    assert.equal(sent.filter((m) => m.type === "turn").length, 1);
  }
});
