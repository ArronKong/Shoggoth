import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import HtmlPageReader from "../components/HtmlPageReader";
import PageReader from "../components/PageReader";
import type { RegisterPinnedReport } from "../components/PinnedReportSlot";
import { isHtmlPinId, isPinnedPageId, usePinnedPages } from "../lib/pinnedPages";

export default function PinnedPageView({ registerChat }: { registerChat: RegisterPinnedReport }) {
  const { pageId } = useParams();
  const { t } = useTranslation();
  if (!isPinnedPageId(pageId))
    return <div role="status">{t("chat.pageArtifact.previewUnavailable")}</div>;
  return <PinnedPage key={pageId} id={pageId} registerChat={registerChat} />;
}

function PinnedPage({ id, registerChat }: { id: string; registerChat: RegisterPinnedReport }) {
  const { t } = useTranslation();
  const saved = usePinnedPages().find((page) => page.id === id);
  // Keep the open page readable if the user unpins it while viewing it.
  const [opened] = useState(saved);
  if (isHtmlPinId(id)) {
    const page = saved ?? opened;
    return page?.htmlPage ? (
      <HtmlPageReader page={page} source={page.htmlPage} />
    ) : (
      <div role="status">{t("chat.pageArtifact.previewUnavailable")}</div>
    );
  }
  return (
    <PageReader
      pageId={id}
      title={saved?.title ?? t("chat.pageArtifact.page")}
      registerChat={registerChat}
    />
  );
}
