import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { htmlPagePinId, type PageMetadata } from "../lib/pinnedPages";
import HtmlPageReader from "./HtmlPageReader";
import { useToast } from "./ui";
import type { HtmlArtifactPolicy } from "../lib/markdown";
import ChatArtifactCard from "./ChatArtifactCard";
import { getChatHtmlAttachment } from "../api/client";
import { usePageCache } from "../lib/usePageCache";
import styles from "./ChatPageArtifact.module.css";

type CardProps = {
  policy: Exclude<HtmlArtifactPolicy, "source">;
  backend: string;
  cardKey: string;
  nestedBackdrop?: boolean;
  partIndex: number;
};

export function ChatHtmlAttachmentCard({
  attachment,
  ...props
}: CardProps & { attachment: { artifactId: string; label: string } }) {
  const { t } = useTranslation();
  const cardRef = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [openOnLoad, setOpenOnLoad] = useState(false);
  useEffect(() => {
    if (!cardRef.current || visible) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { rootMargin: "160px" },
    );
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const scope = props.policy.scope;
  const file = usePageCache(
    "chat-html-file:" + JSON.stringify([props.backend, scope, attachment.artifactId]),
    () => getChatHtmlAttachment(props.backend, scope, attachment.artifactId),
    { enabled: visible, staleTime: 60000 },
  );
  const label = attachment.label || t("chat.pageArtifact.untitledHtml");
  if (file.data?.html && !file.error)
    return (
      <ChatHtmlCard
        {...props}
        html={file.data.html}
        fallbackTitle={label}
        attachmentId={attachment.artifactId}
        openOnLoad={openOnLoad}
      />
    );
  return (
    <ChatArtifactCard
      cardRef={cardRef}
      title={label}
      kind="HTML"
      webPage
      className="chat-html-standalone"
      data-qp={props.partIndex}
      actionLabel={file.error ? t("common.retry") : t("chat.pageArtifact.open", { title: label })}
      onOpen={() => {
        setOpenOnLoad(true);
        setVisible(true);
        if (file.error) void file.refresh();
      }}
    >
      <div className={styles.thumbnailStatus} role="status">
        {file.error ? t("chat.pageArtifact.attachmentRetry") : t("common.loading")}
      </div>
    </ChatArtifactCard>
  );
}

export default function ChatHtmlCard({
  html,
  policy,
  partIndex,
  backend,
  cardKey,
  nestedBackdrop,
  fallbackTitle,
  attachmentId,
  openOnLoad = false,
}: CardProps & {
  html: string;
  fallbackTitle?: string;
  attachmentId?: string;
  openOnLoad?: boolean;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState<PageMetadata>();
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const toast = useToast();
  const title = useMemo(() => {
    // Read only text from inert template contents. The live HTML stays in its sandbox.
    const template = document.createElement("template");
    template.innerHTML = html;
    const label =
      template.content.querySelector("title")?.textContent?.trim() ||
      template.content.querySelector("h1,h2,h3")?.textContent ||
      "";
    return label.trim().replace(/\s+/g, " ").slice(0, 256);
  }, [html]);
  const encoded = useMemo(() => encodeURIComponent(html), [html]);
  const caption = title || fallbackTitle || t("chat.pageArtifact.untitledHtml");
  const [requested, setRequested] = useState(openOnLoad);
  useEffect(() => {
    if (!requested) return;
    let active = true;
    const htmlPage = { html, scope: policy.scope, backend };
    void htmlPagePinId(htmlPage, cardKey).then(
      (id) => {
        if (active) {
          setPage({ id, title: caption, revision: 1, htmlPage });
          setOpen(true);
          setRequested(false);
        }
      },
      () => {
        if (active) {
          setRequested(false);
          toast.error(t("chat.pageArtifact.previewUnavailable"));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [requested, html, policy.scope, backend, cardKey, caption, t, toast]);
  return (
    <>
      <ChatArtifactCard
        openerRef={openerRef}
        title={caption}
        kind="HTML"
        webPage
        className="chat-html-standalone"
        data-qp={partIndex}
        actionLabel={t("chat.pageArtifact.open", { title: caption })}
        onOpen={() => setRequested(true)}
      >
        <div className={`chat-md ${styles.thumbnailFrame}`}>
          <div
            key={html}
            className="chat-html-artifact"
            data-html-scope={policy.scope}
            data-html-artifact-id={attachmentId}
            data-html={encoded}
          />
        </div>
      </ChatArtifactCard>
      {page?.htmlPage && (
        <HtmlPageReader
          page={page}
          source={page.htmlPage}
          dialog={{
            open,
            nestedBackdrop,
            onClose: () => setOpen(false),
            onOpenChangeComplete: (visible) => {
              if (!visible) openerRef.current?.focus({ preventScroll: true });
            },
          }}
        />
      )}
    </>
  );
}
