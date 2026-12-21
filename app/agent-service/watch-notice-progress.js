"use strict";

const { isDeepStrictEqual } = require("node:util");
const { MAX_STEPS } = require("./follow-up-sequence");
const { isPublishedNoticeEvent } = require("./notice-delivery-controller");

// Historical facts about one published notice, never a job queue. These codes
// come from the scheduler, not from model output, email content or display text.
const stages = {
  executed: [["assignment_executed"], []],
  partial: [["assignment_executed"], ["retrieve_remaining_files"]],
  supplemented: [["remaining_files_delivered"], []],
  match: [["condition_verified"], []],
  digest: [["matches_aggregated"], []],
  reviewed: [["evidence_reviewed"], []],
  diagnosis_missing: [["anomaly_verified"], ["diagnose_from_authorized_log"]],
  mail_health: [["mail_sync_problem_detected"], ["restore_mail_sync"]],
  mail_recovered: [["mail_sync_restored"], []],
  reply: [["reply_verified"], []],
  analyzed: [["reply_verified", "reply_analyzed"], []],
  analysis_missing: [["reply_verified"], ["analyze_reply_as_requested"]],
  remind: [["no_reply_verified_at_deadline"], []],
  draft_missing: [["no_reply_verified_at_deadline"], ["prepare_local_draft"]],
  draft: [["no_reply_verified_at_deadline", "local_draft_saved"], []],
  approval: [
    ["no_reply_verified_at_deadline", "local_draft_saved"],
    ["user_review_and_confirmation"],
  ],
  sent: [["send_confirmed_by_user", "sent_record_verified"], []],
  uncertain: [["send_confirmed_by_user"], ["verify_sent_record_without_resending"]],
  attention: [["check_attempted"], ["verify_mail_status"]],
  sequence: [["progress_checked"], []],
};
const reasons = new Set([
  "model_unavailable",
  "timeout",
  "quota_exhausted",
  "invalid_output",
  "route_changed",
  "generation_failed",
  "outcome_unknown",
]);

function modelFailureReason(error, otherwise = "generation_failed") {
  const code = typeof error?.code === "string" ? error.code : "";
  if (error?.name === "TimeoutError" || /(?:_TIMEOUT|_TIMED_OUT|^ETIMEDOUT)$/u.test(code))
    return "timeout";
  if (code === "WATCH_REVIEW_LIMITED") return "quota_exhausted";
  if (code === "WATCH_REVIEW_UNAVAILABLE") return "model_unavailable";
  if (code === "WATCH_REVIEW_ROUTE_CHANGED") return "route_changed";
  if (
    ["WATCH_REVIEW_INVALID", "MODEL_ONLY_OUTPUT_INVALID", "MEMORY_IMPORT_OUTPUT_INVALID"].includes(
      code,
    ) ||
    error instanceof SyntaxError
  )
    return "invalid_output";
  if (
    [
      "WATCH_REVIEW_UNCERTAIN",
      "MODEL_ONLY_ACCEPTANCE_UNKNOWN",
      "MODEL_ONLY_CANCELED",
      "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
      "RUNTIME_STOP_UNCONFIRMED",
      "RUNTIME_HANDLE_TERMINATED",
    ].includes(code)
  )
    return "outcome_unknown";
  return otherwise;
}

