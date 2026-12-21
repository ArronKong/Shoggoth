"use strict";

// The scheduler owns each plan exactly once. This view joins both execution
// shapes without copying payloads, grants or cursors into a second job queue.
const CLOSE = new Set(["completed", "failed", "canceled"]);
const ATTENTION = new Set(["setup", "awaiting_user", "needs_attention", "blocked"]);
const TASK_ACTIONS = new Set([
  "watch_edit",
  "watch_pause",
  "watch_cancel",
  "watch_resume",
  "watch_retry",
  "watch_recheck",
  "view_file",
  "pause",
  "resume",
  "cancel",
  "reschedule",
  "retry",
  "defer",
  "check_now",
  "edit",
  "confirm",
  "reconcile",
  "set_model",
  "continue_analysis",
  "continue_processing",
  "adjust_target",
  "view_report",
]);
const HISTORY_KINDS = new Set([
  "created",
  "updated",
  "paused",
  "resumed",
  "ended",
  "canceled",
  "failed",
  "checked",
  "check_failed",
  "check_interrupted",
  "check_canceled",
  "matched",
  "analyzed",
  "drafted",
  "notified",
  "sent",
  "waiting",
  "attention",
  "step",
]);
const CHANGES = new Set([
  "name",
  "modelSelection",
  "predicate",
  "intervalMs",
  "confirmation",
  "notifyIfInitiallyMatched",
  "stopAfterDelivery",
  "deadlineAt",
  "action",
  "delivery",
  "reviewFirst",
  "reviewInstruction",
  "compareOffers",
  "comparePage",
  "additionalPage",
  "dailyDigest",
  "diagnosticLog",
  "steps",
  "timeZone",
  "onReply",
  "ifNoReply",
  "body",
]);
const DAY = 86_400_000;
const archive = require("./tracking-usage-archive");
const { sameRuntimeModel } = require("./runtime-model-selection");
function installTracking(db, followUps) {
  db.exec(`CREATE TABLE IF NOT EXISTS tracking_history(
    seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL, at INTEGER NOT NULL,
    revision INTEGER NOT NULL, kind TEXT NOT NULL, changes TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS tracking_history_task ON tracking_history(task_id,seq DESC);
    CREATE TABLE IF NOT EXISTS tracking_schedule_changes(
      seq INTEGER PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data) AND length(data)<=512));
    CREATE TRIGGER IF NOT EXISTS tracking_schedule_deleted AFTER DELETE ON tracking_history
      BEGIN DELETE FROM tracking_schedule_changes WHERE seq=OLD.seq; END;
    CREATE INDEX IF NOT EXISTS tracking_review_usage ON review_attempts(watch_id,started_at);
    CREATE TEMP TABLE tracking_resume(task_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tracking_github_quota(
      id INTEGER PRIMARY KEY CHECK(id=1), resume_at INTEGER NOT NULL,
      calls TEXT NOT NULL CHECK(json_valid(calls) AND length(calls)<=2048));
    CREATE TABLE IF NOT EXISTS tracking_read_modes(
      id TEXT PRIMARY KEY, recovery INTEGER NOT NULL CHECK(recovery IN (0,1))) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS tracking_check_deleted AFTER DELETE ON checks
    BEGIN DELETE FROM tracking_read_modes WHERE id=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS tracking_watch_deleted AFTER DELETE ON watches
    BEGIN DELETE FROM tracking_history WHERE task_id=OLD.id; END;
    ${
      followUps
        ? `CREATE TRIGGER IF NOT EXISTS tracking_follow_deleted AFTER DELETE ON follow_ups
    BEGIN DELETE FROM tracking_history WHERE task_id=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS tracking_step_deleted AFTER DELETE ON follow_up_steps
    BEGIN DELETE FROM tracking_read_modes WHERE id=OLD.id; END;
    CREATE TABLE IF NOT EXISTS tracking_user_waits(
      seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL, ended_at INTEGER);
    CREATE INDEX IF NOT EXISTS tracking_wait_time ON tracking_user_waits(task_id,seq DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS tracking_open_wait ON tracking_user_waits(task_id) WHERE ended_at IS NULL;`
        : ""
    }
    CREATE TEMP VIEW tracking_tasks AS
      SELECT id,profile_id,state,state='completed' AS closed,data FROM watches WHERE state!='draft'
      ${followUps ? "UNION ALL SELECT id,profile_id,state,state IN ('completed','canceled','failed'),data FROM follow_ups" : ""}`);
  archive.install(db, followUps);
}

// These markers affect diagnostics only. The writer recreates resume signals
// on startup. A deferred check cannot consume a marker from an earlier epoch.
function markResume(db, row) {
  db.prepare("INSERT OR REPLACE INTO tracking_resume(task_id,epoch) VALUES(?,?)").run(
    row.id,
    row.epoch,
  );
}

function recordRead(db, row, id, retry, manual = false) {
  const pending = manual
    ? null
    : db.prepare("DELETE FROM tracking_resume WHERE task_id=? RETURNING epoch").get(row.id);
  db.prepare("INSERT INTO tracking_read_modes(id,recovery) VALUES(?,?)").run(
    id,
    retry || pending?.epoch === row.epoch ? 1 : 0,
  );
}

function waitingForApproval(row) {
  return (
    !!row?.draft &&
    (row.state === "awaiting_user" ||
      (row.state === "checking" && row.resumeState === "awaiting_user"))
  );
}

function recordWait(db, prev, row, now) {
  if (waitingForApproval(row)) {
    // An automatic recheck or an edit of the same draft does not restart the clock.
    db.prepare("INSERT OR IGNORE INTO tracking_user_waits(task_id,started_at) VALUES(?,?)").run(
      row.id,
      now,
    );
  } else if (waitingForApproval(prev)) {
    db.prepare(
      "UPDATE tracking_user_waits SET ended_at=max(started_at,?) WHERE task_id=? AND ended_at IS NULL",
    ).run(now, row.id);
    db.prepare(`DELETE FROM tracking_user_waits WHERE task_id=? AND (ended_at<? OR seq<=
      (SELECT seq FROM tracking_user_waits WHERE task_id=? ORDER BY seq DESC LIMIT 1 OFFSET 255))`).run(
      row.id,
      now - 30 * DAY,
      row.id,
    );
    archive.prune(db, now, row.id);
  }
}

function readTiming(db, row, since, now) {
  // Only count completed checks with a recorded origin. Neither an old
  // timestamp nor a delayed timer proves that a read was a recovery.
  const source = row.followUp
    ? `SELECT id,started_at,finished_at FROM follow_up_steps
       WHERE follow_id=? AND kind='check' AND outcome NOT IN ('interrupted','canceled','paused') AND started_at>=?`
    : `SELECT id,created_at AS started_at,json_extract(data,'$.finishedAt') AS finished_at FROM checks
       WHERE watch_id=? AND state NOT IN ('reading','interrupted','canceled') AND created_at>=?`;
  const { onlineMs, recoveryMs } = db
    .prepare(`SELECT
      sum(CASE WHEN recovery=0 THEN finished_at-started_at END) AS onlineMs,
      sum(CASE WHEN recovery=1 THEN finished_at-started_at END) AS recoveryMs
    FROM (${source}) JOIN tracking_read_modes USING(id)
    WHERE finished_at BETWEEN started_at AND ?`)
    .get(row.id, since, now);
  const userWaitMs = row.followUp
    ? db
        .prepare(`SELECT
    sum(min(coalesce(ended_at,?),?)-max(started_at,?)) AS ms FROM tracking_user_waits
    WHERE task_id=? AND started_at<=? AND (ended_at>? OR (ended_at IS NULL AND ?))`)
        .get(now, now, since, row.id, now, since, Number(waitingForApproval(row))).ms
    : null;
  return { onlineMs, recoveryMs, userWaitMs };
}
function taskGroup({ state, reason }) {
  if (CLOSE.has(state)) return "history";
  if ((state === "paused" && reason !== "SEND_UNCERTAIN") || reason === "WATCH_BUDGET_EXHAUSTED")
    return "paused";
  if (
    ATTENTION.has(state) ||
    [
      "SEND_UNCERTAIN",
      "WATCH_SOURCE_DENIED",
      "WATCH_DELIVERY_UNAVAILABLE",
      "FOLLOW_UP_DISABLED",
    ].includes(reason)
  )
    return "attention";
  return "active";
}

function compareTasks(a, b) {
  const order = { attention: 0, active: 1, paused: 2, history: 3 };
  const group = taskGroup(a),
    other = taskGroup(b);
  return (
    order[group] - order[other] ||
    (group === "history"
      ? b.updatedAt - a.updatedAt
      : (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) ||
        (a.nextCheckAt ?? Infinity) - (b.nextCheckAt ?? Infinity)) ||
    a.id.localeCompare(b.id)
  );
}

function scheduleTime(row) {
  const rule = row?.followUp ?? row?.definition;
  if (!rule) return null;
  const { predicate } = rule;
  if (predicate?.op === "missing_daily")
    return { localTime: predicate.localTime, timeZone: predicate.timeZone };
  const at = predicate?.at ?? rule.deadlineAt;
  const timeZone = predicate?.timeZone ?? rule.timeZone;
  return Number.isSafeInteger(at) ? { at, ...(timeZone && { timeZone }) } : null;
}

// Only the typed time fields are retained. Never duplicate mail text,
// source identifiers, external data or a user's prompt in the timeline.
function scheduleDelta(prev, row) {
  const before = scheduleTime(prev),
    after = scheduleTime(row);
  if (!before || !after || "at" in before !== "at" in after) return null;
  return before.at === after.at &&
    before.localTime === after.localTime &&
    before.timeZone === after.timeZone
    ? null
    : { before, after };
}
function recordTransition(db, prev, row, now, fields) {
  if (row.followUp) {
    if (row.state === "checking" && row.stepId && prev?.stepId !== row.stepId)
      recordRead(db, row, row.stepId, prev?.failures > 0 || prev?.backlog);
    recordWait(db, prev, row, now);
  }
  if (row.state === "draft" || (prev?.revision === row.revision && prev.state === row.state))
    return;
  let changes = fields;
  if (!changes && prev) {
    const prior = prev.followUp ?? prev.definition;
    const next = row.followUp ?? row.definition;
    changes = Object.keys(next).filter(
      (k) => CHANGES.has(k) && JSON.stringify(prior[k]) !== JSON.stringify(next[k]),
    );
    if (!sameRuntimeModel(prev.modelSelection ?? null, row.modelSelection ?? null))
      changes.push("modelSelection");
    if (prev.sequence && row.sequence && prev.sequence.edits.length !== row.sequence.edits.length)
      changes.push("steps");
    if (prev.draft && row.draft && prev.draft.version !== row.draft.version) changes.push("body");
  }
  changes = [...new Set((changes ?? []).filter((k) => CHANGES.has(k)))];
  let kind;
  if (!prev || prev.state === "draft") kind = "created";
  else if (changes.length) {
    // A later panel edit must not rewrite the receipt shown under a chat turn.
    const fromChat =
      row.target.updateMessageId !== prev.target.updateMessageId ||
      row.sequence?.edits.at(-1) !== prev.sequence?.edits.at(-1);
    kind = fromChat ? "chat_updated" : "updated";
  } else if (prev.state === row.state) return;
  else if (row.reason === "sent") kind = "sent";
  else if (row.reason === "canceled" || row.state === "canceled") kind = "canceled";
  else if (row.state === "failed") kind = "failed";
  else if (CLOSE.has(row.state)) kind = "ended";
  else if (taskGroup(row) === "paused") kind = "paused";
  else if (prev.state === "paused") kind = "resumed";
  else if (row.state === "awaiting_user" && row.draft) kind = "drafted";
  else if (taskGroup(row) === "attention") kind = "attention";
  else return;
  const delta = kind === "updated" || kind === "chat_updated" ? scheduleDelta(prev, row) : null;
  if (delta) {
    const { before, after } = delta;
    // A rescheduled absence rule has the same subject. Label its actual
    // changed fields instead of asking the user to inspect the predicate.
    if (
      !row.followUp &&
      (row.definition.predicate.at != null || row.definition.predicate.op === "missing_daily")
    )
      changes = changes.filter((k) => k !== "predicate");
    if (before.at !== after.at || before.localTime !== after.localTime) changes.push("deadlineAt");
    if (before.timeZone !== after.timeZone) changes.push("timeZone");
  }
  const { lastInsertRowid } = db
    .prepare("INSERT INTO tracking_history(task_id,at,revision,kind,changes) VALUES(?,?,?,?,?)")
    .run(row.id, now, row.revision, kind, [...new Set(changes)].join(","));
  if (delta)
    db.prepare("INSERT INTO tracking_schedule_changes(seq,data) VALUES(?,?)").run(
      lastInsertRowid,
      JSON.stringify(delta),
    );
  db.prepare(`DELETE FROM tracking_history WHERE task_id=? AND seq<=
    (SELECT seq FROM tracking_history WHERE task_id=? ORDER BY seq DESC LIMIT 1 OFFSET 255)`).run(
    row.id,
    row.id,
  );
}

function checkKind(outcome, reason) {
  if (outcome === "hit") return "matched";
  if (outcome === "interrupted") return "check_interrupted";
  if (["canceled", "paused"].includes(outcome)) return "check_canceled";
  if (
    ["error", "failed", "needs_attention"].includes(outcome) ||
    (outcome === "waiting" && reason?.startsWith("WATCH_"))
  )
    return "check_failed";
  return "checked";
}

function trackingDetail(db, row, now) {
  const timeline = db
    .prepare(`SELECT at,CASE WHEN kind='chat_updated' THEN 'updated' ELSE kind END AS kind,changes,d.data
    FROM tracking_history h LEFT JOIN tracking_schedule_changes d ON d.seq=h.seq
    WHERE h.task_id=? ORDER BY h.seq DESC LIMIT 64`)
    .all(row.id)
    .filter((e) => HISTORY_KINDS.has(e.kind))
    .map(({ at, kind, changes, data }) => ({
      at,
      kind,
      ...(data && { scheduleChange: JSON.parse(data) }),
      ...(changes && {
        summary: changes
          .split(",")
          .filter((k) => CHANGES.has(k))
          .join(","),
      }),
    }));
  const since = now - 30 * DAY;
  const attempts = db
    .prepare(`SELECT count(*) AS modelCalls, sum(input_tokens+output_tokens) AS tokens,
    count(input_tokens+output_tokens) AS known FROM review_attempts WHERE watch_id=? AND profile_id=? AND started_at>=?`)
    .get(row.id, row.target.profileId, since);
  let checks;
  if (row.followUp) {
    checks = db
      .prepare(
        "SELECT count(*) AS n FROM follow_up_steps WHERE follow_id=? AND kind='check' AND started_at>=?",
      )
      .get(row.id, since).n;
    const steps = db
      .prepare(`SELECT kind,finished_at AS at,outcome,reason FROM follow_up_steps
      WHERE follow_id=? AND finished_at>=? ORDER BY seq DESC LIMIT 12`)
      .all(row.id, since);
    for (const step of steps) {
      if (step.kind === "check")
        timeline.push({ at: step.at, kind: checkKind(step.outcome, step.reason) });
      if (step.kind === "analysis" && step.outcome === "completed")
        timeline.push({ at: step.at, kind: "analyzed" });
    }
    for (const step of row.sequence?.steps ?? [])
      if (step.completedAt != null) timeline.push({ at: step.completedAt, kind: "step" });
    timeline.push(
      ...db
        .prepare(`SELECT published_at AS at,'notified' AS kind FROM follow_up_outbox
      WHERE follow_id=? AND published_at>=? ORDER BY published_at DESC LIMIT 12`)
        .all(row.id, since)
        .map((e) => ({ ...e })),
    );
  } else {
    checks = db
      .prepare(
        "SELECT coalesce(sum(1+coalesce(json_extract(data,'$.additionalReads'),0)),0) AS n FROM checks WHERE watch_id=? AND created_at>=?",
      )
      .get(row.id, since).n;
    for (const e of db
      .prepare(
        "SELECT data FROM checks WHERE watch_id=? AND created_at>=? ORDER BY seq DESC LIMIT 12",
      )
      .all(row.id, since)) {
      const check = JSON.parse(e.data);
      if (check.finishedAt != null)
        timeline.push({ at: check.finishedAt, kind: checkKind(check.outcome, check.reason) });
    }
    for (const e of db
      .prepare(
        "SELECT data FROM events WHERE watch_id=? AND created_at>=? ORDER BY seq DESC LIMIT 12",
      )
      .all(row.id, since)) {
      const event = JSON.parse(e.data);
      if (event.publishedAt != null) timeline.push({ at: event.publishedAt, kind: "notified" });
      if (event.review?.finishedAt && event.review.mode !== "rule_notify" && event.review.decision)
        timeline.push({ at: event.review.finishedAt, kind: "analyzed" });
    }
  }
  if (!timeline.some((e) => e.kind === "created"))
    timeline.push({ at: row.createdAt, kind: "created" });
  const tokens = attempts.known === attempts.modelCalls ? (attempts.tokens ?? 0) : null;
  const timing = readTiming(db, row, since, now);
  checks += archive.merge(db, row.id, since, now, timing);
  const usage = { checks, modelCalls: attempts.modelCalls, tokens };
  if (Object.values(timing).some((ms) => ms !== null)) usage.timing = timing;
  return { timeline: timeline.sort((a, b) => b.at - a.at).slice(0, 64), usage };
}

function canRecheckActivity(row, now) {
  return (
    row.definition?.source.kind === "github_activity" &&
    row.state === "blocked" &&
    row.binding?.repoId > 0 &&
    row.definition.predicate.at <= now &&
    [
      "WATCH_EVIDENCE_INCOMPLETE",
      "WATCH_TIMEOUT",
      "WATCH_RATE_LIMITED",
      "WATCH_SOURCE_UNAVAILABLE",
      "WATCH_SOURCE_INVALID",
    ].includes(row.reason)
  );
}

function canResumeWatch(row, now) {
  if (!row.binding) return false;
  const { predicate, deadlineAt } = row.definition;
  if (predicate.op === "missing_daily")
    return row.state === "paused" || (row.state === "blocked" && row.reason === "coverage_gap");
  return row.state === "paused" && (predicate.at ?? deadlineAt ?? Infinity) > now;
}

function taskActions(row, item, enabled, now) {
  if (row.state === "completed" && item.retryEventId && enabled) return ["watch_retry"];
  if (CLOSE.has(row.state) || row.state === "executing") return [];
  if (!row.followUp) {
    const actions = ["watch_cancel"];
    if (enabled && item.retryEventId) actions.push("watch_retry");
    if (enabled && canRecheckActivity(row, now)) actions.push("watch_recheck");
    if (row.state !== "finishing") actions.push("watch_edit");
    if (row.state === "enabled") actions.push("watch_pause");
    if (enabled && canResumeWatch(row, now)) actions.push("watch_resume");
    if (
      enabled &&
      row.binding &&
      ["enabled", "paused"].includes(row.state) &&
      ["waiting", "paused"].includes(item.state) &&
      item.reason !== "WATCH_SOURCE_DENIED"
    ) {
      const { source, predicate } = row.definition;
      if (
        !row.definition.additionalPage &&
        ["public_json", "public_html", "feed"].includes(source.kind)
      )
        actions.push("continue_analysis");
      if (["directory", "log_file", "heartbeat_file", "workspace_file"].includes(source.kind))
        actions.push("continue_processing");
      if (source.kind === "product_offer" && ["lt", "lte"].includes(predicate.op))
        actions.push("adjust_target");
    }
    return actions;
  }
  if (row.reason === "SEND_UNCERTAIN") return item.canReconcile ? ["reconcile"] : [];
  const actions = ["cancel"];
  if (!enabled) return actions;
  if (row.state === "paused") actions.push("resume");
  if (row.state === "needs_attention") actions.push("retry");
  if (
    row.state === "waiting" ||
    (!row.sequence &&
      ["checking", "processing", "needs_attention", "awaiting_user"].includes(row.state))
  )
    actions.push("pause");
  if (!row.sequence) {
    if (["waiting", "paused", "needs_attention"].includes(row.state)) actions.push("reschedule");
    if (row.state === "waiting" && !row.reason && item.deadlineAt > now) actions.push("defer");
    if (row.state === "waiting" && row.reason === "deferred") actions.push("defer", "check_now");
    if (row.state === "awaiting_user" && item.draft) actions.push("edit");
    if (item.sendReview && item.sendReview.expiresAt > now) actions.push("confirm");
  }
  return actions;
}

module.exports = {
  installTracking,
  taskGroup,
  compareTasks,
  recordTransition,
  trackingDetail,
  taskActions,
  markResume,
  recordRead,
  canRecheckActivity,
  canResumeWatch,
  TASK_ACTIONS,
  HISTORY_KINDS,
  CHANGES,
};
