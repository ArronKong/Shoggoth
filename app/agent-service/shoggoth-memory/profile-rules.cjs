"use strict";

// Derive keys from clauses in the source itself. No model-proposed key,
// value, identity, deadline or instruction is trusted. Only keys survive
// outside the source document, never a second copy of the source wording.
const { calendarKeys } = require("./profile-calendar-exception.cjs");
const { createHash } = require("node:crypto");
const hash = value => createHash("sha256").update(value).digest("hex");
const clean = value => value.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
const project = /(?:^|[，,。；;\s]|在|仅限|只在|针对|关于)(?:项目|工作区|仓库|project\s+|workspace\s+|repo\s+)[「“"'《]?([\p{L}\d_-]{1,36}?)(?:[」”"'》]|[，,。；;：:\s]|里面|中|里|使用|的|$)/iu;
const named = /(?:在|针对|仅限|只在|^(?=[a-z「“"'《]))[「“"'《]?([a-z][\w.-]{0,35}|[\u4e00-\u9fff]{1,12})[」”"'》]?(?:项目|工作区|仓库)/iu;
const when = /^(?:每当|在|当|仅在|只在|仅当|如果)?([^。！？,，；;\n]{2,32}?)(?:的时候|时|场景下|期间|情况下)(?:[，,：:]|我|请|要|不)/u;
const neg = /(?:不要|不喜欢|不想|不再|不用|不许|不允许|禁止|讨厌|避免|不爱|从不|不要再|别|不愿|不能|拒绝|不接受|不|never|\bnot\b|avoid|hate|dislike|don['’]?t|do not)/iu;
const intro = /^(?:请记住|请记下|记住|记一下|记下|保存|以后|今后|从现在起|目前|现在|更正|改为|改成|改用|请|我本人|我|本人|默认|更|通常|希望|总是|一般|preferably|please|i |i'm |my |always |now |usually |from now on |[，,：:\s])+/iu;
const predicate = /^(?:不要再|不喜欢|不允许|不接受|不需要|不许|不想|不爱|不能|不要|不再|不用|不愿|不|讨厌|禁止|从不|拒绝|避免|别|偏好|喜欢|想要|愿意|接受|习惯|允许|要求|需要|要|会|想|prefer |like |want |need |love |never |avoid |hate |dislike |do not |don['’]?t |no |not |to |[，,：:\s])+/iu;
const thirdParty = /(?:^|[，,。:：\s])(?:我(?:的)?|这位|那位)?(?:客户|同事|朋友|家人|领导|老板|他|她|他们|对方|别人|用户|孩子|父亲|母亲|同学|团队|partner|client|customer|friend|she|he|they)(?:本人|自己|通常|也|很|更|不|最|喜欢的)?(?:喜欢|讨厌|偏好|想要|希望|要求|习惯|认为|觉得|打算|相信|擅长|说)|\b(?:my (?:friend|team|client|colleague)|the customer|they|he|she) (?:prefers?|like[s]?|wants?|says?|think[s]?|believes?)\b/iu;
const hearsay = /(?:举个例子|举例|例如|引述|转述|模拟用户|假如|假设|如果我是|如果我喜欢|假装|比如|if i (?:were|liked)|for example|pretend|quoted text|the user says)/iu;
const attributed = text => typeof text === "string" && !thirdParty.test(text) && !hearsay.test(text);
function scopeOf(text) {
  const phrase = text.normalize("NFKC").trim();
  const name = (project.exec(phrase) || named.exec(phrase))?.[1];
  const namedScope = name ? hash(name.toLowerCase()) : null;
  const condition = phrase.replace(/^(?:以后|今后|从现在起|现在|我|请记住[,，]?)+/u, "").match(when)?.[1];
  return { namedScope, condition };
}
function keys(raw, descriptor) {
  const text = raw.normalize("NFKC").trim().toLowerCase();
  const scope = scopeOf(text);
  const extra = { partition: scope.namedScope, version: 3 };
  const prefix = scope.condition && !descriptor.subject.length ? clean(scope.condition) : "";
  if (prefix) extra.conditionKey = hash(prefix);
  const calendar = calendarKeys(raw);
  if (calendar) return { ...descriptor, ...extra, ...calendar };
  const value = descriptor.value;
  if (descriptor.slot) {
    const literal = descriptor.slot === "address" ? clean(text.replace(/^.*(?:叫我|称呼我|call me)/iu, "")) : null;
    return { ...descriptor, ...extra, value: literal ? hash(literal) : neg.test(text.split(/[，,。;；]/u).find(v => /上午|早上|下午|晚上|线上|线下|中文|英文|深色|浅色|深底|浅底|morning|afternoon|evening|light|dark|online|english|chinese/iu.test(v)) ?? "") && value ? "!" + value : value };
  }
  const sentence = text.replace(/^从[^，,。]{1,18}?(?:起|开始)[,，]?/u, "").replace(intro, "");
  const statement = sentence.replace(when, "").replace(intro, "").replace(/^的(?:默认)?/u, "");
  // A named property has one value in a given scope. Disjoint properties
  // and independently liked things are not mutually exclusive.
  const scalar = statement.match(/^(?:我的|使用的|默认的?)?([^，,。;；:：]{1,26}?)(?:改成了?|切换到|改用|改为|更换为|换成|设为|变成|定为|设置成|变为|变更为|是|为|[:：=]|\s+is\s+|\s+changed to\s+)([^。，,;；!?！？]{1,80})[。.!！]?$/iu);
  if (scalar && !/希望|相信|愿望|觉得|认为|假如|有时|之一|或者|可能|如果|例外|比如|不$|think|believe/iu.test(scalar[1])) {
    return { ...descriptor, ...extra, slot: "field:" + hash(clean(scalar[1])), value: hash(clean(scalar[2])) };
  }
  const object = clean(statement.replace(predicate, "").replace(/^(?:再|额外|总是)/u, ""));
  if (object && object.length <= 120 && !/[。！？;；][^。！？;；\s]/u.test(statement) &&
      (predicate.test(statement) || /^(?:我|请|以后|现在|今后|i |please )/iu.test(text) || scope.condition)) {
    const polarity = neg.test(statement.slice(0, Math.max(0, statement.length - statement.replace(predicate, "").length))) ? "no" : "yes";
    return { ...descriptor, ...extra, slot: "choice:" + hash(object), value: polarity };
  }
  return { ...descriptor, ...extra };
}
// A choice key includes the entire object. A new preference alone cannot
// retire another one. Require the user to explicitly invalidate that exact
// previous object, in addition to the caller's revision and scope checks.
function retractsChoice(text, previous) {
  if (previous.value !== "yes" || !previous.slot?.startsWith("choice:")) return false;
  const match = text.trim().match(/^我(?:现在|以后|今后)(?:喜欢|偏好|改用|改为)[^，,。；;！？\n]+[，,。；;]\s*旧的([^，,。；;！？\n]{1,120})不再有效[。！]?$/u);
  return !!match && previous.slot === "choice:" + hash(clean(match[1]));
}
function applies(r, requested, query) {
  const t = r.time;
  if (t.partition && t.partition !== requested.namedScope) return false;
  if (!t.conditionKey) return true;
  const condition = scopeOf(r.content).condition;
  if (!condition) return false;
  const phrase = clean(condition);
  const focus = phrase.replace(/^(?:喝|吃|看|在|做|写|买|用|使用|制作|编辑|准备|处理|开发|安排|进行)/u, "");
  return query.includes(phrase) || (focus.length > 1 && query.includes(focus));
}
function rederive(r, describe) {
  if (r.time.version === 3) {
    // Adopt the new grouping key for existing recurring beliefs during reconciliation.
    if (!r.time.slot?.startsWith("weekly:")) {
      const key = calendarKeys(r.content);
      if (key?.value === "belief") Object.assign(r.time, key);
    }
    return;
  }
  Object.assign(r.time, keys(r.content, describe(r.content)));
}
module.exports = { keys, scopeOf, applies, clean, attributed, rederive, retractsChoice };
