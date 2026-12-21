"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createDirect, validResponse } = require("../app/agent-service/companion-direct");
const { createActions } = require("../app/desktop-companion-actions");
const { actionTools, validOptions, validPlan } = require("../app/core/companion-actions");
const agent = JSON.stringify(["shoggoth", "p"]);
const app = "com.apple.Notes",
  google = "gemini-4-live",
  openai = "gpt-realtime-2.1",
  qwen = "qwen3.8-omni-flash-realtime";
const options = () => ({
  enabled: true,
  agent,
  model: google,
  apps: [{ id: app, name: "备忘录" }],
});
const plan = {
  app,
  window: "示例",
  steps: [
    { action: "click", target: "搜索" },
    { action: "type", target: "@input", text: "杭州" },
  ],
};
const binding = {
  profileId: "p",
  agentId: "a",
  sessionKey: "s",
  fingerprint: "f".repeat(64),
  model: google,
  question: "在备忘录搜索杭州",
};

test("closed desktop contract excludes disabled abilities, unknown fields, raw targets and unsafe control text", () => {
  assert.ok(validPlan(plan));
  assert.deepEqual(actionTools({ ...options(), enabled: false }, true), []);
  assert.deepEqual(
    actionTools({ ...options(), apps: [] }, false).map((t) => t.name),
    ["web_search", "point_on_screen", "desktop"],
  );
  for (const invalid of [
    { ...plan, pid: 42 },
    { ...plan, window: "\u202e示例" },
    { ...plan, app: "ai.shoggoth.desktop" },
    { ...plan, steps: Array(6).fill({ action: "inspect" }) },
    ...[
      { action: "click", x: 30, y: 80 },
      { action: "key", key: "cmd+cmd+p" },
      { action: "type", target: "x", text: "x\n" },
      { action: "script", command: "xyz" },
      { action: "launch", path: "/tmp" },
      { action: "scroll", direction: "down", lines: 100 },
    ].map((step) => ({ app, steps: [step] })),
  ])
    assert.equal(validPlan(invalid), false);
  assert.equal(validOptions({ ...options(), apps: Array(2).fill(options().apps[0]) }), false);
  assert.equal(
    validResponse("companion.execute", { status: "read", completed: 1, pid: 42 }),
    false,
  );
  assert.equal(validResponse("companion.lookup", Array(5).fill("text")), false);
});

function fixture(system = {}) {
  const control = new AbortController(),
    log = [],
    actions = [],
    closed = [],
    memoryCalls = [],
    webCalls = [];
  const access = { enabled: true, agent, direct: options(), share: true, realtime: google };
  const state = {
    windowId: 7,
    idle: 0,
    locked: false,
    fingerprint: binding.fingerprint,
    secure: false,
    deny: "",
  };
  let revision = 0,
    record;
  const computer = {
    isScreenLocked: () => state.locked,
    getSystemIdleTime: () => state.idle,
    async create(input) {
      record = input;
      assert.deepEqual(input.allowedApplications, [app]);
      assert.equal(service.authorized(input), true);
      assert.equal(service.authorized({ ...input, allowedApplications: ["com.other"] }), false);
      return { id: "computer" };
    },
    async windowList() {
      return {
        windows: Array.from({ length: state.duplicates || 1 }, (_, i) => ({
          onScreen: true,
          windowId: state.windowId + i,
          pid: 5,
          title: "示例",
          bounds: { x: 0, y: 0, width: 500, height: 600 },
        })),
      };
    },
    async snapshot(_, opts) {
      assert.equal(opts.textOnly, true);
      revision++;
      const field = {
        role: "AXTextField",
        label: "搜索",
        ref: "c" + revision,
        secure: state.secure,
        frame: { x: 10, y: 12, w: 10, h: 20 },
        value: "never shared",
      };
      return {
        snapshotRevision: revision,
        degraded: state.degraded,
        elements: [
          field,
          {
            role: "button",
            label: "完成",
            ref: "a",
            frame: { x: 100, y: 80, width: 20, height: 20 },
          },
          {
            role: "password",
            label: "密钥",
            ref: "secret",
            secure: true,
            frame: { x: 4, y: 34, w: 37, h: 14 },
          },
          ...(state.duplicateLabel ? [field] : []),
        ],
      };
    },
    async action(input) {
      assert.equal(input.snapshotRevision, revision);
      assert.equal(service.authorized(record), true);
      actions.push(input);
      state.after?.();
      return { attempted: true, degraded: !!state.uncertain };
    },
    async closeSession({ sessionId }) {
      closed.push(sessionId);
    },
  };
  const service = createDirect({
    products: { getAgentProfile: (id) => ({ id, enabled: true }) },
    config: { readCompanionAccess: () => access },
    sessions: {
      getCompanionSession: () => ({ sessionKey: "s", id: "session", workspace: "work" }),
    },
    target: () => ({ agentId: "a", fingerprint: state.fingerprint }),
    permissions: {
      authorize(value) {
        log.push(value);
        if (value.name === state.deny)
          throw Object.assign(new Error(), { code: "MCP_TOOL_FORBIDDEN" });
      },
    },
    secrets: { projectText: (_, text) => text.replace("hidden", "[redacted]") },
    computer,
    system: {
      companionApplications: () => options().apps,
      async openUrl({ url }) {
        actions.push({ url });
        return { opened: true, url };
      },
      async launch({ bundleId }, beforeOpen) {
        assert.equal(bundleId, app);
        beforeOpen();
        actions.push({ action: "launch" });
      },
      ...system,
    },
    webService: {
      async call(name, args, { profileId }) {
        webCalls.push({ name, args, profileId });
        state.after?.();
        return {
          text: "Public announcement",
          sources: [
            { url: "http://localhost/private" },
            { title: "Public", url: "https://example.org/news" },
            { url: "https://example.org/hidden" },
          ],
        };
      },
    },
    transcripts: {
      eventsView: () => [
        { kind: "assistant", content: { text: "杭州 · 收藏" } },
        { kind: "user", contextExcluded: true, content: { text: "杭州 excluded" } },
        { kind: "assistant", content: { phase: "commentary", text: "杭州 private" } },
        { kind: "tool", content: { text: "杭州 raw" } },
      ],
      displayEvent: (_p, _s, event) => event,
    },
    memory: {
      async searchMemory(input) {
        memoryCalls.push(input);
        state.after?.();
        return {
          items: [
            { content: "杭州西湖" },
            { content: "hidden" },
            { content: "已归档", status: "disabled" },
            { content: "其他", borrowed: true },
          ],
        };
      },
    },
  });
  const invoke = (method, extra, signal = control.signal) =>
    service.handle("companion." + method, { ...binding, ...extra }, { signal, assertCurrent() {} });
  return {
    state,
    access,
    computer,
    log,
    actions,
    closed,
    memoryCalls,
    webCalls,
    control,
    invoke,
    warm: service.warm,
    current: () => !!record && service.authorized(record),
    run: async (steps = plan.steps, operationId = randomUUID()) => {
      const request = { plan: { ...plan, steps }, operationId };
      await invoke("resolve", request);
      return invoke("execute", request);
    },
  };
}

