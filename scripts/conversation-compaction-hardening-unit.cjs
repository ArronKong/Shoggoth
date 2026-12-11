#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { parseConversationSummary, extractFirstJsonObject, SUMMARY_JSON_SCHEMA } = require("../app/agent-service/conversation-compaction");
const { ConversationCheckpointStore, SUMMARY_FIELDS, normalizeSummary, validateSummary, scrubSummarySecrets } = require("../app/agent-service/conversation-checkpoint-store");
const { compactionErrorCode, isCorrectiveSummaryRetryable, MESSAGES } = require("../app/agent-service/product-context-protocol");
const { hasSecret } = require("../app/agent-service/memory-content");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");
const { openFixture, waitUntil, PROFILE_ID, SESSION_KEY, recoveryStore } = require("./shoggoth-work-run-coordinator-unit.cjs");
const { load: loadUiTs } = require("./fixtures/load-ui-typescript.cjs");
const zhCatalog = require("../app/agent-service/chat-error-messages.json");

function emptySummary(overrides = {}) {
  return { ...Object.fromEntries(SUMMARY_FIELDS.map(field => [field, []])), ...overrides };
}

test("parseConversationSummary extracts balanced JSON from prose, fences without trailing newline, and embedded braces", () => {
  const rawFence = "Sure, here is the checkpoint:\n```json\n{\"goal\": [\"Fix {a: b} parser\"], \"state\": [\"in progress\"]}```\nLet me know if you need anything else.";
  const parsedFence = parseConversationSummary(rawFence);
  assert.deepEqual(parsedFence.goal, ["Fix {a: b} parser"]);
  assert.deepEqual(parsedFence.state, ["in progress"]);
  for (const field of SUMMARY_FIELDS) {
    assert.ok(Array.isArray(parsedFence[field]), `field ${field} should be backfilled`);
  }

  const leadingUnmatchedBrace = "Draft {summary note: {\"goal\": [\"Keep exact IDs\"], \"nextActions\": [\"User will review\"]}\nTrailing text.";
  const parsedUnmatched = parseConversationSummary(leadingUnmatchedBrace);
  assert.deepEqual(parsedUnmatched.goal, ["Keep exact IDs"]);
  assert.deepEqual(parsedUnmatched.nextActions, ["User will review"]);

  const nonJsonBrace = "Metadata {not: json} followed by {\"decisions\": [\"Use balanced scan\"]}.";
  const parsedAfterNonJson = parseConversationSummary(nonJsonBrace);
  assert.deepEqual(parsedAfterNonJson.decisions, ["Use balanced scan"]);
});

test("normalizeSummary backfills missing fields, ignores unknown keys, filters empty/null entries, and scrubs secrets", () => {
  const syntheticOpenAiKey = ["sk", "proj", "1234567890abcdef123456"].join("-");
  const syntheticAwsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const syntheticJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".");
  const syntheticPem = ["-----BEGIN ", "RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END ", "RSA PRIVATE KEY-----"].join("");
  const secretSamples = [
    `Used OpenAI key ${syntheticOpenAiKey} in staging`,
    `AWS key ${syntheticAwsKey} was mentioned`,
    `JWT ${syntheticJwt}`,
    "api_key=supersecretvalue123456",
    "password: mySuperSecretPassword99",
    "验证码是 654321 请勿泄露",
    syntheticPem,
  ];
  for (const sample of secretSamples) {
    assert.equal(hasSecret(sample), true, `sample must trigger secret detection before scrubbing: ${sample}`);
  }
  const normalized = parseConversationSummary(JSON.stringify({
    goal: ["Ship compaction hardening", "", "   ", null, undefined],
    state: "Single string state",
    constraints: secretSamples,
    extraUnknownKey: ["should be ignored"],
    anotherExtra: 42,
  }));
  assert.deepEqual(Object.keys(normalized).sort(), [...SUMMARY_FIELDS].sort());
  assert.deepEqual(normalized.goal, ["Ship compaction hardening"]);
  assert.deepEqual(normalized.state, ["Single string state"]);
  assert.equal(normalized.constraints.length, secretSamples.length);
  for (const item of normalized.constraints) {
    assert.equal(hasSecret(item), false, `secret should be scrubbed: ${item}`);
    assert.match(item, /<redacted>/u);
  }
  assert.equal(scrubSummarySecrets("plain factual statement"), "plain factual statement");
  assert.equal(Object.hasOwn(normalized, "extraUnknownKey"), false);
  assert.deepEqual(normalized.openQuestions, []);
});

