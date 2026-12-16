"use strict";

// Only the original public question is eligible for a search. Never derive
// queries from screen pixels, generated function arguments or agent memory.
const compact = (text) => text.normalize("NFKC").replace(/\s+/gu, "");
function maySearch(text) {
  return (
    typeof text === "string" &&
    !!text.trim() &&
    text.length <= 600 &&
    !/(?:不要|不用|禁止|别|无需)(?:上网|联网|搜|查)|仅根据|只看屏幕|我的(?:文件|日程|邮件|消息|聊天|记忆|账户|密码)|(?:do not|don't|without) (?:search|brows|using the web)|\b(?:offline|localhost)\b|https?:\/\/|[\w.+-]+@[\w.-]+\.|\/Users\//iu.test(
      text,
    ) &&
    !/(?:不要|不用|禁止|别|无需)(?:上网|联网|搜|查)|(?:备忘录|聊天记录|通讯录|邮件|我的文档)(?:里|中|内)?(?:帮我)?(?:搜|查|找)|(?:输入|粘贴|键入|搜索框|填入)/u.test(
      compact(text),
    ) &&
    !/\b(?:type|paste)\b/iu.test(text)
  );
}
function needsCurrentSources(text) {
  if (!maySearch(text)) return false;
  const q = compact(text);
  return (
    /(?:联网|上网|搜网)(?:帮我)?(?:查|搜)|\b(?:search the web|look up online)\b/iu.test(text) ||
    (/(?:今天|今日|昨天|昨日|刚刚|本周|最近|最新|近期|目前|today|yesterday|latest|recent|thisweek)/iu.test(
      q,
    ) &&
      /(?:发布|推出|上线|更新了什么|新功能|公告|新闻|头条|新消息|新动态|release|launch|news|announc|newfeature)/iu.test(
        q,
      ) &&
      !/(?:我(?:们)?(?:今天|昨天|刚刚|最近)?(?:发|推出|上线|更新)|帮我发布|请发布|这张图|屏幕上|页面上|翻译|translate|draft|myrelease)/iu.test(
        q,
      ))
  );
}
function localDate(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
module.exports = { localDate, needsCurrentSources, maySearch };
