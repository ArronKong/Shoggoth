"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const { initialDailyFile, evaluateDailyFile } = require("../app/agent-service/tracking-daily-file");
const {
  absenceReschedule,
  dailyRescheduleCheckpoint,
} = require("../app/agent-service/tracking-reschedule");

const minute = 60000;
const now = Date.parse("2026-12-31T08:59:00Z");
const source = { kind: "directory", path: "reports" };
const daily = normalizeDefinition({
  name: "日报",
  source,
  predicate: { op: "missing_daily", value: "daily.md", localTime: "09:00", timeZone: "UTC" },
});
const once = normalizeDefinition({
  name: "报告",
  source,
  predicate: { op: "missing_at", value: "report.md", at: now + minute },
});
const amend = (prior, delta) => ({ ...prior, predicate: { ...prior.predicate, ...delta } });
const invalid = (prior, next) =>
  assert.throws(() => absenceReschedule(prior, next, now), { code: "WATCH_INVALID" });

test("only an absence schedule change is handled here", () => {
  const entry = { ...daily, predicate: { op: "new_entry" } };
  assert.equal(absenceReschedule(entry, amend(entry, { prefix: "a" }), now), false);
  assert.equal(absenceReschedule(daily, { ...daily, name: "新名称" }, now), false);
  invalid(entry, daily);
  invalid(once, entry);
  invalid(daily, once);
  invalid(daily, amend(daily, { value: "changed.md" }));
  invalid(daily, amend(daily, { localTime: "25:00" }));
  invalid(daily, amend(daily, { timeZone: "Bad/Zone" }));
  assert.equal(absenceReschedule(daily, amend(daily, { timeZone: "Asia/Tokyo" }), now), true);
});

test("one-off file, branch and release windows retain the subject and require two future deadlines", () => {
  const activity = ["no_commits", "no_releases"].map((op) =>
    normalizeDefinition({
      name: op,
      source: {
        kind: "github_activity",
        owner: "example",
        repo: "repo",
        ...(op === "no_commits" && { branch: "main" }),
      },
      predicate: { op, at: now + minute, durationMs: 3600000 },
    }),
  );
  for (const prior of [once, ...activity]) {
    const next = amend(prior, { at: now + 1 });
    assert.equal(absenceReschedule(prior, next, now), true);
    assert.equal(absenceReschedule(next, prior, now), true);
    invalid(prior, {
      ...next,
      source: { ...prior.source, [prior === once ? "path" : "repo"]: "other" },
    });
    invalid(prior, amend(next, { unexpected: true }));
    invalid(prior, amend(next, prior === once ? { value: "x.md" } : { durationMs: minute }));
    for (const at of [now, now - 1, now + 0.5]) {
      invalid(prior, amend(next, { at }));
      invalid(amend(next, { at }), prior);
    }
  }
  invalid(...activity);
});

const later = amend(daily, { localTime: "09:01" });
const stamp = "a".repeat(64);
const checkpoint = Object.freeze({
  ...initialDailyFile(daily, now - minute),
  directoryStamp: stamp,
});
const watch = { state: "enabled", definition: daily, checkpoint };
const move = (delta, definition = later) =>
  dailyRescheduleCheckpoint({ ...watch, checkpoint: { ...checkpoint, ...delta } }, definition, now);
function read(cp, at, directoryStamp = stamp, definition = later) {
  return evaluateDailyFile(
    definition,
    cp,
    {
      dueAt: cp.dueAt,
      startedAt: at,
      directoryStamp,
      fileStamp: null,
      modifiedAt: null,
      present: false,
    },
    at,
  );
}

test("same day preserves the last real observation, stamps and positive evidence", () => {
  const cp = move({});
  assert.deepEqual(cp, { ...checkpoint, dueAt: now + 2 * minute });
  const sample = read(cp, now).checkpoint;
  assert.equal(read(read(sample, now + minute).checkpoint, cp.dueAt).outcome, "hit");
  assert.equal(read(cp, now, "b".repeat(64)).checkpoint.coverageGap, true);
  const seen = move({ seen: true, fileStamp: "b".repeat(64), modifiedAt: now - minute });
  assert.equal(read(seen, cp.dueAt).reason, "file_present");
  assert.equal(move({}, { ...later, intervalMs: 10 * minute }).previousIntervalMs, minute);
});

test("a new deadline cannot erase a pause, lost coverage, clock rollback or missed samples", () => {
  assert.equal(
    dailyRescheduleCheckpoint({ ...watch, state: "paused" }, later, now).coverageGap,
    true,
  );
  for (const delta of [
    { coverageGap: true },
    { observedAt: now + 1 },
    { fromAt: now - 2 * minute, observedAt: now - 2 * minute },
  ]) {
    const cp = move(delta);
    assert.equal(cp.coverageGap, true);
    assert.equal(read(cp, cp.dueAt).reason, "coverage_gap");
  }
});

test("new report day or zone starts fresh, preserving uncertainty for the same date", () => {
  const tomorrow = move({ seen: true }, amend(daily, { localTime: "08:59" }));
  assert.equal(tomorrow.dueAt, Date.parse("2027-01-01T08:59:00Z"));
  assert.equal(tomorrow.seen, false);
  assert.equal(tomorrow.directoryStamp, null);
  assert.equal(tomorrow.coverageGap, false);
  const tokyo = amend(daily, { timeZone: "Asia/Tokyo", localTime: "18:00" });
  for (const delta of [{ seen: true }, { coverageGap: true }]) {
    const cp = move(delta, tokyo);
    assert.equal(cp.dueAt, checkpoint.dueAt);
    assert.equal(cp.seen, false);
    assert.equal(cp.coverageGap, true);
    assert.equal(cp.directoryStamp, null);
  }
});

test("a later cutoff after the morning settlement keeps tomorrow's cursor", () => {
  const settled = read(
    { ...checkpoint, observedAt: now },
    checkpoint.dueAt,
    stamp,
    daily,
  ).checkpoint;
  const cp = dailyRescheduleCheckpoint({ ...watch, checkpoint: settled }, later, checkpoint.dueAt);
  assert.equal(cp.dueAt, Date.parse("2027-01-01T09:01:00Z"));
});
