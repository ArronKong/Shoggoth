import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EXPORT_STAMP_META, formatPageExportStamp } from "../../../page-kit/src/exportBrand";
import type { NativePageArtifactPart } from "../lib/chatUiContent";
import { usePageCache } from "../lib/usePageCache";
import Modal from "./Modal";
import styles from "./ChatPageArtifact.module.css";

type PageRenderReply = {
  ok: boolean;
  frameUrl?: string;
  html?: string;
  metadata?: { revision?: number };
  error?: string;
  diagnostics?: Array<{ message: string }>;
};

type PageMetadata = { id: string; revision: number; title: string };
type RenderedFrame = { url: string; revision?: number };
type PageFrame = RenderedFrame | { error: string };
type ExportFormat = "html" | "jpg";
const FRAME_URL = /^\/__api\/pages\/frame\?ticket=[a-f0-9]{32}$/;
const PAGE_REVISION_REFRESH_MS = 15_000;

function appTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function postTheme(frameWindow?: Window | null) {
  frameWindow?.postMessage({ type: "shoggoth-page:theme", theme: appTheme() }, "*");
}

async function renderPage(id: string, { signal, standalone = false }: {
  signal?: AbortSignal;
  standalone?: boolean;
} = {}): Promise<PageRenderReply> {
  const response = await fetch("/__api/pages/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, theme: appTheme(), widthOverride: null, standalone }),
    signal,
  });
  return response.json();
}

