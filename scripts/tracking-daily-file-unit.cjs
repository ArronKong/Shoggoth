"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeDailyFile,
  dailyFileQuoted,
  initialDailyFile,
  dailyFileName,
  evaluateDailyFile,
} = require("../app/agent-service/tracking-daily-file");

const predicate = {
  op: "missing_daily",
  value: "日报-{date}.md",
  localTime: "09:00",
  timeZone: "Asia/Shanghai",
};
const daily = { intervalMs: 60000, predicate };
const fixed = { ...daily, predicate: { ...predicate, value: "日报.md" } };
const due = Date.parse("2026-12-13T01:00:00Z");
const start = due - 60000;
const file = (modifiedAt) => ({ present: true, modifiedAt, fileStamp: "b".repeat(64) });
function check(definition, checkpoint, now, change = {}) {
  return evaluateDailyFile(
    definition,
    checkpoint,
    {
      dueAt: checkpoint.dueAt,
      startedAt: now,
      directoryStamp: "a".repeat(64),
      present: false,
      fileStamp: null,
      modifiedAt: null,
      ...change,
    },
    now,
  );
}
function baseline(definition, sample) {
  return check(definition, initialDailyFile(definition, start), start, sample).checkpoint;
}
function blocked(result) {
  assert.equal(result.outcome, "error");
  assert.equal(result.reason, "coverage_gap");
  assert.equal(result.blocked, true);
  assert.equal(result.evidence, undefined);
  assert.equal(result.checkpoint.dueAt, due);
}

test("exact basename with at most one date token and a valid local schedule", () => {
  for (const value of ["{date}.md", predicate.value, fixed.predicate.value]) {
    assert.deepEqual(normalizeDailyFile({ ...predicate, value }), { ...predicate, value });
  }
  for (const change of [
    { unexpected: true },
    { op: "missing_at" },
    { localTime: "24:00" },
    { localTime: "9:00" },
    { timeZone: "Bad/Zone" },
    ...[
      ".env",
      "../x",
      "a\\b",
      "x:y",
      "{day}",
      "{date}{date}",
      "a ",
      "x".repeat(246) + "{date}",
    ].map((value) => ({ value })),
  ]) {
    assert.throws(() => normalizeDailyFile({ ...predicate, ...change }), { code: "WATCH_INVALID" });
  }
});

test("missing once per cutoff, even if a read straddles the deadline", () => {
  const prior = baseline(daily);
  const crossing = check(daily, prior, due + 1, { startedAt: due - 1 });
  assert.equal(crossing.reason, "waiting_for_deadline");
  const result = check(daily, crossing.checkpoint, due + 2);
  assert.equal(result.outcome, "hit");
  assert.equal(result.reason, "file_missing");
  assert.deepEqual(result.evidence, {
    fromAt: start,
    deadlineAt: due,
    verifiedAt: due + 2,
    present: false,
    expectedName: "日报-2026-12-13.md",
    modifiedAt: null,
  });
  assert.equal(result.checkpoint.dueAt, due + 86400000);
  assert.equal(result.checkpoint.directoryStamp, null);
  assert.equal(check(daily, result.checkpoint, due + 1).reason, "coverage_gap");
  assert.equal(check(daily, result.checkpoint, due + 3).reason, "waiting_for_deadline");
});

test("local midnight, date rollover and a stale fixed name", () => {
  const midnight = Date.parse("2026-12-31T16:00:00Z");
  const rule = { ...daily, predicate: { ...predicate, localTime: "00:00" } };
  const checkpoint = initialDailyFile(rule, midnight - 1000);
  assert.equal(checkpoint.dueAt, midnight);
  assert.equal(dailyFileName(rule.predicate, midnight), "日报-2027-01-01.md");
  const old = file(due - 9 * 3600000 - 1);
  const result = check(fixed, baseline(fixed, old), due, old);
  assert.equal(result.reason, "file_missing");
  assert.equal(result.evidence.modifiedAt, old.modifiedAt);
  assert.equal(check(fixed, baseline(fixed), due, file(old.modifiedAt + 1)).reason, "file_present");
});

test("an on-time observation survives deletion or a late overwrite", () => {
  for (const change of [{}, file(due + 1)]) {
    const result = check(fixed, baseline(fixed, file(start)), due + 1, change);
    assert.equal(result.reason, "file_present");
    assert.equal(result.checkpoint.seen, false);
    assert.equal(result.checkpoint.coverageGap, false);
    assert.equal(result.checkpoint.dueAt, due + 86400000);
  }
});

