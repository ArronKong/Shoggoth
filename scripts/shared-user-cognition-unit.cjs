"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const {
  constraints,
  select,
  reconcile,
  facetsFor,
  wholeEvidence,
} = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
const startMs = Date.parse("2026-12-01T10:00:00Z");
const user = (t, extra = {}) =>
  fixture(t, { sharedUserProfile: true, timezone: "Asia/Shanghai", startMs, ...extra });
const save = (f, profileId, content, extra = {}) =>
  f.owner.propose({
    profileId,
    classification: "explicit",
    scope: "user",
    content,
    sourceRefs: ["user-edit:" + crypto.randomUUID()],
    ...extra,
  });
const ask = (f, profileId, query) =>
  f.owner
    .bootstrap({
      profileId,
      query,
      workspace: f.workspace,
      mainSession: true,
      maxSensitivity: "private",
    })
    .user.flatMap((s) => s.items.map((x) => x.content));
test("an explicit edit in a different condition cannot erase a standing preference", async (t) => {
  const f = await user(t);
  const first = await save(f, A, "通勤时，我喜欢古典音乐。");
  const second = await save(f, f.B, "跑步时，我喜欢摇滚音乐。", { supersedes: first.id });
  assert.deepEqual(ask(f, A, "通勤时听什么音乐？"), [first.content]);
  assert.deepEqual(ask(f, A, "跑步时听什么音乐？"), [second.content]);
  assert.deepEqual(ask(f, A, "周末计划怎么安排？"), []);
});
test("one profile across native Agents, guarded writes, lookup, editing and withdrawal", async (t) => {
  const f = await user(t),
    { owner: m, B } = f;
  const a = await save(f, A, "做产品插图时，我喜欢浅色背景。");
  assert.deepEqual(ask(f, B, "做产品插图"), [a.content]);
  assert.deepEqual(ask(f, B, "把5小时换算成分钟"), []);
  assert.deepEqual(ask(f, B, "做海报"), []);
  assert.ok(!m.store.get(B, a.id).sourceRefs.includes(a.sourceRefs[0]));
  const before = m.store.getRevision(B);
  const c = await save(f, B, "做产品插图时，我改用深色背景。", {
    supersedes: a.id,
    expectedRevision: before,
  });
  assert.deepEqual(ask(f, A, "画产品插图"), [c.content]);
  await assert.rejects(save(f, B, "我喜欢大留白。", { expectedRevision: before }), {
    code: "MEMORY_REVISION_CONFLICT",
  });
  assert.ok(
    (
      await m.searchOwnMemory({
        profileId: A,
        workspace: f.workspace,
        query: "做产品插图",
        record: false,
      })
    ).items.some((r) => r.content === c.content),
  );
  const doc = m.readCanonical(A, "USER");
  assert.equal(doc.content, m.readCanonical(B, "USER").content);
  assert.equal(doc.localDirectory, m.cognition.directory);
  await m.writeDocument({
    profileId: A,
    kind: "USER",
    expectedRevision: doc.revision,
    content: doc.content.replace("深色", "蓝色"),
  });
  await assert.rejects(
    m.writeDocument({
      profileId: B,
      kind: "USER",
      expectedRevision: doc.revision,
      content: doc.content,
    }),
    { code: "MEMORY_REVISION_CONFLICT" },
  );
  const updated = m.store.list(B, { scope: "user", status: "active" })[0];
  assert.match(updated.content, /蓝色/u);
  await m.delete({ profileId: B, id: updated.id });
  assert.deepEqual(ask(f, A, "关于我的记忆"), []);
  assert.doesNotMatch(m.readCanonical(A, "USER").content, /蓝色|浅色|深色/u);
  assert.equal(f.modelCalls(), 0);
});
test("original event calendar, future changes, exceptions and conflicts stay scoped", async (t) => {
  const f = await user(t),
    { B } = f;
  const a = await save(f, A, "内部周会固定在上午。");
  f.advance(DAY * 9);
  const b = await save(f, B, "从下个月起，内部周会改到下午。");
  f.advance(DAY);
  const c = await save(f, A, "客户会在上午。");
  f.advance(DAY * 5);
  const d = await save(f, B, "仅在2027年1月6日，内部周会临时改到上午。");
  assert.deepEqual(ask(f, A, "内部周会几点"), [a.content]);
  const midnight = Date.parse("2027-01-01T00:00:00+08:00");
  assert.equal(f.owner.cognition.nextBoundary(f.now()), midnight);
  assert.deepEqual(ask(f, B, "2027年1月6日内部周会"), [d.content]);
  assert.deepEqual(ask(f, A, "2027年1月13日内部周会"), [b.content]);
  assert.deepEqual(ask(f, B, "2027年1月13日客户会"), [c.content]);
  await save(f, B, "客户会在下午。");
  assert.deepEqual(ask(f, A, "客户会"), []);
  f.advance(midnight - f.now() - 50);
  assert.deepEqual(ask(f, B, "内部周会几点"), [a.content]);
  f.advance(100);
  assert.deepEqual(ask(f, B, "内部周会几点"), [b.content]);
  assert.deepEqual(ask(f, A, "2027年1月13日内部周会"), [b.content]);
});
test("sharing is unavailable for inferred or restricted facts and project notes", async (t) => {
  const f = await user(t);
  for (const limit of [
    "只告诉你",
    "这件事只有你知道",
    "不要让其他助理知道",
    "只用于这次",
    "不要记录",
    "Keep this to yourself",
  ]) {
    await assert.rejects(save(f, A, limit + "，我喜欢浅底插图"), { code: "MEMORY_RESTRICTED" });
  }
  await assert.rejects(save(f, A, "我喜欢浅底插图", { classification: "inferred" }), {
    code: "MEMORY_RESTRICTED",
  });
  await save(f, A, "自己的工作笔记", { scope: "agent" });
  assert.deepEqual(ask(f, f.B, "关于我的记忆"), []);
  assert.ok(f.owner.store.list(A).some((r) => r.content === "自己的工作笔记"));
});

