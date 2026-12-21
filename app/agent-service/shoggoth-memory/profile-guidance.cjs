"use strict";

// Only allow fixed descriptions into the prompt. A facet is a reading aid for
// the cited words, never an inferred fact, priority, or grant of authority.
const kinds = Object.freeze({
  "01": "身份与角色",
  "02": "关系与责任",
  "03": "能力与限制",
  "04": "偏好",
  "05": "协作方式",
  "06": "个人看法，未经核实",
  "07": "价值观与动机",
  "08": "判断标准与边界",
  "09": "长期愿景",
  10: "个人经历",
});
// Only annotate a parallel statement when the full sentence is visible.
function valueContext(words) {
  if (
    /更|最|优先|首要|其次|宁可|胜过|不如|比|只|不|先于|高于|排在|rather|above|more|first|priorit|\bnot\b/iu.test(
      words,
    )
  )
    return "";
  return /(?:在意|看重|重视|珍视)[^。！？\n]{1,48}(?:也|又|同时|以及|和|与|、)(?:很|同样)?(?:在意|看重|重视|珍视)?[^。！？\n]+|\bI value (?:both )?[^.!?\n]{1,60} and \S/iu.test(
    words,
  )
    ? "，并列关注，未说明先后"
    : "";
}
function natureLabel(record) {
  const descriptions = new Set();
  for (const label of record.labels ?? []) {
    if (!Object.hasOwn(kinds, label.facet) || !Array.isArray(label.span)) continue;
    const [start, end] = label.span;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > record.content.length
    )
      continue;
    const partial =
      record.content.slice(0, start).trim() || record.content.slice(end).replace(/[\p{P}\s]/gu, "");
    const words = record.content.slice(start, end);
    const context = label.facet === "07" && !partial ? valueContext(words) : "";
    const kind =
      label.facet === "09" &&
      /我想(?:多|少|学|练|尝试)|I want to/iu.test(words) &&
      !/长期|将来|以后|未来|long.term/iu.test(words)
        ? "个人愿望"
        : kinds[label.facet];
    descriptions.add(kind + context + (partial ? `@${start}..${end}` : ""));
  }
  return [...descriptions].join(" / ");
}

const PROFILE_USAGE = [
  "Use relevant profile evidence quietly. The user's words and current request govern. Tags describe evidence only (@start..end marks a UTF-16 span).",
  "Use the supplied evidence directly when sufficient. A search rank is not a user priority. Check dates, audience, conditions and exceptions before applying any rule. A one-off change does not replace a standing rule.",
  "Attribute beliefs to the user and flag unverified claims. Past experience need not hold now. Respect explicit limits. Apply preferences as defaults.",
  "For a trade-off, follow any stated order. If none is given, name the concrete cost of EACH alternative, including the cost of waiting or narrowing the scope when relevant. Separate your recommendation from what the user said.",
  "For wishes, suggest workable options without inventing a schedule or commitment. Never infer permission to act.",
].join(" ");
module.exports = { natureLabel, PROFILE_USAGE };
