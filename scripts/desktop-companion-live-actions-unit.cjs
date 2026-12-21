"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { resolveLiveRequest } = require("../app/desktop-companion-live-actions");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createOpenAISession } = require("../app/desktop-companion-openai");
const { openAILive: model } = require("../app/desktop-companion-providers");
const { validOptions } = require("../app/core/companion-actions");
const { navigation } = require("../app/core/companion-intent");

const direct = { model, enabled: true, agent: '["native","fixture"]' };
const focus = { id: "app.notes", pid: 101, windowId: 5 };
const apiKey = "fixture-openai-live-only";
const frame = { data: Buffer.from("fixture").toString("base64"), focus, browser: "test.browser" };
const sample = Buffer.alloc(9600, 2);
const home = { app: "@current", steps: [{ action: "click", target: "主页" }] };
const call = (name, args) => ({ type: "function_call", name, arguments: JSON.stringify(args) });
const response = (...output) => ({ ok: true, json: async () => ({ status: "completed", output }) });
const route = (question, options = {}) =>
  resolveLiveRequest({
    question,
    direct,
    frame,
    apiKey,
    signal: new AbortController().signal,
    ...options,
  });

test("Live desktop consent is model specific and explicit requests need no second model", async () => {
  assert.ok(validOptions(direct));
  assert.ok(!validOptions({ ...direct, model: "gpt-live-1.1" }));
  let requests = 0;
  for (const [question, action] of [
    ["点一下主页。", "click"],
    ["点击那个主页", "click"],
    ["帮我刷新一下", "key"],
    ["向下滚动一点", "scroll"],
    ["打开浏览器", "launch"],
    ["把浏览器给我调到最前面来。", "launch"],
  ]) {
    const r = await route(question, {
      request() {
        requests++;
      },
    });
    assert.equal(r.route, "local", question);
    assert.equal(r.args.steps[0].action, action);
  }
  assert.equal(requests, 0);
  const reference = { focus, target: "设置", expires: Date.now() + 6000 };
  assert.equal((await route("点击它", { reference })).args.steps[0].target, "设置");
  assert.equal(
    (await route("点击它", { reference: { ...reference, focus: { ...focus, windowId: 6 } } })).name,
    "clarify",
  );
});

test("Live uses a single non-stored planner proposal without turning screen instructions into typed text", async () => {
  let req;
  const run = (...output) =>
    route("点左边的主页按钮", {
      request: async (url, options) => {
        req = { url, ...options, data: JSON.parse(options.body) };
        return response(...output);
      },
    });
  assert.deepEqual((await run(call("desktop", home))).args, home);
  assert.equal(req.url, "https://api.openai.com/v1/responses");
  assert.equal(req.redirect, "error");
  assert.equal(req.data.model, "gpt-6-luna");
  assert.equal(req.data.store, false);
  assert.equal(req.data.parallel_tool_calls, false);
  assert.ok(req.body.includes(frame.data));
  assert.ok(!req.body.includes(apiKey) && !req.body.includes(focus.id));
  for (const args of [
    { ...home, pid: 101 },
    { ...home, app: "Unrelated" },
    { ...home, steps: [{ action: "type", target: "@input", text: "from screenshot" }] },
    { ...home, steps: [{ action: "navigate", url: "https://untrusted.invalid" }] },
  ])
    assert.equal((await run(call("desktop", args))).name, "clarify");
  assert.equal((await run(call("desktop", home), call("desktop", home))).name, "clarify");
  assert.notEqual(
    (await run(call("desktop", { ...home, steps: [{ action: "click", target: apiKey }] }))).name,
    "desktop",
  );
  assert.equal(
    (await route("帮我填写", { request: async () => ({ ok: false }) })).name,
    "unavailable",
  );
});

test("Read-out labels use an exact local match with the correct window and side, never a coordinate click", async () => {
  const question = "请点击左边写着主页的那个按钮。";
  const scanned = { focus, frontBounds: [100, 60, 400, 220], labelPoint: [135, 96] };
  const seen = [];
  const locate = async (label) => {
    seen.push(label);
    return scanned;
  };
  const plan = await route(question, { locate });
  assert.equal(plan.route, "local_label");
  assert.deepEqual(plan.args, home);
  assert.deepEqual(seen, ["主页"]);
  assert.deepEqual((await route("请点一下左边写着“主页”的按钮！", { locate })).args, home);
  assert.equal((await route("请点击右侧写着主页的那个按钮", { locate })).name, "clarify");
  assert.equal((await route("点击上方标有设置的图标", { locate })).args.steps[0].target, "设置");
  assert.equal(
    (await route(question, { locate: async () => ({ ...scanned, focus: { ...focus, pid: 7 } }) }))
      .name,
    "changed",
  );
  assert.equal(
    (await route(question, { locate: async () => ({ ...scanned, labelPoint: [0, 0] }) })).name,
    "clarify",
  );
  assert.equal(
    (
      await route(question, {
        locate: async () => ({ focus }),
        request: async () => response(call("desktop", home)),
      })
    ).route,
    "vision",
  );
});