test("normalizeSummary deterministically trims summaries slightly exceeding 16 KB to fit budget", () => {
  const verbose = emptySummary({
    goal: ["Preserve primary goal"],
    state: Array.from({ length: 12 }, (_, i) => `Step ${i}: ${"detailed progress note ".repeat(75)}`),
    decisions: ["Use deterministic trimming"],
  });
  const rawBytes = Buffer.byteLength(JSON.stringify(verbose));
  assert.ok(rawBytes > 16 * 1024 && rawBytes <= 32 * 1024, `expected 16KB..32KB, got ${rawBytes}`);
  const trimmedA = normalizeSummary(verbose);
  const trimmedB = normalizeSummary(verbose);
  assert.deepEqual(trimmedA, trimmedB, "trimming must be deterministic");
  assert.ok(Buffer.byteLength(JSON.stringify(trimmedA)) <= 16 * 1024);
  assert.deepEqual(trimmedA.goal, ["Preserve primary goal"]);
  assert.deepEqual(trimmedA.decisions, ["Use deterministic trimming"]);
  assert.doesNotThrow(() => validateSummary(trimmedA));
});

test("parseConversationSummary rejects unrelated JSON objects and strict validateSummary still enforces invariants", () => {
  assert.throws(() => parseConversationSummary('{"error": "model refused"}'), error => {
    assert.equal(error.code, "CHECKPOINT_INVALID");
    assert.match(error.validationReason, /at least one required field/u);
    return true;
  });
  assert.throws(() => parseConversationSummary("no json here at all"), error => {
    assert.equal(error.code, "CHECKPOINT_INVALID");
    assert.match(error.validationReason, /valid JSON object/u);
    return true;
  });
  assert.equal(extractFirstJsonObject("just prose"), null);
  assert.throws(() => validateSummary({ goal: ["missing other fields"] }), { code: "CHECKPOINT_INVALID" });
  assert.throws(() => validateSummary(emptySummary({ goal: [["sk", "proj", "1234567890abcdef123456"].join("-")] })), { code: "CHECKPOINT_INVALID" });
});

