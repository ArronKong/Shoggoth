import { useEffect, useState } from "react";
import { isPageId } from "./chatUiContent";

export type HtmlPageSource = { html: string; scope: string; backend: string };
export type PageMetadata = {
  id: string;
  title: string;
  revision: number;
  htmlPage?: HtmlPageSource;
};
export const isHtmlPinId = (value: unknown): value is string =>
  typeof value === "string" && /^html:[a-f0-9]{64}$/.test(value);
export const isPinnedPageId = (value: unknown): value is string =>
  isPageId(value) || isHtmlPinId(value);

export async function htmlPagePinId(source: HtmlPageSource, cardKey: string) {
  const identity = JSON.stringify([source.backend, source.scope, cardKey, source.html]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return (
    "html:" +
    Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}
type PagePin = PageMetadata & { pinnedAt: number };
const PREFIX = "shoggoth.nav.pinnedPage.v1.";
const ORDER = "shoggoth.nav.pinnedPageOrder.v1";
const CHANGED = "shoggoth:pinned-pages-changed";

export const pinnedPagePath = (id: string) => `/pinned-pages/${encodeURIComponent(id)}`;

function readPin(id: string): PagePin | null {
  if (!isPinnedPageId(id)) return null;
  try {
    const pin = JSON.parse(localStorage.getItem(PREFIX + id) || "null");
    if (
      pin &&
      typeof pin.title === "string" &&
      pin.title.trim() &&
      Number.isSafeInteger(pin.pinnedAt) &&
      Number.isSafeInteger(pin.revision) &&
      pin.revision > 0
    ) {
      const source = pin.htmlPage;
      if (
        isHtmlPinId(id) &&
        (!source ||
          typeof source.html !== "string" ||
          !source.html ||
          typeof source.scope !== "string" ||
          !source.scope ||
          typeof source.backend !== "string" ||
          !source.backend)
      )
        return null;
      return {
        id,
        title: pin.title,
        revision: pin.revision,
        pinnedAt: pin.pinnedAt,
        ...(isHtmlPinId(id) ? { htmlPage: source } : {}),
      };
    }
  } catch {
    /* A damaged shortcut must not prevent opening the navigation. */
  }
  return null;
}

function readOrder(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(ORDER) || "[]");
    return Array.isArray(ids) ? ids.filter(isPinnedPageId) : [];
  } catch {
    return [];
  }
}

function listPins(): PagePin[] {
  try {
    const positions = new Map(readOrder().map((id, index) => [id, index]));
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => readPin(key.slice(PREFIX.length)))
      .filter((pin): pin is PagePin => !!pin)
      .sort(
        (a, b) =>
          (positions.get(a.id) ?? positions.size) - (positions.get(b.id) ?? positions.size) ||
          a.pinnedAt - b.pinnedAt ||
          a.id.localeCompare(b.id),
      );
  } catch {
    return [];
  }
}

export function usePinnedPages() {
  const [pages, setPages] = useState(listPins);
  useEffect(() => {
    const refresh = () => setPages(listPins());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ORDER || event.key.startsWith(PREFIX)) refresh();
    };
    window.addEventListener(CHANGED, refresh);
    window.addEventListener("storage", onStorage);
    refresh();
    return () => {
      window.removeEventListener(CHANGED, refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return pages;
}

export function usePagePinNotice() {
  const [id, setId] = useState<string>();
  useEffect(() => {
    let timer: number | undefined;
    const onChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      window.clearTimeout(timer);
      setId(event.detail);
      timer = window.setTimeout(() => setId(undefined), 3000);
    };
    window.addEventListener(CHANGED, onChange);
    return () => {
      window.removeEventListener(CHANGED, onChange);
      window.clearTimeout(timer);
    };
  }, []);
  return id;
}

// Each shortcut owns one key, so changes to different pages cannot overwrite each other.
export function setPagePinned(page: PageMetadata, pinned: boolean) {
  let added = false;
  if (pinned) {
    const previous = readPin(page.id);
    const pin = previous && previous.revision > page.revision ? previous : page;
    localStorage.setItem(
      PREFIX + page.id,
      JSON.stringify({ ...pin, pinnedAt: previous?.pinnedAt ?? Date.now() }),
    );
    added = !previous;
  } else {
    localStorage.removeItem(PREFIX + page.id);
    const ids = readOrder();
    if (ids.includes(page.id))
      localStorage.setItem(ORDER, JSON.stringify(ids.filter((id) => id !== page.id)));
  }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: added ? page.id : undefined }));
}

export function movePinnedPage(id: string, target: string, after: boolean) {
  const ids = listPins().map((page) => page.id);
  if (id === target || !ids.includes(id) || !ids.includes(target)) return;
  const next = ids.filter((item) => item !== id);
  next.splice(next.indexOf(target) + Number(after), 0, id);
  localStorage.setItem(ORDER, JSON.stringify(next));
  window.dispatchEvent(new Event(CHANGED));
}

export function updatePinnedPageMetadata(page: PageMetadata) {
  const previous = readPin(page.id);
  if (previous && page.revision > previous.revision) {
    try {
      setPagePinned(page, true);
    } catch {
      /* Keep the last saved navigation label. */
    }
  }
}
