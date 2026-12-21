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

function resumableFixture(t) {
  const session = createGeminiSession({ interval: 1 });
  const sockets = [],
    events = [],
    frames = [],
    finished = [],
    actions = [];
  const start = (extra = {}) => {
    const ctrl = new AbortController();
    t.after(() => ctrl.abort());
    const live = createRealtimeTurn({
      profile: { ...profile, model: "gemini-live-1" },
      direct: { ...direct, model: "gemini-live-1" },
      history: [{ role: "user", text: "earlier history" }],
      agentContext: context,
      signal: ctrl.signal,
      session,
      microphone: true,
      onCaption() {},
      onPlayable() {},
      onFinish: (code) => finished.push(code),
      onFrame: (f) => frames.push(f),
      onDiagnostic: (...args) => events.push(args),
      perform: async (...args) => {
        actions.push(args);
        return { status: "dispatched" };
      },
      socketFactory: () => {
        const ws = socket();
        sockets.push(ws);
        return ws;
      },
      ...extra,
    });
    const ws = sockets.at(-1);
    return { ...live, ws, stop: () => ctrl.abort() };
  };
  t.after(session.close);
  return { session, start, sockets, finished, events, frames, actions };
}
function checkpoint(ws, newHandle = "opaque-test-only") {
  ws.receive({ sessionResumptionUpdate: { resumable: !!newHandle, newHandle } });
}
function acceptSetup(ws) {
  ws.emit("open");
  ws.receive({ setupComplete: {} });
}
function disconnect(ws, code, reason = "") {
  ws.readyState = 3;
  ws.emit("close", code, Buffer.from(reason));
}

test("Live 1 resumes a clean checkpoint once, with no duplicated history, speech, screen, or tool calls", async (t) => {
  const f = resumableFixture(t);
  const withContext = {
    agentContext: {
      ...context,
      history: [{ role: "user", text: "old spoken command", voiceId: "a" }],
    },
  };
  const first = f.start(withContext);
  acceptSetup(first.ws);
  assert.match(JSON.stringify(first.ws.sent[0]), /old spoken command/);
  assert.deepEqual(first.ws.sent[0].setup.sessionResumption, {});
  assert.ok(first.ws.sent.some((e) => e.clientContent));
  await first.screen(image("old"));
  checkpoint(first.ws);
  disconnect(first.ws, 1006);
  assert.deepEqual(f.finished, ["VOICE_NETWORK"]);
  const second = f.start(withContext);
  acceptSetup(second.ws);
  assert.doesNotMatch(JSON.stringify(second.ws.sent), /old spoken command|earlier history/);
  const setup = second.ws.sent[0].setup;
  assert.deepEqual(setup.sessionResumption, { handle: "opaque-test-only" });
  assert.equal(setup.historyConfig, undefined);
  assert.equal(second.ws.sent.length, 1);
  assert.doesNotMatch(JSON.stringify(f.events), /opaque-test-only|test-private-value/);
  assert.ok(f.events.some(([stage, status]) => stage === "handshake" && status === "resumed"));
  assert.deepEqual(f.actions, []);
  assert.deepEqual(photos(second.ws), []);
  await second.screen(image("new"));
  assert.deepEqual(photos(second.ws), ["new"]);
});

test("dirty, revoked, expired or cross-scope credentials never resume an old request", async (t) => {
  for (const reason of ["interrupted", "revoked", "persona", "task", "muted", "rejected"]) {
    const f = resumableFixture(t);
    const first = f.start();
    acceptSetup(first.ws);
    checkpoint(first.ws);
    if (reason === "interrupted") {
      await first.screen(image("test"));
      first.push(Buffer.alloc(10000), true);
      checkpoint(first.ws, "not-final");
    }
    if (reason === "revoked") checkpoint(first.ws, "");
    disconnect(first.ws, 1006);
    if (reason === "muted") f.session.close();
    if (reason === "rejected") {
      const rejected = f.start();
      rejected.ws.emit("open");
      assert.equal(rejected.ws.sent[0].setup.sessionResumption.handle, "opaque-test-only");
      disconnect(rejected.ws, 1008, "handle not valid");
      assert.equal(f.finished.at(-1), "VOICE_RESUME");
    }
    const fresh = f.start(
      reason === "persona"
        ? { agentContext: { ...context, identity: "Different" } }
        : reason === "task"
          ? { background: true }
          : {},
    );
    acceptSetup(fresh.ws);
    assert.deepEqual(fresh.ws.sent[0].setup.sessionResumption, {}, reason);
    assert.equal(fresh.ws.sent.filter((e) => e.clientContent).length, 1);
    assert.ok(!fresh.ws.sent.some((e) => e.realtimeInput));
    assert.deepEqual(f.actions, []);
  }
});

