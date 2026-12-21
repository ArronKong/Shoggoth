"use strict";

// One Profile whose config cannot be read must not stop Dreaming for the
// other Profiles, and must not leave the scheduler without a wake-up time.
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { MemoryMaintenance } = require("../app/agent-service/shoggoth-memory/maintenance.cjs");

function fakeService(t, { broken }) {
  const warnings = [],
    dreams = [];
  const service = {
    opened: true,
    jobs: new Map(),
    blockedProfiles: new Set(),
    now: () => Date.UTC(2026, 10, 3, 12),
    database: { db: new DatabaseSync(":memory:") },
    logger: { warn: (message) => warnings.push(message) },
    profiles: () => [
      { id: "broken", enabled: true },
      { id: "healthy", enabled: true },
    ],
    profileSignal: () => new AbortController().signal,
    config(profileId) {
      if (broken && profileId === "broken")
        throw Object.assign(new Error("credential missing"), {
          code: "MEMORY_OWNER_CREDENTIAL_MISSING",
        });
      return {
        plugins: {
          entries: { "memory-core": { config: { dreaming: { enabled: true, timezone: "UTC" } } } },
        },
      };
    },
    async dream(profileId) {
      dreams.push(profileId);
      return { outcome: { candidates: 1 } };
    },
  };
  service.maintenance = new MemoryMaintenance(service);
  service.maintenance.open();
  t.after(async () => {
    await service.maintenance.close();
    service.database.db.close();
  });
  return { service, warnings, dreams };
}

test("a Profile with unreadable config is skipped and the others still dream", async (t) => {
  const { service, warnings, dreams } = fakeService(t, { broken: true });
  const due = service.maintenance.nextDueAt();
  assert.ok(
    Number.isSafeInteger(due) && due > service.now(),
    "the healthy Profile still gives the scheduler a wake-up time",
  );
  service.maintenance.tick(due);
  await Promise.all([...service.maintenance.pending.values()]);
  assert.deepEqual(dreams, ["healthy"]);
  assert.equal(
    service.database.db
      .prepare("SELECT state FROM memory_dream_schedule WHERE profile_id='healthy'")
      .get().state,
    "completed",
  );
  assert.ok(
    warnings.some(
      (message) =>
        message.includes("profile=broken") && message.includes("MEMORY_OWNER_CREDENTIAL_MISSING"),
    ),
  );
});

test("review failures and excerpt failures remain visible when Dreaming itself is empty", async (t) => {
  const { service } = fakeService(t, { broken: false });
  const { maintenance } = service,
    db = service.database.db;
  service.sessionCapture = {
    stop() {},
    captureProfile: async (id) =>
      id === "broken"
        ? {
            written: 1,
            failed: 1,
            errorCode: "MEMORY_SCAN_UNAVAILABLE",
            content: "private excerpt",
          }
        : { written: 0 },
  };
  service.beforeNightlyDream = async (id) =>
    id === "broken"
      ? { reason: "error", errorCode: "RUNTIME_ISOLATION_UNVERIFIED", prompt: "private prompt" }
      : { reason: "nothing-new" };
  service.dream = async () => ({ outcome: { candidates: 0, applied: 0 } });
  const due = maintenance.nextDueAt();
  maintenance.tick(due);
  await Promise.all([...maintenance.pending.values()]);
  const row = (id) => db.prepare("SELECT * FROM memory_dream_schedule WHERE profile_id=?").get(id);
  assert.equal(row("healthy").state, "empty");
  const first = row("broken"),
    phases = JSON.parse(first.phases);
  assert.equal(first.state, "degraded");
  assert.equal(first.last_error, "RUNTIME_ISOLATION_UNVERIFIED");
  assert.equal(first.retry_at, null);
  assert.deepEqual(phases.capture, { written: 1, failed: 1, code: "MEMORY_SCAN_UNAVAILABLE" });
  assert.equal(phases.review.state, "error");
  assert.equal(phases.dream.state, "empty");
  assert.doesNotMatch(first.phases, /private/u);
  service.sessionCapture.captureProfile = async () => ({ written: 0 });
  service.beforeNightlyDream = async (id) =>
    id === "healthy"
      ? { reason: "error", errorCode: "MEMORY_TEXT_MODEL_DISABLED" }
      : { reason: "saved", chunks: 1, applied: 2 };
  maintenance.tick(first.next_at);
  await Promise.all([...maintenance.pending.values()]);
  assert.equal(row("broken").last_error, null);
  assert.equal(JSON.parse(row("broken").phases).review.applied, 2);
  assert.equal(row("healthy").state, "empty");
  assert.deepEqual(JSON.parse(row("healthy").phases).review, { state: "disabled", code: null });
});

