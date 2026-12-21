// 定时任务单次运行结果弹窗（设计稿 246:1193；出错 426:1071）。Cron 页日历和
// Dashboard 最近运行共用：标题行右侧有会话、重跑、编辑和关闭操作，下面是
// 助理·时间·模型·耗时信息区（设计稿的 Provider 位按用户要求换成模型），再下面是
// 可滚动的白色正文卡。
import { IconPencil } from "../../components/ActionIcons";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  getCronLatestDelivery,
  getCronRunTrajectory,
  getCronRunsPage,
  getNativeCronRunDelivery,
  listCronJobs,
  runCronJob,
} from "../../api/client";
import Modal from "../../components/Modal";
import { SkeletonShape } from "../../components/Skeleton";
import AgentAvatar from "../../components/AgentAvatar";
import PillTabs from "../../components/PillTabs";
import { useToast } from "../../components/ui";
import { cronForceRunResumesPaused, useBackendCatalog } from "../../lib/backends";
import { translateGatewayError } from "../../lib/gatewayErrors";
import { createAsyncRequestController } from "../../lib/lowUiLifecycle";
import { toSanitizedMarkdownHtml } from "../../lib/markdown";
import { measureTelemetry } from "../../lib/productTelemetry";
import type { CronDelivery, CronRun, CronRunTrajectory, CronTrajectoryPart } from "../../types";
import { fmtMs } from "../usage/charts";
import { formatCronTime } from "./cronPresets";
import { cronExecutionView, isCronMisfireSkipped } from "./runPresentation";
import ManagedRunFiles from "../agents/ManagedRunFiles";
import "../../components/ChatMarkdown.css";
import styles from "./CronRunReportModal.module.css";

// 图标与导航图标同一语言：1.2 描边、圆头圆角。
const ICON_STROKE = { stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
const HISTORY_PAGE_SIZE = 15;

type HistoryStatusFilter = "all" | "ok" | "error" | "skipped";
export type CronReportTab = "report" | "history";

function PlayGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 3.6C4.5 2.7 5.2 2.35 6 2.8L12.2 6.35C12.95 6.8 12.95 7.7 12.2 8.15L6 11.7C5.2 12.15 4.5 11.8 4.5 10.9Z" {...ICON_STROKE} />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <g {...ICON_STROKE}>
        <path d="M5.5 3.2V12.8" />
        <path d="M10.5 3.2V12.8" />
      </g>
    </svg>
  );
}

function ChatGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <g {...ICON_STROKE}>
        <path d="M2.5 7.4C2.5 5.1 4.4 3.2 6.7 3.2H9.3C11.6 3.2 13.5 5.1 13.5 7.4V8.6C13.5 10.9 11.6 12.8 9.3 12.8H2.5V7.4Z" />
        <path d="M5.7 8H5.71M8 8H8.01M10.3 8H10.31" strokeWidth={1.8} />
      </g>
    </svg>
  );
}

function ErrorGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={styles.detailErrorIcon}>
      <circle cx="8" cy="8" r="6.25" {...ICON_STROKE} />
      <path d="M8 5V8.4M8 11H8.01" {...ICON_STROKE} />
    </svg>
  );
}

function ChevronDownGlyph({ open }: { open: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`${styles.trajectoryChevron}${open ? ` ${styles.trajectoryChevronOpen}` : ""}`}
    >
      <path d="M4 6.2L8 10.2L12 6.2" {...ICON_STROKE} />
    </svg>
  );
}

function runKey(run: CronRun, index: number): string {
  return run.runId || `${run.startedAt ?? "na"}-${run.finishedAt ?? "na"}-${index}`;
}

function formatTrajectoryArgPreview(args?: Record<string, unknown>): string {
  if (!args) return "";
  const entries = Object.entries(args);
  if (entries.length === 0) return "";
  for (const [, value] of entries) {
    if (typeof value === "string" && value.trim()) {
      const compact = value.trim().replace(/\s+/g, " ");
      return compact.length > 72 ? `${compact.slice(0, 72)}…` : compact;
    }
  }
  try {
    const raw = JSON.stringify(args);
    return raw.length > 72 ? `${raw.slice(0, 72)}…` : raw;
  } catch {
    return "";
  }
}