test("granular compaction error-code mapping and zh/en i18n alignment", () => {
  assert.equal(compactionErrorCode({ code: "MODEL_ONLY_FAILED" }), "PRODUCT_COMPACTION_MODEL_FAILED");
  assert.equal(compactionErrorCode({ code: "MODEL_ONLY_UNSUPPORTED" }), "PRODUCT_COMPACTION_UNSUPPORTED");
  assert.equal(compactionErrorCode({ code: "MODEL_ONLY_TOOLS_FORBIDDEN" }), "PRODUCT_COMPACTION_UNSUPPORTED");
  assert.equal(compactionErrorCode({ code: "CHECKPOINT_STALE" }), "PRODUCT_COMPACTION_SOURCE_STALE");
  assert.equal(compactionErrorCode({ code: "CONTEXT_SOURCE_STALE" }), "PRODUCT_COMPACTION_SOURCE_STALE");
  assert.equal(compactionErrorCode({ code: "CONTEXT_RECORD_TOO_LARGE" }), "PRODUCT_COMPACTION_BUDGET_TOO_SMALL");
  assert.equal(compactionErrorCode({ code: "CONTEXT_INPUT_TOO_LARGE" }), "PRODUCT_COMPACTION_BUDGET_TOO_SMALL");
  assert.equal(compactionErrorCode({ code: "CONTEXT_BUDGET_TOO_SMALL" }), "PRODUCT_COMPACTION_BUDGET_TOO_SMALL");

  assert.equal(isCorrectiveSummaryRetryable("MODEL_ONLY_OUTPUT_INVALID"), true);
  assert.equal(isCorrectiveSummaryRetryable("CHECKPOINT_INVALID"), true);
  assert.equal(isCorrectiveSummaryRetryable("CHECKPOINT_SUMMARY_TOO_LARGE"), true);
  assert.equal(isCorrectiveSummaryRetryable("RUNTIME_AUTH_REQUIRED"), false);
  assert.equal(isCorrectiveSummaryRetryable("MODEL_ONLY_ACCEPTANCE_UNKNOWN"), false);

  const enCatalog = loadUiTs("i18n/chatErrorMessages.en.ts").default;
  const zhCompactionCodes = Object.keys(zhCatalog.productContext).filter(k => k.startsWith("PRODUCT_COMPACTION_")).sort();
  const enCompactionCodes = Object.keys(enCatalog.productContext).filter(k => k.startsWith("PRODUCT_COMPACTION_")).sort();
  assert.deepEqual(zhCompactionCodes, enCompactionCodes);
  for (const code of [
    "PRODUCT_COMPACTION_MODEL_FAILED",
    "PRODUCT_COMPACTION_UNSUPPORTED",
    "PRODUCT_COMPACTION_SOURCE_STALE",
    "PRODUCT_COMPACTION_BUDGET_TOO_SMALL",
  ]) {
    assert.ok(MESSAGES[code]?.length > 0, `zh message missing for ${code}`);
    assert.ok(enCatalog.productContext[code]?.length > 0, `en message missing for ${code}`);
    assert.doesNotMatch(enCatalog.productContext[code], /\p{Script=Han}/u);
    assert.doesNotMatch(MESSAGES[code], /\bPRODUCT_COMPACTION_/u);
    assert.doesNotMatch(enCatalog.productContext[code], /\bPRODUCT_COMPACTION_/u);
  }
});

async function makeCompactionFixture({ rounds = 40, structuredOutput = false } = {}) {
  const context = contextFixture();
  const checkpoints = new ConversationCheckpointStore({ paths: context.paths, transcriptStore: context.transcripts });
  checkpoints.open();
  const execution = recoveryStore();
  const value = await openFixture({
    transcriptStore: context.transcripts,
    conversationCheckpointStore: checkpoints,
    runExecutionStore: execution,
    getNativeRuntimeConfig: () => ({ flags: { runtimeContextLifecycleV1: true, runtimeAdmissionV1: true }, maxActive: 2, startupConcurrency: 2 }),
  });
  const original = value.productStore.getAgentProfile;
  value.coordinator.getRuntimeModelContextWindow = () => 16_000;
  value.productStore.getAgentProfile = id => ({ ...original.call(value.productStore, id), defaultBindingId: "test-binding" });
  for (let i = 0; i < rounds; i++) {
    for (const kind of ["user", "assistant"]) {
      context.transcripts.appendEvent({
        profileId: PROFILE_ID, sessionId: value.sessions.session.id, runId: `old-${i}`,
        id: `${kind}-${i}`, kind,
        content: { text: i === 0 ? "Preserve blue triangles." : `${i}: ${"progress ".repeat(60)}` },
        contextExcluded: false, runtimeRef: null, occurredAt: 500,
      });
    }
  }
  const acquire = value.coordinator.runtimeManager.acquire.bind(value.coordinator.runtimeManager);
  value.coordinator.runtimeManager.canGenerateModelOnly = () => true;
  const inputs = [];
  let handler = async () => ({ text: JSON.stringify(emptySummary({ goal: ["Preserve blue triangles"] })), model: "test-model" });
  value.coordinator.runtimeManager.acquire = async (...args) => {
    const host = await acquire(...args);
    const facade = Object.create(host);
    Object.defineProperties(facade, {
      capabilities: { value: { ...host.capabilities, "model.generate.toolFree": true, ...(structuredOutput ? { "model.generate.structuredOutput": true } : {}) } },
      generateModelOnly: { value: async input => { inputs.push(input); return handler(input, inputs.length); } },
    });
    return facade;
  };
  return {
    ...value, context, checkpoints, inputs,
    setHandler(fn) { handler = fn; },
    async cleanup() { await value.coordinator.close(); checkpoints.close(); context.cleanup(); },
  };
}

