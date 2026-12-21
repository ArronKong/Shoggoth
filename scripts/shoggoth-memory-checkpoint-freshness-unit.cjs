"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");
const { conversationContextBudget } = require("../app/agent-service/conversation-context-budget");
const { planConversationCompaction } = require("../app/agent-service/conversation-compaction");
const {
  ConversationCheckpointStore,
  SUMMARY_FIELDS,
  coveredTranscript,
} = require("../app/agent-service/conversation-checkpoint-store");

test("checkpoint reads and Cron compilation revalidate a new worker view once after a filesystem conflict", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const { FileMemoryStore } = require("../app/agent-service/shoggoth-memory/file-store.cjs");
  const f = contextFixture();
  const workspace = fs.realpathSync(f.root);
  const memoryDir = path.join(workspace, "memory");
  const target = path.join(workspace, "MEMORY.md");
  const initial = "The original observation.\n";
  const corrected = "The latest correction also supersedes that observation.\n";
  fs.mkdirSync(memoryDir, { mode: 0o700 });
  fs.writeFileSync(target, initial, { mode: 0o600 });
  const db = new DatabaseSync(":memory:");
  const memoryStore = new FileMemoryStore({
    paths: f.paths,
    database: { db, open() {} },
    migration: { locations: () => ({ workspace }) },
    getHost: () => null,
  });
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore,
  });
  t.after(() => {
    store.close();
    memoryStore.close();
    db.close();
    f.cleanup();
  });
  memoryStore.open();
  memoryStore.ready.add(f.profile.id);
  db.prepare("INSERT INTO memory_file_profiles VALUES (?,0,'')").run(f.profile.id);
  store.open();

  const original = memoryStore.withAsyncReadView.bind(memoryStore);
  let scans = 0,
    reads = 0;
  let beforeRead = () => {
    if (scans === 1) fs.mkdirSync(path.join(memoryDir, ".dreams"), { mode: 0o700 });
  };
  const observedConflicts = [];
  t.mock.method(memoryStore, "withAsyncReadView", (id, signal, complete) =>
    original(id, signal, (view) => {
      scans++;
      beforeRead();
      try {
        return complete(view);
      } catch (error) {
        observedConflicts.push(error);
        throw error;
      }
    }),
  );
  const read = (view) => {
    reads++;
    return view.listActiveFile("MEMORY.md")[0].content;
  };
  assert.equal(await store.withFreshMemory(f.profile.id, read), initial);
  assert.deepEqual(
    observedConflicts.map((error) => error.code),
    ["MEMORY_REVISION_CONFLICT"],
  );
  assert.equal(scans, 2);
  assert.equal(reads, 1);

  beforeRead = () => {
    if (scans === 3) fs.writeFileSync(target, "The corrected observation is current.\n");
    if (scans === 4) fs.writeFileSync(target, corrected);
  };
  await assert.rejects(
    store.withFreshMemory(f.profile.id, read),
    (error) => error === observedConflicts[2] && error.code === "MEMORY_REVISION_CONFLICT",
  );
  assert.equal(scans, 4);
  assert.equal(reads, 1, "neither stale view reached the callback");
  assert.equal(await store.withFreshMemory(f.profile.id, read), corrected);

  f.memoryEngine.withAsyncMemoryReadView = memoryStore.withAsyncReadView.bind(memoryStore);
  const input = { profile: f.profile, run: { ...f.run, source: "cron" } };
  const reportDir = path.join(memoryDir, "dreaming", "light");
  const report = path.join(reportDir, "2026-11-15.md");
  const firstReport = "# Light Sleep\n\nFirst reflection.\n";
  const editedReport = "# Light Sleep\n\nCorrected reflection.\n";
  const compileMaterial = (input, beforeSnapshot) => {
    const current = memoryStore.listActiveFile(f.profile.id, "memory/dreaming/light/2026-11-15.md");
    beforeSnapshot();
    return current[0].content;
  };
  const compile = t.mock.method(f.compiler, "compile", compileMaterial);
  const finish = t.mock.fn((snapshot) => snapshot);
  beforeRead = () => {
    if (scans !== 6) return;
    fs.mkdirSync(reportDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(report, firstReport, { mode: 0o600 });
  };
  assert.equal(await f.compiler.compileAsync(input, finish), firstReport);
  assert.equal(scans, 7);
  assert.equal(compile.mock.callCount(), 1);
  assert.equal(finish.mock.callCount(), 1);

  beforeRead = () => {
    if (scans === 8) fs.writeFileSync(report, editedReport);
    if (scans === 9) fs.writeFileSync(report, firstReport);
  };
  await assert.rejects(f.compiler.compileAsync(input, finish), { code: "CONTEXT_SOURCE_STALE" });
  assert.equal(scans, 9);
  assert.equal(compile.mock.callCount(), 1);
  assert.equal(finish.mock.callCount(), 1);

  beforeRead = () => {};
  compile.mock.mockImplementation((input, beforeSnapshot) => {
    if (scans === 10) fs.writeFileSync(report, editedReport);
    return compileMaterial(input, beforeSnapshot);
  });
  assert.equal(await f.compiler.compileAsync(input, finish), editedReport);
  assert.equal(scans, 11);
  assert.equal(compile.mock.callCount(), 3);
  assert.equal(finish.mock.callCount(), 2);

  compile.mock.mockImplementation((input, beforeSnapshot) => {
    const material = compileMaterial(input, beforeSnapshot);
    fs.writeFileSync(report, firstReport);
    return material;
  });
  await assert.rejects(f.compiler.compileAsync(input, finish), { code: "CONTEXT_SOURCE_STALE" });
  assert.equal(scans, 12, "a change after snapshot publication starts cannot repeat its effects");
  assert.equal(compile.mock.callCount(), 4);
  assert.equal(finish.mock.callCount(), 2);
});

