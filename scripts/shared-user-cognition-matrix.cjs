"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { fixture, A, DAY } = require("./fixtures/memory-repair-fixture.cjs");
const { AGENT_PROFILE_FIELDS } = require("../app/agent-service/product-store");
const { createAgentService } = require("../app/agent-service/server");
const {
  facetsFor,
  eligibleText,
  constraints,
  select,
  reconcile,
} = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
const classification = require("../app/agent-service/shoggoth-memory/profile-classification.cjs");
const { civilDay } = require("../app/agent-service/shoggoth-memory/recall-calendar.cjs");
const startMs = Date.parse("2026-12-01T05:00:00Z");
const user = (t, params = {}) =>
  fixture(t, { startMs, sharedUserProfile: true, timezone: "Asia/Shanghai", ...params });
const ask = (f, profileId, query, workspace = f.workspace) =>
  f.owner
    .bootstrap({ profileId, workspace, mainSession: true, query, maxSensitivity: "private" })
    .user.flatMap((file) => file.items.map((item) => item.content));
const label = (text, facet) => ({ facet, span: [0, text.length] });
const examples = [
  "我是插图师。",
  "我负责绘本校对。",
  "我会写脚本。",
  "我喜欢蓝色海报。",
  "我改稿先看对照。",
  "我相信长期积累。",
  "我很在意信誉。",
  "我要求先核实再发布。",
  "我希望将来学油画。",
  "我曾在北京读书。",
];
const list = { action: "list", cursor: 0, limit: 50 };
const native = { backendId: "shoggoth", agentId: A };
const open = { backendId: "openclaw", agentId: "fixture-agent" };
const hermes = { backendId: "hermes", agentId: "hermes-default" };
const rpc = (f, actor, args) =>
  f.ipc("harness.memory.cognition", {
    profileId: actor.backendId === native.backendId ? actor.agentId : null,
    actor,
    ...args,
  });
const edit = (f, actor, args) =>
  rpc(f, actor, {
    expectedRevision: f.owner.cognition.revision,
    operationId: randomUUID(),
    ...args,
  });