test("a failed narrative keeps its own code alongside a review error without scheduling another write", async (t) => {
  const { service } = fakeService(t, { broken: true });
  const { maintenance } = service;
  service.beforeNightlyDream = async () => {
    throw Object.assign(Error("raw private text"), { code: "TIMEOUT" });
  };
  service.dream = async () => ({
    outcome: { candidates: 2, applied: 1, degraded: 1, errorCode: "MODEL_ONLY_UNSUPPORTED" },
  });
  maintenance.tick(maintenance.nextDueAt());
  await Promise.all([...maintenance.pending.values()]);
  const row = service.database.db
    .prepare("SELECT * FROM memory_dream_schedule WHERE profile_id='healthy'")
    .get();
  assert.equal(row.state, "degraded");
  assert.equal(row.retry_at, null);
  assert.equal(row.last_error, "MODEL_ONLY_UNSUPPORTED");
  assert.equal(JSON.parse(row.phases).review.code, "TIMEOUT");
  assert.equal(JSON.parse(row.phases).dream.applied, 1);
  assert.doesNotMatch(row.phases, /private/u);
});

test("healthy Profiles keep the original schedule", async (t) => {
  const { service, warnings, dreams } = fakeService(t, { broken: false });
  const due = service.maintenance.nextDueAt();
  service.maintenance.tick(due);
  await Promise.all([...service.maintenance.pending.values()]);
  assert.deepEqual(dreams.sort(), ["broken", "healthy"]);
  assert.deepEqual(warnings, []);
});

test("a repaired credential resumes the same due occurrence once, without replaying healthy work", async (t) => {
  const { service, warnings, dreams } = fakeService(t, { broken: false });
  const { maintenance } = service,
    due = maintenance.nextDueAt(),
    config = service.config;
  const row = () =>
    service.database.db
      .prepare("SELECT * FROM memory_dream_schedule WHERE profile_id='broken'")
      .get();
  const before = row();
  service.config = (id) => {
    if (id === "broken")
      throw Object.assign(new Error("private credential detail"), {
        code: "MEMORY_OWNER_CREDENTIAL_CHANGED",
      });
    return config(id);
  };
  maintenance.tick(due);
  await Promise.all(maintenance.pending.values());
  assert.deepEqual(row(), before);
  assert.deepEqual(dreams, ["healthy"]);
  assert.ok(warnings.every((message) => !message.includes("private credential detail")));
  service.config = config;
  assert.equal(maintenance.nextDueAt(), due);
  maintenance.tick(due);
  maintenance.tick(due);
  await Promise.all(maintenance.pending.values());
  assert.deepEqual(dreams, ["healthy", "broken"]);
  assert.equal(row().state, "completed");
  assert.ok(maintenance.nextDueAt() > due);
});

test("an invalid Profile timezone does not block another Profile or create a broken row", async (t) => {
  const { service, dreams } = fakeService(t, { broken: false });
  const config = service.config;
  service.config = (id) => {
    const cfg = config(id);
    if (id === "broken")
      cfg.plugins.entries["memory-core"].config.dreaming.timezone = "Invalid/Zone";
    return cfg;
  };
  const due = service.maintenance.nextDueAt();
  assert.ok(Number.isSafeInteger(due));
  service.maintenance.tick(due);
  await Promise.all(service.maintenance.pending.values());
  assert.deepEqual(dreams, ["healthy"]);
  assert.equal(
    service.database.db.prepare("SELECT count(*) AS n FROM memory_dream_schedule").get().n,
    1,
  );
});

test("shared storage faults and unexpected failures still reach the scheduler", (t) => {
  const { service, warnings } = fakeService(t, { broken: false });
  const config = service.config;
  for (const code of [
    "ENOSPC",
    "MEMORY_OWNER_STORAGE_UNSAFE",
    "MEMORY_OWNER_RETIRED",
    "UNEXPECTED",
  ]) {
    service.config = () => {
      throw Object.assign(new Error("shared failure"), { code });
    };
    assert.throws(() => service.maintenance.nextDueAt(), { code });
    assert.throws(() => service.maintenance.tick(), { code });
  }
  service.config = config;
  service.database.db.exec("DROP TABLE memory_dream_schedule");
  assert.throws(() => service.maintenance.nextDueAt(), { code: "ERR_SQLITE_ERROR" });
  assert.throws(() => service.maintenance.tick(), { code: "ERR_SQLITE_ERROR" });
  assert.deepEqual(warnings, []);
});