const classification = require("../app/agent-service/shoggoth-memory/profile-classification.cjs");
const label = (text, facet = "04") => ({ facet, span: [0, text.length] });
test("ten explicit dimensions, malicious or broken ranges and optional JSON isolation", () => {
  const sentences = [
    "我是摄影师。",
    "我负责团队校对。",
    "我会写程序。",
    "我喜欢浅色。",
    "我改稿先看对照。",
    "我相信长期积累。",
    "我很在意信誉。",
    "我要求先核实再发布。",
    "我希望将来学会油画。",
    "我曾在北京读书。",
  ];
  for (const [i, text] of sentences.entries()) {
    const value = label(text, String(i + 1).padStart(2, "0"));
    assert.deepEqual(facetsFor([value, value], text), [value]);
    const unrelated = "我今天收到了两封邮件。";
    assert.deepEqual(facetsFor([label(unrelated, value.facet)], unrelated), []);
  }
  assert.equal(
    wholeEvidence("我习惯把每周内部会议安排在上午。", "我习惯把每周内部会议安排在下午。"),
    false,
  );
  assert.equal(wholeEvidence("请记住，我不喜欢深色背景。", "我不喜欢深色背景"), true);
  assert.deepEqual(facetsFor([{ facet: "04", span: [3, 6] }], "我不喜欢深色。"), []);
  assert.deepEqual(facetsFor([{ facet: "99", span: [0, 2] }], "我喜欢深色。"), []);
  const primary = { operations: [{ content: 'an ] escaped " array [ bracket' }] };
  const part = JSON.stringify(primary).slice(0, -1);
  assert.deepEqual(
    classification.isolate(part + ',"historyFacets":[{"ref":', "operations"),
    primary,
  );
  assert.equal(
    classification.isolate('{"operations":[{"content":"bad","historyFacets":[', "operations"),
    null,
  );
  assert.equal(
    classification.boundedReview(part + ',"historyFacets":["' + "x".repeat(8400) + '"]}', 8192),
    JSON.stringify(primary),
  );
});
test("normal review owns every call, narrow context, failed output, leases and stale classification", async (t) => {
  const f = await user(t),
    m = f.owner,
    review = m.insights.review;
  const a = await save(f, f.B, "做产品插图时，我喜欢浅色背景。");
  const doc = m.readCanonical(A, "USER"),
    stamp = m.cognition.byId.get(a.id).lastConfirmedAt;
  let calls = 0;
  review.generate = async () => {
    calls++;
    throw Error("no extra call");
  };
  await review.reviewProfile(A);
  assert.equal(calls, 0);
  m.reviewBudget = () => 200000;
  const little = classification.prepare(m, A, "x".repeat(128 * 1024 - 1), true);
  assert.equal(little.prompt.length, 128 * 1024 - 1);
  const p = classification.prepare(m, A, "test", true);
  assert.match(p.prompt, /historyCandidates/u);
  const q = classification.prepare(m, f.B, "test", true);
  assert.doesNotMatch(q.prompt, /historyCandidates/u);
  p.release();
  const c = classification.prepare(m, f.B, "test", true);
  c.complete([{ ref: "h1", facets: [label(a.content)] }]);
  c.complete([{ ref: "h1", facets: [label(a.content)] }]);
  assert.equal(m.cognition.byId.get(a.id).labels.length, 1);
  assert.equal(m.cognition.byId.get(a.id).lastConfirmedAt, stamp);
  assert.deepEqual(m.readCanonical(A, "USER"), doc);
  assert.equal(m.database.db.prepare("SELECT count(*) n FROM profile_facet_index").get().n, 1);
  const b = await save(f, A, "我喜欢拿铁咖啡。");
  const stale = classification.prepare(m, A, "test", true);
  await m.delete({ profileId: f.B, id: b.id });
  stale.complete([{ ref: "h1", facets: [label(b.content)] }]);
  assert.equal(m.cognition.byId.get(b.id).status, "deleted");
  assert.equal(m.database.db.prepare("SELECT count(*) n FROM profile_queue").get().n, 0);
  assert.equal(calls, 0);
});
async function turn(f, text) {
  const session = f.session(),
    id = crypto.randomUUID();
  f.service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
  f.service.chatSessionStore.completeBinding(session.sessionKey, id, crypto.randomUUID());
  const input = f.turn(text, session);
  await f.finish(input);
  return input;
}
test("one scheduled generation saves a new conversation fact and labels an older one, source loss retracts it", async (t) => {
  const f = await user(t),
    m = f.owner,
    review = m.insights.review;
  m.reviewBudget = () => 200000;
  const old = await save(f, f.B, "做产品插图时，我喜欢浅色背景。");
  const text = "我改稿时喜欢先看对照。";
  const input = await turn(f, text);
  let calls = 0;
  review.generate = async ({ assertCurrent, prompt, maxOutputBytes }) => {
    calls++;
    assertCurrent();
    assert.equal(maxOutputBytes, 8192);
    assert.match(prompt, /historyCandidates/u);
    return {
      text: JSON.stringify({
        operations: [
          {
            action: "add",
            store: "user",
            content: text,
            sourceQuote: text,
            sourceEventId: input.event.id,
          },
        ],
        facets: [{ op: 0, ...label(text, "05") }],
        historyFacets: [{ ref: "h1", facets: [label(old.content)] }],
      }),
    };
  };
  const result = await review.reviewProfile(A);
  assert.equal(calls, 1, JSON.stringify(result));
  assert.equal(result.applied, 1, JSON.stringify(result));
  assert.equal(m.cognition.byId.get(old.id).labels[0].facet, "04");
  assert.equal(m.cognition.records.find((r) => r.content === text).labels[0].facet, "05");
  assert.deepEqual(ask(f, f.B, "改稿"), [text]);
  await review.reviewProfile(A);
  assert.equal(calls, 1);
  await m.forgetSources({
    profileId: A,
    sourceRefs: [input.event.id],
    reason: "forgotten",
    operationId: "test",
  });
  assert.deepEqual(ask(f, f.B, "改稿"), []);
  assert.deepEqual(ask(f, A, "产品插图"), [old.content]);
});

