import AgentAvatarView from "../../components/AgentAvatar";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDashboardActivities } from "../../api/client";
import type {
  DashboardActivityEntry,
  DashboardActivityPage,
  DashboardActivityWatchHit,
  DashboardApprovalItem,
  DashboardRunningItem,
  DashboardSectionScope,
} from "../../types";
import BackendBadge from "../../components/BackendBadge";
import BackendTabIcon, { sortBackendTabs } from "../../components/BackendTabIcon";
import FilterTabs from "../../components/FilterTabs";
import FusionLoader from "../../components/FusionLoader";
import { translateGatewayError } from "../../lib/gatewayErrors";
import { useStickyState } from "../../lib/useStickyState";
import ApprovalRow from "./ApprovalRow";
import { activityStatusRows } from "./activityStatusRows";
import { DashboardActivitySkeleton } from "./DashboardSkeleton";
import activityPreview from "./activityPreview";
import WatchActivityModal from "./WatchActivityModal";

// 任务包含定时任务与已投递的「帮你盯」消息。灵感单列。
// - 首屏来自 summary.activityPage（默认筛选第一页）；筛选/加载更多走
//   /__api/dashboard/activities（服务端筛选 + opaque cursor）。
// - 45s 轮询的新首屏替换其覆盖范围，只保留已加载的更旧记录；来源降级时保留旧数据。
//   summary.sinceMs 变化（跨本地午夜）时整体重置。
// - 点击条目打开定时任务运行结果、守望消息或灵感详情。

const KIND_FILTERS = ["", "cron", "inspiration"] as const;
type VisibleActivity = Extract<
  DashboardActivityEntry,
  { kind: "cron" | "condition_watch" | "inspiration" }
>;

// 旧缓存和尚未升级的服务端也要过滤执行中、已跳过、静默输出及 heartbeat。
// 定时任务的降噪规则与 core/dashboard-activity.js 保持一致。
export function isVisibleDashboardActivity(
  entry: DashboardActivityEntry,
): entry is VisibleActivity {
  if (entry.kind === "condition_watch") return !!entry.summary?.trim();
  if (entry.kind !== "cron") return entry.kind === "inspiration";
  if (
    entry.run.status === "running" ||
    entry.run.status === "skipped" ||
    entry.run.outputDisposition === "pending" ||
    entry.run.outputDisposition === "silent"
  )
    return false;
  if (entry.backendId !== "openclaw") return true;
  return (
    entry.run.systemManaged !== true &&
    ![entry.summary, entry.run.summary, entry.run.error].some(
      (message) =>
        typeof message === "string" &&
        /^heartbeat (?:(?:wake requested|(?:task )?completed)$|(?:failed|skipped):)/.test(message),
    )
  );
}

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const entryOrder = (a: DashboardActivityEntry, b: DashboardActivityEntry): number =>
  a.occurredAt !== b.occurredAt
    ? b.occurredAt - a.occurredAt
    : a.id < b.id
      ? 1
      : a.id > b.id
        ? -1
        : 0;

const activityKey = (entry: DashboardActivityEntry): string =>
  entry.kind === "inspiration" && entry.inspiration.ideaId
    ? `idea:${entry.inspiration.ideaId}`
    : entry.id;

