import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import HtmlPageReader from "../components/HtmlPageReader";
import PageReader from "../components/PageReader";
import { isHtmlPinId, isPinnedPageId, usePinnedPages } from "../lib/pinnedPages";

export default function PinnedPageView() {
  const { pageId } = useParams();
  const { t } = useTranslation();
  if (!isPinnedPageId(pageId))
    return <div role="status">{t("chat.pageArtifact.previewUnavailable")}</div>;
  return <PinnedPage key={pageId} id={pageId} />;
}

function PinnedPage({ id }: { id: string }) {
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
  return <PageReader pageId={id} title={saved?.title ?? t("chat.pageArtifact.page")} />;
}
