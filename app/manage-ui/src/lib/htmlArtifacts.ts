// Upgrade markdown.ts's ```html placeholders into sandboxed, auto-height iframes
// — a local re-creation of the claude.ai inline-widget host (show_widget).
//
// A placeholder (`div.chat-html-artifact[data-html]`) renders as a plain code
// block until this runs, so any surface that doesn't install the upgrader simply
// shows the source — the HTML is never swallowed. On mount the raw HTML is wrapped
// into a full document we control, and rendered in an iframe that mirrors the real
// host's guarantees:
//
//   · sandbox="allow-scripts" ONLY (no allow-same-origin): the frame runs its own
//     JS/animation but cannot reach the parent DOM, storage, cookies, or the
//     loopback gateway identity.
//   · a strict CSP on the preview document's HTTP response: default-src 'none',
//     connect-src 'none' (fetch/XHR/WS silently fail), scripts/styles inline +
//     a CDN allowlist (cdnjs / jsdelivr / unpkg). Network egress is truly locked.
//   · theme tokens injected so a widget follows the app's light/dark mode — the
//     same --ui-* values the app uses, plus --text-primary/--bg/--accent aliases,
//     with color-scheme kept in sync live when the user toggles the theme.
//   · a one-way reverse channel: window.sendPrompt(text) posts back to the parent,
//     which forwards it to the chat composer (registered via setSendPromptHandler).
//   · content-adaptive height, reported from inside the frame via postMessage.
//
// Mounting waits for the DOM to go quiet (MOUNT_SETTLE_MS) so a still-streaming
// message — React rewrites the bubble's innerHTML on every delta — isn't mounted
// mid-stream and restarted repeatedly.

import {
  CHAT_WIDGET_MAX_HEIGHT,
  CHAT_WIDGET_PROMPT_RATE_WINDOW_MS,
  consumeChatWidgetPromptRate,
  isOwnedChatWidgetWindowMessage,
  normalizeChatWidgetPrompt,
} from "./chatWidget";

let installed = false;
let sendPromptHandler: ((text: string, scope: string) => void) | null = null;
let currentScope: string | null = null;
const promptTimestampsByScope = new Map<string, number[]>();

function pruneExpiredPromptBuckets(now: number): void {
  const cutoff = now - CHAT_WIDGET_PROMPT_RATE_WINDOW_MS;
  for (const [scope, timestamps] of promptTimestampsByScope) {
    if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
      promptTimestampsByScope.delete(scope);
    }
  }
}

export function setHtmlArtifactScope(scope: string | null): void {
  currentScope = scope;
  pruneExpiredPromptBuckets(Date.now());
  document.querySelectorAll<HTMLElement>(".chat-html-artifact[data-mounted]").forEach(el => {
    if (el.dataset.htmlScope === scope) return;
    el.querySelector("iframe.chat-html-frame")?.remove();
    el.removeAttribute("data-mounted");
  });
  if (scope) sweep();
}
// data-html values already mounted once. When the chat list re-renders (optimistic
// send → assistant pending → error swap), React rebuilds a bubble's DOM into a fresh
// source-view placeholder; without this, each rebuild flashes source→preview again.
// A known key re-mounts synchronously (before paint), so re-renders don't flicker.
const mountedKeys = new Set<string>();
const pendingFrames = new WeakSet<HTMLIFrameElement>();

type ReaderBinding = {
  html: string;
  scope: string;
  // Only a pinned document can hand a draft back to its original chat.
  onDraft?: (text: string) => void;
  onSent?: () => void;
};
const readerFrames = new WeakMap<HTMLIFrameElement, ReaderBinding>();

export function registerHtmlReader(frame: HTMLIFrameElement, binding: ReaderBinding) {
  installHtmlArtifacts();
  readerFrames.set(frame, binding);
  pendingFrames.add(frame);
  return () => {
    readerFrames.delete(frame);
    pendingFrames.delete(frame);
  };
}

