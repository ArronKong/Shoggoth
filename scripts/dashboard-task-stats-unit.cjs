"use strict";
const assert = require("node:assert/strict");
const { computeTaskStats, collectActivities, buildActivityPage } = require("../app/core/dashboard-activity");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");

(async () => {
  const entries = Array.from({ length: 150 }, (_, i) => ({ id: `cron-${i}`, kind: "cron", backendId: "native",
    agentId: `agent-${i % 10}`, occurredAt: 100 + i, run: { runId: `run-${i}`, status: "ok" } }));
  const idea = (status, id = status) => ({ id: `idea-${id}`, kind: "inspiration", backendId: "native", agentId: "other",
    occurredAt: 200, inspiration: { runId: id, status } });
  const task = (action, id = action) => ({ id: `task-${id}`, kind: "kanban", backendId: "native", agentId: "other",
    occurredAt: 200, kanban: { taskId: id, action } });
  entries.push(idea("completed"), idea("failed"), idea("running"), idea("queued"), idea("canceled"),
    task("created"), task("moved"), task("completed"), task("failed"), task("blocked"),
    { ...task("completed"), id: "duplicate-completion-event" },
    { ...idea("completed"), backendId: "second" },
    { ...task("completed", "yesterday"), occurredAt: 99 },
    { id: "health", kind: "health", occurredAt: 200, severity: "success" });
  const stats = computeTaskStats(entries, { sinceMs: 100 });
  assert.deepEqual(stats.total, { ok: 153, error: 2 });
  assert.deepEqual(stats.byKind.kanban, { ok: 1, error: 1 });
  assert.deepEqual(stats.byAgent.find(row => row.backendId === "native" && row.agentId === "other"),
    { backendId: "native", agentId: "other", ok: 2, error: 2 });
  assert.equal(buildActivityPage(entries).items.length, 100);
  assert.equal(computeTaskStats(entries, { degradedSources: [{ source: "kanban", reason: "error" }] }).complete, false);

  const native = Object.create(ShoggothBackend.prototype);
  native.backendId = "native";
  native._assertDomainReady = () => {};
  native._profilesById = new Map([1, 2].map(i => [`p${i}`, { id: `p${i}`, agentId: `a${i}` }]));
  const kanbanCalls = [];
  native._dashboardProfiles = async () => {
    kanbanCalls.push("profile.list");
    return [...native._profilesById.values()];
  };
  native._listBoardsForProfile = async profile => {
    kanbanCalls.push(`kanban.board.list:${profile.id}`);
    return [{ id: `b${profile.id}` }];
  };
  native._assertDomainAggregate = () => ({ bytes: 0, items: 0 });
  let kanbanMode = "activities";
  native._page = async (method, params) => {
    assert.equal(method, "run.list");
    assert.equal(params.status, "failed");
    assert.deepEqual(params.scope, { backendId: "native", source: "kanban", sinceMs: 100 });
    kanbanCalls.push("scoped");
    if (kanbanMode === "legacy") throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
    return [1, 2].map(i => ({ id: `rcbp${i}`, profileId: `p${i}`, source: "kanban", sourceId: `cbp${i}`, status: "failed", finishedAt: 150 }));
  };
  native._domainPage = async (method, params) => {
    if (method === "kanban.activities") {
      assert.deepEqual(params, { backendId: "native", sinceMs: 100 });
      kanbanCalls.push("kanban.activities");
      if (kanbanMode !== "activities") throw Object.assign(new Error("Legacy Service"), { code: "INVALID_PARAMS" });
      return [1, 2].flatMap(i => [
        {
          cardId: `cbp${i}`, boardId: `bp${i}`, profileId: `p${i}`, agentId: `a${i}`,
          action: "completed", occurredAt: 200, title: "Archived completed task", runId: null, summary: null,
        },
        {
          cardId: `cbp${i}`, boardId: `bp${i}`, profileId: `p${i}`, agentId: `a${i}`,
          action: "failed", occurredAt: 150, title: "Archived completed task", runId: `rcbp${i}`, summary: null,
        },
      ]);
    }
    if (method === "kanban.card.list") {
      kanbanCalls.push(`cards:${params.boardId}`);
      return [{ id: `c${params.boardId}`, title: "Archived completed task", boardId: params.boardId,
        profileId: params.boardId.slice(1), archivedAt: 300, updatedAt: 300, completion: { at: 200 } }];
    }
    assert.equal(method, "kanban.run.list");
    assert.equal(params.status, "failed");
    kanbanCalls.push(`runs:${params.cardId}`);
    return [{ id: `r${params.cardId}`, profileId: params.cardId.slice(2), status: "failed", finishedAt: 150 }];
  };
  const activities = await native.getRecentKanbanActivities({ sinceMs: 100 });
  assert.deepEqual(kanbanCalls.splice(0), ["kanban.activities"],
    "Current Service issues only 1 kanban.activities RPC and zero board/card/run/profile list calls");
  assert.equal(activities.items.length, 4);
  assert.deepEqual(computeTaskStats(activities.items).total, { ok: 2, error: 2 });
  kanbanMode = "scoped";
  const scopedActivities = await native.getRecentKanbanActivities({ sinceMs: 100 });
  assert.deepEqual(scopedActivities, activities, "Scoped run.list fallback keeps identical activities");
  assert.deepEqual(kanbanCalls.splice(0).sort(), [
    "cards:bp1", "cards:bp2", "kanban.activities", "kanban.board.list:p1", "kanban.board.list:p2", "profile.list", "scoped",
  ]);
  kanbanMode = "legacy";
  const legacyActivities = await native.getRecentKanbanActivities({ sinceMs: 100 });
  assert.deepEqual(legacyActivities, activities, "Legacy Kanban fallback keeps identical activities");
  assert.deepEqual(kanbanCalls.splice(0).sort(), [
    "cards:bp1", "cards:bp2", "kanban.activities", "kanban.board.list:p1", "kanban.board.list:p2", "profile.list",
    "runs:cbp1", "runs:cbp2", "scoped",
  ]);

  // Bounded-concurrency and RPC-count regression test (P=4, B=12, C_recent=24, 10ms per RPC)
  {
    const P = 4;
    const B = 12;
    const C_RECENT = 24;
    const SINCE_MS = 1_000;
    const DELAY_MS = 10;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const profiles = Array.from({ length: P }, (_, p) => ({ id: `p${p}`, agentId: `agent-${p}`, backendId: "native" }));
    const boardsByProfile = new Map();
    const cardsByBoard = new Map();
    const runsByCard = new Map();
    const allFailedRuns = [];
    const allActivities = [];
    for (let p = 0; p < P; p++) {
      const boards = [];
      for (let b = 0; b < B / P; b++) {
        const boardId = `b-${p}-${b}`;
        boards.push({ id: boardId, profileId: `p${p}` });
        const cards = [];
        for (let c = 0; c < C_RECENT / B; c++) {
          const cardId = `c-${p}-${b}-${c}`;
          const completion = c === 0 ? { at: SINCE_MS + 400, note: "ok" } : null;
          cards.push({
            id: cardId, boardId, profileId: `p${p}`, title: `Card ${cardId}`,
            updatedAt: SINCE_MS + 500,
            completion,
          });
          if (completion) {
            allActivities.push({
              cardId, boardId, profileId: `p${p}`, agentId: `agent-${p}`,
              action: "completed", occurredAt: completion.at, title: `Card ${cardId}`,
              runId: null, summary: completion.note,
            });
          }
          const run = {
            id: `r-${cardId}`, profileId: `p${p}`, source: "kanban", sourceId: cardId,
            status: "failed", finishedAt: SINCE_MS + 300, errorCode: "BOOM",
          };
          runsByCard.set(cardId, [run]);
          allFailedRuns.push(run);
          allActivities.push({
            cardId, boardId, profileId: `p${p}`, agentId: `agent-${p}`,
            action: "failed", occurredAt: run.finishedAt, title: `Card ${cardId}`,
            runId: run.id, summary: run.errorCode,
          });
        }
        cardsByBoard.set(boardId, cards);
      }
      boardsByProfile.set(`p${p}`, boards);
    }

    const runScenario = async ({ mode }) => {
      const be = Object.create(ShoggothBackend.prototype);
      be.backendId = "native";
      be._state = "started";
      be._acceptsProfileBackend = id => id === "native";
      let inFlight = 0;
      let peakInFlight = 0;
      const methodCounts = {};
      const runListParams = [];
      be._page = async (method, params) => {
        methodCounts[method] = (methodCounts[method] || 0) + 1;
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        try {
          // A slow scoped lookup overlaps even the second wave of card reads.
          await sleep(method === "run.list" ? 5 * DELAY_MS : DELAY_MS);
          if (method === "kanban.activities") {
            if (mode !== "activities") throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
            assert.deepEqual(params, { backendId: "native", sinceMs: SINCE_MS });
            return allActivities;
          }
          if (method === "profile.list") return profiles;
          if (method === "run.list") {
            runListParams.push(params);
            if (mode === "legacy" && params.scope) throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
            return allFailedRuns;
          }
          if (method === "kanban.board.list") return boardsByProfile.get(params.profileId) || [];
          if (method === "kanban.card.list") return cardsByBoard.get(params.boardId) || [];
          if (method === "kanban.run.list") {
            assert.equal(params.status, "failed");
            return runsByCard.get(params.cardId) || [];
          }
          throw Error(`Unexpected RPC: ${method}`);
        } finally {
          inFlight -= 1;
        }
      };
      const result = await be.getRecentKanbanActivities({ sinceMs: SINCE_MS });
      return { result, peakInFlight, methodCounts, runListParams };
    };

    const activitiesRun = await runScenario({ mode: "activities" });
    assert.deepEqual(activitiesRun.methodCounts, { "kanban.activities": 1 });
    assert.equal(activitiesRun.peakInFlight, 1);
    assert.equal(activitiesRun.result.items.length, B + C_RECENT);

    const scopedRun = await runScenario({ mode: "scoped" });
    assert.equal(scopedRun.methodCounts["kanban.activities"], 1);
    assert.equal(scopedRun.methodCounts["profile.list"], 1);
    assert.equal(scopedRun.methodCounts["run.list"], 1);
    assert.equal(scopedRun.methodCounts["kanban.board.list"], P);
    assert.equal(scopedRun.methodCounts["kanban.card.list"], B);
    assert.equal(scopedRun.methodCounts["kanban.run.list"] || 0, 0, "Scoped mode must not invoke kanban.run.list");
    assert.deepEqual(scopedRun.runListParams, [{
      profileId: null, sessionKey: null, status: "failed",
      scope: { backendId: "native", source: "kanban", sinceMs: SINCE_MS },
    }]);
    assert.ok(scopedRun.peakInFlight > 1 && scopedRun.peakInFlight <= 8,
      `Scoped peak in-flight RPCs must be in (1, 8], got ${scopedRun.peakInFlight}`);
    assert.equal(scopedRun.result.items.length, B + C_RECENT);
    assert.deepEqual(scopedRun.result, activitiesRun.result, "Scoped fallback must return identical activity items");

    const legacyRun = await runScenario({ mode: "legacy" });
    assert.equal(legacyRun.methodCounts["kanban.activities"], 1);
    assert.equal(legacyRun.methodCounts["run.list"], 1);
    assert.equal(legacyRun.methodCounts["kanban.run.list"], C_RECENT);
    assert.ok(legacyRun.peakInFlight > 1 && legacyRun.peakInFlight <= 8,
      `Legacy fallback peak in-flight RPCs must be in (1, 8], got ${legacyRun.peakInFlight}`);
    assert.deepEqual(legacyRun.result, scopedRun.result, "Legacy fallback must return identical activity items");

    // Validation checks: invalid scoped run source/status and mismatched profileId
    const badScoped = Object.create(ShoggothBackend.prototype);
    badScoped.backendId = "native";
    badScoped._state = "started";
    badScoped._acceptsProfileBackend = id => id === "native";
    badScoped._page = async method => {
      if (method === "kanban.activities") throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
      if (method === "profile.list") return [profiles[0]];
      if (method === "run.list") return [{ id: "r-bad", profileId: "p0", source: "cron", sourceId: "c-0-0-0", status: "failed", finishedAt: SINCE_MS + 1 }];
      if (method === "kanban.board.list") return [];
      return [];
    };
    await assert.rejects(() => badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS }), { code: "CHAT_RESPONSE_INVALID" });
    badScoped._listBoardsForProfile = async () => [boardsByProfile.get("p0")[0]];
    badScoped._domainPage = async method => {
      if (method === "kanban.activities") throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
      return cardsByBoard.get("b-0-0");
    };
    badScoped._page = async method => method === "profile.list"
      ? [profiles[0]] : [{ ...allFailedRuns[0], profileId: "p1" }];
    await assert.rejects(() => badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS }), { code: "KANBAN_PROFILE_MISMATCH" });
    const aggregateSizes = [];
    badScoped._assertDomainAggregate = (values, bytes, items) => {
      aggregateSizes.push(items + values.length);
      return { bytes, items: items + values.length };
    };
    badScoped._page = async method => method === "profile.list" ? [profiles[0]] : [allFailedRuns[0]];
    await badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS });
    assert.deepEqual(aggregateSizes, [2, 3], "Cards and scoped runs share one aggregate budget");
  }

  // Verify legacy fallback bounds concurrent in-flight RPCs to <= 8 (MAX_PROFILE_SESSION_CONCURRENCY).
  const boundedNative = Object.create(ShoggothBackend.prototype);
  boundedNative.backendId = "native";
  boundedNative._assertDomainReady = () => {};
  boundedNative._assertDomainAggregate = () => ({ bytes: 0, items: 0 });
  boundedNative._page = async () => { throw Object.assign(new Error("Legacy"), { code: "INVALID_PARAMS" }); };
  let inFlight = 0;
  let maxInFlight = 0;
  const trackConcurrency = async (fn) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setTimeout(resolve, 5));
    try { return await fn(); } finally { inFlight -= 1; }
  };
  const manyProfiles = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, agentId: `a${i}` }));
  boundedNative._dashboardProfiles = async () => manyProfiles;
  boundedNative._listBoardsForProfile = async (profile) => trackConcurrency(() => [
    { id: `b-${profile.id}-0`, profileId: profile.id },
    { id: `b-${profile.id}-1`, profileId: profile.id },
  ]);
  boundedNative._domainPage = async (method, params) => {
    if (method === "kanban.activities") throw Object.assign(new Error("Legacy"), { code: "INVALID_PARAMS" });
    return trackConcurrency(() => {
      if (method === "kanban.card.list") {
        const profileId = params.boardId.split("-")[1];
        return [{
          id: `c-${params.boardId}`, boardId: params.boardId, profileId,
          title: "Task", updatedAt: 200, completion: { at: 200, note: "ok" },
        }];
      }
      const profileId = params.cardId.split("-")[2];
      return [{ id: `r-${params.cardId}`, profileId, status: "failed", finishedAt: 180, errorCode: "ERR" }];
    });
  };
  const boundedResult = await boundedNative.getRecentKanbanActivities({ sinceMs: 100 });
  assert.equal(boundedResult.items.length, 48);
  assert.ok(maxInFlight <= 8, `Expected <= 8 concurrent in-flight RPCs, observed ${maxInFlight}`);
  assert.ok(maxInFlight > 1, `Expected bounded concurrency > 1, observed ${maxInFlight}`);

  const overnight = { id: "overnight", profileId: "p1", source: "cron", sourceId: "job",
    createdAt: 80, startedAt: 90, finishedAt: 101, status: "completed", resultSummary: "report" };
  const silent = { ...overnight, id: "silent", finishedAt: 110 };
  const calls = [];
  let legacy = false;
  native._page = async (method, params) => {
    assert.equal(method, "run.list");
    calls.push(params.scope ? "scoped" : params.profileId);
    if (params.scope) {
      assert.deepEqual(params.scope, { backendId: "native", source: "cron", sinceMs: 100 });
      if (legacy) throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
      return [overnight, silent];
    }
    return params.profileId === "p1" ? [overnight, silent,
      { ...overnight, id: "past", finishedAt: 99 },
      { ...overnight, id: "chat", source: "chat" }] : [];
  };
  native._domainPage = async (method, params) => {
    assert.equal(method, "cron.job.list");
    calls.push(`jobs:${params.profileId}`);
    return [{ id: "job", name: "Overnight report" }];
  };
  native._cronRunsForJob = async (jobId, profile) => {
    assert.equal(jobId, "job");
    assert.equal(profile.id, "p1");
    return [{ run: silent, createdAt: silent.createdAt, cronOutput: { disposition: "silent", reason: "no-output" } }];
  };
  const current = await native.getRecentCronRuns({ sinceMs: 100 });
  assert.deepEqual(calls.splice(0), ["scoped", "jobs:p1"]);
  assert.deepEqual(current.runs.map(row => row.runId), ["silent", "overnight"]);
  assert.equal(current.runs[0].outputDisposition, "silent");
  assert.equal(current.runs[1].summary, "report");
  assert.equal(current.runs[1].jobName, "Overnight report");
  legacy = true;
  assert.deepEqual(await native.getRecentCronRuns({ sinceMs: 100 }), current);
  assert.deepEqual(calls.sort(), ["jobs:p1", "p1", "p2", "scoped"], "Legacy fallback keeps the same visible runs");
  console.log("PASS Dashboard full terminal totals, distinct tasks, all native Agents and archived task completions");
})().catch(error => { console.error(error); process.exitCode = 1; });
