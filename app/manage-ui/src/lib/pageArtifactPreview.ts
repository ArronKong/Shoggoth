import { useCallback, useEffect, useRef, useState } from "react";
import { type PageMetadata, updatePinnedPageMetadata } from "./pinnedPages";
import { usePageCache } from "./usePageCache";

import type { SourceBinding } from "./pageLiveSources";

type PageRenderReply = {
  ok: boolean;
  frameUrl?: string;
  html?: string;
  metadata?: { title?: string; revision?: number; dataSources?: SourceBinding[] };
  error?: string;
  diagnostics?: Array<{ message: string }>;
};

type RenderedFrame = {
  url: string;
  title?: string;
  revision?: number;
  dataSources?: SourceBinding[];
};
export type PageFrame = RenderedFrame | { error: string };
const FRAME_URL = /^\/__api\/pages\/frame\?ticket=[a-f0-9]{32}$/;
const PAGE_REVISION_REFRESH_MS = 15_000;

function appTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function postTheme(frameWindow?: Window | null) {
  frameWindow?.postMessage({ type: "shoggoth-page:theme", theme: appTheme() }, "*");
}

export async function renderPage(
  id: string,
  {
    signal,
    revision,
    standalone = false,
  }: {
    signal?: AbortSignal;
    revision?: number;
    standalone?: boolean;
  } = {},
): Promise<PageRenderReply> {
  const response = await fetch("/__api/pages/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, revision, theme: appTheme(), widthOverride: null, standalone }),
    signal,
  });
  return response.json();
}

async function readPageMetadata(
  id: string,
): Promise<PageMetadata & { firstAvailableRevision: number }> {
  const response = await fetch(
    `/__api/pages/detail?${new URLSearchParams({ id, metadata: "1" })}`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new Error("Page metadata is unavailable");
  const { ok, page } = await response.json();
  if (
    ok !== true ||
    page?.id !== id ||
    !Number.isSafeInteger(page.revision) ||
    page.revision < 1 ||
    typeof page.title !== "string" ||
    !page.title.trim()
  )
    throw new Error("Invalid Page metadata");
  const first = page.firstAvailableRevision;
  return {
    id,
    revision: page.revision,
    title: page.title,
    firstAvailableRevision:
      Number.isSafeInteger(first) && first >= 1 && first <= page.revision ? first : page.revision,
  };
}

export async function renderFrame(
  pageId: string,
  requestedRevision?: number,
  signal?: AbortSignal,
): Promise<RenderedFrame> {
  const result = await renderPage(pageId, { signal, revision: requestedRevision }).catch(
    () => null,
  );
  if (result?.ok && result.frameUrl && FRAME_URL.test(result.frameUrl)) {
    const revision = result.metadata?.revision;
    if (requestedRevision !== undefined && requestedRevision !== revision) throw new Error("");
    const title = result.metadata?.title;
    return {
      url: result.frameUrl,
      dataSources: result.metadata?.dataSources,
      title: typeof title === "string" && title.trim() ? title : undefined,
      revision: revision && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined,
    };
  }
  throw new Error(result?.error || result?.diagnostics?.[0]?.message || "");
}

export function usePageMetadata(pageId: string, scope: string, visible: boolean) {
  const key = `chat-page-metadata:${JSON.stringify([scope, pageId])}`;
  const metadata = usePageCache(key, () => readPageMetadata(pageId), {
    enabled: visible,
    staleTime: PAGE_REVISION_REFRESH_MS,
  });
  const { data, refresh, refreshExpired } = metadata;
  useEffect(() => {
    if (data) updatePinnedPageMetadata(data);
  }, [data]);
  useEffect(() => {
    if (!visible) return;
    const recheck = () => {
      if (document.hidden) return;
      if (data) void refreshExpired(data);
      else void refresh();
    };
    const timer = window.setInterval(recheck, PAGE_REVISION_REFRESH_MS);
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [visible, data, refreshExpired, refresh]);

  return metadata;
}

export function usePageFrame(
  pageId: string,
  revision: number | undefined,
  active: boolean,
  latestHint?: number,
) {
  const [loaded, setLoaded] = useState<{
    pageId: string;
    revision?: number;
    frame: PageFrame;
  } | null>(null);
  const pending = useRef<AbortController>();
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const frame = await renderFrame(pageId, revision, controller.signal);
      if (controller.signal.aborted) return;
      if (revision === undefined && frame.title && frame.revision)
        updatePinnedPageMetadata({ id: pageId, title: frame.title, revision: frame.revision });
      setLoaded({ pageId, revision, frame });
    } catch (error) {
      if (controller.signal.aborted) return;
      setLoaded({
        pageId,
        revision,
        frame: { error: error instanceof Error ? error.message : "" },
      });
      throw error;
    }
  }, [pageId, revision]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (active) void refresh().catch(() => {});
    else setLoaded(null);
    return () => pending.current?.abort();
  }, [active, refresh, latestHint]);
  const frame =
    active && loaded?.pageId === pageId && loaded.revision === revision ? loaded.frame : null;
  return { frame, refresh };
}