async function readPageMetadata(id: string): Promise<PageMetadata> {
  const response = await fetch(`/__api/pages/detail?${new URLSearchParams({ id, metadata: "1" })}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Page metadata is unavailable");
  const { ok, page } = await response.json();
  if (ok !== true || page?.id !== id || !Number.isSafeInteger(page.revision) || page.revision < 1
    || typeof page.title !== "string" || !page.title.trim()) throw new Error("Invalid Page metadata");
  return { id, revision: page.revision, title: page.title };
}

async function renderFrame(pageId: string, signal?: AbortSignal): Promise<RenderedFrame> {
  const result = await renderPage(pageId, { signal }).catch(() => null);
  if (result?.ok && result.frameUrl && FRAME_URL.test(result.frameUrl)) {
    const revision = result.metadata?.revision;
    return { url: result.frameUrl, revision: revision && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined };
  }
  throw new Error(result?.error || result?.diagnostics?.[0]?.message || "");
}

function requestPageJpg(frameWindow: Window, signal: AbortSignal): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      port1.close();
    };
    const fail = () => {
      finish();
      reject(new Error("Page JPG export failed"));
    };
    const timer = window.setTimeout(fail, 20_000);
    port1.onmessage = ({ data }) => {
      if (!(data instanceof Blob) || data.type !== "image/jpeg" || !data.size || data.size > 32 * 1024 * 1024) {
        fail();
        return;
      }
      finish();
      resolve(data);
    };
    port1.onmessageerror = fail;
    signal.addEventListener("abort", fail, { once: true });
    try {
      frameWindow.postMessage({ type: "shoggoth-page:export-jpg" }, "*", [port2]);
    } catch {
      port2.close();
      fail();
    }
  });
}

function usePageFrame(pageId: string, revision: number, active: boolean) {
  const [loaded, setLoaded] = useState<{ pageId: string; revision: number; frame: PageFrame } | null>(null);
  useEffect(() => {
    setLoaded(null);
    if (!active) return;
    const controller = new AbortController();
    const finish = (frame: PageFrame) => {
      if (!controller.signal.aborted) setLoaded({ pageId, revision, frame });
    };
    void renderFrame(pageId, controller.signal).then(
      finish,
      error => finish({ error: error instanceof Error ? error.message : "" }),
    );
    return () => controller.abort();
  }, [active, pageId, revision]);
  return active && loaded?.pageId === pageId && loaded.revision === revision ? loaded.frame : null;
}

export default function ChatPageArtifact({ part, previewScope, nestedBackdrop }: {
  part: NativePageArtifactPart;
  previewScope: string;
  nestedBackdrop?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [nearViewport, setNearViewport] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [readyReaderUrl, setReadyReaderUrl] = useState<string>();
  const [exportError, setExportError] = useState<string | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const readerRef = useRef<HTMLIFrameElement>(null);
  const jpgExport = useRef<AbortController | null>(null);
  const retriedPreview = useRef<string>();
  const pageVisible = nearViewport || open;
  const metadataKey = `chat-page-metadata:${JSON.stringify([previewScope, part.pageId])}`;
  const { data: metadata, refresh: refreshMetadata, refreshExpired: recheckMetadata } = usePageCache(
    metadataKey, () => readPageMetadata(part.pageId), { enabled: pageVisible, staleTime: PAGE_REVISION_REFRESH_MS },
  );
  const currentPage = metadata && metadata.revision >= part.revision ? metadata : part;
  const { title, revision } = currentPage;
  const previewKey = `chat-page-preview:${JSON.stringify([previewScope, part.sourceEventId, part.pageId, revision])}`;
  const { data: previewTicketUrl, error: previewError, refreshExpired, setError: setPreviewError } = usePageCache(
    previewKey, () => renderFrame(part.pageId).then(frame => frame.url), { enabled: nearViewport, staleTime: Infinity },
  );
  const reader = usePageFrame(part.pageId, revision, open);
  const previewUrl = nearViewport && previewError === null ? previewTicketUrl : undefined;
  const readerUrl = reader && "url" in reader ? reader.url : undefined;
  const readerRevision = reader && "url" in reader ? reader.revision ?? revision : revision;

  useLayoutEffect(() => () => jpgExport.current?.abort(), [readerUrl]);

  useEffect(() => {
    if (!pageVisible) return;
    const recheck = () => {
      if (document.hidden) return;
      if (metadata) void recheckMetadata(metadata);
      else void refreshMetadata();
    };
    const timer = window.setInterval(recheck, PAGE_REVISION_REFRESH_MS);
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [pageVisible, metadata, recheckMetadata, refreshMetadata]);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (typeof IntersectionObserver !== "function") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setNearViewport(entry.isIntersecting), {
      rootMargin: "160px 0px",
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!previewUrl && !readerUrl) return;
    const onMessage = (event: MessageEvent) => {
      const readerWindow = readerRef.current?.contentWindow;
      const previewWindow = previewRef.current?.contentWindow;
      const source = event.source === readerWindow ? readerWindow
        : event.source === previewWindow ? previewWindow : null;
      if (!source) return;
      const data = event.data as { type?: string; href?: string } | null;
      if (data?.type === "shoggoth-page:ready") {
        if (source === previewWindow) retriedPreview.current = undefined;
        if (source === readerWindow) setReadyReaderUrl(readerUrl);
        postTheme(source);
      }
      if (source === previewWindow && previewUrl && data?.type === "shoggoth-page:frame-expired") {
        // A cached preview can outlive the server's bounded frame cache.
        if (retriedPreview.current === previewKey) {
          setPreviewError("Page preview frame expired");
        } else {
          retriedPreview.current = previewKey;
          void refreshExpired(previewUrl);
        }
      }
      if (open && source === readerWindow && data?.type === "shoggoth-page:open-link"
        && typeof data.href === "string" && /^https?:\/\//i.test(data.href)) {
        window.open(data.href, "_blank", "noopener,noreferrer");
      }
    };
    const observer = new MutationObserver(() => {
      postTheme(previewRef.current?.contentWindow);
      postTheme(readerRef.current?.contentWindow);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("message", onMessage);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
    };
  }, [previewKey, previewUrl, readerUrl, open, refreshExpired, setPreviewError]);

  async function handleExport(format: ExportFormat) {
    const frameWindow = readerRef.current?.contentWindow;
    if (format === "jpg" && (!frameWindow || !readerUrl || readerUrl !== readyReaderUrl)) return;

    const controller = format === "jpg" ? new AbortController() : null;
    jpgExport.current = controller;
    setExporting(format);
    setExportError(null);
    try {
      let blob: Blob;
      if (controller && frameWindow) {
        blob = await requestPageJpg(frameWindow, controller.signal);
      } else {
        const stamp = formatPageExportStamp(new Date());
        const result = await renderPage(part.pageId, { standalone: true });
        if (!result?.ok || !result.html) {
          setExportError(result?.error || t("chat.pageArtifact.exportFailed"));
          return;
        }
        const html = result.html.replace("</head>", `  <meta name="${EXPORT_STAMP_META}" content="${stamp}" />\n</head>`);
        blob = new Blob([html], { type: "text/html;charset=utf-8" });
      }
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = (title.replace(/[\\/:*?"<>|]/g, "_") || part.pageId) + "." + format;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      if (!controller?.signal.aborted) {
        setExportError(t(format === "jpg" ? "chat.pageArtifact.exportJpgFailed" : "chat.pageArtifact.exportFailed"));
      }
    } finally {
      jpgExport.current = null;
      setExporting(null);
    }
  }

  const openLabel = t("chat.pageArtifact.open", { title });
  const exportHtmlLabel = t(exporting === "html" ? "chat.pageArtifact.exportingHtml" : "chat.pageArtifact.exportHtml");
  const exportJpgLabel = t(exporting === "jpg" ? "chat.pageArtifact.exportingJpg" : "chat.pageArtifact.exportJpg");
  const unavailable = t("chat.pageArtifact.previewUnavailable");
  return (
    <>
      <article ref={cardRef} className={styles.card} data-page-artifact={part.pageId} data-page-segment={part.segmentId} aria-label={title}>
        <div className={styles.thumbnail} aria-hidden="true" {...{ inert: "" }}>
          {previewUrl ? (
            <iframe ref={previewRef} className={styles.thumbnailFrame} src={previewUrl + "&layout=thumbnail"} title={title}
              sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} scrolling="no"
              onLoad={event => postTheme(event.currentTarget.contentWindow)} />
          ) : (
            <div className={styles.thumbnailStatus}>
              {nearViewport ? (previewError !== null ? unavailable : t("common.loading")) : null}
            </div>
          )}
        </div>
        <button ref={openerRef} type="button" className={styles.openCard} aria-haspopup="dialog" aria-label={openLabel}
          onClick={() => { setExportError(null); setOpen(true); }}>
          <span className={styles.pageIcon} aria-hidden="true">
            <svg width="24" height="30" viewBox="0 0 24 30" fill="none" aria-hidden="true">
              <path d="M4 5h16M4 10h9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" opacity=".32" />
              <path d="M4 26h16" stroke="currentColor" strokeLinecap="round" opacity=".18" />
              <path d="M4 23L9.5 18.5 14 21 20 15" stroke="var(--ui-focus)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className={styles.caption}>
            <span className={styles.title}>{title}</span>
            <span className={styles.kind}>{t("chat.pageArtifact.page")}</span>
          </span>
        </button>
      </article>

      <Modal open={open} variant="reader" nestedBackdrop={nestedBackdrop}
        title={<>{title} <span className={styles.revision} aria-hidden="true">v{readerRevision}</span></>}
        onClose={() => setOpen(false)}
        onOpenChangeComplete={nowOpen => { if (!nowOpen) openerRef.current?.focus({ preventScroll: true }); }}
        bodyClassName={styles.readerBody}
        actions={
          <>
            <button type="button" className={styles.exportButton} onClick={() => void handleExport("jpg")}
              disabled={exporting !== null || !readerUrl || readyReaderUrl !== readerUrl}
              aria-label={exportJpgLabel} title={exportJpgLabel}>
              <svg className={styles.jpgIcon} width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <rect x="9.7" y="10.5" width="12.6" height="11" rx="1.9" stroke="currentColor" strokeWidth="1.2" />
                <path d="m10 19 3.85-3.8 2.5 2.45 1.9-1.85 3.8 3.65"
                  stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="18.9" cy="13.55" r=".85" fill="currentColor" />
              </svg>
            </button>
            <button type="button" className={styles.exportButton} onClick={() => void handleExport("html")} disabled={exporting !== null}
              aria-label={exportHtmlLabel} title={exportHtmlLabel}>
              <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <path d="M16.5 10.4v7.7M13.8 15.4l2.7 2.7 2.7-2.7M10.85 17.4v2.75a1.6 1.6 0 0 0 1.6 1.6h8.1a1.6 1.6 0 0 0 1.6-1.6V17.4"
                  stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </>
        }>
        {exportError ? <div className={styles.exportNotice} role="status">{exportError}</div> : null}
        {readerUrl ? (
          <iframe ref={readerRef} className={styles.readerFrame} src={readerUrl + "&scrollbar=app"} title={title}
            sandbox="allow-scripts" referrerPolicy="no-referrer"
            onLoad={event => postTheme(event.currentTarget.contentWindow)} />
        ) : (
          <div className={styles.readerStatus} role="status">
            {reader && "error" in reader ? reader.error || unavailable : t("common.loading")}
          </div>
        )}
      </Modal>
    </>
  );
}