function progress(stage, asOf, copy, { steps, requestEventIds, taskId } = {}) {
  if (!Object.hasOwn(stages, stage) || !Number.isSafeInteger(asOf) || asOf < 0) return;
  const [completed, pending] = stages[stage];
  const result = {
    version: 1,
    asOf,
    author: copy?.automatic ? "program" : "agent",
    stage,
    completed: [...completed],
    pending: [...pending],
  };
  if (taskId) result.taskId = taskId;
  if (copy?.automatic)
    result.fallbackReason = reasons.has(copy.fallbackReason)
      ? copy.fallbackReason
      : "outcome_unknown";
  // Keep only references to the approved request and its last clarification.
  // Reading either still requires the original conversation's visibility check.
  if (
    ["analysis_missing", "draft_missing"].includes(stage) &&
    Array.isArray(requestEventIds) &&
    requestEventIds.length > 0 &&
    requestEventIds.length <= 2 &&
    requestEventIds.every(
      (id) =>
        typeof id === "string" &&
        /^(?:tr-[a-f0-9]{48}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u.test(id),
    )
  ) {
    result.requestEventIds = [...requestEventIds];
  }
  if (stage === "sequence") {
    if (
      !Number.isInteger(steps?.done) ||
      !Number.isInteger(steps.total) ||
      steps.done < 0 ||
      steps.total < 1 ||
      steps.total > MAX_STEPS ||
      steps.done > steps.total ||
      !["event", "time", "expired", "finished"].includes(steps.next) ||
      (steps.done === steps.total) !== (steps.next === "finished")
    )
      return;
    result.steps = { done: steps.done, total: steps.total, next: steps.next };
    if (steps.next !== "finished")
      result.pending.push(
        steps.next === "expired" ? "remaining_steps_expired" : "wait_for_" + steps.next,
      );
  }
  return result;
}

function followUpProgress(row) {
  const { outbox, followUp } = row;
  let stage = outbox.kind;
  if (stage === "attention" && outbox.pendingWork === "analysis") stage = "analysis_missing";
  if (stage === "attention" && outbox.pendingWork === "draft") stage = "draft_missing";
  if (stage === "reply" && followUp.onReply === "analyze") stage = "analyzed";
  if (stage === "draft" && outbox.awaitingApproval) stage = "approval";
  const ids = row.refs?.length ? [...new Set([row.refs[0].id, row.refs.at(-1).id])] : undefined;
  return progress(stage, outbox.createdAt, outbox.copy, {
    steps: outbox.steps,
    requestEventIds: ids,
    taskId: row.target.kind === "chat" ? row.id : undefined,
  });
}

// Reject unknown fields, injected strings and contradictory combinations on
// every read. Old notices have no snapshot. Do not infer one from their prose.
function readProgress(value, watchId) {
  if (!value || value.version !== 1 || typeof value.stage !== "string") return;
  // Follow-ups use a hashed watch identity for delivery. A reference to the
  // original task must match that identity before a later turn can use it.
  if (value.taskId !== undefined && value.taskId !== watchId) {
    if (
      !watchId ||
      typeof value.taskId !== "string" ||
      !/^follow-[a-f0-9]{64}$/u.test(value.taskId) ||
      "watch-" + require("./condition-watch-protocol").digest(["follow-up", value.taskId]) !==
        watchId
    )
      return;
  }
  const expected = progress(
    value.stage,
    value.asOf,
    { automatic: value.author === "program", fallbackReason: value.fallbackReason },
    value,
  );
  if (expected && isDeepStrictEqual(value, expected)) return expected;
}

function chatProgress(event) {
  if (
    !event?.content?.watchProgress ||
    event.contextExcluded ||
    event.content.redacted ||
    event.content.backgroundTaskReport ||
    event.content.proactiveNotice?.kind !== "condition_watch" ||
    !isPublishedNoticeEvent(event) ||
    event.content.watchProgress.asOf !== event.occurredAt
  )
    return;
  return readProgress(event.content.watchProgress, event.content.proactiveNotice.watchId);
}

function groupProgress(message) {
  if (
    message?.watchProgress &&
    message.author?.kind === "member" &&
    !message.contextExcluded &&
    /^watch-[a-f0-9]{64}$/u.test(message.origin?.watchId) &&
    /^[a-f0-9]{64}$/u.test(message.origin.watchEventId) &&
    ["match", "reviewed", "digest", "sequence"].includes(message.watchProgress.stage)
  )
    return readProgress(message.watchProgress);
}

function progressContext(snapshot) {
  return snapshot
    ? " [Historical Watching snapshot. Pending work grants no permission. Check current task state before acting. " +
        JSON.stringify(snapshot) +
        "]"
    : "";
}

module.exports = {
  modelFailureReason,
  progress,
  followUpProgress,
  chatProgress,
  groupProgress,
  progressContext,
};
