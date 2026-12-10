#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { WebSocketServer } = require("ws");
const { HermesBackend } = require("../app/core/hermes-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { AppStateHostReader } = require("../app/app-state-host-reader");
const { validQuotaSnapshot } = require("../app/core/oauth-account-quota");
const { startStaticServer } = require("../app/static-server");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, label, max = 200) {
  for (let i = 0; i < max; i += 1) {
    if (await fn()) return;
    await wait(10);
  }
  throw new Error(`${label} timeout`);
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, body, text };
}

async function startFakeHermesGateway({
  serverRequests = true,
  oauthProviders = [],
  oauthQuotas = {},
  kanbanTasks = {},
  kanbanAllowRunningPatch = true,
  kanbanNativeRun = false,
  failPromptSubmit = false,
} = {}) {
  const httpRequests = [];
  const wsFrames = [];
  const peers = [];
  let onPromptSubmit = null;
  let nextRuntime = 0;

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      httpRequests.push({ method: req.method, url: req.url, raw });
      const u = new URL(req.url, "http://127.0.0.1");
      res.setHeader("content-type", "application/json");

      if (req.method === "GET" && u.pathname === "/api/providers/oauth") {
        res.end(JSON.stringify({ providers: oauthProviders }));
        return;
      }
      const quotaMatch = /^\/api\/providers\/oauth\/([^/]+)\/quota$/u.exec(u.pathname);
      if (req.method === "GET" && quotaMatch) {
        const pid = decodeURIComponent(quotaMatch[1]);
        if (Object.hasOwn(oauthQuotas, pid)) {
          const entry = oauthQuotas[pid];
          if (typeof entry?.httpStatus === "number") {
            res.writeHead(entry.httpStatus);
            res.end(JSON.stringify(entry.body ?? {}));
            return;
          }
          res.end(JSON.stringify(entry));
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ detail: "not found" }));
        return;
      }

      const taskRunMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/run$/u.exec(u.pathname);
      if (req.method === "POST" && taskRunMatch) {
        if (!kanbanNativeRun) {
          res.writeHead(404);
          res.end(JSON.stringify({ detail: "not found" }));
          return;
        }
        const tid = decodeURIComponent(taskRunMatch[1]);
        const task = kanbanTasks[tid];
        if (!task) { res.writeHead(404); res.end(JSON.stringify({ detail: "unknown task" })); return; }
        task.status = "running";
        res.end(JSON.stringify({ ok: true, task, run_id: `native-run-${tid}`, session_key: `agent:hermes:${tid}` }));
        return;
      }

      const taskMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)$/u.exec(u.pathname);
      if (taskMatch) {
        const tid = decodeURIComponent(taskMatch[1]);
        const task = kanbanTasks[tid];
        if (!task) { res.writeHead(404); res.end(JSON.stringify({ detail: "unknown task" })); return; }
        if (req.method === "GET") {
          res.end(JSON.stringify({ task, comments: [], runs: [], events: [] }));
          return;
        }
        if (req.method === "PATCH") {
          const patch = raw ? JSON.parse(raw) : {};
          if (patch.status === "running" && !kanbanAllowRunningPatch) {
            res.writeHead(400);
            res.end(JSON.stringify({ detail: "running cannot be patched directly" }));
            return;
          }
          if (typeof patch.status === "string") task.status = patch.status;
          if (patch.metadata && typeof patch.metadata === "object") {
            task.metadata = { ...(task.metadata || {}), ...patch.metadata };
          }
          res.end(JSON.stringify({ task }));
          return;
        }
      }

      res.end(JSON.stringify({ model: "fixture-model", provider: "fixture-provider" }));
    });
  });

  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws) => {
    const peer = { ws, frames: [] };
    peers.push(peer);
    ws.on("message", (bytes) => {
      const msg = JSON.parse(bytes.toString("utf8"));
      wsFrames.push(msg);
      peer.frames.push(msg);
      if (!msg.method) return;
      if (msg.method === "prompt.submit" && failPromptSubmit) {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "synthetic launch failure" } }));
        return;
      }
      let result = {};
      if (msg.method === "client.capabilities") {
        if (!serverRequests) {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }));
          return;
        }
        result = { server_requests: true };
      }
      if (msg.method === "session.create") {
        nextRuntime += 1;
        result = { session_id: `rt-${nextRuntime}`, stored_session_id: `stored-${nextRuntime}` };
      }
      if (msg.method === "session.resume") {
        result = { session_id: `rt-${nextRuntime || 1}`, resumed: msg.params?.session_id || "stored-1", open_requests: [] };
      }
      if (msg.method === "prompt.submit") result = { status: "streaming" };
      if (msg.method === "approval.respond") result = { ok: true };
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
      if (msg.method === "prompt.submit") onPromptSubmit?.(ws, msg.params);
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    dash: { profile: "default", baseUrl, token: "synthetic-token", proc: null, spawned: false },
    httpRequests,
    wsFrames,
    peers,
    setOnPromptSubmit(fn) { onPromptSubmit = fn; },
    emit(ws, type, sessionId, payload) {
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type, session_id: sessionId, payload } }));
    },
    request(ws, id, method, params = {}) {
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    },
    async close() {
      for (const peer of peers) peer.ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function runTests() {
  const passed = [];

  // 1. Descriptor flags and disconnected fail-soft behavior
  {
    const be = new HermesBackend({ getConfig: () => ({ hermesMode: "local", hermesRemotes: [] }) });
    const desc = be.getBackendDescriptor();
    assert.equal(desc.surfaces.dashboardRuns, true, "descriptor advertises dashboardRuns: true");
    assert.equal(desc.surfaces.oauthAccountQuota, true, "descriptor advertises oauthAccountQuota: true");

    assert.deepEqual(await be.getRunningWork(), { supported: false, reason: "unavailable", items: [] });
    assert.deepEqual(await be.getPendingApprovals(), { supported: false, reason: "unavailable", items: [] });
    assert.deepEqual(await be.getOAuthProviderQuota("openai-codex"), { status: "unavailable" });
    await assert.rejects(() => be.getDashboardRunDetail("run-missing"));
    await assert.rejects(() => be.respondDashboardPrompt({ runId: "r1", requestId: "srq-000000000001", kind: "approval", choice: "once" }));
    passed.push("descriptor flags and disconnected dashboard fail-soft behavior");
  }

  // 2. v7 JSON-RPC server requests, live work, run detail bounds, single-use prompt response, Registry + AppStateHostReader + StaticServer
  {
    const gw = await startFakeHermesGateway({
      serverRequests: true,
      oauthProviders: [
        {
          id: "openai-codex",
          name: "OpenAI Codex",
          flow: "pkce",
          status: { logged_in: true, source: "oauth", token_preview: "tok...123" },
        },
        {
          id: "github-copilot",
          name: "GitHub Copilot",
          flow: "device_code",
          can_read_quota: false,
          status: { logged_in: true, source: "oauth", token_preview: "gh...999" },
        },
        {
          id: "anthropic-oauth",
          name: "Anthropic",
          flow: "pkce",
          status: { logged_in: false },
        },
      ],
      oauthQuotas: {
        "openai-codex": {
          account_name: "operator@example.com",
          checked_at: 1_770_000_000,
          windows: [
            { label: "5h Window", duration_minutes: 300, used_percent: 42.5, resets_at: 1_770_018_000 },
          ],
          credits: { kind: "balance", amount: 12.5, unit: "USD" },
        },
      },
      kanbanTasks: {
        "card-1": { id: "card-1", title: "Run targeted task", body: "Do work", status: "todo", assignee: "default" },
        "card-2": { id: "card-2", title: "Unrelated ready card", body: "Stay untouched", status: "ready", assignee: "default" },
      },
    });

    const be = new HermesBackend({ getConfig: () => ({ hermesMode: "local", hermesRemotes: [] }) });
    be.profileById.set("hermes", "default");
    be.dashboards.set("default", gw.dash);

    const registry = new BackendRegistry({ autoStart: false });
    registry.register(be);

    const admissionCalls = [];
    const workAdmissionGate = {
      enter(backendId, kind) {
        admissionCalls.push({ backend: backendId, action: kind });
        return () => {};
      },
    };
    const staticServer = await startStaticServer(0, { registry, workAdmissionGate });
    const headers = { Origin: staticServer.url, "Content-Type": "application/json" };

    let sending = null;
    try {
      const sessionKey = await be.createSession("hermes");
      let activeSessionId = null;
      gw.setOnPromptSubmit((ws, params) => {
        activeSessionId = params.session_id;
        gw.emit(ws, "status.update", activeSessionId, { kind: "compacting", text: "Preparing workspace" });
        gw.emit(ws, "tool.start", activeSessionId, {
          tool_id: "tool-1",
          name: "terminal",
          args: { secret_env: "TOP_SECRET_RAW_ARG", command: "ls -la" },
        });
        gw.emit(ws, "tool.complete", activeSessionId, {
          tool_id: "tool-1",
          name: "terminal",
          args: { secret_env: "TOP_SECRET_RAW_ARG" },
          result_text: "listed 3 files",
          duration_s: 1.25,
          todos: [{ content: "Inspect workspace", status: "completed" }, { content: "Run check", status: "in_progress" }],
        });
        gw.emit(ws, "message.delta", activeSessionId, { text: "Checking command before execution.", phase: "commentary" });
        gw.request(ws, "srq-000000000001", "approval", {
          session_id: activeSessionId,
          command: "rm -rf /tmp/test-sandbox",
          description: "Clean temporary sandbox",
          choices: ["once", "session", "deny"],
        });
        gw.request(ws, "srq-000000000002", "clarify", {
          session_id: activeSessionId,
          questions: [{ qid: "q1", question: "Target environment?" }],
        });
      });

      sending = be.sendMessage(sessionKey, "run audit", "run-v7-1", { delta() {}, final() {}, error() {} }, {});
      await until(async () => false || (await be.getPendingApprovals()).items.length === 2, "v7 prompts queued");

      // BackendRegistry.getDashboardLiveWork
      const live = await registry.getDashboardLiveWork();
      const hermesRunning = live.running.find((s) => s.backend === "hermes");
      const hermesApprovals = live.approvals.find((s) => s.backend === "hermes");
      assert.equal(hermesRunning.supported, true);
      assert.equal(hermesRunning.items.length, 1);
      assert.equal(hermesRunning.items[0].runId, "run-v7-1");
      assert.equal(hermesRunning.items[0].status, "waiting_approval");
      assert.equal(hermesApprovals.supported, true);
      assert.equal(hermesApprovals.items.length, 2);

      // AppStateHostReader reports hermes live_work available
      const reader = new AppStateHostReader({
        registry,
        getStatuses: async () => [{ id: "hermes", connected: true, disabled: false }],
      });
      const runsState = await reader.read({ section: "runs", cursor: null, limit: 50 });
      assert.equal(
        runsState.unavailableSources.some((u) => u.source === "hermes:live_work"),
        false,
        "AppStateHostReader should report hermes live_work available",
      );
      assert.equal(runsState.items.some((r) => r.id === "hermes:run-v7-1" && r.kind === "live_work"), true);

      // HTTP GET /__api/dashboard/live
      const liveHttp = await fetchJson(`${staticServer.url}/__api/dashboard/live`, { headers });
      assert.equal(liveHttp.status, 200);
      assert.equal(liveHttp.body.running.find((s) => s.backend === "hermes")?.supported, true);
      assert.equal(liveHttp.body.approvals.find((s) => s.backend === "hermes")?.items.length, 2);

      // HTTP GET /__api/dashboard/runs/:id?backend=hermes (bounded public events, no raw args)
      const detailHttp = await fetchJson(`${staticServer.url}/__api/dashboard/runs/run-v7-1?backend=hermes`, { headers });
      assert.equal(detailHttp.status, 200);
      assert.equal(detailHttp.body.runId, "run-v7-1");
      assert.equal(detailHttp.body.backendId, "hermes");
      assert.equal(detailHttp.text.includes("TOP_SECRET_RAW_ARG"), false, "raw tool args must never leak in run detail");
      assert.equal(detailHttp.body.events.some((e) => e.type === "plan" && e.plan.length === 2), true);
      assert.equal(detailHttp.body.events.some((e) => e.type === "tool.result" && e.tool?.name === "terminal" && e.tool?.durationMs === 1250), true);
      assert.equal(detailHttp.body.events.some((e) => e.type === "approval" && e.requestId === "srq-000000000001"), true);

      // HTTP POST /__api/dashboard/prompts/respond?backend=hermes (single-use approval)
      const approve1 = await fetchJson(`${staticServer.url}/__api/dashboard/prompts/respond?backend=hermes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ runId: "run-v7-1", requestId: "srq-000000000001", kind: "approval", choice: "once" }),
      });
      assert.equal(approve1.status, 200);
      assert.deepEqual(approve1.body, { runId: "run-v7-1", status: "running" });

      // Duplicate submission must be rejected (409) and never approve twice
      const approveDup = await fetchJson(`${staticServer.url}/__api/dashboard/prompts/respond?backend=hermes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ runId: "run-v7-1", requestId: "srq-000000000001", kind: "approval", choice: "once" }),
      });
      assert.equal(approveDup.status, 409);
      await until(() => gw.wsFrames.some((f) => f.id === "srq-000000000001" && f.result), "v7 approval wire reply");
      assert.equal(gw.wsFrames.filter((f) => f.id === "srq-000000000001" && f.result).length, 1);

      // Clarify input prompt response via dashboard endpoint
      const clarifyResp = await fetchJson(`${staticServer.url}/__api/dashboard/prompts/respond?backend=hermes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ runId: "run-v7-1", requestId: "srq-000000000002", kind: "input", action: "submit", answers: { q1: "staging" } }),
      });
      assert.equal(clarifyResp.status, 200);
      await until(() => gw.wsFrames.some((f) => f.id === "srq-000000000002" && f.result?.answers?.q1 === "staging"), "clarify wire reply");

      // Finish turn and verify recent terminal run detail remains readable in memory
      gw.emit(gw.peers.at(-1).ws, "message.complete", activeSessionId, { text: "Audit finished cleanly.", status: "complete" });
      await sending;
      sending = null;
      const doneDetail = await be.getDashboardRunDetail("run-v7-1");
      assert.equal(doneDetail.status, "completed");

      // OAuth providers & quota normalization
      const oauthList = await be.listOAuthProviders();
      const codexRow = oauthList.providers.find((p) => p.id === "openai-codex");
      const copilotRow = oauthList.providers.find((p) => p.id === "github-copilot");
      const anthropicRow = oauthList.providers.find((p) => p.id === "anthropic-oauth");
      assert.equal(codexRow.canReadQuota, true);
      assert.equal(typeof codexRow.quotaScope, "string");
      assert.equal(copilotRow.canReadQuota, undefined);
      assert.equal(anthropicRow.canReadQuota, undefined);

      const quotaHttp = await fetchJson(`${staticServer.url}/__api/oauth/quota?backend=hermes&provider=openai-codex`, { headers });
      assert.equal(quotaHttp.status, 200);
      assert.equal(validQuotaSnapshot(quotaHttp.body), true, "normalized quota must pass validQuotaSnapshot");
      assert.equal(quotaHttp.body.status, "available");
      assert.equal(quotaHttp.body.quotaScope, codexRow.quotaScope);
      assert.equal(quotaHttp.body.accountName, "operator@example.com");
      assert.equal(quotaHttp.body.windows[0].usedPercent, 42.5);
      assert.equal(quotaHttp.body.windows[0].resetsAt, 1_770_018_000_000);

      const unsupportedQuotaHttp = await fetchJson(`${staticServer.url}/__api/oauth/quota?backend=hermes&provider=github-copilot`, { headers });
      assert.equal(unsupportedQuotaHttp.status, 200);
      assert.deepEqual(unsupportedQuotaHttp.body, { status: "unsupported" });

      const loggedOutQuotaHttp = await fetchJson(`${staticServer.url}/__api/oauth/quota?backend=hermes&provider=anthropic-oauth`, { headers });
      assert.equal(loggedOutQuotaHttp.status, 200);
      assert.deepEqual(loggedOutQuotaHttp.body, { status: "unsupported" });

      // Kanban single-card run via POST /__api/tasks/:id/run
      gw.setOnPromptSubmit(null);
      const runCardHttp = await fetchJson(`${staticServer.url}/__api/tasks/card-1/run?backend=hermes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ mode: "autonomous" }),
      });
      assert.equal(runCardHttp.status, 200, runCardHttp.text);
      assert.equal(runCardHttp.body.result.runStarted, true);
      assert.ok(runCardHttp.body.result.runId);
      assert.ok(runCardHttp.body.result.sessionKey);
      assert.equal(gw.httpRequests.some((r) => r.url.includes("/dispatch")), false, "runTaskCard must never call board-wide /dispatch");
      assert.equal(admissionCalls.some((m) => m.backend === "hermes" && m.action === "task.run"), true, "workAdmissionGate enforced");

      passed.push("v7 server requests, live work, bounded run detail, OAuth quota, and Kanban single-card run");
    } finally {
      await staticServer.close();
      await be.stop();
      if (sending) await sending.catch(() => {});
      await gw.close();
    }
  }

  // 3. Legacy FIFO approval.request + single-use protection + generation guard
  {
    const gw = await startFakeHermesGateway({ serverRequests: false });
    const be = new HermesBackend({ getConfig: () => ({ hermesMode: "local", hermesRemotes: [] }) });
    be.profileById.set("hermes", "default");
    be.dashboards.set("default", gw.dash);

    let sending = null;
    try {
      const sessionKey = await be.createSession("hermes");
      gw.setOnPromptSubmit((ws, params) => {
        gw.emit(ws, "approval.request", params.session_id, {
          command: "git push origin main",
          description: "Legacy FIFO approval",
          choices: ["once", "deny"],
        });
      });
      sending = be.sendMessage(sessionKey, "deploy", "run-legacy-1", { delta() {}, final() {}, error() {} }, {});
      await until(async () => (await be.getPendingApprovals()).items.length === 1, "legacy approval queued");

      const approvals = await be.getPendingApprovals();
      assert.equal(approvals.supported, true);
      assert.equal(approvals.items[0].commandPreview, "git push origin main");
      const legacyReqId = approvals.items[0].requestId;

      const res = await be.respondDashboardPrompt({
        runId: "run-legacy-1",
        requestId: legacyReqId,
        kind: "approval",
        choice: "once",
      });
      assert.deepEqual(res, { run: { id: "run-legacy-1", status: "running" }, requestId: legacyReqId });
      assert.equal(gw.wsFrames.filter((f) => f.method === "approval.respond").length, 1);

      // Duplicate submission rejected
      await assert.rejects(() => be.respondDashboardPrompt({
        runId: "run-legacy-1",
        requestId: legacyReqId,
        kind: "approval",
        choice: "once",
      }));
      assert.equal(gw.wsFrames.filter((f) => f.method === "approval.respond").length, 1);

      // Stale socket generation hides live turn from getRunningWork
      const sock = be.gwSockets.get("default");
      sock.generation += 1;
      const staleWork = await be.getRunningWork();
      assert.equal(staleWork.supported, true);
      assert.equal(staleWork.items.length, 0, "stale socket generation must not leak turns");

      passed.push("legacy FIFO approvals, single-use rejection, and socket generation guard");
    } finally {
      await be.stop();
      if (sending) await sending.catch(() => {});
      await gw.close();
    }
  }

  // 4. Kanban launch failure rollback & older dashboard OAuth quota fallback
  {
    const tasks = {
      "card-fail": { id: "card-fail", title: "Failing launch", body: "Will fail", status: "todo", assignee: "default" },
    };
    const gw = await startFakeHermesGateway({
      serverRequests: true,
      oauthProviders: [
        { id: "older-provider", name: "Older", status: { logged_in: true, source: "oauth", token_preview: "old...1" } },
      ],
      oauthQuotas: {}, // 404 on /quota -> older dashboard
      kanbanTasks: tasks,
      kanbanAllowRunningPatch: false, // forces fallback PATCH to "ready", then rollback to "todo"
      failPromptSubmit: true,
    });
    const be = new HermesBackend({ getConfig: () => ({ hermesMode: "local", hermesRemotes: [] }) });
    be.profileById.set("hermes", "default");
    be.dashboards.set("default", gw.dash);

    try {
      const olderQuota = await be.getOAuthProviderQuota("older-provider");
      assert.deepEqual(olderQuota, { status: "unavailable" }, "older dashboard without /quota degrades fail-soft");

      await assert.rejects(() => be.runTaskCard("card-fail", { mode: "autonomous" }));
      assert.equal(tasks["card-fail"].status, "todo", "card status must revert to previousStatus on launch failure");

      passed.push("older dashboard OAuth fail-soft and Kanban launch failure rollback");
    } finally {
      await be.stop();
      await gw.close();
    }
  }

  console.log(JSON.stringify({ status: "PASS", groups: passed.length, passed }, null, 2));
}

runTests().catch((err) => {
  console.error(err.stack || err);
  process.exitCode = 1;
});
