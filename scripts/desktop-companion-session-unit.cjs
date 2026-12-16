"use strict";

// Real registry, private Service IPC, journal, chat admission and prompt
// compilation. Only the native runtime transport is simulated.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { companionFixture } = require("./screen-companion-smoke.cjs");

async function setup(t) {
  const f = await companionFixture();
  t.after(() => f.close());
  const [agent] = await f.registry.listCompanionAgents();
  const chat = await f.registry.openCompanion({ ...agent, label: "陪伴" });
  const target = { ...chat.target, sessionKey: chat.sessionKey };
  const save = (turn) =>
    f.registry.recordCompanionVoice({ ...target, turnId: randomUUID(), ...turn });
  const read = () =>
    f.registry.getCompanionVoiceContext(target, { signal: new AbortController().signal });
  const type = (text) => f.backend.sendMessage(chat.key, text, randomUUID());
  // Codex receives history via thread/injectItems before turn/start. Inspect
  // that exact payload and clear it so a later assertion cannot reuse it.
  const injected = () => {
    const host = f.transport.hosts.get("codex");
    const items = host.lastInjectedItems?.items ?? [];
    host.lastInjectedItems = undefined;
    return items
      .filter((item) => item.role === "user")
      .flatMap((item) => item.content)
      .map((part) => part.text)
      .join("\n");
  };
  const rows = async () => (await f.backend.getHistoryPage(chat.key)).messages;
  return { ...f, chat, target, save, read, type, rows, injected };
}

