"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const { runtimeProbe } = require("./fixtures/memory-runtime-probe.cjs");
const {
  MemoryInsights,
  direct,
  plain,
  selectable,
} = require("../app/agent-service/shoggoth-memory/memory-insights.cjs");
const { suggestions } = require("../app/agent-service/shoggoth-memory/preference-evidence.cjs");
const settings = {
  features: { quickCapture: true, preferences: true },
  memorySearch: { rememberAcrossConversations: true },
};
const { agentWorkspaceRoot, managedChatWorkspace } = require("../app/agent-service/chat-workspace");
const quote = "这个官网我更喜欢大留白。";
const model = () => ({ text: '{"selected":[0]}' });
async function enter(f, text = quote, session) {
  if (!session) {
    session = f.session();
    const id = crypto.randomUUID();
    f.service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
    f.service.chatSessionStore.completeBinding(session.sessionKey, id, crypto.randomUUID());
  }
  const input = f.turn(text, session);
  await f.finish(input);
  return input;
}
// The foreground may finish its write after the idle reader has captured a
// proof. Exercise that boundary without relying on a particular event loop.
function afterQuickRead(engine, change) {
  const read = engine.review.withReviewReadView.bind(engine.review);
  let reads = 0;
  engine.review.withReviewReadView = async (...args) => {
    const snapshot = await read(...args);
    if (snapshot?.rows && snapshot.proof) await change(++reads);
    return snapshot;
  };
  return () => reads;
}
test("quick selection refreshes a stale preflight once, with one reservation and one generation", async (t) => {
  const f = await fixture(t, { ...settings, sharedUserProfile: true }),
    engine = f.owner.insights;
  const source = await enter(f);
  const reads = afterQuickRead(engine, async (n) => {
    if (n === 1) f.noise(source.session);
  });
  let calls = 0;
  engine.review.generate = async ({ assertCurrent }) => {
    calls++;
    assertCurrent();
    return model();
  };
  assert.equal(await engine.process(A), 1);
  assert.equal(reads(), 2);
  assert.equal(calls, 1);
  assert.equal(engine.db(A).prepare("SELECT count(*) n FROM insight_calls").get().n, 1);
  assert.equal(await engine.process(A), 0);
  assert.equal(calls, 1);
});
test("a concurrent shared save is read back before quick selection and consumes no slot", async (t) => {
  const f = await fixture(t, { ...settings, sharedUserProfile: true }),
    engine = f.owner.insights;
  await enter(f);
  const reads = afterQuickRead(engine, async (n) => {
    if (n === 1)
      await f.owner.propose({
        profileId: f.B,
        scope: "user",
        classification: "explicit",
        content: quote,
        sourceRefs: ["user-edit:" + crypto.randomUUID()],
      });
  });
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  assert.equal(await engine.process(A), 0);
  assert.equal(reads(), 2);
  assert.equal(calls, 0);
  assert.equal(engine.db(A).prepare("SELECT count(*) n FROM insight_calls").get().n, 0);
  assert.equal(
    engine.db(A).prepare("SELECT count(*) n FROM insight_input WHERE op IS NULL").get().n,
    0,
  );
});
test("refresh cannot select the original quote after the source session disables capture", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const source = await enter(f);
  const reads = afterQuickRead(engine, async (n) => {
    if (n !== 1) return;
    const scope = f.owner.activeMemoryCommands.scope(source.run.sourceId);
    const store = scope.api.runtime.state.openKeyedStore({
      namespace: "session-toggles",
      maxEntries: 10_000,
    });
    await store.register(scope.key, {
      sessionKey: scope.canonical,
      disabled: true,
      updatedAt: f.now(),
    });
    assert.equal(scope.observe().value.disabled, true);
  });
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  assert.equal(await engine.process(A), 0);
  assert.equal(reads(), 2);
  assert.equal(calls, 0);
  assert.equal(
    engine.db(A).prepare("SELECT count(*) n FROM insight_input WHERE selected=1").get().n,
    0,
  );
});
test("preflight rechecks the day limit before reserving a refreshed batch", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const source = await enter(f),
    db = engine.db(A);
  const reads = afterQuickRead(engine, (n) => {
    if (n !== 1) return;
    f.noise(source.session);
    const day = f.owner.sessionCapture.day(A, f.now()).day;
    for (let i = 0; i < 4; i++)
      db.prepare("INSERT INTO insight_calls VALUES(?,?,?,?)").run(
        crypto.randomUUID(),
        day,
        f.now(),
        "reserved",
      );
  });
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  assert.equal(await engine.process(A), 0);
  assert.equal(reads(), 1);
  assert.equal(calls, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM insight_calls").get().n, 4);
  assert.equal(db.prepare("SELECT op FROM insight_input").get().op, "daily-limit");
});
test("continued revision churn fails closed before reservation, late changes discard without a second request", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const source = await enter(f);
  const reads = afterQuickRead(engine, (n) => {
    if (n <= 2) f.noise(source.session);
  });
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    f.noise(source.session);
    return model();
  };
  await assert.rejects(engine.process(A), { code: "MEMORY_REVISION_CONFLICT" });
  assert.equal(reads(), 2);
  assert.equal(calls, 0);
  assert.equal(
    engine.db(A).prepare("SELECT count(*) n FROM insight_input WHERE op IS NULL").get().n,
    1,
  );
  assert.equal(await engine.process(A), 0);
  assert.equal(await engine.process(A), 0);
  assert.equal(calls, 1);
  assert.deepEqual(
    engine
      .db(A)
      .prepare("SELECT result FROM insight_calls")
      .all()
      .map((x) => x.result),
    ["discarded"],
  );
});
test("default private turns, idle merging, restart, scoped injection, expiry", async (t) => {
  const { send, runtimePool } = runtimeProbe();
  const f = await fixture(t, { runtimePool }),
    engine = f.owner.insights;
  assert.deepEqual(engine.options(A), { quick: true, preferences: true, cross: true });
  let calls = 0;
  engine.review.generate = async ({ prompt, assertCurrent }) => {
    assertCurrent();
    calls++;
    assert.ok(prompt.includes(quote));
    return model();
  };
  const first = await enter(f);
  for (let i = 0; i < 4; ++i) await enter(f, "继续讨论网页设计", first.session);
  engine.completed(first.run, "completed");
  const db = engine.db(A);
  assert.equal(db.prepare("SELECT count(*) n FROM insight_input").get().n, 5);
  const before = await f.owner.sessionCapture.progress(A, first.session.id);
  assert.equal(await engine.process(A), 1);
  assert.equal(calls, 1);
  assert.deepEqual(await f.owner.sessionCapture.progress(A, first.session.id), before);
  const reboot = new MemoryInsights(f.owner, engine.review);
  assert.equal(await reboot.process(A), 0);
  const recent = (q = "继续官网") => reboot.recent(A, f.workspace, "next", q);
  assert.match(recent().content, /大留白/u);
  assert.equal(recent("后台表格"), null);
  assert.equal(reboot.recent(A, f.workspace + "-other", "next", "继续官网"), null);
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const { context } = await send(f, "继续官网页面的设计");
  assert.match(context, /TEMPORARY QUOTE[\s\S]*大留白/u);
  f.config.memory.search.rememberAcrossConversations = false;
  assert.equal(recent(), null);
  f.config.agents = {
    entries: { [A]: { memory: { search: { rememberAcrossConversations: true } } } },
  };
  assert.match(recent().content, /大留白/u);
  f.config.agents.entries[A].memory.quickCapture = false;
  assert.equal(recent(), null);
  f.config.agents.entries[A].memory.quickCapture = true;
  f.advance(DAY + 1);
  assert.equal(recent(), null);
});
test("saved opt-outs stay independent and local-only profiles never call the extraction model", async (t) => {
  const f = await fixture(t, { features: { quickCapture: false, preferences: false } });
  const engine = f.owner.insights,
    overrides = f.config.agents.entries[A].memory;
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  assert.deepEqual(engine.options(A), { quick: false, preferences: false, cross: true });
  assert.deepEqual(engine.options(f.B), { quick: true, preferences: true, cross: true });
  await enter(f);
  assert.equal(engine.timers.has(A), false);
  assert.equal(engine.db(A).prepare("SELECT count(*) n FROM insight_input").get().n, 0);
  assert.deepEqual(await engine.list({ profileId: A }), { enabled: false, items: [] });
  delete overrides.preferences;
  await enter(f);
  assert.equal(engine.options(A).preferences, true);
  assert.equal(engine.timers.has(A), true, "local preferences do not depend on extraction");
  delete overrides.quickCapture;
  f.config.memory.textModel = { source: "local" };
  await enter(f);
  assert.equal(engine.options(A).quick, false);
  assert.equal(await engine.process(A), 0);
  assert.equal(calls, 0);
  overrides.textModel = { source: "agent-default" };
  overrides.preferences = false;
  overrides.search = { rememberAcrossConversations: false };
  assert.deepEqual(engine.options(A), { quick: true, preferences: false, cross: false });
  overrides.search = { enabled: false, rememberAcrossConversations: true };
  assert.equal(engine.options(A).cross, false);
  await enter(f);
  assert.equal(await engine.process(A), 1);
  assert.equal(calls, 1);
  assert.equal(engine.recent(A, f.workspace, "next", "继续官网"), null);
});
test("expired evidence never creates a preference", async (t) => {
  const f = await fixture(t, { daysAgo: 100 }),
    engine = f.owner.insights;
  const list = async () => (await engine.list({ profileId: A })).items;
  const revision = f.owner.store.getRevision(A);
  await enter(f);
  await enter(f);
  f.advance(DAY);
  await enter(f);
  const [item] = await list();
  assert.equal(item.count, 3);
  f.advance(89 * DAY);
  assert.equal(await engine.nightly(A, new AbortController().signal), 0);
  assert.deepEqual(await list(), []);
  assert.equal(engine.db(A).prepare("SELECT count(*) n FROM preference_decisions").get().n, 0);
  assert.equal(f.owner.store.getRevision(A), revision);
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
});
test("idle auto-save uses the original quote and workspace, deduplicates, and forgets with its sources", async (t) => {
  const f = await fixture(t),
    engine = f.owner.insights;
  const stored = () => f.owner.store.list(A, { status: "active" });
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  const first = await enter(f),
    second = await enter(f);
  assert.equal(await engine.process(A), 1);
  assert.deepEqual(stored(), []);
  f.advance(DAY);
  const third = await enter(f);
  const night = () => engine.nightly(A, new AbortController().signal);
  await Promise.all([engine.process(A), night()]);
  assert.equal(calls, 1, "a durable preference needs no further extraction");
  assert.equal(stored().length, 1);
  const [item] = stored();
  assert.equal(item.content, quote);
  assert.equal(item.scope, "workspace");
  assert.ok(f.owner.visible(item, { workspace: f.workspace }));
  assert.equal(f.owner.visible(item, { workspace: f.workspace + "-other" }), false);
  assert.equal(
    item.sourceRefs.some((r) => r.startsWith("user-edit:")),
    false,
  );
  for (const source of [first, second, third]) {
    assert.ok(item.sourceRefs.includes(source.event.id));
    assert.ok(item.sourceRefs.includes(source.run.id));
  }
  assert.equal(
    f.owner.provenance.explain({ profileId: A, id: item.id, viewer: "user" }).evidence.quote,
    quote,
  );
  assert.deepEqual((await engine.list({ profileId: A })).items, []);
  assert.equal(await night(), 0);
  assert.equal(
    engine
      .db(A)
      .prepare("SELECT count(*) n FROM preference_decisions WHERE action='automatic'")
      .get().n,
    1,
  );
  await enter(f);
  await engine.process(A);
  assert.equal(stored().length, 1);
  await f.owner.forgetSession(A, second.session.id);
  assert.equal(await night(), 0);
  assert.deepEqual(stored(), []);
});
test("a new chat can use an auto-saved preference after temporary quotes expire", async (t) => {
  const { send, runtimePool } = runtimeProbe();
  const f = await fixture(t, { runtimePool, memorySearch: { sources: ["memory"] } });
  const first = await enter(f);
  await enter(f);
  f.advance(DAY);
  await enter(f);
  await f.owner.insights.process(A);
  f.advance(DAY + 1);
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const ask = async () => {
    await f.owner.host(A).searchIndex.sync();
    return send(f, "我的官网首页排版有什么偏好？只根据已有记录回答。");
  };
  const { context } = await ask();
  assert.match(context, /这个官网我更喜欢大留白/u);
  assert.doesNotMatch(context, /TEMPORARY QUOTE/u);
  await f.owner.forgetSession(A, first.session.id);
  assert.doesNotMatch((await ask()).context, /大留白/u);
});
test("restart and nightly recovery save repeated local preferences without model access or UI decisions", async (t) => {
  const f = await fixture(t, { features: { textModel: { source: "local" } } }),
    engine = f.owner.insights;
  for (const text of [quote, "周报我喜欢先看结论。"]) {
    await enter(f, text);
    await enter(f, text);
    f.advance(DAY);
    await enter(f, text);
  }
  await engine.close();
  const reboot = new MemoryInsights(f.owner, engine.review);
  try {
    reboot.reconcile();
    assert.ok(reboot.timers.has(A));
    assert.equal(await reboot.nightly(A, new AbortController().signal), 2);
    await reboot.process(A);
    assert.equal(f.owner.store.list(A, { status: "active" }).length, 2);
    assert.equal(reboot.db(A).prepare("SELECT count(*) n FROM insight_calls").get().n, 0);
  } finally {
    await reboot.close();
  }
});
test("conflicting, incomplete and explicitly disabled preferences stay out of long-term memory", async (t) => {
  const f = await fixture(t, { features: { quickCapture: false } }),
    engine = f.owner.insights;
  const a = await enter(f);
  await enter(f, quote, a.session);
  f.advance(DAY);
  await enter(f, quote, a.session);
  await engine.process(A);
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
  await enter(f);
  await enter(f, "这个官网我不喜欢大留白。");
  await engine.process(A);
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
  const other = "周报我喜欢先看结论。";
  await enter(f, other);
  await enter(f, other);
  f.advance(DAY);
  await enter(f, other);
  f.config.agents.entries[A].memory.preferences = false;
  engine.reconcile();
  await engine.process(A);
  f.config.agents.entries[A].memory.preferences = true;
  assert.equal(await engine.nightly(A, new AbortController().signal), 0);
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
});
test("an automatic write rechecks sources at the write gateway", async (t) => {
  const f = await fixture(t, { features: { quickCapture: false } }),
    engine = f.owner.insights;
  const first = await enter(f);
  await enter(f);
  f.advance(DAY);
  await enter(f);
  const propose = f.owner.propose.bind(f.owner);
  let checked = false;
  f.owner.propose = async (input) => {
    assert.equal(input.classification, "inferred");
    checked = true;
    await f.owner.forgetSession(A, first.session.id);
    return propose(input);
  };
  await engine.process(A);
  assert.equal(checked, true);
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
  assert.equal(engine.db(A).prepare("SELECT count(*) n FROM preference_decisions").get().n, 0);
});
test("suggestions reuse a visible alias only until it becomes ambiguous or is removed", async (t) => {
  const f = await fixture(t, settings);
  const list = async () => (await f.owner.insights.list({ profileId: A })).items;
  await enter(f, "灵感便签我喜欢大留白。");
  await enter(f, "小灵我偏好大留白。");
  f.advance(DAY);
  await enter(f, "小灵我喜欢大留白。");
  assert.deepEqual(await list(), []);
  const first = await f.saveUser("灵感便签又叫小灵。");
  const item = (await list())[0];
  assert.equal(item.count, 3);
  const other = await f.saveUser("另一个产品又叫小灵。");
  assert.deepEqual(await list(), []);
  const drop = (row) =>
    f.owner.delete({
      profileId: A,
      id: row.id,
      reason: "forgotten",
      operationId: crypto.randomUUID(),
    });
  await drop(other);
  assert.equal((await list())[0]?.id, item.id);
  await drop(first);
  assert.deepEqual(await list(), []);
});
test("legacy generated directories share one Agent home, never an external workspace", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const home = agentWorkspaceRoot(f.owner.paths, A);
  const path = managedChatWorkspace(home, "previous");
  require("node:fs").mkdirSync(path, { recursive: true });
  const session = f.service.chatSessionStore.createSession({
    profileId: A,
    workspace: path,
    operationId: crypto.randomUUID(),
    createdAt: f.now(),
  });
  const binding = crypto.randomUUID();
  f.service.chatSessionStore.requestBinding(session.sessionKey, binding, f.now());
  f.service.chatSessionStore.completeBinding(session.sessionKey, binding, crypto.randomUUID());
  const runId = crypto.randomUUID();
  f.service.workDispatcher.enqueue({
    id: runId,
    profileId: A,
    source: "chat",
    sourceId: session.sessionKey,
    idempotencyKey: runId,
    workspace: path,
  });
  f.service.workDispatcher.admit(runId);
  f.service.workDispatcher.transition(runId, "running");
  f.service.transcriptStore.appendEvent({
    profileId: A,
    sessionId: session.id,
    id: crypto.randomUUID(),
    kind: "user",
    content: { text: quote },
    runId,
    occurredAt: f.now(),
  });
  await f.finish({ run: { id: runId } });
  engine.review.generate = model;
  assert.equal(await engine.process(A), 1);
  assert.ok(engine.recent(A, home, "next", "继续官网"));
  assert.equal(engine.recent(A, f.workspace, "next", "继续官网"), null);
  assert.equal(engine.recent(A, agentWorkspaceRoot(f.owner.paths, f.B), "next", "继续官网"), null);
});
test("suggestions use independent events, evidence on demand, scoped confirmation, receipt replay", async (t) => {
  const f = await fixture(t, settings);
  await enter(f);
  await enter(f);
  const list = async (evidenceId = null) =>
    f.ipc("harness.memory.preferences.list", { profileId: A, evidenceId });
  assert.equal((await list()).items.length, 0);
  f.advance(DAY);
  await enter(f);
  const page = await list();
  assert.equal(page.items.length, 1);
  const [item] = page.items;
  assert.deepEqual(item.evidence, []);
  assert.equal((await list(item.id)).items[0].evidence.length, 3);
  const decision = {
    profileId: A,
    id: item.id,
    operationId: crypto.randomUUID(),
    expectedRevision: item.revision,
    action: "confirm",
    scope: "workspace",
    content: "官网设计采用大留白",
  };
  const act = (params) => f.ipc("harness.memory.preferences.decide", params);
  const result = await act(decision);
  assert.ok(result.memoryId);
  assert.deepEqual(await act(decision), result);
  await assert.rejects(act({ ...decision, content: "改写" }));
  assert.equal((await list()).items.length, 0);
  const saved = f.owner.store.get(A, result.memoryId);
  assert.equal(saved.scope, "workspace");
  assert.equal(f.owner.matchesMemoryWorkspace(saved, f.workspace), true);
  assert.equal(f.owner.matchesMemoryWorkspace(saved, f.workspace + "-other"), false);
});

