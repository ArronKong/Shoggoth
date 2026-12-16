import AgentAvatarView from "../components/AgentAvatar";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHead } from "../components/PageHead";
import { SkeletonShape } from "../components/Skeleton";
import { animate } from "animejs";
import "./usage/UsagePage.css";
import type {
  SessionPreview,
  SessionPreviewMessage,
  SpendAlertPeriodState,
  SpendAlertsSnapshot,
  UsageDailyPoint,
  UsageFilterParams,
  UsageTopSession,
} from "../types";
import {
  getSessionPreview,
  getSpendAlerts,
  getUsageBreakdown,
  getUsageExportUrl,
  getUsageSeries,
  listAgents,
  saveSpendAlerts,
} from "../api/client";
import BackendTabs from "../components/BackendTabs";
import Modal from "../components/Modal";
import { toSanitizedMarkdownHtml } from "../lib/markdown";
import PillTabs from "../components/PillTabs";
import { useBackendState } from "../lib/backends";
import { useStickyState } from "../lib/useStickyState";
import { usePageCache } from "../lib/usePageCache";
import { useRegisterPageRefresh, useRegisterPageLoading } from "../lib/page-refresh";
import { createAgentNameIndex, resolveAgentDisplayName } from "../lib/agentDisplay";
import { UsageChartSkeleton, UsageRankSkeleton } from "./usage/UsageSkeleton";
import {
  fmtCost,
  fmtTokens,
  MultiLine,
  RankBars,
  SERIES_COLORS,
  StackedBars,
  useGrow,
  type ChartSeries,
  type StackBucket,
} from "./usage/charts";

type Gran = "day" | "week" | "month";
const USAGE_RANGES = ["7d", "30d", "90d", "1y", "all", "custom"] as const;
type RangeKey = (typeof USAGE_RANGES)[number];

function isUsageRange(value: string): value is RangeKey {
  return (USAGE_RANGES as readonly string[]).includes(value);
}

function localIsoDate(daysAgo = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 长区间自动聚合（设计稿 6994-135 的 hero 卡无粒度切换控件）：1 年按周、全部按月。
const granOf = (r: RangeKey, from?: string, to?: string): Gran => {
  if (r === "custom" && from && to) {
    const spanDays = Math.ceil((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000);
    if (spanDays > 365) return "month";
    if (spanDays > 90) return "week";
    return "day";
  }
  return r === "1y" ? "week" : r === "all" ? "month" : "day";
};

interface Bucket {
  key: string;
  label: string;
  tokens: number;
  input: number;
  output: number;
  cache: number;
  reasoning: number;
}

function bucketSeries(daily: UsageDailyPoint[], gran: Gran): Bucket[] {
  const mk = (key: string, label: string): Bucket => ({
    key,
    label,
    tokens: 0,
    input: 0,
    output: 0,
    cache: 0,
    reasoning: 0,
  });
  const add = (b: Bucket, d: UsageDailyPoint) => {
    b.tokens += d.totalTokens;
    b.input += d.inputTokens ?? 0;
    b.output += d.outputTokens ?? 0;
    // 缓存读+写合并为一个「缓存」口径（设计稿拍板），图表与 KPI 一致。
    b.cache += (d.cacheReadTokens ?? 0) + (d.cacheWriteTokens ?? 0);
    b.reasoning += d.reasoningTokens ?? 0;
  };
  if (gran === "day") {
    return daily.map((d) => {
      const b = mk(d.date, d.date.slice(5));
      add(b, d);
      return b;
    });
  }
  const map = new Map<string, Bucket>();
  for (const d of daily) {
    let key: string;
    let label: string;
    if (gran === "month") {
      key = d.date.slice(0, 7);
      label = key;
    } else {
      const dt = new Date(`${d.date}T00:00:00`);
      dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7)); // back up to Monday
      key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
      label = key.slice(5);
    }
    const cur = map.get(key) || mk(key, label);
    add(cur, d);
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

const RANGE_KEY: Record<RangeKey, string> = {
  "7d": "usage.rank7d",
  "30d": "usage.rank30d",
  "90d": "usage.range90d",
  "1y": "usage.range1y",
  all: "usage.rankAll",
  custom: "usage.rangeCustom",
};

const fmtPct = (n: number): string => `${n.toFixed(1)}%`;

// anime.js 数字滚动：挂载从 0 滚入，值变化（切范围/后端命中缓存）从当前显示值滚到新值。
// fmt 必须传模块级稳定引用，否则 effect 每次渲染都重跑动画。
function CountUp({ value, fmt }: { value: number; fmt: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 减少动态效果时直接显示最终值，数据口径保持不变。
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shown.current = value;
      el.textContent = fmt(value);
      return;
    }
    const counter = { v: shown.current };
    const anim = animate(counter, {
      v: value,
      duration: 900,
      ease: "out(3)",
      onUpdate: () => {
        shown.current = counter.v;
        el.textContent = fmt(counter.v);
      },
    });
    return () => {
      anim.pause();
    };
  }, [value, fmt]);
  return <span ref={ref}>{fmt(shown.current)}</span>;
}

// hero 卡左列的小统计格（设计稿：10px 半透明标签 + 16px 值）
function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="usage-stat">
      <div className="usage-stat-label">{label}</div>
      <div className="usage-stat-val">{value}</div>
    </div>
  );
}

// 会话主文案：语义标题（后端提供）> 显式 label > key 尾段（旧行为兜底）。
const sessionKeyTail = (s: UsageTopSession): string => s.key.replace(/^agent:[^:]*:/, "");
const sessionLabel = (s: UsageTopSession): string => s.title || s.label || sessionKeyTail(s);
const fmtWhen = (ts?: number): string =>
  ts ? new Date(ts).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

