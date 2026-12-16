"use strict";

const { digest, fail, fields } = require("./condition-watch-protocol");
const { dailyFileName, initialDailyFile, normalizeDailyFile } = require("./tracking-daily-file");

function absence({ source, predicate }) {
  return (
    source.kind === "github_activity" ||
    ["missing_at", "missing_daily", "no_commits", "no_releases"].includes(predicate.op)
  );
}

// Both definitions have passed normalizeDefinition. Restrict the delta as well:
// a change of subject or observation window requires a separate tracking plan.
function absenceReschedule(prior, definition, now) {
  const old = prior.predicate,
    next = definition.predicate;
  if (digest(old) === digest(next) || (!absence(prior) && !absence(definition))) return false;
  if (
    digest(prior.source) !== digest(definition.source) ||
    old.op !== next.op ||
    !Number.isSafeInteger(now)
  )
    fail();
  if (next.op === "missing_daily") {
    if (
      definition.source.kind !== "directory" ||
      normalizeDailyFile(old).value !== normalizeDailyFile(next).value
    )
      fail();
    return true;
  }
  const file = next.op === "missing_at";
  const key = file ? "value" : "durationMs";
  if (
    file
      ? definition.source.kind !== "directory"
      : definition.source.kind !== "github_activity" ||
        !["no_commits", "no_releases"].includes(next.op)
  )
    fail();
  if (old.timeZone && !next.timeZone) fail();
  if (
    old[key] !== next[key] ||
    ![old, next].every(
      (p) => fields(p, ["op", key, "at"], ["timeZone"]) && Number.isSafeInteger(p.at) && p.at > now,
    )
  )
    fail();
  return true;
}

const reportDay = (predicate, dueAt) => dailyFileName({ ...predicate, value: "{date}" }, dueAt);

function dailyRescheduleCheckpoint(watch, definition, now) {
  const { checkpoint: old, definition: prior } = watch;
  const next = initialDailyFile(definition, now);
  if (!old || !Number.isSafeInteger(old.dueAt) || !Number.isFinite(new Date(old.dueAt).getTime()))
    fail();
  const sameZone = prior.predicate.timeZone === definition.predicate.timeZone;
  const oldDay = reportDay(prior.predicate, old.dueAt);
  let day = reportDay(definition.predicate, next.dueAt);
  // A completed morning cutoff already advanced the cursor to tomorrow.
  // Moving it to the afternoon must not reopen today's report.
  if (sameZone && day < oldDay) {
    next.dueAt = initialDailyFile(definition, next.dueAt).dueAt;
    day = reportDay(definition.predicate, next.dueAt);
    if (day < oldDay) fail();
  }
  const previousIntervalMs = old.previousIntervalMs ?? prior.intervalMs;
  const invalidClock =
    !Number.isSafeInteger(old.fromAt) ||
    !Number.isSafeInteger(old.observedAt) ||
    old.fromAt > old.observedAt ||
    old.observedAt > now ||
    old.fromAt >= old.dueAt;
  const gap =
    invalidClock ||
    watch.state === "paused" ||
    old.coverageGap !== false ||
    now - old.observedAt >= 2 * previousIntervalMs;
  if (!sameZone || day !== oldDay) {
    // A positive sighting in another zone cannot prove timely delivery here.
    // Its disappearance cannot prove absence either.
    next.coverageGap = invalidClock || (day === oldDay && (gap || old.seen === true));
    return next;
  }
  if (invalidClock) return { ...next, coverageGap: true };
  // Keep stamps through the first read at the new cadence to detect a
  // temporary write or deletion between the last read and this amendment.
  return {
    ...old,
    dueAt: next.dueAt,
    coverageGap: gap,
    ...(previousIntervalMs !== definition.intervalMs && { previousIntervalMs }),
  };
}

module.exports = { absenceReschedule, dailyRescheduleCheckpoint };
