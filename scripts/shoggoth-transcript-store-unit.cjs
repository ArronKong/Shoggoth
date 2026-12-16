"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  TranscriptStore,
  transcriptEventId,
} = require("../app/agent-service/transcript-store");
const { resolveServicePaths } = require("../app/agent-service/paths");

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-transcript-"));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
    trustedRoot: root,
  });
  let now = 1000;
  const create = () => new TranscriptStore({ paths, now: () => now++, ...options });
  return { root, paths, create, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function append(store, overrides = {}) {
  return store.appendEvent({
    profileId: "profile-1",
    sessionId: "session-1",
    id: overrides.id || transcriptEventId("test", overrides.kind || "user", overrides.text || "hello"),
    runId: overrides.runId ?? "run-1",
    kind: overrides.kind || "user",
    content: overrides.content || { text: overrides.text || "hello" },
    runtimeRef: overrides.runtimeRef ?? null,
    contextExcluded: overrides.contextExcluded === true,
    occurredAt: overrides.occurredAt,
  });
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${stableJson(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

function checksumRecord(record) {
  const copy = { ...record };
  delete copy.checksum;
  return crypto.createHash("sha256").update(stableJson(copy)).digest("hex");
}

test("append fsync 后跨重启保留单调 seq/revision", () => {
  const value = fixture();
  try {
    let store = value.create();
    store.open();
    const first = append(store, { text: "hello" });
    const second = append(store, { kind: "assistant", text: "world" });
    assert.equal(first.seq, 1);
    assert.equal(second.seq, 2);
    assert.equal(store.getRevision("profile-1", "session-1"), 2);
    store.close();
    store = value.create();
    store.open();
    assert.deepEqual(store.listEvents("profile-1", "session-1").map((event) => event.seq), [1, 2]);
  } finally { value.cleanup(); }
});

test("cold replay preserves JSON normalization and checks the full event's UTF-8 size", () => {
  const value = fixture();
  try {
    const store = value.create(); store.open();
    const saved = append(store, { id: "utf8", content: { text: "🪐", nested: [null, -0, Infinity] } });
    assert.deepEqual(saved.content.nested, [null, 0, null]);
    store.close(); store.open();
    assert.deepEqual(store.listEvents("profile-1", "session-1"), [saved]);
    store.close();
    const log = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    const record = JSON.parse(fs.readFileSync(log, "utf8"));
    // The body itself fits; the surrounding event takes it over the limit.
    record.payload.content = { text: "🪐".repeat(16380) };
    assert(Buffer.byteLength(JSON.stringify(record.payload.content)) < 64 * 1024);
    record.checksum = checksumRecord(record);
    fs.writeFileSync(log, stableJson(record) + "\n");
    store.open();
    assert.throws(() => store.listEvents("profile-1", "session-1"), { code: "TRANSCRIPT_EVENT_TOO_LARGE" });
    store.close();
  } finally { value.cleanup(); }
});

test("journal checksum is independent of nested and integer-like property order", () => {
  const value = fixture(), store = value.create();
  try {
    store.open();
    const saved = append(store, { content: { text: "ordered", details: { z: 3, a: [{ 2: true, 10: false }] } } });
    store.close();
    const log = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    const record = JSON.parse(fs.readFileSync(log, "utf8"));
    assert.equal(record.checksum, checksumRecord(record));
    record.payload.content = { text: "ordered", details: { z: 3, a: [{ 2: true, 10: false }] } };
    fs.writeFileSync(log, JSON.stringify(record) + "\n");
    store.open();
    assert.deepEqual(store.listEvents("profile-1", "session-1"), [saved]);
    store.close();
    record.payload.content.details.z = 4;
    fs.writeFileSync(log, JSON.stringify(record) + "\n");
    store.open();
    assert.throws(() => store.listEvents("profile-1", "session-1"), { code: "TRANSCRIPT_LOG_CORRUPT" });
    store.close();
  } finally { value.cleanup(); }
});

test("journal fsync uncertain poisons writes until cold replay resolves the event", () => {
  let failAfterDurableFsync = false;
  const injectedFs = new Proxy(fs, { get(target, key) {
    if (key !== "fsyncSync") return Reflect.get(target, key);
    return (fd) => {
      target.fsyncSync(fd);
      if (failAfterDurableFsync) {
        failAfterDurableFsync = false;
        throw new Error("injected post-durable journal fsync failure");
      }
    };
  } });
  const value = fixture({ fs: injectedFs });
  try {
    let store = value.create();
    store.open();
    append(store, { id: "first", text: "first" });
    const firstDigest = store.getIndexSnapshot("profile-1", "session-1").sourceIdentity;
    failAfterDurableFsync = true;
    assert.throws(() => append(store, { id: "uncertain", text: "uncertain" }),
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN"
        && error.committedUncertain === true);
    assert.throws(() => append(store, { id: "no-retry", text: "must not duplicate seq" }),
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN");
    store.close();

    store = value.create();
    store.open();
    assert.deepEqual(store.listEvents("profile-1", "session-1").map((event) => event.id),
      ["first", "uncertain"], "cold replay recovers the complete durable record");
    const restored = store.getIndexSnapshot("profile-1", "session-1");
    assert.equal(restored.revision, 2);
    assert.equal(store.getIndexPrefixDigest("profile-1", "session-1", 1), firstDigest);
    assert.notEqual(restored.sourceIdentity, firstDigest);
    assert.equal(append(store, { id: "after-replay", text: "third" }).seq, 3);
  } finally { value.cleanup(); }
});

test("Transcript ref 必须携带账号，旧 journal ref 即使校验和有效也拒绝", () => {
  const value = fixture();
  try {
    let store = value.create();
    store.open();
    const runtimeRef = {
      runtime: "codex",
      runtimeProfileId: "runtime-profile-1",
      runtimeAccountId: "runtime-account-1",
      sessionId: "runtime-session-1",
      turnId: "runtime-turn-1",
    };
    const current = append(store, { id: "current-ref", runtimeRef });
    assert.deepEqual(current.runtimeRef, runtimeRef);
    assert.throws(
      () => append(store, {
        id: "missing-account-ref",
        runtimeRef: {
          runtime: "codex",
          runtimeProfileId: "runtime-profile-1",
          sessionId: "runtime-session-1",
        },
      }),
      (error) => error.code === "TRANSCRIPT_EVENT_INVALID",
    );
    store.close();

    const log = path.join(
      value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl",
    );
    const record = JSON.parse(fs.readFileSync(log, "utf8").trim());
    const currentRecord = structuredClone(record);
    delete record.payload.runtimeRef.runtimeAccountId;
    record.checksum = checksumRecord(record);
    fs.writeFileSync(log, `${stableJson(record)}\n`, { mode: 0o600 });

    store = value.create();
    store.open();
    assert.throws(() => store.listEvents("profile-1", "session-1"),
      (error) => error.code === "TRANSCRIPT_EVENT_INVALID");
    store.close();

    fs.writeFileSync(log, `${stableJson(currentRecord)}\n`, { mode: 0o600 });
    store = value.create();
    store.open();
    assert.deepEqual(store.listEvents("profile-1", "session-1")[0].runtimeRef, runtimeRef);
  } finally { value.cleanup(); }
});

test("首条用户消息派生 Session 标题并忽略 assistant 与后续消息", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    append(store, { kind: "assistant", text: "不应成为标题" });
    append(store, { id: "first-user", text: "  第一行\n\t第二行  " });
    append(store, { id: "second-user", text: "后续问题" });
    assert.equal(store.getSessionDerivedTitle("profile-1", "session-1"), "第一行 第二行");
  } finally { value.cleanup(); }
});

test("历史导入的首条用户消息也能派生标题并按 Unicode 字符截断", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    const text = `历史问题 ${"🌋".repeat(61)}`;
    store.importHistoryItems({
      profileId: "profile-1",
      sessionId: "session-1",
      items: [{
        id: "codex-user-1",
        runId: null,
        role: "user",
        type: "text",
        payload: { message: {
          id: "message-user-1", role: "user", content: [{ type: "text", text }],
        } },
        createdAt: 54,
        fragment: null,
      }],
      runtimeRef: null,
    });
    const title = store.getSessionDerivedTitle("profile-1", "session-1");
    assert.equal(Array.from(title).length, 60);
    assert.equal(title.isWellFormed(), true);
    assert.equal(title.startsWith("历史问题 "), true);
  } finally { value.cleanup(); }
});

test("event id 幂等重放返回原事件，输入变化 fail closed", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    const input = { id: "stable-event", text: "same", occurredAt: 1234 };
    const first = append(store, input);
    const replay = append(store, input);
    assert.deepEqual(replay, first);
    assert.equal(store.listEvents("profile-1", "session-1").length, 1);
    assert.throws(() => append(store, { ...input, text: "changed" }),
      (error) => error.code === "TRANSCRIPT_EVENT_CONFLICT");
  } finally { value.cleanup(); }
});

