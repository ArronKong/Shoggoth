"use strict";
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const {
  createGeminiSession,
  describeScreen,
  sessionKey,
} = require("../app/desktop-companion-gemini");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");

function socket() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;
  ws.send = (text) => ws.sent.push(JSON.parse(text));
  ws.receive = (event) => ws.emit("message", Buffer.from(JSON.stringify(event)));
  ws.close = ws.terminate = () => {
    ws.readyState = 3;
    ws.emit("close");
  };
  return ws;
}
const photos = (ws) => ws.sent.flatMap((e) => e.realtimeInput?.video?.data ?? []);
const profile = {
  model: "gemini-4-live",
  apiKey: "test-private-value",
  voice: "Puck",
  agentContext: true,
};
const direct = { agent: '["shoggoth","p"]', enabled: true, model: profile.model };
const context = { name: "晴", identity: "助理晴", user: "说中文", memory: "偏好松石绿" };
const image = (app, data = app) => ({
  windows: [{ app, title: "测试" }],
  frame: [0, 0, 820, 420],
  data,
});

test("a session is scoped to the persona, memory, profile, voice and sharing consent", () => {
  const key = sessionKey(profile, direct, context);
  assert.equal(
    key,
    sessionKey(profile, direct, { ...context, history: [{ role: "user", text: "new" }] }),
  );
  for (const field of ["identity", "soul", "name", "memory", "user", "tasks"])
    assert.notEqual(key, sessionKey(profile, direct, { ...context, [field]: "changed" }));
  for (const field of ["voice", "apiKey", "expression", "agentContext"])
    assert.notEqual(key, sessionKey({ ...profile, [field]: "changed" }, direct, context));
  assert.notEqual(key, sessionKey(profile, { ...direct, agent: "another" }, context));
  assert.equal(key.includes(profile.apiKey), false);
});

test("visible window descriptions exclude private titles, paths and local identifiers", () => {
  const windows = [
    { app: "备忘录", title: "城市清单", pid: 42, id: "com.apple.Notes" },
    ...["test-private-value", "a@example.org", "/private/a", "a\u202eb", "A\nB"].map((title) => ({
      app: "浏览器",
      title,
    })),
  ];
  const description = describeScreen({ windows }, profile.apiKey);
  assert.equal(description.frontmost, "备忘录");
  assert.deepEqual(description.visible[0], { app: "备忘录", title: "城市清单" });
  for (const row of description.visible.slice(1)) assert.deepEqual(row, { app: "浏览器" });
  assert.equal(describeScreen({ windows: [{ app: "/unknown" }, windows[0]] }).frontmost, undefined);
});

test("newest checked frame wins, duplicate frames are silent, closing drops unsent frames", async (t) => {
  const pool = createGeminiSession({ interval: 50 });
  t.after(pool.close);
  const { socket: ws } = pool.acquire("scope", socket);
  const initial = pool.update(image("notes"));
  assert.equal(ws.sent.length, 0);
  pool.ready(ws);
  assert.ok(await initial);
  assert.ok(await pool.update(image("notes")));
  const older = pool.update(image("older"));
  const latest = pool.update(image("latest"));
  assert.ok((await older) && (await latest));
  assert.deepEqual(photos(ws), ["notes", "latest"]);
  const dropped = pool.update(image("private"));
  pool.release(ws, true);
  assert.equal(await dropped, false);
  assert.equal(await pool.update(image("late")), false);
  assert.equal(pool.acquire("scope", socket).socket, ws);
  await delay(65);
  assert.deepEqual(photos(ws), ["notes", "latest"]);
  const replacement = pool.acquire("new-scope", socket);
  assert.equal(ws.readyState, 3);
  assert.notEqual(replacement.socket, ws);
  assert.equal(replacement.reused, false);
});

test("idle expiry, late calls, goAway, backpressure and a closed socket require a fresh handshake", async (t) => {
  const pool = createGeminiSession({ idleMs: 25 });
  t.after(pool.close);
  for (const reason of ["goAway", "idle", "late", "network", "congested"]) {
    const { socket: ws, reused } = pool.acquire("one", socket);
    assert.equal(reused, false);
    pool.ready(ws);
    if (reason === "goAway") ws.receive({ goAway: { timeLeft: "1s" } });
    if (reason === "congested") {
      ws.bufferedAmount = 4 * 1024 * 1024;
      assert.equal(await pool.update(image("drop")), false);
    }
    pool.release(ws, true);
    if (reason === "late") ws.receive({ toolCall: { functionCalls: [{}] } });
    if (reason === "network") ws.close();
    if (reason === "idle") await delay(45);
    assert.equal(pool.connected, false);
  }
});

