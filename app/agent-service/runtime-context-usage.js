"use strict";

const CONTEXT_CAPABILITY_KEYS = Object.freeze([
  "context.usage.exact",
  "context.usage.estimated",
  "context.compact.native",
  "context.compact.auto",
]);
const usageFields = [
  "runtimeSessionId",
  "usedTokens",
  "contextWindow",
  "quality",
  "source",
  "observedAt",
];
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
function invalid() {
  throw Object.assign(new Error("Runtime context projection is invalid"), {
    code: "RUNTIME_CONTEXT_INVALID",
  });
}
function dataObject(value, fields) {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(descriptors).length !== fields.length ||
    fields.some((field) => !descriptors[field] || !Object.hasOwn(descriptors[field], "value"))
  )
    invalid();
  return Object.fromEntries(fields.map((field) => [field, descriptors[field].value]));
}
function validateRuntimeContextUsage(value) {
  const item = dataObject(value, usageFields);
  if (
    typeof item.runtimeSessionId !== "string" ||
    item.runtimeSessionId.length === 0 ||
    item.runtimeSessionId.length > 512 ||
    !item.runtimeSessionId.isWellFormed() ||
    item.runtimeSessionId.includes("\0") ||
    (item.usedTokens !== null && !integer(item.usedTokens)) ||
    (item.contextWindow !== null && !integer(item.contextWindow, 1)) ||
    !["exact", "estimated", "unknown"].includes(item.quality) ||
    !["runtime_event", "session_stats", "estimate"].includes(item.source) ||
    !integer(item.observedAt) ||
    (item.quality === "unknown") !== (item.usedTokens === null)
  )
    invalid();
  return Object.freeze(item);
}
function validateRuntimeContextCapabilities(value) {
  const item = dataObject(value, CONTEXT_CAPABILITY_KEYS);
  if (Object.values(item).some((value) => typeof value !== "boolean")) invalid();
  return Object.freeze(item);
}
// How Shoggoth asks a CLI to compact its own conversation. "command": a native
// command outside any turn, finished by the CLI's compacted notice (Codex
// thread/compact, OpenCode session summarize). "turn": `/compact` sent as one
// turn (Pi RPC compact, Grok Build built-in command). automatic: the admission
// budget requests it when no product summary is available. Pi and DeepSeek
// prefer product summaries. Their native command is also used to recover a
// waiting chat after a confirmed product summary timeout.
const NATIVE_COMPACTION = Object.freeze({
  codex: Object.freeze({ mode: "command", automatic: true }),
  opencode: Object.freeze({ mode: "command", automatic: true }),
  "grok-build": Object.freeze({ mode: "turn", automatic: true }),
  // Claude Code runs `/compact` as one turn and reports it with compact_boundary.
  "claude-code": Object.freeze({ mode: "turn", automatic: true }),
  pi: Object.freeze({ mode: "turn", automatic: false }),
  "deepseek-harness": Object.freeze({ mode: "turn", automatic: false }),
});
function nativeCompaction(runtime) {
  return Object.hasOwn(NATIVE_COMPACTION, runtime) ? NATIVE_COMPACTION[runtime] : null;
}
// The CLI compacts internally and exposes no command to trigger it (the
// Antigravity ACP server advertises only /plan). Admission leaves the planning
// budget to the CLI; transport limits still apply.
function selfManagedCompaction(runtime) {
  return runtime === "antigravity";
}
function runtimeContextCapabilities(runtime) {
  return validateRuntimeContextCapabilities({
    "context.usage.exact": ["codex", "grok-build", "antigravity"].includes(runtime),
    "context.usage.estimated": [
      "pi",
      "claude-code",
      "deepseek-harness",
      "opencode",
      "grok-build",
    ].includes(runtime),
    "context.compact.native": nativeCompaction(runtime) !== null,
    // Capability describes what the CLI supports, not a guarantee that the
    // user's CLI configuration currently enables automatic compaction.
    "context.compact.auto": [
      "codex",
      "pi",
      "opencode",
      "grok-build",
      "antigravity",
      "claude-code",
    ].includes(runtime),
  });
}
function unknownRuntimeContextUsage(
  runtimeSessionId,
  { contextWindow = null, observedAt = Date.now(), source = "runtime_event" } = {},
) {
  return validateRuntimeContextUsage({
    runtimeSessionId,
    usedTokens: null,
    contextWindow: integer(contextWindow, 1) ? contextWindow : null,
    quality: "unknown",
    source,
    observedAt,
  });
}
function codexRuntimeContextUsage(sessionId, event, observedAt = Date.now()) {
  const usedTokens = integer(event.contextUsedTokens) ? event.contextUsedTokens : null;
  return validateRuntimeContextUsage({
    runtimeSessionId: sessionId,
    usedTokens,
    contextWindow: integer(event.modelContextWindow, 1) ? event.modelContextWindow : null,
    quality: usedTokens === null ? "unknown" : "exact",
    source: "runtime_event",
    observedAt,
  });
}
function piRuntimeContextUsage(
  sessionId,
  stats,
  contextWindow,
  observedAt = Date.now(),
  messages = null,
  lastUsage = null,
) {
  // stats.tokens is cumulative billing usage in both supported Pi generations.
  // Older versions omit contextUsage. A reported null token count marks the
  // interval after compaction before the first usable assistant response.
  const current = stats?.contextUsage;
  const estimateFromMessages = current?.tokens === undefined && Array.isArray(messages);
  // A verified Pi tail can avoid loading the entire prior history. On
  // versions without contextUsage only the last model request is relevant.
  const estimateFromTail =
    !estimateFromMessages && current?.tokens === undefined && integer(lastUsage?.totalTokens, 1);
  const usedTokens = integer(current?.tokens)
    ? current.tokens
    : estimateFromMessages
      ? Math.ceil(Buffer.byteLength(JSON.stringify(messages), "utf8") / 3)
      : estimateFromTail
        ? lastUsage.totalTokens
        : null;
  return validateRuntimeContextUsage({
    runtimeSessionId: sessionId,
    usedTokens,
    contextWindow: integer(contextWindow, 1)
      ? contextWindow
      : integer(current?.contextWindow, 1)
        ? current.contextWindow
        : null,
    quality: usedTokens === null ? "unknown" : "estimated",
    source: estimateFromMessages || estimateFromTail ? "estimate" : "session_stats",
    observedAt,
  });
}

function claudeRuntimeContextUsage(sessionId, usage, contextWindow, observedAt = Date.now()) {
  const keys = [
    "input_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "output_tokens",
  ];
  // One assistant response describes one model request. modelUsage on the
  // terminal result aggregates the whole run and must never be its numerator.
  const values = keys.map((key) => usage?.[key] ?? (key.startsWith("cache_") ? 0 : null));
  const sum = values.every((value) => integer(value))
    ? values.reduce((total, value) => total + value, 0)
    : null;
  const usedTokens = integer(sum) ? sum : null;
  return validateRuntimeContextUsage({
    runtimeSessionId: sessionId,
    usedTokens,
    contextWindow: integer(contextWindow, 1) ? contextWindow : null,
    quality: usedTokens === null ? "unknown" : "estimated",
    source: "runtime_event",
    observedAt,
  });
}

module.exports = {
  CONTEXT_CAPABILITY_KEYS,
  validateRuntimeContextUsage,
  validateRuntimeContextCapabilities,
  runtimeContextCapabilities,
  nativeCompaction,
  selfManagedCompaction,
  unknownRuntimeContextUsage,
  codexRuntimeContextUsage,
  piRuntimeContextUsage,
  claudeRuntimeContextUsage,
};