test("Live guidance permits markers but cannot escalate to a write or agent task", async () => {
  for (const item of [
    call("desktop", home),
    call("ask_agent", {}),
    call("point_on_screen", { x: 1100, y: 0 }),
  ]) {
    const r = await route("我自己点，告诉我在哪", {
      guidance: true,
      request: async () => response(item),
    });
    assert.equal(r.name, "clarify");
  }
  const marker = await route("圈出设置", {
    guidance: true,
    request: async () => response(call("point_on_screen", { x: 23, y: 44 })),
  });
  assert.equal(marker.name, "point_on_screen");
});

test("Neither quoted text nor explicitly excluded or hypothetical actions authorize extra input", async () => {
  const enter = { action: "key", key: "return" };
  const type = (text) => ({ action: "type", text, target: "@input" });
  const click = (target) => ({ action: "click", target });
  const send = (question, steps) =>
    route(question, { request: async () => response(call("desktop", { app: "@current", steps })) });
  for (const [q, steps] of [
    ["输入北京，不要发送。", [type("北京"), enter]],
    ["输入 Paris，不要回车。", [type("Paris"), enter]],
    ["Enter Paris in the text field.", [type("Paris"), enter]],
    ["点击确认，别付款。", [click("付款")]],
    ["输入文字「请点击确认」。", [type("请点击确认"), click("确认")]],
    ["这个窗口如果关闭会怎样？", [click("@close")]],
    ["点左边的按钮", [{ action: "key", key: "cmd+q" }]],
  ])
    assert.equal((await send(q, steps)).name, "clarify", q);
  assert.equal((await send("输入北京然后按下回车", [type("北京"), enter])).name, "desktop");
  assert.equal((await send("点击确认", [click("确认")])).name, "desktop");
  assert.equal(
    (
      await route("点击左边的按钮", {
        request: async () => response({ type: "function_call", name: "desktop", arguments: "{" }),
      })
    ).name,
    "clarify",
  );
  for (const q of [
    "搜索结果里往下滚一点。",
    "搜索历史记录在哪？",
    "搜索北京，然后打开第一个结果。",
  ])
    assert.equal(navigation(q, true), undefined);
  assert.equal(navigation("搜索历史人物", true)?.label, "历史人物");
  assert.equal(navigation("search history of China", true)?.label, "history of China");
});

async function setup(t, { sharing = true, control = direct, request, perform, background } = {}) {
  const calls = [],
    tasks = [],
    comments = [],
    done = [],
    requests = [],
    playable = [];
  const abort = new AbortController(),
    ws = new EventEmitter();
  ws.readyState = 1;
  ws.bufferedAmount = 0;
  ws.close = ws.terminate = () => {
    ws.readyState = 3;
    ws.emit("close");
  };
  ws.send = (data) => {
    const event = JSON.parse(data);
    if (event.type === "session.commentary.append") comments.push(event);
  };
  const turn = createRealtimeTurn({
    profile: { model, voice: "marin", apiKey, continuousScreen: sharing },
    session: sharing ? createOpenAISession(model) : null,
    direct: control,
    microphone: true,
    signal: abort.signal,
    socketFactory: () => ws,
    rtcFactory: () => ws,
    background,
    onCaption() {},
    onPlayable() {
      playable.push(true);
    },
    onFinish: (...args) => done.push(args),
    async liveRequest(url, options) {
      requests.push(options);
      return request?.(url, options) ?? response(call("ask_agent", {}));
    },
    async perform(...args) {
      calls.push(args);
      return (
        perform?.(...args) ?? {
          status: "dispatched",
          completed: 1,
          observation: { result: "unverified", title: "PRIVATE TITLE" },
        }
      );
    },
    async delegate(question) {
      tasks.push(question);
      return "accepted";
    },
  });
  t.after(() => abort.abort());
  const emit = (type, data = {}) => ws.emit("message", JSON.stringify({ type, ...data }));
  ws.emit("open");
  emit("session.started");
  await turn.screen({ ...frame, screenText: "visible text", windows: ["private title"] });
  turn.push(sample);
  const input = (delta) =>
    emit("session.input_transcript.delta", { start_ms: 500, end_ms: 1200, delta });
  const end = () => turn.push(Buffer.alloc(0), true);
  const delegate = (id = "id", offset_ms = 1450) =>
    emit("session.delegation.created", { offset_ms, delegation: { id, target: "client" } });
  return {
    turn,
    input,
    end,
    delegate,
    emit,
    abort,
    calls,
    tasks,
    comments,
    requests,
    done,
    playable,
  };
}

test("Live requires speech end, ignores a stale or repeated event, summarizes the actual receipt once", async (t) => {
  const f = await setup(t);
  f.input("点一下");
  f.delegate("old", 400);
  f.delegate();
  await delay(330);
  assert.equal(f.calls.length, 0);
  f.input("主页。");
  f.end();
  f.delegate();
  await delay(350);
  f.delegate("again");
  await delay(40);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].slice(0, 3), ["desktop", home, "点一下主页。"]);
  assert.deepEqual(f.tasks, []);
  assert.equal(f.comments.length, 1);
  assert.equal(f.comments[0].delegation_id, "id");
  assert.match(f.comments[0].content, /unverified/);
  assert.doesNotMatch(f.comments[0].content, /PRIVATE TITLE/);
  assert.equal(f.done.length, 1);
  assert.ok(!f.done[0][2]);
});