export default function UsagePage() {
  const { t } = useTranslation();
  const [backend, setBackend] = useBackendState("usage", undefined, { surface: "usage" });
  const [storedRange, setRange] = useStickyState<string>("usage.range", "30d");
  // 旧存档里的「当天」不再提供；所有后端最短都是近 7 天。
  const range: RangeKey = isUsageRange(storedRange) ? storedRange : "7d";
  useEffect(() => {
    if (storedRange !== range) setRange(range);
  }, [storedRange, range, setRange]);

  // Custom date, model (multi-select), and agent filters
  const [customFrom, setCustomFrom] = useState<string>(() => localIsoDate(6));
  const [customTo, setCustomTo] = useState<string>(() => localIsoDate(0));
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [selectedAgent, setSelectedAgent] = useState<string>("");
  const [knownModels, setKnownModels] = useState<string[]>([]);
  const [openMenu, setOpenMenu] = useState<"models" | "agents" | "export" | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const toolbarMenusRef = useRef<HTMLDivElement>(null);

  // Spend alerts modal & banner state
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(null);
  const [dailyInput, setDailyInput] = useState("");
  const [monthlyInput, setMonthlyInput] = useState("");
  const [warningPctInput, setWarningPctInput] = useState("80");
  const [desktopNotifInput, setDesktopNotifInput] = useState(true);
  const [alertsSaving, setAlertsSaving] = useState(false);
  const [alertsSaved, setAlertsSaved] = useState(false);
  const [alertsFormError, setAlertsFormError] = useState<string | null>(null);

  // Reset dimension filters when switching backend
  useEffect(() => {
    setSelectedModels([]);
    setSelectedAgent("");
    setKnownModels([]);
    setOpenMenu(null);
    setDismissedBannerKey(null);
  }, [backend]);

  // Close open toolbar popovers on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (toolbarMenusRef.current && !toolbarMenusRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const activeFilters = useMemo<UsageFilterParams | undefined>(() => {
    const f: UsageFilterParams = {};
    if (range === "custom") {
      if (customFrom && customTo && customFrom <= customTo) {
        f.from = customFrom;
        f.to = customTo;
      } else if (customFrom) {
        f.from = customFrom;
      } else if (customTo) {
        f.to = customTo;
      }
    }
    if (selectedModels.length > 0) f.models = selectedModels;
    if (selectedAgent) f.agentId = selectedAgent;
    return Object.keys(f).length > 0 ? f : undefined;
  }, [range, customFrom, customTo, selectedModels, selectedAgent]);

  const filterCacheKey = useMemo(() => {
    if (!activeFilters) return "";
    return `:${activeFilters.from || ""}:${activeFilters.to || ""}:${(activeFilters.models || []).join(",")}:${activeFilters.agentId || ""}`;
  }, [activeFilters]);

  // Each source keeps its own failure boundary while sharing connection invalidation.
  const { data: series, loading: seriesLoading, error: seriesError, refresh: refreshSeries } = usePageCache(
    `usage:series:${backend}:${range}${filterCacheKey}`, () => getUsageSeries(backend, range, activeFilters), { loadingOnEmptyRefresh: true },
  );
  const { data: breakdown, loading: bdLoading, error: breakdownError, refresh: refreshBreakdown } = usePageCache(
    `usage:breakdown:${backend}:${range}${filterCacheKey}`, () => getUsageBreakdown(backend, range, activeFilters), { loadingOnEmptyRefresh: true },
  );
  const { data: agents, refresh: refreshAgents } = usePageCache(
    `usage:agents:${backend}`, () => listAgents(backend),
  );
  const { data: spendAlerts, refresh: refreshSpendAlerts } = usePageCache(
    `usage:alerts:${backend}`, () => getSpendAlerts(backend),
  );
  const [alertsOverride, setAlertsOverride] = useState<SpendAlertsSnapshot | null>(null);
  useEffect(() => {
    setAlertsOverride(null);
  }, [backend, spendAlerts]);
  const effectiveAlerts = alertsOverride ?? spendAlerts ?? null;

  // Keep knownModels populated so selecting one model doesn't hide others in the dropdown.
  useEffect(() => {
    const fromBd = (breakdown?.byModel ?? []).map((m) => m.model).filter(Boolean);
    if (fromBd.length === 0) return;
    setKnownModels((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const m of fromBd) {
        if (!next.has(m)) {
          next.add(m);
          changed = true;
        }
      }
      return changed ? [...next] : prev;
    });
  }, [breakdown?.byModel]);

  const openAlertsModal = useCallback(() => {
    const rule = effectiveAlerts?.rule;
    setDailyInput(rule?.dailyLimitUsd != null ? String(rule.dailyLimitUsd) : "");
    setMonthlyInput(rule?.monthlyLimitUsd != null ? String(rule.monthlyLimitUsd) : "");
    setWarningPctInput(String(rule?.warningPercent ?? 80));
    setDesktopNotifInput(rule?.desktopNotifications !== false);
    setAlertsFormError(null);
    setAlertsSaved(false);
    setAlertsOpen(true);
  }, [effectiveAlerts]);

  const handleSaveAlerts = useCallback(async (e?: React.FormEvent) => {
    e?.preventDefault();
    setAlertsFormError(null);
    const parseUsd = (raw: string): number | null | "invalid" => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) return "invalid";
      return num === 0 ? null : num;
    };
    const dailyLimitUsd = parseUsd(dailyInput);
    const monthlyLimitUsd = parseUsd(monthlyInput);
    const warningPercent = Math.round(Number(warningPctInput));
    if (dailyLimitUsd === "invalid" || monthlyLimitUsd === "invalid"
      || !Number.isInteger(warningPercent) || warningPercent < 1 || warningPercent > 100) {
      setAlertsFormError(t("usage.alertsInvalidNumber"));
      return;
    }
    setAlertsSaving(true);
    try {
      const updated = await saveSpendAlerts(backend, {
        dailyLimitUsd,
        monthlyLimitUsd,
        warningPercent,
        desktopNotifications: desktopNotifInput,
      });
      setAlertsOverride(updated);
      setAlertsSaved(true);
      setDismissedBannerKey(null);
      window.setTimeout(() => setAlertsSaved(false), 1500);
    } catch (error) {
      setAlertsFormError(t("usage.alertsSaveError", { msg: error instanceof Error ? error.message : String(error) }));
    } finally {
      setAlertsSaving(false);
    }
  }, [backend, dailyInput, monthlyInput, warningPctInput, desktopNotifInput, t]);

  const handleResetAlerts = useCallback(() => {
    setDailyInput("");
    setMonthlyInput("");
    setWarningPctInput("80");
    setDesktopNotifInput(true);
    setAlertsFormError(null);
  }, []);

  const handleExport = useCallback(async (format: "csv" | "json") => {
    setOpenMenu(null);
    setExportError(null);
    try {
      const url = getUsageExportUrl(backend, range, format, activeFilters);
      const res = await fetch(url);
      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const disp = res.headers.get("Content-Disposition") || "";
      const match = disp.match(/filename="([^"]+)"/u);
      const filename = match ? match[1] : `shoggoth-usage-${backend}.${format}`;
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
    } catch (error) {
      setExportError(t("usage.exportFailed", { msg: error instanceof Error ? error.message : String(error) }));
    }
  }, [backend, range, activeFilters, t]);
  const agentNames = useMemo(() => createAgentNameIndex(
    (agents || []).map(agent => ({ ...agent, backendId: backend })),
  ), [agents, backend]);
  const err = seriesError || breakdownError;
  const usageUnavailable = series?.availability === "unavailable";
  const seriesScanning = series?.cacheStatus === "refreshing";
  const breakdownScanning = breakdown?.cacheStatus === "refreshing";
  const seriesPending = !seriesError && ((series === undefined && seriesLoading) || seriesScanning);
  const breakdownPending = !breakdownError && ((breakdown === undefined && bdLoading) || breakdownScanning);
  const showSeries = !usageUnavailable && (seriesPending || (series !== undefined && !seriesScanning));
  const showBreakdown = !usageUnavailable && (breakdownPending || (breakdown !== undefined && !breakdownScanning));
  // Top 会话行点击的 transcript 预览抽屉（offset 分页，滑动逐步加载）
  const [previewFor, setPreviewFor] = useState<UsageTopSession | null>(null);
  const [preview, setPreview] = useState<SessionPreview | null>(null);
  const [previewMsgs, setPreviewMsgs] = useState<SessionPreviewMessage[]>([]);
  const [previewHasMore, setPreviewHasMore] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewLoadingMore, setPreviewLoadingMore] = useState(false);
  const previewSentinel = useRef<HTMLDivElement>(null);
  // 换会话/关抽屉时 +1 作废在飞请求。不能用 effect 的 alive-flag：loadingMore
  // 翻转会重跑 effect、旧 cleanup 把 alive 置 false，飞行中的追加会被丢弃且
  // loading 态永远收不回（实测卡死在「加载更多…」）。
  const previewToken = useRef(0);

  // 切后端/区间时关掉抽屉（行数据已换代，key 不再指向同一会话）
  useEffect(() => {
    setPreviewFor(null);
  }, [backend, range]);

  useEffect(() => {
    if (!previewFor) return;
    const token = ++previewToken.current;
    setPreview(null);
    setPreviewMsgs([]);
    setPreviewHasMore(false);
    setPreviewLoadingMore(false);
    setPreviewLoading(true);
    getSessionPreview(backend, previewFor.agentId || "", previewFor.key, { sessionId: previewFor.sessionId })
      .then((p) => {
        if (previewToken.current !== token) return; // 已换会话/关抽屉
        setPreview(p);
        setPreviewMsgs(p.messages || []);
        setPreviewHasMore(!!p.truncated);
      })
      .catch(() => {
        if (previewToken.current === token) setPreview({ supported: false, reason: "error", messages: [] });
      })
      .finally(() => {
        if (previewToken.current === token) setPreviewLoading(false);
      });
    return () => {
      previewToken.current += 1; // 关抽屉也作废在飞请求
    };
    // backend 变化由上面的 effect 先清 previewFor，这里只跟行走
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewFor]);

  // markdown.ts 产出的代码块复制按钮（.code-block-copy）委托处理器——与
  // ChatPage 同款；仅弹窗打开期间挂载，避免与聊天页的全局监听重复触发。
  useEffect(() => {
    if (!previewFor) return;
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement)?.closest?.(".usage-preview .code-block-copy") as HTMLElement | null;
      if (!btn) return;
      const ta = document.createElement("textarea"); // un-escape the HTML-escaped data-code
      ta.innerHTML = btn.getAttribute("data-code") || "";
      navigator.clipboard?.writeText(ta.value).catch(() => {});
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1500);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [previewFor]);

  // 滑到底自动续拉：底部哨兵进视口即以已载条数为 offset 追加下一页。
  useEffect(() => {
    if (!previewFor || !previewHasMore || previewLoading || previewLoadingMore) return;
    const el = previewSentinel.current;
    if (!el) return;
    const token = previewToken.current; // 与当前会话绑定；换会话即失配丢弃
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      setPreviewLoadingMore(true);
      getSessionPreview(backend, previewFor.agentId || "", previewFor.key, {
        sessionId: previewFor.sessionId,
        offset: previewMsgs.length,
      })
        .then((p) => {
          if (previewToken.current !== token) return; // 抽屉已关/换行：丢弃过期页
          setPreviewMsgs((prev) => [...prev, ...(p.messages || [])]);
          setPreviewHasMore(!!p.truncated);
        })
        .catch(() => {
          if (previewToken.current === token) setPreviewHasMore(false);
        })
        .finally(() => {
          if (previewToken.current === token) setPreviewLoadingMore(false);
        });
    });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewFor, previewHasMore, previewLoading, previewLoadingMore, previewMsgs.length]);

  const refresh = useCallback(async () => {
    await Promise.all([refreshSeries(), refreshBreakdown(), refreshAgents(), refreshSpendAlerts()]);
  }, [refreshSeries, refreshBreakdown, refreshAgents, refreshSpendAlerts]);
  useRegisterPageRefresh("/token", refresh);
  useRegisterPageLoading("/token", !usageUnavailable && (seriesPending || breakdownPending));

  // 网关冷扫描(refreshing)返回全零快照：对应区块保留骨架，15s 后自动重拉
  //（openclaw-backend 已对 refreshing 结果跳过缓存，重拉能拿到新数据）。
  const refreshing = (seriesScanning && !seriesError) || (breakdownScanning && !breakdownError);
  useEffect(() => {
    if (!refreshing) return;
    const timer = window.setTimeout(() => { void refresh(); }, 15_000);
    return () => window.clearTimeout(timer);
  }, [refreshing, refresh, series, breakdown]);

  const buckets = useMemo(() => bucketSeries(series?.daily ?? [], granOf(range, customFrom, customTo)), [series, range, customFrom, customTo]);

  // —— 用量趋势：in/out/cache(/reasoning) 堆叠，配色黑/品牌黄/灰（Figma 6994-135）——
  const trend = useMemo(() => {
    const hasParts = buckets.some((b) => b.input > 0 || b.output > 0 || b.cache > 0);
    const hasReason = buckets.some((b) => b.reasoning > 0);
    const cols: ChartSeries[] = hasParts
      ? [
          { label: t("usage.input"), color: "var(--uc-in)" },
          { label: t("usage.output"), color: "var(--uc-out)" },
          { label: t("usage.cache"), color: "var(--uc-cache)" },
          ...(hasReason ? [{ label: t("usage.reasoning"), color: "var(--uc-reason)" }] : []),
        ]
      : [{ label: t("usage.totalTokens"), color: "var(--uc-in)" }];
    const rows: StackBucket[] = buckets.map((b) => ({
      key: b.key,
      label: b.label,
      parts: hasParts ? [b.input, b.output, b.cache, ...(hasReason ? [b.reasoning] : [])] : [b.tokens],
    }));
    return { cols, rows };
  }, [buckets, t]);

  // —— 按模型堆叠（modelDaily → top6 + 其他）——
  const modelStack = useMemo(() => {
    const md = breakdown?.modelDaily ?? [];
    if (md.length === 0) return null;
    const totals = new Map<string, number>();
    for (const p of md) totals.set(p.model, (totals.get(p.model) ?? 0) + p.tokens);
    const top = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([m]) => m);
    const labels = [...top, t("usage.otherModels")];
    const byDate = new Map<string, number[]>();
    for (const p of md) {
      const arr = byDate.get(p.date) ?? labels.map(() => 0);
      const idx = top.indexOf(p.model);
      arr[idx >= 0 ? idx : labels.length - 1] += p.tokens;
      byDate.set(p.date, arr);
    }
    const rows: StackBucket[] = [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, parts]) => ({
        key: date,
        label: date.slice(5),
        parts,
      }));
    if (!rows.some((r) => r.parts.some((v) => v > 0))) return null;
    const cols: ChartSeries[] = labels.map((label, i) => ({ label, color: SERIES_COLORS[i % SERIES_COLORS.length] }));
    return { cols, rows };
  }, [breakdown, t]);

  // —— hero 统计（缓存=读+写合并，设计稿口径）——
  const tot = series?.totals;
  const cacheTotal = (tot?.cacheReadTokens ?? 0) + (tot?.cacheWriteTokens ?? 0);
  const cacheDen = (tot?.inputTokens ?? 0) + (tot?.cacheReadTokens ?? 0);
  const cacheHit = cacheDen > 0 ? (tot?.cacheReadTokens ?? 0) / cacheDen : null;

  // —— 排行 / 活动 / 会话 ——
  const modelRows = (breakdown?.byModel ?? []).slice(0, 10).map((m) => {
    // hover 浮层：输入/输出/缓存/命中率，口径与 hero 一致
    // （缓存 = read + write；命中率 = read / (input + read)）。
    const cacheRead = m.cacheReadTokens ?? 0;
    const hitDen = (m.inputTokens ?? 0) + cacheRead;
    return {
      label: m.model,
      value: m.totalTokens,
      tipRows: [
        { label: t("usage.input"), value: fmtTokens(m.inputTokens ?? 0) },
        { label: t("usage.output"), value: fmtTokens(m.outputTokens ?? 0) },
        { label: t("usage.cache"), value: fmtTokens(cacheRead + (m.cacheWriteTokens ?? 0)) },
        { label: t("usage.cacheHitRate"), value: hitDen > 0 ? `${((cacheRead / hitDen) * 100).toFixed(1)}%` : "–" },
      ],
    };
  });
  const toolRows = (breakdown?.tools?.tools ?? []).slice(0, 10).map((x) => ({ label: x.name, value: x.count }));
  // 排行可以只展示 top N，但百分比必须以未截断原始集合为分母。
  const modelTotal = (breakdown?.byModel ?? []).reduce((sum, item) => sum + item.totalTokens, 0);
  const toolTotal = breakdown?.tools?.totalCalls ?? (breakdown?.tools?.tools ?? []).reduce((sum, item) => sum + item.count, 0);
  const sources = (breakdown?.bySource ?? []).map((source) => ({
    ...source,
    displayName: resolveAgentDisplayName(agentNames, source.id, source.backendId || backend, source.label),
  }));
  const sourceTotal = sources.reduce((sum, item) => sum + item.totalTokens, 0) || 1;
  const sourceMax = Math.max(1, ...sources.map((s) => s.totalTokens));
  // Agent 用量条自己实现（.arank-*，没走 RankBars），生长得单独挂一份（R238）。
  const arankRef = useRef<HTMLDivElement>(null);
  const arankGrow = useGrow(arankRef, sources.map((s) => `${s.backendId}:${s.id}`).join(","));
  // 任一行带 errors 字段才画错误线：无错误信号的后端（Hermes）契约上省略该
  // 字段，整条线（图例/tooltip 同步）删除，不画恒 0 贴地线（R211 用户拍板）。
  const hasErrorLine = (breakdown?.dailyActivity ?? []).some((d) => d.errors != null);
  const activityLine = (breakdown?.dailyActivity ?? [])
    .filter((d) => d.messages > 0 || d.toolCalls > 0 || (d.errors ?? 0) > 0)
    .map((d) => ({
      label: d.date.slice(5),
      full: d.date,
      values: (hasErrorLine
        ? [d.messages, d.toolCalls, d.errors ?? 0]
        : [d.messages, d.toolCalls]) as (number | null)[],
    }));
  const sessions = breakdown?.topSessions ?? [];
  const agentOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents || []) {
      map.set(a.id, resolveAgentDisplayName(agentNames, a.id, backend, a.name || a.id));
    }
    for (const s of sources) {
      if (!map.has(s.id)) map.set(s.id, s.displayName);
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [agents, agentNames, backend, sources]);

  const selectedAgentLabel = useMemo(() => {
    if (!selectedAgent) return t("usage.allAgents");
    return agentOptions.find((a) => a.id === selectedAgent)?.name || selectedAgent;
  }, [selectedAgent, agentOptions, t]);

  const hasActiveAlertRule = Boolean(
    effectiveAlerts?.rule && (effectiveAlerts.rule.dailyLimitUsd != null || effectiveAlerts.rule.monthlyLimitUsd != null),
  );

  // Pick the highest-priority triggered spend alert for the inline banner (exceeded > warning, monthly > daily).
  const activeBanner = useMemo<{ period: "daily" | "monthly"; state: SpendAlertPeriodState } | null>(() => {
    if (!effectiveAlerts) return null;
    const all: Array<{ period: "daily" | "monthly"; state: SpendAlertPeriodState }> = [
      { period: "monthly", state: effectiveAlerts.monthly },
      { period: "daily", state: effectiveAlerts.daily },
    ];
    const candidates = all.filter((item) => item.state.status === "warning" || item.state.status === "exceeded");
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.state.status === "exceeded" ? 0 : 1) - (b.state.status === "exceeded" ? 0 : 1));
    return candidates[0];
  }, [effectiveAlerts]);

  const bannerKey = activeBanner
    ? `${backend}:${activeBanner.period}:${activeBanner.state.periodKey}:${activeBanner.state.status}`
    : null;
  const showBanner = Boolean(activeBanner && bannerKey && dismissedBannerKey !== bannerKey);
  const showFallbackNotice = Boolean(
    series?.filterNotice === "custom-date-fallback"
    || (series?.filterMode === "fallback" && (selectedModels.length > 0 || selectedAgent)),
  );
  const costHasEstimate = Boolean((tot?.estimatedCostEntries ?? 0) > 0 || (tot?.missingCostEntries ?? 0) > 0);

  const toggleModel = (model: string) => {
    setSelectedModels((prev) => (prev.includes(model) ? prev.filter((m) => m !== model) : [...prev, model]));
  };

  return (
    <div className="page management-page usage-page">
      <PageHead title={t("usage.pageTitle")} subtitle={t("usage.pageSubtitle")} />
      <div className="toolbar usage-toolbar">
        <div className="usage-toolbar-left">
          <BackendTabs value={backend} onChange={setBackend} surface="usage" />
          {/* 区间切换与后端切换同一个 PillTabs 组件（R206,用户拍板都用组件） */}
          <PillTabs
            value={range}
            onChange={(v) => setRange(v as RangeKey)}
            items={USAGE_RANGES.map((r) => ({
              value: r,
              label: t(RANGE_KEY[r]),
            }))}
            ariaLabel={t("usage.rangeAria")}
          />
          {range === "custom" && (
            <div className="usage-date-range">
              <input
                type="date"
                className="usage-date-input"
                aria-label={t("usage.fromDateAria")}
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
              <span className="usage-date-sep">–</span>
              <input
                type="date"
                className="usage-date-input"
                aria-label={t("usage.toDateAria")}
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="usage-toolbar-right" ref={toolbarMenusRef}>
          {/* Model multi-select filter */}
          <div className="usage-menu-wrap">
            <button
              type="button"
              className={`usage-ctrl-btn ${selectedModels.length > 0 ? "is-active" : ""}`}
              aria-expanded={openMenu === "models"}
              onClick={() => setOpenMenu((cur) => (cur === "models" ? null : "models"))}
            >
              <span>
                {selectedModels.length === 0
                  ? t("usage.allModels")
                  : selectedModels.length === 1
                    ? selectedModels[0]
                    : t("usage.modelsSelected", { count: selectedModels.length })}
              </span>
              <span className="usage-ctrl-chevron" aria-hidden="true">▾</span>
            </button>
            {openMenu === "models" && (
              <div className="usage-popover usage-popover--wide" role="menu">
                <div className="usage-popover-head">
                  <button
                    type="button"
                    className="usage-popover-clear"
                    onClick={() => setSelectedModels([])}
                    disabled={selectedModels.length === 0}
                  >
                    {t("usage.allModels")}
                  </button>
                </div>
                {knownModels.length === 0 ? (
                  <div className="usage-popover-empty">{t("usage.noData")}</div>
                ) : (
                  <div className="usage-popover-list">
                    {knownModels.map((model) => (
                      <label key={model} className="usage-popover-check">
                        <input
                          type="checkbox"
                          checked={selectedModels.includes(model)}
                          onChange={() => toggleModel(model)}
                        />
                        <span className="usage-popover-label" title={model}>{model}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Agent single-select filter */}
          <div className="usage-menu-wrap">
            <button
              type="button"
              className={`usage-ctrl-btn ${selectedAgent ? "is-active" : ""}`}
              aria-expanded={openMenu === "agents"}
              onClick={() => setOpenMenu((cur) => (cur === "agents" ? null : "agents"))}
            >
              <span className="usage-ctrl-text">{selectedAgentLabel}</span>
              <span className="usage-ctrl-chevron" aria-hidden="true">▾</span>
            </button>
            {openMenu === "agents" && (
              <div className="usage-popover" role="menu">
                <button
                  type="button"
                  className={`usage-popover-item ${!selectedAgent ? "is-selected" : ""}`}
                  onClick={() => { setSelectedAgent(""); setOpenMenu(null); }}
                >
                  {t("usage.allAgents")}
                </button>
                {agentOptions.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className={`usage-popover-item ${selectedAgent === a.id ? "is-selected" : ""}`}
                    onClick={() => { setSelectedAgent(a.id); setOpenMenu(null); }}
                  >
                    <span className="usage-popover-label" title={a.name}>{a.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Spend Alerts trigger */}
          <button
            type="button"
            className={`usage-ctrl-btn usage-ctrl-btn--subtle ${hasActiveAlertRule ? "has-dot" : ""}`}
            onClick={openAlertsModal}
          >
            <svg className="usage-ctrl-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2a4 4 0 0 0-4 4v2.6L2.8 10.5a.5.5 0 0 0 .42.77h9.56a.5.5 0 0 0 .42-.77L12 8.6V6a4 4 0 0 0-4-4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
              <path d="M6.4 12.8a1.7 1.7 0 0 0 3.2 0" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
            </svg>
            <span>{t("usage.spendAlertsBtn")}</span>
            {hasActiveAlertRule && (
              <span
                className={`usage-alert-dot ${activeBanner ? `is-${activeBanner.state.status}` : ""}`}
                aria-hidden="true"
              />
            )}
          </button>

          {/* Export dropdown */}
          <div className="usage-menu-wrap">
            <button
              type="button"
              className="usage-ctrl-btn usage-ctrl-btn--primary"
              aria-expanded={openMenu === "export"}
              onClick={() => setOpenMenu((cur) => (cur === "export" ? null : "export"))}
            >
              <span>{t("usage.exportBtn")}</span>
              <span className="usage-ctrl-chevron" aria-hidden="true">▾</span>
            </button>
            {openMenu === "export" && (
              <div className="usage-popover usage-popover--right" role="menu">
                <button
                  type="button"
                  className="usage-popover-item"
                  role="menuitem"
                  onClick={() => { void handleExport("csv"); }}
                >
                  {t("usage.exportCsv")}
                </button>
                <button
                  type="button"
                  className="usage-popover-item"
                  role="menuitem"
                  onClick={() => { void handleExport("json"); }}
                >
                  {t("usage.exportJson")}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {showBanner && activeBanner && (
        <div
          className={`usage-spend-banner ${activeBanner.state.status === "exceeded" ? "is-exceeded" : ""}`}
          role="status"
        >
          <div className="usage-spend-banner-main">
            <svg className="usage-spend-banner-icon" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M9 2.2 16.2 14.8a.8.8 0 0 1-.7 1.2H2.5a.8.8 0 0 1-.7-1.2L9 2.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              <path d="M9 6.8v3.8M9 12.9h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <p className="usage-spend-banner-text">
              {t(activeBanner.period === "daily" ? "usage.spendBannerDaily" : "usage.spendBannerMonthly", {
                spend: `${fmtCost(activeBanner.state.spendUsd)}${activeBanner.state.isEstimated ? t("usage.spendBannerEstimatedSuffix") : ""}`,
                limit: fmtCost(activeBanner.state.limitUsd ?? 0),
                pct: Math.round(activeBanner.state.percent ?? 0),
              })}
            </p>
          </div>
          <div className="usage-spend-banner-actions">
            <button type="button" className="usage-spend-banner-edit" onClick={openAlertsModal}>
              {t("usage.editAlerts")}
            </button>
            <button
              type="button"
              className="usage-spend-banner-close"
              aria-label={t("usage.dismissBanner")}
              onClick={() => setDismissedBannerKey(bannerKey)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {err && <div className="error">{t("usage.error", { msg: err })}</div>}
      {exportError && <div className="error">{exportError}</div>}
      {usageUnavailable && <div className="error" role="alert">{t(series?.availabilityReason === "unsupported-range" ? "usage.rangeUnavailable" : "usage.dataUnavailable")}</div>}
      {showFallbackNotice && !usageUnavailable && <div className="usage-hint">{t("usage.fallbackFilterNotice")}</div>}
      {refreshing && !usageUnavailable && <div className="usage-hint">{t("usage.refreshing")}</div>}

      {(showSeries || showBreakdown) && <div className="usage-row usage-row--hero">
        {showSeries && <section className="usage-section usage-hero">
          <div className="usage-hero-stats">
            <div className="usage-stat-label">{t("usage.totalTokens")}</div>
            <div className="usage-stat-big">
              {seriesPending ? <SkeletonShape style={{ width: "4.5ch" }} /> : <CountUp value={tot?.totalTokens ?? 0} fmt={fmtTokens} />}
            </div>
            <div className="usage-cost-summary">
              <div className="usage-stat-label">
                {t("usage.totalCost")}
                {!seriesPending && costHasEstimate && (
                  <span className="usage-estimated-pill" title={t("usage.estimatedCostNote")}>
                    {t("usage.estimatedCostBadge")}
                  </span>
                )}
              </div>
              <div className="usage-cost-value">
                {seriesPending ? <SkeletonShape style={{ width: "4em" }} /> : <CountUp value={tot?.totalCost ?? 0} fmt={fmtCost} />}
              </div>
            </div>
            <div className="usage-stat-grid">
              <Stat label={t("usage.input")} value={seriesPending
                ? <SkeletonShape style={{ width: "3.5em" }} /> : <CountUp value={tot?.inputTokens ?? 0} fmt={fmtTokens} />} />
              <Stat label={t("usage.output")} value={seriesPending
                ? <SkeletonShape style={{ width: "3em" }} /> : <CountUp value={tot?.outputTokens ?? 0} fmt={fmtTokens} />} />
              {!seriesPending && cacheTotal > 0 && <Stat label={t("usage.cache")} value={<CountUp value={cacheTotal} fmt={fmtTokens} />} />}
              {!seriesPending && cacheHit != null && cacheTotal > 0 && (
                <Stat label={t("usage.cacheHitRate")} value={<CountUp value={cacheHit * 100} fmt={fmtPct} />} />
              )}
            </div>
          </div>
          <div className="usage-hero-chart">
            {seriesPending ? (
              <UsageChartSkeleton bars />
            ) : (
              <StackedBars buckets={trend.rows} series={trend.cols} w={600} h={280} minSeg={4} contentShiftY={14} />
            )}
          </div>
        </section>}

        {showBreakdown && <section className="usage-section usage-agents">
          <div className="usage-section-head">
            <h3>{t("usage.agentRankTitle")}</h3>
          </div>
          {breakdownPending ? (
            <UsageRankSkeleton agent />
          ) : sources.length === 0 ? (
            <p className="muted">{t("usage.noData")}</p>
          ) : (
            <div className="arank" ref={arankRef}>
              {sources.map((s, i) => (
                <div className="arank-row" key={`${s.backendId}:${s.id}`}>
                  <div className="arank-head">
                    <AgentAvatarView agentId={s.id} name={s.displayName} className="arank-ava" loading="lazy" />
                    <span className="arank-name" title={s.displayName}>
                      {s.displayName}
                    </span>
                    <span className="arank-val">
                      {fmtTokens(s.totalTokens)} · {((s.totalTokens / sourceTotal) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="arank-bar">
                    <span
                      className={`arank-fill ${arankGrow("rank")}`}
                      style={{ width: `${(s.totalTokens / sourceMax) * 100}%`, "--i": i } as CSSProperties}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>}
      </div>}

      {showBreakdown && !breakdownPending && modelStack && (
        <section className="usage-section">
          <div className="usage-section-head">
            <h3>{t("usage.modelDailyTitle")}</h3>
          </div>
          <MultiLine
            points={modelStack.rows.map((r) => ({ label: r.label, full: r.key, values: r.parts as (number | null)[] }))}
            series={modelStack.cols}
            yFmt={fmtTokens}
            w={1188}
            h={246}
            legend
          />
        </section>
      )}

      {showBreakdown && <div className="usage-row usage-row--split">
        <section className="usage-section">
          <div className="usage-section-head">
            <h3>{t("usage.modelRankTitle")}</h3>
          </div>
          {breakdownPending ? (
            <UsageRankSkeleton />
          ) : (
            <RankBars rows={modelRows} totalValue={modelTotal} />
          )}
        </section>
        <section className="usage-section">
          <div className="usage-section-head">
            <h3>{t("usage.toolsTitle")}</h3>
          </div>
          {breakdownPending ? (
            <UsageRankSkeleton />
          ) : (
            <RankBars rows={toolRows} totalValue={toolTotal} fmt={(n) => t("usage.toolCallsFmt", { count: Math.round(n) })} />
          )}
        </section>
      </div>}

      {showBreakdown && (breakdownPending || breakdown?.dailyActivity !== undefined) && (
        <section className="usage-section">
          <div className="usage-section-head">
            <h3>{t("usage.activityTitle")}</h3>
          </div>
          {breakdownPending ? (
            <UsageChartSkeleton />
          ) : (
            <MultiLine
              points={activityLine}
              series={[
                { label: t("usage.activityMsgs"), color: "var(--uc-act-msg)" },
                { label: t("usage.activityToolCalls"), color: "var(--uc-act-tool)" },
                ...(hasErrorLine ? [{ label: t("usage.activityErrors"), color: "var(--uc-act-err)" }] : []),
              ]}
              yFmt={(n) => String(Math.round(n))}
              w={1188}
              h={246}
            />
          )}
        </section>
      )}

      {showBreakdown && !breakdownPending && sessions.length > 0 && (
        <section className="usage-section">
          <div className="usage-section-head">
            <h3>{t("usage.sessionsTitle")}</h3>
          </div>
          {/* 表格自带横滚容器：卡片本体不再是滚动容器（防卡内上下滑动） */}
          <div className="usage-table-scroll">
          <table className="usage-table">
            <thead>
              <tr>
                <th>{t("usage.thSession")}</th>
                <th>{t("usage.thModel")}</th>
                <th className="num">{t("usage.thTokens")}</th>
                <th>{t("usage.thTime")}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr
                  key={`${s.key}:${s.sessionId ?? ""}`}
                  className="usage-row-click"
                  onClick={() => setPreviewFor(s)}
                >
                  <td className="usage-table-key" title={s.key}>
                    <button
                      type="button"
                      className="usage-session-open"
                      aria-label={`${sessionLabel(s)} · ${fmtWhen(s.updatedAt)}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setPreviewFor(s);
                      }}
                    >
                      <span className="usage-session-title">{sessionLabel(s)}</span>
                      {sessionLabel(s) !== sessionKeyTail(s) && (
                        <span className="usage-session-sub">{sessionKeyTail(s)}</span>
                      )}
                    </button>
                  </td>
                  <td>
                    {s.models?.length ? (
                      <div className="usage-session-models">
                        {s.models.map((m) => (
                          <div key={m.model} className="usage-session-model">
                            <span>{m.model}</span>
                            <span className="usage-session-model-tk">{fmtTokens(m.tokens)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      s.model ?? "—"
                    )}
                  </td>
                  <td className="num mono">{fmtTokens(s.totalTokens)}</td>
                  <td>{fmtWhen(s.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      )}

      <Modal
        open={!!previewFor}
        onClose={() => setPreviewFor(null)}
        title={previewFor ? sessionLabel(previewFor) : ""}
        subtitle={
          previewFor
            ? preview?.totalMessages != null
              ? `${previewFor.key} · ${t("usage.previewTotal", { total: preview.totalMessages })}`
              : previewFor.key
            : undefined
        }
        width={760}
      >
        {previewLoading ? (
          <p className="muted">{t("usage.previewLoading")}</p>
        ) : !preview || !preview.supported ? (
          <p className="muted">{t("usage.previewUnsupported")}</p>
        ) : previewMsgs.length === 0 ? (
          <p className="muted">{t("usage.previewEmpty")}</p>
        ) : (
          <div className="usage-preview">
            {previewMsgs.map((m, i) => (
              <div key={i} className={m.role === "user" ? "usage-chatmsg usage-chatmsg--user" : "usage-chatmsg"}>
                <div className="usage-chatmsg-bubble">
                  {/* chat-md = 聊天页 markdown 显示规则（全局类）；本地类只供变量包+排版 */}
                  <div
                    className="chat-md usage-chatmsg-md"
                    dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(m.text, true) }}
                  />
                  {m.timestamp ? <div className="usage-chatmsg-ts">{fmtWhen(m.timestamp)}</div> : null}
                </div>
              </div>
            ))}
            {previewHasMore && (
              <div ref={previewSentinel} className="usage-preview-note">
                {previewLoadingMore
                  ? t("usage.previewLoadingMore")
                  : t("usage.previewProgress", { shown: previewMsgs.length, total: preview.totalMessages ?? previewMsgs.length })}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={alertsOpen}
        onClose={() => setAlertsOpen(false)}
        title={t("usage.spendAlertsTitle")}
        subtitle={t("usage.spendAlertsSubtitle")}
        width={520}
      >
        <div className="usage-alerts-modal">
          <div className="usage-alerts-status-row">
            <span className={`usage-alerts-badge ${hasActiveAlertRule ? "is-active" : ""}`}>
              {hasActiveAlertRule ? t("usage.spendAlertsActive") : t("usage.spendAlertsOff")}
            </span>
          </div>

          <div className="usage-alerts-meters">
            {(["daily", "monthly"] as const).map((period) => {
              const state = effectiveAlerts?.[period];
              const spend = state?.spendUsd ?? 0;
              const limit = state?.limitUsd ?? null;
              const pct = limit && limit > 0 ? Math.min(100, (spend / limit) * 100) : 0;
              const status = state?.status ?? "ok";
              return (
                <div className="usage-alerts-meter" key={period}>
                  <div className="usage-alerts-meter-head">
                    <span className="usage-alerts-meter-label">
                      {t(period === "daily" ? "usage.dailySpendLabel" : "usage.monthlySpendLabel")}
                    </span>
                    <span className="usage-alerts-meter-val">
                      {fmtCost(spend)}
                      {state?.isEstimated ? ` ${t("usage.estimatedCostBadge")}` : ""}
                      {" / "}
                      {limit != null ? fmtCost(limit) : t("usage.noLimitSet")}
                    </span>
                  </div>
                  <div className="usage-alerts-meter-bar">
                    <span
                      className={`usage-alerts-meter-fill ${status === "exceeded" ? "is-exceeded" : status === "warning" ? "is-warning" : ""}`}
                      style={{ width: `${limit != null ? pct : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <form className="usage-alerts-form" onSubmit={(e) => { void handleSaveAlerts(e); }}>
            <div className="usage-alerts-grid">
              <label className="usage-alerts-field">
                <span>{t("usage.dailyLimitLabel")}</span>
                <div className="usage-alerts-usd">
                  <span>$</span>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    placeholder="0.00"
                    value={dailyInput}
                    onChange={(e) => setDailyInput(e.target.value)}
                  />
                </div>
              </label>

              <label className="usage-alerts-field">
                <span>{t("usage.monthlyLimitLabel")}</span>
                <div className="usage-alerts-usd">
                  <span>$</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder="0.00"
                    value={monthlyInput}
                    onChange={(e) => setMonthlyInput(e.target.value)}
                  />
                </div>
              </label>
            </div>

            <label className="usage-alerts-field usage-alerts-field--narrow">
              <span>{t("usage.warningPercentLabel")}</span>
              <input
                type="number"
                min="1"
                max="100"
                step="1"
                value={warningPctInput}
                onChange={(e) => setWarningPctInput(e.target.value)}
              />
            </label>

            <label className="usage-alerts-check">
              <input
                type="checkbox"
                checked={desktopNotifInput}
                onChange={(e) => setDesktopNotifInput(e.target.checked)}
              />
              <span>{t("usage.desktopNotificationsLabel", { pct: warningPctInput || "80" })}</span>
            </label>

            <p className="usage-alerts-note">{t("usage.spendAlertsSoftNote")}</p>

            {alertsFormError && <div className="error">{alertsFormError}</div>}

            <div className="usage-alerts-actions">
              <button
                type="button"
                className="usage-ctrl-btn usage-ctrl-btn--subtle"
                onClick={handleResetAlerts}
                disabled={alertsSaving}
              >
                {t("usage.resetAlerts")}
              </button>
              <button
                type="submit"
                className="usage-ctrl-btn usage-ctrl-btn--primary"
                disabled={alertsSaving}
              >
                {alertsSaving
                  ? t("usage.savingAlerts")
                  : alertsSaved
                    ? t("usage.savedAlerts")
                    : t("usage.saveAlerts")}
              </button>
            </div>
          </form>
        </div>
      </Modal>
    </div>
  );
}
