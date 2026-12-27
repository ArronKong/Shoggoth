"use strict";
const assert = require("node:assert/strict"), test = require("node:test");
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { fixture, A } = require("./fixtures/memory-repair-fixture.cjs");
const { createAgentService } = require("../app/agent-service/server");
const { startAgentServiceProcess } = require("../app/agent-service");
const { EventEmitter } = require("node:events");
const classify = require("../app/agent-service/shoggoth-memory/profile-classification.cjs");
const { UserCognition } = require("../app/agent-service/shoggoth-memory/user-cognition.cjs");
const startMs = Date.parse("2026-12-01T08:00:00Z");
const fact = "做产品插图时，我喜欢浅色背景。";
const save = (m, profileId, content) => m.propose({ profileId, classification: "explicit", content, scope: "user",
  sourceRefs: ["user-edit:" + crypto.randomUUID()] });
function withoutRolloutFlags(t) {
  for (const key of ["SHOGGOTH_SHARED_USER_PROFILE", "SHOGGOTH_PROFILE_HISTORY", "SHOGGOTH_PROFILE_FACETS", "SHOGGOTH_PROFILE_SELECTION"]) {
    const value = process.env[key];
    delete process.env[key];
    t.after(() => { if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  }
}
async function legacy(t, seed) {
  let next;
  const stop = async () => { if (next) { await next.stop({ notify: false }); next = null; } };
  t.after(stop);
  const f = await fixture(t, { startMs }), { B, owner, service } = f;
  const paths = owner.paths;
  await save(owner, A, fact); await save(owner, B, fact);
  await save(owner, B, "只告诉你，我喜欢蓝色。");
  await save(owner, A, "内部周会固定上午。");
  await save(owner, B, "内部周会固定下午。");
  const removed = await save(owner, A, "我喜欢午夜跑步。");
  await owner.delete({ profileId: A, id: removed.id });
  await seed?.(f);
  const files = [A, B].map(id => path.join(owner.store.workspace(id), "USER.md"));
  const original = files.map(file => fs.readFileSync(file, "utf8"));
  await service.stop({ notify: false });
  const boot = async (version, sharedUserProfile, config = {}) => {
    await stop();
    next = createAgentService({ paths, version, prewarmMcpAuth: false, sharedUserProfile,
      memorySharingFeatureReady: true, memoryCoreConfig: { memory: { search: { provider: "none" } }, ...config },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() },
      runtimeManager: { async acquire() { assert.fail("no startup inference"); }, async stop() {},
        // The stub owns teardown too, including the separate catalog process.
        async stopAll() { await next.runtimePool.stopAll(); } } });
    await next.start();
    return next.memoryEngine;
  };
  return { boot, stop, files, original, B, paths };
}
test("an explicit opt-out or shadow rollout remains local until the default is restored", async t => {
  withoutRolloutFlags(t);
  const { boot, files, original } = await legacy(t);
  for (const mode of ["0", "shadow"]) {
    process.env.SHOGGOTH_SHARED_USER_PROFILE = mode;
    const engine = await boot("1.4.0");
    assert.equal(engine.cognition, null);
    assert.equal(engine.sharedUserProfile, mode === "shadow" ? mode : false);
    assert.deepEqual(files.map(file => fs.readFileSync(file, "utf8")), original);
  }
  delete process.env.SHOGGOTH_SHARED_USER_PROFILE;
  const first = await boot("1.4.0");
  const user = first.cognition.user;
  process.env.SHOGGOTH_SHARED_USER_PROFILE = "0";
  assert.equal((await boot("1.4.0")).cognition.user, user);
});
test("a damaged withdrawal ledger defers default conversion and retries once repaired", async t => {
  withoutRolloutFlags(t);
  const { boot, stop, files, original, paths, B } = await legacy(t);
  const file = path.join(paths.agentsDir, A, "memory", "recall-policy.jsonl");
  const good = fs.readFileSync(file);
  fs.appendFileSync(file, "damaged\n");
  const m = await boot("1.4.0");
  assert.equal(m.cognition, null);
  assert.equal(m.viewStatus(A).code, "RECALL_POLICY_UNAVAILABLE");
  assert.equal(m.viewStatus(B).stale, false);
  assert.deepEqual(files.map(name => fs.readFileSync(name, "utf8")), original);
  await stop();
  fs.writeFileSync(file, good);
  const c = (await boot("1.4.0")).cognition;
  assert.equal(c.migration.duplicates, 1);
  assert.doesNotMatch(c.text, /午夜|只告诉你/);
});
const checkedConfig = config => require("../app/agent-service/native-memory-config-protocol")
  .validateNativeMemoryConfigProjection({ revision: 0, config }).config;
test("a restriction on the full handwritten entry protects even its earlier chunks during migration", async t => {
  withoutRolloutFlags(t);
  const { files, boot } = await legacy(t);
  const long = "- 我喜欢紫杉书架。" + "每周整理一次书架。".repeat(260) + "请保密。";
  fs.appendFileSync(files[0], "\n" + long + "\n- 我喜欢深绿色，请替我保密。\n- 我喜欢陶土花瓶。\n");
  const before = await boot("1.3.0", false);
  const pieces = before.store.list(A, { scope: "user", status: "active" });
  assert.ok(pieces.some(r => r.content.includes("紫杉书架") && !r.content.includes("请保密") && r.authorityText.includes("请保密")));
  const owner = (await boot("1.4.0")).cognition;
  assert.match(owner.text, /陶土花瓶/);
  assert.doesNotMatch(owner.text, /紫杉书架|整理一次书架|深绿色/);
});
test("a plain multiline profile section keeps its trailing privacy restriction across chunks", async t => {
  const { files, boot } = await legacy(t);
  const plain = "我喜欢柳木书桌。\n" + "每天整理一次桌面。\n".repeat(260) + "请保密。";
  fs.appendFileSync(files[0], "\n## 手写\n" + plain + "\n## 其他\n我喜欢青瓷花瓶。\n");
  const before = await boot("1.3.0", false);
  assert.ok(before.store.list(A).some(r => r.content.includes("柳木书桌") && !r.content.includes("请保密")));
  const c = (await boot("1.4.0")).cognition;
  assert.match(c.text, /青瓷花瓶/);
  assert.doesNotMatch(c.text, /柳木书桌|整理一次桌面/);
});
test("full nightly prompt excludes local-only sources including retired agents", async t => {
  withoutRolloutFlags(t);
  let input;
  const own = "我喜欢玉色的瓷杯。";
  const { boot, B } = await legacy(t, async f => {
    await save(f.owner, f.B, own);
    const s = f.session(), key = crypto.randomUUID();
    f.service.chatSessionStore.requestBinding(s.sessionKey, key, f.now());
    f.service.chatSessionStore.completeBinding(s.sessionKey, key, crypto.randomUUID());
    input = f.turn("帮我整理今天的清单。", s);
    f.service.workDispatcher.transition(input.run.id, "completed");
  });
  const config = checkedConfig({ agents: { entries: { [B]: { memory: { textModel: { source: "local" } } } } } });
  const m = await boot("1.4.0", undefined, config), review = m.insights.review;
  m.reviewBudget = () => 64000;
  const rows = review.recall.scanEligibleSession({ profileId: A, sessionId: input.session.id, afterSeq: 0,
    limit: 10, completedOnly: true }).events.map(row => ({ ...row, sessionId: input.session.id, sessionKey: input.session.sessionKey }));
  assert.ok(rows.some(row => row.eventId === input.event.id));
  const prompts = [];
  review.generate = async ({ prompt, assertCurrent }) => {
    assertCurrent(); prompts.push(prompt);
    return { text: JSON.stringify({ operations: [], historyFacets: [] }) };
  };
  for (const retired of [false, true]) {
    if (retired) m.cognition.retireActor(B);
    await review.reviewRows({ profileId: A, workspace: input.session.workspace, rows, nightly: true });
    assert.ok(prompts.at(-1).includes(fact));
    assert.ok(!prompts.at(-1).includes(own), "protected reference in review, retired=" + retired);
  }
  assert.equal(prompts.length, 2);
});
test("nightly review respects the source agent's local-only model policy", async t => {
  withoutRolloutFlags(t);
  const own = "我喜欢苔藓绿色的窗帘。";
  const { boot, B } = await legacy(t, f => save(f.owner, A, own));
  const config = checkedConfig({ agents: { entries: { [A]: { memory: { textModel: { source: "local" } } } } } });
  const m = await boot("1.4.0", undefined, config);
  m.reviewBudget = () => 64000;
  assert.match(m.cognition.text, /苔藓绿色/);
  const job = classify.prepare(m, B, "scheduled", true);
  assert.ok(job.prompt.includes(fact), "the independent authorized copy remains eligible");
  assert.ok(!job.prompt.includes(own), "no history from a local-only source");
  job.release();
});
test("disabled search uses the supported configuration and keeps the original file", async t => {
  withoutRolloutFlags(t);
  const { boot, files, original, B } = await legacy(t);
  const config = checkedConfig({ agents: { entries: { [B]: { memory: { search: { enabled: false } } } } } });
  const m = await boot("1.4.0", undefined, config);
  assert.equal(m.cognition.enabled(B), false);
  assert.equal(m.cognition.migration.duplicates, 0);
  assert.equal(fs.readFileSync(files[1], "utf8"), original[1]);
  assert.equal(m.cognition.choose({ profileId: B, query: "产品插图", mainSession: true }).length, 0);
});
test("disabled memory is excluded without retiring the Agent's old original", async t => {
  withoutRolloutFlags(t);
  const { boot, files, original, B } = await legacy(t);
  const m = await boot("1.4.0", undefined, { agents: { entries: { [B]: { memory: { enabled: false } } } } });
  assert.equal(m.cognition.enabled(B), false);
  assert.equal(m.cognition.migration.duplicates, 0);
  assert.equal(fs.readFileSync(files[1], "utf8"), original[1]);
  assert.doesNotMatch(m.cognition.text, /下午|只告诉你/);
  assert.equal(m.cognition.choose({ profileId: B, query: "产品插图", mainSession: true }).length, 0);
});
test("the original conversation citation with a remember prefix is eligible for automatic backfill", async t => {
  withoutRolloutFlags(t);
  const content = "我喜欢读侦探小说。", quote = "请记住，" + content;
  const { boot } = await legacy(t, async f => {
    const { ConversationMemoryService } = require("../app/agent-service/conversation-memory-service");
    const memory = new ConversationMemoryService({
      memoryEngine: f.owner, memoryStore: f.owner.store, transcriptStore: f.service.transcriptStore,
      chatSessionStore: f.service.chatSessionStore, memoryProvenanceService: f.service.memoryProvenanceService,
      getRunSessionKey: run => run.sourceId
    });
    const session = f.session(), id = crypto.randomUUID();
    f.service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
    f.service.chatSessionStore.completeBinding(session.sessionKey, id, crypto.randomUUID());
    const input = f.turn(quote, session);
    const args = { sourceId: session.sessionKey, source: "chat", scope: "user", classification: "explicit", content, sourceQuote: quote };
    const result = await memory.write("memory_save", A, args, { binding: memory.bind("memory_save", args, input.run), operationId: crypto.randomUUID() });
    assert.equal(result.saved, true);
    f.service.workDispatcher.transition(input.run.id, "completed");
  });
  const m = await boot("1.4.0"), c = m.cognition;
  const record = c.records.find(r => r.content === content);
  assert.ok(record);
  assert.notEqual(record.origins[0].quoteHash, record.hash);
  const job = classify.prepare(m, A, "scheduled", true, undefined, 64000);
  const rows = JSON.parse(job.prompt.split("\n").at(-1)).historyCandidates;
  const candidate = rows.find(item => item.text === content);
  assert.ok(candidate);
  job.complete([{ ref: candidate.ref, facets: [{ facet: "04", span: "all" }] }]);
  assert.equal(c.byId.get(record.id).labels[0].facet, "04");
  assert.equal(c.byId.get(record.id).lastConfirmedAt, record.lastConfirmedAt);
});
test("same old data on restart, app replacement and version jump, missing index, receipts and rollback of an old file", async t => {
  withoutRolloutFlags(t);
  const reports = [];
  for (const [from, to] of [["1.3.0", "1.4.0"], ["1.3.0-manual", "1.4.0"], ["1.0.0", "1.4.0"]]) {
    const { boot, stop, files, B } = await legacy(t);
    const previous = await boot(from, false);
    assert.equal(previous.cognition, null);
    const m = await boot(to), c = m.cognition;
    assert.ok(c, "the new Service must convert existing users without a flag");
    assert.equal(c.summary().active, 3);
    assert.equal(c.summary().conflicts, 2);
    assert.equal(c.summary().pending, 3);
    assert.equal(c.migration.duplicates, 1);
    assert.equal(c.summary().excluded, 1);
    for (const file of files) assert.equal(fs.readFileSync(file, "utf8"), "# User\n\n");
    const rows = c.records.map(r => [r.content, r.time.recorded, r.origins.length, r.conflicts.length]).sort();
    reports.push([rows, c.summary()]);
    const old = c.records.find(r => r.content === fact);
    const backup = c.text;
    assert.equal(old.origins.length, 2);
    assert.doesNotMatch(backup, /午夜|只告诉你/);
    m.reviewBudget = () => 64000;
    const job = classify.prepare(m, A, "scheduled", true);
    job.complete([{ ref: "h1", facets: [{ facet: "04", span: [0, fact.length] }] }]);
    assert.equal(c.summary().pending, 2);
    c.db.exec("DROP TABLE profile_facet_index");
    const again = await boot(to);
    assert.equal(again.cognition.user, c.user);
    assert.equal(again.cognition.revision, c.revision);
    assert.equal(again.cognition.summary().pending, 2);
    assert.equal(again.cognition.db.prepare("SELECT count(*) n FROM profile_facet_index").get().n, 1);
    const action = (actor, params) => again.cognition.manage({ actor: { backendId: "shoggoth", agentId: actor }, profileId: actor,
      expectedRevision: again.cognition.revision, operationId: crypto.randomUUID(), ...params });
    const edited = action(B, { action: "update", id: old.id, content: "做产品插图时，我喜欢深色背景。" });
    const changed = edited.items.find(r => r.entryId === old.entryId);
    action(A, { action: "delete", id: changed.id });
    const committed = again.cognition.revision;
    await stop();
    fs.writeFileSync(c.file, backup);
    const restored = await boot(from, false);
    assert.equal(restored.cognition.revision, committed);
    assert.equal(restored.cognition.summary().active, 2);
    assert.equal(restored.cognition.metrics.recoveredFiles, 1);
    assert.doesNotMatch(restored.cognition.text, /插图|午夜/);
    assert.match(restored.cognition.text, /内部周会/);
    assert.equal(restored.cognition.db.prepare("SELECT count(*) n FROM profile_facet_index").get().n, 0);
    assert.equal(restored.cognition.db.prepare("SELECT count(*) n FROM profile_receipts").get().n, committed);
    await stop();
  }
  assert.deepEqual(reports[1], reports[0]); assert.deepEqual(reports[2], reports[0]);
});
test("desktop startup defaults migrate once and classify old facts inside the first ordinary nightly review", async t => {
  withoutRolloutFlags(t);
  let running;
  const stop = async () => {
    if (running) await running.stop({ notify: false });
    running = undefined;
  };
  t.after(stop);
  const f = await fixture(t, { sharedUserProfile: false, startMs: Date.now() - 60_000 });
  const { owner, B } = f;
  const old = await save(owner, A, fact);
  await save(owner, B, fact);
  await save(owner, B, "只告诉你，我喜欢蓝色。");
  await save(owner, B, "我喜欢深绿色，请保密。");
  const note = await f.saveForeign("我喜欢手工陶艺。");
  const s = f.session(), binding = crypto.randomUUID();
  f.service.chatSessionStore.requestBinding(s.sessionKey, binding, f.now());
  f.service.chatSessionStore.completeBinding(s.sessionKey, binding, crypto.randomUUID());
  const input = f.turn("帮我把这个标题改短一点。", s);
  f.service.workDispatcher.transition(input.run.id, "completed");
  await f.service.stop({ notify: false });
  const start = async version => {
    await stop();
    running = await startAgentServiceProcess({
      paths: owner.paths, version, builtinCliProfiles: false, prewarmMcpAuth: false,
      homeDirectory: f.root, parentEnv: { HOME: f.root, PATH: process.env.PATH }, signalEmitter: new EventEmitter(),
      safeStorage: { isEncryptionAvailable: () => true, encryptString: v => Buffer.from(v), decryptString: v => v.toString() },
      runtimeManager: { async acquire() { assert.fail("startup must not request a model"); }, async stop() {},
        async stopAll() { await running?.runtimePool.stopAll(); } }
    });
    return running.memoryEngine;
  };
  const m = await start("1.4.0"), c = m.cognition;
  assert.ok(c, "the desktop launcher must not turn a missing flag into false");
  assert.equal(c.summary().pending, 1);
  assert.equal(c.summary().active, 1);
  assert.equal(c.records[0].origins.length, 2);
  assert.equal(c.migration.duplicates, 1);
  assert.equal(c.summary().excluded, 2);
  assert.doesNotMatch(c.text, /只告诉你|深绿色|请保密/);
  assert.ok(m.store.list(B).some(r => r.id === note.id));
  assert.ok(!m.store.list(A).some(r => r.id === note.id));
  assert.deepEqual(c.choose({ profileId: B, query: "做产品插图用什么背景？", mainSession: true }).map(r => r.content), [fact]);
  assert.ok(m.maintenance.schedule(running.productStore.getAgentProfile(A)));
  const calls = [];
  m.insights.review.generate = async ({ prompt, prepareReview, assertCurrent }) => {
    const text = prepareReview ? prepareReview(64000) : prompt;
    assertCurrent();
    calls.push(JSON.parse(text.split("\n").at(-1)).historyCandidates);
    return { text: JSON.stringify({ operations: [], historyFacets: [{ ref: "h1", facets: [{ facet: "04", span: "all" }] }] }) };
  };
  const result = await m.beforeNightlyDream(A, {});
  assert.equal(result.chunks, 1);
  assert.deepEqual(calls, [[{ ref: "h1", text: fact }]]);
  assert.equal(c.summary().pending, 0);
  assert.equal(c.records[0].labels[0].facet, "04");
  assert.equal(c.records[0].content, old.content);
  assert.equal((await m.beforeNightlyDream(A, {})).chunks, 0);
  assert.equal(calls.length, 1);
  const revision = c.revision;
  const again = await start("1.4.1");
  assert.equal(again.cognition.user, c.user);
  assert.equal(again.cognition.revision, revision);
  assert.equal(again.cognition.summary().pending, 0);
  assert.equal(again.cognition.records[0].labels[0].facet, "04");
  assert.equal(again.cognition.db.prepare("SELECT count(*) n FROM profile_receipts WHERE reason='migration'").get().n, 1);
});
test("crash after intent, file replacement, transaction and before publication rolls forward exactly once", async t => {
  const { boot, B } = await legacy(t);
  let m = await boot("1.4.0", true);
  for (const point of ["finish", "syncIndex", "checkpoint", "load"]) {
    const c = m.cognition, revision = c.revision;
    const content = "我喜欢" + point + "图案的风筝。";
    c[point] = () => { throw Error("power loss at " + point); };
    await assert.rejects(save(m, B, content), /power loss/);
    assert.throws(() => c.document());
    m = await boot("1.4.0");
    assert.equal(m.cognition.user, c.user);
    assert.equal(m.cognition.revision, revision + 1, point);
    assert.equal(m.cognition.owner().pending, null);
    assert.equal(m.cognition.records.filter(r => r.content === content).length, 1);
    assert.equal(m.cognition.db.prepare("SELECT count(*) n FROM profile_receipts").get().n, revision + 1);
  }
});
test("preflight backup failure leaves originals unchanged, roll back of metadata or unsupported formats never opens an empty profile", async t => {
  const { boot, stop, files, original } = await legacy(t);
  const originalBackup = UserCognition.prototype.backup;
  try {
    UserCognition.prototype.backup = () => { throw Object.assign(Error("backup denied"), { code: "EACCES" }); };
    await assert.rejects(boot("1.4.0", true));
    for (const mode of [false, "shadow"]) {
      assert.equal((await boot("1.4.0", mode)).cognition, null);
      assert.deepEqual(files.map(file => fs.readFileSync(file, "utf8")), original);
    }
  } finally { UserCognition.prototype.backup = originalBackup; }
  assert.deepEqual(files.map(file => fs.readFileSync(file, "utf8")), original);
  const m = await boot("1.4.0", true), c = m.cognition;
  c.db.exec("UPDATE profile_owner SET format=9000");
  await stop();
  const before = fs.readFileSync(c.file, "utf8");
  await assert.rejects(boot("1.4.0"));
  assert.equal(fs.readFileSync(c.file, "utf8"), before);
});
test("an unavailable derived index never rolls back withdrawals, recovery revalidates the current version", async t => {
  const f = await fixture(t, { startMs, sharedUserProfile: true });
  const m = f.owner, c = m.cognition;
  const first = await f.saveUser(fact);
  const original = c.rebuild;
  c.rebuild = () => { throw Error("unavailable derived index"); };
  await m.delete({ profileId: f.B, id: first.id });
  assert.equal(c.summary().indexLag, 1);
  assert.equal(c.summary().pending, 0);
  assert.doesNotMatch(c.text, /插图/);
  assert.equal(c.choose({ profileId: A, query: "做产品插图", mainSession: true }).length, 0);
  m.reviewBudget = () => 64000;
  assert.equal(classify.prepare(m, A, "scheduled", true).complete, undefined);
  c.rebuild = original;
  assert.equal(classify.prepare(m, A, "scheduled", true).complete, undefined);
  assert.equal(c.indexLag, false);
  assert.equal(c.db.prepare("SELECT count(*) n FROM profile_queue").get().n, 0);
});
