"use strict";

const { maySearch, needsCurrentSources } = require("./companion-search");
const sameWindow = (a, b) =>
  !!a && !!b && a.id === b.id && a.pid === b.pid && a.windowId === b.windowId;
const normalize = (text) =>
  text
    .normalize("NFKC")
    .trim()
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
const command = (text) =>
  normalize(text)
    .replace(/^(?:请|麻烦|帮我|你|给我|直接|再|[,， ]|please )+/iu, "")
    .replace(/[。.!！\s]+$/u, "");

// Use only literal user words. In particular there is no URL or search
// parameter in a desktop proposal, even when a page suggests a destination.
function navigation(text, inBrowser) {
  if (text.length > 400 || needsCurrentSources(text)) return;
  const q = command(text);
  const open = q.match(/^(?:打开|访问|前往|进入|open |visit |go to )\s*(?:一下)?\s*(.+)$/iu)?.[1];
  if (
    open &&
    /^(?:谷歌|google)(?:\s*(?:搜索|搜索引擎|官网|首页|主页|网站|search))?$/iu.test(open)
  ) {
    return { url: "https://www.google.com/", label: "Google" };
  }
  if (
    open &&
    /^(?:https:\/\/)?(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,24}(?:\/[a-z0-9._~/-]*)?$/iu.test(open)
  ) {
    const url = new URL(/^https:/iu.test(open) ? open : "https://" + open);
    return { url: url.href, label: url.hostname };
  }
  if (!maySearch(text)) return;
  const search = q.match(
    /^(?:(?:用|在)?\s*(谷歌|google|浏览器)\s*(?:上|里|中)?\s*)?(?:搜索|搜一下|搜|search (?:for )?)\s*(?:一下)?\s*(.+)$/iu,
  );
  if (!search || (!search[1] && !inBrowser)) return;
  const label = search[2].trim();
  if (
    !label ||
    /^(?:一下|框|栏|按钮)$|[\r\n]|不要|不用|别搜|仅在|只在|本地|页面内|网页内|当前页|我的|密码|密钥|令牌/u.test(
      label,
    )
  )
    return;
  // "搜索结果里往下滚" is a request about the current page. Never turn
  // directions, UI references or a follow-up task into a public query.
  if (
    /^(?:结果|记录|历史记录|历史|栏|按钮|框|建议|页面|引擎)(?:$|里|中|在|内|上|下|的|怎么|往|向|页)|[?？]|然后|接着|再(?:帮我)?(?:点|打开|访问|选)/u.test(
      label,
    ) ||
    /^(?:results?|history|bar)(?:$| (?:in|on|where|how)\b)|\band then\b/iu.test(label)
  )
    return;
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("q", label);
  return { url: url.href, label };
}

function wantsPoint(text) {
  const s = normalize(text);
  return (
    !/(?:不用|别|不要)(?:给我)?(?:指|标|圈)/u.test(s) &&
    /(?:指出来|指一下|指给我看|指给我|圈出|圈一下|标出|标一下|画个?圈|(?:设置|按钮|图标|菜单|入口|选项).{0,10}(?:在哪|在哪儿|在哪里|怎么打开)|(?:在哪|哪里).{0,12}(?:点|打开|设置|按钮|菜单)|\b(?:point (?:it )?out|show me where|circle (?:it|the))\b)/iu.test(
      s,
    )
  );
}
const followClick = (q) =>
  /^(?:点|点击|点一下|点下|点击一下)(?:它|这个|那个|这里|那里|刚才那个|吧)?$|^click (?:it|that)$/iu.test(
    command(q),
  );
const closeWindow = (q) =>
  /^(?:关掉|关闭|关上)(?:这个|当前|该|这)(?:的)?窗口吧?$|^close (?:this|the current) window$/iu.test(
    command(q),
  );
const failureReport = (text) =>
  /^(?:还|也)?(?:没关|没关闭|没关掉|没点到|没打开|没反应|没成功)[啊呀呢吧]?$/.test(command(text));
function namedControl(text) {
  return normalize(text).match(/(偏好设置|设置|搜索框|主页|首页|搜索|更多)/u)?.[1];
}

// Exact, single, reversible view commands only. Questions, quotes, compound
// requests, arbitrary shortcuts and partial transcripts stay with the model.
function instantPlan(text) {
  const q = command(text);
  const vertical = q.match(/^(?:往|向)?(上|下)(?:滚动?|滑动?)(?:一?下|一点点?|一些)?$/u);
  const en = q.match(/^scroll (up|down)(?: a (?:little|bit))?$/iu);
  if (vertical || en) {
    const direction = vertical ? (vertical[1] === "上" ? "up" : "down") : en[1].toLowerCase();
    return {
      app: "@current",
      steps: [{ action: "scroll", direction, lines: /点|little|bit/iu.test(q) ? 3 : 5 }],
    };
  }
  if (/^(?:刷新|重新加载)(?:一下)?(?:当前|这个)?(?:页面|网页)?$|^refresh(?: this page)?$/iu.test(q))
    return { app: "@current", steps: [{ action: "key", key: "cmd+r" }] };
}

function preferredPlan(text, frame, reference) {
  const q = command(text);
  const current = (step) => ({ app: "@current", steps: [step] });
  const browser = (action) => ({ app: "@browser", steps: [{ action }] });
  if (frame?.browser && navigation(text, frame.focus?.id === frame.browser))
    return browser("navigate");
  if (/^(?:打开|启动)(?:一下)?(?:我的|默认)?浏览器$|^open (?:my |the )?browser$/iu.test(q))
    return browser("launch");
  if (closeWindow(text)) return current({ action: "click", target: "@close" });
  if (/^(?:刷新|重新加载)(?:一下)?(?:当前|这个)?(?:页面|网页)?$|^refresh(?: this page)?$/iu.test(q))
    return current({ action: "key", key: "cmd+r" });
  if (/^撤销(?:一次|一下)?$|^undo$/iu.test(q)) return current({ action: "key", key: "cmd+z" });
  if (/^点(?:击)?(?:一下|下)?(?:这个|那个)?主页$/u.test(q))
    return current({ action: "click", target: "主页" });
  const sameLabel =
    /^(?:我说的是|就是|是)?(?:(?:页面|界面|网页)(?:里面|里|上)|里面)(?:的)?(?:那个|这个)?(主页|首页|设置|搜索框)$/u.exec(
      q,
    )?.[1];
  if (
    (followClick(text) || (sameLabel && sameLabel === reference?.target)) &&
    reference &&
    Date.now() < reference.expires &&
    sameWindow(frame?.focus, reference.focus)
  ) {
    return current({ action: "click", target: reference.target });
  }
}

module.exports = {
  instantPlan,
  navigation,
  wantsPoint,
  closeWindow,
  followClick,
  failureReport,
  namedControl,
  preferredPlan,
  sameWindow,
};
