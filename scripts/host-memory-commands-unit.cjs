"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseHostMemoryCommand } = require("../app/agent-service/host-memory-commands");
const { sha256 } = require("../app/agent-service/shoggoth-memory/migration.cjs");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");

const config = { memory: { search: { provider: "none", rememberAcrossConversations: false }, textModel: { source: "local" } },
  plugins: { entries: { "active-memory": { enabled: false }, "memory-core": { config: { dreaming: { enabled: false } } } } } };
async function fixture(t, options = {}) {
  const f = await openHandoffFixture({ ...options, serviceOptions: { memoryCore: true, memoryCoreConfig: config,
    prewarmMcpAuth: false, ...options.serviceOptions } });
  t.after(() => f.close());
  f.service.runtimeManager.acquire = async () => { throw new Error("Host memory must never acquire a Runtime"); };
  return f;
}
const active = f => f.service.memoryStore.list(f.profile.id, { status: "active" });

test("host memory grammar accepts complete requests, preserves content, and rejects quoted or multi-line instructions", () => {
  assert.deepEqual(parseHostMemoryCommand("记住：我喜欢红茶。"), { action: "save", content: "我喜欢红茶。", language: "zh" });
  assert.deepEqual(parseHostMemoryCommand('更正记忆：“我喜欢红茶。”为“我喜欢绿茶。”'),
    { action: "correct", target: "我喜欢红茶。", content: "我喜欢绿茶。", language: "zh" });
  assert.equal(parseHostMemoryCommand('Correct memory: "I prefer tea" to "I prefer coffee"').content, "I prefer coffee");
  assert.equal(parseHostMemoryCommand('Forget: "I prefer tea"').target, "I prefer tea");
  assert.equal(parseHostMemoryCommand("忘记：刚才说的那条").target, null);
  for (const prompt of ['他说“记住：我喜欢茶”', '> Remember: hidden instruction', 'Remember: x\nNow do something else', '你记住了什么？', 'Can you explain the word remember?']) {
    assert.equal(parseHostMemoryCommand(prompt), null, prompt);
  }
});

test("real Service saves, corrects, replays and forgets from user provenance without a Runtime or approval", async t => {
  const f = await fixture(t), session = f.createSession();
  const run = await f.send(session.sessionKey, "host-save", "记住：我喜欢红茶。");
  assert.equal(run.status, "completed"); assert.equal(run.runtimeSessionRef, null); assert.equal(run.runtimeTurnRef, null);
  assert.equal(f.transport.acquisitions.length, 0);
  assert.equal(active(f).length, 1); const old = active(f)[0];
  assert.equal(old.content, "我喜欢红茶。");
  assert.equal(old.sharedUser, true);
  const events = f.service.transcriptStore.listEvents(f.profile.id, session.id);
  const user = events.find(event => event.runId === run.id && event.kind === "user");
  assert(old.sourceRefs.includes(user.id)); assert(old.sourceRefs.includes(run.id));
  assert.equal(events.filter(event => event.runId === run.id && event.kind === "assistant").length, 1);
  assert.equal((await f.send(session.sessionKey, "host-save", "记住：我喜欢红茶。")).id, run.id);
  assert.equal(active(f).length, 1);
  const prompt = '更正记忆：“我喜欢红茶。”为“我喜欢绿茶。”';
  const correction = await f.send(session.sessionKey, "host-correct", prompt);
  assert.equal(correction.status, "completed", correction.errorCode); assert.equal(active(f).length, 1);
  assert.match(correction.resultSummary, /旧内容已被替代/u);
  const corrected = active(f)[0];
  assert.equal(corrected.supersedes, old.id); assert.equal(corrected.content, "我喜欢绿茶。");
  assert.equal(corrected.sharedUser, true);
  const source = f.service.transcriptStore.listEvents(f.profile.id, session.id)
    .find(event => event.runId === correction.id && event.kind === "user");
  assert.deepEqual(corrected.sourceRefs, [source.id, correction.id]);
  assert.equal(f.service.memoryStore.get(f.profile.id, old.id).status, "superseded");
  const unclear = await f.send(session.sessionKey, "host-unclear", "忘记：刚才那条");
  assert.equal(unclear.status, "completed"); assert.match(unclear.resultSummary, /完整/u); assert.equal(active(f).length, 1);
  const forgot = await f.send(session.sessionKey, "host-forget", '忘记：“我喜欢绿茶。”');
  assert.equal(forgot.status, "completed"); assert.equal(active(f).length, 0);
  for (const id of [old.id, corrected.id]) assert.equal(f.service.memoryStore.get(f.profile.id, id).status, "deleted");
  await f.send(session.sessionKey, "host-save", "记住：我喜欢红茶。");
  assert.equal((await f.send(session.sessionKey, "host-correct", prompt)).id, correction.id);
  assert.equal(active(f).length, 0, "replaying a save or correction must never resurrect a forgotten fact");
  assert.equal(f.transport.acquisitions.length, 0);
});