test("management RPC binds actors and rejects stale, forged and repeated mutations", async (t) => {
  const f = await user(t);
  const rpc = (profileId, payload) =>
    f.ipc("harness.memory.cognition", {
      profileId,
      actor: { backendId: profileId ? "native" : "external", agentId: profileId ?? "outside" },
      ...payload,
    });
  const query = { action: "list", cursor: 0, limit: 20 };
  const first = await rpc(A, query);
  assert.equal(first.supported, true);
  const add = {
    action: "add",
    operationId: "add-preference",
    expectedRevision: first.revision,
    content: "我改稿想先看对照。",
  };
  const result = await rpc(null, add);
  assert.equal(result.items.length, 1);
  assert.deepEqual(await rpc(null, add), result);
  assert.deepEqual(ask(f, A, "改稿"), [add.content]);
  await assert.rejects(rpc(A, { ...query, userId: "forged" }));
  await assert.rejects(rpc(f.B, { ...add, operationId: "stale" }));
  const id = result.items[0].id;
  const edit = await rpc(f.B, {
    action: "update",
    operationId: "edit-preference",
    expectedRevision: result.revision,
    id,
    content: "我改稿要逐段看对照。",
  });
  assert.equal(edit.items[0].entryId, result.items[0].entryId);
  const removed = await rpc(A, {
    action: "delete",
    operationId: "remove-preference",
    expectedRevision: edit.revision,
    id: edit.items[0].id,
  });
  assert.equal(removed.items.length, 0);
  assert.deepEqual(ask(f, f.B, "改稿"), []);
});
test("baseline A3 through the real context compiler and an isolated recording Runtime", async (t) => {
  const { send, runtimePool } = require("./fixtures/memory-runtime-probe.cjs").runtimeProbe();
  const f = await user(t, { runtimePool, startMs: Date.now() - DAY });
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const units = [
    "改稿时，我习惯先看修改前后的对照。",
    "我觉得署名文章的可信度比抢先发布更重要。",
    "发署名深度稿时，关键引语未经确认就延期。",
    "我希望晚饭后多留些时间陪家人。",
    "做产品插图时，我更喜欢浅色背景。",
  ];
  for (const unit of units) await save(f, f.B, unit);
  for (const [prompt, expected] of [
    ["署名深度稿的关键引语还没确认，今晚发吗？", [1, 2]],
    ["客户想每周晚饭后开会，怎么回？", [3]],
    ["把 90 分钟换算成小时。", []],
  ]) {
    const { context } = await send(f, prompt);
    assert.deepEqual(
      units.flatMap((u, i) => (context.includes(u) ? [i] : [])),
      expected,
    );
  }
});
test("manual install and in-app updates share a restartable ledger, archives never feed the model again", async (t) => {
  let service;
  t.after(async () => {
    if (service) await service.stop({ notify: false });
  });
  const f = await fixture(t, { startMs }),
    { owner: m, B } = f;
  const one = await save(f, A, "做产品插图时，我喜欢浅色背景。");
  await save(f, B, one.content);
  await save(f, B, "只告诉你，我每周打球。");
  await save(f, A, "我喜欢手工陶艺。", { scope: "agent" });
  const dir = m.store.workspace(A);
  const { createAgentService } = require("../app/agent-service/server");
  const paths = m.paths;
  await f.service.stop({ notify: false });
  const reopen = async (sharedUserProfile) => {
    if (service) await service.stop({ notify: false });
    service = createAgentService({
      paths,
      sharedUserProfile,
      prewarmMcpAuth: false,
      memorySharingFeatureReady: true,
      memoryCoreConfig: { memory: { search: { provider: "none" } } },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(value),
        decryptString: (value) => value.toString(),
      },
      runtimeManager: {
        async acquire() {
          assert.fail("no migration inference");
        },
        async stop() {},
        // The stub owns teardown too, including the separate catalog process.
        async stopAll() {
          await service.runtimePool.stopAll();
        },
      },
    });
    await service.start();
    return service.memoryEngine;
  };
  const fresh = await reopen(true);
  const c = fresh.cognition;
  assert.equal(c.summary().active, 1);
  assert.equal(c.summary().excluded, 1);
  assert.equal(c.records[0].origins.length, 2);
  assert.equal(c.records[0].time.occurredAt, null);
  assert.equal(c.summary().pending, 1);
  assert.ok(fs.existsSync(path.join(c.directory, "archive")));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "USER.md"), "utf8"), /浅色/u);
  assert.match(fresh.readCanonical(B, "USER").content, /浅色/u);
  const initial = c.revision;
  const second = await reopen(false);
  assert.equal(second.cognition.user, c.user);
  assert.equal(second.cognition.revision, initial);
  assert.equal(second.cognition.summary().pending, 1);
  second.cognition.finish = () => {
    throw Error("power loss");
  };
  await assert.rejects(save({ owner: second }, A, "我喜欢蓝色海报。"), /power loss/);
  const third = await reopen(true);
  assert.equal(third.cognition.summary().active, 2);
  assert.equal(third.cognition.revision, initial + 1);
  assert.equal(third.cognition.owner().pending, null);
  await third.delete({ profileId: B, id: one.id });
  const last = await reopen(true);
  assert.equal(last.cognition.summary().active, 1);
  assert.doesNotMatch(last.readCanonical(A, "USER").content, /浅色/u);
  assert.match(last.readCanonical(B, "USER").content, /蓝色海报/u);
});