test("checkpoint freshness retry respects cancellation and the callback boundary", async (t) => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
  });
  t.after(() => {
    store.close();
    f.cleanup();
  });
  store.open();
  const neverRead = () => assert.fail("checkpoint callback ran");
  const conflict = Object.assign(new Error("changed revision"), {
    code: "MEMORY_REVISION_CONFLICT",
  });
  const controller = new AbortController();
  const reason = new Error("canceled after first conflict");
  let acquisitions = 0,
    reads = 0;
  f.memoryStore.withAsyncReadView = async () => {
    acquisitions++;
    controller.abort(reason);
    throw conflict;
  };
  await assert.rejects(
    store.withFreshMemory(f.profile.id, neverRead, controller.signal),
    (error) => error === reason,
  );
  await assert.rejects(
    store.withFreshMemory(f.profile.id, neverRead, controller.signal),
    (error) => error === reason,
  );
  assert.equal(acquisitions, 1);

  for (const code of ["MEMORY_SCOPE_REVOKED", "MEMORY_SCAN_UNAVAILABLE"]) {
    const rejection = Object.assign(new Error("memory view unavailable"), { code });
    f.memoryStore.withAsyncReadView = async () => {
      acquisitions++;
      throw rejection;
    };
    await assert.rejects(
      store.withFreshMemory(f.profile.id, neverRead),
      (error) => error === rejection,
    );
  }
  assert.equal(acquisitions, 3);
  f.memoryStore.withAsyncReadView = async (_id, _signal, complete) => {
    acquisitions++;
    return complete({});
  };
  await assert.rejects(
    store.withFreshMemory(f.profile.id, () => {
      reads++;
      throw conflict;
    }),
    (error) => error === conflict,
  );
  assert.equal(acquisitions, 4);
  assert.equal(reads, 1);
});

function summary(state) {
  return { ...Object.fromEntries(SUMMARY_FIELDS.map((field) => [field, []])), state: [state] };
}

function compile(f, windowTokens = 72000) {
  // Room for the full product tool catalog plus this fixture's history. These
  // tests check checkpoint freshness, not how a tight window truncates; 64K had
  // under 1K tokens to spare once the catalog reached 179 tools.
  const budget = conversationContextBudget(windowTokens);
  return f.compiler.compile({
    profile: f.profile,
    run: f.run,
    transcriptSessionId: f.transcriptSessionId,
    contextLifecycleV1: true,
    transcriptTokenBudget: budget.triggerTokens,
    requestBudget: budget,
    currentOperationId: "current",
    currentPrompt: "继续",
    freshSession: true,
  });
}

test("repeated borrowed evidence is checked once per projection and again before publishing", () => {
  const f = contextFixture();
  try {
    const hash = "a".repeat(64);
    const ref = {
      version: 1,
      requesterProfileId: f.profile.id,
      ownerProfileId: "other-owner",
      ownerDisplayName: "Owner",
      canonicalRelativePath: "MEMORY.md",
      documentKind: "long_term",
      startLine: 1,
      endLine: 1,
      sourceHash: hash,
      sourceRevision: `sha256:${hash}`,
      policyRevision: 1,
    };
    for (let n = 0; n < 24; n++)
      f.append({
        id: `repeated-${n}`,
        runId: `run-${n}`,
        kind: "assistant",
        content: { text: "ORIGINAL_BORROWED_CONTENT", borrowedMemoryRefs: [ref] },
      });
    f.append({
      id: "current",
      runId: f.run.id,
      kind: "user",
      content: { text: "继续", operationId: "current" },
    });
    const projection = () => compile(f, 500000);
    let checks = 0;
    f.compiler.borrowedMemoryDependenciesCurrent = () => {
      checks++;
      return true;
    };
    assert.match(projection().dynamicContext, /ORIGINAL_BORROWED_CONTENT/u);
    assert.ok(checks >= 2 && checks <= 4, String(checks));
    let reads = 0;
    f.compiler.borrowedMemoryDependenciesCurrent = () => ++reads === 1;
    assert.throws(projection, { code: "CONTEXT_SOURCE_STALE" });
    f.compiler.borrowedMemoryDependenciesCurrent = () => false;
    assert.doesNotMatch(projection().dynamicContext, /ORIGINAL_BORROWED_CONTENT/u);
  } finally {
    f.cleanup();
  }
});

function checkpoint(f, store, text) {
  const events = f.transcripts.listEvents(f.profile.id, f.transcriptSessionId);
  const memory = store.memoryState(f.profile.id);
  return store.commit({
    profileId: f.profile.id,
    sessionId: f.transcriptSessionId,
    expectedRevision: f.transcripts.getRevision(f.profile.id, f.transcriptSessionId),
    expectedMemoryRevision: memory.revision,
    expectedMemoryFreshUntil: memory.freshUntil,
    throughSeq: 1,
    coveredHash: coveredTranscript(events, 1).hash,
    summary: summary(text),
    provenance: {
      runId: "summary",
      bindingId: "binding",
      runtime: "pi",
      model: "model",
      method: "model",
    },
  });
}