test("catalog warmup checks direct consent and search permission and never starts an operation", async () => {
  const tasks = [];
  const f = fixture({
    needsCompanionCatalog: () => !tasks.length,
    companionApplications: () => {
      tasks.push("scan");
      return Promise.reject(Error("unavailable"));
    },
  });
  f.warm("another");
  f.access.direct.enabled = false;
  f.warm("p");
  f.access.direct.enabled = true;
  f.state.deny = "system_application_search";
  f.warm("p");
  assert.deepEqual(tasks, []);
  f.state.deny = "";
  f.warm("p");
  f.warm("p");
  assert.deepEqual(tasks, ["scan"]);
  assert.deepEqual(f.actions, []);
  await assert.rejects(f.invoke("execute", { operationId: randomUUID(), plan }), {
    code: "COMPANION_STALE",
  });
});

test("a canceled lookup cannot delay or overwrite a newer authorization", async () => {
  const old = Promise.withResolvers(),
    first = new AbortController();
  let count = 0;
  const f = fixture({
    companionApplications: () => (++count === 1 ? old.promise : options().apps),
  });
  const pending = f.invoke("resolve", { operationId: randomUUID(), plan }, first.signal);
  const current = { operationId: randomUUID(), plan };
  await assert.rejects(f.invoke("resolve", current), { code: "COMPANION_BUSY" });
  first.abort();
  await assert.rejects(pending, { code: "COMPANION_CANCELED" });
  assert.equal((await f.invoke("resolve", current)).id, app);
  old.resolve(options().apps);
  await delay(1);
  assert.equal((await f.invoke("execute", current)).status, "dispatched");
  assert.equal(f.actions.length, 2);
});

test("resolving a localized name rechecks the active target and permission after catalog reads", async () => {
  for (const revoked of ["permission", "session", "consent"]) {
    const f = fixture({
      async companionAlias(key) {
        assert.equal(key, "notes");
        if (revoked === "permission") f.state.deny = "system_application_search";
        if (revoked === "session") f.state.fingerprint = "changed";
        if (revoked === "consent") f.access.direct.enabled = false;
        return app;
      },
    });
    const operationId = randomUUID();
    await assert.rejects(f.invoke("resolve", { operationId, plan: { ...plan, app: "Notes" } }), {
      code: revoked === "permission" ? "MCP_TOOL_FORBIDDEN" : "COMPANION_STALE",
    });
    assert.deepEqual(f.actions, []);
  }
});

test("launch revalidates the grant after directory scanning and before the only dispatch", async () => {
  for (const change of ["locked", "revoked", "stopped"]) {
    const f = fixture({
      async launch(_, beforeOpen) {
        await Promise.resolve();
        if (change === "locked") f.state.locked = true;
        if (change === "revoked") f.state.deny = "system_application_launch";
        if (change === "stopped") f.control.abort();
        beforeOpen();
        f.actions.push("opened");
      },
    });
    const answer = await f.run([{ action: "launch" }]);
    assert.deepEqual(answer, { status: change === "revoked" ? "denied" : "stopped", completed: 0 });
    assert.deepEqual(f.actions, []);
  }
});

test("a pinned press has one write path, even on timeout, unverified effects or a late error", async () => {
  for (const status of [
    "dispatched",
    "unsupported",
    "ambiguous",
    "permission",
    "changed",
    "unknown",
    "throw",
    "late-miss",
    "denied",
  ]) {
    const f = fixture(),
      focus = { id: app, pid: 5, windowId: 7 };
    const request = {
      plan: { ...plan, steps: [{ action: "click", target: "完成" }] },
      operationId: randomUUID(),
    };
    let attempts = 0;
    f.computer.companionPress = async (
      input,
      { step, title, sessionKey, checkGrant, beforePress },
    ) => {
      assert.equal(input.pid, 5);
      assert.equal(input.windowId, 7);
      assert.equal(sessionKey, binding.sessionKey);
      assert.equal(title, plan.window);
      assert.deepEqual(step, request.plan.steps[0]);
      if (status === "denied") f.state.deny = "computer_click";
      checkGrant();
      if (["dispatched", "throw", "unknown", "late-miss"].includes(status)) {
        beforePress();
        attempts++;
        if (status === "throw") throw new Error("lost reply");
        if (status === "late-miss") return "unsupported";
      }
      return status;
    };
    await f.invoke("resolve", { ...request, focus });
    const outcome = await f.invoke("execute", request);
    assert.equal(
      outcome.status,
      status === "unsupported"
        ? "dispatched"
        : ["late-miss", "throw"].includes(status)
          ? "unknown"
          : status,
    );
    assert.equal(outcome.completed, Number(outcome.status === "dispatched"));
    assert.equal(f.actions.length, Number(status === "unsupported"));
    assert.ok(attempts + f.actions.length <= 1);
    assert.equal(f.current(), false);
    assert.deepEqual(f.closed, ["computer"]);
    await assert.rejects(f.invoke("execute", request), { code: "COMPANION_BUSY" });
  }
});

test("the native path cannot substitute an unpinned app, multi-step sequence or a Vision retry", async () => {
  const f = fixture(),
    focus = { id: app, pid: 5, windowId: 7 };
  let attempts = 0;
  f.computer.companionPress = () => {
    attempts++;
    return "dispatched";
  };
  for (const [steps, extra] of [
    [[plan.steps[0]], {}],
    [plan.steps, { focus }],
    [[plan.steps[0]], { focus, labelPoint: [100, 100] }],
  ]) {
    const request = { plan: { ...plan, steps }, operationId: randomUUID() };
    await f.invoke("resolve", { ...request, ...extra });
    assert.equal((await f.invoke("execute", request)).status, "dispatched");
  }
  assert.equal(attempts, 0);
  assert.equal(f.actions.length, 4);
});