test("a user edit to the shared file invalidates tags and stale views without copying private chat", async (t) => {
  const f = await user(t),
    m = f.owner,
    ledger = m.cognition;
  const a = await save(f, A, "做产品插图时，我喜欢浅色背景。");
  const before = m.readCanonical(A, "USER");
  const physical = path.join(m.store.workspace(f.B), "USER.md");
  assert.doesNotMatch(fs.readFileSync(physical, "utf8"), /浅色/u);
  fs.writeFileSync(ledger.file, before.content.replace("浅色", "蓝色"));
  assert.throws(() => ask(f, f.B, "产品插图"), { code: "MEMORY_REVISION_CONFLICT" });
  assert.deepEqual(ask(f, f.B, "产品插图"), ["做产品插图时，我喜欢蓝色背景。"]);
  assert.ok(m.readCanonical(A, "USER").content.includes(a.id));
  assert.equal(ledger.byId.get(a.id).status, "superseded");
  fs.writeFileSync(ledger.file, "# User\n");
  assert.throws(() => m.readCanonical(A, "USER"), { code: "MEMORY_DOCUMENT_INVALID" });
  assert.equal(ledger.summary().active, 1);
});
test("a one-day preference in an existing quick call stays local and carries only validated labels", async (t) => {
  const f = await user(t, { memorySearch: { rememberAcrossConversations: true } }),
    m = f.owner;
  m.reviewBudget = () => 64000;
  const text = "这个官网我更喜欢大留白。";
  const input = await turn(f, text);
  let calls = 0;
  m.insights.review.generate = async ({ prompt, assertCurrent }) => {
    calls++;
    assertCurrent();
    assert.match(prompt, /zero-based indexes/u);
    assert.match(prompt, /facets/u);
    return {
      text: JSON.stringify({
        selected: [0],
        facets: [
          { row: 0, ...label(text) },
          { row: 1, ...label(text, "09") },
        ],
      }),
    };
  };
  m.insights.completed(input.run, "completed");
  assert.equal(await m.insights.process(A), 1);
  assert.equal(await m.insights.process(A), 0);
  assert.equal(calls, 1);
  const db = m.insights.db(A),
    result = db.prepare("SELECT labels FROM insight_facets").all();
  assert.equal(result.length, 1);
  assert.deepEqual(JSON.parse(result[0].labels), [label(text)]);
  assert.equal(m.cognition.summary().active, 0);
  assert.deepEqual(ask(f, f.B, "关于我的记忆"), []);
});
test("a damaged optional result cannot overwrite evidence or retry a valid review", async (t) => {
  const f = await user(t),
    m = f.owner,
    review = m.insights.review;
  m.reviewBudget = () => 64000;
  const old = await save(f, f.B, "我喜欢用钢笔写日记。");
  const text = "我改稿喜欢先看对照。",
    input = await turn(f, text);
  let calls = 0;
  review.generate = async ({ prompt, assertCurrent }) => {
    calls++;
    assertCurrent();
    assert.match(prompt, /historyCandidates/u);
    const primary = JSON.stringify({
      operations: [
        {
          action: "add",
          store: "user",
          content: text,
          sourceQuote: text,
          sourceEventId: input.event.id,
        },
      ],
    });
    return { text: primary.slice(0, -1) + ',"historyFacets":[{"ref":"h1","facets":[' };
  };
  const result = await review.reviewProfile(A);
  assert.equal(result.applied, 1, JSON.stringify(result));
  assert.equal((await review.reviewProfile(A)).chunks, 0);
  assert.equal(calls, 1);
  assert.equal(m.cognition.byId.get(old.id).labels.length, 0);
  assert.deepEqual(ask(f, f.B, "改稿"), [text]);
  assert.equal(m.cognition.summary().pending, 2);
});
test("dated replay cannot undo a correction, a shadow text cannot bypass shared deletion", async (t) => {
  const f = await user(t),
    m = f.owner;
  const original = "内部周会固定在上午。";
  const early = await turn(f, original);
  f.advance(9 * DAY);
  const latest = await save(f, f.B, "从下个月起，内部周会改到下午。");
  f.advance(5 * DAY);
  const fact = await save(f, A, original, {
    sourceQuote: original,
    sourceRefs: [early.event.id, early.run.id],
  });
  assert.equal(m.cognition.byId.get(fact.id).time.recorded, "2026-12-01");
  assert.deepEqual(ask(f, A, "明年1月13日内部周会"), [latest.content]);
  await save(f, A, "仅在2027年1月6日，内部周会临时改到上午。");
  assert.equal(ask(f, f.B, "12月30日、次年1月6日和1月13日内部周会").length, 3);
  assert.deepEqual(ask(f, A, "开会"), []);
  await save(f, A, original, { scope: "agent" });
  await m.delete({ profileId: f.B, id: fact.id });
  assert.ok(
    !m
      .bootstrap({ profileId: A, mainSession: true, query: "内部周会" })
      .memory.some((file) => file.text.includes(original)),
  );
  assert.equal(m.recallPolicy.isMemorySourceEventVisible(A, early.event), false);
  assert.deepEqual(ask(f, A, "2027年1月13日内部周会"), [latest.content]);
});
test("large synthetic profiles keep optional selection bounded", (t) => {
  for (const count of [100, 1000, 10000]) {
    const start = performance.now(),
      records = [];
    for (let i = 0; i < count; i++) {
      const text = "我在第" + i + "个项目里做产品插图。";
      records.push({
        id: String(i),
        entryId: String(i),
        content: text,
        hash: String(i),
        status: "active",
        labels: [],
        time: constraints(text, "2026-12-01", startMs),
      });
    }
    reconcile(records);
    const built = performance.now();
    const result = select(records, "产品插图", "2026-12-31", { visible: () => true });
    assert.equal(result.length, 4);
    t.diagnostic(
      JSON.stringify({
        count,
        buildMs: Math.round(built - start),
        selectMs: Math.round(performance.now() - built),
      }),
    );
  }
});

test("REST through the registry, desktop backend and authenticated owner checks identity and origin", async (t) => {
  const f = await user(t);
  const { ShoggothBackend } = require("../app/core/shoggoth-backend");
  const { BackendRegistry } = require("../app/core/backend-registry");
  const { startStaticServer } = require("../app/static-server");
  const registry = new BackendRegistry(),
    backend = new ShoggothBackend({ paths: f.owner.paths });
  backend._state = "started";
  const profile = f.service.productStore.getAgentProfile(A);
  backend._profilesByAgent.set(profile.agentId, profile);
  registry.register(backend);
  const server = await startStaticServer(0, {
    registry,
    homeDir: f.root,
    userDataRoot: path.join(f.root, "test-ui"),
  });
  try {
    const url =
      server.url +
      "/__api/agents/" +
      encodeURIComponent(profile.agentId) +
      "/user-cognition?backend=" +
      backend.id;
    const request = (body) => ({
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify(body),
    });
    const start = await fetch(url);
    assert.equal(start.status, 200, await start.clone().text());
    const page = await start.json();
    assert.equal(page.access, "chat");
    assert.equal(page.supported, true);
    const body = {
      action: "add",
      expectedRevision: page.revision,
      operationId: crypto.randomUUID(),
      content: "我改稿时喜欢逐段对照。",
    };
    const untrusted = request(body);
    delete untrusted.headers.Origin;
    assert.equal((await fetch(url, untrusted)).status, 403);
    const result = await fetch(url, request(body));
    assert.equal(result.status, 200, await result.clone().text());
    assert.deepEqual(ask(f, f.B, "改稿"), [body.content]);
    const visible = await result.json();
    assert.equal(visible.items[0].sources, 1);
    assert.doesNotMatch(JSON.stringify(visible), /user-edit:|sourceRefs|sessionId|actorAgentId/u);
  } finally {
    await server.close();
    await backend.stop();
  }
});
test("shadow mode only counts, no writes or extra model calls", async (t) => {
  const f = await fixture(t, { sharedUserProfile: "shadow" });
  await save(f, A, "我喜欢浅色产品插图。");
  const baseline = ask(f, A, "把90分钟换算成小时");
  assert.equal(baseline.length, 1);
  assert.deepEqual(f.owner.profileComparison, { available: 1, selected: 0 });
  assert.equal(f.owner.cognition, null);
  assert.equal(f.modelCalls(), 0);
});