function mergeEntries(
  base: DashboardActivityEntry[],
  incoming: DashboardActivityEntry[],
): DashboardActivityEntry[] {
  const entries = [...base, ...incoming];
  const aliasExecutions = new Map<string, Set<string>>();
  const executionScope = (e: Extract<DashboardActivityEntry, { kind: "cron" }>, id: string) =>
    JSON.stringify([e.kind, e.backendId, e.run.jobId, id]);
  // A conversation can contain multiple executions. Use session identity only
  // when the backend explicitly proves it is an alias for this execution.
  for (const e of entries) {
    if (e.kind !== "cron" || !e.run.runId || !Array.isArray(e.run.runIdAliases)) continue;
    for (const alias of e.run.runIdAliases) {
      if (typeof alias !== "string" || !alias) continue;
      const scope = executionScope(e, alias);
      const identities = aliasExecutions.get(scope) || new Set<string>();
      if (e.run.runId !== alias) identities.add(e.run.runId);
      aliasExecutions.set(scope, identities);
    }
  }
  const byKey = new Map<string, DashboardActivityEntry>();
  for (const e of entries) {
    // Older servers and persisted caches include startedAt in the activity id.
    // Reconcile those rows by execution identity, never by title or result text.
    let runId = e.kind === "cron" ? e.run.runId : undefined;
    if (e.kind === "cron") {
      const alias = runId || e.run.sessionKey;
      const identities = alias ? aliasExecutions.get(executionScope(e, alias)) : undefined;
      if (identities)
        runId =
          identities.size === 1
            ? [...identities][0]
            : runId || (identities.size === 0 ? alias : undefined);
    }
    const key = e.kind === "cron" && runId ? executionScope(e, runId) : activityKey(e);
    // Retain proven identities and aliases across a downgrade, so subsequent
    // partial refreshes cannot split this row again.
    const previous = byKey.get(key);
    if (e.kind === "cron" && runId) {
      const aliases = [
        ...new Set([
          ...(previous?.kind === "cron" && Array.isArray(previous.run.runIdAliases)
            ? previous.run.runIdAliases
            : []),
          ...(Array.isArray(e.run.runIdAliases) ? e.run.runIdAliases : []),
        ]),
      ].filter((alias) => typeof alias === "string" && alias);
      byKey.set(key, {
        ...e,
        run: { ...e.run, runId, ...(aliases.length ? { runIdAliases: aliases } : {}) },
      });
    } else if (e.kind !== "inspiration" || !previous || entryOrder(e, previous) <= 0) {
      // An older page must not replace the latest activity for this note.
      byKey.set(key, e);
    }
  }
  return [...byKey.values()].sort(entryOrder);
}

function mergeFirstPage(
  base: DashboardActivityEntry[],
  page?: DashboardActivityPage,
): DashboardActivityEntry[] {
  if (!page) return base;
  const last = page.items[page.items.length - 1];
  const retained = page.degradedSources.length
    ? base
    : page.hasMore
      ? last
        ? base.filter((entry) => entryOrder(entry, last) > 0)
        : base
      : [];
  return mergeEntries(retained, page.items);
}

// Keep stable avatar identity separate from its current display name.
function ActivityAgentAvatar({ agentId, displayName }: { agentId: string; displayName?: string }) {
  return (
    <AgentAvatarView
      agentId={agentId}
      name={displayName}
      className="dash-run-agent-avatar"
      loading="lazy"
    />
  );
}