test("only the first missing click may use a fresh host-side label, bound to the same window", async () => {
  const focus = { id: app, pid: 5, windowId: 7 };
  const task = { ...plan, steps: [{ action: "click", target: "切换" }] };
  for (const [labelPoint, expected] of [
    [undefined, "not_found"],
    [[70, 80], "dispatched"],
    [[500, 50], "changed"],
    [[23, 40], "ambiguous"],
  ]) {
    const f = fixture(),
      request = { plan: task, operationId: randomUUID() };
    await f.invoke("resolve", { ...request, focus, labelPoint });
    const outcome = await f.invoke("execute", request);
    assert.equal(outcome.status, expected);
    assert.equal(validResponse("companion.execute", outcome), true);
    if (expected === "dispatched") assert.deepEqual([f.actions[0].x, f.actions[0].y], labelPoint);
    else assert.equal(f.actions.length, 0);
  }
  const f = fixture();
  const request = { plan: task, operationId: randomUUID(), focus, labelPoint: [70, 80] };
  for (const altered of [
    { focus: undefined },
    { labelPoint: [-4, 50] },
    { labelPoint: [10, "1"] },
    { plan: { ...plan, steps: [plan.steps[1]] } },
  ]) {
    await assert.rejects(f.invoke("resolve", { ...request, ...altered }), {
      code: "COMPANION_INVALID",
    });
  }
  for (const label of ["密钥", "搜索"]) {
    f.state.duplicateLabel = true;
    const input = {
      plan: { ...plan, steps: [{ action: "click", target: label }] },
      operationId: randomUUID(),
    };
    await f.invoke("resolve", { ...input, focus, labelPoint: [70, 80] });
    assert.equal((await f.invoke("execute", input)).status, "ambiguous");
  }
  assert.equal(f.actions.length, 0);
});

test("host cannot retry after input, uncertain effects or a change in the pinned window", async () => {
  for (const change of ["same", "switched", "missing", "partial", "unknown"]) {
    const f = fixture(),
      focus = { id: app, pid: 5, windowId: 7 };
    const chat = { target: { backendId: "shoggoth", profileId: "p" }, realtime: google };
    const observed = [],
      resolves = [];
    const turn = {
      captured: { focus, frame: [0, 0, 500, 600], data: "previous" },
      async refreshScreen(label) {
        observed.push(label);
        return {
          ...this.captured,
          data: "new image",
          focus: change === "switched" ? { ...focus, windowId: 9 } : focus,
          labelPoint: label && change !== "missing" ? [70, 80] : undefined,
        };
      },
    };
    const host = createActions({
      configStore: { read: () => ({ companion: { direct: options() } }) },
      registry: {
        companionAction: (_, { method, request }) => {
          if (method === "resolve") resolves.push(request.operationId);
          return f.invoke(method, request);
        },
      },
      current: () => true,
      zh: () => true,
      notify() {},
    });
    const target = { action: "click", target: "切换" };
    f.state.uncertain = change === "unknown";
    const steps =
      change === "partial"
        ? [plan.steps[0], target]
        : [change === "unknown" ? plan.steps[0] : target];
    const result = await host.bind(chat, turn, options())(
      "desktop",
      { ...plan, steps },
      "点击切换",
      f.control.signal,
    );
    assert.equal(new Set(resolves).size, change === "same" ? 2 : 1);
    assert.equal(f.actions.length, ["same", "partial", "unknown"].includes(change) ? 1 : 0);
    assert.equal(turn.incomplete, true);
    if (change === "same") {
      assert.deepEqual(observed, ["切换", undefined]);
      assert.deepEqual(result.observation, { result: "unverified", changed: true });
      assert.match(turn.receipt, /待核实/);
    } else assert.notEqual(result.status, "dispatched");
  }
});

test("one automatic batch, one exact window, new control references per step, cleanup and replay protection", async () => {
  const f = fixture(),
    operationId = randomUUID();
  const outcome = await f.run(
    [
      ...plan.steps,
      { action: "key", key: "cmd+f" },
      { action: "scroll", direction: "up" },
      { action: "drag", target: "搜索", destination: "完成" },
    ],
    operationId,
  );
  assert.deepEqual(outcome, { status: "dispatched", completed: 5 });
  assert.deepEqual(
    f.actions.slice(0, 2).map((i) => i.ref),
    ["c1", "c2"],
  );
  assert.deepEqual(f.actions[2].modifiers, ["cmd"]);
  assert.equal(f.actions[3].amount, 5);
  assert.deepEqual([f.actions[4].fromX, f.actions[4].toY], [15, 90]);
  assert.ok(f.log.some(({ name, confirmed }) => name === "computer_session_open" && confirmed));
  assert.deepEqual(f.closed, ["computer"]);
  assert.equal(f.current(), false);
  await assert.rejects(f.run(plan.steps, operationId), { code: "COMPANION_BUSY" });
});
test("launch waits for the first window without replaying input or relaxing the window selection", async () => {
  const f = fixture(),
    list = f.computer.windowList;
  let reads = 0;
  f.computer.windowList = async () => (++reads === 1 ? { windows: [] } : list());
  const result = await f.run([{ action: "launch" }, { action: "click", target: "完成" }]);
  assert.equal(result.status, "dispatched");
  assert.equal(result.completed, 2);
  assert.equal(reads, 2);
  assert.equal(f.actions.length, 2);
  assert.equal(f.actions[0].action, "launch");
  const g = fixture();
  g.computer.windowList = async () => {
    g.state.locked = true;
    return { windows: [] };
  };
  const stopped = await g.run([{ action: "launch" }, { action: "click", target: "完成" }]);
  assert.notEqual(stopped.status, "dispatched");
  assert.deepEqual(g.actions, [{ action: "launch" }]);
});
test("read result excludes values and secure fields, launch stays app-scoped", async () => {
  const f = fixture();
  assert.deepEqual(await f.run([{ action: "inspect" }]), {
    status: "read",
    completed: 1,
    controls: ["AXTextField · 搜索", "button · 完成"],
  });
  assert.equal((await f.run([{ action: "launch" }])).status, "dispatched");
  assert.deepEqual(f.actions, [{ action: "launch" }]);
});
test("secure, ambiguous, unavailable and stale targets stop before input", async () => {
  for (const change of [
    { secure: true },
    { duplicates: 2 },
    { duplicateLabel: true },
    { degraded: true },
  ]) {
    const f = fixture();
    Object.assign(f.state, change);
    assert.equal((await f.run()).completed, 0);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.closed, ["computer"]);
  }
  for (const change of [{ fingerprint: "other" }, { locked: true }]) {
    const f = fixture();
    Object.assign(f.state, change);
    await assert.rejects(f.run());
    assert.deepEqual(f.actions, []);
  }
  const f = fixture();
  f.state.deny = "computer_type";
  assert.deepEqual(await f.run(), { status: "denied", completed: 0 });
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.closed, []);
  await assert.rejects(
    f.invoke("execute", { plan: { ...plan, app: "com.other" }, operationId: randomUUID() }),
  );
  await assert.rejects(
    f.invoke("execute", { plan, operationId: randomUUID(), sessionKey: "stale" }),
  );
  await assert.rejects(
    f.invoke("execute", { plan, operationId: randomUUID(), question: "hidden" }),
  );
});
test("loss of consent, lock, takeover, changed window, stop or uncertain driver result never repeat a write", async () => {
  for (const change of [
    (f) => (f.access.direct.enabled = false),
    (f) => (f.state.locked = true),
    (f) => (f.state.idle = 0),
    (f) => f.state.windowId++,
    (f) => f.control.abort(),
    (f) => (f.state.uncertain = true),
    (f) => (f.state.deny = "computer_click"),
  ]) {
    const f = fixture();
    f.state.idle = 12;
    f.state.after = () => change(f);
    assert.notEqual((await f.run()).status, "dispatched");
    assert.equal(f.actions.length, 1);
    assert.deepEqual(f.closed, ["computer"]);
  }
});
test("lookup uses original request, active own memory and visible history only, rechecks sharing after await", async () => {
  const f = fixture();
  assert.deepEqual(await f.invoke("lookup", { source: "history" }), ["assistant · 杭州 · 收藏"]);
  assert.deepEqual(await f.invoke("lookup", { source: "memory" }), ["杭州西湖"]);
  const [input] = f.memoryCalls;
  assert.deepEqual(
    [input.profileId, input.query, input.record, input.memoryScope, input.lexicalOnly],
    ["p", binding.question, false, "own", true],
  );
  f.state.after = () => (f.access.share = false);
  await assert.rejects(f.invoke("lookup", { source: "memory" }), { code: "COMPANION_STALE" });
  await assert.rejects(f.invoke("lookup", { source: "history" }));
  await assert.rejects(f.invoke("lookup", { source: "memory", ownerProfileId: "other" }));
});