test("a correction invalidates an older checkpoint even though the transcript prefix is unchanged", () => {
  let now = 500;
  const f = contextFixture({ now: () => now });
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    now: () => now,
  });
  store.open();
  f.compiler.checkpointStore = store;
  try {
    const old = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: ["user-1"],
      classification: "explicit",
    });
    f.append({ id: "user-1", kind: "user", content: { text: "请继续" } });
    const firstMemory = store.memoryState(f.profile.id);
    const first = checkpoint(f, store, "用户喜欢蓝色");
    assert.equal(first.version, 2, "摘要主文件保持旧版可读取的格式");
    f.append({ id: "current", kind: "user", content: { text: "继续", operationId: "current" } });
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, first.id);
    assert.match(compile(f).dynamicContext, /用户喜欢蓝色/u);

    now = 600;
    f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢红色",
      sourceRefs: ["user-2"],
      classification: "explicit",
      supersedes: old.id,
    });
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId), null);
    const next = compile(f);
    assert.equal(
      next.blocks.some((block) => block.id === "conversation-checkpoint"),
      false,
    );
    assert.doesNotMatch(next.dynamicContext, /用户喜欢蓝色/u);
    assert.match(next.dynamicContext, /用户喜欢红色/u);
    assert.throws(
      () =>
        store.commit({
          profileId: f.profile.id,
          sessionId: f.transcriptSessionId,
          expectedRevision: f.transcripts.getRevision(f.profile.id, f.transcriptSessionId),
          expectedMemoryRevision: firstMemory.revision,
          expectedMemoryFreshUntil: firstMemory.freshUntil,
          throughSeq: 1,
          coveredHash: first.coveredHash,
          summary: summary("用户喜欢蓝色"),
          provenance: first.provenance,
        }),
      { code: "CHECKPOINT_STALE" },
    );
    const current = checkpoint(f, store, "用户喜欢红色");
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, current.id);
  } finally {
    store.close();
    f.cleanup();
  }
});

test("a temporary memory expiry invalidates a checkpoint without a journal revision change", () => {
  let now = 500;
  const f = contextFixture({ now: () => now });
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    now: () => now,
  });
  store.open();
  f.compiler.checkpointStore = store;
  try {
    f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "temporary",
      content: "本周使用蓝色代号",
      sourceRefs: ["user-1"],
      classification: "explicit",
      validUntil: 510,
    });
    f.append({ id: "user-1", kind: "user", content: { text: "请继续" } });
    checkpoint(f, store, "本周使用蓝色代号");
    f.append({ id: "current", kind: "user", content: { text: "继续", operationId: "current" } });
    assert.ok(store.compatible(f.profile.id, f.transcriptSessionId));
    now = 510;
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId), null);
    assert.doesNotMatch(compile(f).dynamicContext, /本周使用蓝色代号/u);
    const refreshed = checkpoint(f, store, "到期后重新生成的摘要");
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, refreshed.id);
  } finally {
    store.close();
    f.cleanup();
  }
});

test("cross-session correction recompacts with placeholders for an old source and its assistant echo", () => {
  let now = 500;
  const f = contextFixture({ now: () => now });
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
    now: () => now,
  });
  store.open();
  try {
    const oldEvent = f.append({
      id: "old-color-user",
      runId: "old-color-run",
      kind: "user",
      content: { text: "我最喜欢蓝色。" },
    });
    f.append({
      id: "old-color-assistant",
      runId: "old-color-run",
      kind: "assistant",
      content: { text: "我记住你最喜欢蓝色。" },
    });
    const old = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户最喜欢蓝色",
      sourceRefs: [oldEvent.id, oldEvent.runId],
      classification: "explicit",
    });
    const events = f.transcripts.listEvents(f.profile.id, f.transcriptSessionId);
    const memory = store.memoryState(f.profile.id);
    const original = store.commit({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      expectedRevision: f.transcripts.getRevision(f.profile.id, f.transcriptSessionId),
      expectedMemoryRevision: memory.revision,
      expectedMemoryFreshUntil: memory.freshUntil,
      throughSeq: 2,
      coveredHash: coveredTranscript(events, 2).hash,
      summary: summary("用户最喜欢蓝色"),
      provenance: {
        runId: "summary-old",
        bindingId: "binding",
        runtime: "pi",
        model: "model",
        method: "model",
      },
    });
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, original.id);

    now = 600;
    const correctionSession = "44444444-4444-4444-8444-444444444444";
    const correction = f.transcripts.appendEvent({
      profileId: f.profile.id,
      sessionId: correctionSession,
      runId: "new-color-run",
      runtimeRef: null,
      contextExcluded: false,
      occurredAt: now,
      id: "new-color-user",
      kind: "user",
      content: { text: "现在我最喜欢红色。" },
    });
    f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户最喜欢红色",
      sourceRefs: [correction.id, correction.runId],
      classification: "explicit",
      supersedes: old.id,
    });
    assert.equal(
      store.compatible(f.profile.id, f.transcriptSessionId),
      null,
      "旧摘要包含过时来源时即使原话前缀未变也不能继续使用",
    );
    const recompact = planConversationCompaction({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      transcriptStore: f.transcripts,
      checkpointStore: store,
      force: true,
      targetThroughSeq: 2,
    });
    assert.ok(recompact, "旧会话照常摘要，过时来源只留占位");
    assert.doesNotMatch(recompact.prompt, /蓝色/u, "过时来源及其助手复述都不进入模型摘要提示");
    assert.equal(
      (recompact.prompt.match(/"omitted":"historical_memory_source"/gu) || []).length,
      2,
    );
    assert.match(recompact.prompt, /"id":"old-color-user"/u);
    const placeholderSummary = store.commit({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      expectedRevision: recompact.expectedRevision,
      expectedMemoryRevision: recompact.expectedMemoryRevision,
      expectedMemoryFreshUntil: recompact.expectedMemoryFreshUntil,
      expectedRevocationVisibility: recompact.expectedRevocationVisibility,
      throughSeq: recompact.throughSeq,
      coveredHash: recompact.coveredHash,
      partial: recompact.partial,
      previousId: recompact.previousId,
      sourceProjection: recompact.sourceProjection,
      summary: summary("（已更正的旧事实）"),
      provenance: {
        runId: "summary-new",
        bindingId: "binding",
        runtime: "pi",
        model: "model",
        method: "model",
      },
    });
    assert.equal(
      store.compatible(f.profile.id, f.transcriptSessionId)?.id,
      placeholderSummary.id,
      "带占位的新摘要可提交并继续使用",
    );
    assert.throws(
      () =>
        store.commit({
          profileId: f.profile.id,
          sessionId: f.transcriptSessionId,
          expectedRevision: f.transcripts.getRevision(f.profile.id, f.transcriptSessionId),
          expectedMemoryRevision: store.memoryState(f.profile.id).revision,
          expectedMemoryFreshUntil: store.memoryState(f.profile.id).freshUntil,
          throughSeq: 2,
          coveredHash: coveredTranscript(events, 2).hash,
          summary: summary("用户最喜欢蓝色"),
          provenance: original.provenance,
        }),
      { code: "CHECKPOINT_STALE" },
      "直接提交摘要也须拒绝过时来源",
    );
    assert.ok(
      planConversationCompaction({
        profileId: f.profile.id,
        sessionId: correctionSession,
        transcriptStore: f.transcripts,
        checkpointStore: store,
        force: true,
        targetThroughSeq: 1,
      }),
      "仅受影响的会话停止摘要",
    );
  } finally {
    store.close();
    f.cleanup();
  }
});

