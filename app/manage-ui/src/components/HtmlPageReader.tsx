import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { registerHtmlReader } from "../lib/htmlArtifacts";
import type { HtmlPageSource, PageMetadata } from "../lib/pinnedPages";
import {
  PagePinButton,
  PageReaderLayout,
  PinnedReaderRefresh,
  type ReaderDialog,
} from "./PageReaderLayout";
import styles from "./ChatPageArtifact.module.css";

function HtmlReaderFrame({
  source,
  title,
  onDraft,
  onSent,
}: {
  source: HtmlPageSource;
  title: string;
  onDraft?: (text: string) => void;
  onSent?: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const actions = useRef({ onDraft, onSent });
  actions.current = { onDraft, onSent };
  const pinned = !!onDraft;
  useLayoutEffect(() => {
    if (!ref.current) return;
    return registerHtmlReader(ref.current, {
      html: source.html,
      scope: source.scope,
      onDraft: pinned ? (text) => actions.current.onDraft?.(text) : undefined,
      onSent: () => actions.current.onSent?.(),
    });
  }, [source.html, source.scope, pinned]);
  return (
    <iframe
      ref={ref}
      className={`chat-html-frame ${styles.readerFrame}`}
      src="/__chat-html-preview"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
    />
  );
}

export default function HtmlPageReader({
  page,
  source,
  dialog,
}: {
  page: PageMetadata;
  source: HtmlPageSource;
  dialog?: ReaderDialog;
}) {
  const navigate = useNavigate();
  const [generation, setGeneration] = useState(0);
  function returnToChat(text: string) {
    const query = new URLSearchParams({ session: source.scope, backend: source.backend });
    navigate("/chat?" + query, {
      state: { htmlPageDraft: { scope: source.scope, backend: source.backend, text } },
    });
  }
  return (
    <PageReaderLayout
      dialog={dialog}
      title={page.title}
      actions={<PagePinButton page={page} available />}
      refreshControl={
        <PinnedReaderRefresh
          id={page.id}
          loading={false}
          refresh={async () => setGeneration((n) => n + 1)}
        />
      }
    >
      <HtmlReaderFrame
        key={generation}
        source={source}
        title={page.title}
        onSent={dialog?.onClose}
        onDraft={dialog ? undefined : returnToChat}
      />
    </PageReaderLayout>
  );
}
