import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { DashboardRunningItem } from "../types";
import { formatTurnElapsed, turnElapsedMs } from "../lib/turnTimeline";
import { useDashboardLiveWork } from "./dashboard/useDashboardLiveWork";
import "./dashboard/runDetailResources";

const RunDetailModal = lazy(() => import("./dashboard/RunDetailModal"));
const keyOf = (backendId: string, agentId: string) => JSON.stringify([backendId, agentId]);
const CronContext = createContext<{
  runs: Map<string, DashboardRunningItem[]>;
  refresh: () => Promise<void>;
} | null>(null);

// Poll once for the visible chat page. Only status labels consume this snapshot,
// so a timer tick never re-renders the transcript or changes session selection.
export function ChatCronProvider({
  enabled,
  backendScope,
  children,
}: {
  enabled: boolean;
  backendScope: string;
  children: ReactNode;
}) {
  const { work, refresh } = useDashboardLiveWork(null, backendScope, enabled ? "chat-cron" : null);
  const value = useMemo(() => {
    const runs = new Map<string, DashboardRunningItem[]>();
    for (const section of work?.running || []) {
      if (!section.supported) continue;
      for (const item of section.items) {
        if (
          item.kind !== "cron" ||
          !item.chatVisible ||
          !item.agentId ||
          !item.runId ||
          (item.backendId && item.backendId !== section.backend) ||
          !["starting", "running", "waiting_approval", "waiting_input"].includes(item.status || "")
        )
          continue;
        const key = keyOf(section.backend, item.agentId);
        const list = runs.get(key) || [];
        list.push({ ...item, backendId: section.backend });
        runs.set(key, list);
      }
    }
    return { runs, refresh };
  }, [work, refresh]);
  return <CronContext.Provider value={value}>{children}</CronContext.Provider>;
}

export function ChatCronStatus({
  backendId,
  agentId,
  agentName,
  placement,
  children,
}: {
  backendId: string;
  agentId: string;
  agentName?: string;
  placement: "sidebar" | "header" | "immersive";
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const live = useContext(CronContext)!;
  const runs = live.runs.get(keyOf(backendId, agentId));
  const run = runs?.[0];
  const [detail, setDetail] = useState<DashboardRunningItem>();
  const [open, setOpen] = useState(false);
  if (!run && !detail) return <>{children}</>;
  const title = run?.title || t("dashboard.kindCron");
  const elapsed = turnElapsedMs(run?.createdAt ?? run?.startedAt, Date.now());
  const status =
    run?.status && run.status !== "running"
      ? t(`dashboardRun.status.${run.status}`)
      : t("turnLab.running");
  const label =
    runs && run ? (
      <>
        <span className="status-dot chat-status--running" aria-hidden="true" />
        <span className="chat-cron-status__label">
          {status} · {title}
        </span>
        {runs.length > 1 && <span>+{runs.length - 1}</span>}
        {placement !== "sidebar" && elapsed !== undefined && (
          <span>{formatTurnElapsed(elapsed)}</span>
        )}
      </>
    ) : null;
  if (placement !== "header")
    return label ? (
      <span className="chat-cron-status" data-chat-cron={placement} title={title}>
        {label}
      </span>
    ) : (
      <>{children}</>
    );
  return (
    <>
      {label && (
        <button
          type="button"
          className="chat-cron-status"
          data-chat-cron="header"
          title={t("dashboardRun.subtitle")}
          onClick={() => {
            setDetail(run);
            setOpen(true);
          }}
        >
          {label}
        </button>
      )}
      {detail && (
        <Suspense fallback={null}>
          <RunDetailModal
            item={detail}
            agentName={agentName || agentId}
            open={open}
            onClose={() => setOpen(false)}
            onClosed={() => setDetail(undefined)}
            onFinished={live.refresh}
          />
        </Suspense>
      )}
    </>
  );
}
