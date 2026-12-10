"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  atomicWritePrivateFile,
  preparePrivateParent,
  readPrivateFile,
  recoverInterruptedPrivateFile,
  statIfExists,
} = require("./private-file");
const { notificationPolicy } = require("./notification-policy");
const { validateSpendAlertRule, DEFAULT_SPEND_ALERT_RULE } = require("./token-usage-protocol");

const SPEND_ALERTS_SCHEMA_VERSION = 1;
const BACKEND_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const MAX_STATE_BYTES = 256 * 1024;

function spendAlertError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validBackendId(value) {
  return typeof value === "string" && BACKEND_ID_PATTERN.test(value);
}

function localDayKey(timestamp) {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function localMonthKey(timestamp) {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatUsd(value) {
  const n = Number(value) || 0;
  if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function defaultState() {
  return {
    version: SPEND_ALERTS_SCHEMA_VERSION,
    rules: {},
    notified: {},
  };
}

function normalizePersistedState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultState();
  const state = defaultState();
  if (raw.rules && typeof raw.rules === "object" && !Array.isArray(raw.rules)) {
    for (const [backendId, rule] of Object.entries(raw.rules)) {
      if (!validBackendId(backendId)) continue;
      try {
        state.rules[backendId] = validateSpendAlertRule(rule);
      } catch {
        // Ignore malformed legacy rule entries rather than crashing startup.
      }
    }
  }
  if (raw.notified && typeof raw.notified === "object" && !Array.isArray(raw.notified)) {
    for (const [backendId, periods] of Object.entries(raw.notified)) {
      if (!validBackendId(backendId) || !periods || typeof periods !== "object" || Array.isArray(periods)) continue;
      const clean = {};
      for (const periodType of ["daily", "monthly"]) {
        const entry = periods[periodType];
        if (entry && typeof entry === "object" && !Array.isArray(entry)
          && typeof entry.periodKey === "string" && entry.periodKey.length > 0 && entry.periodKey.length <= 32
          && (entry.level === "warning" || entry.level === "exceeded")
          && Number.isSafeInteger(entry.notifiedAt) && entry.notifiedAt >= 0) {
          clean[periodType] = {
            periodKey: entry.periodKey,
            level: entry.level,
            notifiedAt: entry.notifiedAt,
          };
        }
      }
      if (Object.keys(clean).length > 0) state.notified[backendId] = clean;
    }
  }
  return state;
}

function evaluatePeriodStatus(spendUsd, limitUsd, warningPercent) {
  if (limitUsd === null || limitUsd === undefined || !(limitUsd > 0)) {
    return { status: "ok", percent: null };
  }
  const percent = (spendUsd / limitUsd) * 100;
  if (spendUsd >= limitUsd) {
    return { status: "exceeded", percent };
  }
  const warningThreshold = limitUsd * (warningPercent / 100);
  if (spendUsd >= warningThreshold) {
    return { status: "warning", percent };
  }
  return { status: "ok", percent };
}

function evaluateSpendAlerts({ backendId, rule, daily, monthly, notified = {}, now = Date.now() }) {
  const normalizedRule = validateSpendAlertRule(rule || DEFAULT_SPEND_ALERT_RULE);
  const dailySpendUsd = Number(daily?.totalCost) || 0;
  const monthlySpendUsd = Number(monthly?.totalCost) || 0;
  const dailyEstimatedEntries = Number(daily?.estimatedCostEntries) || 0;
  const dailyMissingEntries = Number(daily?.missingCostEntries) || 0;
  const monthlyEstimatedEntries = Number(monthly?.estimatedCostEntries) || 0;
  const monthlyMissingEntries = Number(monthly?.missingCostEntries) || 0;
  const dailyEval = evaluatePeriodStatus(dailySpendUsd, normalizedRule.dailyLimitUsd, normalizedRule.warningPercent);
  const monthlyEval = evaluatePeriodStatus(monthlySpendUsd, normalizedRule.monthlyLimitUsd, normalizedRule.warningPercent);
  const dayKey = localDayKey(now);
  const monthKey = localMonthKey(now);

  return {
    backendId,
    rule: normalizedRule,
    daily: {
      periodKey: dayKey,
      spendUsd: dailySpendUsd,
      limitUsd: normalizedRule.dailyLimitUsd,
      percent: dailyEval.percent,
      status: dailyEval.status,
      estimatedCostEntries: dailyEstimatedEntries,
      missingCostEntries: dailyMissingEntries,
      isEstimated: dailyEstimatedEntries > 0 || dailyMissingEntries > 0,
      notifiedForPeriod: notified?.daily?.periodKey === dayKey ? notified.daily : null,
    },
    monthly: {
      periodKey: monthKey,
      spendUsd: monthlySpendUsd,
      limitUsd: normalizedRule.monthlyLimitUsd,
      percent: monthlyEval.percent,
      status: monthlyEval.status,
      estimatedCostEntries: monthlyEstimatedEntries,
      missingCostEntries: monthlyMissingEntries,
      isEstimated: monthlyEstimatedEntries > 0 || monthlyMissingEntries > 0,
      notifiedForPeriod: notified?.monthly?.periodKey === monthKey ? notified.monthly : null,
    },
  };
}

class SpendAlertStore {
  constructor(options = {}) {
    const filePath = options.filePath || options.paths?.spendAlertsPath;
    const trustedRoot = options.trustedRoot || options.paths?.trustedRoot
      || (filePath ? path.dirname(path.dirname(path.resolve(filePath))) : null);
    if (!filePath || !trustedRoot) {
      throw spendAlertError("SPEND_ALERTS_PATH_REQUIRED", "SpendAlertStore requires filePath and trustedRoot");
    }
    this.filePath = path.resolve(filePath);
    this.trustedRoot = path.resolve(trustedRoot);
    this.fs = options.fs || fs;
    this.now = options.now || Date.now;
    this.state = defaultState();
    this.opened = false;
  }

  open() {
    if (this.opened) return this;
    preparePrivateParent(this.filePath, this.trustedRoot, this.fs);
    recoverInterruptedPrivateFile(this.filePath, { fs: this.fs, trustedRoot: this.trustedRoot });
    if (statIfExists(this.fs, this.filePath)) {
      try {
        const bytes = readPrivateFile(this.filePath, { fs: this.fs, maxBytes: MAX_STATE_BYTES });
        const parsed = JSON.parse(bytes.toString("utf8"));
        this.state = normalizePersistedState(parsed);
      } catch {
        this.state = defaultState();
      }
    } else {
      this.state = defaultState();
    }
    this.opened = true;
    return this;
  }

  close() {
    this.opened = false;
  }

  #ensureOpen() {
    if (!this.opened) this.open();
  }

  #persist() {
    const serialized = `${JSON.stringify(this.state, null, 2)}\n`;
    atomicWritePrivateFile(this.filePath, serialized, {
      fs: this.fs,
      trustedRoot: this.trustedRoot,
    });
  }

  getRule(backendId = "shoggoth") {
    this.#ensureOpen();
    if (!validBackendId(backendId)) {
      throw spendAlertError("INVALID_PARAMS", "Invalid backendId");
    }
    const existing = this.state.rules[backendId];
    return existing ? { ...existing } : { ...DEFAULT_SPEND_ALERT_RULE };
  }

  getNotified(backendId = "shoggoth") {
    this.#ensureOpen();
    if (!validBackendId(backendId)) {
      throw spendAlertError("INVALID_PARAMS", "Invalid backendId");
    }
    return structuredClone(this.state.notified[backendId] || {});
  }

  setRule(backendId = "shoggoth", rawRule) {
    this.#ensureOpen();
    if (!validBackendId(backendId)) {
      throw spendAlertError("INVALID_PARAMS", "Invalid backendId");
    }
    const rule = validateSpendAlertRule(rawRule);
    const previous = this.state.rules[backendId];
    this.state.rules[backendId] = rule;
    // If the user explicitly disables a limit, clear its dedupe marker so re-enabling can notify cleanly.
    if (this.state.notified[backendId]) {
      if (rule.dailyLimitUsd === null || (previous && rule.dailyLimitUsd !== previous.dailyLimitUsd)) {
        delete this.state.notified[backendId].daily;
      }
      if (rule.monthlyLimitUsd === null || (previous && rule.monthlyLimitUsd !== previous.monthlyLimitUsd)) {
        delete this.state.notified[backendId].monthly;
      }
    }
    this.#persist();
    return { ...rule };
  }

  evaluate({ backendId = "shoggoth", daily, monthly, now = this.now() }) {
    this.#ensureOpen();
    const rule = this.getRule(backendId);
    const notified = this.getNotified(backendId);
    return evaluateSpendAlerts({ backendId, rule, daily, monthly, notified, now });
  }

  async checkAndNotify({
    backendId = "shoggoth",
    daily,
    monthly,
    readConfig,
    isFocused = async () => false,
    sendSystemNotice,
    now = this.now(),
  }) {
    try {
      this.#ensureOpen();
      const snapshot = this.evaluate({ backendId, daily, monthly, now });
      if (!snapshot.rule.desktopNotifications) {
        return { snapshot, dispatched: [] };
      }
      const dispatched = [];
      for (const periodType of ["daily", "monthly"]) {
        const info = snapshot[periodType];
        if (info.status !== "warning" && info.status !== "exceeded") continue;
        // At most one notification per period (daily YYYY-MM-DD or monthly YYYY-MM).
        if (info.notifiedForPeriod && info.notifiedForPeriod.periodKey === info.periodKey) continue;

        const config = typeof readConfig === "function" ? readConfig() : {};
        const focused = typeof isFocused === "function" ? Boolean(await isFocused().catch(() => false)) : false;
        const policy = notificationPolicy({ config, category: "spend", focused, now });
        if (!policy.allowed) {
          dispatched.push({ periodType, status: info.status, state: "suppressed", reason: policy.reason });
          continue;
        }
        if (typeof sendSystemNotice !== "function") continue;

        const periodLabel = periodType === "daily" ? "Daily" : "Monthly";
        const pct = info.percent != null ? Math.round(info.percent) : 100;
        const estimatedTag = info.isEstimated ? " (estimated)" : "";
        const title = info.status === "exceeded"
          ? `Shoggoth · ${periodLabel} spend limit reached`
          : `Shoggoth · ${periodLabel} spend alert (${pct}%)`;
        const body = `${periodLabel} spend reached ${formatUsd(info.spendUsd)}${estimatedTag} of your ${formatUsd(info.limitUsd)} alert threshold (${pct}%). Active runs are not paused.`;
        const noticeId = `spend-alert:${backendId}:${periodType}:${info.periodKey}`;
        const receipt = await sendSystemNotice({
          noticeId,
          category: "spend",
          title,
          body,
          route: "/token",
          backendId,
        });
        if (receipt?.state !== "suppressed") {
          this.state.notified[backendId] ||= {};
          this.state.notified[backendId][periodType] = {
            periodKey: info.periodKey,
            level: info.status,
            notifiedAt: now,
          };
          this.#persist();
        }
        dispatched.push({ periodType, status: info.status, noticeId, state: receipt?.state || "submitted" });
      }
      return { snapshot: this.evaluate({ backendId, daily, monthly, now }), dispatched };
    } catch {
      // Soft spend alerts must never throw or disrupt active runs.
      return { snapshot: null, dispatched: [] };
    }
  }
}

module.exports = {
  SPEND_ALERTS_SCHEMA_VERSION,
  SpendAlertStore,
  evaluateSpendAlerts,
  localDayKey,
  localMonthKey,
};