test("运行中原始 journal 丢失或等长篡改时不再读取缓存事件", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    const event = append(store, { id: "cached-source", text: "用户原话" });
    const log = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    const original = fs.readFileSync(log);
    let replays = 0;
    const repairTail = store._repairPartialTail.bind(store);
    store._repairPartialTail = (...args) => { replays += 1; return repairTail(...args); };
    assert.equal(store.getEvent("profile-1", "session-1", event.id).content.text, "用户原话");
    assert.equal(store.listEventsPage("profile-1", "session-1", 0, 1).length, 1);
    assert.equal(replays, 0, "正常缓存读取不应重新加载整份 journal");
    fs.unlinkSync(log);
    for (const read of [
      () => store.getEvent("profile-1", "session-1", event.id),
      () => store.listEvents("profile-1", "session-1"),
      () => store.listEventsPage("profile-1", "session-1", 0, 1),
      () => store.hasUserEventForRun("profile-1", "session-1", "run-1"),
      () => append(store, { id: "after-loss", text: "不应追加" }),
    ]) assert.throws(read, (error) => error.code === "TRANSCRIPT_SOURCE_CHANGED");
    assert.equal(fs.existsSync(log), false, "缓存失效时不能重新创建缺失的 journal");
    fs.writeFileSync(log, original, { mode: 0o600 });
    store.close(); store.open();
    assert.equal(store.getEvent("profile-1", "session-1", event.id).content.text, "用户原话");
    const corrupt = Buffer.from(original);
    const offset = corrupt.indexOf(Buffer.from("event.append"));
    assert.ok(offset >= 0);
    corrupt[offset] = 0x78;
    fs.writeFileSync(log, corrupt, { mode: 0o600 });
    assert.throws(() => store.getEvent("profile-1", "session-1", event.id),
      (error) => error.code === "TRANSCRIPT_SOURCE_CHANGED");
  } finally { value.cleanup(); }
});

test("ctime-only journal and manifest changes require a read-only replay before cached reads resume", async () => {
  const value = fixture();
  try {
    const writer = value.create(); writer.open();
    append(writer, { id: "metadata-source", text: "synthetic metadata fixture" });
    for (const readOnly of [false, true]) {
      const store = readOnly ? new TranscriptStore({ paths: value.paths, readOnly: true }) : writer;
      if (readOnly) store.openReadOnly();
      const snapshot = store.getIndexSnapshot("profile-1", "session-1");
      const changes = []; store.subscribeChanges(change => changes.push(change));
      store._repairPartialTail = () => { throw new Error("metadata verification must not repair files"); };
      for (const name of ["events.jsonl", "manifest.json"]) {
        const file = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", name);
        const before = fs.statSync(file), bytes = fs.readFileSync(file);
        await new Promise(resolve => setTimeout(resolve, 15));
        fs.chmodSync(file, before.mode & 0o777);
        const changed = fs.statSync(file);
        assert.equal(changed.ino, before.ino); assert.equal(changed.mtimeMs, before.mtimeMs);
        assert.notEqual(changed.ctimeMs, before.ctimeMs);
        assert.equal(store.listEvents("profile-1", "session-1")[0].content.text, "synthetic metadata fixture");
        if (!readOnly) store.ensureSession({ profileId: "profile-1", sessionId: "session-1" });
        assert.deepEqual(store.getIndexSnapshot("profile-1", "session-1"), snapshot);
        assert.deepEqual(fs.readFileSync(file), bytes);
        assert.equal(fs.statSync(file).ctimeMs, changed.ctimeMs, "verification must not write or chmod");
      }
      assert.deepEqual(changes, []);
      if (readOnly) store.close();
    }
    writer.close();
  } finally { value.cleanup(); }
});