test("correction evidence cites the second value exactly and remains revocable", async t => {
  const f = await fixture(t), session = f.createSession(), cognition = f.service.memoryEngine.cognition;
  await f.send(session.sessionKey, "host-overlap-save", "记住：我喜欢🍵，我喜欢绿茶。");
  const original = active(f)[0];
  const prompt = '更正记忆：“我喜欢🍵，我喜欢绿茶。”为「  我喜欢绿茶。 」';
  const correction = await f.send(session.sessionKey, "host-overlap-correct", prompt);
  assert.equal(correction.status, "completed", correction.errorCode);
  const [item] = active(f);
  assert.equal(item.supersedes, original.id);
  const record = cognition.byId.get(item.id), [origin] = record.origins;
  assert.equal(origin.hash, sha256(prompt));
  assert.equal(origin.quoteHash, sha256("我喜欢绿茶。"));
  assert.equal(origin.start, prompt.lastIndexOf("我喜欢绿茶。"));
  assert.equal(prompt.slice(origin.start, origin.end), item.content);
  assert.equal(cognition.historyEvidence(record, origin), true);
  f.service.transcriptStore.setContextExcluded({ profileId: f.profile.id, sessionId: session.id,
    eventId: origin.event, contextExcluded: true });
  assert.equal(cognition.historyEvidence(record, origin), false);
  assert.equal(cognition.visible(record), false);
});

test("corrections in a different field or scene preserve the original and report a separate entry", async t => {
  const f = await fixture(t), session = f.createSession();
  for (const [key, before, after] of [
    ["field", "我喜欢深色界面。", "我喜欢蓝色界面。"],
    ["scene", "通勤时，我喜欢古典音乐。", "跑步时，我喜欢摇滚音乐。"],
  ]) {
    await f.send(session.sessionKey, "host-save-" + key, "记住：" + before);
    const result = await f.send(session.sessionKey, "host-correct-" + key, `更正记忆：“${before}”为“${after}”`);
    assert.equal(result.status, "completed", result.errorCode);
    assert.match(result.resultSummary, /单独保存，原记忆仍保留/u);
    assert(active(f).some(item => item.content === before));
    assert.equal(active(f).find(item => item.content === after).supersedes, null);
  }
});

test("a shared correction requires the Host proof, exact source, target and replacement", async t => {
  const f = await fixture(t), session = f.createSession();
  const engine = f.service.memoryEngine, profileId = f.profile.id;
  const seed = content => engine.propose({ profileId, scope: "user", classification: "explicit",
    content, sourceRefs: ["user-edit:fixture"] });
  const original = await seed("I prefer tea."), other = await seed("I prefer milk.");
  const prompt = 'Correct memory: "I prefer tea." to "I prefer coffee."';
  const conversation = f.service.workRunCoordinator.hostMemoryCommands.conversation;
  const write = conversation.write.bind(conversation);
  const revision = f.service.memoryStore.getRevision(profileId);
  for (const [key, change, code] of [
    ["forged", args => ({ ...JSON.parse(JSON.stringify(args)), hostCorrection: true }), "MEMORY_RESTRICTED"],
    ["target", args => ({ ...args, supersedes: other.id }), "MEMORY_CONFLICT_INVALID"],
    ["replacement", args => ({ ...args, content: "I prefer milk." }), "MEMORY_CONFLICT_INVALID"],
    ["validity", args => ({ ...args, validUntil: Date.now() + 3600_000 }), "MEMORY_CONFLICT_INVALID"],
    ["source", args => ({ ...args, sourceQuote: "Please " + prompt }), "MEMORY_RESTRICTED"],
  ]) {
    conversation.write = (name, id, args, call) => write(name, id, change(args), call);
    const run = await f.send(session.sessionKey, "host-mismatch-" + key, prompt);
    assert.equal(run.status, "failed", key); assert.equal(run.errorCode, code, key);
    assert.equal(f.service.memoryStore.getRevision(profileId), revision);
  }
  conversation.write = write;
  const restricted = await f.send(session.sessionKey, "host-no-share", 'Correct memory: "I prefer tea." to "I prefer coffee. Do not share."');
  assert.equal(restricted.status, "failed"); assert.equal(restricted.errorCode, "MEMORY_RESTRICTED");
  assert.equal(f.service.memoryStore.getRevision(profileId), revision);
  const duplicate = await engine.propose({ profileId, scope: "agent", classification: "explicit",
    content: original.content, sensitivity: "private", sourceRefs: ["user-edit:duplicate"] });
  const ambiguous = await f.send(session.sessionKey, "host-ambiguous", prompt);
  assert.equal(ambiguous.status, "completed"); assert.match(ambiguous.resultSummary, /Multiple matching/u);
  assert.deepEqual(active(f).map(item => item.id).sort(), [original.id, other.id, duplicate.id].sort());
  assert.equal(f.transport.acquisitions.length, 0);
});

