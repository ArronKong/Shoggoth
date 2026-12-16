"use strict";

const { fail, fields, validText } = require("./condition-watch-protocol");
const { computeNextOccurrence } = require("./native-cron-store");

function normalizeDailyDigest(input) {
  if (
    !fields(input, ["at", "timeZone"]) ||
    !validText(input.at, 5) ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(input.at) ||
    !validText(input.timeZone, 80) ||
    !/^[A-Za-z][\w/+-]*$/u.test(input.timeZone)
  )
    fail();
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone });
  } catch {
    fail();
  }
  return { at: input.at, timeZone: input.timeZone };
}

// The fixed cron parser advances through DST jumps. Walk from a point before
// the previous local day so an event in a repeated hour never creates a second
// cutoff on that day. Only the first hit in a new batch computes a schedule.
function dailyCutoff({ at, timeZone }, now) {
  const [hour, minute] = at.split(":").map(Number);
  const schedule = { kind: "cron", expr: minute + " " + hour + " * * *", tz: timeZone };
  let cursor = Math.max(1, now - 36 * 3600000);
  for (let i = 0; i < 4; i++) {
    cursor = computeNextOccurrence(schedule, cursor);
    if (cursor === null) break;
    if (cursor > now) return cursor;
  }
  fail();
}

function aggregate(previous, event, gap) {
  const stats = {
    hits: (previous?.hits ?? 0) + 1,
    entries: (previous?.entries ?? 0) + (event.evidence.count ?? 0),
    lastAt: event.createdAt,
    lastNote: event.review.note,
    gap: Boolean(previous?.gap || gap || event.evidence.gap),
  };
  const offer = event.evidence.offer;
  if (offer) {
    stats.low = Math.min(previous?.low ?? offer.amount, offer.amount);
    stats.high = Math.max(previous?.high ?? offer.amount, offer.amount);
    stats.anomalous = Boolean(previous?.anomalous || offer.anomalous);
  }
  return stats;
}

function dailySummary(definition, event) {
  const {
    dailyDigest: { timeZone },
    source,
  } = definition;
  const { dailyStats: stats, batch } = event;
  const format = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const facts = [
    `每日汇总 · 截至 ${format.format(batch.until)}（${timeZone}），共命中 ${stats.hits} 次。`,
  ];
  if (source.kind === "product_offer") {
    const formatter = new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: source.currency,
    });
    const price = (value) =>
      formatter.format(value / 10 ** formatter.resolvedOptions().maximumFractionDigits);
    facts.push(
      "命中时的报价为 " +
        price(stats.low) +
        (stats.high !== stats.low ? " 至 " + price(stats.high) : "") +
        "。",
    );
    if (stats.anomalous) facts.push("部分标价疑似异常。");
  } else if (stats.entries) {
    const unit = { directory: "个新文件", log_file: "行日志", feed: "条新内容" }[source.kind];
    facts.push(`累计发现 ${stats.entries} ${unit}。`);
  } else facts.push("最近一次命中 " + format.format(stats.lastAt) + "，" + stats.lastNote);
  if (stats.gap) facts.push("部分时段未能完整核对。");
  return facts.join("");
}

module.exports = { normalizeDailyDigest, dailyCutoff, aggregate, dailySummary };