function formatTrajectoryStepLabel(part: CronTrajectoryPart, t: (key: string) => string): string {
  if (part.type === "toolCall") {
    const name = part.toolName || "tool";
    const preview = formatTrajectoryArgPreview(part.toolArgs);
    return preview ? `${name} — ${preview}` : name;
  }
  if (part.type === "toolResult") {
    const name = part.toolName || "tool";
    const snippet = part.text ? part.text.trim().replace(/\s+/g, " ") : "";
    const shortSnippet = snippet.length > 80 ? `${snippet.slice(0, 80)}…` : snippet;
    return shortSnippet ? `${name} — ${shortSnippet}` : name;
  }
  if (part.type === "thinking") {
    const snippet = part.text ? part.text.trim().replace(/\s+/g, " ") : "";
    const shortSnippet = snippet.length > 80 ? `${snippet.slice(0, 80)}…` : snippet;
    return shortSnippet ? `${t("cron.trajectoryThinking")} — ${shortSnippet}` : t("cron.trajectoryThinking");
  }
  const snippet = part.text ? part.text.trim().replace(/\s+/g, " ") : "";
  const shortSnippet = snippet.length > 80 ? `${snippet.slice(0, 80)}…` : snippet;
  return shortSnippet ? `${t("cron.trajectoryText")} — ${shortSnippet}` : t("cron.trajectoryText");
}

function formatStepDuration(parts: CronTrajectoryPart[], index: number, locale: string): string {
  const current = parts[index]?.ts;
  const previous = index > 0 ? parts[index - 1]?.ts : undefined;
  if (typeof current === "number" && typeof previous === "number" && current >= previous) {
    return fmtMs(current - previous);
  }
  if (typeof current === "number") {
    return formatCronTime(current, locale);
  }
  return "";
}
// A request can still be pending after switching to the other report entry point.
const pendingReruns = new Set<string>();
type CronRerun = { jobId: string; onTriggered: () => Promise<void> };

function RerunButton({ jobId, backendId, onTriggered }: CronRerun & { backendId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const backends = useBackendCatalog("cron");
  const [submitting, setSubmitting] = useState(false);
  const label = t("cron.runNow");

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
      if (cronForceRunResumesPaused(backends.find((backend) => backend.id === backendId), job)) {
        toast.info(t("cron.rerunPaused"));
        return;
      }
      await measureTelemetry("cron_run", backendId, () => runCronJob(jobId, "force"));
      toast.success(t("cron.rerunRequested"));
      await onTriggered().catch(() => { /* The page handles its refresh errors. */ });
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
      className={`${styles.actionBtn} ${styles.rerunBtn}`}
      onClick={() => void rerun()}
      disabled={submitting}
      aria-busy={submitting || undefined}
      aria-label={label}
      title={label}
    >
      <span className={styles.actionIcon}>
        {submitting ? <span className="ui-activity-indicator" aria-hidden="true" /> : <PlayGlyph />}
      </span>
      <span className={styles.actionLabel}>{label}</span>
    </button>
  );
}

