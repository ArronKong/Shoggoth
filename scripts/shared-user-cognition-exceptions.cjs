"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture, A } = require("./fixtures/memory-repair-fixture.cjs");
const { ConversationMemoryService } = require("../app/agent-service/conversation-memory-service");
const {
  verifiedException,
} = require("../app/agent-service/shoggoth-memory/profile-calendar-exception.cjs");
const { constraints } = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
const { iso } = require("../app/agent-service/shoggoth-memory/recall-calendar.cjs");
const initial = "我相信植物园每周四都开放。";
const text = "植物园下周四开放吗？我已确认下周四闭园检修。";
const startMs = Date.parse("2026-12-12T09:00:00+08:00");
async function setup(t, features = {}) {
  const f = await fixture(t, {
    sharedUserProfile: true,
    timezone: "Asia/Shanghai",
    startMs,
    features,
    memorySearch: { enabled: true, rememberAcrossConversations: true },
  });
  const m = new ConversationMemoryService({
    memoryEngine: f.owner,
    memoryStore: f.owner.store,
    transcriptStore: f.service.transcriptStore,
    chatSessionStore: f.service.chatSessionStore,
    memoryProvenanceService: f.service.memoryProvenanceService,
    getRunSessionKey: (run) => run.sourceId,
  });
  const old = await f.owner.propose({
    profileId: f.B,
    scope: "user",
    classification: "explicit",
    content: initial,
    sourceRefs: ["user-edit:" + randomUUID()],
  });
  const session = f.session(),
    id = randomUUID();
  f.service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
  f.service.chatSessionStore.completeBinding(session.sessionKey, id, randomUUID());
  const current = f.turn(text, session);
  const lookup = (query, run) =>
    f.owner.cognition
      .choose({
        profileId: run ? A : f.B,
        workspace: f.workspace,
        query,
        run,
        mainSession: true,
        maxSensitivity: "private",
      })
      .map((r) => r.content);
  const save = async (overrides = {}) => {
    const args = {
      scope: "user",
      source: "chat",
      sourceId: session.sessionKey,
      classification: "explicit",
      expectedRevision: f.owner.store.getRevision(A),
      supersedes: old.id,
      sourceQuote: text,
      content: "植物园下周四（12月17日）闭园检修。",
      ...overrides,
    };
    return m.write("memory_save", A, args, {
      binding: m.bind("memory_save", args, current.run),
      operationId: randomUUID(),
    });
  };
  return { f, old, lookup, save, current };
}
test("a dated correction uses the actual transcript and keeps the original rule on the next occurrence", async (t) => {
  const { f, save, lookup, current } = await setup(t);
  assert.deepEqual(lookup(text, current.run), [initial]);
  const receipt = await save();
  assert.ok(receipt.saved);
  assert.equal(receipt.item.content, text);
  assert.equal((await save()).item.id, receipt.item.id);
  assert.equal(
    (await save({ supersedes: receipt.item.id, content: text })).item.id,
    receipt.item.id,
  );
  await f.finish(current);
  assert.deepEqual(lookup("植物园12月17日开放吗？"), [text]);
  assert.deepEqual(lookup("植物园12月24日开放吗？"), [initial]);
  assert.deepEqual(lookup("植物园下周四开放吗？"), [text]);
  assert.equal(f.owner.cognition.records.length, 2);
  assert.equal(f.modelCalls(), 0);
});
test("capture only a confirmed exception to an actually selected rule, once, with no model", async (t) => {
  const { f, lookup, current } = await setup(t);
  assert.deepEqual(lookup(text, current.run), [initial]);
  await f.finish(current);
  assert.deepEqual(lookup("植物园下周四开门吗？"), [text]);
  assert.deepEqual(lookup("植物园12月24日开放吗？"), [initial]);
  assert.equal(f.modelCalls(), 0);
});
test("disabled capture, missing authority, failed turn and unseen beliefs cannot write", async (t) => {
  for (const mode of ["disabled", "unseen", "failed"]) {
    const { f, lookup, current } = await setup(t, { quickCapture: mode !== "disabled" });
    if (mode !== "unseen") lookup(text, current.run);
    await f.finish(current, mode === "failed" ? "failed" : "completed");
    assert.equal(f.owner.cognition.records.length, 1);
    assert.equal(f.modelCalls(), 0);
  }
});
test("a stale revision, false quote or context-free answer cannot overwrite a shared belief", async (t) => {
  const { f, save } = await setup(t);
  await assert.rejects(save({ expectedRevision: 0 }), { code: "MEMORY_REVISION_CONFLICT" });
  await assert.rejects(save({ sourceQuote: "我已确认下周四开放。" }), {
    code: "CONVERSATION_SOURCE_INVALID",
  });
  await assert.rejects(
    save({ sourceQuote: "我已确认下周四闭园检修。", content: "我已确认下周四闭园检修。" }),
  );
  assert.equal(f.owner.cognition.records.length, 1);
});
test("reject ambiguous, provisional, hypothetical and mismatched statements; use the source calendar across years", () => {
  for (const other of [
    "植物园下周四开放吗？",
    "如果" + text,
    text + "请不要保存。",
    text.replace("确认", "听说"),
    text.replace("确认下周四", "确认下周五"),
    text.replace("闭园检修", "动物园闭园检修"),
    text.replace("闭园检修", "我要加班"),
    text.replace("闭园", "可能闭园"),
    "客户说：“" + text + "”",
  ]) {
    assert.equal(verifiedException(other), null);
    if (other.includes("确认")) assert.ok(constraints(other, "2026-12-31", 100).unresolved);
  }
  assert.equal(constraints(text.replace("闭园检修", "改为闭园"), "2026-12-31", 100).single, true);
  const when = constraints(text, "2026-12-31", 100);
  assert.equal(iso(when.from), "2027-01-07");
  assert.equal(iso(when.to), "2027-01-08");
  assert.equal(when.single, true);
});
test("disabling the session while the background write is in flight cancels it", async (t) => {
  const { f, lookup, current } = await setup(t);
  assert.deepEqual(lookup(text, current.run), [initial]);
  const prepare = f.owner.withMemoryWritePreparation.bind(f.owner);
  let changed = false;
  f.owner.withMemoryWritePreparation = async (...args) => {
    if (!changed) {
      changed = true;
      const scope = f.owner.activeMemoryCommands.scope(current.run.sourceId);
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
    }
    return prepare(...args);
  };
  await f.finish(current);
  assert.ok(changed);
  assert.equal(
    f.owner.activeMemoryCommands.scope(current.run.sourceId).observe().value.disabled,
    true,
  );
  assert.equal(f.owner.cognition.records.length, 1);
  assert.equal(f.modelCalls(), 0);
});
