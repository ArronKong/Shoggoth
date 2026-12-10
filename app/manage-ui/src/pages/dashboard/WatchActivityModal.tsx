import Modal from "../../components/Modal";
import { legacyWatchHeader } from "../../lib/groupReply";
import { md, toSanitizedMarkdownHtml } from "../../lib/markdown";
import type { DashboardActivityWatchHit } from "../../types";
import reportStyles from "../cron/CronRunReportModal.module.css";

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
  const time =
    activity &&
    new Date(activity.occurredAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  return (
    <Modal
      open={activity !== null}
      onClose={onClose}
      title={activity?.title}
      variant="report"
      subtitle={activity && [agentName || activity.agentId, time].filter(Boolean).join(" · ")}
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
        </section>
      )}
    </Modal>
  );
}
