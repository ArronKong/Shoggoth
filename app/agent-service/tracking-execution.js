"use strict";

const { digest, fail } = require("./condition-watch-protocol");

// Only share a concurrent public read within a scheduler pass. Never reuse
// an observation from before a task's activation or for a manual refresh.
function publicReadKey(watch) {
  const { definition, target, checkpoint, binding } = watch;
  const { source, predicate, intervalMs } = definition;
  if (
    !["public_json", "public_html", "feed", "product_offer"].includes(source.kind) ||
    source.compareHistory ||
    definition.compareOffers ||
    definition.comparePage
  )
    return null;
  const scope =
    target.kind === "chat" ? [target.profileId, target.sessionKey, target.sessionId] : target;
  return digest([
    scope,
    source,
    binding,
    checkpoint?.pending ? null : (checkpoint?.validator ?? null),
    !!checkpoint?.suspect,
    source.kind === "product_offer" ? [intervalMs, predicate] : null,
  ]);
}

// The physical request belongs to all subscribers. Pausing a consumer
// must not cancel a read still needed by another watch.
function sharedRead() {
  const controller = new AbortController();
  const consumers = new Set();
  let promise;
  return {
    subscribe(signal) {
      const leave = () => {
        signal.removeEventListener("abort", leave);
        consumers.delete(signal);
        if (!consumers.size) controller.abort();
      };
      consumers.add(signal);
      signal.addEventListener("abort", leave, { once: true });
      return leave;
    },
    read(start) {
      promise ??= start(controller.signal);
      return promise;
    },
  };
}

function ruleReceipt(definition, evidence, now) {
  const { source, predicate } = definition;
  let note;
  switch (source.kind) {
    case "github_activity": {
      const time = (at) =>
        new Date(at).toLocaleString("zh-CN", {
          hour12: false,
          timeZone: predicate.timeZone,
          ...(predicate.timeZone && { timeZoneName: "short" }),
        });
      const kind =
        predicate.op === "no_commits" ? "按提交者日期匹配的提交" : "公开发布记录（含预发布）";
      note = `从 ${time(predicate.at - predicate.durationMs)} 到 ${time(predicate.at)}，GitHub 当前公开记录中未查到${kind}。`;
      if (evidence.ref) note += " 已核对分支快照 " + evidence.ref.slice(0, 10) + "。";
      if (evidence.releaseSummary) {
        const { count, latestAt } = evidence.releaseSummary;
        note += count
          ? ` 核对时共有 ${count} 条公开发布记录，最近一次发布于 ${time(latestAt)}。`
          : " 核对时仓库暂无可见的公开发布记录。";
      }
      note += " 此结论不涵盖已删除或改写的记录。";
      break;
    }
    case "heartbeat_file":
      note = evidence.stale ? "心跳文件已超过约定时间未更新。" : "心跳文件已恢复更新。";
      break;
    case "directory":
      if (predicate.op === "missing_daily") {
        const time = new Date(evidence.deadlineAt).toLocaleString("zh-CN", {
          timeZone: predicate.timeZone,
          hourCycle: "h23",
        });
        const status =
          evidence.modifiedAt == null
            ? `未在指定目录发现「${evidence.expectedName}」`
            : `「${evidence.expectedName}」当天没有更新`;
        note = `截至 ${time}（${predicate.timeZone}），${status}。将继续核对下一期。`;
        if (!definition.diagnosticLog) note += "仅凭文件记录无法确定生成失败的原因。";
        break;
      }
      note =
        predicate.op === "missing_at"
          ? `截至 ${new Date(predicate.at).toLocaleString("zh-CN", { hour12: false, timeZone: predicate.timeZone, ...(predicate.timeZone && { timeZoneName: "short" }) })}，指定目录中未发现「${predicate.value}」。`
          : `发现 ${evidence.count} 个符合条件的新文件。`;
      break;
    case "log_file":
      note =
        `新增 ${evidence.count} 行符合条件的日志。` + (evidence.gap ? "部分日志无法核对。" : "");
      break;
    case "feed":
      note = `发现 ${evidence.count} 条符合条件的新内容。`;
      break;
    case "product_offer":
      note = predicate.op === "equals" ? "商品目前有货。" : "商品已达到目标价格。";
      break;
    case "public_html":
    case "public_json": {
      if (evidence.pages) {
        note =
          evidence.pages.length === 2
            ? "两个网页关注的内容均已变化。"
            : evidence.pages[0] === "additional"
              ? "新增网站关注的内容已变化。"
              : "原网站关注的内容已变化。";
        if (evidence.partial) note += "另一页暂时无法核对，将继续检查。";
        break;
      }
      // Do not insert arbitrary remote strings into the assistant's speech.
      const value = typeof evidence.value === "number" ? `当前值为 ${evidence.value}。` : "";
      note =
        (predicate.op === "changed" ? "关注的内容已发生变化。" : "关注的内容已满足条件。") + value;
      break;
    }
    default:
      fail("WATCH_SOURCE_DENIED");
  }
  return {
    mode: "rule_notify",
    decision: "report",
    note,
    attempts: 0,
    model: null,
    usage: null,
    finishedAt: now,
  };
}