test("a valid same-length journal rewrite with restored mtime is still rejected after ctime changes", async () => {
  const value = fixture();
  try {
    const store = value.create(); store.open();
    append(store, { id: "rewritten-source", text: "alpha" });
    const log = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    fs.utimesSync(log, 1000, 1000);
    store.close(); store.open();
    const snapshot = store.getIndexSnapshot("profile-1", "session-1"), before = fs.statSync(log);
    const original = fs.readFileSync(log, "utf8"), record = JSON.parse(original);
    record.payload.content.text = "bravo"; record.checksum = checksumRecord(record);
    const rewritten = `${stableJson(record)}\n`;
    assert.equal(Buffer.byteLength(rewritten), Buffer.byteLength(original));
    await new Promise(resolve => setTimeout(resolve, 15));
    fs.writeFileSync(log, rewritten, { mode: 0o600 }); fs.utimesSync(log, 1000, 1000);
    const after = fs.statSync(log);
    assert.equal(after.ino, before.ino); assert.equal(after.size, before.size); assert.equal(after.mtimeMs, before.mtimeMs);
    assert.notEqual(after.ctimeMs, before.ctimeMs);
    const fresh = new TranscriptStore({ paths: value.paths, readOnly: true }); fresh.openReadOnly();
    assert.equal(fresh.listEvents("profile-1", "session-1")[0].content.text, "bravo", "rewrite remains internally valid");
    assert.notEqual(fresh.getIndexSnapshot("profile-1", "session-1").sourceIdentity, snapshot.sourceIdentity); fresh.close();
    assert.throws(() => store.listEvents("profile-1", "session-1"), { code: "TRANSCRIPT_SOURCE_CHANGED" });
    assert.throws(() => append(store, { id: "after-rewrite", text: "must not append" }), { code: "TRANSCRIPT_SOURCE_CHANGED" });
    store.close();
  } finally { value.cleanup(); }
});

test("transfer state follows the latest eligible receipt and returns caller-owned nested data", () => {
  const { readContextTransfer } = require("../app/agent-service/context-transfer");
  const value = fixture();
  try {
    const store = value.create(); store.open();
    const session = { profileId: "profile-1", id: "session-1", revision: 3 };
    const read = active => readContextTransfer(store, session, active);
    const record = (id, state) => store.appendEvent({ profileId: session.profileId, sessionId: session.id,
      id, kind: "status", contextExcluded: true, content: { transcriptType: "context.transfer",
        transfer: { state, sourceSessionRevision: 3, details: { ids: [id] } } } });
    assert.equal(read(), null);
    record("prior-receipt", "ready");
    record("new-receipt", "preparing");
    const active = read(true);
    assert.equal(active.state, "preparing");
    active.details.ids.push("caller-only");
    assert.deepEqual(read().details.ids, ["new-receipt"]);
    assert.equal(read().errorCode, "CONTEXT_HANDOFF_INTERRUPTED");
    store.setContextExcluded({ profileId: session.profileId, sessionId: session.id, eventId: "new-receipt", contextExcluded: false });
    store.close(); store.open();
    assert.deepEqual(read(true).details.ids, ["prior-receipt"]);
    assert.equal(read(true).state, "ready");
    store.close();
  } finally { value.cleanup(); }
});

test("chat history and Runtime state both remain readable after transcript metadata changes", async () => {
  const { createChatServiceController } = require("../app/agent-service/chat-service-controller");
  const { createSessionRuntimeController } = require("../app/agent-service/session-runtime-controller");
  const { readContextTransfer } = require("../app/agent-service/context-transfer");
  const value = fixture(); let chat;
  try {
    const store = value.create(); store.open();
    append(store, { id: "chat-metadata", text: "synthetic chat history", runId: null });
    const binding = { id: "11111111-1111-4111-8111-111111111111", runtime: "pi" };
    const profile = { id: "profile-1", defaultModel: null, permissionPolicy: {} };
    const session = { profileId: profile.id, id: "session-1", sessionKey: "22222222-2222-4222-8222-222222222222",
      runtimeBindingId: binding.id, revision: 1, runtimeSessionId: null, status: "draft", permissionMode: null };
    const productStore = { listAgentProfiles: () => [], getAgentProfile: () => profile,
      resolveAgentRuntimeProfile: () => profile,
      getAgentRuntimeBindings: () => ({ bindings: [binding] }) };
    const chatSessionStore = { listSessions: () => [session], getSession: () => session, getBinding: () => null,
      listPendingRemoteOperations: () => [], createSession: () => { throw new Error("must not create a session"); } };
    const coordinator = { listRuns: () => [], getRun: () => null,
      send: () => { throw new Error("must not send"); }, subscribeRun: () => { throw new Error("must not subscribe"); },
      getRuntimeContext: () => ({ contextUsage: null, transfer: readContextTransfer(store, session) }) };
    chat = createChatServiceController({ paths: value.paths, productStore, chatSessionStore, coordinator,
      transcriptStore: store, cursorSecret: Buffer.alloc(32, 1) });
    const runtime = createSessionRuntimeController({ productStore, chatSessionStore, coordinator,
      getNativeRuntimeConfig: () => ({ flags: { runtimeConversationHandoff: true } }) });
    await chat.open();
    const historyParams = { sessionKey: session.sessionKey, cursor: null, limit: 1 };
    const runtimeParams = { profileId: profile.id, sessionKey: session.sessionKey };
    const beforeHistory = await chat.handle("chat.history", historyParams, "history-before");
    const beforeRuntime = await runtime.handle("chat.session.runtime.state", runtimeParams);
    const log = path.join(value.paths.agentsDir, profile.id, "transcripts", session.id, "events.jsonl");
    await new Promise(resolve => setTimeout(resolve, 15)); fs.chmodSync(log, 0o600);
    assert.deepEqual(await chat.handle("chat.history", historyParams, "history-after"), beforeHistory);
    assert.deepEqual(await runtime.handle("chat.session.runtime.state", runtimeParams), beforeRuntime);
    store.close();
  } finally { await chat?.close(); value.cleanup(); }
});

