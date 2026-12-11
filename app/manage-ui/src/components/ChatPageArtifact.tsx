import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NativePageArtifactPart } from "../lib/chatUiContent";
import { postTheme, renderFrame } from "../lib/pageArtifactPreview";
import { usePageCache } from "../lib/usePageCache";
import PageReader from "./PageReader";
import styles from "./ChatPageArtifact.module.css";

export default function ChatPageArtifact({
  part,
  previewScope,
  nestedBackdrop,
}: {
  part: NativePageArtifactPart;
  previewScope: string;
  nestedBackdrop?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [nearViewport, setNearViewport] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const retriedPreview = useRef<string>();
  const { title, revision } = part;
  const previewKey = `chat-page-preview:${JSON.stringify([previewScope, part.sourceEventId, part.pageId, revision])}`;
  const {
    data: previewTicketUrl,
    error: previewError,
    refreshExpired,
    setError: setPreviewError,
  } = usePageCache(
    previewKey,
    () => renderFrame(part.pageId, revision).then((frame) => frame.url),
    { enabled: nearViewport, staleTime: Infinity },
  );
  const previewUrl = nearViewport && previewError === null ? previewTicketUrl : undefined;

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
    if (!previewUrl) return;
    const onMessage = (event: MessageEvent) => {
      const previewWindow = previewRef.current?.contentWindow;
      if (!previewWindow || event.source !== previewWindow) return;
      if (event.data?.type === "shoggoth-page:ready") {
        retriedPreview.current = undefined;
        postTheme(previewWindow);
      }
      if (event.data?.type === "shoggoth-page:frame-expired") {
        // A cached preview can outlive the server's bounded frame cache.
        if (retriedPreview.current === previewKey) {
          setPreviewError("Page preview frame expired");
        } else {
          retriedPreview.current = previewKey;
          void refreshExpired(previewUrl);
        }
      }
    };
    const observer = new MutationObserver(() => postTheme(previewRef.current?.contentWindow));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    window.addEventListener("message", onMessage);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", onMessage);
    };
  }, [previewKey, previewUrl, refreshExpired, setPreviewError]);

  const openLabel = t("chat.pageArtifact.open", { title });
  const unavailable = t("chat.pageArtifact.previewUnavailable");
  return (
    <>
      <article
        ref={cardRef}
        className={styles.card}
        data-page-artifact={part.pageId}
        data-page-revision={revision}
        data-page-segment={part.segmentId}
        aria-label={title}
      >
        <div className={styles.thumbnail} aria-hidden="true" {...{ inert: "" }}>
          {previewUrl ? (
            <iframe
              ref={previewRef}
              className={styles.thumbnailFrame}
              src={previewUrl + "&layout=thumbnail"}
              title={title}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              tabIndex={-1}
              scrolling="no"
              onLoad={(event) => postTheme(event.currentTarget.contentWindow)}
            />
          ) : (
            <div className={styles.thumbnailStatus}>
              {nearViewport ? (previewError !== null ? unavailable : t("common.loading")) : null}
            </div>
          )}
        </div>
        <button
          ref={openerRef}
          type="button"
          className={styles.openCard}
          aria-haspopup="dialog"
          aria-label={openLabel}
          aria-description={`v${revision}`}
          onClick={() => setOpen(true)}
        >
          <span className={styles.pageIcon} aria-hidden="true">
            <svg width="24" height="30" viewBox="0 0 24 30" fill="none" aria-hidden="true">
              <path
                d="M4 5h16M4 10h9"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity=".32"
              />
              <path d="M4 26h16" stroke="currentColor" strokeLinecap="round" opacity=".18" />
              <path
                d="M4 23L9.5 18.5 14 21 20 15"
                stroke="var(--ui-focus)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className={styles.caption}>
            <span className={styles.title}>{title}</span>
            <span className={styles.kind}>
              {t("chat.pageArtifact.page")} · v{revision}
            </span>
          </span>
        </button>
      </article>

      <PageReader
        pageId={part.pageId}
        title={title}
        entryRevision={revision}
        dialog={{
          open,
          nestedBackdrop,
          onClose: () => setOpen(false),
          onOpenChangeComplete: (nowOpen) => {
            if (!nowOpen) openerRef.current?.focus({ preventScroll: true });
          },
        }}
      />
    </>
  );
}
