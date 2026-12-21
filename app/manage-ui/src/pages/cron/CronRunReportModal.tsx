// 定时任务单次运行结果弹窗（设计稿 246:1193；出错 426:1071）。Cron 页日历和
// Dashboard 最近运行共用：标题行右侧有会话、重跑、编辑和关闭操作，下面是
// 助理·时间·模型·耗时信息区（设计稿的 Provider 位按用户要求换成模型），再下面是
// 可滚动的白色正文卡。
import { IconPencil } from "../../components/ActionIcons";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { listCronJobs, runCronJob } from "../../api/client";
import Modal from "../../components/Modal";
import { SkeletonShape } from "../../components/Skeleton";
import AgentAvatar from "../../components/AgentAvatar";
import { useToast } from "../../components/ui";
import { cronForceRunResumesPaused, useBackendCatalog } from "../../lib/backends";
import { translateGatewayError } from "../../lib/gatewayErrors";
import { measureTelemetry } from "../../lib/productTelemetry";
import type { CronRun } from "../../types";
import { fmtMs } from "../usage/charts";
import { formatCronTime } from "./cronPresets";
import { isCronMisfireSkipped } from "./runPresentation";
import ManagedRunFiles from "../agents/ManagedRunFiles";
import "../../components/ChatMarkdown.css";
import styles from "./CronRunReportModal.module.css";

// 图标与导航图标同一语言：1.2 描边、圆头圆角，32 盒子里约 14px 的字形。
const ICON_STROKE = {
  stroke: "currentColor",
  strokeWidth: 1.2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function ChatGlyph() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <g {...ICON_STROKE}>
        <path
          d="M9.5 10.5H17.75C20.373 10.5 22.5 12.627 22.5 15.25V16.75C22.5 19.373 20.373 21.5 17.75 21.5H14.25C11.627 21.5 9.5 19.373 9.5 16.75Z"
          strokeLinejoin="miter"
        />
        <path d="M13 16H13.01M16 16H16.01M19 16H19.01" strokeWidth={2.4} />
      </g>
    </svg>
  );
}

// A request can still be pending after switching to the other report entry point.
const pendingReruns = new Set<string>();
type CronRerun = { jobId: string; onTriggered: () => Promise<void> };