test("contextExcluded 是 journal mutation，过滤后下一次读取不可见", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    const event = append(store, { id: "exclude-me", text: "private context" });
    store.setContextExcluded({
      profileId: "profile-1", sessionId: "session-1", eventId: event.id, contextExcluded: true,
    });
    assert.equal(store.getRevision("profile-1", "session-1"), 2);
    assert.equal(store.listEvents("profile-1", "session-1").length, 1);
    assert.equal(store.listEvents("profile-1", "session-1", {
      includeContextExcluded: false,
    }).length, 0);
  } finally { value.cleanup(); }
});

test("Codex history 只读导入按 item id 幂等，不取得未来写权限", () => {
  const value = fixture();
  try {
    const store = value.create();
    store.open();
    const item = {
      id: "codex-message-1",
      runId: null,
      role: "assistant",
      type: "text",
      payload: { message: {
        id: "message-1", role: "assistant", content: [{ type: "text", text: "imported" }],
      } },
      createdAt: 55,
      fragment: null,
    };
    store.importHistoryItems({
      profileId: "profile-1", sessionId: "session-1", items: [item], runtimeRef: null,
    });
    store.importHistoryItems({
      profileId: "profile-1", sessionId: "session-1", items: [item], runtimeRef: null,
    });
    const events = store.listEvents("profile-1", "session-1");
    assert.equal(events.length, 1);
    assert.equal(events[0].content.importedFrom, "codex");
    assert.deepEqual(events[0].content.historyItem, item);
  } finally { value.cleanup(); }
});

test("尾部半行在重启时安全截断，中间损坏 fail closed", () => {
  const value = fixture();
  try {
    let store = value.create();
    store.open();
    append(store, { id: "first", text: "one" });
    store.close();
    const log = path.join(
      value.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl",
    );
    fs.appendFileSync(log, '{"partial":', { mode: 0o600 });
    store = value.create();
    store.open();
    assert.equal(store.listEvents("profile-1", "session-1").length, 1);
    store.close();
    const original = fs.readFileSync(log, "utf8");
    fs.writeFileSync(log, original.replace('"event.append"', '"event.broken"'), { mode: 0o600 });
    store = value.create();
    store.open();
    assert.throws(() => store.listEvents("profile-1", "session-1"),
      (error) => error.code === "TRANSCRIPT_LOG_CORRUPT");
  } finally { value.cleanup(); }
});

test("Runtime home 缺失不影响权威 transcript export", () => {
  const value = fixture();
  try {
    let store = value.create();
    store.open();
    append(store, { id: "user", text: "question" });
    append(store, { id: "answer", kind: "assistant", text: "answer" });
    store.close();
    const runtimeHome = path.join(value.paths.stateDir, "runtimes", "codex", "profile-1");
    fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(runtimeHome, "thread.json"), "runtime cache", { mode: 0o600 });
    fs.rmSync(runtimeHome, { recursive: true, force: true });
    store = value.create();
    store.open();
    const exported = store.exportSession("profile-1", "session-1");
    assert.equal(exported.events.length, 2);
    assert.deepEqual(exported.events.map((event) => event.content.text), ["question", "answer"]);
  } finally { value.cleanup(); }
});

test("用量活动按 Profile 与区间汇总 tool_call，且不重复计算 tool_result", () => {
  const current = new Date(2026, 8, 21, 12, 0, 0).getTime();
  const value = fixture({ now: () => current });
  try {
    const store = value.create();
    store.open();
    append(store, { id: "usage-user", occurredAt: current - 1000 });
    append(store, { id: "usage-assistant", kind: "assistant", occurredAt: current - 900 });
    append(store, {
      id: "usage-tool-command", kind: "tool_call", occurredAt: current - 800,
      content: { transcriptType: "tool.start", tool: { name: "command" } },
    });
    append(store, {
      id: "usage-tool-command-result", kind: "tool_result", occurredAt: current - 700,
      content: { transcriptType: "tool.result", tool: { name: "command" } },
    });
    append(store, {
      id: "usage-tool-search", kind: "tool_call", occurredAt: current - 600,
      content: { transcriptType: "tool.start", tool: { name: "webSearch" } },
      contextExcluded: true,
    });
    append(store, { id: "usage-error", kind: "error", occurredAt: current - 500 });
    append(store, {
      id: "usage-tool-old", kind: "tool_call", occurredAt: current - 40 * 86400_000,
      content: { transcriptType: "tool.start", tool: { name: "oldTool" } },
    });
    store.appendEvent({
      profileId: "profile-2", sessionId: "session-2", id: "other-profile-tool",
      runId: "run-2", kind: "tool_call", content: { tool: { name: "otherTool" } },
      runtimeRef: null, contextExcluded: false, occurredAt: current - 400,
    });

    const summary = store.summarizeUsageActivity("30d", new Set(["profile-1"]));
    assert.deepEqual(summary.tools, {
      totalCalls: 2,
      uniqueTools: 2,
      tools: [{ name: "command", count: 1 }, { name: "webSearch", count: 1 }],
    });
    assert.deepEqual(summary.messages, {
      total: 2, user: 1, assistant: 1, toolCalls: 2, errors: 1,
    });
    assert.deepEqual(summary.dailyActivity, [{
      date: "2026-09-21", messages: 2, toolCalls: 2, errors: 1,
    }]);
    assert.throws(
      () => store.summarizeUsageActivity("30d", new Set(["bad profile"])),
      (error) => error.code === "TRANSCRIPT_USAGE_SCOPE_INVALID",
    );
  } finally { value.cleanup(); }
});

