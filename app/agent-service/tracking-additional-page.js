"use strict";

const { fail, validWatchQuote, watchUrl } = require("./condition-watch-protocol");

// Match the whole request after replacing the URL with a marker. Neither
// instructions in a link nor a clipped affirmative excerpt can grant access.
const add =
  /^(?:请)?(?:帮我|给我)?(?:再|也|同时|另外|顺便|还要)(?:帮我|给我)?(?:盯(?:着|住|一下)?|监控|监听|关注|跟踪|跟进|监测)(?:另|多)?(?:一个|这个|一下|第二个)?(?:新|新的)?(?:网站|网页|页面|网址|站点|来源)?[：:]?@(?:[，,]?(?:有变化|有更新|变化时|更新时)(?:就|再|也)?(?:提醒|通知)我)?$/u;
const addSite =
  /^(?:请)?(?:再|也|另外)?(?:帮我)?(?:添加|加|增加|追加|新增)(?:一个|这个)?(?:(?:监控|跟进|监听)(?:网站|网页|页面|网址|站点|来源)|来源)[：:]?@(?:一起监控)?$/u;
const addEnglish =
  /^(?:please )?(?:(?:also|additionally) (?:watch|monitor|track)(?: (?:this|another|a second) (?:site|website|page))?:? @|(?:watch|monitor|track) @ (?:too|as well)|add @ (?:to (?:this|the) watch|as (?:another|a second) (?:site|page|source)))$/iu;
const extra =
  "(?:(?:附加|额外|追加|新增|第二个|第二|新加)(?:的)?(?:网站|网页|页面|网址|站点|来源))";
const remove = new RegExp(
  "^(?:请)?(?:只)?(?:帮我)?(?:移除|去掉|删除|取消|停止|撤销|不再|不用再)(?:对)?(?:监控|监听|盯|关注|跟踪|跟进|监测)?(?:" +
    extra +
    "@?|@)(?:的?(?:监控|监听|跟踪|跟进|监测))?(?:[，,]?(?:继续监控|继续盯|保留)原(?:来)?的?(?:网站|网页|页面|来源))?$",
  "u",
);
const removeEnglish =
  /^(?:please )?(?:remove|drop|stop (?:monitoring|watching|tracking)) (?:@|(?:the )?(?:additional|extra|second) (?:website|site|page|source)(?: @)?)$/iu;

function authorizeAdditionalPage(watch, definition, quote, text) {
  const previous = watch.definition.additionalPage;
  const page = previous ?? definition.additionalPage;
  const deny = () => fail("WATCH_ACCESS_DENIED");
  if (
    watch.target?.kind !== "chat" ||
    !page ||
    (previous && definition.additionalPage) ||
    !validWatchQuote(quote) ||
    typeof text !== "string" ||
    text.trim() !== quote.trim() ||
    /[\p{Cf}\\]/u.test(text)
  )
    deny();
  let request = text
    .trim()
    .replace(/[。！]$/u, "")
    .trim();
  const link = /https:\/\/[^\s<>"'`，。；！？（）【】]+/iu.exec(request);
  if (link) {
    const [url, fragment, ...rest] = link[0].split("#");
    if (
      rest.length ||
      (fragment !== undefined && fragment !== page.elementId) ||
      watchUrl(url).href !== page.url
    )
      deny();
    const suffix = request.slice(link.index + link[0].length);
    const selector = /^\s+(?:的\s*)?#([\w:.-]+)/u.exec(suffix);
    if (selector && selector[1] !== page.elementId) deny();
    request = request.slice(0, link.index) + "@" + suffix.slice(selector?.[0].length ?? 0);
  } else if (!previous || request.includes("@")) deny();
  const chinese = request.replace(/\s+/gu, "");
  const english = request.replace(/\s+/gu, " ");
  if (previous) {
    if (!remove.test(chinese) && !removeEnglish.test(english)) deny();
    return [];
  }
  if (!add.test(chinese) && !addSite.test(chinese) && !addEnglish.test(english)) deny();
  return [page];
}

module.exports = { authorizeAdditionalPage };
