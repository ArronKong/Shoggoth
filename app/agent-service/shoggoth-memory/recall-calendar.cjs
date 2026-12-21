"use strict";

// UTC here encodes a civil calendar day, not the instant of midnight. Moving
// one calendar day across a DST boundary therefore never changes the weekday.
const DAY = 86400000;
const fromDate = (y, m, d) => {
  const ms = Date.UTC(y, m - 1, d),
    v = new Date(ms);
  return v.getUTCFullYear() === y && v.getUTCMonth() === m - 1 && v.getUTCDate() === d
    ? ms / DAY
    : null;
};
function civilDay(day) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/u.exec(day);
  return m ? fromDate(+m[1], +m[2], +m[3]) : null;
}
const iso = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const timeSignal =
  /(?:\d{4}[-/.年]\d{1,2}|\d{1,2}月\d{1,2}|前天|昨天|昨日|今天|明天|后天|[上本这下](?:一?[周週]|星期|个?月)|[本去明]年|目前|当前|现在|此前|以前|之前|原来|当时|最近|哪天|什么时候|何时|最新|刚才|today|yesterday|tomorrow|currently|last week|last month|as of|\bnow\b)/iu;
const datePattern =
  /(?<!\d)(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})(?:日|号)?(?!\d)|([上本这下])(?:一?[周週]|星期)([一二三四五六日天1-7])?|([上本这下])个?月|([本去明])年|前天|昨天|昨日|今天|明天|后天|yesterday|today|tomorrow|last week|last month/giu;
