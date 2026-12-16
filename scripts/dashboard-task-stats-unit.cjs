"use strict";
const assert = require("node:assert/strict");
const {
  computeTaskStats,
  collectActivities,
  buildActivityPage,
} = require("../app/core/dashboard-activity");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");

(async () => {
  const entries = Array.from({ length: 150 }, (_, i) => ({
    id: `cron-${i}`,
    kind: "cron",
    backendId: "native",
    agentId: `agent-${i % 10}`,
    occurredAt: 100 + i,
    run: { runId: `run-${i}`, status: "ok" },
  }));
  const idea = (status, id = status) => ({
    id: `idea-${id}`,
    kind: "inspiration",
    backendId: "native",
    agentId: "other",
    occurredAt: 200,
    inspiration: { runId: id, status },
  });
  const task = (action, id = action) => ({
    id: `task-${id}`,
    kind: "kanban",
    backendId: "native",
    agentId: "other",
    occurredAt: 200,
    kanban: { taskId: id, action },
  });
  entries.push(
    idea("completed"),
    idea("failed"),
    idea("running"),
    idea("queued"),
    idea("canceled"),
    task("created"),
    task("moved"),
    task("completed"),
    task("failed"),
    task("blocked"),
    { ...task("completed"), id: "duplicate-completion-event" },
    { ...idea("completed"), backendId: "second" },
    { ...task("completed", "yesterday"), occurredAt: 99 },
    { id: "health", kind: "health", occurredAt: 200, severity: "success" },
  );
  const stats = computeTaskStats(entries, { sinceMs: 100 });
  assert.deepEqual(stats.total, { ok: 153, error: 2 });
  assert.deepEqual(stats.byKind.kanban, { ok: 1, error: 1 });
  assert.deepEqual(
    stats.byAgent.find((row) => row.backendId === "native" && row.agentId === "other"),
    { backendId: "native", agentId: "other", ok: 2, error: 2 },
  );
  assert.equal(buildActivityPage(entries).items.length, 100);
  assert.equal(
    computeTaskStats(entries, { degradedSources: [{ source: "kanban", reason: "error" }] })
      .complete,
    false,
  );

  const native = Object.create(ShoggothBackend.prototype);
  native.backendId = "native";
  native._assertDomainReady = () => {};
  native._profilesById = new Map([1, 2].map((i) => [`p${i}`, { id: `p${i}`, agentId: `a${i}` }]));
  native._dashboardProfiles = async () => [...native._profilesById.values()];
  native._listBoardsForProfile = async (profile) => [{ id: `b${profile.id}` }];
  native._assertDomainAggregate = () => ({ bytes: 0, items: 0 });
  const kanbanCalls = [];
  let legacyKanban = false;
  native._page = async (method, params) => {
    assert.equal(method, "run.list");
    assert.equal(params.status, "failed");
    assert.deepEqual(params.scope, { backendId: "native", source: "kanban", sinceMs: 100 });
    kanbanCalls.push("scoped");
    if (legacyKanban) throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
    return [1, 2].map((i) => ({
      id: `rcbp${i}`,
      profileId: `p${i}`,
      source: "kanban",
      sourceId: `cbp${i}`,
      status: "failed",
      finishedAt: 150,
    }));
  };
  native._domainPage = async (method, params) => {
    if (method === "kanban.card.list") {
      kanbanCalls.push(`cards:${params.boardId}`);
      return [
        {
          id: `c${params.boardId}`,
          title: "Archived completed task",
          boardId: params.boardId,
          profileId: params.boardId.slice(1),
          archivedAt: 300,
          updatedAt: 300,
          completion: { at: 200 },
        },
      ];
    }
    assert.equal(method, "kanban.run.list");
    assert.equal(params.status, "failed");
    kanbanCalls.push(`runs:${params.cardId}`);
    return [
      {
        id: `r${params.cardId}`,
        profileId: params.cardId.slice(2),
        status: "failed",
        finishedAt: 150,
      },
    ];
  };
  const activities = await native.getRecentKanbanActivities({ sinceMs: 100 });
  assert.equal(activities.items.length, 4);
  assert.deepEqual(computeTaskStats(activities.items).total, { ok: 2, error: 2 });
  assert.deepEqual(kanbanCalls.splice(0).sort(), ["cards:bp1", "cards:bp2", "scoped"]);
  legacyKanban = true;
  const legacyActivities = await native.getRecentKanbanActivities({ sinceMs: 100 });
  assert.deepEqual(
    legacyActivities,
    activities,
    "Legacy Kanban fallback keeps identical activities",
  );
  assert.deepEqual(kanbanCalls.splice(0).sort(), [
    "cards:bp1",
    "cards:bp2",
    "runs:cbp1",
    "runs:cbp2",
    "scoped",
  ]);

  // Bounded-concurrency and RPC-count regression test (P=4, B=12, C_recent=24, 10ms per RPC)
  {
    const P = 4;
    const B = 12;
    const C_RECENT = 24;
    const SINCE_MS = 1_000;
    const DELAY_MS = 10;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const profiles = Array.from({ length: P }, (_, p) => ({
      id: `p${p}`,
      agentId: `agent-${p}`,
      backendId: "native",
    }));
    const boardsByProfile = new Map();
    const cardsByBoard = new Map();
    const runsByCard = new Map();
    const allFailedRuns = [];
    for (let p = 0; p < P; p++) {
      const boards = [];
      for (let b = 0; b < B / P; b++) {
        const boardId = `b-${p}-${b}`;
        boards.push({ id: boardId, profileId: `p${p}` });
        const cards = [];
        for (let c = 0; c < C_RECENT / B; c++) {
          const cardId = `c-${p}-${b}-${c}`;
          cards.push({
            id: cardId,
            boardId,
            profileId: `p${p}`,
            title: `Card ${cardId}`,
            updatedAt: SINCE_MS + 500,
            completion: c === 0 ? { at: SINCE_MS + 400, note: "ok" } : null,
          });
          const run = {
            id: `r-${cardId}`,
            profileId: `p${p}`,
            source: "kanban",
            sourceId: cardId,
            status: "failed",
            finishedAt: SINCE_MS + 300,
            errorCode: "BOOM",
          };
          runsByCard.set(cardId, [run]);
          allFailedRuns.push(run);
        }
        cardsByBoard.set(boardId, cards);
      }
      boardsByProfile.set(`p${p}`, boards);
    }

    const runScenario = async ({ legacy }) => {
      const be = Object.create(ShoggothBackend.prototype);
      be.backendId = "native";
      be._state = "started";
      be._acceptsProfileBackend = (id) => id === "native";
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
          if (method === "profile.list") return profiles;
          if (method === "run.list") {
            runListParams.push(params);
            if (legacy && params.scope)
              throw Object.assign(Error("Legacy Service"), { code: "INVALID_PARAMS" });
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

    const scopedRun = await runScenario({ legacy: false });
    assert.equal(scopedRun.methodCounts["profile.list"], 1);
    assert.equal(scopedRun.methodCounts["run.list"], 1);
    assert.equal(scopedRun.methodCounts["kanban.board.list"], P);
    assert.equal(scopedRun.methodCounts["kanban.card.list"], B);
    assert.equal(
      scopedRun.methodCounts["kanban.run.list"] || 0,
      0,
      "Scoped mode must not invoke kanban.run.list",
    );
    assert.deepEqual(scopedRun.runListParams, [
      {
        profileId: null,
        sessionKey: null,
        status: "failed",
        scope: { backendId: "native", source: "kanban", sinceMs: SINCE_MS },
      },
    ]);
    assert.ok(
      scopedRun.peakInFlight > 1 && scopedRun.peakInFlight <= 8,
      `Scoped peak in-flight RPCs must be in (1, 8], got ${scopedRun.peakInFlight}`,
    );
    assert.equal(scopedRun.result.items.length, B + C_RECENT);

    const legacyRun = await runScenario({ legacy: true });
    assert.equal(legacyRun.methodCounts["run.list"], 1);
    assert.equal(legacyRun.methodCounts["kanban.run.list"], C_RECENT);
    assert.ok(
      legacyRun.peakInFlight > 1 && legacyRun.peakInFlight <= 8,
      `Legacy fallback peak in-flight RPCs must be in (1, 8], got ${legacyRun.peakInFlight}`,
    );
    assert.deepEqual(
      legacyRun.result,
      scopedRun.result,
      "Legacy fallback must return identical activity items",
    );

    // Validation checks: invalid scoped run source/status and mismatched profileId
    const badScoped = Object.create(ShoggothBackend.prototype);
    badScoped.backendId = "native";
    badScoped._state = "started";
    badScoped._acceptsProfileBackend = (id) => id === "native";
    badScoped._page = async (method) => {
      if (method === "profile.list") return [profiles[0]];
      if (method === "run.list")
        return [
          {
            id: "r-bad",
            profileId: "p0",
            source: "cron",
            sourceId: "c-0-0-0",
            status: "failed",
            finishedAt: SINCE_MS + 1,
          },
        ];
      if (method === "kanban.board.list") return [];
      return [];
    };
    await assert.rejects(() => badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS }), {
      code: "CHAT_RESPONSE_INVALID",
    });
    badScoped._listBoardsForProfile = async () => [boardsByProfile.get("p0")[0]];
    badScoped._domainPage = async () => cardsByBoard.get("b-0-0");
    badScoped._page = async (method) =>
      method === "profile.list" ? [profiles[0]] : [{ ...allFailedRuns[0], profileId: "p1" }];
    await assert.rejects(() => badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS }), {
      code: "KANBAN_PROFILE_MISMATCH",
    });
    const aggregateSizes = [];
    badScoped._assertDomainAggregate = (values, bytes, items) => {
      aggregateSizes.push(items + values.length);
      return { bytes, items: items + values.length };
    };
    badScoped._page = async (method) =>
      method === "profile.list" ? [profiles[0]] : [allFailedRuns[0]];
    await badScoped.getRecentKanbanActivities({ sinceMs: SINCE_MS });
    assert.deepEqual(aggregateSizes, [2, 3], "Cards and scoped runs share one aggregate budget");
  }

  const overnight = {
    id: "overnight",
    profileId: "p1",
    source: "cron",
    sourceId: "job",
    createdAt: 80,
    startedAt: 90,
    finishedAt: 101,
    status: "completed",
    resultSummary: "report",
  };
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
    return params.profileId === "p1"
      ? [
          overnight,
          silent,
          { ...overnight, id: "past", finishedAt: 99 },
          { ...overnight, id: "chat", source: "chat" },
        ]
      : [];
  };
  native._domainPage = async (method, params) => {
    assert.equal(method, "cron.job.list");
    calls.push(`jobs:${params.profileId}`);
    return [{ id: "job", name: "Overnight report" }];
  };
  native._cronRunsForJob = async (jobId, profile) => {
    assert.equal(jobId, "job");
    assert.equal(profile.id, "p1");
    return [
      {
        run: silent,
        createdAt: silent.createdAt,
        cronOutput: { disposition: "silent", reason: "no-output" },
      },
    ];
  };
  const current = await native.getRecentCronRuns({ sinceMs: 100 });
  assert.deepEqual(calls.splice(0), ["scoped", "jobs:p1"]);
  assert.deepEqual(
    current.runs.map((row) => row.runId),
    ["silent", "overnight"],
  );
  assert.equal(current.runs[0].outputDisposition, "silent");
  assert.equal(current.runs[1].summary, "report");
  assert.equal(current.runs[1].jobName, "Overnight report");
  legacy = true;
  assert.deepEqual(await native.getRecentCronRuns({ sinceMs: 100 }), current);
  assert.deepEqual(
    calls.sort(),
    ["jobs:p1", "p1", "p2", "scoped"],
    "Legacy fallback keeps the same visible runs",
  );
  console.log(
    "PASS Dashboard full terminal totals, distinct tasks, all native Agents and archived task completions",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
