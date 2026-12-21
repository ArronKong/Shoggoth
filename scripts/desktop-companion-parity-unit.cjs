"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { instantPlan } = require("../app/core/companion-intent");
const { createTaskReply, reportText } = require("../app/desktop-companion-task");
const { scrolled, similarIdleImage } = require("../app/desktop-companion-vision");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createGeminiSession } = require("../app/desktop-companion-gemini");
const { connection } = require("../app/desktop-companion-providers");
const { createActions } = require("../app/desktop-companion-actions");

const model = "gemini-live-1",
  duplex = "gemini-live-duplex-1";
const focus = { id: "com.apple.Notes", pid: 42, windowId: 7 };
const agent = JSON.stringify(["shoggoth", "p"]);
const frame = {
  focus,
  data: "notes",
  frame: [0, 0, 144, 108],
  frontBounds: [0, 0, 144, 108],
  windows: [{ app: "备忘录", title: "行程" }],
};
function turn(t, which, options = {}) {
  const socket = new EventEmitter(),
    sent = [],
    actions = [],
    frames = [],
    done = [],
    captions = [];
  const abort = new AbortController(),
    session = which === model ? createGeminiSession({ interval: 0 }) : undefined;
  socket.readyState = 1;
  socket.close = socket.terminate = () => {
    socket.readyState = 3;
  };
  socket.send = (raw) => sent.push(JSON.parse(raw));
  const emit = (e) => socket.emit("message", JSON.stringify(e));
  t.after(() => {
    abort.abort();
    session?.close();
  });
  const live = createRealtimeTurn({
    profile: { model: which, apiKey: "private-key", voice: "Kore" },
    direct: { enabled: true, model: which, agent },
    session,
    signal: abort.signal,
    microphone: true,
    socketFactory: () => socket,
    onFrame: (f) => frames.push(f),
    onPlayable() {},
    onCaption: (...a) => captions.push(a),
    onFinish: (...a) => done.push(a),
    perform: async (...args) => {
      actions.push(args);
      return { status: "dispatched", completed: 1 };
    },
    delegate: () => assert.fail("unexpected delegation"),
    ...options,
  });
  socket.emit("open");
  if (which === model) emit({ setupComplete: {} });
  else if (which === duplex) emit({ event_type: "interaction.created" });
  else {
    emit({ type: "session.created" });
    emit({ type: "session.updated" });
  }
  return { live, actions, frames, done, sent, captions, emit };
}
test("the Live 1 input boundary commits speech once and updates the exact action target after commit", async (t) => {
  const r = turn(t, model);
  assert.equal(r.sent[0].setup.model, "models/gemini-live-1");
  assert.ok(
    r.sent[0].setup.tools[0].functionDeclarations.every((fn) => fn.behavior === "BLOCKING"),
  );
  await r.live.screen(frame);
  r.live.push(Buffer.alloc(6400), true);
  const other = { ...frame, focus: { ...focus, windowId: 9 } };
  await r.live.screen(other);
  assert.deepEqual(r.frames, [frame, other]);
  assert.equal(r.sent.filter((e) => e.realtimeInput?.activityEnd).length, 1);
  assert.equal(r.sent.filter((e) => e.realtimeInput?.text).length, 0);
  assert.equal(r.sent.filter((e) => e.realtimeInput?.video).length, 2);
});
test("typed shortcuts are narrow and voice shortcuts require a final transcript, then own all input", async (t) => {
  for (const q of [
    "刷新页面吗？",
    "别向下滚动",
    "scroll down then click",
    "刷新再输入",
    "为什么要刷新",
    "关闭窗口",
    "撤销",
    "怎么往上滑",
  ])
    assert.equal(instantPlan(q), undefined);
  assert.equal(instantPlan("请往上滑一点。").steps[0].direction, "up");
  assert.equal(instantPlan("scroll down").steps[0].direction, "down");
  const r = turn(t, model);
  await r.live.screen(frame);
  r.live.push(Buffer.alloc(6400), true);
  r.emit({ serverContent: { inputTranscription: { text: "往下滚" } } });
  assert.equal(r.actions.length, 0);
  r.emit({ serverContent: { inputTranscription: { text: "一点", finished: true } } });
  r.emit({
    toolCall: { functionCalls: [{ name: "desktop", id: "late", args: instantPlan("刷新") }] },
  });
  await delay(5);
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0][2], "往下滚一点");
  assert.equal(r.done.length, 1);
});
test("Realtime can dispatch a complete function before response.done without repeating it", async (t) => {
  const r = turn(t, "gpt-realtime-2.1");
  r.live.screen(frame);
  r.live.push(Buffer.alloc(6400), true);
  r.emit({ type: "input_audio_buffer.committed" });
  const tool = {
    name: "desktop",
    call_id: "id",
    arguments: JSON.stringify({ app: "@current", steps: [{ action: "click", target: "搜索" }] }),
  };
  r.emit({ type: "response.function_call_arguments.done", response_id: "response", ...tool });
  await delay(10);
  assert.equal(r.actions.length, 0);
  r.emit({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "点一下搜索",
  });
  await delay(10);
  assert.equal(r.actions.length, 1);
  r.emit({
    type: "response.done",
    response: { id: "response", status: "completed", output: [{ type: "function_call", ...tool }] },
  });
  assert.equal(r.actions.length, 1);
});
test("Duplex sends checked video and concurrent PCM, separates transcript sources and requires user transcript stop", async (t) => {
  const r = turn(t, duplex);
  const dest = connection({ model: duplex, apiKey: "fixture" });
  assert.equal(dest.url, "wss://generativelanguage.googleapis.com/v1beta/interactions/live");
  assert.equal(dest.headers["x-goog-api-key"], "fixture");
  assert.equal(r.sent[0].store, false);
  r.live.screen(frame);
  r.live.push(Buffer.alloc(6400), true);
  r.emit({
    events: [
      { event_type: "output.transcript.start", transcript_id: "u", source: "user" },
      { event_type: "output.transcript.start", transcript_id: "m", source: "model" },
      {
        event_type: "output.transcript.delta",
        transcript_id: "u",
        text: "错误",
        transcription_type: "interim",
      },
      { event_type: "output.transcript.delta", transcript_id: "u", text: "点 一下" },
      { event_type: "output.transcript.delta", transcript_id: "m", text: "好 的" },
      { event_type: "output.transcript.delta", transcript_id: "u", text: " 搜 索" },
      {
        event_type: "function_call",
        name: "desktop",
        call_id: "c1",
        arguments: { app: "@current", steps: [{ action: "click", target: "搜索" }] },
      },
    ],
  });
  assert.deepEqual(r.captions.at(-1), ["点一下搜索", "好的"]);
  assert.equal(r.actions.length, 0);
  r.emit({ event_type: "output.transcript.stop", transcript_id: "u" });
  await delay(12);
  assert.equal(r.actions[0][2], "点一下搜索");
  assert.equal(r.sent.at(-1).event_type, "function_result");
  assert.equal(r.sent.at(-1).call_id, "c1");
  assert.ok(r.live.push(Buffer.alloc(640)));
  assert.equal(r.sent.at(-1).event_type, "input.audio.append");
  assert.ok(r.sent.some((e) => e.event_type === "input.video.append" && e.data === frame.data));
  assert.equal(r.live.resumeSpeech(), false);
});
test("a Gemini sequence waits for each checked result, stays in one window and never repeats input", async (t) => {
  for (const mode of ["success", "unverified", "repeated", "missing", "moved", "skipped"]) {
    const calls = [];
    const r = turn(t, model, {
      typed: "请先向下滚一点，再点详情",
      microphone: false,
      perform: async (_, plan, __, signal, step) => {
        signal.throwIfAborted();
        calls.push([step.number, plan.steps[0].action]);
        assert.equal(plan.sequenceStep, undefined);
        return {
          status: "dispatched",
          completed: 1,
          observation: {
            result:
              mode === "unverified"
                ? "unverified"
                : step.number === 1
                  ? "scroll_observed"
                  : "title_changed",
          },
        };
      },
    });
    await r.live.screen(frame);
    const issue = (id, n, action) =>
      r.emit({
        toolCall: {
          functionCalls: [
            { id, name: "desktop", args: { app: "@current", sequenceStep: n, steps: [action] } },
          ],
        },
      });
    const scroll = { action: "scroll", direction: "down" };
    issue("first", 1, scroll);
    await delay(10);
    assert.deepEqual(calls, [[1, "scroll"]]);
    assert.equal(
      r.sent.at(-1).toolResponse.functionResponses[0].response.result.canContinue,
      mode !== "unverified",
    );
    if (mode === "moved") await r.live.screen({ ...frame, focus: { ...focus, windowId: 9 } });
    issue(
      "second",
      mode === "skipped" ? 3 : 2,
      mode === "repeated"
        ? scroll
        : { action: "click", target: mode === "missing" ? "删除" : "详情" },
    );
    await delay(10);
    if (mode === "success") {
      assert.deepEqual(calls, [
        [1, "scroll"],
        [2, "click"],
      ]);
      issue("duplicate", 3, { action: "click", target: "详情" });
      await delay(10);
      assert.equal(calls.length, 2);
    } else assert.deepEqual(calls, [[1, "scroll"]], mode);
  }
});
test("a delayed Duplex tool is never assigned to an overlapping correction", async (t) => {
  const r = turn(t, duplex);
  r.live.screen(frame);
  r.live.push(Buffer.alloc(6400), true);
  assert.equal(r.live.resumeSpeech(), true);
  r.live.push(Buffer.alloc(6400), true);
  r.emit({
    events: [
      { event_type: "output.transcript.start", transcript_id: "u", source: "user" },
      { event_type: "output.transcript.delta", transcript_id: "u", text: "不，先等等" },
      { event_type: "output.transcript.stop", transcript_id: "u" },
      {
        event_type: "function_call",
        name: "desktop",
        call_id: "old",
        arguments: instantPlan("刷新"),
      },
    ],
  });
  await delay(15);
  assert.equal(r.actions.length, 0);
  assert.match(JSON.stringify(r.sent.at(-1)), /not_executed/);
});
test("brief answers stay inline, long runs detach on acceptance and report once, cancellation drops late results", async () => {
  const reports = [],
    make = (controller) =>
      createTaskReply({
        signal: controller.signal,
        graceMs: 5,
        report: (text) => reports.push(text),
      });
  const quick = make(new AbortController());
  quick.accepted();
  quick.settle("ok");
  assert.equal(await quick.result, "ok");
  const long = make(new AbortController());
  long.accepted();
  assert.match(await long.result, /background/);
  long.settle("done");
  long.settle("duplicate");
  const stop = new AbortController(),
    late = make(stop);
  late.accepted();
  await late.result;
  stop.abort();
  late.settle("late");
  assert.deepEqual(reports, ["done"]);
  assert.equal(reportText("done\n~~~\nprivate\n~~~", "fixture"), "done");
  assert.equal(reportText("private-api-key", "private-api-key"), "");
});
test("window-only mode and an existing task exclude unrelated desktop writes before resolution", async () => {
  const direct = { model, agent, enabled: true };
  const chat = {
    target: { backendId: "shoggoth", profileId: "p" },
    realtime: model,
    windowSource: { id: "window:7:42" },
  };
  const host = createActions({
    current: () => true,
    zh: () => true,
    configStore: { read: () => ({ companion: { direct } }) },
    registry: { companionAction: () => assert.fail("unrelated call") },
  });
  const perform = host.bind(chat, { captured: frame }, direct);
  const signal = new AbortController().signal;
  assert.equal(
    (
      await perform(
        "desktop",
        { app: "Safari", steps: [{ action: "launch" }] },
        "打开 Safari",
        signal,
      )
    ).status,
    "changed",
  );
  chat.job = { id: "job" };
  assert.equal((await perform("desktop", instantPlan("刷新"), "刷新", signal)).status, "busy");
});
test("scroll evidence requires the correct direction in the original window, never just a changed pixel", () => {
  const pixels = (off = 0) =>
    Buffer.from(
      Array.from({ length: 144 * 108 }, (_, i) => {
        const n = i + off * 144;
        return (((n * 43) ^ ((n >>> 3) * 157) ^ (n * n)) >>> 7) % 255;
      }),
    );
  const grid = (b, data) => ({ ...frame, data, luma: b.toString("base64") });
  const a = grid(pixels(), "one"),
    b = grid(pixels(8), "two");
  assert.ok(scrolled(a, b, "down"));
  assert.ok(!scrolled(a, b, "up"));
  assert.ok(!scrolled(a, { ...b, focus: { ...focus, pid: 43 } }, "down"));
  const tiny = pixels();
  tiny[222] ^= 9;
  const small = grid(tiny, "small");
  assert.ok(similarIdleImage(a, small));
  assert.ok(!similarIdleImage(a, b));
  assert.ok(!scrolled(a, small, "down"));
});