const MOUNT_SETTLE_MS = 350;
const MIN_H = 60;
const INITIAL_H = 220;

// Theme tokens injected into every frame. light-dark() resolves against the
// color-scheme we stamp per the app's current theme; the frame's own <style>
// comes later in the document, so a widget that sets its own colors still wins.
function themeCss(theme: "light" | "dark"): string {
  return (
    `:root{color-scheme:${theme};` +
    "--bg:light-dark(#ffffff,#1f1f23);--surface:light-dark(#f3f3f3,#28282e);" +
    "--text-primary:light-dark(#1a1a1a,#e4e4e7);--text-secondary:light-dark(rgba(0,0,0,.5),rgba(255,255,255,.62));" +
    "--text-tertiary:light-dark(#7d8796,#a1a1aa);--border:light-dark(rgba(20,24,31,.12),rgba(228,230,235,.16));" +
    "--hairline:light-dark(rgba(20,24,31,.08),rgba(228,230,235,.1));--accent:light-dark(#2563eb,#60a5fa);" +
    "--success:light-dark(#047857,#34d399);--warning:light-dark(#b45309,#f59e0b);--error:light-dark(#b91c1c,#f87171);" +
    // app aliases so widgets can also use the exact --ui-* names the app ships
    "--ui-surface-1:var(--bg);--ui-surface-2:var(--surface);--ui-text-1:var(--text-primary);" +
    "--ui-text-2:var(--text-secondary);--ui-text-3:var(--text-tertiary);--ui-focus:var(--accent)}" +
    "html,body{background:var(--bg);color:var(--text-primary)}" +
    "body{margin:0;padding:16px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5}"
  );
}

// Runs FIRST (injected into <head>, before the widget's own scripts): the reverse
// channel + live theme sync must exist before widget code calls sendPrompt.
const HEAD_SCRIPT =
  "window.sendPrompt=function(t){try{parent.postMessage({__chatHtmlArtifact:'sendPrompt',text:String(t)},'*')}catch(_){}};" +
  "addEventListener('message',function(e){var d=e.data;if(d&&d.__chatHtmlArtifact==='theme'){var r=document.documentElement;r.style.colorScheme=d.theme;r.setAttribute('data-theme',d.theme)}});";
// Runs LAST (end of <body>): content-height reporting (needs the body laid out).
const BODY_SCRIPT = `(() => {
  const body = document.body;
  const root = document.documentElement;
  let scheduled = false;
  let lastHeight = 0;
  function report() {
    scheduled = false;
    const box = body.getBoundingClientRect();
    const bottomMargin = parseFloat(getComputedStyle(body).marginBottom) || 0;
    // root.scrollHeight has a viewport-sized floor. Only use it for overflow,
    // otherwise a previously expanded card could never shrink.
    const overflow = root.scrollHeight > root.clientHeight ? root.scrollHeight : 0;
    const height = Math.ceil(Math.max(box.top + scrollY + box.height + bottomMargin, body.scrollHeight, overflow));
    if (height === lastHeight) return;
    lastHeight = height;
    parent.postMessage({ __chatHtmlArtifact: "height", height }, "*");
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(report);
  }
  new ResizeObserver(schedule).observe(body);
  new MutationObserver(schedule).observe(body, { subtree: true, attributes: true, childList: true, characterData: true });
  addEventListener("resize", schedule);
  addEventListener("load", schedule, true);
  document.fonts.ready.then(schedule);
  schedule();
})();`;