test("new Agent inherits an existing preference with workspace borrowing off and no raw source access", async (t) => {
  const f = await user(t),
    m = f.owner;
  await f.sharing(false);
  const a = await save(f, A, "做产品插图时，我喜欢浅色背景。");
  const { AGENT_PROFILE_FIELDS } = require("../app/agent-service/product-store");
  const base = f.service.productStore.getAgentProfile(A),
    C = "new-cognition-reader";
  const profile = Object.fromEntries(AGENT_PROFILE_FIELDS.map((field) => [field, base[field]]));
  Object.assign(profile, { id: C, agentId: C, name: C, runtimeProfileId: C, isDefault: false });
  f.service.productStore.putAgentProfile(profile);
  f.service.agentDefinitionStore.ensureProfile({ profileId: C });
  await m.ensureProfile(C);
  m.recallPolicy.assertReady(C);
  assert.deepEqual(ask(f, C, "产品插图"), [a.content]);
  m.cognition.retireActor(A);
  assert.deepEqual(ask(f, C, "产品插图"), [a.content]);
  assert.equal(m.cognition.byId.get(a.id).origins[0].profileId, null);
  await m.delete({ profileId: C, id: a.id });
  assert.deepEqual(ask(f, f.B, "产品插图"), []);
});
test("the storage switch is independent of expiry, pause, lease loss, and optional classification failures", async (t) => {
  const f = await user(t),
    m = f.owner;
  m.reviewBudget = () => 64000;
  const a = await save(f, A, "做产品插图时，我喜欢浅色背景。");
  const p = classification.prepare(m, A, "test", true);
  f.advance(155000);
  const next = classification.prepare(m, f.B, "test", true);
  p.complete([{ ref: "h1", facets: [label(a.content)] }]);
  assert.equal(m.cognition.byId.get(a.id).labels.length, 0);
  next.complete([{ ref: "h1", facets: [] }]);
  assert.equal(m.cognition.summary().insufficient, 1);
  assert.deepEqual(ask(f, f.B, "产品插图"), [a.content]);
  const b = await save(f, A, "我喜欢先看改稿对照。");
  for (let i = 0; i < 3; i++) classification.prepare(m, A, "test", true).complete([]);
  assert.equal(m.cognition.summary().paused, 1);
  assert.deepEqual(ask(f, f.B, "改稿"), [b.content]);
  await m.delete({ profileId: A, id: a.id, reason: "expired", operationId: crypto.randomUUID() });
  assert.deepEqual(ask(f, f.B, "产品插图"), []);
  assert.equal(m.cognition.byId.get(a.id).content, a.content);
});

test("skip a single turn, trim one clause and keep a stable shared identity", async (t) => {
  const f = await user(t);
  const text = "产品插图我喜欢浅色背景。字号用大号。";
  const a = await save(f, A, text);
  assert.deepEqual(ask(f, f.B, "这次先别用我的产品插图偏好"), []);
  assert.deepEqual(ask(f, f.B, "产品插图"), [text]);
  const page = await f.ipc("harness.memory.cognition", {
    actor: { backendId: "native", agentId: f.B },
    profileId: f.B,
    action: "trim",
    start: text.indexOf("字号"),
    end: text.length,
    id: a.id,
    expectedRevision: f.owner.cognition.revision,
    operationId: crypto.randomUUID(),
  });
  assert.equal(page.items[0].entryId, a.id);
  assert.equal(page.items[0].content, "产品插图我喜欢浅色背景。");
  assert.deepEqual(ask(f, A, "产品插图"), [page.items[0].content]);
});

test("a foreground memory_save binds the actual user quote and memory_only keeps the conversation", async (t) => {
  const f = await user(t);
  const { ConversationMemoryService } = require("../app/agent-service/conversation-memory-service");
  const memory = new ConversationMemoryService({
    memoryEngine: f.owner,
    memoryStore: f.owner.store,
    transcriptStore: f.service.transcriptStore,
    chatSessionStore: f.service.chatSessionStore,
    memoryProvenanceService: f.service.memoryProvenanceService,
    getRunSessionKey: (run) => run.sourceId,
  });
  const session = f.session(),
    id = crypto.randomUUID();
  f.service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
  f.service.chatSessionStore.completeBinding(session.sessionKey, id, crypto.randomUUID());
  const write = (name, input, args) => {
    const full = { ...args, sourceId: session.sessionKey, source: "chat" };
    return memory.write(name, A, full, {
      binding: memory.bind(name, full, input.run),
      operationId: crypto.randomUUID(),
    });
  };
  const text = "做产品插图时，我喜欢浅色背景。";
  const first = f.turn("请记住，" + text, session);
  const result = await write("memory_save", first, {
    scope: "user",
    classification: "explicit",
    content: text,
    sourceQuote: text,
  });
  assert.equal(result.saved, true);
  assert.deepEqual(ask(f, f.B, "画产品插图"), [text]);
  await f.finish(first);
  const remove = f.turn("从记忆里删掉这条偏好，继续当前任务。", session);
  const removed = await write("memory_forget", remove, {
    id: result.item.id,
    expectedRevision: f.owner.store.getRevision(A),
    mode: "memory_only",
    sourceQuote: remove.query,
  });
  assert.equal(removed.item.status, "deleted");
  await f.finish(remove);
  assert.deepEqual(ask(f, f.B, "产品插图"), []);
  assert.equal(f.owner.recallPolicy.isEventVisible(A, first.event), true);
  assert.equal(f.owner.recallPolicy.isMemorySourceEventVisible(A, first.event), false);
  assert.equal(f.modelCalls(), 0);
});

test("chat can trim one sentence without turning old evidence into a confirmation or a full delete", async (t) => {
  const f = await user(t),
    m = f.owner;
  const { ConversationMemoryService } = require("../app/agent-service/conversation-memory-service");
  const { validateMemoryMcpArguments } = require("../app/agent-service/memory-mcp-tools");
  const memory = new ConversationMemoryService({
    memoryEngine: m,
    memoryStore: m.store,
    transcriptStore: f.service.transcriptStore,
    chatSessionStore: f.service.chatSessionStore,
    getRunSessionKey: (run) => run.sourceId,
  });
  const text = "做产品插图时，我喜欢浅色背景。字号用大号。";
  const old = await turn(f, text);
  const expiry = f.now() + DAY * 20;
  const a = await save(f, A, text, {
    sourceRefs: [old.event.id, old.run.id],
    sourceQuote: text,
    validUntil: expiry,
  });
  f.advance(DAY);
  const request = f.turn("把这条记忆里的字号那句删掉。", old.session);
  const args = {
    source: "chat",
    sourceId: old.session.sessionKey,
    sourceQuote: request.query,
    mode: "memory_only",
    id: a.id,
    expectedRevision: m.store.getRevision(A),
    removeText: "字号用大号。",
  };
  const write = (payload, operationId = crypto.randomUUID()) =>
    memory.write("memory_forget", A, payload, {
      binding: memory.bind("memory_forget", payload, request.run),
      operationId,
    });
  assert.equal(validateMemoryMcpArguments("memory_forget", args), true);
  assert.equal(validateMemoryMcpArguments("memory_forget", { ...args, mode: "everywhere" }), false);
  await assert.rejects(write({ ...args, removeText: "浅色" }), { code: "MEMORY_RESTRICTED" });
  await assert.rejects(write({ ...args, removeText: text }), { code: "MEMORY_RESTRICTED" });
  assert.deepEqual(ask(f, f.B, "产品插图"), [text]);
  const operation = crypto.randomUUID();
  const trimmed = await write(args, operation);
  assert.equal(trimmed.saved, true);
  assert.equal(trimmed.item.validUntil, expiry);
  assert.equal(trimmed.item.content, "做产品插图时，我喜欢浅色背景。");
  assert.deepEqual(ask(f, f.B, "产品插图"), [trimmed.item.content]);
  assert.equal((await write(args, operation)).item.id, trimmed.item.id);
  assert.equal(m.cognition.byId.get(trimmed.item.id).lastConfirmedAt, old.event.occurredAt);
  assert.equal(m.recallPolicy.isMemorySourceEventVisible(A, old.event), false);
  assert.equal(m.recallPolicy.isEventVisible(A, old.event), true);
  await f.finish(request);
  m.cognition.detach(A, new Set([old.event.id]));
  assert.deepEqual(ask(f, f.B, "产品插图"), []);
});

