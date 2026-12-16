"use strict";
// Run once per frozen checkout. Only the isolated product service, its SQLite
// file, backend registry, local HTTP and controlled chat runtime participate.
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const path = require("node:path");
const load = createRequire(
  path.resolve(process.argv[2] ?? path.join(__dirname, ".."), "package.json"),
);
const { startOfferFixture } = load("./scripts/follow-up-rest-smoke.cjs");
const { DEFAULT_AGENT_PROFILE_ID } = load("./app/agent-service/product-store");
const { turn } = load("./scripts/fixtures/follow-up-chat.cjs");
const { until } = load("./scripts/mcp-connector-agent-lanes-e2e.cjs");
const hash = (s) => createHash("sha256").update(s).digest("hex");
function latency(samples) {
  const ms = samples.slice().sort((a, b) => a - b);
  return {
    n: ms.length,
    p50: ms[Math.ceil(ms.length * 0.5) - 1],
    p95: ms[Math.ceil(ms.length * 0.95) - 1],
  };
}
async function run() {
  const { fixture, sourceQuote, create, reads } = await startOfferFixture();
  try {
    const { service, ipc, backend } = fixture;
    const profile = service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
    const agentId = profile.agentId || profile.id;
    const { session } = await ipc("chat.session.create", {
      operationId: randomUUID(),
      profileId: profile.id,
      workspace: null,
      createdAt: Date.now(),
    });
    const watches = service.conditionWatchService;
    const store = watches.store;
    const list = async () => {
      let cursor;
      const ids = new Set();
      do {
        const params = new URLSearchParams({
          backend: backend.id,
          agentId,
          view: "all",
          limit: "50",
          ...(cursor && { cursor }),
        });
        const response = await fetch(fixture.url + "/__api/follow-ups?" + params);
        assert.equal(response.status, 200);
        const page = await response.json();
        for (const item of page.items) {
          assert.ok(item.id && !ids.has(item.id), "missing or repeated task across pages");
          ids.add(item.id);
        }
        cursor = page.nextCursor;
      } while (cursor);
      return ids.size;
    };
    const history = () =>
      ipc("chat.history", { sessionKey: session.sessionKey, cursor: null, limit: 32 });
    for (const scenario of ["empty", "idle", "backlog"]) {
      if (scenario === "idle") {
        const { watch } = await turn(fixture, profile, session, sourceQuote, create);
        await until(
          () => store.get(watch.id),
          (row) => !!row.checkpoint,
          "seed",
        );
        const base = store.db.prepare("SELECT * FROM watches WHERE id=?").get(watch.id);
        // Identical dataset in both builds, bypass the old 32-watch creation
        // quota for this list measurement only. No live subscriptions.
        const put = store.db.prepare("INSERT INTO watches VALUES(?,?,?,?,?,?,?)");
        for (let i = 1; i < 100; i++) {
          const row = JSON.parse(base.data);
          row.id = "watch-" + hash("bench-" + i);
          row.definition.name = "价格提醒 " + i;
          row.definition.predicate.value += i;
          const { name, intervalMs, ...spec } = row.definition;
          put.run(
            row.id,
            base.profile_id,
            base.destination_key,
            load("./app/agent-service/condition-watch-protocol").digest(spec),
            row.state,
            row.nextDueAt,
            JSON.stringify(row),
          );
        }
      }
      const count = scenario === "empty" ? 0 : 100;
      assert.equal(await list(), count);
      await history();
      const stopProfile = process.argv.includes("--allocations")
        ? await require("./tracking-memory-profile.cjs")()
        : null;
      const cpu = process.cpuUsage(),
        start = performance.now(),
        calls = reads.length;
      const panel = [],
        chat = [],
        loadHistory = [];
      if (scenario === "backlog") {
        const now = Date.now();
        store.db
          .prepare("UPDATE watches SET next_at=?,data=json_set(data,'$.nextDueAt',?)")
          .run(now, now);
        watches.wake();
      }
      for (let i = 0; i < 24; i++) {
        const begin = performance.now();
        assert.equal(await list(), count);
        const mid = performance.now();
        await turn(fixture, profile, session, "请简短回复收到", async () => ({}));
        const end = performance.now();
        await history();
        const finish = performance.now();
        panel.push(mid - begin);
        chat.push(finish - mid);
        loadHistory.push(finish - end);
      }
      const delta = process.cpuUsage(cpu);
      const elapsedMs = performance.now() - start;
      const models = store.db.prepare("SELECT count(*) AS n FROM review_attempts").get().n;
      assert.equal(models, 0);
      // RSS alone depends on when V8 last collected temporary chat objects.
      // Optional retention diagnosis runs only after all timed operations.
      const sample = process.memoryUsage();
      const { maxRSS, majorPageFault, minorPageFault } = process.resourceUsage();
      const allocations = stopProfile ? await stopProfile() : undefined;
      let afterGc;
      if (global.gc) {
        global.gc();
        afterGc = process.memoryUsage();
      }
      console.log(
        JSON.stringify({
          scenario,
          taskCount: count,
          elapsedMs,
          processCpuMs: (delta.user + delta.system) / 1000,
          rss: sample.rss,
          heapUsed: sample.heapUsed,
          afterGc,
          readRequests: reads.length - calls,
          trackingModelCalls: models,
          restListMs: latency(panel),
          chatTurnAndHistoryMs: latency(chat),
          historyMs: latency(loadHistory),
          samplesMs: { panel, chat, history: loadHistory },
          processPeakRssKiB: maxRSS,
          majorPageFault,
          minorPageFault,
          allocations,
        }),
      );
    }
  } finally {
    await fixture.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
