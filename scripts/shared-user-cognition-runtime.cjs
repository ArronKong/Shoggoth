"use strict";
const assert = require("node:assert/strict"),
  test = require("node:test");
const { randomUUID } = require("node:crypto");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const { runtimeProbe } = require("./fixtures/memory-runtime-probe.cjs");
const save = (f, content, profileId = f.B) =>
  f.owner.propose({
    profileId,
    classification: "explicit",
    scope: "user",
    content,
    sourceRefs: ["user-edit:" + randomUUID()],
  });
async function recording(t, enabled = true) {
  const { runtimePool, send } = runtimeProbe();
  const f = await fixture(t, {
    runtimePool,
    sharedUserProfile: enabled,
    timezone: "Asia/Shanghai",
    startMs: Date.parse("2026-12-01T06:00:00Z"),
  });
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const ask = async (q, session) => (await send(f, q, session)).context;
  return { f, ask };
}
test("actual recording Runtime: A3 legacy baseline versus same new and continued sessions", async (t) => {
  const units = [
    "改稿时，我习惯先看修改前后的对照。",
    "我觉得署名文章的可信度比抢先发布更重要。",
    "发署名深度稿时，关键引语未经确认就延期。",
    "我希望晚饭后多留些时间陪家人。",
    "做产品插图时，我更喜欢浅色背景。",
  ];
  for (const enabled of [false, true]) {
    const { f, ask } = await recording(t, enabled);
    for (const text of units) await save(f, text, enabled ? f.B : A);
    const counts = [];
    for (const q of [
      "署名深度稿的关键引语还没确认，今晚发吗？",
      "客户想每周晚饭后开会，怎么回？",
      "把 90 分钟换算成小时。",
    ]) {
      const body = await ask(q);
      counts.push(units.filter((unit) => body.includes(unit)).length);
    }
    assert.deepEqual(counts, enabled ? [2, 1, 0] : [5, 5, 5]);
    t.diagnostic(JSON.stringify({ enabled, counts, auxiliary: f.modelCalls() }));
  }
});
test("actual recording Runtime: three future dates, customer scope, omitted meeting type, midnight and next turn", async (t) => {
  const { f, ask } = await recording(t);
  const facts = [
    "内部周会固定在上午。",
    "从下个月起，内部周会改到下午。",
    "客户沟通会固定在上午。",
    "仅在2027年1月6日，内部周会临时改到上午。",
  ];
  await save(f, facts[0], A);
  f.advance(9 * DAY);
  await save(f, facts[1]);
  f.advance(DAY);
  await save(f, facts[2], A);
  f.advance(5 * DAY);
  await save(f, facts[3]);
  const observed = async (question, expected, session) => {
    const body = await ask(question, session);
    assert.deepEqual(
      facts.flatMap((fact, i) => (body.includes(fact) ? [i] : [])),
      expected,
      question,
    );
  };
  await observed("12月30日、明年1月6日和1月13日的内部周会分别在什么时候？", [0, 1, 3]);
  await observed("2027年1月13日客户沟通会什么时候？", [2]);
  await observed("2027年1月13日开会什么时候？", []);
  const s = f.session();
  f.advance(Date.parse("2026-12-31T15:59:00Z") - f.now());
  await observed("内部周会通常什么时候开？", [0], s);
  f.advance(61000);
  await observed("内部周会通常几点开？", [1], s);
});
test("actual recording Runtime: last Tuesday → now, explicit comparison, stale session, outward audience", async (t) => {
  const { f, ask } = await recording(t);
  const a = "我的默认模型是 A。",
    e = "我的默认模型改为 E。";
  f.advance(7 * DAY);
  await save(f, a, A);
  f.advance(7 * DAY);
  await save(f, e);
  f.advance(2 * DAY);
  const s = f.session();
  const then = await ask("上周二默认模型是什么？", s);
  assert.ok(then.includes(a) && !then.includes(e));
  const current = await ask("那现在呢？", s);
  assert.ok(current.includes(e) && !current.includes(a));
  const both = await ask("对比上周二和现在的默认模型", s);
  assert.ok(both.includes(a) && both.includes(e));
  const privateReason = "我希望晚饭后多陪家人。";
  await save(f, privateReason);
  assert.ok((await ask("给我说明晚饭后的会议怎么安排")).includes(privateReason));
  assert.ok(!(await ask("代写给客户的邮件，讨论晚饭后的会议")).includes(privateReason));
});
test("actual recording Runtime: cross-Agent change and removal both invalidate an existing session", async (t) => {
  const { f, ask } = await recording(t),
    ledger = f.owner.cognition;
  const old = "我改稿习惯先看对照。",
    current = "我改稿习惯只看终稿。";
  const first = await save(f, old, A),
    s = f.session();
  assert.ok((await ask("请改稿", s)).includes(old));
  assert.ok(!(await ask("这次改稿只给终稿", s)).includes(old));
  const edit = (action, id, content) =>
    ledger.manage({
      actor: { backendId: "shoggoth", agentId: f.B },
      profileId: f.B,
      id,
      action,
      content,
      operationId: randomUUID(),
      expectedRevision: ledger.revision,
    });
  const changed = edit("update", first.id, current);
  for (const context of [await ask("帮我改稿", s), await ask("请改稿")])
    assert.ok(context.includes(current) && !context.includes(old));
  edit("delete", changed.items[0].id);
  const last = await ask("再帮我改稿", s);
  assert.ok(!last.includes(old) && !last.includes(current));
});

test("an explicit edit of one choice replaces its object in new and existing chats, preserving other choices", async (t) => {
  const { f, ask } = await recording(t);
  const prior = "做产品插图时，我喜欢黑线。",
    current = "做产品插图时，我喜欢绿色线条。";
  const other = "做产品插图时，我喜欢留白。",
    s = f.session();
  const first = await save(f, prior, A);
  await save(f, other);
  const before = await ask("聊聊产品插图的风格", s);
  assert.ok(before.includes(prior) && before.includes(other));
  await f.owner.propose({
    profileId: f.B,
    scope: "user",
    classification: "explicit",
    supersedes: first.id,
    sourceRefs: ["user-edit:" + randomUUID()],
    content: current,
    sourceQuote: current,
    labels: [{ facet: "04", span: [0, current.length] }],
  });
  for (const body of [await ask("产品插图怎么画？", s), await ask("我喜欢什么样的产品插图？")]) {
    assert.ok(!body.includes(prior) && body.includes(current) && body.includes(other));
    assert.match(body, /偏好\] 做产品插图时，我喜欢绿色线条/u);
  }
  const record = f.owner.cognition.records.find((r) => r.content === current);
  assert.equal(record.entryId, first.id);
  assert.equal(record.revision, 2);
  assert.equal(f.modelCalls(), 0);
});