async function addAgent(f, id) {
  const base = f.service.productStore.getAgentProfile(A);
  const profile = Object.fromEntries(AGENT_PROFILE_FIELDS.map((field) => [field, base[field]]));
  Object.assign(profile, { id, agentId: id, name: id, runtimeProfileId: id, isDefault: false });
  f.service.productStore.putAgentProfile(profile);
  f.service.agentDefinitionStore.ensureProfile({ profileId: id });
  await f.owner.ensureProfile(id);
  f.owner.recallPolicy.assertReady(id);
  return id;
}
test("ten facets × every creator and reader backend: common identity, edit, subtract, classify, delete", async (t) => {
  const f = await user(t),
    m = f.owner,
    c = m.cognition;
  m.reviewBudget = () => 65536;
  const actors = [native, open, hermes];
  let matrices = 0;
  for (const [i, original] of examples.entries()) {
    const facet = String(i + 1).padStart(2, "0");
    for (const prefix of ["客户说", "假设", "如果我是老师，", "例如", "只告诉你，"]) {
      const fake = prefix + original;
      assert.deepEqual(facetsFor([label(fake, facet)], fake), [], fake);
    }
    assert(!eligibleText("客户喜欢看蓝色海报。"));
    for (let k = 0; k < actors.length; k++) {
      const writer = actors[k],
        editor = actors[(k + 1) % 3],
        remover = actors[(k + 2) % 3];
      const text = original.slice(0, -1) + "（样本" + k + "）。";
      const added = await edit(f, writer, { action: "add", content: text });
      const item = added.items[0];
      const extra = "补充一条示例说明。";
      const updated = await edit(f, editor, {
        action: "update",
        id: item.id,
        content: text + extra,
      });
      const trimmed = await edit(f, remover, {
        action: "trim",
        id: updated.items[0].id,
        start: text.length,
        end: text.length + extra.length,
      });
      assert.equal(trimmed.items[0].entryId, item.entryId);
      assert.equal(trimmed.items[0].revision, 3);
      const job = classification.prepare(m, A, "scheduled review", true);
      assert.ok(job.complete, "candidate eligible for an existing request");
      job.complete([{ ref: "h1", facets: [label(text, facet)] }]);
      const current = c.byId.get(trimmed.items[0].id);
      assert.deepEqual(current.labels, [label(text, facet)]);
      for (const reader of actors) {
        const result = await rpc(f, reader, list);
        assert.equal(result.items.length, 1);
        assert.equal(result.items[0].entryId, item.entryId);
        assert.equal(result.items[0].content, text);
        assert.deepEqual(result.items[0].facets, [facet]);
        assert.equal(result.revision, c.revision);
        matrices++;
      }
      await edit(f, editor, { action: "delete", id: current.id });
      for (const reader of actors) assert.equal((await rpc(f, reader, list)).items.length, 0);
      assert.equal(c.summary().pending, 0);
    }
  }
  assert.equal(matrices, 90);
  assert.equal(f.modelCalls(), 0);
  assert.doesNotMatch(
    JSON.stringify(c.summary()),
    /绘本|fixture-agent|session|hermes-default|用户|海报/u,
  );
  t.diagnostic("90/90 creator-reader cells, 30 full edit cycles");
});
test("same Agent names on two accounts, 1→2→20→21 agents, concurrent edits and lost acknowledgements", async (t) => {
  const f = await user(t, { secondary: false }),
    g = await user(t),
    c = f.owner.cognition;
  assert.equal(f.service.productStore.listAgentProfiles().length, 1);
  const entry = "做产品插图时，我喜欢浅色背景。";
  const add = {
    action: "add",
    operationId: randomUUID(),
    expectedRevision: c.revision,
    content: entry,
  };
  const once = await rpc(f, native, add);
  assert.deepEqual(await rpc(f, native, add), once);
  assert.equal((await rpc(g, native, list)).items.length, 0);
  assert.notEqual(c.user, g.owner.cognition.user);
  await assert.rejects(edit(g, native, { action: "delete", id: once.items[0].id }));
  await f.sharing(false);
  assert.deepEqual(ask(f, A, "产品插图"), [entry]);
  const ids = [A, await addAgent(f, f.B)];
  assert.equal(f.service.productStore.listAgentProfiles().length, 2);
  for (const id of ids) assert.deepEqual(ask(f, id, "产品插图"), [entry]);
  while (ids.length < 20) ids.push(await addAgent(f, "fleet-" + ids.length));
  assert.equal(f.service.productStore.listAgentProfiles().length, 20);
  for (const id of ids) assert.deepEqual(ask(f, id, "产品插图"), [entry]);
  const version = c.revision,
    id = once.items[0].id;
  const race = await Promise.allSettled(
    [open, hermes].map((actor, i) =>
      rpc(f, actor, {
        action: "update",
        id,
        operationId: randomUUID(),
        expectedRevision: version,
        content: "做产品插图时，我喜欢" + ["深色", "蓝色"][i] + "背景。",
      }),
    ),
  );
  assert.equal(race.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(c.revision, version + 1);
  const updated = c.records.find((r) => r.status === "active");
  c.retireActor(A);
  ids.push(await addAgent(f, "fleet-new"));
  assert.equal(f.service.productStore.listAgentProfiles().length, 21);
  for (const agent of ids) assert.deepEqual(ask(f, agent, "产品插图"), [updated.content]);
  await edit(f, { ...native, agentId: ids.at(-1) }, { action: "delete", id: updated.id });
  for (const agent of ids) assert.deepEqual(ask(f, agent, "产品插图"), []);
  assert.equal(f.modelCalls(), 0);
});
test("preference polarity, same condition versus different fields, membership and target date", async (t) => {
  const f = await user(t),
    c = f.owner.cognition;
  await f.saveUser("喝咖啡时，我喜欢加糖。");
  await f.saveUser("喝咖啡时，我不要加糖。");
  const tea = "喝绿茶时，我喜欢加糖。";
  await f.saveUser(tea);
  assert.deepEqual(ask(f, f.B, "帮我准备咖啡"), []);
  assert.deepEqual(ask(f, f.B, "帮我准备绿茶"), [tea]);
  assert.equal(c.summary().conflicts, 2);
  await f.saveUser("我的默认编辑器是 Vim。");
  await f.saveUser("我的默认编辑器是 Nova。");
  assert.deepEqual(ask(f, f.B, "默认编辑器用什么"), []);
  f.advance(2 * DAY);
  const now = "我的默认编辑器改为 Zed。";
  await f.saveUser(now);
  assert.deepEqual(ask(f, f.B, "默认编辑器用什么"), [now]);
  const restricted = "在项目「星图」里，我喜欢蓝色海报。";
  await f.owner.propose({
    profileId: A,
    classification: "explicit",
    scope: "user",
    content: restricted,
    workspace: f.workspace,
    sourceRefs: ["user-edit:" + randomUUID()],
  });
  assert.deepEqual(ask(f, f.B, "在项目「星图」里，海报用什么配色"), [restricted]);
  assert.deepEqual(ask(f, f.B, "在项目「星图」里，海报用什么配色", f.workspace + "-copy"), []);
  assert.deepEqual(ask(f, f.B, "在项目「星图二」里，海报用什么配色"), []);
  assert.deepEqual(ask(f, f.B, "改海报"), []);
});
test("local calendar, DST, historical vs current, order invariance and a withdrawn exception", async (t) => {
  const f = await user(t),
    m = f.owner,
    c = m.cognition;
  const old = "内部周会固定在上午。",
    next = "从2027年1月1日起，内部周会改到下午。";
  const once = "2027年1月6日的内部周会临时改到上午。";
  await f.saveUser(old);
  f.advance(2 * DAY);
  await f.saveUser(next);
  f.advance(DAY);
  const exception = await f.saveUser(once);
  assert.deepEqual(ask(f, A, "2027年1月6日内部周会"), [once]);
  await m.delete({ profileId: f.B, id: exception.id });
  assert.deepEqual(ask(f, A, "2027年1月6日内部周会"), []);
  assert.equal(
    c.nextBoundary(Date.parse("2027-01-05T15:59:00Z")),
    Date.parse("2027-01-05T16:00:00Z"),
  );
  assert.equal(
    c.nextBoundary(Date.parse("2027-01-05T16:00:00Z")),
    Date.parse("2027-01-06T16:00:00Z"),
  );
  assert.deepEqual(ask(f, A, "2027年1月13日内部周会"), [next]);
  const boundary = Date.parse("2026-12-31T16:00:00Z");
  assert.equal(c.nextBoundary(boundary - 1), boundary);
  const dst = await user(t, {
    timezone: "America/New_York",
    startMs: Date.parse("2026-03-07T20:00:00Z"),
  });
  await dst.saveUser("从2026年3月9日起，内部周会改到下午。");
  assert.equal(dst.owner.cognition.nextBoundary(dst.now()), Date.parse("2026-03-09T04:00:00Z"));
  const rows = ["我的默认模型是 A。", "我的默认模型改为 E。"].map((content, i) => ({
    id: String(i),
    entryId: String(i),
    status: "active",
    labels: [],
    content,
    time: constraints(content, i ? "2026-12-15" : "2026-12-08", startMs + (7 + i * 7) * DAY),
  }));
  for (const records of [rows, rows.toReversed()]) {
    reconcile(records);
    const pick = (q, temporal = true) =>
      select(records, q, "2026-12-17", { visible: () => true, temporal })
        .map((r) => r.id)
        .sort();
    assert.deepEqual(pick("上周二默认模型是什么"), ["0"]);
    assert.deepEqual(pick("那现在默认模型呢"), ["1"]);
    assert.deepEqual(pick("对比上周二和现在的默认模型"), ["0", "1"]);
    assert.deepEqual(pick("上周二默认模型是什么", false), []);
    assert.deepEqual(pick("2026年12月3日的默认模型"), []);
    assert.equal(rows[0].time.to, civilDay("2026-12-15"));
  }
});