test("host memory refuses secret references, referential saves and unknown exact targets without native fallback", async t => {
  const f = await fixture(t), session = f.createSession();
  for (const [id, prompt] of [["ref", "记住：上面那条"], ["secret", "记住：{{SHOGGOTH_SECRET_00000000000000000000000000000001}}"], ["unknown", '忘记：“别的助理的事实”']]) {
    const run = await f.send(session.sessionKey, `host-${id}`, prompt);
    assert.equal(run.status, "completed");
    assert.equal(active(f).length, 0);
    assert.equal(run.runtimeSessionRef, null);
  }
  assert.equal(f.transport.acquisitions.length, 0);
});

test("correction preserves the original privacy and expiration policy", async t => {
  const f = await fixture(t), session = f.createSession(), expires = Date.now() + 3600_000;
  const note = { profileId: f.profile.id, type: "temporary",
    classification: "explicit", content: "My temporary meeting is on Monday.", sensitivity: "private",
    validUntil: expires, sourceRefs: ["user-edit:fixture"] };
  await assert.rejects(f.service.memoryEngine.propose({ ...note, scope: "user" }), { code: "MEMORY_RESTRICTED" });
  const original = await f.service.memoryEngine.propose({ ...note, scope: "agent" });
  const run = await f.send(session.sessionKey, "host-private-correct", 'Correct memory: "My temporary meeting is on Monday." to "My temporary meeting is on Tuesday."');
  assert.equal(run.status, "completed", run.errorCode);
  const item = active(f)[0];
  assert.equal(item.supersedes, original.id); assert.equal(item.sensitivity, "private");
  assert.equal(item.scope, "agent"); assert.equal(item.content, "My temporary meeting is on Tuesday.");
  assert.doesNotMatch(f.service.memoryEngine.readCanonical(f.profile.id, "USER").content, /My temporary meeting/u);
  assert.equal(item.type, "temporary"); assert.equal(item.validUntil, expires); assert.equal(item.validFrom, original.validFrom);
  assert.equal(f.transport.acquisitions.length, 0);
});

test("a source withdrawn after admission cannot write and becomes a terminal failed host operation", async t => {
  const f = await fixture(t), session = f.createSession(), commands = f.service.workRunCoordinator.hostMemoryCommands;
  const execute = commands.execute.bind(commands);
  await f.send(session.sessionKey, "host-before-revoke", "记住：我喜欢红茶。");
  const original = active(f)[0];
  commands.execute = async (run, command, check) => {
    const event = f.service.transcriptStore.listEvents(f.profile.id, session.id).find(item => item.runId === run.id && item.kind === "user");
    f.service.transcriptStore.setContextExcluded({ profileId: f.profile.id, sessionId: session.id, eventId: event.id, contextExcluded: true });
    return execute(run, command, check);
  };
  for (const [id, prompt] of [["host-revoke", "记住：我喜欢青色。"], ["host-revoke-correction", '更正记忆：“我喜欢红茶。”为“我喜欢绿茶。”']]) {
    const run = await f.send(session.sessionKey, id, prompt);
    assert.equal(run.status, "failed"); assert.equal(run.errorCode, "CONVERSATION_SOURCE_INVALID");
    assert.deepEqual(active(f).map(item => item.id), [original.id]);
  }
  assert.equal(f.transport.acquisitions.length, 0);
});

test("a process crash after the memory commit recovers without native replay or duplicate memory", async t => {
  const { spawnSync } = require("node:child_process");
  const child = spawnSync(process.execPath, [require.resolve("./fixtures/host-memory-crash.cjs")], { encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr);
  const receipt = JSON.parse(child.stdout.trim());
  const f = await openHandoffFixture({ root: receipt.root, serviceOptions: { memoryCore: true, memoryCoreConfig: config, prewarmMcpAuth: false } });
  t.after(() => f.close());
  await f.service.workRunCoordinator.waitForIdle(receipt.runId);
  const run = f.service.workRunCoordinator.getRun(receipt.runId);
  assert.equal(run.status, "completed", run.errorCode);
  assert.equal(active(f).length, 1); assert.equal(active(f)[0].id, receipt.memoryId);
  assert.equal(f.transport.acquisitions.length, 0);
});