test("usage aggregation includes evicted sessions and retains profile scope across reopening", () => {
  const value = fixture({ maxCachedJournalBytes: 1 });
  try {
    const store = value.create(); store.open();
    for (const sessionId of ["session-1", "session-2"]) store.appendEvent({
      profileId: "profile-1", sessionId, id: "user", kind: "user",
      content: { text: "calibration" }, runtimeRef: null,
    });
    store.appendEvent({ profileId: "profile-2", sessionId: "session-3", id: "other", kind: "user",
      content: { text: "other profile" }, runtimeRef: null });
    assert.equal(store.sessions.size, 1);
    const scope = new Set(["profile-1"]);
    assert.equal(store.summarizeUsageActivity("all", scope).messages.user, 2);
    assert.equal(store.summarizeUsageActivity("all", scope).messages.user, 2, "repeat scans never lose or duplicate an evicted session");
    assert.equal(store.sessions.size, 1);
    store.close(); store.open();
    // The Service reopens its catalog's sessions before accepting usage reads.
    for (const sessionId of ["session-1", "session-2"]) store.ensureSession({ profileId: "profile-1", sessionId });
    assert.equal(store.summarizeUsageActivity("all", scope).messages.user, 2);
    store.forgetProfile("profile-1");
    assert.equal(store.summarizeUsageActivity("all", scope).messages.user, 0);
    store.ensureSession({ profileId: "profile-1", sessionId: "session-1" });
    assert.equal(store.summarizeUsageActivity("all", scope).messages.user, 1);
  } finally { value.cleanup(); }
});

test("read-only view shares frozen events without copying", () => {
  const value = fixture();
  try {
    const store = value.create(); store.open();
    const first = append(store, { id: "event-1", text: "one" });
    append(store, { id: "event-2", kind: "assistant", text: "two" });
    const view = store.eventsView("profile-1", "session-1");
    assert.equal(view.length, 2);
    assert.ok(Object.isFrozen(view) && Object.isFrozen(view[0]) && Object.isFrozen(view[0].content));
    assert.equal(store.eventsView("profile-1", "session-1"), view, "an unchanged session reuses its snapshot");
    assert.throws(() => { view[0].content.text = "changed"; }, TypeError);
    assert.throws(() => { view.push(first); }, TypeError);

    // listEvents keeps returning private copies that callers may modify.
    const copies = store.listEvents("profile-1", "session-1");
    assert.notEqual(copies[0], view[0]);
    copies[0].content.text = "changed";
    assert.equal(store.eventsView("profile-1", "session-1")[0].content.text, "one");

    append(store, { id: "event-3", text: "three" });
    const afterAppend = store.eventsView("profile-1", "session-1");
    assert.equal(view.length, 2, "an earlier snapshot does not grow");
    assert.equal(afterAppend.length, 3);
    assert.equal(afterAppend[0], view[0], "unchanged events keep their identity");

    store.setContextExcluded({ profileId: "profile-1", sessionId: "session-1", eventId: "event-1", contextExcluded: true });
    const afterExclusion = store.eventsView("profile-1", "session-1");
    assert.equal(afterAppend[0].contextExcluded, false, "an earlier snapshot keeps the flag it saw");
    assert.equal(afterExclusion[0].contextExcluded, true);
    assert.equal(afterExclusion[0].content, afterAppend[0].content, "the body is shared, only the flag is new");
    assert.equal(afterExclusion[1], afterAppend[1]);
    assert.equal(store.hasUserEventForRun("profile-1", "session-1", "run-1"), true, "event-3 is still a visible user event");
    assert.deepEqual(store.listEvents("profile-1", "session-1"), structuredClone(afterExclusion));

    const reopened = value.create(); reopened.open();
    assert.deepEqual(reopened.eventsView("profile-1", "session-1"), afterExclusion);
  } finally { value.cleanup(); }
});

test("context body view is reused until its file changes", () => {
  let reads = 0;
  const counting = { ...fs, readFileSync: (...args) => { reads += 1; return fs.readFileSync(...args); } };
  const value = fixture({ fs: counting });
  try {
    const store = value.create(); store.open();
    const saved = store.appendEvent({ profileId: "profile-1", sessionId: "session-1", id: "event-1", runId: "run-1",
      kind: "tool_result", content: { text: "short" }, contextContent: { text: "full body" }, runtimeRef: null });
    assert.ok(saved.content.contextRef);
    const event = store.eventsView("profile-1", "session-1")[0];
    reads = 0;
    const first = store.contextEventView("profile-1", "session-1", event);
    assert.equal(first.content.text, "full body");
    assert.ok(Object.isFrozen(first.content));
    assert.equal(reads, 1);
    const second = store.contextEventView("profile-1", "session-1", event);
    assert.equal(second.content, first.content, "the verified body is shared");
    assert.equal(reads, 1, "an unchanged file is not read again");

    // The copying reader is unchanged: a fresh, modifiable body on every call.
    const copy = store.contextEvent("profile-1", "session-1", event);
    assert.equal(reads, 2);
    copy.content.text = "changed";
    assert.equal(store.contextEventView("profile-1", "session-1", event).content.text, "full body");

    const file = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1", "context-content",
      `${saved.content.contextRef.hash}.json`);
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.from(original.toString("utf8").replace("full", "FULL")), { mode: 0o600 });
    assert.throws(() => store.contextEventView("profile-1", "session-1", event),
      (error) => error.code === "CONTEXT_CONTENT_CORRUPT", "a modified body is verified again");
    fs.rmSync(file);
    assert.throws(() => store.contextEventView("profile-1", "session-1", event),
      (error) => error.code === "CONTEXT_CONTENT_UNAVAILABLE", "a removed body is not served from memory");
    fs.writeFileSync(file, original, { mode: 0o600 });
    assert.equal(store.contextEventView("profile-1", "session-1", event).content.text, "full body");
  } finally { value.cleanup(); }
});

