import { useCallback, useSyncExternalStore } from "react";
import type { ChatSelectionAnchor } from "../types";
import i18n from "../i18n";
import { parseChatAnnotations, type ChatAnnotation } from "./chatAnnotations";

export interface ChatExcerpt extends ChatSelectionAnchor, ChatAnnotation {
  id: string;
  sent: boolean;
}
export type AskAboutExcerpt = (anchor: ChatSelectionAnchor, text: string) => void;
export interface ExcerptSource {
  scope: string;
  eventId: string;
  part: number;
  background?: boolean;
}

export function excerptAttributes(source?: ExcerptSource) {
  return (
    source && {
      "data-excerpt-scope": source.scope,
      "data-excerpt-event": source.eventId,
      "data-excerpt-part": source.part,
      "data-excerpt-background": source.background || undefined,
    }
  );
}

export function readableAnnotationText(text: string, parsed = parseChatAnnotations(text)): string {
  if (!parsed) return text;
  const indent = (value: string) =>
    value
      .split("\n")
      .map((line) => (line ? "   " + line : ""))
      .join("\n");
  const rows = parsed.notes.map((note) => {
    const source = `${note.number}. ${i18n.t("excerpt.source")}\n${indent(note.text)}`;
    return note.comment
      ? `${source}\n\n   ${i18n.t("excerpt.userComment")}\n${indent(note.comment)}`
      : source;
  });
  return [parsed.body, ...rows].filter(Boolean).join("\n\n");
}

const prefix = "shoggoth.chat.excerpts.v1:";
const empty: ChatExcerpt[] = [];
const cache = new Map<string, ChatExcerpt[]>();
const listeners = new Set<() => void>();
function changed() {
  for (const listener of listeners) listener();
}

function numberDraftExcerpts(items: ChatExcerpt[]): ChatExcerpt[] {
  let number = 0;
  return items.map((item) => {
    if (item.sent) return item;
    number += 1;
    return item.number === number ? item : { ...item, number };
  });
}

export function readChatExcerpts(scope: string | null): ChatExcerpt[] {
  if (!scope) return empty;
  const cached = cache.get(scope);
  if (cached) return cached;
  let items = empty;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(prefix + scope) || "[]");
    if (Array.isArray(raw))
      items = numberDraftExcerpts(
        raw.filter(
          (item) =>
            item &&
            typeof item.id === "string" &&
            typeof item.text === "string" &&
            typeof item.comment === "string" &&
            typeof item.eventId === "string" &&
            Number.isSafeInteger(item.part) &&
            Number.isSafeInteger(item.number) &&
            Number.isSafeInteger(item.start) &&
            Number.isSafeInteger(item.end) &&
            item.start >= 0 &&
            item.end > item.start &&
            typeof item.sent === "boolean",
        ),
      );
  } catch {
    /* The current window can still keep its draft if storage is unavailable. */
  }
  cache.set(scope, items);
  return items;
}
function update(scope: string, apply: (items: ChatExcerpt[]) => ChatExcerpt[]) {
  const items = numberDraftExcerpts(apply(readChatExcerpts(scope)));
  cache.set(scope, items);
  try {
    if (items.length) localStorage.setItem(prefix + scope, JSON.stringify(items));
    else localStorage.removeItem(prefix + scope);
  } catch {
    /* Keep the complete in-memory copy. */
  }
  changed();
}
function storage(event: StorageEvent) {
  if (event.key === null) cache.clear();
  else if (event.key.startsWith(prefix)) cache.delete(event.key.slice(prefix.length));
  else return;
  changed();
}
function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", storage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", storage);
  };
}

export function useChatExcerpts(scope: string | null) {
  const snapshot = useCallback(() => readChatExcerpts(scope), [scope]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export function saveExcerpt(
  scope: string,
  anchor: ChatSelectionAnchor,
  text: string,
  comment: string,
  id?: string,
) {
  update(scope, (items) =>
    id
      ? items.map((item) => (item.id === id && !item.sent ? { ...item, comment } : item))
      : [...items, { ...anchor, text, comment, sent: false, id: crypto.randomUUID(), number: 0 }],
  );
}
export function removeExcerpt(scope: string, id: string) {
  update(scope, (items) => items.filter((item) => item.id !== id || item.sent));
}
export function markExcerptsSent(
  scope: string,
  items: (Pick<ChatExcerpt, "id" | "comment"> & { number?: number })[],
) {
  if (!items.length) return;
  const submitted = new Map(items.map((item) => [item.id, item]));
  update(scope, (current) =>
    current.map((item) => {
      const note = submitted.get(item.id);
      return !item.sent && note?.comment === item.comment
        ? { ...item, sent: true, number: note.number ?? item.number }
        : item;
    }),
  );
}
// A definitive refusal restores the exact selection chips as well as the typed body.
export function restoreExcerptDraft(scope: string, outgoing: string) {
  const current = readChatExcerpts(scope);
  const parsed = parseChatAnnotations(outgoing, current);
  if (!parsed) return outgoing;
  const matched = parsed.notes.map((note) =>
    current.find(
      (item) =>
        item.sent &&
        item.number === note.number &&
        (!note.id || item.id === note.id) &&
        item.text === note.text &&
        item.comment === note.comment,
    ),
  );
  if (!matched.every(Boolean)) return outgoing;
  const restored = new Set(matched);
  update(scope, (items) =>
    items.map((item) => (restored.has(item) ? { ...item, sent: false } : item)),
  );
  return parsed.body;
}
