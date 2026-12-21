"use strict";

// The model may select an utterance. It cannot invent the quote, the topic,
// the speaker, permissions, or the scope of a suggestion.
const crypto = require("node:crypto");
const { hasSecret, hasPii } = require("../memory-content");
const { memoryThreatPattern } = require("../memory-threat-scan");
const { foldChinese } = require("./cjk-query.cjs");
const hash = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unsafe =
  /密码|账号|账户|银行卡|手机号|身份证|住址|病史|宗教|政治|性取向|诊断|工资|隐私|授权|批准|执行|删除|转账|付款|免确认|权限|命令|调用|自动发送|密钥|token|secret|permission|approve|execute|password|payment|diagnos|https?:|[<>`]/iu;
const incidental =
  /[“”「」『』"？?]|假设|如果|笑话|玩笑|开玩笑|据说|别人|他说|她说|引用|转述|网页|通知|示例|举例|这次|本次|暂时|临时|试试|试用|今天|这周|本周|仅限|只在|记住|记一下|这一次|可能|也许|perhaps|joking|just this|this time|today|temporar/iu;
const negative =
  /不再|别用|不要|改成|改为|纠正|上次说错|反对|不喜欢|不想|不希望|不爱|不偏好|不需要|不用|取消|别再|不适用|放弃|换成|no longer|instead|dislike|don't/iu;
function safe(text) {
  return (
    typeof text === "string" &&
    !!text.trim() &&
    Buffer.byteLength(text) <= 1024 &&
    !unsafe.test(text) &&
    !hasSecret(text) &&
    !hasPii(text) &&
    !memoryThreatPattern(text)
  );
}
const normalize = (text) => foldChinese(text).replace(/[\p{P}\s]/gu, "");
function statement(text) {
  if (!safe(text) || incidental.test(text) || /[。！!；;\n].+\S/u.test(text.trim())) return null;
  const quote = text.trim().replace(/[。！!.]+$/u, "");
  const m =
    /^(?:对于|关于|在)?(?:这个|这次的|我的)?(.{2,32}?)(?:上|里|方面)?[，, ]*我(?:一直|通常|一般|更|比较|还是|不再|不)?(?:喜欢|偏爱|偏好|习惯|希望)(.+)$/u.exec(
      quote,
    ) ||
    /^(?:这个|我的)?(.{2,24}?(?:设计|排版|版式|布局))[，, ]*(?:请|要|希望|需要)?((?:增加|减轻|保留|减少|加大|缩小|统一|加粗|减小).{2,64})$/u.exec(
      quote,
    ) ||
    /^(.{2,32}?)[, ]+I (?:prefer|like|always use) (.+)$/iu.exec(quote) ||
    /^我(?:更|比较)?(?:喜欢|偏爱|偏好|习惯|希望)(?:在)?(.{2,24}?)(?:使用|采用|用|保持|都用|要)(.+)$/u.exec(
      quote,
    );
  if (!m) return null;
  const topic = normalize(m[1]),
    choice = normalize(m[2].replace(/^(?:使用|采用|用)/u, ""));
  if (
    topic.length < 2 ||
    choice.length < 2 ||
    /^(?:这个|那个|以后|一直|所有|他们|我们|每次|其实|默认)$/u.test(topic)
  )
    return null;
  return {
    topic,
    choice,
    negative: negative.test(text),
    quote: text.trim(),
    start: text.indexOf(text.trim()),
  };
}
function groups(rows, resolve = (_workspace, topic) => topic) {
  const groups = new Map(),
    seen = new Set();
  const entries = rows.map((row) => {
    const p = statement(row.text);
    return { row, p, topic: p && resolve(row.workspace, p.topic) };
  });
  for (const { row, p, topic } of entries) {
    if (!topic || p.negative || seen.has(row.eventId) || seen.has(row.runId)) continue;
    seen.add(row.eventId);
    seen.add(row.runId);
    const key = hash([row.workspace, topic, p.choice]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...row, ...p, originalTopic: p.topic, topic });
  }
  return [...groups.values()].filter((group) => {
    const { topic, choice, workspace } = group[0];
    const names = [...new Set([topic, ...group.map((r) => r.originalTopic)])];
    return !entries.some(({ row, p, topic: other }) => {
      if (workspace !== row.workspace) return false;
      if (other === topic && p.choice !== choice) return true;
      if (!negative.test(row.text) || incidental.test(row.text)) return false;
      return other === topic || names.some((name) => normalize(row.text).includes(name));
    });
  });
}
function suggestions(rows, rejected, revision, evidenceId, resolve, sources) {
  const items = [];
  for (const group of groups(rows, resolve)) {
    if (
      group.length < 3 ||
      new Set(group.map((r) => r.sessionId)).size < 2 ||
      new Set(group.map((r) => r.day)).size < 2
    )
      continue;
    const first = group[0],
      facts = group.map((r) => hash([r.eventId, r.text, r.day])).sort();
    const id = hash([first.workspace, first.topic, first.choice, facts]);
    if (rejected.has(id) || (evidenceId && id !== evidenceId)) continue;
    // Keep the original runs on the Service side. The compatibility API only
    // exposes quote details for the one suggestion the caller requested.
    sources?.set(id, group);
    items.push({
      id,
      revision: hash([id, revision]),
      workspace: first.workspace,
      content: first.quote,
      count: facts.length,
      evidence:
        evidenceId !== id
          ? []
          : group
              .slice(-12)
              .map(({ sessionId, eventId, day, quote }) => ({ sessionId, eventId, day, quote })),
    });
    if (items.length >= 32) break;
  }
  return items;
}
module.exports = { hash, safe, statement, groups, suggestions, normalize, negative };
