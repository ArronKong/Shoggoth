"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { resolveServicePaths } = require("../app/agent-service/paths");
const {
  MAX_USAGE_RESULT_BYTES,
  validateUsageRange,
  validateUsageFilter,
  validateSpendAlertRule,
  validateUsageExportPage,
  sanitizeCsvCell,
} = require("../app/agent-service/token-usage-protocol");
const { TokenUsageStore } = require("../app/agent-service/token-usage-store");
const { SpendAlertStore, evaluateSpendAlerts } = require("../app/agent-service/spend-alerts");
const { BackendRegistry } = require("../app/core/backend-registry");
const { startStaticServer } = require("../app/static-server");

function makeFixture(prefix = "shoggoth-usage-afe-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  return { root, paths };
}

function makeUsageEntry(overrides = {}) {
  const usageOverrides = overrides.usage || {};
  const entry = {
    profileId: "p1",
    agentId: "agent-a",
    agentName: "Agent A",
    source: "chat",
    sourceId: "s1",
    threadId: "t1",
    turnId: "turn-1",
    responseId: "resp-1",
    runId: "run-1",
    runtime: "codex",
    runtimeAccountId: "acct-1",
    model: "gpt-5",
    provider: "openai",
    usage: {
      totalTokens: 1200,
      inputTokens: 1000,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 0,
      ...usageOverrides,
    },
    createdAt: new Date(2026, 3, 1, 12, 0, 0).getTime(),
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (k === "usage") continue;
    entry[k] = v;
  }
  return entry;
}

