"use strict";

const { fail, fields, validText } = require("./condition-watch-protocol");
const { normalizeDailyDigest, dailyCutoff } = require("./tracking-plan-digest");

function normalizeDailyFile(predicate) {
  if (
    !fields(predicate, ["op", "value", "localTime", "timeZone"]) ||
    predicate.op !== "missing_daily"
  )
    fail();
  const { op, value, localTime, timeZone } = predicate;
  if (
    !validText(value, 255) ||
    value !== value.trim() ||
    /^[.]|[/\\:{}]/u.test(value.replace("{date}", "date")) ||
    Buffer.byteLength(value.replace("{date}", "2000-01-01")) > 255
  )
    fail();
  normalizeDailyDigest({ at: localTime, timeZone });
  return { op, value, localTime, timeZone };
}

// Locate the exact literal inside the quoted span but test both boundaries
// in the full user message. A slash is allowed only in the combined path.
function dailyFileQuoted({ source, predicate }, excerpts) {
  let daily = false,
    folder = false,
    file = false;
  for (const { text, quote, start = text.indexOf(quote) } of excerpts) {
    if (!quote || !Number.isSafeInteger(start) || start < 0 || !text.startsWith(quote, start))
      return false;
    if (
      /不要|不用|别(?:再|每|检查|核对)|禁止|取消|停止|举例|例如|示例|\b(?:never|avoid|stop|cancel|example|don['’]t|do not check)\b/iu.test(
        text,
      )
    )
      return false;
    const covered = (match) =>
      match.index >= start && match.index + match[0].length <= start + quote.length;
    const literal = (name) => {
      for (
        let at = text.indexOf(name, start);
        at >= 0 && at + name.length <= start + quote.length;
        at = text.indexOf(name, at + 1)
      ) {
        const left = text.slice(0, at),
          right = text.slice(at + name.length);
        if (
          /(?:^|[\s，。、；：！？「『“‘（【,;:!?"'(\[\x60]|检查|核对|查看|关注|监控|跟进|盯|看|的|在|里|下|中)$/u.test(
            left,
          ) &&
          /^(?:$|[\s，。、；：！？」』”’）】,;:!?"')\]\x60]|\.(?:\s|$)|目录|文件夹|里|下|中|的|未|没|不|是否|若|如|还|有|缺|就|则)/u.test(
            right,
          )
        )
          return true;
      }
      return false;
    };
    // A filename such as daily.md is not a recurrence instruction.
    const frequency = /每天|每日|每一天|\b(?:daily|every day)\b/giu;
    let prose = text;
    for (const name of [predicate.value, source.path]) {
      if (name.match(frequency)) prose = prose.replaceAll(name, " ".repeat(name.length));
    }
    daily ||= Array.from(prose.matchAll(frequency)).some(covered);
    if (literal(source.path + "/" + predicate.value)) folder = file = true;
    folder ||=
      literal(source.path) ||
      (source.path === "." &&
        Array.from(
          text.matchAll(/工作区根目录|工作目录根目录|当前目录|项目根目录|\bworkspace root\b/giu),
        ).some(covered));
    file ||= literal(predicate.value);
  }
  return daily && folder && file;
}

function localDate(timeZone, at) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function dailyFileName(predicate, dueAt) {
  return predicate.value.replace("{date}", localDate(predicate.timeZone, dueAt));
}

function initialDailyFile({ predicate }, now) {
  const dueAt = dailyCutoff({ at: predicate.localTime, timeZone: predicate.timeZone }, now);
  return {
    dueAt,
    fromAt: now,
    observedAt: now,
    coverageGap: false,
    seen: false,
    directoryStamp: null,
    fileStamp: null,
    modifiedAt: null,
  };
}

function validStamp(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function evaluateDailyFile(definition, checkpoint, sample, now) {
  const { predicate, intervalMs } = definition;
  const { dueAt, fromAt, observedAt } = checkpoint;
  const blocked = () => ({
    checkpoint: { ...checkpoint, coverageGap: true },
    blocked: true,
    outcome: "error",
    reason: "coverage_gap",
  });
  if (
    !sample ||
    sample.dueAt !== dueAt ||
    ![dueAt, fromAt, observedAt, sample.startedAt, now].every(Number.isSafeInteger) ||
    !(
      fromAt < dueAt &&
      fromAt <= observedAt &&
      observedAt <= sample.startedAt &&
      sample.startedAt <= now
    ) ||
    !validStamp(sample.directoryStamp) ||
    !(sample.present === true
      ? validStamp(sample.fileStamp) &&
        Number.isSafeInteger(sample.modifiedAt) &&
        sample.modifiedAt <= now
      : sample.present === false && sample.fileStamp === null && sample.modifiedAt === null)
  )
    return blocked();

  // A dated filename identifies its report day. A reused filename also needs
  // a write on that local day. Remember a positive observation across deletion.
  const seen =
    checkpoint.seen ||
    (sample.present &&
      sample.modifiedAt <= dueAt &&
      (predicate.value.includes("{date}") ||
        localDate(predicate.timeZone, sample.modifiedAt) === localDate(predicate.timeZone, dueAt)));
  const first = checkpoint.directoryStamp === null;
  const { previousIntervalMs = intervalMs, ...current } = checkpoint;
  const missed = (duration, interval) => duration >= 2 * interval || duration >= 86400000;
  const gap =
    checkpoint.coverageGap !== false ||
    sample.coverageGap === true ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs <= 0 ||
    missed(now - observedAt, previousIntervalMs) ||
    (first
      ? now >= dueAt
      : checkpoint.directoryStamp !== sample.directoryStamp ||
        checkpoint.fileStamp !== sample.fileStamp ||
        checkpoint.modifiedAt !== sample.modifiedAt);
  if (sample.startedAt < dueAt) {
    return {
      outcome: "silent",
      reason: "waiting_for_deadline",
      checkpoint: {
        ...current,
        observedAt: now,
        seen,
        coverageGap: gap,
        directoryStamp: sample.directoryStamp,
        fileStamp: sample.fileStamp,
        modifiedAt: sample.modifiedAt,
      },
    };
  }

  // Never roll through multiple missed deadlines, even with a positive
  // observation for the first day. Recovery must explicitly re-anchor.
  if (!seen && gap) return blocked();
  const next = initialDailyFile(definition, dueAt);
  if (next.dueAt <= now) return blocked();
  next.observedAt = now;
  next.coverageGap = missed(now - dueAt, intervalMs);
  if (seen) return { checkpoint: next, outcome: "silent", reason: "file_present" };
  return {
    checkpoint: next,
    outcome: "hit",
    reason: "file_missing",
    evidence: {
      fromAt,
      deadlineAt: dueAt,
      verifiedAt: now,
      present: false,
      expectedName: dailyFileName(predicate, dueAt),
      modifiedAt: sample.modifiedAt,
    },
  };
}

module.exports = {
  normalizeDailyFile,
  dailyFileQuoted,
  initialDailyFile,
  dailyFileName,
  evaluateDailyFile,
};