test("bounded corrective retry feeds validation error back to the model and succeeds on the second attempt", async () => {
  const f = await makeCompactionFixture({ structuredOutput: true });
  try {
    f.setHandler(async (_input, attempt) => {
      if (attempt === 1) return { text: "Sorry, I forgot to format this as JSON.", model: "test-model" };
      return { text: JSON.stringify(emptySummary({ goal: ["Preserve blue triangles"] })), model: "test-model" };
    });
    const compacted = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "corrective-retry-ok" });
    await f.coordinator.waitForIdle(compacted.runId);
    const run = f.dispatcher.getRun(compacted.runId);
    assert.equal(run.status, "completed");
    assert.equal(f.inputs.length, 2);
    assert.equal(f.inputs[1].operationId, `${f.inputs[0].operationId}-format-retry`);
    assert.match(f.inputs[1].prompt, /Your previous summary response was rejected/u);
    assert.match(f.inputs[1].prompt, /valid JSON object/u);
    assert.deepEqual(f.inputs[0].outputSchema, SUMMARY_JSON_SCHEMA);
    assert.ok(f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id));
  } finally { await f.cleanup(); }
});

test("bounded corrective retry stops after 1 retry when model keeps returning invalid output", async () => {
  const f = await makeCompactionFixture();
  try {
    f.setHandler(async () => ({ text: '{"unrelated": true}', model: "test-model" }));
    const compacted = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "corrective-retry-bounded" });
    await f.coordinator.waitForIdle(compacted.runId);
    const run = f.dispatcher.getRun(compacted.runId);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "CHECKPOINT_INVALID");
    assert.equal(f.inputs.length, 2, "must not exceed 1 corrective retry");
    assert.equal(f.checkpoints.get(PROFILE_ID, f.sessions.session.id), null);
  } finally { await f.cleanup(); }
});

test("compaction maps MODEL_ONLY_FAILED to PRODUCT_COMPACTION_MODEL_FAILED and preserves upstreamCode diagnostics", async () => {
  const f = await makeCompactionFixture();
  try {
    f.setHandler(async () => {
      const err = Object.assign(new Error("model failed"), {
        code: "MODEL_ONLY_FAILED",
        failure: { message: "Provider returned 502 Bad Gateway", httpStatus: 502, upstreamCode: "BAD_GATEWAY" },
      });
      throw err;
    });
    const compacted = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "upstream-diag-test" });
    await f.coordinator.waitForIdle(compacted.runId);
    const run = f.dispatcher.getRun(compacted.runId);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "PRODUCT_COMPACTION_MODEL_FAILED");
    const sub = f.coordinator.runStreams.get(compacted.runId).subscribe({ streamId: null, afterSeq: 0 }, () => {});
    sub.unsubscribe();
    const terminal = sub.events.findLast(e => e.type === "terminal");
    assert.equal(terminal?.payload?.failure?.upstreamCode, "BAD_GATEWAY");
    assert.equal(terminal?.payload?.failure?.httpStatus, 502);
  } finally { await f.cleanup(); }
});