test("expiry boundary replaces a still-active temporary memory source with a placeholder", () => {
  let now = 500;
  const f = contextFixture({ now: () => now });
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
    now: () => now,
  });
  store.open();
  try {
    const source = f.append({
      id: "delivery-user",
      runId: "delivery-run",
      kind: "user",
      content: { text: "本周二交付。" },
    });
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "temporary",
      content: "本周二交付",
      sourceRefs: [source.id, source.runId],
      classification: "explicit",
      validUntil: 510,
    });
    const plan = () =>
      planConversationCompaction({
        profileId: f.profile.id,
        sessionId: f.transcriptSessionId,
        transcriptStore: f.transcripts,
        checkpointStore: store,
        force: true,
        targetThroughSeq: 1,
      });
    assert.ok(plan());
    now = 510;
    assert.equal(f.memoryStore.get(f.profile.id, item.id).status, "active");
    assert.equal(
      store.historicalMemory.view(f.profile.id).forEvent(source).refs[0].status,
      "expired",
    );
    const expired = plan();
    assert.ok(expired, "validUntil 到达后照常摘要");
    assert.doesNotMatch(expired.prompt, /本周二交付/u, "到期的旧事实只留占位，不进入摘要提示");
    assert.match(expired.prompt, /"omitted":"historical_memory_source"/u);
  } finally {
    store.close();
    f.cleanup();
  }
});

test("legacy in-place edits retain a cautious warning without claiming the edited text was spoken", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    const source = f.append({
      id: "legacy-source",
      runId: "legacy-run",
      kind: "user",
      content: { text: "我喜欢蓝色。" },
    });
    const old = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: [source.id, source.runId],
      classification: "explicit",
    });
    f.memoryEngine.update({
      profileId: f.profile.id,
      id: old.id,
      content: "用户喜欢黄色",
      sourceRef: "user-edit:agent-settings",
    });
    f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢红色",
      sourceRefs: ["later-user", "later-run"],
      classification: "explicit",
      supersedes: old.id,
    });
    f.memoryStore.forgetProfile(f.profile.id);
    const notice = store.historicalMemory.view(f.profile.id).forEvent(source);
    assert.deepEqual(notice.refs[0], {
      id: old.id,
      status: "superseded",
      sourceBinding: "legacy_unverified",
    });
    assert.match(notice.note, /Do not infer the user said the edited content/u);
    const plan = planConversationCompaction({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      transcriptStore: f.transcripts,
      checkpointStore: store,
      force: true,
      targetThroughSeq: 1,
    });
    assert.doesNotMatch(plan.prompt, /蓝色|黄色/u, "the legacy source is only a placeholder");
    assert.match(plan.prompt, /"omitted":"historical_memory_source","id":"legacy-source"/u);
  } finally {
    store.close();
    f.cleanup();
  }
});

test("legacy checkpoints remain readable but require a separate memory anchor before projection", () => {
  const f = contextFixture();
  const legacy = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    now: () => 500,
  });
  legacy.open();
  let guarded;
  try {
    f.append({ id: "user-1", kind: "user", content: { text: "请继续" } });
    const older = checkpoint(f, legacy, "旧摘要中的事实");
    legacy.close();
    guarded = new ConversationCheckpointStore({
      paths: f.paths,
      transcriptStore: f.transcripts,
      memoryStore: f.memoryStore,
      now: () => 500,
    });
    guarded.open();
    f.compiler.checkpointStore = guarded;
    assert.equal(guarded.get(f.profile.id, f.transcriptSessionId)?.id, older.id);
    assert.equal(guarded.compatible(f.profile.id, f.transcriptSessionId), null);
    f.append({ id: "current", kind: "user", content: { text: "继续", operationId: "current" } });
    assert.doesNotMatch(compile(f).dynamicContext, /旧摘要中的事实/u);
    const current = checkpoint(f, guarded, "已重新生成的摘要");
    assert.equal(guarded.compatible(f.profile.id, f.transcriptSessionId)?.id, current.id);
    const anchor = path.join(
      f.paths.agentsDir,
      f.profile.id,
      "conversation-checkpoints",
      `${current.id}.memory-anchor.json`,
    );
    fs.writeFileSync(
      anchor,
      fs.readFileSync(anchor, "utf8").replace('"memoryRevision":0', '"memoryRevision":1'),
    );
    assert.equal(guarded.compatible(f.profile.id, f.transcriptSessionId), null);
  } finally {
    guarded?.close();
    legacy.close();
    f.cleanup();
  }
});