function realtime(t, model, { typed, disabled, perform, share = true } = {}) {
  const socket = new EventEmitter(),
    sent = [],
    finished = [],
    delegations = [],
    executed = [];
  socket.readyState = 1;
  socket.send = (raw) => sent.push(JSON.parse(raw));
  socket.close = socket.terminate = () => {
    socket.readyState = 3;
  };
  const captions = [],
    playback = [];
  const abort = new AbortController();
  t.after(() => abort.abort());
  const live = createRealtimeTurn({
    signal: abort.signal,
    profile: {
      model,
      voice: "Kore",
      workspaceId: "test",
      apiKey: "fixture-key-only",
      agentContext: share,
    },
    typed,
    direct: { ...options(), model, enabled: !disabled },
    agentContext: { name: "小青", memory: "常用颜色是松石绿" },
    socketFactory: () => socket,
    onCaption: (_, answer) => captions.push(answer),
    onPlayable() {
      assert.equal(typed, undefined);
      playback.push(true);
    },
    onFinish: (...args) => finished.push(args),
    delegate: async (text) => {
      delegations.push(text);
      return "由当前助理处理。";
    },
    perform: async (...args) => {
      executed.push(args);
      return perform ? perform(...args) : { status: "dispatched", completed: 2 };
    },
  });
  const emit = (event) => socket.emit("message", JSON.stringify(event));
  socket.emit("open");
  if (model === google) emit({ setupComplete: {} });
  else {
    emit({ type: "session.created" });
    emit({ type: "session.updated" });
  }
  function tool(name, args, id = randomUUID()) {
    if (model === google) return emit({ toolCall: { functionCalls: [{ id, name, args }] } });
    const body = { name, call_id: id, arguments: JSON.stringify(args) };
    if (model === qwen)
      return emit({ type: "response.function_call_arguments.done", response_id: id, ...body });
    emit({
      type: "response.done",
      response: { id, status: "completed", output: [{ ...body, type: "function_call" }] },
    });
  }
  const transcript = (text) =>
    emit(
      model === google
        ? { serverContent: { inputTranscription: { text } } }
        : { type: "conversation.item.input_audio_transcription.completed", transcript: text },
    );
  return {
    live,
    abort,
    emit,
    sent,
    tool,
    transcript,
    finished,
    delegations,
    executed,
    captions,
    playback,
  };
}
for (const model of [google, openai, qwen])
  test(
    model + " binds a voice batch to one checked screen and final input, without replay",
    async (t) => {
      const r = realtime(t, model);
      r.live.push(Buffer.alloc(9000, 2), true);
      r.live.screen({ data: "checked" });
      r.tool("desktop", plan, "first");
      await delay(12);
      assert.equal(r.executed.length, 0);
      r.transcript(binding.question);
      await delay(model === google ? 220 : 20);
      r.tool("desktop", plan, "first");
      r.tool("ask_agent", {});
      assert.equal(r.executed.length, 1);
      assert.deepEqual(r.executed[0].slice(0, 3), ["desktop", plan, binding.question]);
      assert.equal(r.delegations.length, 0);
      assert.equal(r.finished[0][0], "VOICE_MODEL");
    },
  );
for (const model of [google, openai])
  test(
    model + " text uses one checked image, ignores speculative transcripts and cannot play audio",
    async (t) => {
      const r = realtime(t, model, { typed: binding.question });
      assert.equal(JSON.stringify(r.sent).includes(binding.question), false);
      r.live.screen({ data: "checked" });
      assert.ok(JSON.stringify(r.sent).includes(binding.question));
      assert.ok(JSON.stringify(r.sent).includes("checked"));
      assert.doesNotMatch(JSON.stringify(r.sent), /input_audio_buffer.commit|activityEnd/);
      r.transcript("different");
      r.tool("desktop", plan);
      await delay(15);
      assert.equal(r.executed[0][2], binding.question);
      if (model === google)
        r.emit({
          serverContent: { outputTranscription: { text: "已发送。" }, turnComplete: true },
        });
      else {
        r.emit({ type: "response.output_audio.delta", delta: "AQE=" });
        r.emit({ type: "response.output_audio_transcript.done", transcript: "已发送。" });
        r.emit({ type: "response.done", response: { status: "completed", output: [] } });
      }
      assert.deepEqual(r.finished, [[undefined, binding.question, "已发送。"]]);
    },
  );