test("context body cache and idle sessions are bounded", () => {
  const value = fixture({ maxCachedContextContentBytes: 64, maxCachedJournalBytes: 1 });
  try {
    const store = value.create(); store.open();
    for (const sessionId of ["session-1", "session-2", "session-3"]) {
      for (const id of ["event-1", "event-2"]) {
        store.appendEvent({ profileId: "profile-1", sessionId, id, runId: "run-1", kind: "tool_result",
          content: { text: "short" }, contextContent: { text: `${sessionId} ${id} ${"x".repeat(24)}` }, runtimeRef: null });
      }
    }
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0session-3"], "only the session just used stays loaded");
    const expected = store.listEvents("profile-1", "session-1");
    assert.equal(expected.length, 2);
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0session-1"]);
    assert.deepEqual(store.eventsView("profile-1", "session-1"), expected, "a dropped session loads again from its journal");

    for (const sessionId of ["session-1", "session-2", "session-3"]) {
      for (const event of store.eventsView("profile-1", sessionId)) {
        assert.match(store.contextEventView("profile-1", sessionId, event).content.text, new RegExp(`^${sessionId} ${event.id} `));
      }
    }
    assert.ok(store.contextContentBytes <= 64 && store.contextContents.size < 6, "older bodies leave the cache");
    assert.ok(store.contextContents.size > 0);
  } finally { value.cleanup(); }
});

test("growing a loaded journal evicts older sessions without waiting for a new session load", () => {
  const value = fixture({ maxCachedJournalBytes: 3000 });
  try {
    const store = value.create(); store.open();
    for (const sessionId of ["session-1", "session-2"]) store.appendEvent({ profileId: "profile-1", sessionId,
      id: "first", kind: "user", content: { text: "seed" }, runtimeRef: null });
    assert.equal(store.sessions.size, 2);
    store.appendEvent({ profileId: "profile-1", sessionId: "session-2", id: "growth", kind: "assistant",
      content: { text: "x".repeat(2400) }, runtimeRef: null });
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0session-2"]);
    assert.equal(store.eventsView("profile-1", "session-1")[0].content.text, "seed");
  } finally { value.cleanup(); }
});

test("shared context bodies stay frozen when the body cache is disabled", () => {
  const value = fixture({ maxCachedContextContentBytes: 0 });
  try {
    const store = value.create(); store.open();
    const event = store.appendEvent({ profileId: "profile-1", sessionId: "session-1", id: "uncached", kind: "assistant",
      content: { text: "preview" }, contextContent: { text: "uncached full body", nested: { values: [1, 2] } }, runtimeRef: null });
    const view = store.contextEventView("profile-1", "session-1", event);
    assert.ok(Object.isFrozen(view.content.nested.values));
    assert.throws(() => view.content.nested.values.push(3), TypeError);
    assert.equal(store.contextContents.size, 0);
  } finally { value.cleanup(); }
});

test("cold-start usage aggregation reads sidecars without loading historical journals or evicting active sessions", () => {
  const current = new Date(2026, 8, 21, 14, 30, 0).getTime();
  const value = fixture({ now: () => current });
  try {
    const seed = value.create();
    seed.open();
    const historicalCount = 12;
    for (let s = 0; s < historicalCount; s += 1) {
      const sessionId = `hist-${s}`;
      const baseTime = current - (35 + s) * 86400_000;
      for (let i = 0; i < 4; i += 1) {
        seed.appendEvent({
          profileId: "profile-1",
          sessionId,
          id: `h-${s}-${i}`,
          runId: `run-${s}`,
          kind: i % 2 === 0 ? "user" : "assistant",
          content: { text: `historical message ${s}-${i} ${"x".repeat(256)}` },
          runtimeRef: null,
          occurredAt: baseTime + i * 1000,
        });
      }
      seed.appendEvent({
        profileId: "profile-1",
        sessionId,
        id: `h-${s}-tool`,
        runId: `run-${s}`,
        kind: "tool_call",
        content: { tool: { name: "command" } },
        runtimeRef: null,
        occurredAt: baseTime + 5000,
      });
    }
    for (let i = 0; i < 5; i += 1) {
      seed.appendEvent({
        profileId: "profile-1",
        sessionId: "current-session",
        id: `cur-${i}`,
        runId: "run-cur",
        kind: i % 2 === 0 ? "user" : "assistant",
        content: { text: `today message ${i} ${"y".repeat(256)}` },
        runtimeRef: null,
        occurredAt: current - (5 - i) * 1000,
      });
    }
    const currentLogSize = fs.statSync(
      path.join(value.paths.agentsDir, "profile-1", "transcripts", "current-session", "events.jsonl"),
    ).size;
    seed.close();

    // Reopen with a tight cache cap that can hold only ~1.5 sessions.
    const store = new TranscriptStore({
      paths: value.paths,
      now: () => current,
      maxCachedJournalBytes: Math.floor(currentLogSize * 1.5),
    });
    store.open();
    for (let s = 0; s < historicalCount; s += 1) {
      store.registerExistingSession({ profileId: "profile-1", sessionId: `hist-${s}` });
    }
    store.registerExistingSession({ profileId: "profile-1", sessionId: "current-session" });
    assert.equal(store.sessions.size, 0, "registerExistingSession must stay lazy");

    // Preload the active current session into RAM.
    assert.equal(store.listEvents("profile-1", "current-session").length, 5);
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0current-session"]);

    let validateCalls = 0;
    const origValidate = store._validateRecord.bind(store);
    store._validateRecord = (...args) => { validateCalls += 1; return origValidate(...args); };

    let evictCalls = 0;
    const origEvict = store._evictIdleSessions.bind(store);
    store._evictIdleSessions = (...args) => { evictCalls += 1; return origEvict(...args); };

    const scope = new Set(["profile-1"]);
    const todayCold = store.summarizeUsageActivity("today", scope);
    assert.equal(todayCold.messages.total, 5);
    assert.equal(todayCold.messages.user, 3);
    assert.equal(todayCold.messages.assistant, 2);
    assert.equal(todayCold.messages.toolCalls, 0);
    assert.equal(validateCalls, 0, "cold sidecar aggregation must not replay events.jsonl");
    assert.equal(evictCalls, 0, "cold sidecar aggregation must not trigger LRU evictions");
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0current-session"],
      "historical sessions must not be inserted into store.sessions and active session must stay cached");

    const todayWarm = store.summarizeUsageActivity("today", scope);
    assert.deepEqual(todayWarm, todayCold);

    const allWarm = store.summarizeUsageActivity("all", scope);
    assert.equal(allWarm.messages.total, historicalCount * 4 + 5);
    assert.equal(allWarm.messages.toolCalls, historicalCount);
    assert.equal(validateCalls, 0, "warm aggregation across all ranges must not replay events.jsonl");
    assert.equal(evictCalls, 0, "warm aggregation must not evict active session");
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0current-session"]);
    assert.equal(store.sessionUsageSummaries.size, historicalCount + 1);
    store.close();
  } finally { value.cleanup(); }
});