function httpRequest(port, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: reqPath,
      method,
      headers: payload != null
        ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
        : {},
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

test("protocol validators and CSV formula sanitization", () => {
  assert.equal(validateUsageRange("7d"), "7d");
  assert.equal(validateUsageRange("custom"), "custom");
  assert.throws(() => validateUsageRange("invalid-range"));

  const filter = validateUsageFilter({
    from: "2026-04-01",
    to: "2026-04-15",
    models: ["gpt-5", "claude-sonnet-4", "gpt-5"],
    agentId: "agent-alpha",
  });
  assert.deepEqual(filter, {
    from: "2026-04-01",
    to: "2026-04-15",
    models: ["gpt-5", "claude-sonnet-4"],
    agentId: "agent-alpha",
  });
  assert.throws(() => validateUsageFilter({ from: "2026-04-20", to: "2026-04-10" }));
  assert.throws(() => validateUsageFilter({ from: "not-a-date" }));

  const rule = validateSpendAlertRule({
    dailyLimitUsd: 12.5,
    monthlyLimitUsd: 100,
    warningPercent: 85,
    desktopNotifications: false,
  });
  assert.deepEqual(rule, {
    dailyLimitUsd: 12.5,
    monthlyLimitUsd: 100,
    warningPercent: 85,
    desktopNotifications: false,
  });
  assert.throws(() => validateSpendAlertRule({ dailyLimitUsd: -1 }));
  assert.throws(() => validateSpendAlertRule({ warningPercent: 101 }));

  // Formula-leading characters must be prefixed with a single quote (and RFC 4180 quoted when needed).
  assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(sanitizeCsvCell("-1+1"), "'-1+1");
  assert.equal(sanitizeCsvCell("@SUM(1,2)"), "\"'@SUM(1,2)\"");
  assert.equal(sanitizeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(sanitizeCsvCell("\r=1+1"), "\"'\r=1+1\"");
  assert.equal(sanitizeCsvCell("normal, \"quoted\""), '"normal, ""quoted"""');
  assert.equal(sanitizeCsvCell("safe-model"), "safe-model");
});

test("TokenUsageStore.summarize honors custom date range, models, and agentId", () => {
  const { root, paths } = makeFixture();
  const store = new TokenUsageStore({ paths });
  store.open();
  try {
    store.record(makeUsageEntry({
      responseId: "r1",
      createdAt: new Date(2026, 3, 1, 12, 0, 0).getTime(),
      agentId: "agent-a",
      agentName: "Agent A",
      sourceId: "s1",
      model: "gpt-5",
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
      costUsd: 1.5,
    }));
    store.record(makeUsageEntry({
      responseId: "r2",
      createdAt: new Date(2026, 3, 5, 12, 0, 0).getTime(),
      agentId: "agent-b",
      agentName: "Agent B",
      sourceId: "s2",
      model: "claude-sonnet-4",
      usage: { inputTokens: 2000, outputTokens: 500, totalTokens: 2500 },
    }));
    store.record(makeUsageEntry({
      responseId: "r3",
      createdAt: new Date(2026, 3, 12, 12, 0, 0).getTime(),
      agentId: "agent-a",
      agentName: "Agent A",
      sourceId: "s3",
      model: "claude-sonnet-4",
      usage: { inputTokens: 3000, outputTokens: 1000, totalTokens: 4000 },
      costUsd: 4.0,
    }));

    // Full range via preset "all"
    const allSummary = store.summarize("all", { profileIds: new Set(["p1"]), backendId: "shoggoth" });
    assert.equal(allSummary.series.totals.totalTokens, 7700);

    // Custom date window (excludes 2026-04-12)
    const dateFiltered = store.summarize("custom", {
      profileIds: new Set(["p1"]),
      backendId: "shoggoth",
      from: "2026-04-01",
      to: "2026-04-06",
    });
    assert.equal(dateFiltered.series.totals.totalTokens, 3700);
    assert.ok(dateFiltered.series.totals.estimatedCostEntries + dateFiltered.series.totals.missingCostEntries >= 1);

    // Model + agent filter
    const modelAgentFiltered = store.summarize("all", {
      profileIds: new Set(["p1"]),
      backendId: "shoggoth",
      models: ["claude-sonnet-4"],
      agentId: "agent-a",
    });
    assert.equal(modelAgentFiltered.series.totals.totalTokens, 4000);
    assert.equal(modelAgentFiltered.breakdown.byModel.length, 1);
    assert.equal(modelAgentFiltered.breakdown.byModel[0].model, "claude-sonnet-4");
    assert.equal(modelAgentFiltered.breakdown.bySource.length, 1);
    assert.equal(modelAgentFiltered.breakdown.bySource[0].id, "agent-a");
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("TokenUsageStore.exportPage paginates within 60 KB IPC frame budget", () => {
  const { root, paths } = makeFixture();
  const store = new TokenUsageStore({ paths });
  store.open();
  try {
    const totalRows = 350;
    for (let i = 0; i < totalRows; i += 1) {
      store.record(makeUsageEntry({
        responseId: `exp-${i}`,
        turnId: `turn-${i}`,
        createdAt: new Date(2026, 3, 10, 10, 0, 0).getTime() + i * 1000,
        agentId: `agent-${i % 3}`,
        sourceId: `session-long-identifier-${String(i).padStart(4, "0")}-${"x".repeat(40)}`,
        model: `model-name-${i % 5}-${"m".repeat(25)}`,
        usage: { inputTokens: 100 + i, outputTokens: 50 + i, totalTokens: 150 + i * 2 },
        costUsd: 0.25,
      }));
    }

    const collected = [];
    let cursor = 0;
    let pages = 0;
    while (true) {
      const page = store.exportPage("all", { profileIds: new Set(["p1"]), backendId: "shoggoth" }, cursor);
      validateUsageExportPage(page);
      const serializedBytes = Buffer.byteLength(JSON.stringify(page), "utf8");
      assert.ok(serializedBytes <= MAX_USAGE_RESULT_BYTES, `page ${pages} exceeded 60 KB: ${serializedBytes}`);
      collected.push(...page.records);
      pages += 1;
      if (page.nextCursor === null) break;
      assert.ok(typeof page.nextCursor === "number" && page.nextCursor > cursor);
      cursor = page.nextCursor;
    }

    assert.ok(pages >= 2, `expected multi-page export, got ${pages} page(s)`);
    assert.equal(collected.length, totalRows);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("SpendAlertStore persists rules, evaluates thresholds, deduplicates notifications, and never blocks on errors", async () => {
  const { root, paths } = makeFixture();
  const store = new SpendAlertStore({ paths });
  store.open();

  const saved = store.setRule("shoggoth", {
    dailyLimitUsd: 10,
    monthlyLimitUsd: 100,
    warningPercent: 80,
    desktopNotifications: true,
  });
  assert.equal(saved.dailyLimitUsd, 10);
  assert.equal(saved.monthlyLimitUsd, 100);
  store.close();

  // Reopen and verify persistence
  const store2 = new SpendAlertStore({ paths });
  store2.open();
  try {
    const loaded = store2.getRule("shoggoth");
    assert.deepEqual(loaded, saved);

    const now = new Date("2026-04-15T14:00:00Z").getTime();
    const evalWarn = evaluateSpendAlerts({
      backendId: "shoggoth",
      rule: loaded,
      daily: { totalCost: 8.5, estimatedCostEntries: 2, missingCostEntries: 0 },
      monthly: { totalCost: 50, estimatedCostEntries: 0, missingCostEntries: 0 },
      now,
    });
    assert.equal(evalWarn.daily.status, "warning");
    assert.equal(evalWarn.daily.isEstimated, true);
    assert.equal(evalWarn.monthly.status, "ok");

    // Notification dispatch + per-period deduplication
    const delivered = [];
    const first = await store2.checkAndNotify({
      backendId: "shoggoth",
      daily: { totalCost: 8.5, estimatedCostEntries: 2, missingCostEntries: 0 },
      monthly: { totalCost: 50, estimatedCostEntries: 0, missingCostEntries: 0 },
      readConfig: () => ({ notifications: { enabled: true, spend: true } }),
      isFocused: async () => false,
      sendSystemNotice: async (n) => {
        delivered.push(n);
        return { state: "submitted" };
      },
      now,
    });
    assert.equal(first.dispatched.length, 1);
    assert.equal(delivered.length, 1);
    assert.match(delivered[0].body, /estimated/i);

    // Second call in same period must deduplicate (no duplicate notification)
    const second = await store2.checkAndNotify({
      backendId: "shoggoth",
      daily: { totalCost: 9.2, estimatedCostEntries: 2, missingCostEntries: 0 },
      monthly: { totalCost: 51, estimatedCostEntries: 0, missingCostEntries: 0 },
      readConfig: () => ({ notifications: { enabled: true, spend: true } }),
      isFocused: async () => false,
      sendSystemNotice: async (n) => {
        delivered.push(n);
        return { state: "submitted" };
      },
      now,
    });
    assert.equal(second.dispatched.length, 0);
    assert.equal(delivered.length, 1);

    // Foreground suppression via notification-policy.js
    const nextDay = new Date("2026-04-16T14:00:00Z").getTime();
    const suppressed = await store2.checkAndNotify({
      backendId: "shoggoth",
      daily: { totalCost: 12.0, estimatedCostEntries: 0, missingCostEntries: 0 },
      monthly: { totalCost: 120.0, estimatedCostEntries: 0, missingCostEntries: 0 },
      readConfig: () => ({ notifications: { enabled: true, spend: true, suppressWhileFocused: true } }),
      isFocused: async () => true,
      sendSystemNotice: async (n) => {
        delivered.push(n);
        return { state: "submitted" };
      },
      now: nextDay,
    });
    assert.ok(suppressed.dispatched.every((d) => d.state === "suppressed"));
    assert.equal(delivered.length, 1);

    // Throwing notifier must NEVER reject out of checkAndNotify (non-blocking guarantee)
    const afterThrow = await store2.checkAndNotify({
      backendId: "shoggoth",
      daily: { totalCost: 15.0, estimatedCostEntries: 0, missingCostEntries: 0 },
      monthly: { totalCost: 150.0, estimatedCostEntries: 0, missingCostEntries: 0 },
      readConfig: () => ({ notifications: { enabled: true, spend: true } }),
      isFocused: async () => false,
      sendSystemNotice: async () => { throw new Error("native notification crash"); },
      now: nextDay,
    });
    assert.deepEqual(afterThrow.dispatched, []);
  } finally {
    store2.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("static-server HTTP endpoints: filtered usage, sanitized CSV/JSON export, alerts CRUD, and openclaw fallback", async () => {
  const { root, paths } = makeFixture();
  const configPath = path.join(root, "config.json");
  fs.writeFileSync(configPath, "{}");

  const usageStore = new TokenUsageStore({ paths });
  usageStore.open();
  const alertStore = new SpendAlertStore({ paths });
  alertStore.open();

  usageStore.record(makeUsageEntry({
    responseId: "http-1",
    createdAt: new Date(2026, 3, 10, 10, 0, 0).getTime(),
    agentId: "=MALICIOUS_AGENT",
    agentName: "=MALICIOUS_AGENT",
    sourceId: "+session-1",
    model: "@gpt-5",
    usage: { inputTokens: 500, outputTokens: 100, totalTokens: 600 },
    costUsd: 2.5,
  }));
  usageStore.record(makeUsageEntry({
    responseId: "http-2",
    createdAt: new Date(2026, 3, 12, 10, 0, 0).getTime(),
    agentId: "agent-safe",
    agentName: "Agent Safe",
    sourceId: "session-2",
    model: "claude-sonnet-4",
    usage: { inputTokens: 1000, outputTokens: 300, totalTokens: 1300 },
    costUsd: 4.0,
  }));

  const shoggothBackend = {
    id: "shoggoth",
    getUsageSeries: async (range, filters) => usageStore.summarize(range, { profileIds: new Set(["p1"]), backendId: "shoggoth", ...filters }).series,
    getUsageBreakdown: async (range, filters) => usageStore.summarize(range, { profileIds: new Set(["p1"]), backendId: "shoggoth", ...filters }).breakdown,
    exportUsagePage: async (range, filters, cursor) => usageStore.exportPage(range, { profileIds: new Set(["p1"]), backendId: "shoggoth", ...filters }, cursor),
    getSpendAlerts: async (targetBackend) => {
      const spend = usageStore.summarizePeriodSpend({ profileIds: new Set(["p1"]), backendId: "shoggoth" });
      return alertStore.evaluate({ backendId: targetBackend || "shoggoth", ...spend });
    },
    setSpendAlerts: async (targetBackend, nextRule) => {
      alertStore.setRule(targetBackend || "shoggoth", nextRule);
      const spend = usageStore.summarizePeriodSpend({ profileIds: new Set(["p1"]), backendId: "shoggoth" });
      return alertStore.evaluate({ backendId: targetBackend || "shoggoth", ...spend });
    },
  };

  const openclawBackend = {
    id: "openclaw",
    getUsageSeries: async (range) => {
      if (range === "all") {
        return { availability: "unavailable", availabilityReason: "unsupported-range" };
      }
      return {
        totals: { inputTokens: 100, outputTokens: 50, totalTokens: 150, totalCost: 0.5 },
        daily: [{ date: "2026-04-10", inputTokens: 100, outputTokens: 50, totalTokens: 150, totalCost: 0.5 }],
        byModel: [{ model: "oc-model-a", totalTokens: 150, totalCost: 0.5 }],
        bySource: [{ id: "oc-agent", displayName: "OC Agent", backendId: "openclaw", totalTokens: 150, totalCost: 0.5 }],
      };
    },
    getUsageBreakdown: async () => ({
      byModel: [
        { model: "oc-model-a", totalTokens: 100, totalCost: 0.3 },
        { model: "oc-model-b", totalTokens: 50, totalCost: 0.2 },
      ],
      bySource: [{ id: "oc-agent", displayName: "OC Agent", backendId: "openclaw", totalTokens: 150, totalCost: 0.5 }],
      sessions: [
        { key: "oc-s1", model: "oc-model-a", agentId: "oc-agent", totalTokens: 100, totalCost: 0.3, updatedAt: 1712743200000 },
        { key: "oc-s2", model: "oc-model-b", agentId: "oc-agent", totalTokens: 50, totalCost: 0.2, updatedAt: 1712743300000 },
      ],
    }),
  };

  const registry = new BackendRegistry();
  registry.register(shoggothBackend);
  registry.register(openclawBackend);

  const started = await startStaticServer(0, {
    registry,
    configStore: { path: configPath, load: () => ({}), save: () => {} },
    homeDir: root,
    userDataRoot: root,
  });
  const { port } = started;

  try {
    // 1. Filtered usage series
    const seriesRes = await httpRequest(port, "GET", "/__api/usage?backend=shoggoth&range=custom&from=2026-04-11&to=2026-04-15");
    assert.equal(seriesRes.status, 200);
    const seriesData = JSON.parse(seriesRes.text).series;
    assert.equal(seriesData.totals.totalTokens, 1300);

    // 2. CSV export with formula sanitization
    const csvRes = await httpRequest(port, "GET", "/__api/usage/export?backend=shoggoth&range=all&format=csv");
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers["content-type"], /text\/csv/i);
    assert.match(csvRes.headers["content-disposition"], /attachment; filename="shoggoth-usage-shoggoth-/);
    assert.ok(csvRes.text.includes("'=MALICIOUS_AGENT"), "expected sanitized agentId in CSV");
    assert.ok(csvRes.text.includes("'@gpt-5"), "expected sanitized model in CSV");

    // 3. JSON export with model filter
    const jsonRes = await httpRequest(port, "GET", "/__api/usage/export?backend=shoggoth&range=all&format=json&model=claude-sonnet-4");
    assert.equal(jsonRes.status, 200);
    const exported = JSON.parse(jsonRes.text);
    const exportedRows = exported.records || exported.rows;
    assert.equal(exportedRows.length, 1);
    assert.equal(exportedRows[0].model, "claude-sonnet-4");

    // 4. Spend alerts PUT + GET
    const putAlerts = await httpRequest(port, "PUT", "/__api/usage/alerts?backend=shoggoth", {
      dailyLimitUsd: 25,
      monthlyLimitUsd: 200,
      warningPercent: 75,
      desktopNotifications: true,
    });
    assert.equal(putAlerts.status, 200);
    const savedAlerts = JSON.parse(putAlerts.text).alerts;
    assert.equal(savedAlerts.rule.dailyLimitUsd, 25);
    assert.equal(savedAlerts.rule.warningPercent, 75);

    const getAlerts = await httpRequest(port, "GET", "/__api/usage/alerts?backend=shoggoth");
    assert.equal(getAlerts.status, 200);
    assert.equal(JSON.parse(getAlerts.text).alerts.rule.monthlyLimitUsd, 200);

    // 5. OpenClaw non-Shoggoth fallback for custom date, model filter, and fallback alert store
    const ocRes = await httpRequest(port, "GET", "/__api/usage?backend=openclaw&range=custom&from=2026-04-01&to=2026-04-15");
    assert.equal(ocRes.status, 200);
    const ocData = JSON.parse(ocRes.text).series;
    assert.equal(ocData.filterNotice, "custom-date-fallback");

    const ocBdRes = await httpRequest(port, "GET", "/__api/usage/breakdown?backend=openclaw&range=30d&model=oc-model-a");
    assert.equal(ocBdRes.status, 200);
    const ocBdJson = JSON.parse(ocBdRes.text);
    const ocBd = ocBdJson.breakdown || ocBdJson;
    assert.equal(ocBd.byModel.length, 1);
    assert.equal(ocBd.byModel[0].model, "oc-model-a");

    const ocPutAlerts = await httpRequest(port, "PUT", "/__api/usage/alerts?backend=openclaw", {
      dailyLimitUsd: 15,
      monthlyLimitUsd: null,
      warningPercent: 80,
      desktopNotifications: false,
    });
    assert.equal(ocPutAlerts.status, 200);
    assert.equal(JSON.parse(ocPutAlerts.text).alerts.rule.dailyLimitUsd, 15);
  } finally {
    await started.close();
    usageStore.close();
    alertStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
