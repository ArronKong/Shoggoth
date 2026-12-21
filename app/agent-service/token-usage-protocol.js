"use strict";

const USAGE_RANGES = new Set(["today", "7d", "30d", "90d", "1y", "all"]);
const MAX_USAGE_RESULT_BYTES = 60 * 1024;
const MAX_USAGE_EXPORT_PAGE_BYTES = 48 * 1024;
const MAX_FILTER_MODELS = 32;
const MAX_SPEND_LIMIT_USD = 1_000_000;
const PART_FIELDS = Object.freeze([
  "totalTokens", "totalCost", "inputTokens", "outputTokens",
  "cacheReadTokens", "cacheWriteTokens", "reasoningTokens",
]);
const BACKEND_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/u;

function exactObject(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === fields.length
    && fields.every((field) => Object.prototype.hasOwnProperty.call(value, field));
}

function boundedString(value, maxBytes = 512, nullable = false) {
  return (nullable && value === null) || (typeof value === "string" && value.length > 0
    && value.isWellFormed() && !value.includes("\0")
    && Buffer.byteLength(value, "utf8") <= maxBytes);
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validCost(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function invalidParams(message) {
  const error = new Error(message);
  error.code = "INVALID_PARAMS";
  return error;
}

function validParts(value, extraFields = []) {
  const fields = [...extraFields, ...PART_FIELDS];
  if (!exactObject(value, fields) && !(extraFields.includes("missingCostEntries")
    && exactObject(value, [...fields, "estimatedCostEntries"]) && validCount(value.estimatedCostEntries))) return false;
  return validCount(value.totalTokens) && validCost(value.totalCost)
    && ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens"]
      .every((field) => validCount(value[field]));
}

function validateUsageRange(value, fallback = "30d") {
  if (value === undefined || value === null || value === "") return fallback;
  if (!USAGE_RANGES.has(value) && value !== "custom") {
    throw invalidParams("Token usage range 无效");
  }
  return value;
}

function validateUsageFilter(raw) {
  if (raw === undefined || raw === null) {
    return { from: null, to: null, models: [], agentId: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw invalidParams("Token usage filter 无效");
  }
  const allowedKeys = new Set(["from", "to", "model", "models", "agentId"]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) throw invalidParams(`Token usage filter 字段无效: ${key}`);
  }
  let from = null;
  if (raw.from !== undefined && raw.from !== null && raw.from !== "") {
    if (!validDate(raw.from)) throw invalidParams("Token usage from 日期无效");
    from = raw.from;
  }
  let to = null;
  if (raw.to !== undefined && raw.to !== null && raw.to !== "") {
    if (!validDate(raw.to)) throw invalidParams("Token usage to 日期无效");
    to = raw.to;
  }
  if (from && to && from > to) {
    throw invalidParams("Token usage 起止日期无效");
  }
  const rawModels = raw.models !== undefined ? raw.models : raw.model;
  const models = [];
  if (rawModels !== undefined && rawModels !== null && rawModels !== "") {
    const list = Array.isArray(rawModels) ? rawModels : [rawModels];
    if (list.length > MAX_FILTER_MODELS) throw invalidParams("Token usage model 过滤数量超限");
    const seen = new Set();
    for (const item of list) {
      if (!boundedString(item, 512)) throw invalidParams("Token usage model 过滤值无效");
      if (!seen.has(item)) {
        seen.add(item);
        models.push(item);
      }
    }
  }
  let agentId = null;
  if (raw.agentId !== undefined && raw.agentId !== null && raw.agentId !== "") {
    if (!boundedString(raw.agentId, 128)) throw invalidParams("Token usage agentId 过滤值无效");
    agentId = raw.agentId;
  }
  return { from, to, models, agentId };
}

const DEFAULT_SPEND_ALERT_RULE = Object.freeze({
  dailyLimitUsd: null,
  monthlyLimitUsd: null,
  warningPercent: 80,
  desktopNotifications: true,
});

function validateSpendAlertRule(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_SPEND_ALERT_RULE };
  if (typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    throw invalidParams("Spend alert rule 无效");
  }
  const allowed = new Set(["dailyLimitUsd", "monthlyLimitUsd", "warningPercent", "desktopNotifications"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw invalidParams(`Spend alert 字段无效: ${key}`);
  }
  const parseLimit = (val, label) => {
    if (val === undefined || val === null || val === "") return null;
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > MAX_SPEND_LIMIT_USD) {
      throw invalidParams(`${label} 无效`);
    }
    return val === 0 ? null : Math.round(val * 10000) / 10000;
  };
  const dailyLimitUsd = parseLimit(raw.dailyLimitUsd, "dailyLimitUsd");
  const monthlyLimitUsd = parseLimit(raw.monthlyLimitUsd, "monthlyLimitUsd");
  let warningPercent = DEFAULT_SPEND_ALERT_RULE.warningPercent;
  if (raw.warningPercent !== undefined && raw.warningPercent !== null) {
    if (typeof raw.warningPercent !== "number" || !Number.isInteger(raw.warningPercent)
      || raw.warningPercent < 1 || raw.warningPercent > 100) {
      throw invalidParams("warningPercent 无效");
    }
    warningPercent = raw.warningPercent;
  }
  let desktopNotifications = DEFAULT_SPEND_ALERT_RULE.desktopNotifications;
  if (raw.desktopNotifications !== undefined) {
    if (typeof raw.desktopNotifications !== "boolean") {
      throw invalidParams("desktopNotifications 无效");
    }
    desktopNotifications = raw.desktopNotifications;
  }
  return { dailyLimitUsd, monthlyLimitUsd, warningPercent, desktopNotifications };
}

function validateUsageExportPage(page) {
  if (!exactObject(page, ["records", "nextCursor", "totalCount"])
    || !Array.isArray(page.records)
    || !(page.nextCursor === null || validCount(page.nextCursor))
    || !validCount(page.totalCount)) {
    throw new TypeError("invalid usage export page");
  }
  for (const row of page.records) {
    if (!exactObject(row, [
      "timestamp", "date", "backend", "agentId", "agentName", "source",
      "model", "provider", "inputTokens", "outputTokens", "cacheReadTokens",
      "cacheWriteTokens", "reasoningTokens", "totalTokens", "costUsd",
      "costEstimated", "costMissing",
    ]) || !boundedString(row.timestamp, 64) || !validDate(row.date)
      || !boundedString(row.backend, 64) || !BACKEND_ID_PATTERN.test(row.backend)
      || !boundedString(row.agentId, 128) || !boundedString(row.agentName, 512)
      || !boundedString(row.source, 64) || !boundedString(row.model, 512)
      || !boundedString(row.provider, 512, true)
      || !validCount(row.inputTokens) || !validCount(row.outputTokens)
      || !validCount(row.cacheReadTokens) || !validCount(row.cacheWriteTokens)
      || !validCount(row.reasoningTokens) || !validCount(row.totalTokens)
      || !validCost(row.costUsd) || typeof row.costEstimated !== "boolean"
      || typeof row.costMissing !== "boolean") {
      throw new TypeError("invalid usage export row");
    }
  }
  assertBounded(page, "usage export page");
  return structuredClone(page);
}

function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (CSV_FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }
  if (text.includes(",") || text.includes('"') || text.includes("\n") || text.includes("\r")) {
    return `"${text.replace(/"/gu, '""')}"`;
  }
  return text;
}

