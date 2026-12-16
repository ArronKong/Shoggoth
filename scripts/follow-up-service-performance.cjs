"use strict";

// node scripts/follow-up-service-performance.cjs [samples-per-scenario]
// One fresh Node process per observation, a freshly seeded temporary home,
// and the same IPC sequence. No desktop, real account, or upstream model.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const cases = ["none", "idle", "backlog"];
const indices = Array.from({ length: 20 }, (_, i) => i + 1);
const clock = () => performance.now();

function restrictNetwork(root) {
  const { Socket } = require("node:net");
  const connect = Socket.prototype.connect;
  let blocked = 0;
  const deny = () => {
    blocked++;
    throw new Error("Benchmark attempted external I/O");
  };
  global.fetch = async () => deny();
  Socket.prototype.connect = function (...args) {
    const address = Array.isArray(args[0]) ? args[0][0] : args[0];
    const socket = typeof address === "string" ? address : address?.path;
    if (!socket || !path.resolve(socket).startsWith(root + path.sep)) deny();
    return connect.apply(this, args);
  };
  return () => assert.equal(blocked, 0);
}

async function seed(root, scenario, state) {
  const { runService } = require("./follow-up-boundary-mailbox.cjs");
  // Keep account setup, twenty source sessions and transcripts in all arms.
  await runService(root, { ...state, manualTimers: true }, async ({ commands, ipc }) => {
    const rows = await commands.seed({
      sessionsOnly: scenario === "none",
      records: indices.map((index) => ({ index, deadlineAt: state.now + 86_400_000 })),
    });
    if (scenario === "idle") {
      // Normal waiting rules reconcile on every reconnect. Defer through the
      // public command to measure genuinely idle, still visible rules.
      for (const { agentId, id } of rows) {
        const { item } = await ipc("followUp.detail", { agentId, id });
        await ipc("followUp.command", {
          action: "defer",
          operationId: randomUUID(),
          agentId,
          id,
          expectedRevision: item.revision,
          checkAt: state.now + 3_600_000,
          timeZone: "Asia/Shanghai",
        });
      }
    }
  });
}

async function measure(root, scenario, state) {
  const { fakeMailbox } = require("./follow-up-boundary-mailbox.cjs");
  const { createInspirationService } = require("./fixtures/inspiration-service-fixture.cjs");
  const { requestService, readClientToken } = require("../app/agent-service/client");
  const { DEFAULT_AGENT_PROFILE_ID: profileId } = require("../app/agent-service/product-store");
  const { PROTOCOL_VERSION } = require("../app/agent-service/server");
  if (scenario === "backlog")
    state.replies = indices.map((index) => ({ index, at: state.now + index }));
  const fetchImpl = fakeMailbox(state);
  const start = clock();
  const { service, paths } = createInspirationService(root, {
    isolatedHome: true,
    codexFakeEnv: { CODEX_FAKE_AUTOCOMPLETE_ALL: "1" },
    serviceOptions: {
      followUpStage: "A",
      prewarmMcpAuth: false,
      autoSparkNotes: false,
      composioWatchConnectFetch: fetchImpl,
      composioWatchFetch: fetchImpl,
      composioWatchOpenStream: () => ({
        online: true,
        ready: Promise.resolve(),
        close: async () => {},
      }),
      notificationSender: async () => ({ state: "submitted" }),
    },
  });
  try {
    await service.start();
    const ready = clock();
    const token = readClientToken(paths);
    const ipc = (method, params) =>
      requestService(
        paths,
        { id: randomUUID(), token, version: PROTOCOL_VERSION, method, params },
        { timeoutMs: 15_000 },
      );
    const creating = clock();
    const { session } = await ipc("chat.session.create", {
      operationId: randomUUID(),
      profileId,
      workspace: null,
      createdAt: Date.now(),
    });
    const created = clock();
    const { agentId } = service.productStore.getAgentProfile(profileId);
    const { sessionKey } = session;
    // Open the default tab, switch to follow-ups, then send. Waiting for
    // chat.send first can leave an empty list after the backlog has drained.
    const opening = clock();
    const cron = await ipc("cron.job.list", { profileId, enabled: null, cursor: null, limit: 50 });
    const cronReady = clock();
    const list = await ipc("followUp.list", { agentId, limit: 50 });
    const listReady = clock();
    const readsAtSend = state.reads.length;
    // Observe persisted transitions even if they happen before chat.send
    // returns, or between two consecutive polling intervals.
    const stamps = new Map();
    const products = service.productStore,
      put = products.putWorkRun;
    products.putWorkRun = function (input) {
      const saved = put.call(this, input);
      if (saved.source === "chat" && saved.sourceId === sessionKey && !stamps.has(saved.status)) {
        stamps.set(saved.status, { at: clock(), id: saved.id });
      }
      return saved;
    };
    const sending = clock();
    const { run } = await ipc("chat.send", {
      operationId: randomUUID(),
      sessionKey,
      prompt: "Reply with OK.",
      createdAt: Date.now(),
    });
    const accepted = clock();
    assert.deepEqual(cron.jobs, []);
    assert.equal(list.supported, true);
    assert.equal(list.nextCursor, null);
    if (scenario !== "backlog")
      assert.equal(list.items.length, scenario === "none" ? 0 : indices.length);
    if (scenario === "idle") assert.ok(list.items.every((item) => item.reason === "deferred"));
    await service.workRunCoordinator.waitForTerminal(run.id);
    await service.workRunCoordinator.waitForIdle(run.id);
    const history = await ipc("chat.history", { sessionKey, cursor: null, limit: 50 });
    const answerReady = clock();
    products.putWorkRun = put;
    assert.equal(
      service.workDispatcher.getRun(run.id).status,
      "completed",
      service.workRunCoordinator.lastErrors.get(run.id)?.message,
    );
    const at = (status) => {
      assert.equal(stamps.get(status)?.id, run.id, status);
      return stamps.get(status).at;
    };
    assert.ok(at("starting") <= at("running") && at("running") <= at("completed"));
    const answers = service.transcriptStore
      .eventsView(profileId, session.id)
      .filter((event) => event.kind === "assistant" && event.runId === run.id);
    assert.equal(answers.length, 1);
    assert.ok(
      history.messages.some((item) => (item.payload?.message ?? item).role === "assistant"),
    );
    const store = service.conditionWatchStore.followUps;
    if (scenario === "backlog") {
      // Let the production scheduler drain, never call tick() or move time.
      // Terminal reply state and the original-chat receipt are separate
      // commits. All latency timestamps above are captured before this drain.
      while (
        store.list({ activeOnly: true }).length ||
        store.list({}).some((row) => row.outbox?.state === "pending")
      ) {
        assert.ok(clock() - ready < 25_000, "Follow-up backlog did not drain");
        await sleep(100);
      }
      const rows = store.list({});
      assert.equal(rows.length, indices.length);
      for (const row of rows) {
        assert.equal(row.reason, "replied");
        assert.equal(
          service.transcriptStore
            .eventsView(profileId, row.target.sessionId)
            .filter((event) => event.kind === "assistant").length,
          1,
        );
      }
    } else assert.equal(state.reads.length, 0);
    assert.equal(products.listWorkRuns().length, 1);
    return {
      ms: {
        processReady: ready,
        serviceStart: ready - start,
        sessionCreate: created - creating,
        sendAck: accepted - sending,
        sendAdmission: at("starting") - sending,
        sendRunning: at("running") - sending,
        sendComplete: at("completed") - sending,
        sendHistory: answerReady - sending,
        cronList: cronReady - opening,
        followUpList: listReady - cronReady,
      },
      visible: list.items.length,
      readsAtSend,
      mailReads: state.reads.length,
    };
  } finally {
    await service.stop({ notify: false });
  }
}