export default function ActivityFeed({
  status,
  firstPage,
  sinceMs,
  loading = false,
  unavailable = false,
  running,
  approvals = [],
  canRespondToApproval,
  onApprovalResponded,
  onOpenApprovalRun,
  onOpenRun,
  onOpenRunning,
  canOpenRunning,
  getAgentDisplayName,
  onOpenInspiration,
  initialKind,
}: {
  initialKind?: (typeof KIND_FILTERS)[number];
  status: DashboardSectionScope["status"];
  firstPage?: DashboardActivityPage;
  sinceMs: number;
  loading?: boolean;
  unavailable?: boolean;
  running: DashboardRunningItem[];
  approvals?: DashboardApprovalItem[];
  canRespondToApproval?: (entry: DashboardApprovalItem) => boolean;
  onApprovalResponded?: () => Promise<void>;
  onOpenApprovalRun?: (entry: DashboardApprovalItem) => void;
  onOpenRun: (entry: Extract<DashboardActivityEntry, { kind: "cron" }>) => void;
  onOpenRunning?: (entry: DashboardRunningItem) => void;
  canOpenRunning?: (entry: DashboardRunningItem) => boolean;
  getAgentDisplayName: (agentId: string, backendId?: string, fallback?: string) => string;
  onOpenInspiration: (entry: Extract<DashboardActivityEntry, { kind: "inspiration" }>) => void;
}) {
  const { t } = useTranslation();
  // The design preview and a custom page must not change the default page's saved filters.
  const defaultBackend = useStickyState("dashboard.backendFilter", "");
  const customBackend = useState("");
  const [savedBackendFilter, setBackendFilter] =
    initialKind === undefined ? defaultBackend : customBackend;
  const activeBackendIds = useMemo(
    () => new Set(status.filter((backend) => !backend.disabled).map((backend) => backend.id)),
    [status],
  );
  const backendScopeKey = [...activeBackendIds].sort().join(",");
  const backendFilter = activeBackendIds.has(savedBackendFilter) ? savedBackendFilter : "";
  useEffect(() => {
    if (savedBackendFilter !== backendFilter) setBackendFilter(backendFilter);
  }, [savedBackendFilter, backendFilter, setBackendFilter]);
  const defaultKind = useStickyState<(typeof KIND_FILTERS)[number]>("dashboard.kindFilter", "");
  const customKind = useState<(typeof KIND_FILTERS)[number]>(initialKind ?? "");
  const [savedKindFilter, setKindFilter] = initialKind === undefined ? defaultKind : customKind;
  // 旧版本保存的「系统」或「看板」筛选回到「全部」，首帧就使用有效分类。
  const kindFilter = KIND_FILTERS.includes(savedKindFilter) ? savedKindFilter : "";
  useEffect(() => {
    if (savedKindFilter !== kindFilter) setKindFilter(kindFilter);
  }, [savedKindFilter, kindFilter, setKindFilter]);
  // 「断开连接」的后端不进筛选按钮组（status 全量返回，含 disabled 卡片行）。
  const visibleBackends = sortBackendTabs(status.filter((b) => !b.disabled));
  const filtered = backendFilter !== "" || kindFilter !== "";
  const queryKind = kindFilter === "cron" ? "task" : kindFilter || undefined;
  const queryScope = JSON.stringify([backendScopeKey, backendFilter, kindFilter, sinceMs]);
  const loadedScope = useRef(queryScope);

  // 无筛选时以 summary 首屏为基底；有筛选时以服务端筛选页为基底。
  const initialPage = filtered ? undefined : firstPage;
  const [entries, setEntries] = useState<DashboardActivityEntry[]>(() =>
    mergeEntries([], initialPage?.items || []),
  );
  const [openWatch, setOpenWatch] = useState<DashboardActivityWatchHit | null>(null);
  const visibleEntries = useMemo(
    () =>
      loading || unavailable
        ? []
        : entries
            .filter(isVisibleDashboardActivity)
            .filter((entry) => activeBackendIds.has(entry.backendId)),
    [entries, activeBackendIds, loading, unavailable],
  );
  const [hasMore, setHasMore] = useState(!!initialPage?.hasMore);
  const [nextCursor, setNextCursor] = useState<string | undefined>(initialPage?.nextCursor);
  const [busy, setBusy] = useState(filtered);
  const [fetchError, setFetchError] = useState(false);
  const requestGeneration = useRef(0);
  const statusOrder = useRef<string[]>([]);
  const liveRows = useMemo(
    () =>
      activityStatusRows(
        running.filter((item) => !!item.backendId && activeBackendIds.has(item.backendId)),
        approvals.filter((item) => !!item.backendId && activeBackendIds.has(item.backendId)),
        statusOrder.current,
      ),
    [running, approvals, activeBackendIds],
  );
  useEffect(() => {
    statusOrder.current = liveRows.map((row) => row.key);
  }, [liveRows]);

  // 跨本地午夜：sinceMs 变化 → 重置筛选与缓存（旧一天的列表不该延续）。
  const dayRef = useRef(sinceMs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (dayRef.current !== sinceMs) {
      dayRef.current = sinceMs;
      setBackendFilter("");
      setKindFilter(initialKind ?? "");
    }
    // 下方按 queryScope 重置列表和分页；这里只处理换日筛选。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sinceMs]);

  // 每次首屏刷新都使旧分页失效，避免迟到的旧页重新带回已被替代的动态。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const generation = ++requestGeneration.current;
    const scopeChanged = loadedScope.current !== queryScope;
    loadedScope.current = queryScope;
    let cancelled = false;
    setFetchError(false);
    if (loading || unavailable) {
      setBusy(false);
      setEntries([]);
      setHasMore(false);
      setNextCursor(undefined);
    } else if (!filtered) {
      setBusy(false);
      setEntries((prev) => mergeFirstPage(scopeChanged ? [] : prev, firstPage));
      setHasMore(!!firstPage?.hasMore);
      setNextCursor(firstPage?.nextCursor);
    } else {
      if (scopeChanged) {
        setEntries([]);
        setHasMore(false);
        setNextCursor(undefined);
      }
      setBusy(true);
      getDashboardActivities({ backend: backendFilter || undefined, kind: queryKind })
        .then((page) => {
          if (cancelled) return;
          setEntries(mergeEntries([], page.items));
          setHasMore(page.hasMore);
          setNextCursor(page.nextCursor);
        })
        .catch(() => {
          if (!cancelled) setFetchError(true);
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
    }
    return () => {
      cancelled = true;
      if (requestGeneration.current === generation) requestGeneration.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendFilter, kindFilter, firstPage, queryScope, loading, unavailable]);

  const loadMore = async () => {
    if (!nextCursor || busy || loading || unavailable) return;
    const generation = requestGeneration.current;
    setBusy(true);
    setFetchError(false);
    try {
      const page = await getDashboardActivities({
        cursor: nextCursor,
        backend: backendFilter || undefined,
        kind: queryKind,
      });
      if (generation !== requestGeneration.current) return;
      setEntries((prev) => mergeEntries(prev, page.items));
      setHasMore(page.hasMore);
      setNextCursor(page.nextCursor);
    } catch {
      if (generation === requestGeneration.current) setFetchError(true);
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  };

  // 加载全部：数据量不大，首屏后若还有剩余就自动把后续页逐页拉完（去掉手动「加载更多」按钮）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (hasMore && nextCursor && !busy && !fetchError) void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, nextCursor, busy, fetchError, loading, unavailable]);

  const rowSubtitle = (e: VisibleActivity): string => {
    if (e.kind === "cron" && e.backendId === "shoggoth" && e.severity === "error" && e.run.error) {
      return translateGatewayError(e.run.error, t);
    }
    // A cached group run can still carry the engine's raw summary.
    if (
      e.kind === "cron" &&
      e.run.deliveryTarget === "group" &&
      e.run.status === "ok" &&
      !e.run.groupChat
    )
      return "";
    if (e.kind === "inspiration") {
      const state = t(`inspiration.status.${e.inspiration.status}`);
      return e.summary ? `${state} · ${activityPreview(e)}` : state;
    }
    return activityPreview(e);
  };

  const kindLabel = (k: (typeof KIND_FILTERS)[number]): string =>
    k === ""
      ? t("dashboard.filterAll")
      : k === "cron"
        ? t("dashboard.filterCron")
        : t("dashboard.filterInspiration");

  return (
    <section className="dash-section" aria-busy={loading || busy || undefined}>
      <div className="dash-feed-head">
        <h2 className="dash-section-title">
          {t("dashboard.feedTitle")}
          {!loading && !unavailable && (
            <span className="dash-section-count">{visibleEntries.length}</span>
          )}
        </h2>
        {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
        <div className="dash-feed-filters" role="group" aria-label={t("dashboard.filterAria")}>
          <FilterTabs
            scrollable
            className="dash-kind-tabs"
            ariaLabel={t("dashboard.filterAria")}
            value={kindFilter}
            onChange={(v) => setKindFilter(v as typeof kindFilter)}
            items={KIND_FILTERS.map((k) => ({ value: k, label: kindLabel(k) }))}
          />
          {/* 只剩一个已连接后端时整组隐藏（数据本来就只含它，ALL 即它）。 */}
          {visibleBackends.length > 1 && (
            <FilterTabs
              scrollable
              showTooltips
              className="dash-backend-tabs"
              ariaLabel={t("a11y.switchBackend")}
              value={backendFilter}
              onChange={setBackendFilter}
              items={[
                { value: "", label: t("dashboard.filterAll") },
                ...visibleBackends.map((b) => ({
                  value: b.id,
                  label: b.name || b.id,
                  icon: <BackendTabIcon backend={b.id} label={b.name || b.id} />,
                })),
              ]}
            />
          )}
        </div>
      </div>

      <div className="dash-activity-scroll">
        {/* 同一运行只占一行；审批到来/结束保留组件与位置，原位切换颜色。 */}
        {liveRows.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
          <div className="dash-status-list" role="group" aria-label={t("dashboard.liveTasksTitle")}>
            {liveRows.map(({ key, running: run, approval: item }) => {
              const agentId = run?.agentId || item?.agentId;
              const backendId = run?.backendId || item?.backendId;
              return (
                <ApprovalRow
                  key={key}
                  running={run}
                  item={item}
                  agentName={
                    agentId ? getAgentDisplayName(agentId, backendId) : t("dashboard.agentLabel")
                  }
                  canRespond={!!item && !!onApprovalResponded && !!canRespondToApproval?.(item)}
                  onResponded={onApprovalResponded || (async () => {})}
                  onOpenRun={
                    run && onOpenRunning && run.runId && (!canOpenRunning || canOpenRunning(run))
                      ? () => onOpenRunning(run)
                      : item && onOpenApprovalRun && item.runId && canRespondToApproval?.(item)
                        ? () => onOpenApprovalRun(item)
                        : undefined
                  }
                />
              );
            })}
          </div>
        )}

        {fetchError && (
          <div className="dash-degraded-note">{t("dashboard.activityFetchFailed")}</div>
        )}

        {visibleEntries.length === 0 ? (
          loading || busy ? (
            <DashboardActivitySkeleton />
          ) : (
            !unavailable &&
            !fetchError &&
            liveRows.length === 0 && <div className="dash-empty">{t("dashboard.feedEmpty")}</div>
          )
        ) : (
          <div className="dash-feed">
            {visibleEntries.map((e) => {
              const open =
                e.kind === "cron"
                  ? () => onOpenRun(e)
                  : e.kind === "inspiration"
                    ? () => onOpenInspiration(e)
                    : () => setOpenWatch(e);
              const subtitle = rowSubtitle(e);
              return (
                <button
                  type="button"
                  key={activityKey(e)}
                  className="dash-run"
                  onClick={open}
                  aria-haspopup={e.kind === "condition_watch" ? "dialog" : undefined}
                >
                  {/* 无 agent 的行：用后端 id 当占位头像。 */}
                  <ActivityAgentAvatar
                    agentId={e.agentId || e.backendId}
                    displayName={
                      e.agentId ? getAgentDisplayName(e.agentId, e.backendId) : undefined
                    }
                  />
                  <span className="dash-run-main">
                    <span className="dash-run-head">
                      {e.agentId && (
                        <span className="dash-run-agent">
                          {getAgentDisplayName(e.agentId, e.backendId)}
                        </span>
                      )}
                      <span className="dash-run-name">{e.title || e.id}</span>
                      <span
                        className={`dash-kind-chip dash-kind-${e.kind}${e.severity === "error" ? " is-error" : ""}`}
                      >
                        {e.kind === "condition_watch" ? t("dashboard.watchHit") : kindLabel(e.kind)}
                      </span>
                      <BackendBadge backendId={e.backendId} />
                      <span className="dash-run-meta">{fmtClock(e.occurredAt)}</span>
                    </span>
                    {subtitle && (
                      <span
                        className={`dash-run-summary${e.severity === "error" ? " is-error" : ""}`}
                        title={e.severity === "error" ? subtitle : undefined}
                      >
                        {subtitle}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {busy && hasMore && (
          <div className="dash-load-more">
            <FusionLoader size="sm" label={t("common.loading")} />
          </div>
        )}
      </div>
      <WatchActivityModal
        activity={openWatch}
        agentName={
          openWatch?.agentId
            ? getAgentDisplayName(openWatch.agentId, openWatch.backendId)
            : undefined
        }
        onClose={() => setOpenWatch(null)}
      />
    </section>
  );
}