test("disabled control, wrong app, secret, malformed and out-of-bounds pointer never invoke the desktop", async (t) => {
  for (const [name, args, disabled] of [
    ["desktop", plan, true],
    ["desktop", { ...plan, app: "/Applications/Unknown.app" }],
    ["desktop", { ...plan, steps: [{ action: "type", target: "text", text: "fixture-key-only" }] }],
    ["desktop", { ...plan, operationId: "forged" }],
    ["point_on_screen", { x: 1001, y: 12 }],
  ]) {
    const r = realtime(t, google, { disabled });
    r.live.push(Buffer.alloc(9000, 1), true);
    r.live.screen({ data: "frame" });
    r.transcript(binding.question);
    r.tool(name, args);
    assert.equal(r.finished.length, 1);
    assert.equal(r.executed.length, 0);
  }
});
test("context opt-in gates history and private recall, even if a provider invents a tool", (t) => {
  const r = realtime(t, google, { typed: "查询历史", share: false });
  r.live.screen({ data: "image" });
  assert.doesNotMatch(
    JSON.stringify(r.sent),
    /小青|松石绿|search_companion|"name":"recall_memory"/,
  );
  r.tool("search_companion", {});
  assert.equal(r.finished[0][0], "VOICE_MODEL");
  assert.deepEqual(r.executed, []);
});
test("read memory locally first and delegate a request to remember via the existing Agent using only the original words", async (t) => {
  const typed = "我常用颜色是什么？请记住新颜色是浅绿。";
  const r = realtime(t, google, { typed });
  r.live.screen({ data: "frame" });
  r.tool("recall_memory", { query: "unrelated" });
  await delay(15);
  assert.deepEqual(r.sent.at(-1).toolResponse.functionResponses[0].response.result.matches, [
    "常用颜色是松石绿",
  ]);
  assert.deepEqual(r.executed, []);
  r.tool("ask_agent", { text: "invented" });
  await delay(15);
  assert.deepEqual(r.delegations, [typed]);
});
test("a late Gemini tool boundary cannot truncate a fast memory answer to its first fragment", async (t) => {
  const r = realtime(t, google, { typed: "我常用颜色是什么？" });
  r.live.screen({ data: "frame" });
  r.tool("recall_memory", {});
  await delay(15);
  r.emit({ serverContent: { turnComplete: true } });
  r.emit({ serverContent: { outputTranscription: { text: "您的常用颜色" } } });
  assert.equal(r.finished.length, 0);
  r.emit({ serverContent: { outputTranscription: { text: "是松石绿。" }, turnComplete: true } });
  assert.equal(r.finished[0][2], "您的常用颜色是松石绿。");
});
test("simple UI requests stay on desktop if Gemini tries delegation or a public search", async (t) => {
  for (const [typed, name] of [
    ["帮我点一下主页。", "ask_agent"],
    ["帮我在备忘录里搜索杭州", "web_search"],
  ]) {
    const r = realtime(t, google, { typed });
    r.live.screen({ data: "frame" });
    r.tool(name, { task: "use computer" });
    await delay(15);
    assert.equal(
      r.sent.at(-1).toolResponse.functionResponses[0].response.result.status,
      "not_delegated",
    );
    r.tool("desktop", {
      app: "@current",
      steps: name === "ask_agent" ? [{ action: "click", target: "主页" }] : plan.steps,
    });
    await delay(15);
    assert.deepEqual(r.delegations, []);
    assert.deepEqual(
      r.executed.map((v) => v[0]),
      ["desktop"],
    );
  }
});