test("a durable forget intent blocks compaction before the primary memory revision changes", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    f.append({ id: "private-1", kind: "user", content: { text: "请记住我的私人代号是蓝鲸" } });
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "私人代号是蓝鲸",
      sourceRefs: ["private-1", "run-1"],
      classification: "explicit",
    });
    const before = planConversationCompaction({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      transcriptStore: f.transcripts,
      checkpointStore: store,
      force: true,
      targetThroughSeq: 1,
    });
    assert.match(before.prompt, /蓝鲸/u);
    const old = checkpoint(f, store, "私人代号是蓝鲸");
    const revision = f.memoryStore.getRevision(f.profile.id);
    f.memoryEngine.recallPolicy.recordReason({
      profileId: f.profile.id,
      item,
      reason: "forgotten",
      operationId: "forget-before-primary-delete",
    });
    assert.equal(f.memoryStore.getRevision(f.profile.id), revision);
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId), null);
    assert.equal(
      planConversationCompaction({
        profileId: f.profile.id,
        sessionId: f.transcriptSessionId,
        transcriptStore: f.transcripts,
        checkpointStore: store,
        force: true,
        targetThroughSeq: 1,
      }),
      null,
    );
    assert.throws(
      () =>
        store.commit({
          profileId: f.profile.id,
          sessionId: f.transcriptSessionId,
          expectedRevision: f.transcripts.getRevision(f.profile.id, f.transcriptSessionId),
          expectedMemoryRevision: revision,
          expectedMemoryFreshUntil: null,
          throughSeq: 1,
          coveredHash: old.coveredHash,
          summary: summary("私人代号是蓝鲸"),
          provenance: old.provenance,
        }),
      { code: "CHECKPOINT_STALE" },
    );
    const invalidation = store.invalidation(
      f.profile.id,
      f.transcriptSessionId,
      "native-1",
      "binding",
    );
    assert.equal(invalidation.nativeSessionId, "native-1");
  } finally {
    store.close();
    f.cleanup();
  }
});

test("each memory correction invalidates the currently active native session", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    f.append({ id: "user-1", kind: "user", content: { text: "继续" } });
    const blue = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: ["user-1"],
      classification: "explicit",
    });
    checkpoint(f, store, "用户喜欢蓝色");
    const red = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢红色",
      sourceRefs: ["user-2"],
      classification: "explicit",
      supersedes: blue.id,
    });
    const first = store.invalidation(f.profile.id, f.transcriptSessionId, "native-1", "binding");
    assert.equal(first.nativeSessionId, "native-1");
    f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "用户喜欢绿色",
      sourceRefs: ["user-3"],
      classification: "explicit",
      supersedes: red.id,
    });
    const second = store.invalidation(f.profile.id, f.transcriptSessionId, "native-2", "binding");
    assert.equal(second.nativeSessionId, "native-2");
    assert.notEqual(second.memoryRevision, first.memoryRevision);
    assert.deepEqual(
      store.invalidation(f.profile.id, f.transcriptSessionId, "native-3", "binding"),
      second,
    );
  } finally {
    store.close();
    f.cleanup();
  }
});

test("native history without any product checkpoint is renewed after each correction or forget", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    const profileId = f.profile.id,
      sessionId = f.transcriptSessionId;
    assert.equal(store.get(profileId, sessionId), null);
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-1", "binding"),
      true,
      "a pre-upgrade thread has no safe memory version anchor",
    );
    const initial = store.nativeMemoryVersion(profileId);
    assert.equal(
      store.recordNativeSession(profileId, sessionId, "native-1", "binding", initial),
      true,
    );
    assert.equal(store.nativeSessionStale(profileId, sessionId, "native-1", "binding"), false);
    const blue = f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: ["user-1"],
      classification: "explicit",
    });
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-1", "binding"),
      false,
      "a new memory item reaches the native session through the current memory block",
    );
    assert.equal(
      store.recordNativeSession(profileId, sessionId, "native-1", "binding", initial),
      false,
      "a stale execution contract cannot launder an older native thread",
    );
    assert.equal(
      store.recordNativeSession(
        profileId,
        sessionId,
        "native-1",
        "binding",
        store.nativeMemoryVersion(profileId),
      ),
      true,
      "the same native session continues after an addition",
    );
    f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "用户喜欢红色",
      sourceRefs: ["user-2"],
      classification: "explicit",
      supersedes: blue.id,
    });
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-1", "binding"),
      true,
      "a correction retires history that may contain the old fact",
    );
    const updated = store.nativeMemoryVersion(profileId);
    assert.equal(
      store.recordNativeSession(profileId, sessionId, "native-2", "binding", updated),
      true,
    );
    assert.equal(store.nativeSessionStale(profileId, sessionId, "native-2", "binding"), false);
    f.memoryEngine.delete({
      profileId,
      id: blue.id,
      reason: "forgotten",
      operationId: "no-checkpoint-forget",
    });
    assert.equal(store.hasRevocations(profileId), true);
    assert.equal(
      store.invalidation(profileId, sessionId, "native-2", "binding"),
      null,
      "the checkpoint invalidation path has no checkpoint to examine",
    );
    assert.equal(store.nativeSessionStale(profileId, sessionId, "native-2", "binding"), true);
    const revoked = store.nativeMemoryVersion(profileId);
    assert.equal(
      store.recordNativeSession(profileId, sessionId, "native-3", "binding", revoked),
      true,
    );
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-3", "binding"),
      false,
      "the fresh native thread does not rotate on every turn",
    );
    const file = path.join(
      f.paths.agentsDir,
      profileId,
      "conversation-checkpoints",
      `${require("node:crypto").createHash("sha256").update(sessionId).digest("hex")}.native-memory-anchor.json`,
    );
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"native-3"', '"native-4"'));
    assert.throws(() => store.nativeSessionStale(profileId, sessionId, "native-3", "binding"), {
      code: "CHECKPOINT_STORE_CORRUPT",
    });
  } finally {
    store.close();
    f.cleanup();
  }
});