test("screen changes stream ahead of speech and two independent utterances use one Gemini setup", async (t) => {
  const session = createGeminiSession({ interval: 0 });
  t.after(session.close);
  const sockets = [],
    performed = [],
    finishes = [];
  const open = (typed) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const live = createRealtimeTurn({
      profile,
      direct,
      agentContext: context,
      session,
      typed,
      signal: abort.signal,
      socketFactory: () => {
        const ws = socket();
        sockets.push(ws);
        return ws;
      },
      onCaption() {},
      onPlayable() {},
      onFinish: (...args) => finishes.push(args),
      perform: async (name) => {
        performed.push(name);
        return { frontmost: "浏览器" };
      },
      delegate: () => assert.fail("Unexpected delegation"),
    });
    return { ...live, stop: () => abort.abort() };
  };
  const first = open();
  const [ws] = sockets;
  ws.emit("open");
  ws.receive({ setupComplete: {} });
  await first.screen(image("备忘录"));
  await first.screen(image("浏览器"));
  assert.deepEqual(photos(ws), ["备忘录", "浏览器"]);
  assert.equal(
    ws.sent.some((e) => e.realtimeInput?.audio || e.realtimeInput?.text),
    false,
  );
  first.push(Buffer.alloc(8200), true);
  assert.match(ws.sent.at(-2).realtimeInput.text, /浏览器/);
  assert.ok(ws.sent.at(-1).realtimeInput.activityEnd);
  ws.receive({
    serverContent: {
      inputTranscription: { text: "我在看什么" },
      outputTranscription: { text: "浏览器" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQE=" } }] },
      turnComplete: true,
    },
  });
  assert.deepEqual(finishes, [[undefined, "我在看什么", "浏览器"]]);
  assert.equal(ws.listenerCount("message"), 1);
  const second = open("再看一眼");
  await second.screen(image("浏览器"));
  assert.equal(sockets.length, 1);
  assert.equal(ws.sent.filter((e) => e.setup).length, 1);
  const toolCall = { functionCalls: [{ name: "observe_screen", id: "read", args: {} }] };
  ws.receive({ toolCall });
  await delay(30);
  assert.deepEqual(performed, ["observe_screen"]);
  assert.equal(
    ws.sent.at(-1).toolResponse.functionResponses[0].response.result.frontmost,
    "浏览器",
  );
  ws.receive({
    serverContent: { outputTranscription: { text: "还在浏览器" }, turnComplete: true },
  });
  assert.deepEqual(finishes[1], [undefined, "再看一眼", "还在浏览器"]);
  const third = open("输入杭州");
  await third.screen(image("备忘录"));
  third.stop();
  assert.equal(ws.readyState, 3);
  ws.receive({ toolCall });
  const fourth = open();
  assert.equal(sockets.length, 2);
  sockets[1].emit("open");
  sockets[1].receive({ setupComplete: {} });
  assert.equal(sockets[1].sent.length, 1);
  assert.deepEqual(performed, ["observe_screen"]);
  fourth.stop();
});

test("Gemini speech overlapping a marker response cannot enter the next utterance", async (t) => {
  const session = createGeminiSession({ interval: 0 });
  t.after(session.close);
  const sockets = [],
    markers = [],
    finishes = [],
    phases = [];
  const open = (typed) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    return createRealtimeTurn({
      profile,
      direct,
      agentContext: context,
      session,
      typed,
      signal: abort.signal,
      socketFactory: () => {
        const ws = socket();
        sockets.push(ws);
        return ws;
      },
      onCaption() {},
      onPlayable() {},
      onFinish: (...args) => finishes.push(args),
      onDiagnostic: (_, status) => phases.push(status),
      perform: async (name) => {
        markers.push(name);
        return { status: "pointed" };
      },
      delegate: () => assert.fail("Unexpected delegation"),
    });
  };
  const first = open("设置在哪里打开？");
  const [old] = sockets;
  old.emit("open");
  old.receive({ setupComplete: {} });
  await first.screen(image("浏览器"));
  old.receive({ serverContent: { outputTranscription: { text: "稍等" } } });
  old.receive({
    toolCall: {
      functionCalls: [{ name: "point_on_screen", id: "pointer", args: { x: 50, y: 20 } }],
    },
  });
  await delay(30);
  assert.deepEqual(markers, ["point_on_screen"]);
  assert.ok(phases.includes("overlapping_output"));
  old.receive({ serverContent: { outputTranscription: { text: "看圈内" }, turnComplete: true } });
  assert.equal(old.readyState, 3);
  const second = open();
  assert.equal(sockets.length, 2);
  const next = sockets[1];
  next.emit("open");
  next.receive({ setupComplete: {} });
  await second.screen(image("浏览器"));
  second.push(Buffer.alloc(8200));
  const audio = { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQE=" } }] };
  old.receive({ serverContent: { modelTurn: audio, outputTranscription: { text: "上一条" } } });
  old.receive({ toolCall: { functionCalls: [{ name: "desktop", id: "late", args: {} }] } });
  second.push(Buffer.alloc(3200), true);
  next.receive({
    serverContent: {
      inputTranscription: { text: "我看到了" },
      outputTranscription: { text: "好的" },
      modelTurn: audio,
      turnComplete: true,
    },
  });
  assert.deepEqual(finishes, [
    [undefined, "设置在哪里打开？", "看圈内"],
    [undefined, "我看到了", "好的"],
  ]);
  assert.deepEqual(markers, ["point_on_screen"]);
});