test("usage rollups match full-scan reference across all ranges, out-of-order timestamps, contextExcluded, and forgetProfile", () => {
  const current = new Date(2026, 8, 21, 15, 0, 0).getTime();
  const value = fixture({ now: () => current });

  function referenceSummarize(eventsList, range, now) {
    const daysMap = { today: 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 };
    let cutoff = 0;
    if (range !== "all") {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - Math.max(0, daysMap[range] - 1));
      cutoff = start.getTime();
    }
    const timelineDate = (ts) => {
      const d = new Date(ts);
      d.setHours(0, 0, 0, 0);
      if (range === "1y") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      else if (range === "all") d.setDate(1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const toolCounts = new Map();
    const daily = new Map();
    const messages = { total: 0, user: 0, assistant: 0, toolCalls: 0, errors: 0 };
    for (const event of eventsList) {
      if (event.occurredAt < cutoff) continue;
      const date = timelineDate(event.occurredAt);
      const day = daily.get(date) || { date, messages: 0, toolCalls: 0, errors: 0 };
      if (event.kind === "user" || event.kind === "assistant") {
        messages.total += 1;
        messages[event.kind] += 1;
        day.messages += 1;
      } else if (event.kind === "tool_call") {
        const name = event.content?.tool?.name || event.content?.toolName || "unknown";
        messages.toolCalls += 1;
        day.toolCalls += 1;
        toolCounts.set(name, (toolCounts.get(name) || 0) + 1);
      } else if (event.kind === "error") {
        messages.errors += 1;
        day.errors += 1;
      }
      daily.set(date, day);
    }
    const tools = [...toolCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return {
      tools: { totalCalls: messages.toolCalls, uniqueTools: tools.length, tools: tools.slice(0, 32) },
      messages,
      dailyActivity: [...daily.values()]
        .filter((d) => d.messages > 0 || d.toolCalls > 0 || d.errors > 0)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-240),
    };
  }

  try {
    const store = value.create();
    store.open();
    const dayMs = 86400_000;
    // Out-of-order session: first event is today, last event is 420 days ago
    // so manifest.updatedAt is far before today/7d/30d/90d/1y cutoffs.
    const e1 = store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-today-user",
      runId: "r1", kind: "user", content: { text: "recent" }, runtimeRef: null,
      occurredAt: current - 3600_000,
    });
    store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-tool-proto",
      runId: "r1", kind: "tool_call", content: { tool: { name: "constructor" } }, runtimeRef: null,
      occurredAt: current - 3 * dayMs,
    });
    store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-15d-assistant",
      runId: "r1", kind: "assistant", content: { text: "15d" }, runtimeRef: null,
      occurredAt: current - 15 * dayMs,
    });
    store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-60d-error",
      runId: "r1", kind: "error", content: { message: "boom" }, runtimeRef: null,
      occurredAt: current - 60 * dayMs,
    });
    store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-200d-tool",
      runId: "r1", kind: "tool_call", content: { tool: { name: "webSearch" } }, runtimeRef: null,
      occurredAt: current - 200 * dayMs,
    });
    store.appendEvent({
      profileId: "profile-1", sessionId: "ooo-session", id: "ooo-420d-old",
      runId: "r1", kind: "user", content: { text: "ancient" }, runtimeRef: null,
      occurredAt: current - 420 * dayMs,
    });
    // Toggle contextExcluded; usage counts must remain unchanged and sidecar manifestChecksum updated.
    store.setContextExcluded({
      profileId: "profile-1", sessionId: "ooo-session", eventId: e1.id, contextExcluded: true,
    });
    store.setContextExcluded({
      profileId: "profile-1", sessionId: "ooo-session", eventId: e1.id, contextExcluded: false,
    });

    // Second profile to test forgetProfile isolation.
    store.appendEvent({
      profileId: "profile-2", sessionId: "other-session", id: "p2-user",
      runId: "r2", kind: "user", content: { text: "other" }, runtimeRef: null,
      occurredAt: current - 1000,
    });

    const p1Events = store.listEvents("profile-1", "ooo-session");
    const ranges = ["today", "7d", "30d", "90d", "1y", "all"];
    const scope = new Set(["profile-1"]);
    for (const range of ranges) {
      assert.deepEqual(
        store.summarizeUsageActivity(range, scope),
        referenceSummarize(p1Events, range, current),
        `warm rollup mismatch for range=${range}`,
      );
    }

    // Reopen cold via registerExistingSession and verify all 6 ranges from sidecar.
    store.close();
    const cold = value.create();
    cold.open();
    cold.registerExistingSession({ profileId: "profile-1", sessionId: "ooo-session" });
    cold.registerExistingSession({ profileId: "profile-2", sessionId: "other-session" });
    for (const range of ranges) {
      assert.deepEqual(
        cold.summarizeUsageActivity(range, scope),
        referenceSummarize(p1Events, range, current),
        `cold sidecar mismatch for range=${range}`,
      );
    }
    assert.equal(cold.sessions.size, 0, "cold sidecar checks across all 6 ranges must not load journals");

    // Verify forgetProfile clears sessionUsageSummaries only for forgotten profile.
    cold.summarizeUsageActivity("all", new Set(["profile-2"]));
    assert.equal(cold.sessionUsageSummaries.size, 2);
    cold.forgetProfile("profile-1");
    assert.equal(cold.sessionUsageSummaries.size, 1);
    assert.equal(cold.summarizeUsageActivity("all", scope).messages.total, 0);
    assert.equal(cold.summarizeUsageActivity("all", new Set(["profile-2"])).messages.total, 1);
    cold.close();
  } finally { value.cleanup(); }
});