test("model-switch #summaryProfile falls back from unsupported source binding to eligible target binding, but honors explicit compactionBindingId", async () => {
  const f = await makeCompactionFixture();
  try {
    const bindings = [
      { id: "source-binding", runtime: "codex", runtimeProfileId: "p-src", runtimeAccountId: "a-src", enabled: true, defaultModel: "src-model" },
      { id: "target-binding", runtime: "pi", runtimeProfileId: "p-tgt", runtimeAccountId: "a-tgt", enabled: true, defaultModel: "tgt-model" },
      { id: "unchosen-binding", runtime: "opencode", runtimeProfileId: "p-other", runtimeAccountId: "a-other", enabled: true, defaultModel: "other-model" },
    ];
    let policy = { compactionBindingId: null };
    f.coordinator.runtimeSelectionPolicyStore = { get: () => policy };
    f.productStore.getAgentRuntimeBindings = () => ({ bindings });
    f.productStore.resolveAgentRuntimeProfile = (_profileId, bindingId) => {
      const b = bindings.find(item => item.id === bindingId) || bindings[0];
      return { id: PROFILE_ID, selectedBindingId: b.id, defaultBindingId: b.id, ...b };
    };
    f.coordinator.runtimeManager.canGenerateModelOnly = runtime => runtime === "pi" || runtime === "opencode";

    // Without nextRuntimeSelection: source binding (codex) unsupported -> must NOT select unchosen bindings.
    const baseSession = { ...f.sessions.session, runtimeBindingId: "source-binding", nextRuntimeSelection: null };
    const baseCtx = f.coordinator.getRuntimeContext(baseSession).productContext;
    assert.equal(baseCtx.automatic, "unavailable");
    assert.equal(baseCtx.summaryBindingId, null);

    // With staged nextRuntimeSelection pointing to eligible target-binding -> falls back to target-binding!
    const switchingSession = {
      ...baseSession,
      nextRuntimeSelection: { bindingId: "target-binding", model: "tgt-model-chosen", modelProviderRef: null },
    };
    const switchCtx = f.coordinator.getRuntimeContext(switchingSession).productContext;
    assert.equal(switchCtx.automatic, "enabled");
    assert.equal(switchCtx.summaryBindingId, "target-binding");
    assert.equal(switchCtx.summaryRuntime, "pi");
    assert.equal(switchCtx.summaryModel, "tgt-model-chosen");

    // With explicit compactionBindingId pointing to unsupported source-binding -> must honor policy strictly!
    policy = { compactionBindingId: "source-binding" };
    const pinnedCtx = f.coordinator.getRuntimeContext(switchingSession).productContext;
    assert.equal(pinnedCtx.automatic, "unavailable");
    assert.equal(pinnedCtx.summaryBindingId, null);
  } finally { await f.cleanup(); }
});

test("model-switch compaction falls back from a failing source binding to an eligible target binding", async () => {
  const f = await makeCompactionFixture();
  try {
    const baseProfile = f.productStore.getAgentProfile(PROFILE_ID);
    const bindings = [
      { id: "source-binding", runtime: baseProfile.runtime, runtimeProfileId: baseProfile.runtimeProfileId, runtimeAccountId: baseProfile.runtimeAccountId, enabled: true, defaultModel: "src-model" },
      { id: "target-binding", runtime: baseProfile.runtime, runtimeProfileId: baseProfile.runtimeProfileId, runtimeAccountId: baseProfile.runtimeAccountId, enabled: true, defaultModel: "tgt-model" },
    ];
    f.coordinator.runtimeSelectionPolicyStore = { get: () => ({ compactionBindingId: null }) };
    f.productStore.getAgentRuntimeBindings = () => ({ bindings });
    f.productStore.resolveAgentRuntimeProfile = (_profileId, bindingId) => {
      const b = bindings.find(item => item.id === bindingId) || bindings[0];
      return { ...baseProfile, ...b, id: PROFILE_ID, selectedBindingId: b.id, defaultBindingId: b.id };
    };
    f.coordinator.runtimeManager.canGenerateModelOnly = () => true;
    f.sessions.session.runtimeBindingId = "source-binding";
    f.sessions.session.nextRuntimeSelection = { bindingId: "target-binding", model: "tgt-model", modelProviderRef: null };

    const attemptedModels = [];
    f.setHandler(async input => {
      attemptedModels.push(input.model);
      if (input.model === "src-model") {
        throw Object.assign(new Error("source binding failed"), { code: "MODEL_ONLY_FAILED" });
      }
      return { text: JSON.stringify(emptySummary({ goal: ["Preserve blue triangles"] })), model: input.model };
    });

    // First compaction tries source-binding and fails with MODEL_ONLY_FAILED.
    const first = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "switch-fail-1" });
    await f.coordinator.waitForIdle(first.runId);
    assert.equal(f.dispatcher.getRun(first.runId).status, "failed");
    assert.equal(f.dispatcher.getRun(first.runId).errorCode, "PRODUCT_COMPACTION_MODEL_FAILED");

    // Second compaction during staged model switch falls back to eligible target-binding and succeeds.
    const second = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "switch-fallback-2" });
    await f.coordinator.waitForIdle(second.runId);
    assert.equal(f.dispatcher.getRun(second.runId).status, "completed");
    assert.deepEqual(attemptedModels, ["src-model", "tgt-model"]);
    assert.ok(f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id));
  } finally { await f.cleanup(); }
});