async function worker(mode, scenario, now) {
  const root = process.cwd();
  assert.equal(root, process.env.HOME);
  assert.equal(root, process.env.TMPDIR);
  assert.equal(path.basename(root), "run");
  assert.match(path.basename(path.dirname(root)), /^sg-p-[a-zA-Z0-9]{6}$/);
  assert.ok(cases.includes(scenario));
  const verify = restrictNetwork(root);
  const state = { indices, sentAt: now - 60_000, now, replies: [], reads: [], forbidden: [] };
  const result =
    mode === "seed" ? await seed(root, scenario, state) : await measure(root, scenario, state);
  assert.deepEqual(state.forbidden, []);
  verify();
  process.stdout.write(JSON.stringify(result ?? {}) + "\n");
}

function summarize(rows) {
  const metrics = Object.keys(rows[0].ms);
  return Object.fromEntries(
    cases.map((scenario) => {
      const group = rows.filter((row) => row.scenario === scenario);
      const ms = Object.fromEntries(
        metrics.map((metric) => {
          const sorted = group.map((row) => row.ms[metric]).sort((a, b) => a - b);
          const percentile = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
          return [metric, { p50: percentile(0.5), p95: percentile(0.95) }];
        }),
      );
      return [
        scenario,
        {
          ms,
          visible: group.map((row) => row.visible),
          mailReads: group.map((row) => row.mailReads),
        },
      ];
    }),
  );
}

function main(samples) {
  assert.ok(
    Number.isInteger(samples) && samples >= 1 && samples <= 100,
    "Expected 1 to 100 samples per scenario",
  );
  const base = fs.realpathSync(
    fs.mkdtempSync(
      path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "sg-p-"),
    ),
  );
  const root = path.join(base, "run");
  const now = Date.now() - 60_000;
  const rows = [];
  function invoke(mode, scenario) {
    const child = spawnSync(process.execPath, [__filename, mode, scenario, String(now)], {
      cwd: root,
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
      timeout: 60_000,
      killSignal: "SIGKILL",
    });
    if (child.error || child.status !== 0)
      throw new Error([mode, scenario, child.error || child.signal, child.stderr].join(" "));
    return JSON.parse(child.stdout.trim().split("\n").at(-1));
  }
  try {
    // Rotate order to distribute warm filesystem caches and machine load.
    for (let i = 0; i < samples; i++) {
      for (let j = 0; j < cases.length; j++) {
        const scenario = cases[(i + j) % cases.length];
        // Service ownership binds to the original files. Never copy the DB
        // tree, or seed inside the process whose cold start is measured.
        fs.mkdirSync(root, { mode: 0o700 });
        invoke("seed", scenario);
        rows.push({ scenario, ...invoke("measure", scenario) });
        fs.rmSync(root, { recursive: true, force: true });
      }
      console.error("Completed round %d/%d", i + 1, samples);
    }
    console.log(
      JSON.stringify({
        node: process.version,
        platform: process.platform,
        samplesPerScenario: samples,
        percentile: "nearest rank",
        summary: summarize(rows),
        rows,
      }),
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

if (require.main === module) {
  process.umask(0o077);
  if (process.argv[2] === "seed" || process.argv[2] === "measure") {
    worker(process.argv[2], process.argv[3], Number(process.argv[4])).catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  } else main(Number(process.argv[2] ?? 6));
}