function currentTheme(): "light" | "dark" {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

// Wrap the agent's HTML into a document we control: parse with the HTML5
// DOMParser so comments, rawtext tags, or attribute values cannot trap our
// <head> injections (charset + theme + bridge) or <body> height script, while
// the HTTP policy on /__chat-html-preview governs the whole document. Works
// whether the agent wrote a full document, an <html> without <head>, or a bare
// fragment.
export function buildPreviewDocument(rawHtml: string, theme: "light" | "dark"): string {
  if (typeof DOMParser === "undefined") {
    const head = `<meta charset="utf-8"><style>${themeCss(theme)}</style><script>${HEAD_SCRIPT}</script>`;
    const bodyScript = `<script>${BODY_SCRIPT}</script>`;
    const doctype = /^\s*<!doctype\s/i.test(rawHtml) ? "" : "<!doctype html>";
    const withEnd = (html: string) =>
      /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${bodyScript}</body>`) : html + bodyScript;
    const headOpen = rawHtml.match(/<head\b[^>]*>/i);
    if (headOpen) {
      const i = headOpen.index! + headOpen[0].length;
      return doctype + withEnd(rawHtml.slice(0, i) + head + rawHtml.slice(i));
    }
    const htmlOpen = rawHtml.match(/<html\b[^>]*>/i);
    if (htmlOpen) {
      const i = htmlOpen.index! + htmlOpen[0].length;
      return doctype + withEnd(`${rawHtml.slice(0, i)}<head>${head}</head>${rawHtml.slice(i)}`);
    }
    return `<!doctype html><html><head>${head}</head><body>${rawHtml}${bodyScript}</body></html>`;
  }

  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  const root = doc.documentElement;
  const head = doc.head ?? root.insertBefore(doc.createElement("head"), root.firstChild);
  const body = doc.body ?? root.appendChild(doc.createElement("body"));

  const charsetMeta = doc.createElement("meta");
  charsetMeta.setAttribute("charset", "utf-8");

  const style = doc.createElement("style");
  style.textContent = themeCss(theme);

  const headScript = doc.createElement("script");
  headScript.textContent = HEAD_SCRIPT;

  head.prepend(charsetMeta, style, headScript);

  const bodyScript = doc.createElement("script");
  bodyScript.textContent = BODY_SCRIPT;
  body.append(bodyScript);

  return `<!doctype html>${root.outerHTML}`;
}

function mountKey(el: HTMLElement) {
  return JSON.stringify([currentScope, el.dataset.htmlArtifactId ?? el.getAttribute("data-html")]);
}

function mount(el: HTMLElement) {
  if (!currentScope || el.dataset.htmlScope !== currentScope) return;
  el.setAttribute("data-mounted", "1");
  mountedKeys.add(mountKey(el));

  const iframe = document.createElement("iframe");
  iframe.className = "chat-html-frame";
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("loading", "lazy");
  iframe.setAttribute("title", "HTML preview");
  iframe.style.height = `${INITIAL_H}px`;
  pendingFrames.add(iframe);
  iframe.src = "/__chat-html-preview";

  el.insertBefore(iframe, el.firstChild);
}

function sweep() {
  document
    .querySelectorAll<HTMLElement>(".chat-html-artifact:not([data-mounted])")
    .forEach(mount);
}

// Sync pass (runs in the observer microtask, before paint): re-mount only
// placeholders whose content we've already mounted once — a re-render rebuilt the
// DOM. New/streaming content is left for the debounced sweep, so a half-typed
// ```html isn't mounted mid-stream.
function remountKnown() {
  document.querySelectorAll<HTMLElement>(".chat-html-artifact:not([data-mounted])").forEach((el) => {
    if (currentScope && mountedKeys.has(mountKey(el))) mount(el);
  });
}

// Registered by ChatPage so window.sendPrompt(text) inside a widget forwards to
// the chat composer (sends as if the user typed it, matching the real host).
export function setSendPromptHandler(fn: ((text: string, scope: string) => void) | null): void {
  sendPromptHandler = fn;
}

export function installHtmlArtifacts(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;

  let timer: number | undefined;
  const schedule = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(sweep, MOUNT_SETTLE_MS);
  };
  new MutationObserver((records) => {
    // Only scan when an added element subtree actually contains an unmounted
    // HTML artifact, avoiding whole-document querySelectorAll on every keystroke
    // or unrelated UI update.
    let foundUnmounted = false;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as HTMLElement;
        if (el.classList?.contains("chat-html-artifact") && !el.hasAttribute("data-mounted")) {
          foundUnmounted = true;
          break;
        }
        if (el.firstElementChild !== null && el.querySelector(".chat-html-artifact:not([data-mounted])")) {
          foundUnmounted = true;
          break;
        }
      }
      if (foundUnmounted) break;
    }
    if (!foundUnmounted) return;
    if (mountedKeys.size > 0) remountKnown(); // sync, before paint → re-renders of known artifacts don't flash source
    schedule(); // debounced → new/streaming artifacts mount once settled
  }).observe(document.body, { childList: true, subtree: true });

  // Messages from frames. A no-same-origin sandbox has an opaque origin, so match
  // the reporting frame by e.source, not by origin.
  window.addEventListener("message", (e) => {
    const d = e.data as { __chatHtmlArtifact?: string; height?: number; text?: string } | null;
    if (!d || typeof d.__chatHtmlArtifact !== "string") return;
    const frames = document.querySelectorAll<HTMLIFrameElement>("iframe.chat-html-frame");
    const fromOurFrame = Array.from(frames).find((f) =>
      f.contentWindow !== null
      && isOwnedChatWidgetWindowMessage(e.source, e.origin, f.contentWindow),
    );
    if (!fromOurFrame) return;
    const reader = readerFrames.get(fromOurFrame);
    const scope = reader?.scope ?? fromOurFrame.closest<HTMLElement>(".chat-html-artifact")?.dataset.htmlScope;
    if (!scope || (!reader?.onDraft && scope !== currentScope)) return;
    if (d.__chatHtmlArtifact === "ready") {
      const port = e.ports[0];
      if (!port || !pendingFrames.delete(fromOurFrame)) return;
      const raw = fromOurFrame.parentElement?.getAttribute("data-html") || "";
      port.postMessage(buildPreviewDocument(reader?.html ?? decodeURIComponent(raw), currentTheme()));
      port.close();
    } else if (d.__chatHtmlArtifact === "height") {
      if (reader) return; // The reader viewport scrolls inside the frame.
      if (typeof d.height !== "number" || !Number.isFinite(d.height) || d.height <= 0) return;
      const height = Math.max(MIN_H, Math.min(CHAT_WIDGET_MAX_HEIGHT, Math.ceil(d.height)));
      fromOurFrame.style.height = `${height}px`;
    } else if (d.__chatHtmlArtifact === "sendPrompt") {
      if (!reader?.onDraft && !sendPromptHandler) return;
      const text = normalizeChatWidgetPrompt(d.text, {
        documentVisible: document.visibilityState === "visible",
        documentFocused: document.hasFocus(),
        frameFocused: document.activeElement === fromOurFrame,
        userActivated: typeof navigator !== "undefined" && navigator.userActivation?.isActive === true,
      });
      if (!text) return;
      let timestamps = promptTimestampsByScope.get(scope);
      if (!timestamps) {
        timestamps = [];
        promptTimestampsByScope.set(scope, timestamps);
      }
      if (consumeChatWidgetPromptRate(timestamps, Date.now())) {
        if (reader?.onDraft) reader.onDraft(text);
        else {
          sendPromptHandler?.(text, scope);
          reader?.onSent?.();
        }
      }
    }
  });

  // Live theme sync: when the app flips data-theme on <html>, tell every frame.
  new MutationObserver(() => {
    const theme = currentTheme();
    document.querySelectorAll<HTMLIFrameElement>("iframe.chat-html-frame").forEach((f) => {
      f.contentWindow?.postMessage({ __chatHtmlArtifact: "theme", theme }, "*");
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  sweep(); // messages already in the DOM (e.g. loaded from history)
}