// The public repository API is the evidence source. No conclusion follows
// from missed pushes, an early manual refresh, or a preview of the branch.
function evaluateActivity(definition, checkpoint, sample, now) {
  const { at, op, durationMs } = definition.predicate;
  const proof = sample?.activity;
  if (
    !proof ||
    !Number.isSafeInteger(proof.repoId) ||
    proof.repoId <= 0 ||
    proof.repoId !== sample.binding?.repoId ||
    !Number.isSafeInteger(proof.observedAt) ||
    proof.observedAt > now ||
    proof.observedAt < (checkpoint?.observedAt ?? 0) ||
    (op === "no_commits" ? !/^[a-f0-9]{40}$/u.test(proof.ref) : proof.ref !== null)
  )
    fail("WATCH_EVIDENCE_INCOMPLETE");
  const next = { observedAt: proof.observedAt };
  if (proof.observedAt < at)
    return { outcome: "silent", checkpoint: next, reason: "waiting_for_deadline" };
  if (
    !Number.isSafeInteger(proof.count) ||
    proof.count < 0 ||
    (proof.count === 0
      ? proof.lastAt !== null
      : !Number.isSafeInteger(proof.lastAt) || proof.lastAt < at - durationMs || proof.lastAt > at)
  )
    fail("WATCH_EVIDENCE_INCOMPLETE");
  next.baseline = { value: proof.count };
  if (proof.count)
    return { outcome: "silent", reason: "activity_found", terminal: true, checkpoint: next };
  const evidence = { repoId: proof.repoId, ref: proof.ref };
  if (op === "no_releases") {
    const { count, latestAt } = proof.releaseSummary ?? {};
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      (count === 0
        ? latestAt !== null
        : !Number.isSafeInteger(latestAt) ||
          latestAt > proof.observedAt ||
          (latestAt >= at - durationMs && latestAt <= at))
    )
      fail("WATCH_EVIDENCE_INCOMPLETE");
    evidence.releaseSummary = { count, latestAt };
  }
  return { outcome: "hit", reason: "no_activity", checkpoint: next, evidence };
}

// A directory snapshot alone cannot prove that a file was never created
// and removed. Require an unbroken chain back to a pre-activation snapshot.
// Even an unrelated directory change invalidates negative evidence.
function evaluateMissing(definition, checkpoint, sample, now) {
  const at = definition.predicate.at;
  const observedAt = sample.startedAt;
  const before = now < at;
  const seen = sample.present && before;
  const { previousIntervalMs = definition.intervalMs, ...previous } = checkpoint ?? {};
  const gap =
    sample.coverageGap ||
    !checkpoint?.directoryStamp ||
    !sample.directoryStamp ||
    checkpoint.directoryStamp !== sample.directoryStamp ||
    checkpoint.coverageGap ||
    !(checkpoint.fromAt < at && checkpoint.observedAt <= observedAt && observedAt <= now) ||
    now - checkpoint.observedAt >= 2 * previousIntervalMs;
  const next = { ...previous, observedAt: now, coverageGap: Boolean(gap) };
  if (seen) return { checkpoint: next, terminal: true, outcome: "silent", reason: "file_present" };
  if (before || observedAt < at)
    return { checkpoint: next, outcome: "silent", reason: "waiting_for_deadline" };
  if (gap || sample.present !== false)
    return { checkpoint: next, blocked: true, outcome: "error", reason: "coverage_gap" };
  return {
    checkpoint: next,
    outcome: "hit",
    reason: "file_missing",
    evidence: { fromAt: checkpoint.fromAt, deadlineAt: at, verifiedAt: now, present: false },
  };
}

function subscriptionKey({ definition, target, followUp }) {
  const { kind, account, slug, config, mail } = definition.source;
  const body = followUp
    ? followUp.onReply === "analyze" || followUp.ifNoReply !== "remind"
    : (mail?.readBody ?? !!definition.reviewInstruction);
  return digest([target.profileId, kind, account, slug, config ?? {}, body]);
}

// Reuse one evidence gate before generation, after generation and at the
// final approval. A provider status alone cannot authorize an absent reply.
function verifiedAbsence(row, result, now) {
  const { mail, checkedAt } = result;
  const prior = row.source;
  const cursor = (id) => typeof id === "string" && /^[1-9]\d{0,31}$/u.test(id);
  return (
    result.status === "unanswered" &&
    !row.fact &&
    !prior.replyId &&
    !result.reply &&
    !result.reason &&
    Number.isSafeInteger(checkedAt) &&
    checkedAt >= row.followUp.deadlineAt &&
    checkedAt <= now &&
    mail &&
    !mail.replyId &&
    !mail.gap &&
    !mail.progress &&
    !mail.pending &&
    !mail.needsAnchor &&
    !mail.pageExpired &&
    cursor(prior.historyId) &&
    cursor(mail.historyId) &&
    BigInt(mail.historyId) >= BigInt(prior.historyId) &&
    mail.scope === row.binding?.scope &&
    [
      "scope",
      "envelope",
      "threadId",
      "messageId",
      "email",
      "recipient",
      "reference",
      "sentAt",
    ].every((key) => mail[key] != null && mail[key] === prior[key])
  );
}

const transient = new Set([
  "WATCH_TIMEOUT",
  "WATCH_SOURCE_UNAVAILABLE",
  "WATCH_RATE_LIMITED",
  "WATCH_UNAVAILABLE",
]);
const temporaryFailure = (code) => transient.has(code);

// Retain only an unsent, sealed draft for the same mailbox and epoch. No
// interrupted model request or ambiguous submission may enter this path.
function retryableDraft(row) {
  return (
    row.state === "needs_attention" &&
    temporaryFailure(row.reason) &&
    !!row.draft &&
    !!row.binding &&
    !row.action &&
    !row.fact &&
    !row.source?.replyId &&
    !row.restored
  );
}

module.exports = {
  temporaryFailure,
  retryableDraft,
  verifiedAbsence,
  subscriptionKey,
  publicReadKey,
  sharedRead,
  ruleReceipt,
  evaluateMissing,
  evaluateActivity,
};