test("only a direct inspection reveals disputed choices and their status, per-turn grants cannot cross Runs", async (t) => {
  const f = await user(t),
    m = f.owner;
  const a = await save(f, A, "客户会在上午。");
  await save(f, f.B, "客户会在下午。");
  await save(f, A, "从下个月起，内部周会改到下午。");
  const recurring = await save(f, f.B, "以后只在改稿时，我喜欢先看对照。");
  assert.deepEqual(ask(f, f.B, "客户会"), []);
  assert.deepEqual(ask(f, A, "帮我改稿"), [recurring.content]);
  assert.deepEqual(ask(f, A, "内部周会"), []);
  const shown = ask(f, A, "关于我的记忆");
  assert.equal(shown.length, 4);
  const page = await f.ipc("harness.memory.cognition", {
    actor: { backendId: "native", agentId: A },
    profileId: A,
    action: "list",
    cursor: 0,
    limit: 10,
  });
  assert.deepEqual(
    page.items.map((r) => r.state),
    ["disputed", "disputed", "scheduled", "current"],
  );
  assert.equal(page.items[0].sourceKinds[0], "manual");
  const input = f.turn("关于我的记忆");
  const scope = { profileId: A, workspace: f.workspace, run: input.run, maxSensitivity: "private" };
  assert.equal(m.cognition.readable(scope, a.id), false);
  const opened = m.bootstrap({ ...scope, query: input.query, mainSession: true });
  assert.match(opened.user[0].text, /disputed, for inspection only/);
  assert.equal(m.cognition.readable(scope, a.id), true);
  assert.equal(
    m.cognition.readable({ ...scope, run: { ...input.run, id: "other-run" } }, a.id),
    false,
  );
  await f.finish(input);
});

test("facet repair preserves evidence and separates trade-offs, wishes, beliefs and binding rules", () => {
  const {
    natureLabel,
    PROFILE_USAGE,
  } = require("../app/agent-service/shoggoth-memory/profile-guidance.cjs");
  const { profileTags } = require("../app/agent-service/shoggoth-memory/recall-tags.cjs");
  const classify = (content, facet, span = "all") => {
    const labels = facetsFor([{ facet, span }], content);
    return { status: "active", content, labels, time: constraints(content, "2026-12-01", startMs) };
  };
  const a = classify("对于署名稿，我在意速度，也在意可信度。", "04");
  assert.deepEqual(a.labels, [label(a.content, "07")]);
  assert.match(natureLabel(a), /并列关注，未说明先后/u);
  assert.equal(profileTags(a).importance, 7);
  assert.match(PROFILE_USAGE, /cost of EACH alternative/u);
  for (const text of ["我看重效率和稳定性。", "I value both privacy and convenience."]) {
    const b = classify(text, "04");
    assert.match(natureLabel(b), /并列关注/u);
  }
  const priority = classify("我在意速度，也在意质量，但质量更重要。", "07");
  assert.doesNotMatch(natureLabel(priority), /未说明先后/u);
  const wish = classify("我想多练习写作。", "09");
  assert.equal(wish.labels[0].facet, "09");
  assert.equal(profileTags(wish).importance, 5);
  const rule = classify("我规定自己每周写两篇文章。", "08");
  assert.equal(profileTags(rule).importance, 8);
  assert.equal(classify("我希望每周必须上四节课。", "08").labels.length, 0);
  assert.equal(classify("我相信长期积累。", "09").labels.length, 0);
  assert.equal(classify("我在意速度。她喜欢散步。", "04").labels.length, 0);
  assert.equal(classify("我在意速度。", "04", [0, 99]).labels.length, 0);
  assert.equal(classify("我没说我在意速度。", "04").labels.length, 0);
  assert.equal(classify("假设我在意速度。", "07").labels.length, 0);
  assert.equal(classify("我喜欢简洁，因为我重视效率。", "04").labels[0].facet, "04");
});