function windows(text, day) {
  const d = new Date(day * DAY),
    year = d.getUTCFullYear(),
    month = d.getUTCMonth();
  const found = [];
  for (const m of text.matchAll(datePattern)) {
    const token = m[0].toLowerCase();
    let start, end;
    if (m[2]) {
      if (!m[1] && !token.includes("月")) continue; // versions and ratios
      start = fromDate(m[1] ? +m[1] : year, +m[2], +m[3]);
      if (start === null) continue;
    } else if (m[4] || token === "last week") {
      const monday =
        day - ((d.getUTCDay() + 6) % 7) + (m[4] === "下" ? 7 : !m[4] || m[4] === "上" ? -7 : 0);
      const n = m[5] && (Number(m[5]) || "一二三四五六日".indexOf(m[5].replace("天", "日")) + 1);
      start = monday + (n ? n - 1 : 0);
      end = start + (n ? 1 : 7);
    } else if (m[6] || token === "last month") {
      const offset = m[6] === "下" ? 1 : !m[6] || m[6] === "上" ? -1 : 0;
      start = Date.UTC(year, month + offset, 1) / DAY;
      end = Date.UTC(year, month + offset + 1, 1) / DAY;
    } else if (m[7]) {
      const y = year + { 去: -1, 明: 1, 本: 0 }[m[7]];
      start = Date.UTC(y, 0, 1) / DAY;
      end = Date.UTC(y + 1, 0, 1) / DAY;
    } else
      start =
        day +
        {
          前天: -2,
          昨天: -1,
          昨日: -1,
          今天: 0,
          明天: 1,
          后天: 2,
          yesterday: -1,
          today: 0,
          tomorrow: 1,
        }[token];
    found.push({ start, end: end ?? start + 1, token, offset: m.index });
    if (found.length === 2) break;
  }
  return found;
}
function calendarQuery(raw, today) {
  if (!timeSignal.test(raw)) return null;
  const text = raw
    .normalize("NFKC")
    .replace(/[「『“"][^」』”"]*[」』”"]/gu, " ")
    .trim();
  if (
    !timeSignal.test(text) ||
    /(?:提醒我|帮我设|设置提醒|到时提醒|刚才[这那的]|^(?:如果|假设)|\bremind me\b)/iu.test(text)
  )
    return null;
  const day = civilDay(today);
  if (day === null) return null;
  const spans = windows(text, day);
  const changed =
    /(?:哪天|何时|什么时候|对比|变化|变更|区别|差别|从.+(?:改|换|变)|compare|changed)/iu.test(text);
  const current = /(?:现在|目前|当前|最新|最近|currently|\bnow\b)/iu.test(text);
  const prior = /(?:以前|之前|此前|原来|上次)/u.test(text);
  if (!spans.length && !changed && !current && !prior) return null;
  const kind =
    spans.length > 1 || (current && (prior || spans.length)) || (changed && !spans.length)
      ? "compare"
      : spans.length
        ? "range"
        : current
          ? "current"
          : "prior";
  const subject = text
    .replace(datePattern, " ")
    .replace(
      /现在|目前|当前|最新|最近|以前|之前|此前|原来|上次|当时|哪天|什么时候|何时|currently|\bnow\b/giu,
      " ",
    )
    .trim();
  return {
    kind,
    day,
    spans,
    subject,
    explicit: kind === "range" || kind === "compare",
    key: JSON.stringify([2, day, kind, spans.map((x) => [x.start, x.end])]),
  };
}
function factWindow(text, recorded) {
  const cleaned = text
    .replace(/<!--[\s\S]*?-->/gu, "")
    .trim()
    .slice(0, 4096);
  const dates = windows(cleaned, recorded ?? 0).filter(
    (d) => recorded != null || /^\d{4}/u.test(d.token),
  );
  const temporary = /临时|只在|仅限|仅在|仅当|这次|试用|temporary/iu.test(cleaned);
  if (
    dates.length === 2 &&
    dates[0].start === recorded &&
    /^(?:记录|整理|笔记|补记|回顾|[：:,，])+/u.test(
      cleaned.slice(dates[0].offset + dates[0].token.length).trim(),
    )
  )
    dates.shift();
  const first = dates[0],
    last = dates[1];
  if (!first)
    return recorded == null
      ? null
      : { start: recorded, end: recorded + 1, recorded, temporary, explicit: false };
  const between = last && cleaned.slice(first.offset + first.token.length, last.offset).trim();
  const until = /^(?:至|到|~|～|—|-)$/u.test(between) && last.end > first.start ? last.end : null;
  const continuous = /^(?:起|开始|生效|之后)/u.test(
    cleaned.slice(first.offset + first.token.length).trim(),
  );
  return {
    start: first.start,
    end: until || (continuous ? 4000000 : first.end),
    recorded,
    explicit: true,
    temporary: temporary || until !== null,
  };
}
function grade(plan, w) {
  if (!plan || !w) return 0;
  if (plan.spans.length && plan.spans.some((s) => s.start < w.end && s.end > w.start)) return 4;
  if (plan.kind === "range" || (plan.kind === "compare" && plan.spans.length > 1)) return -1;
  if (w.start > plan.day || (w.temporary && w.end <= plan.day)) return -1;
  if (plan.kind === "prior" && w.start === plan.day) return -1;
  return w.temporary ? 3 : 2;
}
function rankCalendar(rows, plan, windowOf) {
  if (!plan) return rows;
  const ordered = rows
    .map((row) => {
      const w = windowOf(row);
      return { row, w, grade: grade(plan, w) };
    })
    .sort((a, b) => b.grade - a.grade || (b.w?.start ?? -Infinity) - (a.w?.start ?? -Infinity));
  if (plan.kind === "compare") {
    const valid = ordered.filter((r) => r.grade > 0),
      first = valid[0];
    const second = plan.spans[1]
      ? valid.find(
          (r) =>
            r !== first &&
            plan.spans.some(
              (s) =>
                s.start < r.w.end &&
                s.end > r.w.start &&
                !(s.start < first.w.end && s.end > first.w.start),
            ),
        )
      : valid.find((r) => r.w.start !== first.w.start);
    if (second) ordered.splice(1, 0, ordered.splice(ordered.indexOf(second), 1)[0]);
  }
  return ordered.map((e) => e.row);
}
// Only host-calculated day numbers cross the context boundary. The
// user-provided query and tokens must never become trusted instructions.
function calendarScope(plan) {
  if (!plan?.spans.length) return "";
  const ranges = plan.spans.map(({ start, end }) =>
    start + 1 === end ? iso(start) : `${iso(start)} through ${iso(end - 1)}`,
  );
  if (plan.kind === "compare" && ranges.length === 1) ranges.push(iso(plan.day));
  const lookup =
    plan.kind === "range" && plan.spans[0].end === plan.spans[0].start + 1
      ? " Include the topic and this exact date in the first memory_search query."
      : "";
  return ` The request concerns ${ranges.join(" and ")} in local time.${lookup} A file date only establishes when a note was recorded. Use evidence for each requested date, cite its source, and flag gaps or conflicts.`;
}
module.exports = {
  civilDay,
  iso,
  calendarQuery,
  calendarScope,
  timeSignal,
  factWindow,
  grade,
  rankCalendar,
};
