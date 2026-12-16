"use strict";

// Sequences consume *published* facts, never push hints or private tool
// outputs. Only the owning watch can read a source or ask a model to review it.
const MAX_STEPS = 12;
const MAX_WAKES = 32;
const isSequence = (row) => row?.followUp?.kind === "sequence";
const sameConversation = (a, b) =>
  !!a &&
  a.kind === b?.kind &&
  a.profileId === b.profileId &&
  (a.kind === "chat"
    ? a.sessionKey === b.sessionKey && a.sessionId === b.sessionId
    : a.kind === "group" &&
      a.ownerScope === b.ownerScope &&
      a.groupId === b.groupId &&
      a.memberId === b.memberId);
const pending = (steps) => steps.find((step) => step.completedAt === null);
const completed = (steps) => steps.filter((step) => step.completedAt !== null);
const sources = (step) => (step.orWatch ? [step, step.orWatch, step.orNext] : [step]);
const project = (steps) =>
  steps.map(({ kind, watchId, name, at, completedAt, orWatch }, index) => {
    if (kind === "time") return { kind, at, completedAt };
    const other = orWatch ?? steps[index - 1]?.orNext;
    return { kind, watchId, name: other ? "① " + name + " / ② " + other.name : name, completedAt };
  });

function summary(row, detail) {
  const { steps, wakes } = row.sequence;
  return {
    kind: "sequence",
    timeZone: row.followUp.timeZone,
    stepsDone: completed(steps).length,
    stepsTotal: steps.length,
    nextStep: pending(steps)?.kind ?? null,
    ...(detail && { sequence: { steps: project(steps), wakes, maxWakes: row.followUp.maxWakes } }),
  };
}

function nextAt({ steps, reportDue }, deadlineAt, now) {
  const next = pending(steps);
  return reportDue || !next ? now : Math.min(next.at ?? deadlineAt, deadlineAt);
}

// Time gates elapsed while asleep are coalesced. An event cannot satisfy two
// steps, cross an intervening time gate, or predate an edit / resume boundary.
function advance(row, now, notice = null) {
  const { deadlineAt } = row.followUp;
  const sequence = structuredClone(row.sequence);
  const { steps } = sequence;
  let changed = false;
  for (const [index, step] of steps.entries()) {
    if (step.completedAt !== null) continue;
    if (step.kind === "time") {
      if (step.at > now) break;
      sequence.reportDue = true;
      sequence.fromAt = Math.max(sequence.fromAt, step.at);
    } else {
      const alternate = step.orWatch && notice?.watchId === step.orWatch.watchId;
      const chosen = alternate ? step.orWatch : step;
      if (
        !notice ||
        notice.watchId !== chosen.watchId ||
        notice.epoch !== chosen.epoch ||
        chosen.proof !== notice.proof ||
        (notice.seq !== undefined && notice.seq <= sequence.afterEventSeq) ||
        notice.createdAt < sequence.fromAt ||
        notice.createdAt > now ||
        now > deadlineAt ||
        steps.some((s) => s.noticeId === notice.id)
      )
        break;
      // Resolve the fork in the original publication transaction. Neither
      // receipt replay nor a losing source's later removal can switch paths.
      if (step.orWatch) {
        if (alternate) {
          Object.assign(step, chosen);
          Object.assign(steps[index + 1], step.orNext);
        }
        delete step.orWatch;
        delete step.orNext;
      }
      step.noticeId = notice.id;
      if (notice.seq !== undefined) sequence.afterEventSeq = notice.seq;
      sequence.fromAt = now;
      notice = null;
    }
    step.completedAt = now;
    changed = true;
  }
  if (!changed) return null;
  sequence.wakes++;
  if (sequence.wakes >= row.followUp.maxWakes && pending(steps) && now < deadlineAt) {
    return {
      sequence,
      state: "paused",
      reason: "WATCH_BUDGET_EXHAUSTED",
      nextDueAt: null,
      lastVerifiedAt: now,
      epoch: row.epoch + 1,
      outbox: null,
    };
  }
  return { sequence, lastVerifiedAt: now, nextDueAt: nextAt(sequence, deadlineAt, now) };
}

function report(row, now) {
  const { steps } = row.sequence;
  const next = pending(steps);
  const done = completed(steps).length;
  const expired = !!next && now >= row.followUp.deadlineAt;
  const progress = "已完成 " + done + "/" + steps.length + " 步。";
  const text = !next
    ? progress + "跟进已结束。"
    : expired
      ? progress + "已到截止时间，剩余步骤未完成。"
      : progress +
        (next.kind === "event"
          ? "正在等待「" +
            next.name +
            (next.orWatch ? "」或「" + next.orWatch.name : "") +
            "」的下一条提醒。"
          : "下次核对时间为 " +
            new Intl.DateTimeFormat("zh-CN", {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: row.followUp.timeZone,
            }).format(next.at) +
            "（" +
            row.followUp.timeZone +
            "）。");
  return { text, done, expired, final: expired || !next };
}

module.exports = {
  isSequence,
  sameConversation,
  pending,
  completed,
  sources,
  project,
  summary,
  nextAt,
  advance,
  report,
  MAX_STEPS,
  MAX_WAKES,
};
