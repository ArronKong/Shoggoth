// OpenClaw-derived code: MIT. Copyright and full terms:
// resources/legal/licenses/source/OPENCLAW.txt
// Markdown → sanitized HTML, ported near-verbatim from the OpenClaw Control UI
// (ui/src/ui/markdown.ts) so chat content renders identically: markdown-it +
// GFM strikethrough/task-lists, www-only linkify with CJK-tail trimming, raw
// HTML escaped, validated inline images, code blocks with copy button + JSON
// collapse, and a DOMPurify allowlist + link-safety hook. The only changes vs.
// upstream are inlining its two tiny helper imports (truncateText, lowercase).

import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import markdownItTaskLists from "markdown-it-task-lists";
import hljs from "highlight.js/lib/common";
import "highlight.js/styles/github.css";
import "./markdown.css";
import i18n from "../i18n";
import {
  internalAppHashFromHref,
  isRetiredPageStudioHref,
  managedAgentFileFromHref,
} from "./appLinks";
import {
  findLocalFileLinks,
  localFilePathFromHref,
  relativeSessionFilePathFromHref,
} from "./sessionArtifacts";
import { extractAgentMedia, mediaRefToSrc, type AgentMediaContext } from "./agentMedia";
import notionLogo from "../assets/mcp-logos/notion.png?inline";

function truncateText(
  value: string,
  limit: number,
): { text: string; truncated: boolean; total: number } {
  if (value.length <= limit) return { text: value, truncated: false, total: value.length };
  return { text: value.slice(0, limit), truncated: true, total: value.length };
}
function lc(value?: string | null): string {
  return (value ?? "").toLowerCase();
}

const allowedTags = [
  "a",
  "b",
  "blockquote",
  "br",
  "button",
  "code",
  "del",
  "details",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "i",
  "input",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
  "img",
];
const allowedAttrs = [
  "checked",
  "class",
  "disabled",
  "href",
  "rel",
  "target",
  "title",
  "start",
  "src",
  "alt",
  "loading",
  "decoding",
  "referrerpolicy",
  "data-code",
  "data-html",
  "data-view",
  "data-local-path",
  "data-session-file",
  "type",
  "aria-label",
];
const sanitizeOptions = {
  ALLOWED_TAGS: allowedTags,
  ALLOWED_ATTR: allowedAttrs,
  ADD_DATA_URI_TAGS: ["img"],
};

let hooksInstalled = false;
const MARKDOWN_CHAR_LIMIT = 140_000;
const MARKDOWN_PARSE_LIMIT = 40_000;
const MARKDOWN_CACHE_LIMIT = 1000;
const MARKDOWN_CACHE_MAX_CHARS = 50_000;
const HIGHLIGHT_CACHE_LIMIT = 500;
const HIGHLIGHT_CACHE_MAX_CHARS = 16_384;
const SESSION_IMAGE_LINKS_CACHE_LIMIT = 500;
const markdownCache = new Map<string, string>();
const highlightCache = new Map<string, string>();
const sessionImageLinksCache = new Map<string, SessionImageLink[]>();
// Cached HTML includes translated copy/JSON controls, so a live locale switch
// must regenerate them even when the message text has not changed.
i18n.on("languageChanged", () => markdownCache.clear());
const TAIL_LINK_BLUR_CLASS = "chat-link-tail-blur";
const WEB_LINK_ICON_CLASS = "markdown-link-icon";
const WEB_LINK_FALLBACK_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#8892a0" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 6.5h14M5 17.5h14"/></svg>')}`;

// CJK ranges for URL boundary detection (RFC 3986: raw CJK is not valid in URLs).
const CJK_RE = /[⺀-⿿　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿가-힯豈-﫿！-｠]/;

function getCachedMarkdown(key: string): string | null {
  const cached = markdownCache.get(key);
  if (cached === undefined) return null;
  markdownCache.delete(key);
  markdownCache.set(key, cached);
  return cached;
}
function setCachedMarkdown(key: string, value: string) {
  markdownCache.set(key, value);
  if (markdownCache.size <= MARKDOWN_CACHE_LIMIT) return;
  const oldest = markdownCache.keys().next().value;
  if (oldest) markdownCache.delete(oldest);
}