function assertBounded(value, label) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { throw new TypeError(`invalid ${label}`); }
  if (Buffer.byteLength(serialized, "utf8") > MAX_USAGE_RESULT_BYTES) {
    throw new TypeError(`${label} too large`);
  }
}

function validateUsageSeries(series) {
  if ((!exactObject(series, ["daily", "totals"]) && !exactObject(series, ["daily", "totals", "availability"]))
    || (series.availability !== undefined && !["complete", "partial", "unavailable"].includes(series.availability))
    || !Array.isArray(series.daily)
    || !validParts(series.totals, ["missingCostEntries"])
    || !validCount(series.totals.missingCostEntries)) {
    throw new TypeError("invalid usage series");
  }
  for (const row of series.daily) {
    const hasCoverage = validParts(row, ["date", "missingCostEntries"]) && validCount(row.missingCostEntries);
    if ((!validParts(row, ["date"]) && !hasCoverage) || !validDate(row.date)) {
      throw new TypeError("invalid usage daily row");
    }
  }
  assertBounded(series, "usage series");
  return structuredClone(series);
}

function validateUsageBreakdown(breakdown) {
  const baseFields = [
    "byModel", "byAgent", "bySource", "totals", "modelDaily", "topSessions", "sourceKind",
  ];
  if (Object.hasOwn(breakdown || {}, "runtimes")) baseFields.push("runtimes");
  const activityFields = ["tools", "messages", "dailyActivity"];
  const hasActivity = exactObject(breakdown, [...baseFields, ...activityFields]);
  if ((!exactObject(breakdown, baseFields) && !hasActivity)
    || !Array.isArray(breakdown.byModel) || !Array.isArray(breakdown.byAgent)
    || !Array.isArray(breakdown.bySource) || !Array.isArray(breakdown.modelDaily)
    || !Array.isArray(breakdown.topSessions) || breakdown.sourceKind !== "agent"
    || !validParts(breakdown.totals, ["missingCostEntries"])
    || !validCount(breakdown.totals.missingCostEntries)) {
    throw new TypeError("invalid usage breakdown");
  }
  if (breakdown.runtimes !== undefined && (!Array.isArray(breakdown.runtimes) || breakdown.runtimes.length > 128
    || breakdown.runtimes.some((row) => !validParts(row, ["runtime", "runtimeAccountId"])
      || !boundedString(row.runtime, 128, true) || !boundedString(row.runtimeAccountId, 128, true)
      || (row.runtime === null) !== (row.runtimeAccountId === null)))) throw new TypeError("invalid usage runtime rows");
  for (const row of breakdown.byModel) {
    if (!validParts(row, ["model", "provider", "count"])
      || !boundedString(row.model) || !boundedString(row.provider, 512, true)
      || !validCount(row.count)) throw new TypeError("invalid usage model row");
  }
  for (const row of breakdown.byAgent) {
    if (!validParts(row, ["agentId"]) || !boundedString(row.agentId, 128)) {
      throw new TypeError("invalid usage agent row");
    }
  }
  for (const row of breakdown.bySource) {
    if (!validParts(row, ["id", "label", "kind", "backendId", "profile", "model", "provider"])
      || !boundedString(row.id, 128) || !boundedString(row.label)
      || row.kind !== "agent" || !boundedString(row.backendId, 64)
      || !BACKEND_ID_PATTERN.test(row.backendId)
      || !boundedString(row.profile, 128) || !boundedString(row.model, 512, true)
      || !boundedString(row.provider, 512, true)) {
      throw new TypeError("invalid usage source row");
    }
  }
  for (const row of breakdown.modelDaily) {
    if (!exactObject(row, ["date", "model", "provider", "tokens", "cost"])
      || !validDate(row.date) || !boundedString(row.model)
      || !boundedString(row.provider, 512, true) || !validCount(row.tokens)
      || !validCost(row.cost)) throw new TypeError("invalid usage model daily row");
  }
  for (const row of breakdown.topSessions) {
    if (!exactObject(row, [
      "key", "label", "sessionId", "agentId", "model", "models",
      "totalTokens", "totalCost", "updatedAt",
    ]) || !boundedString(row.key, 512) || !boundedString(row.label)
      || !boundedString(row.sessionId, 512) || !boundedString(row.agentId, 128)
      || !boundedString(row.model, 512, true) || !Array.isArray(row.models)
      || !validCount(row.totalTokens) || !validCost(row.totalCost)
      || !validCount(row.updatedAt) || row.models.some((entry) => (
        !exactObject(entry, ["model", "tokens"]) || !boundedString(entry.model)
        || !validCount(entry.tokens)
      ))) throw new TypeError("invalid usage top session row");
  }
  if (hasActivity) {
    if (!exactObject(breakdown.tools, ["totalCalls", "uniqueTools", "tools"])
      || !validCount(breakdown.tools.totalCalls) || !validCount(breakdown.tools.uniqueTools)
      || !Array.isArray(breakdown.tools.tools)
      || breakdown.tools.uniqueTools < breakdown.tools.tools.length
      || breakdown.tools.tools.some((row) => !exactObject(row, ["name", "count"])
        || !boundedString(row.name) || !validCount(row.count))) {
      throw new TypeError("invalid usage tools");
    }
    const listedCalls = breakdown.tools.tools.reduce((sum, row) => sum + row.count, 0);
    if (listedCalls > breakdown.tools.totalCalls
      || !exactObject(breakdown.messages, ["total", "user", "assistant", "toolCalls", "errors"])
      || !Object.values(breakdown.messages).every(validCount)
      || breakdown.messages.toolCalls !== breakdown.tools.totalCalls
      || !Array.isArray(breakdown.dailyActivity)
      || breakdown.dailyActivity.some((row) => !exactObject(row, [
        "date", "messages", "toolCalls", "errors", "tokens", "cost",
      ]) || !validDate(row.date) || !validCount(row.messages) || !validCount(row.toolCalls)
        || !validCount(row.errors) || !validCount(row.tokens) || !validCost(row.cost))) {
      throw new TypeError("invalid usage activity");
    }
  }
  assertBounded(breakdown, "usage breakdown");
  return structuredClone(breakdown);
}

function validateTokenUsageSummary(value) {
  if (!exactObject(value, ["series", "breakdown"])) throw new TypeError("invalid usage summary");
  return {
    series: validateUsageSeries(value.series),
    breakdown: validateUsageBreakdown(value.breakdown),
  };
}

module.exports = {
  DEFAULT_SPEND_ALERT_RULE,
  MAX_FILTER_MODELS,
  MAX_SPEND_LIMIT_USD,
  MAX_USAGE_EXPORT_PAGE_BYTES,
  MAX_USAGE_RESULT_BYTES,
  PART_FIELDS,
  USAGE_RANGES,
  sanitizeCsvCell,
  validateSpendAlertRule,
  validateTokenUsageSummary,
  validateUsageBreakdown,
  validateUsageExportPage,
  validateUsageFilter,
  validateUsageRange,
  validateUsageSeries,
};