test("GoAway preconnects without sending setup until the current utterance has settled", async (t) => {
  const f = resumableFixture(t);
  const first = f.start({ onRotate: () => assert.fail("speech in progress") });
  acceptSetup(first.ws);
  await first.screen(image("old"));
  first.push(Buffer.alloc(9500), true);
  first.ws.receive({ goAway: { timeLeft: "30s" } });
  first.ws.receive({ goAway: { timeLeft: "25s" } });
  assert.equal(f.sockets.length, 2);
  const spare = f.sockets[1];
  spare.emit("open");
  assert.deepEqual(spare.sent, []);
  first.ws.receive({
    serverContent: {
      inputTranscription: { text: "你好" },
      outputTranscription: { text: "你好呀" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQE=" } }] },
    },
  });
  checkpoint(first.ws, "safe-after-turn");
  first.ws.receive({ serverContent: { turnComplete: true } });
  assert.equal(first.ws.readyState, 3);
  assert.deepEqual(f.finished, [undefined]);
  const next = f.start();
  await delay(0);
  assert.equal(next.ws, spare);
  assert.equal(spare.sent.length, 1);
  assert.deepEqual(spare.sent[0].setup.sessionResumption, { handle: "safe-after-turn" });
  assert.deepEqual(photos(spare), []);
  assert.equal(f.sockets.length, 2);
});

test("GoAway rotates before idle speech, and stop discards the standby socket", async (t) => {
  const f = resumableFixture(t);
  let rotations = 0;
  const first = f.start({
    onRotate() {
      rotations++;
    },
  });
  acceptSetup(first.ws);
  first.ws.receive({ goAway: { timeLeft: "10s" } });
  await delay(0);
  assert.equal(rotations, 1);
  first.stop();
  f.session.close();
  assert.equal(f.sockets.length, 2);
  assert.ok(f.sockets.every((ws) => ws.readyState === 3));
});

test("a congested Gemini connection throttles images while continuing to transmit voice, and recovers", async (t) => {
  const f = resumableFixture(t);
  const turn = f.start();
  acceptSetup(turn.ws);
  await turn.screen(image("initial"));
  turn.ws.bufferedAmount = 800 * 1024;
  await turn.screen(image("discard"));
  await turn.screen(image("discard2"));
  assert.equal(f.session.interval, 4);
  assert.equal(f.frames.at(-1), null);
  turn.push(Buffer.alloc(10000), false);
  assert.ok(turn.ws.sent.some((e) => e.realtimeInput?.audio));
  assert.deepEqual(photos(turn.ws), ["initial"]);
  turn.ws.bufferedAmount = 0;
  await turn.screen(image("latest"));
  await turn.screen(image("latest2"));
  assert.deepEqual(photos(turn.ws), ["initial", "latest", "latest2"]);
  assert.equal(f.session.interval, 1);
  assert.deepEqual(f.finished, []);
  assert.deepEqual(f.actions, []);
});

test("disconnects, timeouts, authentication and throttling keep distinct, sanitized diagnostics", (t) => {
  const { retryDelay } = require("../app/desktop-companion-connection");
  assert.deepEqual(
    Array.from({ length: 6 }, (_, n) => retryDelay("VOICE_SERVICE", n)),
    [300, 900, 2100, 4500, 9000, undefined],
  );
  for (const reason of [
    "VOICE_AUTH",
    "VOICE_RATE",
    "VOICE_POLICY",
    "VOICE_TLS",
    "VOICE_MODEL",
    "VOICE_STOPPED",
  ]) {
    assert.equal(retryDelay(reason, 0), undefined);
  }
  for (const [code, reason, expected] of [
    [1000, "", "VOICE_ENDED"],
    [1006, "", "VOICE_NETWORK"],
    [1007, "", "VOICE_MODEL"],
    [1008, "Session closed due to client inactivity.", "VOICE_IDLE"],
    [1008, "permission denied", "VOICE_AUTH"],
    [1011, "RESOURCE_EXHAUSTED", "VOICE_RATE"],
    [1011, "", "VOICE_SERVICE"],
  ]) {
    const f = resumableFixture(t);
    const { ws } = f.start();
    acceptSetup(ws);
    disconnect(ws, code, reason + " secret-fixture");
    assert.deepEqual(f.finished, [expected]);
    assert.equal(f.events.at(-1)[2].protocolCode, code);
    assert.doesNotMatch(JSON.stringify(f.events), /secret-fixture/);
  }
  for (const [code, expected] of [
    ["ENOTFOUND", "VOICE_DNS"],
    ["CERT_HAS_EXPIRED", "VOICE_TLS"],
    ["ETIMEDOUT", "VOICE_TIMEOUT"],
    ["ECONNRESET", "VOICE_NETWORK"],
  ]) {
    const f = resumableFixture(t);
    f.start().ws.emit("error", { code, message: "hidden" });
    assert.deepEqual(f.finished, [expected]);
    assert.doesNotMatch(JSON.stringify(f.events), /hidden/);
  }
});

test("a checkpoint predating a tool response is discarded and no obsolete action is replayed", async (t) => {
  const f = resumableFixture(t);
  const first = f.start();
  acceptSetup(first.ws);
  await first.screen(image("notes"));
  first.push(Buffer.alloc(9000), true);
  first.ws.receive({
    serverContent: { inputTranscription: { text: "请点击收藏", finished: true } },
  });
  checkpoint(first.ws, "before-action");
  first.ws.receive({
    toolCall: {
      functionCalls: [
        {
          id: "old-action",
          name: "desktop",
          args: { app: "@current", steps: [{ action: "click", target: "收藏" }] },
        },
      ],
    },
  });
  await delay(240);
  assert.equal(f.actions.length, 1);
  assert.ok(first.ws.sent.some((x) => x.toolResponse));
  first.ws.receive({
    serverContent: {
      outputTranscription: { text: "已发出" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQE=" } }] },
      turnComplete: true,
    },
  });
  assert.deepEqual(f.finished, [undefined]);
  disconnect(first.ws, 1006);
  const next = f.start();
  acceptSetup(next.ws);
  assert.deepEqual(next.ws.sent[0].setup.sessionResumption, {});
  assert.equal(f.actions.length, 1);
});

test("an unsent screen blocks desktop and delegation for the turn without shutting down voice", async (t) => {
  for (const name of ["desktop", "ask_agent"]) {
    const f = resumableFixture(t);
    const live = f.start({ delegate: () => assert.fail("stale screen delegated") });
    acceptSetup(live.ws);
    live.ws.bufferedAmount = 500000;
    await live.screen(image("new"));
    live.push(Buffer.alloc(9000), true);
    live.ws.receive({
      serverContent: { inputTranscription: { text: "请点收藏", finished: true } },
    });
    live.ws.receive({
      toolCall: {
        functionCalls: [
          {
            id: "dropped",
            name,
            args:
              name === "desktop"
                ? { app: "@current", steps: [{ action: "click", target: "收藏" }] }
                : {},
          },
        ],
      },
    });
    await delay(215);
    assert.deepEqual(f.finished, [undefined]);
    assert.deepEqual(f.actions, []);
  }
});

test("injected transport errors never escape as diagnostic metadata", (t) => {
  for (const code of ["opaque-test-only", { reason: "opaque-test-only" }]) {
    const f = resumableFixture(t);
    const live = f.start();
    live.ws.receive({ error: { code } });
    assert.deepEqual(f.finished, ["VOICE_MODEL"]);
    assert.doesNotMatch(JSON.stringify(f.events), /opaque-test-only/);
  }
  const f = resumableFixture(t);
  f.start().ws.emit("unexpected-response", {}, { statusCode: 402, resume() {} });
  assert.deepEqual(f.finished, ["VOICE_BALANCE"]);
});