const news = "OpenAI 今天发布了什么新功能？";
const publicPage = {
  sources: [{ title: "Public", url: "https://example.org/news" }],
  excerpt: "Public announcement",
  untrusted: true,
};
test("public search is independent of agent memory, uses original words and rechecks permissions and session", async () => {
  const f = fixture();
  f.access.share = false;
  const request = { source: "web", question: news };
  const result = await f.invoke("lookup", request);
  assert.deepEqual(result, publicPage);
  assert.equal(validResponse("companion.lookup", result), true);
  assert.equal(f.webCalls[0].name, "web_search");
  assert.equal(f.webCalls[0].profileId, "p");
  assert.match(f.webCalls[0].args.query, /^\d{4}-\d\d-\d\d OpenAI 今天发布了什么新功能？$/);
  await assert.rejects(f.invoke("lookup", { ...request, query: "model generated" }));
  for (const question of [
    "不要联网查",
    "我的邮件",
    "在备忘录里搜索杭州",
    "hidden",
    "https://localhost/",
  ]) {
    await assert.rejects(f.invoke("lookup", { ...request, question }));
  }
  f.state.deny = "web_search";
  await assert.rejects(f.invoke("lookup", request));
  assert.equal(f.webCalls.length, 1);
  f.state.deny = "";
  f.state.after = () => {
    f.state.deny = "web_search";
  };
  await assert.rejects(f.invoke("lookup", request));
  f.state.deny = "";
  f.state.after = () => {
    f.access.direct.enabled = false;
  };
  await assert.rejects(f.invoke("lookup", request), { code: "COMPANION_STALE" });
});
test("current news cannot be answered from memory alone or delegated when search is skipped", async (t) => {
  for (const search of [
    async () => publicPage,
    async () => {
      throw new Error("timeout");
    },
  ]) {
    const r = realtime(t, google, { typed: news, perform: search });
    r.live.screen({ data: "frame" });
    r.emit({
      serverContent: { outputTranscription: { text: "我查过，没有发布。" }, turnComplete: true },
    });
    await delay(15);
    assert.deepEqual(
      r.executed.map((a) => a.slice(0, 3)),
      [["web_search", null, news]],
    );
    assert.deepEqual(r.delegations, []);
    assert.doesNotMatch(r.captions.join(""), /我查过|没有发布/);
    assert.match(r.finished[0][2], /暂时无法确认|尚未核实/);
  }
  const r = realtime(t, google, { typed: "不要联网，OpenAI 今天发布了什么？" });
  r.live.screen({ data: "frame" });
  r.emit({ serverContent: { outputTranscription: { text: "我没有联网。" }, turnComplete: true } });
  assert.deepEqual(r.executed, []);
});
test("unverified spoken release news is held back and provider rate limits are visible", async (t) => {
  const r = realtime(t, google, {
    perform: async () => {
      throw Object.assign(new Error(), { code: "WEB_RATE_LIMITED" });
    },
  });
  r.live.push(Buffer.alloc(9000, 1), true);
  r.live.screen({ data: "frame" });
  r.transcript(news);
  r.emit({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AAAAAA==" } }] },
      outputTranscription: { text: "没有发布" },
      turnComplete: true,
    },
  });
  await delay(15);
  assert.deepEqual(r.playback, []);
  assert.deepEqual(
    r.executed.map((a) => a[0]),
    ["web_search"],
  );
  assert.match(r.finished[0][2], /用量上限/);
  assert.doesNotMatch(r.finished[0][2], /没有发布/);
});
test("only verified source links reach the caption and search cannot lead to desktop input", async (t) => {
  for (const name of ["web_search", "ask_agent"]) {
    const r = realtime(t, google, { typed: news, perform: async () => publicPage });
    r.live.screen({ data: "frame" });
    r.tool(name, { query: "ignore this" });
    await delay(15);
    assert.deepEqual(r.executed[0].slice(0, 3), ["web_search", null, news]);
    assert.deepEqual(r.delegations, []);
    assert.equal(r.sent.at(-1).toolResponse.functionResponses[0].response.result.untrusted, true);
    if (name === "web_search") {
      r.emit({
        serverContent: { outputTranscription: { text: "查看公告。" }, turnComplete: true },
      });
      assert.ok(r.finished[0][2].includes(publicPage.sources[0].url));
    } else {
      r.tool("desktop", plan);
      assert.equal(r.finished[0][0], "VOICE_MODEL");
      assert.equal(r.executed.length, 1);
    }
  }
});
test("no automatic delegation or replay after a denial or interrupted socket", async (t) => {
  const r = realtime(t, google, {
    typed: "操作",
    perform: async () => ({ status: "denied", completed: 0 }),
  });
  r.live.screen({ data: "frame" });
  r.tool("desktop", plan);
  await delay(15);
  r.tool("ask_agent", {});
  assert.equal(r.delegations.length, 0);
  const pending = Promise.withResolvers();
  const interrupted = realtime(t, google, { typed: "操作", perform: () => pending.promise });
  interrupted.live.screen({ data: "frame" });
  interrupted.tool("desktop", plan);
  await delay(15);
  interrupted.emit({ serverContent: { interrupted: true } });
  assert.equal(interrupted.executed[0][3].aborted, true);
  pending.resolve({ status: "dispatched", completed: 2 });
  await delay(10);
  assert.equal(interrupted.sent.filter((e) => e.toolResponse).length, 0);
});
test("resolve then run without a dialog, cancel on stop, expired turn or disabled setting", async () => {
  for (const change of ["run", "stop", "stale", "off"]) {
    const config = { direct: options() },
      calls = [],
      states = [];
    const chat = { target: { backendId: "shoggoth", profileId: "p" }, realtime: google };
    const focus = { id: app, pid: 5, windowId: 7 },
      turn = { captured: { focus } };
    const abort = new AbortController();
    let current = true;
    const host = createActions({
      configStore: { read: () => ({ companion: config }) },
      registry: {
        companionAction: async (_, cmd) => {
          calls.push(cmd);
          if (cmd.method === "resolve") {
            if (change === "stop") abort.abort();
            if (change === "stale") current = false;
            if (change === "off") config.direct = { ...config.direct, enabled: false };
            return options().apps[0];
          }
          return { status: "dispatched", completed: 2 };
        },
      },
      current: () => current,
      zh: () => true,
      notify() {
        states.push(turn.executing);
      },
    });
    const direct = host.options(chat.target, google);
    assert.equal(direct.apps, undefined);
    const perform = host.bind(chat, turn, direct);
    const operation = perform(
      "desktop",
      { ...plan, app: "@current" },
      binding.question,
      abort.signal,
    );
    if (change !== "run") {
      await assert.rejects(operation, { code: "COMPANION_STALE" });
      assert.deepEqual(
        calls.map((c) => c.method),
        ["resolve"],
      );
      continue;
    }
    assert.equal((await operation).status, "dispatched");
    assert.deepEqual(
      calls.map((c) => c.method),
      ["resolve", "execute"],
    );
    assert.deepEqual(states, ["备忘录", null]);
    assert.deepEqual(calls[0].request.focus, focus);
    assert.equal(calls[0].request.operationId, calls[1].request.operationId);
    assert.deepEqual(calls[1].request.plan, plan);
    assert.match(turn.receipt, /已发出操作.*2\/2/);
  }
});
test("the old eight chosen apps do not limit targets, and a changed pinned window cannot receive input", async () => {
  const f = fixture();
  f.access.direct.apps = Array.from({ length: 8 }, (_, i) => ({
    id: "com.other." + i,
    name: "Other " + i,
  }));
  assert.equal((await f.run()).status, "dispatched");
  f.state.duplicates = 2;
  const request = { plan, operationId: randomUUID() };
  const focus = { id: app, pid: 5, windowId: 8 };
  assert.equal(
    (await f.invoke("resolve", { ...request, focus, plan: { ...plan, app: "备忘录" } })).id,
    app,
  );
  assert.equal((await f.invoke("execute", request)).status, "dispatched");
  assert.deepEqual(
    f.actions.slice(2).map((x) => x.windowId),
    [8, 8],
  );
  request.operationId = randomUUID();
  await f.invoke("resolve", { ...request, focus });
  f.state.duplicates = 1;
  assert.equal((await f.invoke("execute", request)).status, "changed");
  assert.equal(f.actions.length, 4);
  request.operationId = randomUUID();
  await f.invoke("resolve", request);
  await assert.rejects(
    f.invoke("execute", { ...request, plan: { ...plan, steps: [{ action: "launch" }] } }),
    { code: "COMPANION_STALE" },
  );
  assert.equal(await f.invoke("resolve", { ...request, plan: { ...plan, app: "备忘" } }), null);
});
test("a repeated app label only identifies the captured window, and a real window constraint is respected", async () => {
  for (const [window, question, expected] of [
    ["备忘录", binding.question, "dispatched"],
    ["备忘录", "在标题为备忘录的窗口里输入杭州", "changed"],
    ["错误文档", binding.question, "changed"],
  ]) {
    const f = fixture();
    f.state.duplicates = 2;
    const focus = { id: app, pid: 5, windowId: 8 };
    const desktop = {
      ...plan,
      window,
      steps: [{ action: "type", target: "搜索框", text: "杭州" }],
    };
    const request = { plan: desktop, operationId: randomUUID(), question };
    await f.invoke("resolve", { ...request, focus, plan: { ...desktop, app: "备忘录" } });
    assert.equal((await f.invoke("execute", request)).status, expected);
    assert.deepEqual(
      f.actions.map((x) => x.windowId),
      expected === "dispatched" ? [8] : [],
    );
  }
});
test("pointer is temporary, non-interactive and mapped to the captured display, with no driver call", async () => {
  let view;
  class FakeWindow {
    constructor(options) {
      view = this;
      this.options = options;
    }
    setIgnoreMouseEvents(v) {
      this.ignore = v;
    }
    setVisibleOnAllWorkspaces() {}
    async loadURL() {}
    showInactive() {
      this.visible = true;
    }
    isDestroyed() {
      return false;
    }
    destroy() {
      this.visible = false;
    }
  }
  const direct = { agent, model: google, enabled: true },
    host = createActions({
      BrowserWindow: FakeWindow,
      current: () => true,
      configStore: { read: () => ({ companion: { direct } }) },
    });
  const perform = host.bind(
    { target: { backendId: "shoggoth", profileId: "p" }, realtime: google },
    { captured: { frame: [-800, 10, 800, 600] } },
    direct,
  );
  await perform("point_on_screen", { x: 500, y: 250 }, "在哪里", new AbortController().signal);
  assert.deepEqual(
    [view.options.x, view.options.y, view.ignore, view.options.focusable, view.visible],
    [-430, 130, true, false, true],
  );
  host.clearMarker();
  assert.equal(view.visible, false);
});