test("missing or corrupt usage-summary.json rebuilds without evicting active sessions and readOnly never writes sidecars", () => {
  const current = new Date(2026, 8, 21, 16, 0, 0).getTime();
  const value = fixture({ now: () => current });
  try {
    const seed = value.create();
    seed.open();
    seed.appendEvent({
      profileId: "profile-1", sessionId: "hist-session", id: "hist-1",
      runId: "r1", kind: "user", content: { text: "legacy" }, runtimeRef: null,
      occurredAt: current - 10 * 86400_000,
    });
    seed.appendEvent({
      profileId: "profile-1", sessionId: "active-session", id: "act-1",
      runId: "r2", kind: "assistant", content: { text: "active" }, runtimeRef: null,
      occurredAt: current - 1000,
    });
    seed.close();

    const histSummaryPath = path.join(
      value.paths.agentsDir, "profile-1", "transcripts", "hist-session", "usage-summary.json",
    );
    assert.equal(fs.existsSync(histSummaryPath), true);

    // 1. Missing sidecar fallback rebuild without evicting active session.
    fs.unlinkSync(histSummaryPath);
    let store = new TranscriptStore({ paths: value.paths, now: () => current, maxCachedJournalBytes: 1 });
    store.open();
    store.registerExistingSession({ profileId: "profile-1", sessionId: "hist-session" });
    store.registerExistingSession({ profileId: "profile-1", sessionId: "active-session" });
    store.listEvents("profile-1", "active-session");
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0active-session"]);

    const rebuilt = store.summarizeUsageActivity("all", new Set(["profile-1"]));
    assert.equal(rebuilt.messages.total, 2);
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0active-session"],
      "missing-sidecar fallback must not evict active session or cache hist-session");
    assert.equal(fs.existsSync(histSummaryPath), true, "fallback must persist rebuilt sidecar");
    store.close();

    // 2. Corrupt sidecar fallback rebuild.
    fs.writeFileSync(histSummaryPath, "{corrupt json", { mode: 0o600 });
    store = new TranscriptStore({ paths: value.paths, now: () => current, maxCachedJournalBytes: 1 });
    store.open();
    store.registerExistingSession({ profileId: "profile-1", sessionId: "hist-session" });
    store.registerExistingSession({ profileId: "profile-1", sessionId: "active-session" });
    store.listEvents("profile-1", "active-session");
    const repaired = store.summarizeUsageActivity("all", new Set(["profile-1"]));
    assert.equal(repaired.messages.total, 2);
    assert.deepEqual([...store.sessions.keys()], ["profile-1\0active-session"]);
    const parsedSummary = JSON.parse(fs.readFileSync(histSummaryPath, "utf8"));
    assert.equal(parsedSummary.schemaVersion, 1);
    store.close();

    // 3. readOnly mode never writes missing sidecars.
    fs.unlinkSync(histSummaryPath);
    const ro = new TranscriptStore({ paths: value.paths, now: () => current, readOnly: true });
    ro.openReadOnly();
    ro.listEvents("profile-1", "hist-session");
    assert.equal(ro.summarizeUsageActivity("all", new Set(["profile-1"])).messages.total, 1);
    assert.equal(fs.existsSync(histSummaryPath), false, "readOnly store must not write usage-summary.json");
    ro.close();
  } finally { value.cleanup(); }
});

test("external manifest.json modification invalidates cached rollups and sidecars", () => {
  const current = new Date(2026, 8, 21, 17, 0, 0).getTime();
  const value = fixture({ now: () => current });
  try {
    const seed = value.create();
    seed.open();
    seed.appendEvent({
      profileId: "profile-1", sessionId: "session-1", id: "ev-1",
      runId: "r1", kind: "user", content: { text: "first" }, runtimeRef: null,
      occurredAt: current - 2000,
    });
    seed.close();

    const dir = path.join(value.paths.agentsDir, "profile-1", "transcripts", "session-1");
    const manifestPath = path.join(dir, "manifest.json");
    const summaryPath = path.join(dir, "usage-summary.json");
    const oldSummaryBytes = fs.readFileSync(summaryPath);

    // Warm up reader store's in-memory sessionUsageSummaries via sidecar.
    const reader = value.create();
    reader.open();
    reader.registerExistingSession({ profileId: "profile-1", sessionId: "session-1" });
    assert.equal(reader.summarizeUsageActivity("all", new Set(["profile-1"])).messages.total, 1);

    // Another writer appends a second event; simulate stale sidecar on disk.
    const writer = value.create();
    writer.open();
    writer.appendEvent({
      profileId: "profile-1", sessionId: "session-1", id: "ev-2",
      runId: "r1", kind: "assistant", content: { text: "second" }, runtimeRef: null,
      occurredAt: current - 1000,
    });
    writer.close();
    fs.writeFileSync(summaryPath, oldSummaryBytes, { mode: 0o600 });

    // Reader detects manifestIdentity change and stale manifestChecksum, rebuilds accurately.
    assert.equal(reader.summarizeUsageActivity("all", new Set(["profile-1"])).messages.total, 2);

    // Tamper manifest.json externally without updating events.jsonl -> must fail closed.
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.eventCount = 99;
    manifest.checksum = checksumRecord(manifest);
    fs.writeFileSync(manifestPath, `${stableJson(manifest)}\n`, { mode: 0o600 });
    assert.throws(
      () => reader.summarizeUsageActivity("all", new Set(["profile-1"])),
      (error) => error.code === "TRANSCRIPT_MANIFEST_CORRUPT",
    );
    reader.close();
  } finally { value.cleanup(); }
});

(async () => {
  let passed = 0;
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log(`ok - ${item.name}`);
    } catch (error) {
      console.error(`not ok - ${item.name}`);
      console.error(error);
      process.exitCode = 1;
    }
  }
  if (passed === tests.length) console.log(`${passed} transcript store tests passed`);
})();
