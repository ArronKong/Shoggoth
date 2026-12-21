import { useTranslation } from "react-i18next";
import { ChatBubbleGlyph } from "../components/ChatBubbleGlyph";

export default function TaskCommentCount({
  count,
  className,
}: {
  count: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = t("tasks.commentsCount", { count });
  return (
    <span className={className} title={label} role="img" aria-label={label}>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
        style={{ verticalAlign: "middle", marginInlineEnd: 2 }}
      >
        <ChatBubbleGlyph />
      </svg>
      {count}
    </span>
  );
}