function RerunButton({ jobId, backendId, onTriggered }: CronRerun & { backendId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const backends = useBackendCatalog("cron");
  const [submitting, setSubmitting] = useState(false);
  const label = t("cron.rerun");

  const rerun = async () => {
    if (pendingReruns.has(jobId)) return;
    pendingReruns.add(jobId);
    setSubmitting(true);
    try {
      // Historical reports can outlive a job or point to a job whose state has changed.
      const jobs = await listCronJobs({ backend: backendId });
      const job = jobs.find((item) => item.id === jobId && item.backendId === backendId);
      if (!job || job.actions?.run === false) {
        toast.info(t("notif.cronUnavailable"));
        return;
      }
      if (
        cronForceRunResumesPaused(
          backends.find((backend) => backend.id === backendId),
          job,
        )
      ) {
        toast.info(t("cron.rerunPaused"));
        return;
      }
      await measureTelemetry("cron_run", backendId, () => runCronJob(jobId, "force"));
      toast.success(t("cron.rerunRequested"));
      await onTriggered().catch(() => {
        /* The page handles its refresh errors. */
      });
    } catch (error) {
      toast.error(translateGatewayError(error instanceof Error ? error.message : String(error), t));
    } finally {
      pendingReruns.delete(jobId);
      setSubmitting(false);
    }
  };

  return (
    <button
      type="button"
      data-icon-button=""
      className={`${styles.iconBtn} ${styles.rerunBtn}`}
      onClick={() => void rerun()}
      disabled={submitting}
      aria-busy={submitting || undefined}
      aria-label={label}
      title={label}
    >
      {submitting ? (
        <span className="ui-activity-indicator" aria-hidden="true" />
      ) : (
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path
            d="M10.5 11.4C10.5 9.6 11.8 8.9 13.4 9.8L21.8 14.55C23.3 15.4 23.3 16.6 21.8 17.45L13.4 22.2C11.8 23.1 10.5 22.4 10.5 20.6Z"
            {...ICON_STROKE}
          />
        </svg>
      )}
    </button>
  );
}

export default function CronRunReportModal({
  open,
  onClose,
  onOpenChangeComplete,
  title,
  failed,
  agentId,
  backendId,
  runId,
  agentName,
  run,
  loading = false,
  model,
  children,
  onAskInChat,
  onOpenGroupChat,
  rerun,
  onEdit,
  editDisabled,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  title: ReactNode;
  failed: boolean;
  agentId?: string;
  backendId?: string;
  runId?: string;
  agentName?: string;
  run?: Pick<
    CronRun,
    "status" | "summary" | "startedAt" | "finishedAt" | "durationMs" | "scheduleRecovery"
  > | null;
  loading?: boolean;
  // 这次运行用的模型；页面负责回退（任务配置 / 默认模型文案），缺省显示「—」。
  model?: string;
  children: ReactNode;
  // 没有可追问的会话或正文时不传，图标随之隐藏。
  onAskInChat?: () => void;
  onOpenGroupChat?: () => void;
  rerun?: CronRerun;
  onEdit: () => void;
  editDisabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const recovery = run?.scheduleRecovery;
  const expired = recovery?.reason === "expired";
  const catchUp = recovery?.reason === "catch-up" ? recovery : undefined;
  const missedSchedule =
    expired || recovery?.reason === "missed" || isCronMisfireSkipped(backendId, run);
  const time = formatCronTime(
    missedSchedule
      ? (recovery?.scheduledAt ?? run?.startedAt)
      : catchUp
        ? catchUp.startedAt
        : run?.startedAt,
    locale,
  );
  const skippedAt = missedSchedule ? formatCronTime(run?.finishedAt, locale) : undefined;
  const earlierMisses = recovery?.countCapped
    ? t("cron.runEarlierMissesCapped")
    : recovery?.coalescedCount
      ? t(catchUp ? "cron.runEarlierCoalesced" : "cron.runEarlierMisses", {
          count: recovery.coalescedCount,
        })
      : "";
  const displayModel = missedSchedule ? undefined : model;
  const timeClass = missedSchedule ? styles.missedRunTime : undefined;
  const chatAction = onOpenGroupChat ?? onAskInChat;
  const chatLabel = t(onOpenGroupChat ? "chat.openOriginalGroup" : "cron.askInChat");

  const actions = (
    <>
      {!missedSchedule && chatAction && (
        <button
          type="button"
          data-icon-button=""
          className={styles.iconBtn}
          onClick={chatAction}
          aria-label={chatLabel}
          title={chatLabel}
        >
          <ChatGlyph />
        </button>
      )}
      {failed && !missedSchedule && backendId && rerun?.jobId && (
        <RerunButton key={rerun.jobId} {...rerun} backendId={backendId} />
      )}
      <button
        type="button"
        data-icon-button=""
        className={styles.iconBtn}
        onClick={onEdit}
        disabled={editDisabled}
        aria-label={t("common.edit")}
        title={t("common.edit")}
      >
        <IconPencil size={20} />
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      onOpenChangeComplete={onOpenChangeComplete}
      title={title}
      variant="report"
      tone={failed ? "error" : undefined}
      actions={actions}
    >
      <dl className={styles.meta}>
        <dt>{t("dashboard.agentLabel")}</dt>
        <dd>
          {agentId ? (
            <span className={styles.agent}>
              <AgentAvatar agentId={agentId} className={styles.avatar} />
              <span className={styles.ellipsis}>{agentName || agentId}</span>
            </span>
          ) : (
            "—"
          )}
        </dd>
        <dt>
          {t(
            missedSchedule
              ? "cron.runScheduledAt"
              : catchUp
                ? "cron.runStartedAt"
                : "dashboard.timeLabel",
          )}
        </dt>
        <dd className={timeClass} title={missedSchedule ? time : undefined}>
          {time}
        </dd>
        <dt>{t("dashboard.modelLabel")}</dt>
        <dd title={displayModel}>{displayModel || "—"}</dd>
        <dt>{t(missedSchedule ? "cron.runSkippedAt" : "dashboard.durationLabel")}</dt>
        <dd className={timeClass} title={skippedAt}>
          {skippedAt ?? (typeof run?.durationMs === "number" ? fmtMs(run.durationMs) : "—")}
        </dd>
      </dl>
      <section className={styles.card}>
        {missedSchedule ? (
          <>
            <h4 className={styles.cardLabel}>
              {t(expired ? "cron.resultExpired" : "cron.resultSkipped")}
            </h4>
            <p data-selectable-text>
              {time !== "—" && `${t("cron.misfireScheduledFor", { time })} `}
              {t(expired ? "cron.misfireExpiredMessage" : "cron.misfireSkippedMessage")}
              {earlierMisses && ` ${earlierMisses}`}
            </p>
          </>
        ) : (
          <>
            {catchUp && (
              <ReportNote>
                {t("cron.runCatchUp", { time: formatCronTime(catchUp.scheduledAt, locale) })}
                {earlierMisses && ` · ${earlierMisses}`}
              </ReportNote>
            )}
            {children}
            {loading ? (
              <ReportLoading expanded={(run?.summary?.length ?? 0) > 240} />
            ) : (
              open &&
              backendId &&
              agentId &&
              runId && <ManagedRunFiles backend={backendId} agentId={agentId} runId={runId} />
            )}
          </>
        )}
      </section>
    </Modal>
  );
}

function ReportLoading({ expanded }: { expanded: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={styles.loading} data-expanded={expanded} role="status" aria-busy="true">
      <span className={styles.note}>{t("dashboard.fullTextLoading")}</span>
      {Array.from({ length: expanded ? 7 : 1 }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
        <div key={index} className={styles.placeholder} aria-hidden="true">
          <SkeletonShape style={{ width: "42%", height: "1.1em" }} />
          <SkeletonShape />
          <SkeletonShape style={{ width: "93%" }} />
          <SkeletonShape style={{ width: "70%" }} />
        </div>
      ))}
    </div>
  );
}

// 正文卡里的提示行：默认灰色说明；error 为红色错误原因。
export function ReportNote({ children, error }: { children: ReactNode; error?: boolean }) {
  return (
    <p className={error ? styles.error : styles.note} data-selectable-text={error || undefined}>
      {children}
    </p>
  );
}

// 红色背景只看这次执行本身是否失败。OpenClaw 在「必需投递」失败时也会把
// completionStatus 记成 failed，但正文已经产出，不能整窗标红；投递失败由正文卡
// 顶部的提示行说明。没有执行状态时才退回 completionStatus。
export function runExecutionFailed(
  status?: string | null,
  completionStatus?: string | null,
): boolean {
  const value = status || completionStatus;
  return value === "error" || value === "failed";
}