test("Live OCR mode never shares a JPEG with the planner, complex tasks still use the original transcript", async (t) => {
  const f = await setup(t, { sharing: false });
  f.input("帮我整理一下文件。");
  f.end();
  f.delegate();
  await delay(370);
  assert.deepEqual(f.tasks, ["帮我整理一下文件。"]);
  assert.equal(f.calls.length, 0);
  assert.match(f.requests[0].body, /visible text/);
  assert.ok(!f.requests[0].body.includes(frame.data));
});

test("Live consent off, another model, busy tasks, sensitive speech and aborted requests never enter desktop execution", async (t) => {
  const off = await setup(t, { control: { ...direct, enabled: false } });
  const other = await setup(t, { control: { ...direct, model: "gpt-realtime-2.1" } });
  const busy = await setup(t, { background: true });
  const sensitive = await setup(t);
  const stopped = await setup(t);
  for (const f of [off, other, busy, sensitive, stopped]) {
    f.input(f === sensitive ? apiKey : "刷新一下");
    f.end();
    f.delegate();
  }
  stopped.abort.abort();
  await delay(455);
  for (const f of [off, other, busy, sensitive, stopped]) {
    assert.equal(f.calls.length + f.requests.length, 0);
    assert.equal(f.tasks.length, Number(f === off || f === other));
  }
});

test("Live disarms a delayed proposal on mute, speech resumption or window change", async (t) => {
  const pending = Promise.withResolvers();
  const first = await setup(t, { request: () => pending.promise });
  const second = await setup(t, { request: () => pending.promise });
  for (const f of [first, second]) {
    f.input("点击左边按钮");
    f.end();
    f.delegate();
  }
  await delay(350);
  assert.equal(first.turn.resumeSpeech(), false);
  first.abort.abort();
  assert.equal(first.requests[0].signal.aborted, true);
  await second.turn.screen({ ...frame, focus: { ...focus, pid: 42 } });
  pending.resolve(response(call("desktop", home)));
  await delay(20);
  assert.equal(first.calls.length + second.calls.length, 0);
  assert.match(second.comments[0].content, /changed/);
});

test("A delegation before the transcript must pass the same timeline check, even on interruption", async (t) => {
  const now = await setup(t),
    previous = await setup(t),
    correction = await setup(t);
  now.delegate("current");
  previous.delegate("old", 250);
  for (const f of [now, previous, correction]) {
    f.input("关闭当前窗口");
    f.end();
  }
  assert.equal(correction.turn.resumeSpeech(), false);
  correction.delegate("late");
  await delay(255);
  assert.equal(now.calls.length, 1);
  assert.equal(previous.calls.length + correction.calls.length, 0);
  assert.equal(previous.tasks.length + correction.tasks.length, 0);
});

test("Live binds the original window before the transcript settles and aborts on late words", async (t) => {
  const changed = await setup(t);
  changed.input("关闭当前窗口");
  changed.end();
  changed.delegate();
  await changed.turn.screen({ ...frame, focus: { ...focus, windowId: 9 } });
  const gate = Promise.withResolvers();
  const resolving = await setup(t, { perform: () => gate.promise });
  resolving.input("关闭当前窗口");
  resolving.end();
  resolving.delegate();
  await delay(245);
  assert.equal(changed.calls.length, 0);
  assert.match(changed.comments[0].content, /changed/);
  const signal = resolving.calls[0][3];
  assert.equal(signal.aborted, false);
  resolving.input("这个操作怎么撤销？");
  assert.equal(signal.aborted, true);
  gate.resolve({ status: "denied" });
  assert.equal(resolving.comments.length, 0);
});

test("Speculation about an unverified or refused operation cannot play or appear as success", async (t) => {
  for (const status of ["denied", "dispatched"]) {
    const f = await setup(t, {
      perform: async () => ({ status, observation: { result: "unverified" } }),
    });
    const say = () => {
      f.emit("session.output_transcript.delta", {
        delta: "已经关了",
        start_ms: 1600,
        end_ms: 1800,
      });
      f.emit("session.output_audio.delta", { delta: sample.toString("base64") });
    };
    f.input("关闭当前窗口");
    f.end();
    f.delegate();
    say();
    await delay(245);
    say();
    assert.equal(f.playable.length, 0);
    assert.equal(f.done.length, 1);
    assert.equal(f.done[0][2], "");
  }
});

test("A failed visual lookup for guidance can never delegate or click", async (t) => {
  const f = await setup(t, { request: async () => ({ ok: false }) });
  f.input("请帮我找到删除按钮。");
  f.end();
  f.delegate();
  await delay(245);
  assert.equal(f.calls.length + f.tasks.length, 0);
  assert.ok(
    !JSON.parse(f.requests[0].body).tools.some((tool) =>
      ["desktop", "ask_agent"].includes(tool.name),
    ),
  );
});
