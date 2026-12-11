import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import { cronGroupChatPath } from "../../lib/cronChatHandoff";
import { legacyWatchHeader } from "../../lib/groupReply";
import { md, toSanitizedMarkdownHtml } from "../../lib/markdown";
import type { DashboardActivityWatchHit } from "../../types";
import InspirationActionIcon from "../InspirationActionIcon";
import reportStyles from "../cron/CronRunReportModal.module.css";
import WatchMessageAttribution from "../WatchMessageAttribution";

export function watchActivityPreview(text: string): string {
  const body = text.replace(legacyWatchHeader, "");
  return md
    .parse(body, {})
    .filter((token) => token.type === "inline")
    .map((token) =>
      (token.children ?? [])
        .map((part) => (part.type.endsWith("break") ? " " : part.content))
        .join(""),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export default function WatchActivityModal({
  activity,
  agentName,
  onClose,
}: {
  activity: DashboardActivityWatchHit | null;
  agentName?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const time =
    activity &&
    new Date(activity.occurredAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const target = activity?.conversation;
  const conversationPath =
    target?.kind === "group"
      ? cronGroupChatPath(target)
      : target?.kind === "chat"
        ? `/chat?backend=${encodeURIComponent(activity!.backendId)}&session=${encodeURIComponent(target.sessionKey)}`
        : null;
  const openLabel = t("tasks.openSession");
  return (
    <Modal
      open={activity !== null}
      onClose={onClose}
      title={activity?.title}
      variant="report"
      subtitle={activity && [agentName || activity.agentId, time].filter(Boolean).join(" · ")}
      actions={
        conversationPath && (
          <button
            type="button"
            className={reportStyles.iconBtn}
            aria-label={openLabel}
            title={openLabel}
            onClick={() => {
              onClose();
              navigate(conversationPath);
            }}
          >
            <InspirationActionIcon name="session" />
          </button>
        )
      }
    >
      {activity && (
        <section className={reportStyles.card}>
          <div
            className="chat-md cron-delivery-md"
            data-selectable-text
            // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized HTML rendering
            dangerouslySetInnerHTML={{
              __html: toSanitizedMarkdownHtml(activity.summary.replace(legacyWatchHeader, "")),
            }}
          />
          {!!activity.sources?.length && (
            <WatchMessageAttribution
              sourcesOnly
              details={{ title: activity.title, sources: activity.sources }}
            />
          )}
        </section>
      )}
    </Modal>
  );
}