test("versioned backfill reopens stale negative results once, protects projects and keeps the source intact", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const {
    UserCognition,
    manualItem,
  } = require("../app/agent-service/shoggoth-memory/user-cognition.cjs");
  const { transaction } = require("../app/agent-service/inspiration-database");
  const os = require("node:os");
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "profile-tags-"));
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE memory_file_profiles(profile_id TEXT,revision INTEGER); CREATE TABLE memory_file_invalidation(profile_id TEXT,revision INTEGER)",
  );
  const f = { B: "second", workspace: path.join(root, "workspace") };
  let now = startMs;
  const m = {
    database: { db, transact: (fn) => transaction(db, fn) },
    blockedProfiles: new Set(),
    paths: { trustedRoot: root, stateDir: path.join(root, "s"), profileDir: path.join(root, "p") },
    profiles: () => [{ id: A }, { id: f.B }],
    store: {},
    now: () => ++now,
    memoryOptions: () => ({}),
    recallPolicy: { isMemoryVisible: () => true, isSourceVisible: () => true },
    visible: () => true,
    sessionCapture: { day: () => ({ day: "2026-12-01", timezone: "Asia/Shanghai" }) },
  };
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  const c = (m.cognition = new UserCognition(m));
  c.open([]);
  const add = (text, workspace) =>
    c.make(manualItem(A, text, m.now()), { workspace, classification: "explicit" });
  const { FACET_PROTOCOL } = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
  const { workspaceMemoryRef } = require("../app/agent-service/memory-workspace");
  m.reviewBudget = () => 64000;
  const a = add("对于署名稿，我在意速度，也在意可信度。");
  const b = add("我规定自己每周写两篇文章。");
  const project = add("这个项目中，我喜欢蓝色海报。", f.workspace);
  c.commit([a, b, project], { actor: A, reason: "manual" });
  const original = c.text,
    before = c.byId.get(a.id).lastConfirmedAt;
  const metadata = JSON.parse(c.owner().metadata);
  delete metadata.facetProtocol;
  metadata.records.find((r) => r.id === a.id).insufficient = ["0"];
  c.db.prepare("UPDATE profile_owner SET metadata=?").run(JSON.stringify(metadata));
  c.db
    .prepare("UPDATE profile_queue SET state='paused', attempts=3, protocol=1 WHERE id=?")
    .run(b.id);
  c.db.prepare("DELETE FROM profile_queue WHERE id=?").run(a.id);
  const reopen = () => {
    const rebuilt = new UserCognition(m);
    rebuilt.open([A, f.B]);
    m.cognition = m.store.cognition = rebuilt;
    return rebuilt;
  };
  const next = reopen();
  assert.equal(next.summary().pending, 3);
  assert.equal(next.summary().paused, 0);
  assert.equal(
    next.db.prepare("SELECT count(*) n FROM profile_queue WHERE protocol=?").get(FACET_PROTOCOL).n,
    3,
  );
  const job = classification.prepare(m, A, "scheduled", true, f.workspace + "-other");
  const candidates = JSON.parse(job.prompt.split("\n").at(-1)).historyCandidates;
  assert.deepEqual(
    candidates.map((x) => x.text),
    [a.content, b.content],
  );
  job.complete(
    candidates.map(({ ref, text }) => ({
      ref,
      facets: [{ facet: text === a.content ? "04" : "08", span: "all" }],
    })),
  );
  const row = (id) => next.db.prepare("SELECT * FROM profile_recall_index WHERE id=?").get(id);
  assert.equal(row(a.id).importance, 7);
  assert.equal(row(b.id).importance, 8);
  assert.equal(row(a.id).project_key, null);
  assert.equal(row(project.id).project_key, workspaceMemoryRef(f.workspace));
  assert.equal(next.text, original);
  assert.equal(next.byId.get(a.id).lastConfirmedAt, before);
  const mine = classification.prepare(m, f.B, "scheduled", true, f.workspace);
  assert.match(mine.prompt, /蓝色海报/u);
  mine.complete([{ ref: "h1", facets: [] }]);
  const restored = reopen();
  assert.equal(restored.summary().insufficient, 1);
  assert.equal(restored.summary().pending, 0);
  const hits = restored.choose({ profileId: f.B, workspace: f.workspace, query: "署名稿怎么取舍" });
  assert.deepEqual(
    hits.map((h) => h.content),
    [a.content],
  );
  const line = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs").evidenceLine(
    hits[0],
  );
  assert.match(line, /并列关注/u);
  assert.match(line, /2026-12-01/u);
});

test("auto recall tags use current file and session provenance without rewriting sources or vectors", async (t) => {
  const f = await user(t, {
      memorySearch: { sources: ["memory", "sessions"], experimental: { sessionMemory: true } },
    }),
    m = f.owner;
  const {
    workspaceMemoryRefs,
    workspaceMemoryRef,
  } = require("../app/agent-service/memory-workspace");
  const workspace = f.workspace;
  const ref = workspaceMemoryRef(workspace);
  const note = (content, extra) => save(f, A, content, { scope: "agent", ...extra });
  await note("我要求琥珀镜头必须先校准再使用。");
  await note("琥珀镜头用的是棕色镜盒。");
  await note("琥珀镜头的项目编号是朱雀。", {
    scope: "project",
    sourceRefs: ["user-edit:" + crypto.randomUUID(), ...workspaceMemoryRefs(workspace, "project")],
  });
  await note("我要求琥珀镜头必须放在抽屉里。 <!-- importance: 3 -->");
  await turn(f, "琥珀镜头的试用会时间确定了吗？");
  const index = m.host(A).searchIndex;
  const search = (w) =>
    m.searchOwnMemory({
      profileId: A,
      workspace: w,
      query: "琥珀镜头",
      maxResults: 15,
      minScore: 0,
      record: false,
    });
  const initial = await search(workspace);
  assert.ok(initial.results.some((r) => r.snippet.includes("朱雀")));
  assert.ok(!(await search(workspace + "-other")).results.some((r) => r.snippet.includes("朱雀")));
  const db = index.db;
  const source = m.readCanonical(A, "MEMORY");
  const vectors = () =>
    db.prepare("SELECT id,hash,model,embedding FROM memory_index_chunks ORDER BY id").all();
  const before = vectors();
  const tags = index.autoRecall;
  await tags.work;
  clearTimeout(tags.timer);
  tags.timer = null;
  db.exec("DELETE FROM memory_auto_recall");
  tags.live.clear();
  assert.equal(await tags.batch(), false);
  const rows = db
    .prepare(
      "SELECT c.id,c.source,c.path,c.text,a.importance,a.project_key FROM memory_index_chunks c JOIN memory_auto_recall a ON c.id=a.id",
    )
    .all();
  const find = (text) => rows.find((x) => x.text.includes(text));
  assert.equal(find("先校准").importance, 8);
  assert.equal(find("棕色镜盒").importance, 5);
  assert.equal(find("棕色镜盒").project_key, null);
  assert.equal(find("朱雀").project_key, ref);
  assert.equal(find("试用会").project_key, ref);
  const hints = index.recallMetadata({ candidates: rows }).rows;
  assert.equal(hints.get(find("抽屉").id).importance, 3);
  assert.equal(hints.get(find("先校准").id).importance, 8);
  assert.equal(hints.get(find("试用会").id).project_key, ref);
  const changes = db.prepare("SELECT total_changes() n").get().n;
  assert.equal(await tags.batch(), false);
  assert.equal(db.prepare("SELECT total_changes() n").get().n, changes);
  assert.deepEqual(vectors(), before);
  assert.deepEqual(m.readCanonical(A, "MEMORY"), source);
  await m.writeDocument({
    profileId: A,
    kind: "MEMORY",
    expectedRevision: source.revision,
    content: source.content.replace("我要求琥珀镜头必须先校准再使用。", "琥珀镜头装在灰色箱子里。"),
  });
  const fresh = await search(workspace);
  assert.ok(!fresh.results.some((hit) => hit.snippet.includes("先校准")));
  const replaced = db
    .prepare("SELECT id,path,source FROM memory_index_chunks WHERE text LIKE '%灰色箱子%'")
    .get();
  assert.equal(
    index.recallMetadata({ candidates: [replaced] }).rows.get(replaced.id).importance,
    5,
  );
  assert.equal(f.modelCalls(), 0);
});