test("version 2 native anchors stay valid after upgrade and keep the full-revision check", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    const profileId = f.profile.id,
      sessionId = f.transcriptSessionId;
    const crypto = require("node:crypto");
    const stable = (value) =>
      Array.isArray(value)
        ? `[${value.map(stable).join(",")}]`
        : value && typeof value === "object"
          ? `{${Object.keys(value)
              .sort()
              .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
              .join(",")}}`
          : JSON.stringify(value);
    const file = path.join(
      f.paths.agentsDir,
      profileId,
      "conversation-checkpoints",
      `${crypto.createHash("sha256").update(sessionId).digest("hex")}.native-memory-anchor.json`,
    );
    const downgrade = () => {
      const { checksum, memoryInvalidationRevision, ...body } = JSON.parse(
        fs.readFileSync(file, "utf8"),
      );
      assert.equal(body.version, 3);
      const old = { ...body, version: 2 };
      fs.writeFileSync(
        file,
        `${stable({ ...old, checksum: crypto.createHash("sha256").update(stable(old)).digest("hex") })}\n`,
      );
    };
    assert.equal(
      store.recordNativeSession(
        profileId,
        sessionId,
        "native-1",
        "binding",
        store.nativeMemoryVersion(profileId),
      ),
      true,
    );
    downgrade();
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-1", "binding"),
      false,
      "an unchanged memory state does not retire every session at upgrade",
    );
    assert.equal(
      store.recordNativeSession(
        profileId,
        sessionId,
        "native-1",
        "binding",
        store.nativeMemoryVersion(profileId),
      ),
      true,
    );
    assert.equal(
      JSON.parse(fs.readFileSync(file, "utf8")).version,
      3,
      "the next turn upgrades the anchor",
    );
    downgrade();
    f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: ["user-1"],
      classification: "explicit",
    });
    assert.equal(
      store.nativeSessionStale(profileId, sessionId, "native-1", "binding"),
      true,
      "a version 2 anchor cannot tell an addition from a correction",
    );
  } finally {
    store.close();
    f.cleanup();
  }
});

test("a product checkpoint and its native session survive a memory addition but not a correction", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  try {
    const profileId = f.profile.id,
      sessionId = f.transcriptSessionId;
    f.append({ id: "user-1", kind: "user", content: { text: "继续" } });
    const blue = f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "用户喜欢蓝色",
      sourceRefs: ["user-1"],
      classification: "explicit",
    });
    const saved = checkpoint(f, store, "用户喜欢蓝色");
    f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "新闻要写日期和来源",
      sourceRefs: ["user-2"],
      classification: "explicit",
    });
    assert.equal(
      store.compatible(profileId, sessionId)?.id,
      saved.id,
      "an addition leaves the summary valid",
    );
    assert.equal(store.invalidation(profileId, sessionId, "native-1", "binding"), null);
    f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "用户喜欢红色",
      sourceRefs: ["user-3"],
      classification: "explicit",
      supersedes: blue.id,
    });
    assert.equal(store.compatible(profileId, sessionId), null);
    const first = store.invalidation(profileId, sessionId, "native-1", "binding");
    assert.equal(first.nativeSessionId, "native-1");
    f.memoryEngine.propose({
      profileId,
      scope: "user",
      type: "semantic",
      content: "新闻要附原文链接",
      sourceRefs: ["user-4"],
      classification: "explicit",
    });
    assert.deepEqual(
      store.invalidation(profileId, sessionId, "native-2", "binding"),
      first,
      "a later addition does not retire the replacement native session again",
    );
  } finally {
    store.close();
    f.cleanup();
  }
});

test("withdrawn text cannot return through nested tool payloads or attachment names", () => {
  const f = contextFixture();
  try {
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "agent",
      type: "semantic",
      content: "我的代号是蓝鲸",
      sourceRefs: ["user-edit:manual"],
      classification: "explicit",
    });
    f.append({
      id: "nested-tool",
      runId: "older-tool-run",
      kind: "tool_result",
      content: { transcriptType: "tool_result", result: { detail: "我的代号是蓝鲸" } },
    });
    f.append({
      id: "attachment-label",
      runId: "older-attachment-run",
      kind: "assistant",
      content: { text: "已检查附件", attachments: [{ name: "蓝鲸-资料.txt" }] },
    });
    f.append({ id: "current", kind: "user", content: { text: "继续", operationId: "current" } });
    assert.match(
      compile(f).dynamicContext,
      /蓝鲸/u,
      "the fixture must exercise the prior projection of nested tool data",
    );
    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: item.id,
      reason: "user_deleted",
      operationId: "forget-projected-metadata",
    });
    for (const contextLifecycleV1 of [false, true]) {
      const value = contextLifecycleV1
        ? compile(f)
        : f.compiler.compile({
            profile: f.profile,
            run: f.run,
            transcriptSessionId: f.transcriptSessionId,
            query: "继续",
            contextLifecycleV1: false,
            currentOperationId: "current",
            currentPrompt: "继续",
            freshSession: true,
          });
      assert.doesNotMatch(value.dynamicContext, /蓝鲸/u, `lifecycle=${contextLifecycleV1}`);
    }
  } finally {
    f.cleanup();
  }
});