function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  // Sanitized HTML is shared by regular, group and immersive chat. Capture once
  // at document level so cached HTML and newly streamed links get the same fallback.
  document.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (
        image instanceof HTMLImageElement &&
        image.classList.contains(WEB_LINK_ICON_CLASS) &&
        image.getAttribute("src") !== WEB_LINK_FALLBACK_ICON
      )
        image.src = WEB_LINK_FALLBACK_ICON;
      // Some QR destinations are HTML pages or have expired. Keep their original
      // link and remove only the failed preview, without a broken-image placeholder.
      if (image instanceof HTMLImageElement && image.classList.contains("markdown-qr-preview"))
        image.hidden = true;
    },
    true,
  );
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof HTMLAnchorElement)) return;
    const encodedLocalPath = node.getAttribute("data-local-path");
    const encodedSessionFile = node.getAttribute("data-session-file");
    if (encodedLocalPath || encodedSessionFile) {
      node.setAttribute("href", "#");
      node.removeAttribute("rel");
      node.removeAttribute("target");
      return;
    }
    const href = node.getAttribute("href");
    if (!href) return;
    if (managedAgentFileFromHref(href, window.location.href)) {
      node.setAttribute("title", i18n.t("chat.artifactsRevealInFolder"));
      node.removeAttribute("rel");
      node.removeAttribute("target");
      return;
    }
    const appRoute = internalAppHashFromHref(href, window.location.href);
    if (appRoute) {
      node.setAttribute("href", appRoute);
      node.removeAttribute("rel");
      node.removeAttribute("target");
      return;
    }
    try {
      const url = new URL(href, window.location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") {
        node.removeAttribute("href");
        return;
      }
    } catch {
      /* relative URLs fine; DOMPurify already strips javascript: */
    }
    node.setAttribute("rel", "noreferrer noopener");
    node.setAttribute("target", "_blank");
    if (lc(href).includes("tail")) node.classList.add(TAIL_LINK_BLUR_CLASS);
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function normalizeMarkdownImageLabel(text?: string | null): string {
  const trimmed = text?.trim();
  return trimmed ? trimmed : "image";
}

export const md: MarkdownIt = new MarkdownIt({ html: true, breaks: true, linkify: true });
md.enable("strikethrough");
// Chinese prose has no spaces around strong spans: **句子。**接着 and
// 这是**“重点”**内容. Relax only the punctuation/Han boundary for double
// asterisks. Feed the native delimiter balancer so nesting and link scopes stay
// intact; code, escapes, other markers and the original Markdown are untouched.
md.inline.ruler.before("emphasis", "cjk-strong", (state, silent) => {
  const start = state.pos;
  if (silent || !state.src.startsWith("**", start)) return false;
  const scanned = state.scanDelims(start, true);
  if (scanned.length !== 2) return false;
  // Two UTF-16 units include astral Han characters at either boundary.
  const before = state.src.slice(Math.max(0, start - 2), start);
  const after = state.src.slice(start + 2, start + 4);
  const canOpen = scanned.can_open || (/\p{Script=Han}$/u.test(before) && /^\p{P}/u.test(after));
  const canClose = scanned.can_close || (/\p{P}$/u.test(before) && /^\p{Script=Han}/u.test(after));
  if (canOpen === scanned.can_open && canClose === scanned.can_close) return false;
  for (let i = 0; i < 2; i++) {
    state.push("text", "", 0).content = "*";
    state.delimiters.push({
      marker: 0x2a,
      length: 2,
      token: state.tokens.length - 1,
      end: -1,
      open: canOpen,
      close: canClose,
    });
  }
  state.pos += 2;
  return true;
});
function encodeSessionFileMarker(context: AgentMediaContext, ref: string): string {
  return new URLSearchParams({
    backend: context.backendId,
    key: context.sessionKey,
    ref,
  }).toString();
}

export type InspirationCitation = { id: string; revision: number };

export function inspirationCitations(input: unknown): InspirationCitation[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, 100)
    .filter(
      (item): item is InspirationCitation =>
        item &&
        typeof item.id === "string" &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(item.id) &&
        Number.isSafeInteger(item.revision) &&
        item.revision >= 1,
    );
}