export default function CronRunReportModal({
  open,
  onClose,
  onOpenChangeComplete,
  title,
  failed,
  jobId,
  initialTab = "report",
  agentId,
  backendId,
  runId,
  agentName,
  run,
  loading = false,
  model,
  enabled,
  canRun,
  canToggle,
  runBusy,
  toggleBusy,
  children,
  onAskInChat,
  onOpenGroupChat,
  onRunNow,
  onToggleEnabled,
  rerun,
  onEdit,
  editDisabled,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  title: ReactNode;
  failed: boolean;
  jobId?: string;
  initialTab?: CronReportTab;
  agentId?: string;
  backendId?: string;
  runId?: string;
  agentName?: string;
  run?: Pick<CronRun, "status" | "summary" | "startedAt" | "finishedAt" | "durationMs" | "scheduleRecovery"> | null;
  loading?: boolean;
  // 这次运行用的模型；页面负责回退（任务配置 / 默认模型文案），缺省显示「—」。
  model?: string;
  enabled?: boolean;
  canRun?: boolean;
  canToggle?: boolean;
  runBusy?: boolean;
  toggleBusy?: boolean;
  children: ReactNode;
  // 没有可追问的会话或正文时不传，图标随之隐藏。
  onAskInChat?: () => void;
  onOpenGroupChat?: () => void;
  onRunNow?: () => Promise<void> | void;
  onToggleEnabled?: () => Promise<void> | void;
  rerun?: CronRerun;
  onEdit: () => void;
  editDisabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.resolvedLanguage || i18n?.language;
  const effectiveJobId = jobId ?? rerun?.jobId;

  const [activeTab, setActiveTab] = useState<CronReportTab>(initialTab);
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [historyRuns, setHistoryRuns] = useState<CronRun[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedRunKey, setSelectedRunKey] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<CronRun | null>(null);
  const [selectedDelivery, setSelectedDelivery] = useState<CronDelivery | null>(null);
  const [selectedLoading, setSelectedLoading] = useState(false);
  const [trajectory, setTrajectory] = useState<CronRunTrajectory | null>(null);
  const [trajectoryExpanded, setTrajectoryExpanded] = useState(true);

  const asyncControllerRef = useRef<ReturnType<typeof createAsyncRequestController> | null>(null);
  if (!asyncControllerRef.current) {
    asyncControllerRef.current = createAsyncRequestController();
  }
  const asyncController = asyncControllerRef.current;

  useEffect(() => {
    asyncController.mount();
    return () => {
      asyncController.unmount();
    };
  }, [asyncController]);

  // Reset modal tab & history state when opening or switching job, and invalidate stale async requests on close.
  useEffect(() => {
    if (!open) {
      asyncController.invalidate();
      return;
    }
    setActiveTab(effectiveJobId ? initialTab : "report");
    setStatusFilter("all");
    setHistoryRuns([]);
    setNextOffset(null);
    setHistoryError(null);
    setSelectedRunKey(null);
    setSelectedRun(null);
    setSelectedDelivery(null);
    setSelectedLoading(false);
    setTrajectory(null);
    setTrajectoryExpanded(true);
  }, [open, effectiveJobId, initialTab, asyncController]);

  const loadHistoryPage = useCallback(async (filter: HistoryStatusFilter, offset: number, append: boolean) => {
    if (!effectiveJobId) return;
    const context = `history:${effectiveJobId}:${filter}:${offset}`;
    const ticket = asyncController.begin("history", context);
    if (append) setHistoryLoadingMore(true);
    else {
      setHistoryLoading(true);
      setHistoryError(null);
    }
    try {
      const page = await getCronRunsPage(effectiveJobId, {
        limit: HISTORY_PAGE_SIZE,
        offset,
        status: filter === "all" ? undefined : filter,
        sortDir: "desc",
      });
      if (!asyncController.isCurrent(ticket, context)) return;
      const items = page.runs || [];
      setHistoryRuns((prev) => (append ? [...prev, ...items] : items));
      setNextOffset(typeof page.nextOffset === "number" ? page.nextOffset : null);
      if (page.sourceError) setHistoryError(page.sourceError);
    } catch (error) {
      if (!asyncController.isCurrent(ticket, context)) return;
      setHistoryError(error instanceof Error ? error.message : String(error));
    } finally {
      if (asyncController.isCurrent(ticket, context)) {
        setHistoryLoading(false);
        setHistoryLoadingMore(false);
      }
    }
  }, [effectiveJobId, asyncController]);

  useEffect(() => {
    if (!open || activeTab !== "history" || !effectiveJobId) return;
    setSelectedRunKey(null);
    setSelectedDelivery(null);
    setTrajectory(null);
    void loadHistoryPage(statusFilter, 0, false);
  }, [open, activeTab, effectiveJobId, statusFilter, loadHistoryPage]);

  const selectHistoricalRun = useCallback(async (item: CronRun, key: string) => {
    if (!effectiveJobId) return;
    if (selectedRunKey === key) {
      setSelectedRunKey(null);
      return;
    }
    setSelectedRunKey(key);
    setSelectedRun(item);
    setSelectedDelivery(null);
    setTrajectory(null);
    setTrajectoryExpanded(true);
    setSelectedLoading(true);

    const context = `run:${effectiveJobId}:${key}`;
    const deliveryTicket = asyncController.begin("run-delivery", context);
    const trajectoryTicket = asyncController.begin("run-trajectory", context);

    const fetchTrajectory = (sessionKey: string | undefined, targetRunId: string | undefined) => {
      if (!sessionKey && !targetRunId) return;
      void getCronRunTrajectory(effectiveJobId, sessionKey || "", targetRunId)
        .then((result) => {
          if (asyncController.isCurrent(trajectoryTicket, context)) {
            setTrajectory(result?.supported ? result : null);
          }
        })
        .catch(() => {
          if (asyncController.isCurrent(trajectoryTicket, context)) {
            setTrajectory(null);
          }
        });
    };

    if (item.sessionKey || item.runId) {
      fetchTrajectory(item.sessionKey, item.runId);
    }

    try {
      let nextDelivery: CronDelivery;
      if (item.runId) {
        try {
          nextDelivery = await getNativeCronRunDelivery(effectiveJobId, item.runId);
        } catch {
          nextDelivery = await getCronLatestDelivery(effectiveJobId, item.startedAt ?? undefined);
        }
      } else {
        nextDelivery = await getCronLatestDelivery(effectiveJobId, item.startedAt ?? undefined);
      }
      if (!asyncController.isCurrent(deliveryTicket, context)) return;
      setSelectedDelivery(nextDelivery);
      if (!item.sessionKey && !item.runId && (nextDelivery.sessionKey || nextDelivery.runId)) {
        fetchTrajectory(nextDelivery.sessionKey, nextDelivery.runId);
      }
    } catch {
      if (!asyncController.isCurrent(deliveryTicket, context)) return;
      setSelectedDelivery(null);
    } finally {
      if (asyncController.isCurrent(deliveryTicket, context)) {
        setSelectedLoading(false);
      }
    }
  }, [effectiveJobId, selectedRunKey, asyncController]);

  const activeRun = selectedRun ? (selectedDelivery ?? selectedRun) : run;
  const activeRunId = selectedRun ? (selectedDelivery?.runId ?? selectedRun.runId) : runId;
  const activeFailed = selectedRun
    ? runExecutionFailed(selectedDelivery?.status ?? selectedRun.status, selectedRun.completionStatus)
    : failed;
  const activeModel = selectedRun
    ? (selectedDelivery?.model
      ? `${selectedDelivery.provider ? `${selectedDelivery.provider}/` : ""}${selectedDelivery.model}`
      : selectedRun.model
        ? `${selectedRun.provider ? `${selectedRun.provider}/` : ""}${selectedRun.model}`
        : model)
    : model;

  const recovery = activeRun?.scheduleRecovery;
  const expired = recovery?.reason === "expired";
  const catchUp = recovery?.reason === "catch-up" ? recovery : undefined;
  const missedSchedule = expired || recovery?.reason === "missed" || isCronMisfireSkipped(backendId, activeRun);
  const time = formatCronTime(missedSchedule ? recovery?.scheduledAt ?? activeRun?.startedAt
    : catchUp ? catchUp.startedAt : activeRun?.startedAt, locale);
  const skippedAt = missedSchedule ? formatCronTime(activeRun?.finishedAt, locale) : undefined;
  const earlierMisses = recovery?.countCapped
    ? t("cron.runEarlierMissesCapped")
    : recovery?.coalescedCount
      ? t(catchUp ? "cron.runEarlierCoalesced" : "cron.runEarlierMisses", { count: recovery.coalescedCount })
      : "";
  const displayModel = missedSchedule ? undefined : activeModel;
  const timeClass = missedSchedule ? styles.missedRunTime : undefined;
  const chatAction = onOpenGroupChat ?? onAskInChat;
  const chatLabel = t(onOpenGroupChat ? "chat.openOriginalGroup" : "cron.askInChat");
  const pauseLabel = enabled === false ? t("cron.resume") : t("cron.pause");

  const actions = (
    <>
      {onRunNow ? (
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.rerunBtn}`}
          onClick={() => void onRunNow()}
          disabled={runBusy || canRun === false}
          aria-busy={runBusy || undefined}
          aria-label={t("cron.runNow")}
          title={t("cron.runNow")}
        >
          <span className={styles.actionIcon}>
            {runBusy ? <span className="ui-activity-indicator" aria-hidden="true" /> : <PlayGlyph />}
          </span>
          <span className={styles.actionLabel}>{t("cron.runNow")}</span>
        </button>
      ) : (
        !missedSchedule && backendId && rerun?.jobId && (
          <RerunButton key={rerun.jobId} {...rerun} backendId={backendId} />
        )
      )}
      {onToggleEnabled && (
        <button
          type="button"
          className={styles.actionBtn}
          onClick={() => void onToggleEnabled()}
          disabled={toggleBusy || canToggle === false}
          aria-busy={toggleBusy || undefined}
          aria-label={pauseLabel}
          title={pauseLabel}
        >
          <span className={styles.actionIcon}>
            {toggleBusy ? <span className="ui-activity-indicator" aria-hidden="true" /> : enabled === false ? <PlayGlyph /> : <PauseGlyph />}
          </span>
          <span className={styles.actionLabel}>{pauseLabel}</span>
        </button>
      )}
      {!missedSchedule && chatAction && (
        <button
          type="button"
          className={styles.actionBtn}
          onClick={chatAction}
          aria-label={chatLabel}
          title={chatLabel}
        >
          <span className={styles.actionIcon}><ChatGlyph /></span>
          <span className={styles.actionLabel}>{chatLabel}</span>
        </button>
      )}
      <button
        type="button"
        className={styles.actionBtn}
        onClick={onEdit}
        disabled={editDisabled}
        aria-label={t("common.edit")}
        title={t("common.edit")}
      >
        <span className={styles.actionIcon}><IconPencil size={14} /></span>
        <span className={styles.actionLabel}>{t("common.edit")}</span>
      </button>
    </>
  );

  const filterItems: Array<{ value: HistoryStatusFilter; label: string }> = [
    { value: "all", label: t("cron.historyFilterAll") },
    { value: "ok", label: t("cron.historyFilterSucceeded") },
    { value: "error", label: t("cron.historyFilterFailed") },
    { value: "skipped", label: t("cron.historyFilterSkipped") },
  ];

  const renderStatusBadge = (item: CronRun) => {
    const view = cronExecutionView(item);
    const label = view.tone === "success"
      ? t("cron.resultSuccess")
      : view.tone === "error"
        ? t("cron.resultError")
        : view.tone === "warning"
          ? t("cron.resultSkipped")
          : view.value;
    const toneClass = view.tone === "success"
      ? styles.statusSuccess
      : view.tone === "error"
        ? styles.statusError
        : view.tone === "warning"
          ? styles.statusSkipped
          : styles.statusNeutral;
    return <span className={`${styles.statusBadge} ${toneClass}`}>{label}</span>;
  };

  const renderSelectedHistoricalReport = () => {
    if (!selectedRun) return children;
    if (selectedLoading) return <ReportNote>{t("cron.historyLoadingRun")}</ReportNote>;
    const errText = selectedDelivery?.error || selectedRun.error;
    const fullText = selectedDelivery?.fullText;
    const summaryText = selectedDelivery?.summary || selectedRun.summary;
    return (
      <>
        {errText && <ReportNote error>{translateGatewayError(errText, t)}</ReportNote>}
        {selectedDelivery?.outputDisposition === "silent" ? (
          <ReportNote>{t("cron.silentDelivery")}</ReportNote>
        ) : selectedDelivery?.outputDisposition === "pending" ? (
          <ReportNote>{t("cron.pendingDelivery")}</ReportNote>
        ) : fullText ? (
          <div className="chat-md cron-delivery-md" dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(fullText, true) }} />
        ) : summaryText ? (
          <div className="chat-md cron-delivery-md" dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(summaryText, true) }} />
        ) : !errText ? (
          <ReportNote>{t("cron.deliveryNone")}</ReportNote>
        ) : null}
      </>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      onOpenChangeComplete={onOpenChangeComplete}
      title={title}
      variant="report"
      tone={activeFailed ? "error" : undefined}
      actions={actions}
    >
      {effectiveJobId && (
        <div className={styles.tabsRow}>
          <PillTabs
            value={activeTab}
            onChange={(next) => setActiveTab(next as CronReportTab)}
            items={[
              { value: "report", label: t("cron.tabReport") },
              { value: "history", label: t("cron.tabHistory") },
            ]}
            ariaLabel={t("cron.historyTabToggle")}
          />
        </div>
      )}

      {activeTab === "history" && effectiveJobId ? (
        <div className={styles.historyPane}>
          <div className={styles.filterRow} role="group" aria-label={t("cron.historyFilterLabel")}>
            {filterItems.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`${styles.filterChip}${statusFilter === item.value ? ` ${styles.filterChipActive}` : ""}`}
                aria-pressed={statusFilter === item.value}
                onClick={() => setStatusFilter(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className={styles.historyScroll}>
            <div className={styles.historyList}>
              {historyLoading ? (
                <div className={styles.historyState} role="status">{t("cron.historyLoading")}</div>
              ) : historyError && historyRuns.length === 0 ? (
                <div className={styles.historyState}>{historyError}</div>
              ) : historyRuns.length === 0 ? (
                <div className={styles.historyState}>{t("cron.historyEmpty")}</div>
              ) : (
                historyRuns.map((item, idx) => {
                  const key = runKey(item, idx);
                  const isSelected = selectedRunKey === key;
                  const preview = item.error || item.summary || "";
                  const detailError = isSelected ? (selectedDelivery?.error || item.error || item.errorReason) : undefined;
                  const detailSummary = isSelected ? (selectedDelivery?.summary || item.summary) : undefined;
                  const detailFullText = isSelected && !detailSummary ? selectedDelivery?.fullText : undefined;
                  return (
                    <div key={key} className={`${styles.historyItem}${isSelected ? ` ${styles.historyItemSelected}` : ""}`}>
                      <button
                        type="button"
                        className={styles.historyRow}
                        aria-expanded={isSelected}
                        onClick={() => void selectHistoricalRun(item, key)}
                      >
                        <span className={styles.historyRowLeft}>
                          <span className={styles.historyTime}>
                            {formatCronTime(item.startedAt ?? item.finishedAt, locale)}
                          </span>
                          {renderStatusBadge(item)}
                          {typeof item.durationMs === "number" && (
                            <span className={styles.historyDuration}>{fmtMs(item.durationMs)}</span>
                          )}
                        </span>
                        {preview && (
                          <span className={styles.historyPreview} title={preview}>{preview}</span>
                        )}
                      </button>

                      {isSelected && (
                        <div className={styles.historyDetailWrap}>
                          <div className={styles.historyDetailCard}>
                            {selectedLoading ? (
                              <ReportNote>{t("cron.historyLoadingRun")}</ReportNote>
                            ) : (
                              <>
                                {detailError && (
                                  <div className={styles.detailError}>
                                    <ErrorGlyph />
                                    <span data-selectable-text>
                                      {translateGatewayError(detailError, t)}
                                    </span>
                                  </div>
                                )}
                                {detailSummary && detailSummary !== detailError && (
                                  <div className={styles.detailSummary} data-selectable-text>
                                    {detailSummary}
                                  </div>
                                )}
                                {detailFullText && (
                                  <div
                                    className={`chat-md cron-delivery-md ${styles.detailSummary}`}
                                    dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(detailFullText, true) }}
                                  />
                                )}
                                {!detailError && !detailSummary && !detailFullText && (
                                  <ReportNote>{t("cron.deliveryNone")}</ReportNote>
                                )}
                              </>
                            )}

                            {trajectory?.supported && (
                              <div className={styles.trajectorySection}>
                                <button
                                  type="button"
                                  className={styles.trajectoryToggle}
                                  aria-expanded={trajectoryExpanded}
                                  onClick={() => setTrajectoryExpanded((prev) => !prev)}
                                >
                                  <span>
                                    {trajectory.parts.length > 0
                                      ? t("cron.trajectoryTitleCount", { count: trajectory.parts.length })
                                      : t("cron.trajectoryTitle")}
                                  </span>
                                  <ChevronDownGlyph open={trajectoryExpanded} />
                                </button>
                                {trajectoryExpanded && (
                                  trajectory.parts.length === 0 ? (
                                    <ReportNote>{t("cron.trajectoryEmpty")}</ReportNote>
                                  ) : (
                                    <div className={styles.trajectorySteps}>
                                      {trajectory.parts.map((part, stepIndex) => {
                                        const label = formatTrajectoryStepLabel(part, t);
                                        const meta = formatStepDuration(trajectory.parts, stepIndex, locale);
                                        return (
                                          <div
                                            key={`${part.toolCallId || part.type}-${stepIndex}`}
                                            className={`${styles.trajectoryStep}${part.isError ? ` ${styles.trajectoryStepError}` : ""}`}
                                            title={label}
                                          >
                                            <span className={styles.trajectoryStepText}>
                                              {`${stepIndex + 1}. ${label}`}
                                            </span>
                                            {meta && <span className={styles.trajectoryStepMeta}>{meta}</span>}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )
                                )}
                              </div>
                            )}

                            <div className={styles.detailFooter}>
                              <button
                                type="button"
                                className={styles.viewReportLink}
                                onClick={() => setActiveTab("report")}
                              >
                                {t("cron.historyViewReport")}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {nextOffset !== null && (
              <div className={styles.loadMoreWrap}>
                <button
                  type="button"
                  className={styles.loadMoreBtn}
                  disabled={historyLoadingMore}
                  onClick={() => void loadHistoryPage(statusFilter, nextOffset, true)}
                >
                  {historyLoadingMore ? t("common.loading") : t("cron.historyLoadMore")}
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <dl className={styles.meta}>
            <dt>{t("dashboard.agentLabel")}</dt>
            <dd>
              {agentId ? (
                <span className={styles.agent}>
                  <AgentAvatar agentId={agentId} className={styles.avatar} />
                  <span className={styles.ellipsis}>{agentName || agentId}</span>
                </span>
              ) : "—"}
            </dd>
            <dt>{t(missedSchedule ? "cron.runScheduledAt" : catchUp ? "cron.runStartedAt" : "dashboard.timeLabel")}</dt>
            <dd className={timeClass} title={missedSchedule ? time : undefined}>{time}</dd>
            <dt>{t("dashboard.modelLabel")}</dt>
            <dd title={displayModel}>{displayModel || "—"}</dd>
            <dt>{t(missedSchedule ? "cron.runSkippedAt" : "dashboard.durationLabel")}</dt>
            <dd className={timeClass} title={skippedAt}>
              {skippedAt ?? (typeof activeRun?.durationMs === "number" ? fmtMs(activeRun.durationMs) : "—")}
            </dd>
          </dl>
          <section className={styles.card}>
            {missedSchedule ? (
              <>
                <h4 className={styles.cardLabel}>{t(expired ? "cron.resultExpired" : "cron.resultSkipped")}</h4>
                <p data-selectable-text>
                  {time !== "—" && `${t("cron.misfireScheduledFor", { time })} `}
                  {t(expired ? "cron.misfireExpiredMessage" : "cron.misfireSkippedMessage")}
                  {earlierMisses && ` ${earlierMisses}`}
                </p>
              </>
            ) : (
              <>
                {catchUp && <ReportNote>
                  {t("cron.runCatchUp", { time: formatCronTime(catchUp.scheduledAt, locale) })}
                  {earlierMisses && ` · ${earlierMisses}`}
                </ReportNote>}
                {renderSelectedHistoricalReport()}
                {!selectedRun && loading ? (
                  <ReportLoading expanded={(activeRun?.summary?.length ?? 0) > 240} />
                ) : (
                  open && backendId && agentId && activeRunId && (
                    <ManagedRunFiles backend={backendId} agentId={agentId} runId={activeRunId} />
                  )
                )}
              </>
            )}
          </section>
        </>
      )}
    </Modal>
  );
}

function ReportLoading({ expanded }: { expanded: boolean }) {
  const { t } = useTranslation();
  return <div className={styles.loading} data-expanded={expanded} role="status" aria-busy="true">
    <span className={styles.note}>{t("dashboard.fullTextLoading")}</span>
    {Array.from({ length: expanded ? 7 : 1 }, (_, index) => (
      <div key={index} className={styles.placeholder} aria-hidden="true">
        <SkeletonShape style={{ width: "42%", height: "1.1em" }} />
        <SkeletonShape />
        <SkeletonShape style={{ width: "93%" }} />
        <SkeletonShape style={{ width: "70%" }} />
      </div>
    ))}
  </div>;
}

// 正文卡里的提示行：默认灰色说明；error 为红色错误原因。
export function ReportNote({ children, error }: { children: ReactNode; error?: boolean }) {
  return <p className={error ? styles.error : styles.note} data-selectable-text={error || undefined}>{children}</p>;
}

// 红色背景只看这次执行本身是否失败。OpenClaw 在「必需投递」失败时也会把
// completionStatus 记成 failed，但正文已经产出，不能整窗标红；投递失败由正文卡
// 顶部的提示行说明。没有执行状态时才退回 completionStatus。
export function runExecutionFailed(status?: string | null, completionStatus?: string | null): boolean {
  const value = status || completionStatus;
  return value === "error" || value === "failed";
}
