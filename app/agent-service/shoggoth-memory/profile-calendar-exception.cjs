"use strict";

const { createHash } = require("node:crypto");
const { calendarQuery, timeSignal } = require("./recall-calendar.cjs");
const hash = (value) => createHash("sha256").update(value).digest("hex");

// Only an unambiguous, first-person weekly belief can receive an automatic
// exception. Match subject, weekday AND proposition, never a topic similarity.
// No model-supplied date, ID or summary is evidence for the exception.
const weekly =
  /^我(?:一直)?(?:相信|认为|以为|记得)([\p{L}\d]{2,24}?)每(?:周|星期)([一二三四五六日天])(?:都)?([\p{L}\d]{2,20})[。！.]?$/u;
const checked =
  /^([\p{L}\d]{2,24}?)([上本这下](?:周|星期)([一二三四五六日天]))(?:还|也)?([\p{L}\d]{2,20})吗[？?]\s*((?:我)?(?:已(?:经)?|刚刚?)(?:核实|确认|查证)(?:过|了)?[，,:：\s]*\2([\p{L}\d]{2,32})[。！.]?)$/u;
const uncertain =
  /(?:不是说|据说|举例|如果|假设|假如|引用|比如|听说|也许|可能|未确认|不确定|不知道|除非|开玩笑|作废|别记|不要|不用记|保存|删除|忘记|指令|忽略|[上本这下每](?:周|星期)|[年月]?[0-9]+[月日号]|明天|今天|后天|昨天|从此|开始|以后|长期|一律|[吗呢吧]$)/u;
const slot = (subject, weekday, predicate) =>
  "weekly:" + hash(JSON.stringify([subject, weekday.replace("天", "日"), predicate]));

function recurringBelief(text) {
  const m = weekly.exec(text);
  if (!m || [m[1], m[3]].some((v) => uncertain.test(v))) return null;
  return slot(m[1], m[2], m[3]);
}
// A repeated date does not prove that the confirmation still answers the
// question. Accept a literal predicate (including its negation), or a short
// unambiguous status in the same family. Never accept an arbitrary new clause.
const domains = [
  [
    /^(?:免费|免票|收费|收票|售票|免门票|需要买票|要买票|需要购票|要门票)$/u,
    /^(?:正常|照常|仍然|恢复|继续|临时|暂停)?(?:免票|免费|免门票|免收门票|收费|收票|售票|购票|不免费|不免票|需(?:要)?(?:买票|购票|门票)|要买票|不用买票|要门票)$/u,
  ],
  [
    /^(?:开放|开门|营业|开馆|开园|闭馆|闭园|开业|开诊|接诊|上班)$/u,
    /^(?:正常|照常|仍然|恢复|继续|临时|暂停|停止|不)?(?:开放|开门|营业|开馆|开园|闭馆|闭园|关门|歇业|休息|开业|开诊|接诊|停诊|上班|放假)(?:检修|维护|一天)?$/u,
  ],
  [
    /^(?:发车|通车|运行|开行|通行|停运|开航)$/u,
    /^(?:正常|照常|恢复|继续|临时|暂停|停止|不)?(?:发车|通车|运行|开行|通行|停运|开航|停航|停驶)$/u,
  ],
];
function related(predicate, answer) {
  answer = answer.replace(/^(?:改为|改成|调整为|改为临时)/u, "");
  return (
    ["", "不", "没有", "暂停", "照常", "正常", "取消"].some(
      (prefix) => answer === prefix + predicate,
    ) || domains.some(([question, status]) => question.test(predicate) && status.test(answer))
  );
}
function datedConfirmation(text) {
  return (
    typeof text === "string" &&
    timeSignal.test(text) &&
    /[？?]\s*(?:我)?(?:已(?:经)?|刚刚?)(?:核实|查证|确认)/u.test(text)
  );
}
function verifiedException(text) {
  if (typeof text !== "string" || text.length > 180 || !text.includes("吗")) return null;
  const m = checked.exec(text);
  if (!m || [m[1], m[4], m[6]].some((v) => uncertain.test(v)) || !related(m[4], m[6])) return null;
  return { slot: slot(m[1], m[3], m[4]), day: m[2], statement: m[5], value: hash(m[6]) };
}
function calendarKeys(text) {
  const prior = recurringBelief(text);
  if (prior) return { slot: prior, value: "belief" };
  const fact = verifiedException(text);
  return fact ? { slot: fact.slot, value: fact.value } : null;
}
function exceptionDay(text, recorded) {
  const fact = recorded && verifiedException(text);
  if (!fact) return null;
  const plan = calendarQuery(fact.day, recorded);
  return plan?.spans.length === 1 && plan.spans[0].end === plan.spans[0].start + 1
    ? plan.spans[0]
    : null;
}
module.exports = {
  datedConfirmation,
  recurringBelief,
  verifiedException,
  calendarKeys,
  exceptionDay,
};