test("derived recall ranking and historical repair are bounded and separate from explicit native metadata", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const { MemorySearchIndex } = require("../app/agent-service/shoggoth-memory/search-index.cjs");
  const { core } = require("../app/agent-service/shoggoth-memory/host.cjs");
  const {
    fileTags,
    sessionTags,
    fileRanges,
    tagsForRange,
  } = require("../app/agent-service/shoggoth-memory/recall-tags.cjs");
  const { workspaceMemoryRef } = require("../app/agent-service/memory-workspace");
  const dir = workspaceMemoryRef("/w/dir"),
    git = workspaceMemoryRef("git:/w/.git");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const make = (id, content, scope, refs = []) => ({
    id,
    content,
    memoryPath: "MEMORY.md",
    fileHash: "file",
    scope,
    status: "active",
    startLine: 1 + id * 3,
    endLine: 3 + id * 3,
    confidence: 1,
    sensitivity: "normal",
    sourceRefs: ["user-edit:id", ...refs],
  });
  const notes = [
    make(0, "我要求原图必须先备份。", "agent"),
    make(1, "原图在资料夹。", "agent"),
    make(2, "原图的项目编号是朱雀。", "project", [dir, git]),
    make(3, "我要求原图必须加水印。", "workspace", [dir]),
  ];
  assert.deepEqual(fileTags(make(0, "我也在这个项目。", "user", [dir])), {
    importance: 5,
    projectKey: null,
  });
  assert.deepEqual(fileTags({ ...notes[0], sourceRefs: ["untrusted:external"] }), {
    importance: 5,
    projectKey: null,
  });
  assert.deepEqual(fileTags({ ...notes[0], confidence: 0.5 }), { importance: 5, projectKey: null });
  const legacy = make(4, "我要求这个项目的原图先备份。", "agent");
  legacy.sourceRefs = ["event:prior"];
  const verify = () => ({ exact: true, projectKey: git });
  assert.deepEqual(fileTags(legacy, verify), { importance: 8, projectKey: git });
  assert.deepEqual(
    fileTags(legacy, () => null),
    { importance: 5, projectKey: null },
  );
  assert.equal(fileTags({ ...legacy, content: "我要求原图必须先备份。" }, verify).projectKey, null);
  assert.deepEqual(tagsForRange(fileRanges(notes), 2, 8), { importance: 5, projectKey: null });
  const index = new MemorySearchIndex({
    host: { profileId: A, assertCurrent() {} },
    backgroundSync: false,
    recallSource: { entries: () => notes, session: () => sessionTags("/w/dir") },
  });
  index.db = db;
  index.admitSchema(db, "trigram");
  index.autoRecall.setup(db);
  db.exec(
    "PRAGMA foreign_keys=ON; INSERT INTO memory_index_sources VALUES (1,'MEMORY.md','memory','file',10,100),(2,'sessions/a.jsonl','sessions','session',20,100)",
  );
  const put = db.prepare("INSERT INTO memory_index_chunks VALUES(NULL,?,?,?,?,?,?,?, ?,?,10)");
  for (const item of notes)
    put.run(
      String(item.id),
      "MEMORY.md",
      "memory",
      item.startLine + 1,
      item.endLine + 1,
      "hash" + item.id,
      "mock-vector",
      item.content,
      new Uint8Array([1, 2]),
    );
  for (let i = 4; i < 134; i++)
    put.run(
      String(i),
      "sessions/a.jsonl",
      "sessions",
      i,
      i,
      "s" + i,
      "mock-vector",
      "example",
      new Uint8Array([1]),
    );
  db.prepare("INSERT INTO memory_index_chunk_recall_metadata VALUES('3',3,'approved',?)").run(dir);
  const chunks = db.prepare("SELECT * FROM memory_index_chunks ORDER BY id").all();
  const read = () => index.recallMetadata({ candidates: chunks }).rows;
  const hints = index.autoRecall;
  hints.admit(chunks.slice(0, 2), index.recallMetadata({ candidates: chunks }, true).rows);
  assert.equal(read().get("0").importance, 8);
  assert.equal(await hints.batch(), true);
  assert.equal(db.prepare("SELECT count(*) n FROM memory_auto_recall").get().n, 128);
  assert.equal(await hints.batch(), false);
  assert.equal(db.prepare("SELECT count(*) n FROM memory_auto_recall").get().n, 134);
  hints.live.clear();
  const metadata = read();
  assert.equal(metadata.get("1").importance, 5);
  assert.equal(metadata.get("1").project_key, null);
  assert.equal(metadata.get("2").project_key, git);
  assert.equal(metadata.get("3").importance, 3);
  assert.equal(metadata.get("3").triggers, "approved");
  assert.equal(metadata.get("3").project_key, dir);
  assert.equal(metadata.get("133").project_key, dir);
  assert.equal(index.recallMetadata({ candidates: chunks }, true).rows.get("2").project_key, null);
  const before = db.prepare("SELECT total_changes() n").get().n;
  assert.equal(await hints.batch(), false);
  assert.equal(db.prepare("SELECT total_changes() n").get().n, before);
  assert.deepEqual(db.prepare("SELECT * FROM memory_index_chunks ORDER BY id").all(), chunks);
  const vector = chunks
    .filter((c) => c.source === "memory")
    .map((c) => ({
      id: c.id,
      source: c.source,
      path: c.path,
      startLine: c.start_line,
      endLine: c.end_line,
      snippet: c.text,
      vectorScore: 0.7,
      importance: metadata.get(c.id).importance,
      projectKey: metadata.get(c.id).project_key,
    }));
  const rank = (activeProjectKeys) =>
    core.mergeHybridResults({
      vector,
      keyword: [],
      vectorWeight: 1,
      textWeight: 0,
      activeProjectKeys,
      mmr: { enabled: false },
      temporalDecay: { enabled: false },
    });
  const scores = (rows) =>
    new Map(rows.map((r) => [vector.find((v) => v.startLine === r.startLine).id, r.score]));
  const same = scores(await rank([git])),
    other = scores(await rank([dir]));
  assert.ok(same.get("0") > same.get("1") && same.get("1") > same.get("3"));
  assert.ok(same.get("2") > same.get("1") && other.get("2") < other.get("1"));
  // The file renderer emits the exact directory. Use its repository alias
  // only for ranking, then recover the source annotations for downstream use.
  db.prepare("INSERT INTO memory_index_chunk_recall_metadata VALUES('2',NULL,NULL,?)").run(dir);
  assert.equal(index.recallMetadata({ candidates: chunks }, true).rows.get("2").project_key, dir);
  assert.equal(read().get("2").project_key, git);
  const receipts = hints.restoreDeclared(vector);
  assert.equal(receipts[0].importance, undefined);
  assert.equal(receipts[2].projectKey, dir);
  assert.equal(receipts[3].importance, 3);
  db.prepare("DELETE FROM memory_index_chunk_recall_metadata WHERE chunk_id='2'").run();
  db.exec("UPDATE memory_index_sources SET hash='edited' WHERE source='memory'");
  assert.equal(read().get("2").project_key, null);
  await hints.batch();
  assert.equal(read().get("0").importance, 5);
  db.exec("DELETE FROM memory_index_chunks WHERE id='2'");
  assert.equal(db.prepare("SELECT 1 FROM memory_auto_recall WHERE id='2'").get(), undefined);
});
