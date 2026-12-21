import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getBackgroundTask } from "../../api/client";
import completedIcon from "../../assets/figma/background-task/completed.svg";
import failedIcon from "../../assets/figma/background-task/failed.svg";
import FusionLoader from "../../components/FusionLoader";
import type { BackgroundTask, BackgroundTaskStatus } from "../../types";
import { recordCompletedBackgroundTaskOpened } from "../../lib/productTelemetry";
import { IconQuote } from "../chatIcons";
import styles from "./BackgroundTaskCard.module.css";

const ACTIVE: BackgroundTaskStatus[] = ["starting", "queued", "running", "stopping"];
const ATTENTION: BackgroundTaskStatus[] = [
  "waiting_approval",
  "waiting_input",
  "needs_verification",
];

export function backgroundTaskTone(status: BackgroundTaskStatus) {
  if (ACTIVE.includes(status)) return "active";
  if (ATTENTION.includes(status)) return "attention";
  return status === "completed"
    ? "done"
    : status === "failed" || status === "interrupted"
      ? "error"
      : "idle";
}

/** One task the dispatching reply handed to the background; opens its details. */
export default function BackgroundTaskCard({
  task,
  sourceSessionKey,
  onOpen,
}: {
  task: BackgroundTask;
  sourceSessionKey?: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const tone = backgroundTaskTone(task.status);
  const isSideChat = Boolean(task.selection);
  const card = useRef<HTMLButtonElement>(null);
  const quoteId = useId();
  const [selectedText, setSelectedText] = useState("");
  useEffect(() => {
    if (!isSideChat || !sourceSessionKey || !card.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver((entries) => {
      if (controller.signal.aborted || !entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void getBackgroundTask(sourceSessionKey, task.taskId, controller.signal).then(
        (detail) => {
          if (!controller.signal.aborted)
            setSelectedText(detail.selectedText?.replace(/\s+/gu, " ").trim() ?? "");
        },
        () => {
          /* The card can still open if the preview could not be read. */
        },
      );
    });
    observer.observe(card.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [isSideChat, sourceSessionKey, task.taskId]);
  const label = t(isSideChat ? "excerpt.background" : "backgroundTask.label");
  const status = t(`backgroundTask.status.${task.status}`);
  const showReport =
    !isSideChat &&
    (task.report === "held" ||
      (task.status === "completed" && task.report !== "none" && task.report !== "delivered"));
  const icon = tone === "done" ? completedIcon : tone === "error" ? failedIcon : null;
  return (
    <button
      ref={card}
      type="button"
      className={styles.card}
      data-tone={isSideChat && tone !== "attention" ? "idle" : tone}
      data-side-chat={isSideChat || undefined}
      onClick={(event) => {
        if (event.isTrusted && !isSideChat && task.status === "completed")
          recordCompletedBackgroundTaskOpened();
        onOpen();
      }}
      aria-label={`${label} · ${task.title} · ${status}`}
      aria-describedby={isSideChat && selectedText ? quoteId : undefined}
    >
      <span className={styles.meta}>
        {isSideChat ? (
          <span className={styles.quote}>
            <IconQuote className="chat-quote-icon" />
            <span id={quoteId} className={styles.quoteText} title={selectedText}>
              {selectedText}
            </span>
          </span>
        ) : (
          <span className={styles.status}>
            {tone === "active" || tone === "attention" ? (
              <FusionLoader size="sm" className={styles.loader} preserveBallEdges />
            ) : icon ? (
              <img className={styles.icon} src={icon} alt="" />
            ) : (
              <span className={styles.dot} aria-hidden="true" />
            )}
            <span>{status}</span>
          </span>
        )}
        <span className={styles.label}>
          {isSideChat && tone === "attention" ? `${label} · ${status}` : label}
        </span>
      </span>
      <span className={styles.title}>{task.title}</span>
      {showReport && (
        <span className={styles.report}>{t(`backgroundTask.report.${task.report}`)}</span>
      )}
    </button>
  );
}