test("voice and text share one journal and reach both fresh and reused native threads", async (t) => {
  const f = await setup(t);
  const config = f.service.nativeRuntimeConfig.read();
  if (!config.flags.runtimeContextLifecycleV1)
    f.service.nativeRuntimeConfig.apply({
      ...config,
      revision: config.revision + 1,
      flags: { ...config.flags, runtimeContextLifecycleV1: true },
    });
  const first = { turnId: randomUUID(), question: "展览代号是什么？", answer: "代号是银杏树。" };
  await f.save(first);
  await f.save(first);
  assert.equal(f.turns.length, 0);
  const rows = await f.rows();
  assert.deepEqual(
    rows.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.deepEqual(
    rows.map((m) => m.shoggoth.sourceEventId),
    ["companion-voice-user-" + first.turnId, "companion-voice-assistant-" + first.turnId],
  );
  assert.ok(rows.every((m) => !m.shoggoth.attachments && !m.shoggoth.runId));
  await f.type("用刚才说的代号");
  assert.match(f.injected(), /展览代号是什么？[\s\S]*代号是银杏树。/);
  assert.equal(f.turns[0].prompt, "用刚才说的代号");
  const second = { question: "海报的主题色呢？", answer: "选孔雀蓝。" };
  await f.save(second);
  const before = (await f.read()).history;
  assert.deepEqual(
    before.map((m) => m.role),
    ["user", "assistant", "user", "assistant", "user", "assistant"],
  );
  assert.deepEqual(
    before.map((m) => m.text),
    [
      first.question,
      first.answer,
      "用刚才说的代号",
      (await f.rows())[3].content[0].text,
      second.question,
      second.answer,
    ],
  );
  await f.type("沿用语音里说的主题色");
  assert.equal(f.turns[1].threadId, f.turns[0].threadId);
  const context = f.injected();
  assert.match(context, /海报的主题色呢？[\s\S]*选孔雀蓝。/);
  assert.equal(context.split(second.answer).length, 2);
  assert.doesNotMatch(context, /银杏树/);
  await f.type("再给个例子");
  assert.doesNotMatch(f.injected(), /孔雀蓝/);
  assert.equal(f.turns.length, 3);
  assert.equal((await f.rows()).length, 10);
  await f.save(second);
  await f.type("重复刚刚的选择");
  assert.equal(f.injected().split(second.answer).length, 2);
});

test("voice reads do not wait for storage, immediate typing waits and never duplicates a pair", {
  timeout: 30000,
}, async (t) => {
  const f = await setup(t);
  const original = f.backend._call.bind(f.backend);
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers(),
    committed = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  f.backend._call = async (method, ...args) => {
    if (method !== "companion.recordVoice") return original(method, ...args);
    entered.resolve();
    await gate.promise;
    const result = await original(method, ...args);
    committed.resolve();
    await receipt.promise;
    return result;
  };
  const turn = { question: "今天选哪个方案？", answer: "用松绿色方案。" };
  const saving = f.save(turn);
  const sending = f.type("刚才的方案是什么？");
  try {
    await entered.promise;
    assert.deepEqual(
      (await f.read()).history.map((m) => m.text),
      [turn.question, turn.answer],
    );
    assert.equal(f.turns.length, 0);
    gate.resolve();
    await committed.promise;
    assert.deepEqual(
      (await f.read()).history.map((m) => m.text),
      [turn.question, turn.answer],
    );
    assert.equal(f.turns.length, 0);
  } finally {
    gate.resolve();
    receipt.resolve();
  }
  await Promise.all([saving, sending]);
  assert.match(f.injected(), /用松绿色方案/);
  assert.equal((await f.rows()).length, 4);
  assert.equal(f.backend._pendingCompanionVoice.size, 0);
});

test("only complete, safe, correctly scoped turns enter history, and repeated speech keeps its own identity", async (t) => {
  const f = await setup(t);
  const turn = { question: "几点见？", answer: "下午三点。" };
  for (const invalid of [
    { answer: "" },
    { question: "password: private-fixture-credentials" },
    { answer: "password: private-fixture-credentials" },
    { sessionKey: "another" },
    { agentId: "another" },
    { turnId: "bogus" },
  ])
    await assert.rejects(f.save({ ...turn, ...invalid }));
  assert.deepEqual(await f.rows(), []);
  const turnId = randomUUID();
  await f.save({ ...turn, turnId });
  await assert.rejects(f.save({ ...turn, turnId, answer: "五点。" }));
  await f.save(turn);
  assert.deepEqual(
    (await f.read()).history.map((m) => m.text),
    [turn.question, turn.answer, turn.question, turn.answer],
  );
  const session = f.service.chatSessionStore.getSession(f.chat.sessionKey);
  f.service.transcriptStore.setContextExcluded({
    profileId: session.profileId,
    sessionId: session.id,
    eventId: "companion-voice-assistant-" + turnId,
    contextExcluded: true,
  });
  assert.deepEqual(
    (await f.read()).history.map((m) => m.text),
    [turn.question, turn.question, turn.answer],
  );
  const fresh = await f.registry.openCompanion({ ...f.chat.target, fresh: true, label: "陪伴" });
  assert.notEqual(fresh.key, f.chat.key);
  await assert.rejects(f.save(turn));
  await assert.rejects(f.read());
  assert.deepEqual(fresh.history, []);
});

test("reopening the Service restores the selected agent's voice transcript only", async (t) => {
  let f = await companionFixture();
  t.after(() => f.close());
  const [first] = await f.registry.listCompanionAgents();
  const original = await f.registry.openCompanion({ ...first, label: "陪伴" });
  const speech = {
    ...original.target,
    sessionKey: original.sessionKey,
    turnId: randomUUID(),
    question: "明天在哪里集合？",
    answer: "北门的银杏树下。",
  };
  await f.registry.recordCompanionVoice(speech);
  const { profile } = await f.service.agentLifecycleServiceController.handle("agent.create", {
    operationId: randomUUID(),
    backendId: f.backend.id,
    name: "Companion B",
    defaultCwd: null,
    createdAt: Date.now(),
  });
  await f.backend._refreshManagedProfiles();
  const other = (await f.registry.listCompanionAgents()).find(
    (row) => row.profileId === profile.id,
  );
  const separate = await f.registry.openCompanion({ ...other, label: "陪伴" });
  assert.deepEqual(separate.history, []);
  await assert.rejects(f.registry.recordCompanionVoice({ ...speech, ...separate.target }));
  await f.registry.recordCompanionVoice({
    ...speech,
    ...separate.target,
    turnId: randomUUID(),
    sessionKey: separate.sessionKey,
    question: "今天的主题？",
    answer: "春季运动会。",
  });
  await f.close({ remove: false });
  f = await companionFixture(f.root);
  for (const [agent, expected, key] of [
    [first, [speech.question, speech.answer], original.key],
    [other, ["今天的主题？", "春季运动会。"], separate.key],
  ]) {
    const resumed = await f.registry.openCompanion({ ...agent, label: "陪伴" });
    assert.equal(resumed.key, key);
    assert.deepEqual(
      resumed.history.map((row) => row.text),
      expected,
    );
    const context = await f.registry.getCompanionVoiceContext(
      { ...resumed.target, sessionKey: resumed.sessionKey },
      { signal: new AbortController().signal },
    );
    assert.deepEqual(
      context.history.map((row) => row.text),
      expected,
    );
  }
  await f.backend.sendMessage(original.key, "刚才约在哪里？", randomUUID());
  const items = f.transport.hosts.get("codex").lastInjectedItems.items;
  assert.match(JSON.stringify(items), /北门的银杏树下/);
  assert.doesNotMatch(JSON.stringify(items), /春季运动会/);
});