test("normalizeSummary and trimSummaryToBudget re-scrub when truncation slices through <redacted> or env references", () => {
  // 1. Truncating through "<redacted>" at MAX_SUMMARY_ITEM_BYTES (4096) in normalizeSummary.
  const longRedacted = `${"a".repeat(4084)}token=<redacted>`;
  assert.equal(hasSecret(longRedacted), false);
  const norm1 = normalizeSummary({ goal: [longRedacted] });
  assert.equal(hasSecret(norm1.goal[0]), false);
  assert.ok(Buffer.byteLength(norm1.goal[0]) <= 4096);

  // 2. Truncating through an ENV_REFERENCE at MAX_SUMMARY_ITEM_BYTES (4096).
  const longEnvRef = `${"b".repeat(4080)}api_key=\${MY_SERVICE_TOKEN}`;
  assert.equal(hasSecret(longEnvRef), false);
  const norm2 = normalizeSummary({ goal: [longEnvRef] });
  assert.equal(hasSecret(norm2.goal[0]), false);
  assert.ok(Buffer.byteLength(norm2.goal[0]) <= 4096);

  // 3. Truncating through "<redacted>" during trimSummaryToBudget (over 16 KB total, trimmed to <= 2048/1024/etc.).
  const nearCap = `${"c".repeat(2037)}token=<redacted> extra tail padding`;
  const big = {
    goal: Array.from({ length: 12 }, () => nearCap),
    decisions: [],
    constraints: [],
    open_work: [],
    artifacts: [],
  };
  const norm3 = normalizeSummary(big);
  assert.ok(norm3.goal.length > 0);
  for (const item of norm3.goal) {
    assert.equal(hasSecret(item), false);
    assert.ok(Buffer.byteLength(item) <= 4096);
  }
});