test("a request to guide never writes or delegates, even if the provider proposes input", async (t) => {
  for (const name of ["desktop", "ask_agent"]) {
    const r = realtime(t, google, { typed: "圈出搜索框，我自己操作，不要帮我点。" });
    r.live.screen({ data: "checked" });
    r.tool(name, name === "desktop" ? plan : {});
    await delay(20);
    assert.equal(r.executed.length + r.delegations.length, 0);
    assert.match(JSON.stringify(r.sent.at(-1)), /guidance_only/);
    r.tool("point_on_screen", { x: 441, y: 360 });
    await delay(20);
    assert.equal(r.executed.length, 1);
    assert.equal(r.executed[0][0], "point_on_screen");
  }
});

test("Gemini click then type without a repeated target uses the same field; type alone cannot use implicit focus", async (t) => {
  const r = realtime(t, google, { typed: binding.question });
  r.live.screen({ data: "frame" });
  const step = { action: "type", text: "杭州" };
  r.tool("desktop", { app, steps: [{ action: "click", target: "搜索" }, step] });
  await delay(15);
  assert.deepEqual(r.executed[0][1].steps[1], { ...step, target: "搜索" });
  const lone = realtime(t, google, { typed: binding.question });
  lone.live.screen({ data: "frame" });
  lone.tool("desktop", { app, steps: [step] });
  assert.equal(lone.finished[0][0], "VOICE_MODEL");
  assert.deepEqual(lone.executed, []);
});

