import { IconCheck, IconChevronDown } from "./ActionIcons";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import { useTranslation } from "react-i18next";
import { EXPORT_STAMP_META, formatPageExportStamp } from "../../../page-kit/src/exportBrand";
import { connectPageSources, snapshotPageSources } from "../lib/pageLiveSources";
import {
  checklistStoragePrefix,
  readChecklistProgress,
  recordChecklistChange,
} from "../lib/pageChecklistProgress";
import { postTheme, renderPage, usePageFrame, usePageMetadata } from "../lib/pageArtifactPreview";
import {
  PageReaderLayout,
  PagePinButton,
  PinnedReaderRefresh,
  type ReaderDialog,
} from "./PageReaderLayout";
import type { ExcerptSource } from "../lib/chatExcerpts";
import PageSelectionTools, { type PageSelectionActions } from "./PageSelectionTools";
import { PinnedReportSlot, readPageChat, type RegisterPinnedReport } from "./PinnedReportSlot";
import styles from "./ChatPageArtifact.module.css";

type ExportFormat = "html" | "jpg";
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
      if (
        !(data instanceof Blob) ||
        data.type !== "image/jpeg" ||
        !data.size ||
        data.size > 32 * 1024 * 1024
      ) {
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

function PageVersionMenu({
  title,
  revision,
  latest,
  first,
  onSelect,
  onOpen,
}: {
  title: string;
  revision: number;
  latest: number;
  first?: number;
  onSelect: (revision: number) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t("chat.pageArtifact.versions");
  const heading = (
    <>
      <span className={styles.versionTitle} title={title}>
        {title}
      </span>
      <span className={styles.revision}>v{revision}</span>
    </>
  );
  if (first === undefined || first >= latest) {
    return <span className={styles.versionHeading}>{heading}</span>;
  }
  return (
    <Menu.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen();
      }}
    >
      <Menu.Trigger
        className={`${styles.versionHeading} ${styles.versionTrigger}`}
        aria-label={`${title} v${revision} · ${label}`}
      >
        {heading}
        <IconChevronDown size={12} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className={styles.versionPositioner}
        >
          <Menu.Popup className={`${styles.versionPopup} ui-floating-surface`} aria-label={label}>
            <div className={styles.versionLabel}>{label}</div>
            <Menu.RadioGroup value={revision} onValueChange={onSelect}>
              {open &&
                Array.from({ length: latest }, (_, index) => {
                  const version = latest - index;
                  const unavailable = version < first;
                  return (
                    <Menu.RadioItem
                      key={version}
                      value={version}
                      disabled={unavailable}
                      closeOnClick
                      className={styles.versionRow}
                    >
                      <span>v{version}</span>
                      {unavailable ? (
                        <small>{t("chat.pageArtifact.versionNotSaved")}</small>
                      ) : (
                        version === latest && <small>{t("chat.pageArtifact.latestVersion")}</small>
                      )}
                      <Menu.RadioItemIndicator className={styles.versionCheck} aria-hidden="true">
                        <IconCheck size={14} />
                      </Menu.RadioItemIndicator>
                    </Menu.RadioItem>
                  );
                })}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export default function PageReader({
  pageId,
  title: fallbackTitle,
  entryRevision,
  dialog,
  excerptSource,
  onAsk,
  onAdded,
  onReaderScroll,
  backgroundTasks,
  onOpenBackgroundChat,
  registerChat,
  children,
}: {
  pageId: string;
  title: string;
  entryRevision?: number;
  dialog?: ReaderDialog;
  registerChat?: RegisterPinnedReport;
  excerptSource?: ExcerptSource;
  children?: ReactNode;
} & Partial<PageSelectionActions>) {
  const { t } = useTranslation();
  const active = dialog?.open ?? true;
  const metadata = usePageMetadata(pageId, "reader", active);
  const [selection, setSelection] = useState<number>();
  const target = selection ?? entryRevision;
  const { frame, refresh } = usePageFrame(
    pageId,
    target,
    active && (target !== undefined || !!metadata.data || !!metadata.error),
    target === undefined ? metadata.data?.revision : undefined,
  );
  useEffect(() => {
    if (!active) setSelection(undefined);
  }, [active]);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [readyReaderUrl, setReadyReaderUrl] = useState<string>();
  const [exportError, setExportError] = useState<string | null>(null);
  const readerRef = useRef<HTMLIFrameElement>(null);
  const jpgExport = useRef<AbortController | null>(null);
  const rendered = frame && "url" in frame ? frame : null;
  const readerUrl = rendered?.url;
  const checklistPrefix = rendered?.revision
    ? checklistStoragePrefix(pageId, rendered.revision)
    : undefined;
  const checklist = useRef<Record<string, boolean>>({});
  const title =
    rendered?.title ??
    (target === metadata.data?.revision ? metadata.data?.title : undefined) ??
    fallbackTitle;
  const readerRevision = rendered?.revision ?? target ?? metadata.data?.revision;
  const latest = Math.max(metadata.data?.revision ?? 0, readerRevision ?? 0);

  // A version chosen in the reader may have a different publication event
  // from the chat card that opened it. Never reuse another revision's offsets.
  const otherRevision = !!(entryRevision && readerRevision && readerRevision !== entryRevision);
  const [resolved, setResolved] = useState<{ url: string; source: ExcerptSource }>();
  const scope = excerptSource?.scope;
  useLayoutEffect(() => {
    if (!otherRevision || !scope || !readerRevision || !readerUrl || readyReaderUrl !== readerUrl)
      return;
    const controller = new AbortController();
    void readPageChat(pageId, readerRevision, controller.signal)
      .catch(() => undefined)
      .then((chat) => {
        if (controller.signal.aborted) return;
        const source =
          chat?.sessionKey === scope
            ? { scope, eventId: chat.eventId, part: chat.part, background: true }
            : { scope, eventId: `page:${pageId}:${readerRevision}`, part: 0, background: false };
        setResolved({ url: readerUrl, source });
      });
    return () => controller.abort();
  }, [otherRevision, scope, pageId, readerRevision, readerUrl, readyReaderUrl]);
  const source = !otherRevision
    ? excerptSource
    : resolved && resolved.url === readerUrl && resolved.source.scope === scope
      ? resolved.source
      : undefined;

  const live = useRef<ReturnType<typeof connectPageSources> | null>(null);
  const bindings = rendered?.dataSources;
  const current = metadata.data?.revision === readerRevision;
  useLayoutEffect(() => {
    const win = readerRef.current?.contentWindow;
    if (
      !active ||
      !current ||
      !bindings?.length ||
      !win ||
      !readerRevision ||
      !readerUrl ||
      readyReaderUrl !== readerUrl
    )
      return;
    const connection = connectPageSources(win, pageId, readerRevision, bindings);
    live.current = connection;
    return () => {
      connection.close();
      live.current = null;
    };
  }, [active, current, bindings, pageId, readerRevision, readerUrl, readyReaderUrl]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    setExportError(null);
    setReadyReaderUrl(undefined);
    return () => jpgExport.current?.abort();
  }, [readerUrl]);

  useLayoutEffect(() => {
    if (!readerUrl) return;
    const progress = checklistPrefix ? readChecklistProgress(checklistPrefix) : {};
    checklist.current = progress;
    const onMessage = (event: MessageEvent) => {
      const source = readerRef.current?.contentWindow;
      if (!source || event.source !== source) return;
      const data = event.data;
      if (data?.type === "shoggoth-page:ready") {
        setReadyReaderUrl(readerUrl);
        postTheme(source);
        source.postMessage({ type: "shoggoth-page:checklist-progress", progress }, "*");
      }
      if (data?.type === "shoggoth-page:checklist-change") {
        recordChecklistChange(progress, checklistPrefix, data.id, data.checked);
      }
      if (
        data?.type === "shoggoth-page:open-link" &&
        typeof data.href === "string" &&
        /^https?:\/\//i.test(data.href)
      ) {
        window.open(data.href, "_blank", "noopener,noreferrer");
      }
    };
    const observer = new MutationObserver(() => postTheme(readerRef.current?.contentWindow));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    window.addEventListener("message", onMessage);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
    };
  }, [readerUrl, checklistPrefix]);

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
        const entries = structuredClone(live.current?.entries ?? {});
        const checks = JSON.stringify(checklist.current);
        const result = await renderPage(pageId, { standalone: true, revision: readerRevision });
        if (!result?.ok || !result.html || result.metadata?.revision !== readerRevision) {
          setExportError(result?.error || t("chat.pageArtifact.exportFailed"));
          return;
        }
        const html = snapshotPageSources(result.html, entries).replace(
          "</head>",
          `  <script type="application/json" id="spk-checklist-snapshot">${checks}</script>\n  <meta name="${EXPORT_STAMP_META}" content="${stamp}" />\n</head>`,
        );
        blob = new Blob([html], { type: "text/html;charset=utf-8" });
      }
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = (title.replace(/[\\/:*?"<>|]/g, "_") || pageId) + "." + format;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      if (!controller?.signal.aborted) {
        setExportError(
          t(
            format === "jpg"
              ? "chat.pageArtifact.exportJpgFailed"
              : "chat.pageArtifact.exportFailed",
          ),
        );
      }
    } finally {
      jpgExport.current = null;
      setExporting(null);
    }
  }

  const exportHtmlLabel = t(
    exporting === "html" ? "chat.pageArtifact.exportingHtml" : "chat.pageArtifact.exportHtml",
  );
  const exportJpgLabel = t(
    exporting === "jpg" ? "chat.pageArtifact.exportingJpg" : "chat.pageArtifact.exportJpg",
  );
  const unavailable = t("chat.pageArtifact.previewUnavailable");
  const heading = readerRevision ? (
    <PageVersionMenu
      title={title}
      revision={readerRevision}
      latest={latest}
      first={metadata.data?.firstAvailableRevision}
      onOpen={() => void metadata.refresh()}
      onSelect={(version) => setSelection(!dialog && version === latest ? undefined : version)}
    />
  ) : (
    title
  );
  const actions = (
    <>
      <PagePinButton
        page={
          metadata.data && metadata.data.revision >= (readerRevision ?? 0)
            ? metadata.data
            : { id: pageId, title, revision: readerRevision ?? 1 }
        }
        available={!!rendered}
      />
      <button
        type="button"
        className={styles.exportButton}
        onClick={() => void handleExport("jpg")}
        disabled={exporting !== null || !readerUrl || readyReaderUrl !== readerUrl}
        aria-label={exportJpgLabel}
        title={exportJpgLabel}
      >
        <svg
          className={styles.jpgIcon}
          width="32"
          height="32"
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="9.7"
            y="10.5"
            width="12.6"
            height="11"
            rx="1.9"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path
            d="m10 19 3.85-3.8 2.5 2.45 1.9-1.85 3.8 3.65"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="18.9" cy="13.55" r=".85" fill="currentColor" />
        </svg>
      </button>
      <button
        type="button"
        className={styles.exportButton}
        onClick={() => void handleExport("html")}
        disabled={exporting !== null || !rendered}
        aria-label={exportHtmlLabel}
        title={exportHtmlLabel}
      >
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path
            d="M16.5 10.4v7.7M13.8 15.4l2.7 2.7 2.7-2.7M10.85 17.4v2.75a1.6 1.6 0 0 0 1.6 1.6h8.1a1.6 1.6 0 0 0 1.6-1.6V17.4"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </>
  );
  const body = (
    <>
      {exportError ? (
        <div className={styles.exportNotice} role="status">
          {exportError}
        </div>
      ) : null}
      {readerUrl ? (
        <iframe
          key={readerUrl}
          ref={readerRef}
          className={styles.readerFrame}
          src={readerUrl + "&scrollbar=app"}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          onLoad={(event) => postTheme(event.currentTarget.contentWindow)}
        />
      ) : (
        <div className={styles.readerStatus} role="status">
          {frame && "error" in frame ? frame.error || unavailable : t("common.loading")}
        </div>
      )}
      {dialog && source && onAdded && readerUrl && readerUrl === readyReaderUrl && (
        <PageSelectionTools
          key={JSON.stringify([readerUrl, source.scope, source.eventId, source.part])}
          frame={readerRef}
          source={source}
          onAsk={onAsk}
          onAdded={onAdded}
          onReaderScroll={onReaderScroll}
          backgroundTasks={backgroundTasks}
          onOpenBackgroundChat={onOpenBackgroundChat}
        />
      )}
      {!dialog && registerChat && readerRevision && readerUrl && readerUrl === readyReaderUrl && (
        <PinnedReportSlot
          pageId={pageId}
          title={title}
          revision={readerRevision}
          frame={readerRef}
          register={registerChat}
        />
      )}
      {children}
    </>
  );

  return (
    <PageReaderLayout
      dialog={dialog}
      title={title}
      heading={heading}
      actions={actions}
      refreshControl={
        <PinnedReaderRefresh
          id={pageId}
          loading={!frame}
          refresh={async () => {
            if (live.current) await Promise.all([metadata.refresh(), live.current.refresh()]);
            else await Promise.all([metadata.refresh(), refresh()]);
          }}
        />
      }
    >
      {body}
    </PageReaderLayout>
  );
}