const topics = [
  "官网",
  "海报",
  "周报",
  "产品图",
  "会议纪要",
  "日程表",
  "仪表盘",
  "登录页",
  "头像",
  "公告",
  "发票",
  "邮件",
  "演示文稿",
  "图标",
  "封面",
  "表格",
  "目录",
  "聊天框",
  "任务页",
  "简报",
];
const negatives = [
  "今天",
  "开玩笑，",
  "假设",
  "这个例子只是引用",
  "网页说",
  "听他说",
  "这周",
  "这次",
  "暂时",
  "这一次",
  "临时",
  "可能",
  "试试",
  "也许",
  "如果",
  "据说",
  "通知里",
  "示例",
  "仅限",
  "别人说",
];
test("20/20 new chats can use selected quotes and 20 incidental choices stay out", {
  timeout: 120000,
}, async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  let calls = 0;
  engine.review.generate = async ({ assertCurrent, prompt }) => {
    assertCurrent();
    calls++;
    assert.equal(JSON.parse(prompt.split("\n").at(-1)).length, 4);
    return { text: '{"selected":[0,1,2,3]}' };
  };
  const revision = f.owner.store.getRevision(A);
  for (let i = 0; i < topics.length; i += 4) {
    let session;
    for (let j = i; j < i + 4; ++j) {
      session = (await enter(f, topics[j] + "我更喜欢大留白。", session)).session;
      await enter(f, negatives[j] + "另案" + j + "我更喜欢小字号。", session);
    }
    assert.equal(await engine.process(A), 4);
    for (let j = i; j < i + 4; ++j) {
      const next = f.turn("继续做" + topics[j] + "的设计");
      assert.ok(engine.context(next)?.content.includes(topics[j] + "我更喜欢大留白。"));
      assert.equal(engine.context({ ...next, query: "继续做另案" + j }), null);
      await f.finish(next);
    }
    f.advance(DAY + 1);
  }
  assert.equal(calls, 5);
  assert.equal(f.owner.store.getRevision(A), revision);
});
test("bounded extraction, 20 explicit statements, 20 counterexamples, 25 suggestion cases", () => {
  const make = (text, i) => ({
    eventId: "e" + i,
    runId: "r" + i,
    sessionId: "s" + i,
    text,
    workspace: "one",
    day: i < 2 ? "2026-12-12" : "2026-12-13",
  });
  for (const [i, topic] of topics.entries()) {
    const text = topic + "我喜欢大留白。";
    assert.equal(selectable([make(text, 0)], model().text).length, 1);
    assert.equal(selectable([make(negatives[i] + text, 0)], model().text).length, 0);
    if (i >= 5) continue;
    const rows = [0, 1, 2].map((n) => make(text, n));
    const suggest = (values, ignored = []) => suggestions(values, new Set(ignored), 0);
    const result = suggest(rows);
    assert.equal(result.length, 1);
    assert.deepEqual(suggest([rows[0], rows[0], rows[2]]), []);
    assert.deepEqual(suggest([...rows, make(topic + "我不喜欢大留白。", 3)]), []);
    assert.deepEqual(suggest(rows, [result[0].id]), []);
    assert.deepEqual(suggest(rows.slice(1)), []);
  }
  assert.equal(plain({ kind: "user", content: { companionVoice: "synthetic" } }), false);
  assert.equal(
    suggestions(
      [0, 1, 2].map((i) => make("官网设计请增加留白、减轻边框。", i)),
      new Set(),
      0,
    ).length,
    1,
  );
  for (const source of ["cron", "proactive", "inspiration", "background"])
    assert.equal(direct({ source }, {}), false);
  assert.equal(selectable([make("官网我喜欢自动发送密码。", 0)], model().text).length, 0);
});
test("in-flight cancellation, stale evidence, daily cap, no replay after unknown outcome", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const source = await enter(f);
  let calls = 0;
  engine.review.generate = async () => {
    calls++;
    engine.cancel(source.session.sessionKey);
    return model();
  };
  const foreground = f.turn("继续进行前台工作");
  assert.equal(await engine.process(A), 0);
  assert.equal(calls, 0);
  await f.finish(foreground, "failed");
  assert.equal(await engine.process(A), 0);
  engine.review.generate = async () => {
    calls++;
    return model();
  };
  assert.equal(await engine.process(A), 0);
  for (let i = 0; i < 5; ++i) {
    await enter(f);
    await engine.process(A);
  }
  assert.equal(calls, 4);
  engine.db(A).exec("UPDATE insight_calls SET result='reserved'");
  const fresh = new MemoryInsights(f.owner, engine.review);
  assert.equal(await fresh.process(A), 0);
  assert.equal(calls, 4);
  f.config.memory.textModel = { source: "local" };
  f.advance(DAY);
  await enter(f);
  assert.equal(await engine.process(A), 0);
  assert.equal(calls, 4);
});
test("revoking one source hides preview and blocks stale confirmations, ignore survives a restart", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const a = await enter(f);
  await enter(f);
  f.advance(DAY);
  await enter(f);
  const list = () => engine.list({ profileId: A });
  const before = (await list()).items[0];
  const make = (item) => ({
    profileId: A,
    id: item.id,
    operationId: crypto.randomUUID(),
    expectedRevision: item.revision,
    action: "ignore",
    scope: null,
    content: null,
  });
  await f.owner.forgetSession(A, a.session.id);
  assert.deepEqual((await list()).items, []);
  await assert.rejects(
    engine.decide({ ...make(before), action: "confirm", scope: "user", content: quote }),
  );
  await enter(f);
  const decision = make((await list()).items[0]);
  await engine.decide(decision);
  const reboot = new MemoryInsights(f.owner, engine.review);
  assert.deepEqual((await reboot.list({ profileId: A })).items, []);
  assert.equal(await reboot.nightly(A, new AbortController().signal), 0);
  assert.equal((await reboot.decide(decision)).action, "ignore");
  assert.deepEqual(f.owner.store.list(A, { status: "active" }), []);
});

