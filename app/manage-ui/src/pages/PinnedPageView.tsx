import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import PageReader from "../components/PageReader";
import { isPageId } from "../lib/chatUiContent";
import { usePinnedPages } from "../lib/pinnedPages";

export default function PinnedPageView() {
  const { pageId } = useParams();
  const { t } = useTranslation();
  if (!isPageId(pageId))
    return <div role="status">{t("chat.pageArtifact.previewUnavailable")}</div>;
  return <PinnedPage key={pageId} id={pageId} />;
}

function PinnedPage({ id }: { id: string }) {
  const { t } = useTranslation();
  const saved = usePinnedPages().find((page) => page.id === id);
  return <PageReader pageId={id} title={saved?.title ?? t("chat.pageArtifact.page")} />;
}