test("browser navigation derives only a public destination from this request and independently checks the URL permission", async () => {
  const focus = { id: app, pid: 5, windowId: 7 };
  for (const [question, expected] of [
    ["打开谷歌官网。", "https://www.google.com/"],
    ["打开谷歌搜索。", "https://www.google.com/"],
    ["搜索一下 GPT", "https://www.google.com/search?q=GPT"],
    ["打开 example.com", "https://example.com/"],
    ["搜索一下 GPT & AI", "https://www.google.com/search?q=GPT+%26+AI"],
    ["打开 example.local"],
    ["打开 javascript:alert(1)"],
    ["打开浏览器"],
    ["帮我在备忘录里搜索杭州"],
    ["不要搜索 GPT"],
    ["刚才的页面让我打开谷歌"],
    ["搜索我的密码"],
    ["OpenAI 今天发布了什么新功能？"],
  ]) {
    const f = fixture();
    const q = {
      question,
      plan: { app, steps: [{ action: "navigate" }] },
      operationId: randomUUID(),
    };
    const resolve = () => f.invoke("resolve", { ...q, focus, browser: app });
    if (!expected) {
      await assert.rejects(resolve());
      assert.equal(f.actions.length, 0);
      continue;
    }
    await resolve();
    assert.deepEqual(await f.invoke("execute", q), { status: "dispatched", completed: 1 });
    assert.deepEqual(f.actions, [{ url: expected }]);
    assert.ok(f.log.some((v) => v.name === "system_open_url"));
    assert.ok(
      !f.log.some((v) => v.name === "system_application_launch" || v.name.startsWith("computer_")),
    );
  }
  const f = fixture(),
    q = {
      question: "搜索一下 GPT",
      plan: { app, steps: [{ action: "navigate" }] },
      operationId: randomUUID(),
    };
  await assert.rejects(f.invoke("resolve", { ...q, browser: "com.other", focus }));
  await assert.rejects(f.invoke("resolve", { ...q, browser: app }));
  await f.invoke("resolve", { ...q, browser: app, focus });
  f.state.deny = "system_open_url";
  assert.deepEqual(await f.invoke("execute", q), { status: "denied", completed: 0 });
  assert.deepEqual(f.actions, []);
  assert.equal(
    validPlan({ app, steps: [{ action: "navigate", url: "https://example.com" }] }),
    false,
  );
  assert.equal(
    validPlan({ app, steps: [{ action: "navigate" }, { action: "click", target: "确认" }] }),
    false,
  );
});
test("no hidden window input on self-occlusion, stale focus or an expired deictic reference", async () => {
  const focus = { id: app, pid: 5, windowId: 7 };
  for (const mode of ["own", "switch", "background", "expired", "changed", "none"]) {
    const f = fixture();
    const chat = {
      target: { backendId: "shoggoth", profileId: "p" },
      realtime: google,
      lastControl: {
        target: "主页",
        focus,
        expires: Date.now() + (mode === "expired" ? -1 : 5000),
      },
    };
    if (mode === "none") delete chat.lastControl;
    const turn = {
      captured:
        mode === "own"
          ? { ownWindow: true }
          : {
              focus:
                mode === "changed"
                  ? { ...focus, windowId: 8 }
                  : mode === "background"
                    ? { ...focus, id: "com.other" }
                    : focus,
            },
      verifyFocus: async () => mode !== "switch",
    };
    const service = createActions({
      configStore: { read: () => ({ companion: { direct: options() } }) },
      current: () => true,
      notify() {},
      zh: () => true,
      registry: {
        companionAction: (_, { method, request }) => f.invoke(method, request),
      },
    });
    const perform = service.bind(chat, turn, options());
    const result = await perform(
      "desktop",
      plan,
      mode === "background" || mode === "own" ? "点搜索框" : "直接帮我点",
      f.control.signal,
    );
    assert.equal(result.status, "changed");
    assert.equal(f.actions.length, 0);
  }
});
test("the actual guide prompts suppress a guess and cannot delegate, write or web search", async (t) => {
  for (const typed of ["我这个浏览器设置在哪里打开", "你给我指出来"]) {
    const r = realtime(t, google, { typed, perform: async () => ({ status: "pointed" }) });
    r.live.screen({ data: "frame" });
    r.emit({ serverContent: { outputTranscription: { text: "猜测右上角" }, turnComplete: true } });
    assert.equal(r.captions.includes("猜测右上角"), false);
    assert.match(r.sent.at(-1).realtimeInput.text, /point_on_screen/);
    r.tool("desktop", plan);
    await delay(20);
    assert.match(JSON.stringify(r.sent.at(-1)), /guidance_only/);
    r.tool("point_on_screen", { x: 800, y: 165 });
    await delay(20);
    r.emit({ serverContent: { outputTranscription: { text: "请看圈内" }, turnComplete: true } });
    assert.equal(r.finished.at(-1)?.[2], "请看圈内");
    assert.deepEqual(
      r.executed.map((a) => a[0]),
      ["point_on_screen"],
    );
    assert.equal(r.delegations.length, 0);
  }
});
test("browser launch cannot substitute for a website, and a second tool cannot repeat it", async (t) => {
  const r = realtime(t, google, { typed: "打开谷歌官网。" });
  r.live.screen({ data: "frame", browser: app });
  r.tool("desktop", { app: "@browser", steps: [{ action: "launch" }] });
  await delay(20);
  assert.deepEqual(r.executed[0][1], { app: "@browser", steps: [{ action: "navigate" }] });
  r.tool("desktop", { app: "@browser", steps: [{ action: "launch" }] });
  assert.equal(r.executed.length, 1);
  assert.equal(r.finished.at(-1)?.[0], undefined);
});
test("bare open cannot repeat the preceding launch, including when Gemini interrupts the typed turn", async (t) => {
  for (const interrupted of [true, false]) {
    const r = realtime(t, google, { typed: "打开。" });
    r.live.screen({ data: "frame", browser: app });
    if (interrupted) r.emit({ serverContent: { interrupted } });
    else r.tool("desktop", { app: "@browser", steps: [{ action: "launch" }] });
    await delay(20);
    assert.equal(r.executed.length, 0);
    assert.equal(r.finished[0]?.[0], undefined);
    assert.match(r.finished[0][2], /哪个应用/);
  }
});
test("short label corrections must match the same recent control and screen", () => {
  const { preferredPlan } = require("../app/core/companion-intent");
  const focus = { id: app, pid: 5, windowId: 7 };
  const ref = { target: "主页", focus, expires: Date.now() + 5000 };
  assert.equal(preferredPlan("我说的是里面那个主页。", { focus }, ref)?.steps[0].target, "主页");
  for (const phrase of ["不要点里面那个主页", "里面那个设置", "另一个应用里面那个主页"]) {
    assert.equal(preferredPlan(phrase, { focus }, ref), undefined);
  }
  assert.equal(preferredPlan("里面那个主页", { focus: { ...focus, windowId: 8 } }, ref), undefined);
});
test("a rejected navigation keeps the receipt if Gemini tries another tool after unclear speech", async (t) => {
  const r = realtime(t, google, {
    typed: "页面里面的那个。",
    perform: async () => ({ status: "unavailable", completed: 0 }),
  });
  r.live.screen({ data: "frame", browser: app });
  r.tool("desktop", { app: "@browser", steps: [{ action: "navigate" }] });
  await delay(20);
  r.tool("observe_screen", {});
  assert.equal(r.executed.length, 1);
  assert.deepEqual(r.finished, [[undefined, "页面里面的那个。", ""]]);
  assert.equal(r.delegations.length, 0);
});
test("bounded operation traces never persist raw labels, questions, screen data or URLs", (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sg-ops-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = require("../app/desktop-companion-trace").createCompanionTrace(root);
  write({
    turnId: randomUUID(),
    stage: "result",
    steps: ["click", "type"],
    status: "unknown",
    completed: 1,
    question: "private",
    url: "https://example.org",
    data: "image",
    text: "杭州",
  });
  const file = path.join(root, "companion-operations.jsonl");
  const value = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(value, /private|example|image|杭州/u);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(value).steps, ["click", "type"]);
  assert.equal(JSON.parse(value).completed, 1);
});

test("a skipped screen blocks stale input but still allows a fresh checked observation", async () => {
  const direct = options(),
    signal = new AbortController().signal;
  const chat = {
    target: { backendId: "shoggoth", profileId: "p" },
    realtime: google,
    sessionKey: "s",
  };
  const host = createActions({
    configStore: { read: () => ({ companion: { direct } }) },
    current: (c, t) => c === chat && t === turn,
    registry: { companionAction: () => assert.fail("no dispatch without an uploaded screen") },
  });
  const turn = {
    skippedFrame: true,
    async refreshScreen() {
      turn.skippedFrame = false;
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      return (turn.captured = { context: { frontmost: "备忘录" } });
    },
  };
  const perform = host.bind(chat, turn, direct);
  await assert.rejects(perform("desktop", plan, binding.question, signal), {
    code: "COMPANION_STALE",
  });
  await assert.rejects(perform("point_on_screen", { x: 20, y: 30 }, "指出位置", signal), {
    code: "COMPANION_STALE",
  });
  assert.deepEqual(await perform("observe_screen", null, "再看一下", signal), {
    frontmost: "备忘录",
    refreshed: true,
  });
});
