import { legacyWatchHeader } from "./groupReply";
import {
  watchCardKinds,
  type GroupChatMessage,
  type WatchFile,
  type WatchMessageDetails,
} from "../types";

export function watchSourceHref(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function legacyWatchBody(text: string, source?: (label: string, url: string) => void) {
  if (!legacyWatchHeader.test(text)) return text;
  return text
    .replace(legacyWatchHeader, "")
    .replace(
      /^(?:(.+) · )?(.+?) \[打开邮件\]\(<([^>]+)>\)[ \t]*$/gmu,
      (_line, label: string, note: string, url: string) => {
        source?.(label || "", url);
        return note;
      },
    )
    .replace(/^\[来源\]\(<([^>]+)>\)[ \t]*$/gmu, (_line, url: string) => {
      source?.("", url);
      return "";
    })
    .replace(/https:\/\/[^\s<>，。！？]+$/u, (url) => {
      source?.("", url);
      return "";
    })
    .trim();
}

// Only a Service-marked literal envelope is a mail body. Keep the full wire
// text for quoting/copying, but never interpret its contents as Agent media.
function originalBody(text: string) {
  const fence = /\n(`{3,})$/u.exec(text);
  if (!fence) return;
  const opening = fence[1] + "text\n";
  const start = text.lastIndexOf(opening, fence.index);
  if (start < 0 || (start > 0 && text.slice(start - 2, start) !== "\n\n")) return;
  const body = text.slice(start + opening.length, fence.index);
  if (body.includes(fence[1])) return;
  return { intro: text.slice(0, start).trimEnd(), text: body };
}

// Old deliveries kept their title and sources in Markdown. Project them only
// for authenticated watch messages so ordinary dialogue keeps its original text.
export function watchMessage(
  text: string,
  notice?: Partial<WatchMessageDetails>,
  files?: unknown,
): { text: string; details: WatchMessageDetails } {
  const name = typeof notice?.title === "string" ? notice.title : "";
  if (notice?.action === "agent_run" || Array.isArray(notice?.sources)) {
    const sources = (Array.isArray(notice.sources) ? notice.sources : []).filter(
      (source) =>
        source &&
        typeof source.label === "string" &&
        (!source.detail || typeof source.detail === "string"),
    );
    const { cardKind, watchId } = notice;
    const card =
      cardKind &&
      watchCardKinds.includes(cardKind) &&
      typeof watchId === "string" &&
      /^watch-[a-f0-9]{64}$/.test(watchId)
        ? { cardKind, watchId }
        : {};
    // The Agent already authored the response. A legacy header or connector
    // footer can legitimately occur inside quoted material.
    if (notice.action === "agent_run") {
      const attachments = Array.isArray(files)
        ? files.filter(
            (file): file is WatchFile =>
              file &&
              typeof file.id === "string" &&
              typeof file.url === "string" &&
              typeof file.name === "string" &&
              file.name.trim() &&
              typeof file.mimeType === "string" &&
              Number.isSafeInteger(file.size) &&
              file.size >= 0,
          )
        : [];
      return {
        text,
        details: {
          title: name,
          sources,
          ...card,
          action: notice.action,
          ...(notice.original === true && { quotedBody: originalBody(text) }),
          ...(attachments.length && { files: attachments }),
          ...(typeof notice.supplementOf === "string" &&
            /^notice-[a-f0-9]{64}$/u.test(notice.supplementOf) && {
              supplementOf: notice.supplementOf,
            }),
        },
      };
    }
    return { text, details: { title: name, sources, ...card } };
  }
  const title = name || legacyWatchHeader.exec(text)?.[1].replace(/\\([^\s])/gu, "$1") || "";
  const sources: WatchMessageDetails["sources"] = [];
  let body = legacyWatchBody(text, (label, value) => {
    const href = watchSourceHref(value.replace(/\\([_()*])/gu, "$1"));
    if (href) {
      const url = new URL(href);
      const commit =
        url.hostname === "github.com" &&
        url.pathname.match(/^\/([^/]+\/[^/]+)\/commit\/([a-f\d]{7,64})\/?$/iu);
      sources.push({
        label:
          label || (commit ? `GitHub · ${commit[1]} · ${commit[2].slice(0, 7)}` : url.hostname),
        href,
      });
    }
  });
  // Early connector deliveries ended with a provider/account/trigger line.
  // Keep the originally observed text while moving its source beside the other sources.
  const connector =
    legacyWatchHeader.test(text) &&
    /\n\nComposio · ([a-z][a-z0-9_-]*) · ([A-Z][A-Z0-9_\\]*)$/u.exec(body);
  if (connector) {
    const [, account, trigger] = connector;
    sources.push({
      label:
        "Composio · " + (account === "gmail" ? "Gmail" : account === "github" ? "GitHub" : account),
    });
    body = body.slice(0, connector.index).trimEnd();
    if (
      trigger.replaceAll("\\", "") === "GMAIL_NEW_GMAIL_MESSAGE" &&
      /^subject · [^\n]+$/u.test(body)
    )
      body = body.slice("subject · ".length);
  }
  return { text: body, details: { title, sources } };
}

export function groupWatchMessage(message: GroupChatMessage, text = message.body) {
  return message.author.kind === "member" && message.origin?.watchId
    ? watchMessage(text, message.watchDetails)
    : undefined;
}