md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const href = token.attrGet("href") || "";
  const sparkLink = href.startsWith("#spark:");
  const currentHref = typeof window === "undefined" ? undefined : window.location.href;
  const directCitation =
    currentHref &&
    href.includes("citedRevision=") &&
    internalAppHashFromHref(href, currentHref)?.startsWith("#/inspirations?");
  if (sparkLink || directCitation || isRetiredPageStudioHref(href, currentHref)) {
    const closing = tokens.slice(index + 1).find((child) => child.type === "link_close");
    const source =
      sparkLink &&
      (env?.inspirationSources as InspirationCitation[] | undefined)?.find(
        (ref) => ref.id === href.slice(7),
      );
    if (source) {
      token.tag = "button";
      token.attrs = [
        ["type", "button"],
        ["data-inspiration-source", source.id],
        ["aria-haspopup", "dialog"],
      ];
      if (closing) closing.tag = token.tag;
      return renderer.renderToken(tokens, index, options);
    }
    if (closing) closing.tag = "span";
    return "<span>";
  }
  const localPath = localFilePathFromHref(href);
  const relativePath =
    !localPath && env?.localFiles && env?.imageContext
      ? relativeSessionFilePathFromHref(href)
      : null;
  if (localPath) {
    token.attrSet("href", "#");
    token.attrSet("data-local-path", encodeURIComponent(localPath));
    token.attrSet("title", localPath);
  } else if (relativePath && env?.imageContext) {
    token.attrSet("href", "#");
    token.attrSet("data-session-file", encodeSessionFileMarker(env.imageContext, relativePath));
    token.attrSet("title", relativePath);
  }
  const opening = renderer.renderToken(tokens, index, options);
  // Image-only links already have a visual label. Keep local files, App routes,
  // mail links and anchors as they are; only decorate absolute web destinations.
  if (
    env?.showLinkIcons === false ||
    localPath ||
    relativePath ||
    token.attrGet("data-local-path") ||
    token.attrGet("data-session-file") ||
    tokens[index + 1]?.type === "link_close" ||
    (tokens[index + 1]?.type === "image" && tokens[index + 2]?.type === "link_close")
  )
    return opening;
  try {
    const url = new URL(href, typeof window === "undefined" ? undefined : window.location.href);
    if (
      !/^https?:$/.test(url.protocol) ||
      (typeof window !== "undefined" && url.origin === window.location.origin)
    )
      return opening;
    // Bundle official artwork for Notion page hosts so the logo also works offline.
    const icon = /(^|\.)notion\.(com|so|site)\.?$/i.test(url.hostname)
      ? notionLogo
      : `${url.origin}/favicon.ico`;
    return `${opening}<img class="${WEB_LINK_ICON_CLASS}" src="${escapeHtml(icon)}" alt="" aria-hidden="true" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  } catch {
    return opening;
  }
};
md.linkify.set({ fuzzyLink: false });
md.linkify.add("www", {
  validate(text: string, pos: number) {
    const tail = text.slice(pos);
    const match = tail.match(
      /^\.(?:[a-zA-Z0-9-]+\.?)+[^\s<⺀-⿿　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿가-힯豈-﫿！-｠]*/,
    );
    if (!match) return 0;
    let len = match[0].length;
    const balancePairs: Record<string, string> = {
      ")": "(",
      "]": "[",
      "}": "{",
      '"': '"',
      "'": "'",
    };
    const balance: Record<string, number> = {};
    for (const [close, open] of Object.entries(balancePairs)) {
      balance[close] = 0;
      for (let i = 0; i < len; i++) {
        const c = tail[i];
        if (open === close) {
          if (c === open) balance[close] = balance[close] === 0 ? 1 : 0;
        } else if (c === open) balance[close]++;
        else if (c === close) balance[close]--;
      }
    }
    while (len > 0) {
      const ch = tail[len - 1];
      if (/[?!.,:*_~]/.test(ch)) {
        len--;
        continue;
      }
      if (ch === ";") {
        let j = len - 2;
        while (j >= 0 && /[a-zA-Z0-9]/.test(tail[j])) j--;
        if (j >= 0 && tail[j] === "&" && j < len - 2) {
          len = j;
          continue;
        }
        break;
      }
      const open = balancePairs[ch];
      if (open !== undefined) {
        if (open === ch) {
          if (balance[ch] !== 0) {
            balance[ch] = 0;
            len--;
            continue;
          }
        } else if (balance[ch] < 0) {
          balance[ch]++;
          len--;
          continue;
        }
      }
      break;
    }
    return len;
  },
  normalize(match: { url: string }) {
    match.url = "http://" + match.url;
  },
});
md.validateLink = () => true;

md.core.ruler.after("linkify", "linkify-cjk-trim", (state) => {
  for (const blockToken of state.tokens) {
    if (blockToken.type !== "inline" || !blockToken.children) continue;
    const children = blockToken.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const token = children[i];
      if (token.type !== "link_open" || token.markup !== "linkify") continue;
      const textToken = children[i + 1];
      if (!textToken || textToken.type !== "text") continue;
      const displayText = textToken.content;
      let cjkIdx = displayText.length;
      while (cjkIdx > 0 && CJK_RE.test(displayText[cjkIdx - 1])) cjkIdx--;
      if (cjkIdx <= 0 || cjkIdx === displayText.length) continue;
      const trimmedDisplay = displayText.slice(0, cjkIdx);
      const cjkTail = displayText.slice(cjkIdx);
      const href = token.attrGet("href") ?? "";
      const prefixLen = href.indexOf(displayText);
      const hrefPrefix = prefixLen > 0 ? href.slice(0, prefixLen) : "";
      token.attrSet("href", hrefPrefix + trimmedDisplay);
      textToken.content = trimmedDisplay;
      for (let j = i + 1; j < children.length; j++) {
        if (children[j].type === "link_close") {
          const tailToken = new state.Token("text", "", 0);
          tailToken.content = cjkTail;
          children.splice(j + 1, 0, tailToken);
          break;
        }
      }
    }
  }
});

// QR links often return image/png without an image extension. Inspect parsed
// links, so code examples and incomplete streamed Markdown never become images.
// Keep the destination unchanged; never generate a different payment QR code.
md.core.ruler.after("linkify-cjk-trim", "qr-link-previews", (state) => {
  if (!state.env?.localFiles) return;
  const images = new Set<string>();
  const links = new Map<string, string>();
  for (const block of state.tokens)
    for (const [index, token] of (block.children ?? []).entries()) {
      if (token.type === "image") images.add(token.attrGet("src") ?? "");
      if (token.type !== "link_open") continue;
      const children = block.children!;
      let label = "";
      for (
        let next = index + 1;
        next < children.length && children[next].type !== "link_close";
        next++
      ) {
        if (children[next].type === "text") label += children[next].content;
      }
      const href = token.attrGet("href") ?? "";
      try {
        const url = new URL(href);
        if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
        if (
          !/(?:二维码|\bqr(?:[\s_-]*code)?\b)/iu.test(label) &&
          !/(?:^|[/_.-])qr[_.-]?code(?:[/_.-]|$)/iu.test(url.pathname)
        )
          continue;
        links.set(href, label || "QR code");
      } catch {
        /* Relative, local and non-web destinations are not QR previews. */
      }
    }
  state.env.qrPreviews = [...links].filter(([href]) => !images.has(href)).slice(0, 4);
});

export function localFileLabel(path: string): string {
  const value = path.replace(/\/+$/, "");
  return value.slice(value.lastIndexOf("/") + 1) || path;
}

// Show a filename for local links; retain full paths in the Host marker and title.
// Link prose and inline code without touching external links or fenced code.
md.core.ruler.after("linkify-cjk-trim", "local-file-links", (state) => {
  if (!state.env?.localFiles) return;
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    let linkDepth = 0;
    let localLinkDepth = 0;
    block.children = block.children.flatMap((token) => {
      if (token.type === "link_open") {
        linkDepth++;
        const href = token.attrGet("href") || "";
        const path =
          localFilePathFromHref(href) ??
          (state.env?.imageContext ? relativeSessionFilePathFromHref(href) : null);
        if (path && !localLinkDepth) {
          localLinkDepth = linkDepth;
          const label = new state.Token("text", "", 0);
          label.content = localFileLabel(path);
          return [token, label];
        }
      }
      if (token.type === "link_close") {
        if (linkDepth === localLinkDepth) localLinkDepth = 0;
        linkDepth--;
      }
      if (localLinkDepth) return [];
      if (token.type === "image") {
        const src = token.attrGet("src") ?? "";
        if (
          src.includes("/managed-files/") &&
          typeof window !== "undefined" &&
          managedAgentFileFromHref(src, window.location.href)
        ) {
          token.meta = { managedFile: true, inLink: linkDepth > 0 };
        }
        return [token];
      }
      if (linkDepth || (token.type !== "text" && token.type !== "code_inline")) return [token];
      const links = findLocalFileLinks(token.content, token.type === "code_inline");
      if (!links.length) return [token];
      const result = [];
      let offset = 0;
      const part = (value: string) => {
        const child = new state.Token(token.type, token.tag, 0);
        child.content = value;
        child.markup = token.markup;
        return child;
      };
      for (const link of links) {
        if (link.start > offset) result.push(part(token.content.slice(offset, link.start)));
        const open = new state.Token("link_open", "a", 1);
        open.attrSet("href", "#");
        open.attrSet("data-local-path", encodeURIComponent(link.path));
        open.attrSet("title", link.path);
        result.push(open, part(localFileLabel(link.path)), new state.Token("link_close", "a", -1));
        offset = link.end;
      }
      if (offset < token.content.length) result.push(part(token.content.slice(offset)));
      return result;
    });
  }
});

// For a gallery made entirely of headings followed by a single managed
// image each, keep the headings as file links above the thumbnail row. Leave
// prose, formatted headings and distinct image descriptions untouched.
md.core.ruler.after("local-file-links", "managed-image-captions", (state) => {
  const blocks = state.tokens;
  if (
    !state.env?.localFiles ||
    blocks[0]?.type !== "heading_open" ||
    !state.src.includes("/managed-files/")
  )
    return;
  const captions: typeof blocks = [];
  // Each top-level heading and paragraph has open, inline and close tokens.
  for (let i = 0; i < blocks.length; i += 6) {
    const [heading, title, , paragraph, body] = blocks.slice(i, i + 6);
    if (
      heading.type !== "heading_open" ||
      paragraph?.type !== "paragraph_open" ||
      title.children?.length !== 1 ||
      body.children?.length !== 1
    )
      return;
    const label = title.children[0],
      image = body.children[0];
    if (label.type !== "text" || !image.meta?.managedFile) return;
    const alt = image.content.trim();
    if (alt && label.content !== alt && !label.content.endsWith(` ${alt}`)) return;
    if (captions.length) {
      const space = new state.Token("text", "", 0);
      space.content = "\u2003";
      captions.push(space);
    }
    const open = new state.Token("link_open", "a", 1);
    open.attrSet("href", image.attrGet("src")!);
    captions.push(open, label, new state.Token("link_close", "a", -1));
  }
  blocks[4].children = captions;
  state.tokens = blocks.slice(3, 6);
});

md.use(markdownItTaskLists, { enabled: false, label: false });
md.core.ruler.after("github-task-lists", "task-list-allowlist", (state) => {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    if (tokens[i].type !== "inline" || !tokens[i].children) continue;
    if (tokens[i - 1].type !== "paragraph_open") continue;
    if (tokens[i - 2].type !== "list_item_open") continue;
    const cls = tokens[i - 2].attrGet("class") ?? "";
    if (!cls.includes("task-list-item")) continue;
    for (const child of tokens[i].children!) {
      if (child.type === "html_inline" && /^<input\s/i.test(child.content)) {
        child.meta = { taskListPlugin: true };
        break;
      }
    }
  }
});

md.renderer.rules.html_block = (tokens, idx) => escapeHtml(tokens[idx].content) + "\n";
md.renderer.rules.html_inline = (tokens, idx) => {
  const token = tokens[idx];
  if (token.meta?.taskListPlugin === true) return token.content;
  return escapeHtml(token.content);
};
md.renderer.rules.image = (tokens, idx, _options, env) => {
  const token = tokens[idx];
  const ref = token.attrGet("src")?.trim() ?? "";
  // Parsed text includes escaped punctuation without its Markdown backslashes.
  const label =
    token.children?.map((child) => (child.type === "softbreak" ? " " : child.content)).join("") ??
    token.content;
  const alt = normalizeMarkdownImageLabel(label);
  // ChatPublishedMedia loads the checked preview. Keep a Finder link in the
  // body even if the file is unavailable, without nesting it in another link.
  if (token.meta?.managedFile) {
    return token.meta.inLink
      ? escapeHtml(alt)
      : `<a href="${escapeHtml(ref)}">${escapeHtml(alt)}</a>`;
  }
  let decoded = ref;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(ref)) {
    try {
      decoded = decodeURIComponent(ref);
    } catch {
      return escapeHtml(alt);
    }
  }
  const src = mediaRefToSrc(decoded, env?.localFiles ? env.imageContext : undefined);
  if (!src) return escapeHtml(alt);
  return `<img class="markdown-inline-image" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" title="${escapeHtml(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
};

// Syntax-highlight a code block with highlight.js (common-languages bundle).
// Only highlight when the fence names a grammar we know; otherwise return escaped
// plain text (no highlightAuto — it's slow and mis-detects short snippets). hljs
// emits <span class="hljs-*"> which the DOMPurify allowlist already permits.
function highlightCode(text: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    const cacheable = text.length <= HIGHLIGHT_CACHE_MAX_CHARS;
    const cacheKey = cacheable ? `${lang}\0${text}` : "";
    if (cacheable) {
      const cached = highlightCache.get(cacheKey);
      if (cached !== undefined) {
        highlightCache.delete(cacheKey);
        highlightCache.set(cacheKey, cached);
        return cached;
      }
    }
    try {
      const value = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      if (cacheable) {
        highlightCache.set(cacheKey, value);
        if (highlightCache.size > HIGHLIGHT_CACHE_LIMIT) {
          const oldest = highlightCache.keys().next().value;
          if (oldest !== undefined) highlightCache.delete(oldest);
        }
      }
      return value;
    } catch {
      /* unknown grammar edge case — fall back to escaped plain text */
    }
  }
  return escapeHtml(text);
}
function renderCodeChrome(text: string, lang: string): string {
  const langClass = lang ? ` class="hljs language-${escapeHtml(lang)}"` : ` class="hljs"`;
  const safeText = escapeHtml(text); // raw text for the copy button's data-code
  const codeBlock = `<pre><code${langClass}>${highlightCode(text, lang)}</code></pre>`;
  const langLabel = lang ? `<span class="code-block-lang">${escapeHtml(lang)}</span>` : "";
  const copyBtn = `<button type="button" class="code-block-copy" data-code="${safeText}" aria-label="Copy code"><span class="code-block-copy__idle">${i18n.t("markdown.copy")}</span><span class="code-block-copy__done">${i18n.t("markdown.copied")}</span></button>`;
  const header = `<div class="code-block-header">${langLabel}${copyBtn}</div>`;
  const trimmed = text.trim();
  const isJson =
    lang === "json" ||
    (!lang &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))));
  if (isJson) {
    const lineCount = text.split("\n").length;
    const label = lineCount > 1 ? i18n.t("markdown.jsonLines", { count: lineCount }) : "JSON";
    return `<details class="json-collapse"><summary>${label}</summary><div class="code-block-wrapper">${header}${codeBlock}</div></details>`;
  }
  return `<div class="code-block-wrapper">${header}${codeBlock}</div>`;
}
// A ```html fence renders as a live, sandboxed preview (upgraded client-side by
// lib/htmlArtifacts.ts). Until that upgrader runs — or on any surface that never
// installs it — the fallback code block stays visible, so the
// HTML is never silently swallowed. The raw source is URI-encoded into data-html:
// encodeURIComponent output is attribute-safe and survives DOMPurify as data-*.
export type HtmlArtifactPolicy = "source" | { mode: "legacy-preview"; scope: string };
function renderHtmlArtifact(text: string, scope: string): string {
  return `<div class="chat-html-artifact" data-html-scope="${escapeHtml(scope)}" data-html="${encodeURIComponent(text)}">${renderCodeChrome(text, "html")}</div>`;
}
// A ```html block becomes a live preview ONLY when it's a self-contained,
// runnable document — it has a doctype / <html>, or brings its own <script> or
// <style>. Plain HTML snippets (documentation markup an agent is *showing*, not
// demoing) stay a normal highlighted code block, so previews don't mis-fire.
const RUNNABLE_HTML_RE = /<!doctype\s|<html[\s>]|<script[\s>]|<style[\s>]/i;
function isRunnableHtml(lang: string, body: string): boolean {
  return lang.toLowerCase() === "html" && RUNNABLE_HTML_RE.test(body);
}