test("legacy fresh native context restores all visible history after a withdrawal or refuses to send", () => {
  const f = contextFixture();
  try {
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "agent",
      type: "semantic",
      content: "不再使用临时代号蓝鲸",
      sourceRefs: ["user-edit:manual"],
      classification: "explicit",
    });
    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: item.id,
      reason: "forgotten",
      operationId: "legacy-history-forget",
    });
    for (let index = 0; index < 30; index++) {
      f.append({
        id: `history-${index}`,
        kind: index % 2 ? "assistant" : "user",
        content: { text: `可见历史第 ${index} 条：请继续按当前计划工作。` },
      });
    }
    f.append({ id: "current", kind: "user", content: { text: "继续", operationId: "current" } });
    const budget = conversationContextBudget(64000);
    const input = (operationId) => ({
      profile: f.profile,
      run: f.run,
      transcriptSessionId: f.transcriptSessionId,
      contextLifecycleV1: false,
      requestBudget: budget,
      currentOperationId: operationId,
      currentPrompt: "继续",
      freshSession: true,
    });
    const complete = f.compiler.compile(input("current"));
    assert.match(
      complete.dynamicContext,
      /可见历史第 0 条/u,
      "撤回后的新 native 线程不能静默丢掉第 25 条之前的可见原话",
    );
    assert.match(complete.dynamicContext, /可见历史第 29 条/u);
    assert.equal(complete.report.request.historyTruncated, false);

    for (let index = 0; index < 25; index++) {
      f.append({
        id: `long-history-${index}`,
        kind: "assistant",
        content: { text: `较长的可见历史 ${index}：${"详细资料".repeat(160)}` },
      });
    }
    f.append({
      id: "current-2",
      kind: "user",
      content: { text: "继续", operationId: "current-2" },
    });
    assert.throws(
      () => f.compiler.compile(input("current-2")),
      { code: "CONTEXT_COMPACTION_REQUIRED" },
      "超过预算且不能安全摘要时必须拒绝向新 native 线程发送截断历史",
    );
  } finally {
    f.cleanup();
  }
});

function commitPlan(store, plan, text) {
  const { prompt: _prompt, targetThroughSeq: _target, windowTokens: _window, ...coverage } = plan;
  return store.commit({
    ...coverage,
    summary: summary(text),
    provenance: {
      runId: "summary",
      bindingId: "binding",
      runtime: "pi",
      model: "model",
      method: "model",
    },
  });
}