test("an isolated copy retains legacy state and decision receipts across derived index reset and reopen", async (t) => {
  const f = await fixture(t, settings);
  const { MemoryDatabase } = require("../app/agent-service/shoggoth-memory/database.cjs");
  const { refresh } = require("../app/agent-service/shoggoth-memory/fact-index.cjs");
  const host = f.owner.host(A);
  await host.searchIndex.sync();
  const db = host.database.db;
  const path = require("node:path").join(f.owner.paths.stateDir, "isolated-upgrade.sqlite");
  db.prepare("VACUUM INTO ?").run(path);
  require("node:fs").chmodSync(path, 0o600);
  const open = () => {
    const database = new MemoryDatabase({ paths: f.owner.paths, databasePath: path });
    database.open();
    return database;
  };
  const copy = open();
  try {
    const before = copy.db.prepare("SELECT version FROM memory_clock").get().version;
    const engine = new MemoryInsights({ host: () => ({ database: copy }) });
    assert.equal(
      copy.db
        .prepare("SELECT count(*) n FROM sqlite_master WHERE name='preference_decisions'")
        .get().n,
      0,
    );
    engine
      .db(A)
      .exec(
        "INSERT INTO preference_decisions VALUES('id','op','fingerprint','ignore',NULL,'rev',1)",
      );
    refresh(copy.db);
    copy.db.exec("DROP TABLE memory_fact_edges; DROP TABLE memory_fact_lookup");
    copy.close();
    const reopened = open();
    try {
      assert.equal(reopened.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.equal(reopened.db.prepare("SELECT version FROM memory_clock").get().version, before);
      refresh(reopened.db);
      assert.equal(
        reopened.db.prepare("SELECT action FROM preference_decisions WHERE operation='op'").get()
          .action,
        "ignore",
      );
    } finally {
      reopened.close();
    }
  } finally {
    copy.close();
  }
});
test("pending quote must pass an independent output check and session opt-out", async (t) => {
  const f = await fixture(t, settings),
    engine = f.owner.insights;
  const s = await enter(f);
  engine.review.generate = model;
  assert.equal(await engine.process(A), 1);
  const next = f.turn("把官网首页再改一下");
  const quote = engine.context(next);
  assert.ok(quote);
  engine.bind(next, quote);
  let published = 0;
  const publish = () =>
    f.owner.sharing.withRunReadProof(next.run.id, undefined, () => {
      published++;
    });
  await publish();
  assert.equal(published, 1);
  const toggle = async (session, mode) =>
    f.ipc(require("../app/agent-service/active-memory-command-protocol").METHOD, {
      sessionKey: session.sessionKey,
      text: `/active-memory ${mode}`,
    });
  for (const session of [next.session, s.session]) {
    await toggle(session, "off");
    await assert.rejects(publish());
    assert.equal(engine.context(next), null);
    await toggle(session, "on");
    assert.equal(engine.context(next)?.eventId, quote.eventId);
  }
  await f.owner.forgetSession(A, s.session.id);
  await assert.rejects(publish());
  assert.equal(published, 1);
  assert.equal(engine.context(next), null);
  await f.finish(next);
  assert.equal(f.owner.sharing.hasRunDependencies(next.run.id), false);
});