// Use the Markdown parser's line ranges so quoted examples and longer outer
// fences keep their literal meaning. Keep the transcript itself intact.
export function separateChatHtmlCards(
  markdown: string,
): { prose: string; cards: { html: string }[] } | null {
  if (markdown.length > MARKDOWN_PARSE_LIMIT || !/(?:`{3,}|~{3,})\s*html\b/i.test(markdown))
    return null;
  const input = markdown.trim().replace(/\r\n?/g, "\n");
  const tokens = md.parse(input, {});
  const lines = input.split("\n");
  const prose: string[] = [],
    cards: { html: string }[] = [];
  let start = 0;
  for (const token of tokens) {
    if (
      token.type !== "fence" ||
      !token.map ||
      !isRunnableHtml(token.info.trim().split(/\s+/)[0], token.content)
    )
      continue;
    prose.push(...lines.slice(start, token.map[0]), "");
    cards.push({ html: token.content });
    start = token.map[1];
  }
  return cards.length ? { prose: prose.concat(lines.slice(start)).join("\n").trim(), cards } : null;
}
md.renderer.rules.fence = (tokens, idx, _options, env) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0] || "";
  const body = token.content;
  const policy: HtmlArtifactPolicy = env?.htmlArtifactPolicy || "source";
  if (
    policy !== "source" &&
    policy.mode === "legacy-preview" &&
    policy.scope &&
    isRunnableHtml(lang, body)
  )
    return renderHtmlArtifact(body, policy.scope);
  return renderCodeChrome(body, lang);
};
md.renderer.rules.code_block = (tokens, idx) => renderCodeChrome(tokens[idx].content, "");

function renderEscapedPlainTextHtml(value: string): string {
  return `<div class="markdown-plain-text-fallback">${escapeHtml(value.replace(/\r\n?/g, "\n"))}</div>`;
}

export function managedAgentFileLinksInMarkdown(parts: readonly string[], currentHref: string) {
  const files = new Map<string, NonNullable<ReturnType<typeof managedAgentFileFromHref>>>();
  for (const part of parts) {
    if (!part.includes("/managed-files/")) continue;
    const input = part.trim();
    if (input.length > MARKDOWN_PARSE_LIMIT) continue;
    try {
      for (const block of md.parse(input, {}))
        for (const token of block.children ?? []) {
          const href =
            token.type === "link_open"
              ? token.attrGet("href")
              : token.type === "image"
                ? token.attrGet("src")
                : null;
          if (!href) continue;
          const file = managedAgentFileFromHref(href, currentHref);
          if (file) files.set(JSON.stringify([file.backend, file.agentId, file.fileId]), file);
        }
    } catch {
      /* A Markdown fallback cannot supply clickable file links. */
    }
  }
  return files;
}

export interface SessionImageLink {
  src: string;
  label: string;
  ref: string;
}

function canonicalSessionImageKey(ref: string, imageContext: AgentMediaContext): string | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const local = localFilePathFromHref(trimmed);
  if (local) return mediaRefToSrc(local, imageContext);
  const rel = relativeSessionFilePathFromHref(trimmed);
  if (rel) return mediaRefToSrc(rel, imageContext);
  return mediaRefToSrc(trimmed, imageContext);
}

const IMAGE_LINK_HINT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)|%/i;
const EMPTY_SESSION_IMAGE_LINKS: SessionImageLink[] = [];

export function hasSessionImageLinkCandidate(text: string): boolean {
  return (text.includes("](") || text.includes("]:")) && IMAGE_LINK_HINT_RE.test(text);
}

/** Extract explicit Markdown links to local images in an assistant reply, deduplicated against inline/MEDIA images. */
export function sessionImageLinksInMarkdown(
  parts: readonly string[],
  imageContext?: AgentMediaContext,
): SessionImageLink[] {
  if (!imageContext || !parts.length) return EMPTY_SESSION_IMAGE_LINKS;
  let hasCandidate = false;
  for (const part of parts) {
    if (part && hasSessionImageLinkCandidate(part)) {
      hasCandidate = true;
      break;
    }
  }
  if (!hasCandidate) return EMPTY_SESSION_IMAGE_LINKS;
  const cacheable = parts.length === 1 && parts[0].length <= MARKDOWN_CACHE_MAX_CHARS;
  const cacheKey = cacheable
    ? `${imageContext.backendId}\0${imageContext.sessionKey}\0${parts[0]}`
    : "";
  if (cacheable) {
    const cached = sessionImageLinksCache.get(cacheKey);
    if (cached !== undefined) {
      sessionImageLinksCache.delete(cacheKey);
      sessionImageLinksCache.set(cacheKey, cached);
      return cached;
    }
  }
  const alreadyRendered = new Set<string>();
  const parsedTokens: ReturnType<typeof md.parse>[] = [];
  for (const part of parts) {
    if (!part || !(part.includes("](") || part.includes("]:"))) continue;
    const input = part.trim();
    if (!input || input.length > MARKDOWN_PARSE_LIMIT) continue;
    for (const src of extractAgentMedia(input, imageContext).srcs) {
      alreadyRendered.add(src);
      const queryStart = src.indexOf("?");
      if (queryStart >= 0) {
        const refParam = new URLSearchParams(src.slice(queryStart + 1)).get("ref");
        const canonical = refParam ? canonicalSessionImageKey(refParam, imageContext) : null;
        if (canonical) alreadyRendered.add(canonical);
      }
    }
    try {
      const tokens = md.parse(input, {});
      parsedTokens.push(tokens);
      for (const block of tokens) {
        for (const token of block.children ?? []) {
          if (token.type !== "image") continue;
          const rawSrc = token.attrGet("src")?.trim() ?? "";
          let decoded = rawSrc;
          if (!/^[a-z][a-z0-9+.-]*:/i.test(rawSrc)) {
            try {
              decoded = decodeURIComponent(rawSrc);
            } catch {
              continue;
            }
          }
          const key = canonicalSessionImageKey(decoded, imageContext);
          if (key) alreadyRendered.add(key);
        }
      }
    } catch {
      /* A Markdown fallback cannot supply image link previews. */
    }
  }
  const seen = new Set<string>();
  const results: SessionImageLink[] = [];
  for (const tokens of parsedTokens) {
    for (const block of tokens) {
      const children = block.children ?? [];
      for (let i = 0; i < children.length; i++) {
        const token = children[i];
        if (token.type !== "link_open") continue;
        if (children[i + 1]?.type === "image" && children[i + 2]?.type === "link_close") continue;
        const href = token.attrGet("href") ?? "";
        const resolvedRef = localFilePathFromHref(href) ?? relativeSessionFilePathFromHref(href);
        if (!resolvedRef) continue;
        const src = mediaRefToSrc(resolvedRef, imageContext);
        if (!src || alreadyRendered.has(src) || seen.has(src)) continue;
        seen.add(src);
        results.push({ src, label: localFileLabel(resolvedRef), ref: resolvedRef });
      }
    }
  }
  const finalResults = results.length ? results : EMPTY_SESSION_IMAGE_LINKS;
  if (cacheable) {
    sessionImageLinksCache.set(cacheKey, finalResults);
    if (sessionImageLinksCache.size > SESSION_IMAGE_LINKS_CACHE_LIMIT) {
      const oldest = sessionImageLinksCache.keys().next().value;
      if (oldest !== undefined) sessionImageLinksCache.delete(oldest);
    }
  }
  return finalResults;
}

const SIMPLE_PROSE_RE = /^[\p{L}\p{M}\p{N} ,!?，。！？、：；·（）“”‘’《》【】「」『』—…]+\.?$/u;

export function toSanitizedMarkdownHtml(
  markdown: string,
  localFiles = false,
  imageContext?: AgentMediaContext,
  htmlArtifactPolicy: HtmlArtifactPolicy = "source",
  showLinkIcons = true,
  inspirationSources?: InspirationCitation[],
): string {
  const input = markdown.trim();
  if (!input) return "";
  // A single paragraph of ordinary prose has no Markdown tokens, links or
  // file references. Keep the same HTML (including markdown-it's newline)
  // without running two parsers for every short bubble opened from history.
  if (
    input.length <= MARKDOWN_PARSE_LIMIT &&
    SIMPLE_PROSE_RE.test(input) &&
    !/^\d{1,9}\.$/u.test(input)
  ) {
    return `<p>${escapeHtml(input)}</p>\n`;
  }
  installHooks();
  const imgKey = imageContext ? `${imageContext.backendId}\x1f${imageContext.sessionKey}` : "";
  const artKey = htmlArtifactPolicy === "source" ? "s" : `l\x1f${htmlArtifactPolicy.scope}`;
  const citeKey = inspirationSources?.length ? JSON.stringify(inspirationSources) : "";
  const cacheKey = `${localFiles ? "1" : "0"}\x1e${imgKey}\x1e${artKey}\x1e${showLinkIcons ? "1" : "0"}\x1e${citeKey}\x1e${input}`;
  if (input.length <= MARKDOWN_CACHE_MAX_CHARS) {
    const cached = getCachedMarkdown(cacheKey);
    if (cached !== null) return cached;
  }
  const truncated = truncateText(input, MARKDOWN_CHAR_LIMIT);
  const suffix = truncated.truncated
    ? i18n.t("markdown.truncated", { total: truncated.total, shown: truncated.text.length })
    : "";
  if (truncated.text.length > MARKDOWN_PARSE_LIMIT) {
    const sanitized = renderEscapedPlainTextHtml(`${truncated.text}${suffix}`);
    if (input.length <= MARKDOWN_CACHE_MAX_CHARS) setCachedMarkdown(cacheKey, sanitized);
    return sanitized;
  }
  let rendered: string;
  try {
    const env = {
      localFiles,
      imageContext,
      htmlArtifactPolicy,
      showLinkIcons,
      inspirationSources,
      qrPreviews: [] as [string, string][],
    };
    rendered = md.render(`${truncated.text}${suffix}`, env);
    for (const [src, label] of env.qrPreviews)
      rendered += `<img class="markdown-inline-image markdown-qr-preview" src="${escapeHtml(src)}" alt="${escapeHtml(label)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  } catch (err) {
    console.warn("[markdown] md.render failed, falling back to plain text:", err);
    rendered = `<pre class="code-block">${escapeHtml(`${truncated.text}${suffix}`)}</pre>`;
  }
  const sanitized = DOMPurify.sanitize(rendered, sanitizeOptions);
  if (input.length <= MARKDOWN_CACHE_MAX_CHARS) setCachedMarkdown(cacheKey, sanitized);
  return sanitized;
}

// Thinking/reasoning text → italic markdown with a "Reasoning" prefix, matching
// the upstream formatReasoningMarkdown() shape.
export function formatReasoningMarkdown(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const body = lines.filter(Boolean).map((l) => `_${l}_`);
  return [`_${i18n.t("markdown.reasoningPrefix")}_`, ...body].join("\n");
}
