import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  type PageMetadata,
  pinnedPagePath,
  setPagePinned,
  usePinnedPages,
} from "../lib/pinnedPages";
import { useRegisterPageLoading, useRegisterPageRefresh } from "../lib/page-refresh";
import { IconPin } from "../pages/ChatMessageActions";
import { useToast } from "./ui";
import Modal from "./Modal";
import styles from "./ChatPageArtifact.module.css";

export type ReaderDialog = {
  open: boolean;
  nestedBackdrop?: boolean;
  onClose: () => void;
  onOpenChangeComplete: (open: boolean) => void;
};

export function PagePinButton({ page, available }: { page: PageMetadata; available: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const pinned = usePinnedPages().some((pin) => pin.id === page.id);
  const label = t(pinned ? "chat.pageArtifact.unpin" : "chat.pageArtifact.pin");
  const toggle = () => {
    try {
      setPagePinned(page, !pinned);
    } catch {
      toast.error(t("chat.pageArtifact.pinFailed"));
    }
  };
  return (
    <button
      type="button"
      className={styles.exportButton}
      aria-pressed={pinned}
      disabled={!pinned && !available}
      title={label}
      aria-label={label}
      onClick={toggle}
    >
      <IconPin />
    </button>
  );
}

export function PinnedReaderRefresh({
  id,
  loading,
  refresh,
}: {
  id: string;
  loading: boolean;
  refresh: () => Promise<unknown>;
}) {
  const path = pinnedPagePath(id);
  useRegisterPageRefresh(path, refresh);
  useRegisterPageLoading(path, loading);
  return null;
}

export function PageReaderLayout({
  dialog,
  title,
  heading = title,
  actions,
  refreshControl,
  children,
}: {
  dialog?: ReaderDialog;
  title: string;
  heading?: ReactNode;
  actions: ReactNode;
  refreshControl?: ReactNode;
  children: ReactNode;
}) {
  if (dialog) {
    return (
      <Modal
        {...dialog}
        variant="reader"
        title={heading}
        bodyClassName={styles.readerBody}
        actions={actions}
      >
        {children}
      </Modal>
    );
  }
  return (
    <section className={styles.pinnedReader} data-pinned-reader aria-label={title}>
      {refreshControl}
      <header className={styles.pinnedHeader}>
        <h1>{heading}</h1>
        <div className={styles.readerActions}>{actions}</div>
      </header>
      <div className={styles.readerBody}>{children}</div>
    </section>
  );
}