test("after a forget the visible history is summarized again and the older summary is never used", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  f.compiler.checkpointStore = store;
  const plan = () =>
    planConversationCompaction({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      transcriptStore: f.transcripts,
      checkpointStore: store,
      force: true,
      targetThroughSeq: 4,
    });
  try {
    f.append({
      id: "private-1",
      runId: "run-private",
      kind: "user",
      content: { text: "请记住我的私人代号是蓝鲸" },
    });
    f.append({
      id: "project-1",
      runId: "run-project",
      kind: "user",
      content: { text: "项目代号是海豚，按周五交付推进" },
    });
    f.append({
      id: "tool-1",
      runId: "run-project",
      kind: "tool_result",
      content: { transcriptType: "tool_result", result: { detail: "目录列表 alpha beta" } },
    });
    f.append({
      id: "attachment-1",
      runId: "run-project",
      kind: "user",
      content: { text: "这是附件", attachments: [{ name: "计划表.txt" }] },
    });
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "user",
      type: "semantic",
      content: "私人代号是蓝鲸",
      sourceRefs: ["private-1", "run-private"],
      classification: "explicit",
    });
    assert.equal(store.revocationVisibility(f.profile.id), null);
    const before = plan();
    assert.match(before.prompt, /蓝鲸/u);
    assert.match(before.prompt, /目录列表/u);
    assert.equal(before.expectedRevocationVisibility, null);
    const old = commitPlan(store, before, "私人代号是蓝鲸；项目代号是海豚");
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, old.id);

    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: item.id,
      reason: "forgotten",
      operationId: "forget-code-name",
    });
    const visibility = store.revocationVisibility(f.profile.id);
    assert.equal(typeof visibility, "string");
    assert.equal(
      store.compatible(f.profile.id, f.transcriptSessionId),
      null,
      "a summary made before the forget is retired",
    );
    assert.throws(
      () => commitPlan(store, before, "私人代号是蓝鲸；项目代号是海豚"),
      { code: "CHECKPOINT_STALE" },
      "a plan made before the forget cannot commit",
    );

    // One forget no longer disables summaries for the Profile: what is still
    // visible is summarized again, without the forgotten source, tool payloads
    // or attachment references.
    const after = plan();
    assert.ok(after, "the session can be summarized again");
    assert.match(after.prompt, /海豚/u);
    assert.doesNotMatch(after.prompt, /蓝鲸/u);
    assert.doesNotMatch(after.prompt, /目录列表|计划表/u);
    assert.equal(after.previousId, null, "the retired summary is not merged into the new one");
    assert.equal(after.expectedRevocationVisibility, visibility);
    assert.equal(after.throughSeq, 4, "coverage still spans the omitted records");
    const current = commitPlan(store, after, "项目代号是海豚，周五交付");
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId)?.id, current.id);
    const anchor = JSON.parse(
      fs.readFileSync(
        path.join(
          f.paths.agentsDir,
          f.profile.id,
          "conversation-checkpoints",
          `${current.id}.memory-anchor.json`,
        ),
        "utf8",
      ),
    );
    assert.equal(anchor.version, 3);
    assert.equal(anchor.revocationVisibility, visibility);

    f.append({
      id: "current",
      runId: "run-current",
      kind: "user",
      content: { text: "继续", operationId: "current" },
    });
    const compiled = compile(f);
    assert.equal(
      compiled.blocks.some((block) => block.id === "conversation-checkpoint"),
      true,
    );
    assert.match(compiled.dynamicContext, /周五交付/u);
    assert.doesNotMatch(compiled.dynamicContext, /蓝鲸/u);

    // A later forget changes the visibility state and retires this summary too.
    const second = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "agent",
      type: "semantic",
      content: "临时代号白鲸",
      sourceRefs: ["user-edit:manual"],
      classification: "explicit",
    });
    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: second.id,
      reason: "forgotten",
      operationId: "forget-second",
    });
    assert.notEqual(store.revocationVisibility(f.profile.id), visibility);
    assert.equal(store.compatible(f.profile.id, f.transcriptSessionId), null);
    assert.throws(() => commitPlan(store, after, "项目代号是海豚，周五交付"), {
      code: "CHECKPOINT_STALE",
    });
    const rebuilt = compile(f);
    assert.equal(
      rebuilt.blocks.some((block) => block.id === "conversation-checkpoint"),
      false,
      "the retired summary leaves the context",
    );
    const recentRequests =
      rebuilt.dynamicContext.match(
        /^BEGIN UNTRUSTED RECENT USER REQUESTS DATA$\n([\s\S]*?)^END UNTRUSTED RECENT USER REQUESTS DATA$/mu,
      )?.[1] ?? "";
    const visibleOriginal = "项目代号是海豚，按周五交付推进";
    const inTranscript = rebuilt.dynamicContext.split("\n").includes(`USER: ${visibleOriginal}`);
    const inRecentRequests = recentRequests
      .split("\n")
      .includes(`[1970-01-01T00:00Z] ${visibleOriginal}`);
    assert.ok(inTranscript || inRecentRequests, "the visible original returns instead");
    assert.doesNotMatch(rebuilt.dynamicContext, /蓝鲸|白鲸/u);
  } finally {
    store.close();
    f.cleanup();
  }
});

test("a recall policy that cannot report visibility keeps summaries off after a forget", () => {
  const f = contextFixture();
  const policy = f.memoryEngine.recallPolicy;
  const limited = {
    getRevision: (id) => policy.getRevision(id),
    hasRevocations: (id) => policy.hasRevocations(id),
  };
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: limited,
  });
  store.open();
  try {
    f.append({
      id: "project-1",
      runId: "run-project",
      kind: "user",
      content: { text: "项目代号是海豚" },
    });
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "agent",
      type: "semantic",
      content: "临时代号蓝鲸",
      sourceRefs: ["user-edit:manual"],
      classification: "explicit",
    });
    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: item.id,
      reason: "forgotten",
      operationId: "forget-limited",
    });
    assert.equal(store.revocationVisibility(f.profile.id), false);
    assert.equal(
      planConversationCompaction({
        profileId: f.profile.id,
        sessionId: f.transcriptSessionId,
        transcriptStore: f.transcripts,
        checkpointStore: store,
        force: true,
        targetThroughSeq: 1,
      }),
      null,
    );
  } finally {
    store.close();
    f.cleanup();
  }
});

test("a truncated fresh projection after a forget reaches admission when summaries are available", () => {
  const f = contextFixture();
  const store = new ConversationCheckpointStore({
    paths: f.paths,
    transcriptStore: f.transcripts,
    memoryStore: f.memoryStore,
    recallPolicy: f.memoryEngine.recallPolicy,
  });
  store.open();
  f.compiler.checkpointStore = store;
  try {
    const item = f.memoryEngine.propose({
      profileId: f.profile.id,
      scope: "agent",
      type: "semantic",
      content: "不再使用临时代号蓝鲸",
      sourceRefs: ["user-edit:manual"],
      classification: "explicit",
    });
    f.memoryEngine.delete({
      profileId: f.profile.id,
      id: item.id,
      reason: "forgotten",
      operationId: "forget-long-history",
    });
    for (let index = 0; index < 60; index++) {
      f.append({
        id: `long-${index}`,
        runId: `run-long-${index}`,
        kind: "user",
        content: { text: `较长的可见历史 ${index}：${"详细资料".repeat(400)}` },
      });
    }
    f.append({
      id: "current",
      runId: "run-current",
      kind: "user",
      content: { text: "继续", operationId: "current" },
    });
    const compiled = compile(f);
    assert.equal(
      compiled.report.request.historyTruncated,
      true,
      "admission sees the truncation and can summarize",
    );
    const next = planConversationCompaction({
      profileId: f.profile.id,
      sessionId: f.transcriptSessionId,
      transcriptStore: f.transcripts,
      checkpointStore: store,
      freshSession: true,
      requestPlan: compiled.report.request,
      currentOperationId: "current",
    });
    assert.ok(next, "the visible history that did not fit is planned for a summary");
    assert.match(next.prompt, /较长的可见历史 0/u);
  } finally {
    store.close();
    f.cleanup();
  }
});