test("invalid reads, missed coverage, replaced files and offline windows cannot prove absence", () => {
  const prior = baseline(daily);
  for (const change of [
    { startedAt: start - 1 },
    { startedAt: due + 1 },
    { dueAt: due - 1 },
    { present: null },
    { directoryStamp: null },
    { directoryStamp: "c".repeat(64) },
    { fileStamp: "a".repeat(64) },
    file(due + 1),
  ]) {
    blocked(check(daily, prior, due, change));
  }
  blocked(check(daily, initialDailyFile(daily, start), due));
  blocked(check(daily, { ...prior, coverageGap: true }, due));
  blocked(check(daily, prior, due + 60001));
  blocked(check(daily, prior, due + 86400000, file(start)));
  const old = file(start - 86400000);
  blocked(check(fixed, baseline(fixed, old), due, { ...old, fileStamp: "c".repeat(64) }));
  blocked(check(fixed, baseline(fixed, old), due + 1, file(due + 1)));
  const changed = check(daily, prior, start + 1, { directoryStamp: "c".repeat(64) });
  blocked(check(daily, changed.checkpoint, due));
});

test("spring gap shifts with the scheduler and the repeated fall hour only runs once", () => {
  const cutoff = (localTime, iso) =>
    initialDailyFile(
      { predicate: { ...predicate, timeZone: "America/New_York", localTime } },
      Date.parse(iso),
    ).dueAt;
  assert.equal(cutoff("02:30", "2026-03-08T05:00Z"), Date.parse("2026-03-08T07:30Z"));
  assert.equal(cutoff("01:30", "2026-11-01T05:29Z"), Date.parse("2026-11-01T05:30Z"));
  assert.equal(cutoff("01:30", "2026-11-01T05:30Z"), Date.parse("2026-11-02T06:30Z"));
});

test("authorization uses full user message boundaries and original daily intent", () => {
  const quoted = (text, quote = text, path = "reports", value = predicate.value) =>
    dailyFileQuoted({ source: { path }, predicate: { ...predicate, value } }, [{ text, quote }]);
  assert.ok(quoted("每天检查「reports/日报-{date}.md」，没生成就提醒。"));
  assert.ok(quoted("每日检查我的 文件夹里的日报-{date}.md是否生成", undefined, "我的 文件夹"));
  assert.ok(
    quoted(
      "Check the workspace root for 'daily report.md' every day.",
      undefined,
      ".",
      "daily report.md",
    ),
  );
  assert.ok(quoted("每天核对 ./日报-{date}.md", undefined, "."));
  assert.ok(
    dailyFileQuoted(
      { source: { path: "reports" }, predicate },
      ["每天检查 reports 目录", "文件是「日报-{date}.md」"].map((text) => ({
        text,
        quote: text,
        start: 0,
      })),
    ),
  );
  assert.ok(!quoted("每天检查 reports 里的 日报-{date}.md", undefined, "."));
  assert.ok(!quoted("每天检查 reports/日报-{date}.md.bak", "每天检查 reports/日报-{date}.md"));
  assert.ok(!quoted("不要每天检查 reports/日报-{date}.md", "每天检查 reports/日报-{date}.md"));
  assert.ok(!quoted("Check reports/daily.md", undefined, "reports", "daily.md"));
  for (const text of [
    "每天检查 reports-old 的 日报-{date}.md",
    "每天检查 reports 里的 总日报-{date}.md",
    "每天检查 other/reports/日报-{date}.md",
    "每天检查 reports/other/日报-{date}.md",
    "检查 reports/日报-{date}.md",
  ]) {
    assert.ok(!quoted(text), text);
  }
});

test("scheduler gap and exact missed intervals block a negative finding", () => {
  const prior = baseline(daily);
  blocked(check(daily, prior, due, { coverageGap: true }));
  blocked(check(daily, prior, due + daily.intervalMs));
  const next = check(daily, { ...prior, previousIntervalMs: 3600000 }, start + 50000);
  assert.equal(next.checkpoint.coverageGap, false);
  assert.ok(!Object.hasOwn(next.checkpoint, "previousIntervalMs"));
  blocked(
    check(
      { ...daily, intervalMs: 3600000 },
      { ...prior, previousIntervalMs: daily.intervalMs },
      due + daily.intervalMs,
    ),
  );
});
