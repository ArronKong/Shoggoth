"use strict";

// The usage journal already deduplicates runtime responses. Project its rows
// on demand instead of duplicating them in the transcript or watch database.
// Only the detail preview is bounded. Totals cover the entire Run.
const MAX_ROUNDS = 100;
const COUNTS = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "uncachedInputTokens",
];
const INCLUSIVE = new Set(["codex", "antigravity", "claude-code"]);
const SPLIT = new Set(["opencode", "deepseek-harness"]);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const timestamp = (n) => count(n) && n <= 8_640_000_000_000_000;
const fields = (row, keys) =>
  !!row &&
  Object.getPrototypeOf(row) === Object.prototype &&
  Object.keys(row).length === keys.length &&
  keys.every((key) => Object.hasOwn(row, key));

function uncached({ inputTokens, cachedInputTokens, cacheWriteInputTokens }) {
  if (!count(cachedInputTokens) || !count(cacheWriteInputTokens)) return null;
  const n = inputTokens - cachedInputTokens - cacheWriteInputTokens;
  return count(n) ? n : null;
}

function validCounts(row) {
  return (
    count(row.inputTokens) &&
    count(row.outputTokens) &&
    [row.cachedInputTokens, row.cacheWriteInputTokens].every((n) => n === null || count(n)) &&
    (row.uncachedInputTokens === null || row.uncachedInputTokens === uncached(row))
  );
}

// Store records and the original watch receipt use the runtime's own fields.
// OpenCode reports cache reads/writes and reasoning separately. The DeepSeek
// bridge also separates cache, but includes reasoning in output. Never infer a
// convention from the model name, the relative counts or a provider's total.
function projectRound(record) {
  const { runtime, createdAt } = record;
  let {
    inputTokens,
    outputTokens,
    cachedInputTokens = null,
    cacheWriteInputTokens = null,
  } = record;
  let uncachedInputTokens = null;
  // The standalone partial-history reviewer persisted placeholder zeroes
  // because its model-only response only retained input and output totals.
  if (record.threadId?.startsWith("model-only:") && !cachedInputTokens && !cacheWriteInputTokens) {
    cachedInputTokens = cacheWriteInputTokens = null;
  } else if (SPLIT.has(runtime)) {
    if (
      !count(cachedInputTokens) ||
      !count(cacheWriteInputTokens) ||
      (runtime === "opencode" && !count(record.reasoningOutputTokens))
    )
      return null;
    uncachedInputTokens = inputTokens;
    inputTokens += cachedInputTokens + cacheWriteInputTokens;
    if (runtime === "opencode") outputTokens += record.reasoningOutputTokens;
  } else {
    // Older Claude, Pi and Grok adapters fill missing counters with zero.
    // Without the original fields, preserve known counts and hide estimates.
    if (runtime !== "codex" && runtime !== "antigravity") {
      if (cachedInputTokens === 0) cachedInputTokens = null;
      if (cacheWriteInputTokens === 0) cacheWriteInputTokens = null;
    }
    if (INCLUSIVE.has(runtime))
      uncachedInputTokens = uncached({ inputTokens, cachedInputTokens, cacheWriteInputTokens });
  }
  return {
    createdAt,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    uncachedInputTokens,
  };
}

function totals(rows) {
  const sums = Object.fromEntries(COUNTS.map((key) => [key, 0]));
  for (const row of rows)
    for (const key of COUNTS) {
      sums[key] = sums[key] === null || row[key] === null ? null : sums[key] + row[key];
    }
  return sums;
}

function validRunUsageBreakdown(value, receipt) {
  const split = Object.hasOwn(value ?? {}, "reportedUsage");
  const reported = split ? value.reportedUsage : value;
  if (
    !fields(value, [...COUNTS, "roundCount", "rounds", ...(split ? ["reportedUsage"] : [])]) ||
    !validCounts(value) ||
    (split &&
      (!fields(reported, ["inputTokens", "outputTokens"]) ||
        !count(reported.inputTokens) ||
        reported.inputTokens > value.inputTokens ||
        (value.uncachedInputTokens !== null &&
          reported.inputTokens !== value.uncachedInputTokens) ||
        !count(reported.outputTokens) ||
        reported.outputTokens > value.outputTokens)) ||
    // A revised delivery can include a second model-only call. An explicit
    // unknown total is not permission to substitute the smaller WorkRun.
    (receipt != null &&
      ["inputTokens", "outputTokens"].some((key) => reported[key] !== receipt[key])) ||
    !count(value.roundCount) ||
    !Array.isArray(value.rounds) ||
    !value.rounds.length ||
    value.rounds.length > Math.min(value.roundCount, MAX_ROUNDS) ||
    !value.rounds.every(
      (row, i) =>
        fields(row, [...COUNTS, "createdAt"]) &&
        validCounts(row) &&
        timestamp(row.createdAt) &&
        (!i || row.createdAt >= value.rounds[i - 1].createdAt),
    )
  )
    return false;
  const visible = totals(value.rounds);
  return COUNTS.every((key) =>
    value.roundCount === value.rounds.length
      ? visible[key] === value[key]
      : value[key] === null || (visible[key] !== null && visible[key] <= value[key]),
  );
}

function runUsageBreakdown(getRunUsage, profileId, runId, receipt) {
  if (!getRunUsage || !profileId || !runId) return;
  try {
    const records = getRunUsage(profileId, runId);
    if (
      !records?.length ||
      records.some(
        (r) =>
          r.profileId !== profileId ||
          r.runId !== runId ||
          !timestamp(r.createdAt) ||
          !count(r.inputTokens) ||
          !count(r.outputTokens),
      )
    )
      return;
    if (records.some((r) => r.runtime !== records[0].runtime)) return;
    const rows = records.map(projectRound);
    if (rows.some((row) => !row || !validCounts(row))) return;
    const result = { ...totals(rows), roundCount: rows.length, rounds: rows.slice(0, MAX_ROUNDS) };
    if (SPLIT.has(records[0].runtime)) {
      result.reportedUsage = {
        inputTokens: records.reduce((sum, record) => sum + record.inputTokens, 0),
        outputTokens: records.reduce((sum, record) => sum + record.outputTokens, 0),
      };
    }
    if (validRunUsageBreakdown(result, receipt)) return result;
  } catch {
    // Unavailable telemetry must not prevent opening a task or run.
  }
}

module.exports = { runUsageBreakdown, validRunUsageBreakdown };