test("explicit compactionBindingId does not trigger redundant fallback when excluded after failure", async () => {
  const f = await makeCompactionFixture();
  try {
    const baseProfile = f.productStore.getAgentProfile(PROFILE_ID);
    const bindings = [
      { id: "pinned-binding", runtime: baseProfile.runtime, runtimeProfileId: baseProfile.runtimeProfileId, runtimeAccountId: baseProfile.runtimeAccountId, enabled: true, defaultModel: "pinned-model" },
      { id: "target-binding", runtime: baseProfile.runtime, runtimeProfileId: baseProfile.runtimeProfileId, runtimeAccountId: baseProfile.runtimeAccountId, enabled: true, defaultModel: "tgt-model" },
    ];
    f.coordinator.runtimeSelectionPolicyStore = { get: () => ({ compactionBindingId: "pinned-binding" }) };
    f.productStore.getAgentRuntimeBindings = () => ({ bindings });
    f.productStore.resolveAgentRuntimeProfile = (_profileId, bindingId) => {
      const b = bindings.find(item => item.id === bindingId) || bindings[0];
      return { ...baseProfile, ...b, id: PROFILE_ID, selectedBindingId: b.id, defaultBindingId: b.id };
    };
    f.coordinator.runtimeManager.canGenerateModelOnly = () => true;
    f.sessions.session.runtimeBindingId = "pinned-binding";
    f.sessions.session.nextRuntimeSelection = { bindingId: "target-binding", model: "tgt-model", modelProviderRef: null };

    let calls = 0;
    f.setHandler(async () => {
      calls += 1;
      throw Object.assign(new Error("pinned failed"), { code: "MODEL_ONLY_FAILED" });
    });

    const first = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "pinned-fail-1" });
    await f.coordinator.waitForIdle(first.runId);
    assert.equal(f.dispatcher.getRun(first.runId).status, "failed");
    assert.equal(calls, 1);

    // Next automatic compaction on the same session must NOT treat the failed explicit binding as a fallback.
    const autoPlan = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "pinned-fail-2" });
    await f.coordinator.waitForIdle(autoPlan.runId);
    // Explicit manual /compact still runs once on pinned-binding, never switching to target-binding.
    assert.equal(calls, 2);
  } finally { await f.cleanup(); }
});

test("Codex MEMORY_IMPORT_OUTPUT_INVALID gets bounded corrective retry", async () => {
  const f = await makeCompactionFixture();
  try {
    const baseProfile = f.productStore.getAgentProfile(PROFILE_ID);
    const codexProfile = { ...baseProfile, runtime: "codex" };
    f.productStore.getAgentProfile = () => codexProfile;
    f.productStore.resolveAgentRuntimeProfile = () => ({ ...codexProfile, selectedBindingId: baseProfile.selectedBindingId, defaultBindingId: baseProfile.defaultBindingId });
    f.coordinator.runtimeManager.canGenerateModelOnly = () => true;
    const origAcquire = f.coordinator.runtimeManager.acquire.bind(f.coordinator.runtimeManager);
    const prompts = [];
    f.coordinator.runtimeManager.acquire = async (...args) => {
      const host = await origAcquire(...args);
      const listeners = new Set();
      let seq = 0;
      const facade = Object.create(host);
      Object.defineProperties(facade, {
        capabilities: { value: { ...host.capabilities, "model.generate.toolFree": true, "model.session.release": false } },
        generateModelOnly: { value: undefined },
        subscribe: { value: fn => { listeners.add(fn); return () => listeners.delete(fn); } },
        sessionStart: { value: async () => ({ session: { id: `codex-iso-${++seq}` }, model: "test-model" }) },
        turnStart: {
          value: async ({ sessionId, prompt, text, input }) => {
            prompts.push(prompt ?? text ?? input?.[0]?.text ?? "");
            const turnId = `turn-${prompts.length}`;
            const attempt = prompts.length;
            setImmediate(() => {
              if (attempt === 2) {
                for (const fn of listeners) {
                  fn({ type: "text", sessionId, turnId, itemId: "item-1", text: JSON.stringify(emptySummary({ goal: ["Codex corrective retry succeeded"] })) });
                }
              }
              // Attempt 1 emits complete with empty text -> #generateIsolatedCodexText throws MEMORY_IMPORT_OUTPUT_INVALID.
              for (const fn of listeners) {
                fn({ type: "complete", sessionId, turnId, status: "completed" });
              }
            });
            return { turn: { id: turnId } };
          },
        },
        assertExecutionProviderCurrent: { value: () => {} },
      });
      return facade;
    };

    const compacted = await f.coordinator.compactConversation({ sessionKey: SESSION_KEY, operationId: "codex-corrective-retry" });
    await f.coordinator.waitForIdle(compacted.runId);
    assert.equal(f.dispatcher.getRun(compacted.runId).status, "completed");
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /IMPORTANT: Your previous summary response was rejected/u);
    const cp = f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id);
    assert.deepEqual(cp?.summary?.goal, ["Codex corrective retry succeeded"]);
  } finally { await f.cleanup(); }
});

