import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Popover } from "@base-ui/react/popover";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { UnifiedCronJob } from "../types";
import { occurrencesOnDay, hourlyOccurrencesOnDay, type DayOccurrences } from "../lib/cronOccurrences";
import { formatCronTime } from "./cron/cronPresets";
import popoverStyles from "./cron/CronCalendarPopover.module.css";

const POPOVER_ICON = {
  width: 14,
  height: 14,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function IconPlay() {
  return (
    <svg {...POPOVER_ICON}>
      <path d="M4.5 3.6C4.5 2.7 5.2 2.35 6 2.8L12.2 6.35C12.95 6.8 12.95 7.7 12.2 8.15L6 11.7C5.2 12.15 4.5 11.8 4.5 10.9Z" />
    </svg>
  );
}

function IconPause() {
  return (
    <svg {...POPOVER_ICON}>
      <path d="M5.5 3.2V12.8" />
      <path d="M10.5 3.2V12.8" />
    </svg>
  );
}

function IconHistory() {
  return (
    <svg {...POPOVER_ICON}>
      <path d="M3.2 8A4.8 4.8 0 1 0 4.6 4.6L3 6.2" />
      <path d="M3 3.4V6.2H5.8" />
      <path d="M8 5.4V8.2L9.8 9.4" />
    </svg>
  );
}

function IconEdit() {
  return (
    <svg {...POPOVER_ICON}>
      <path d="M10.4 3.2L12.8 5.6L5.7 12.7L2.8 13.2L3.3 10.3Z" />
      <path d="M8.9 4.7L11.3 7.1" />
    </svg>
  );
}

function IconMoreDots() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="8" cy="3.5" r="1.35" />
      <circle cx="8" cy="8" r="1.35" />
      <circle cx="8" cy="12.5" r="1.35" />
    </svg>
  );
}

interface PopoverAnchorState {
  jobId: string;
  backendId: string;
  occurrenceMs: number;
  chipKey: string;
  anchorEl: HTMLElement;
}

const VISIBLE_CHIPS = 3; // month-view chips per day before "+N"
const MAX_PER_CELL = 5; // week-view event rows per hour-cell before folding
const HOURS = Array.from({ length: 24 }, (_, i) => i);

interface DayEntry {
  job: UnifiedCronJob;
  occ: DayOccurrences;
  first: number;
}
interface DayCell {
  date: Date;
  inMonth: boolean;
  entries: DayEntry[];
}
// A job's occurrences collapsed within one hour (fires N times → one ×N row).
interface JobGroup {
  job: UnifiedCronJob;
  time: number; // earliest fire that hour
  count: number;
}

export type CalendarMode = "month" | "week" | "day";

export function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

// 日期导航与标题渲染在页面工具栏（设计稿把它和筛选并成一排），但推算规则属于
// 日历自身，导出成纯函数由 CronPage 驱动受控的 cursor。
export function shiftCalendarCursor(cursor: Date, mode: CalendarMode, delta: number): Date {
  if (mode === "month") return new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1);
  if (mode === "week") return new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + delta * 7);
  return new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + delta);
}

export function calendarRangeTitle(cursor: Date, mode: CalendarMode, t: TFunction): string {
  if (mode === "month") {
    return t("cron.calMonthTitle", { year: cursor.getFullYear(), month: cursor.getMonth() + 1 });
  }
  if (mode === "week") {
    const start = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - cursor.getDay());
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    return `${start.getMonth() + 1}.${start.getDate()} - ${end.getMonth() + 1}.${end.getDate()}`;
  }
  return t("cron.calDayTitle", { year: cursor.getFullYear(), month: cursor.getMonth() + 1, day: cursor.getDate() });
}
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
// 本地推算的 occurrence 与后端给的 nextRunAt 会有秒级出入，按小时格对齐即可
// （周/日视图本来就把同一小时内的多次触发折成一行）。
function sameHour(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return sameDay(a, b) && a.getHours() === b.getHours();
}

// 只有真正跨日且用户仍停留在旧“今天”时，时钟才应推动日历视图。
export function shouldFollowCalendarDay(previous: Date, next: Date, cursor: Date): boolean {
  return !sameDay(previous, next) && sameDay(cursor, previous);
}
function fmtHM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// 对齐到下一分钟后刷新，跨小时/零点时 today 与当前小时标记都会自动更新。
export function nextCalendarClockDelay(nowMs = Date.now()): number {
  return 60_000 - (nowMs % 60_000) + 25;
}
function chipTitle(e: DayEntry, t: TFunction): string {
  const times = e.occ.times.map(fmtHM).join(" ");
  const more = e.occ.capped ? ` ${t("cron.calMoreCount", { count: e.occ.count })}` : "";
  const sched = e.job.scheduleDisplay ? ` · ${e.job.scheduleDisplay}` : "";
  const off = e.job.enabled ? "" : t("cron.calDisabledSuffix");
  return `${e.job.name}${off}${sched}\n${times}${more}`;
}

// Group a day's occurrences by hour, collapsing each job to one ×N row per hour
// (a job that fires every few minutes becomes a single ×N row, not a dozen).
// Drives off the exact per-hour expansion: `entries[].occ.times` is truncated at
// TIME_CAP for the month tooltip, so bucketing from it made high-frequency jobs
// disappear after the first couple of hours.
function hourBuckets(cell: DayCell): Map<number, JobGroup[]> {
  const byHour = new Map<number, JobGroup[]>();
  for (const e of cell.entries) {
    for (const [h, { first, count }] of hourlyOccurrencesOnDay(e.job, cell.date)) {
      let groups = byHour.get(h);
      if (!groups) byHour.set(h, (groups = []));
      groups.push({ job: e.job, time: first, count });
    }
  }
  for (const groups of byHour.values()) groups.sort((a, b) => a.time - b.time);
  return byHour;
}

export default function CronCalendar({
  jobs,
  cursor,
  mode,
  nextUp,
  onCursorChange,
  onModeChange,
  onJobClick,
  onRunNow,
  onToggleEnabled,
  onOpenHistory,
  onEditJob,
  busyIds,
  runWillResumePaused,
}: {
  jobs: UnifiedCronJob[];
  cursor: Date;
  mode: CalendarMode;
  /** 全场下一个要触发的任务（页面算好传入），命中的那格渲染成纯黑。 */
  nextUp?: { id: string; at: number } | null;
  onCursorChange: (cursor: Date) => void;
  onModeChange: (mode: CalendarMode) => void;
  onJobClick?: (job: UnifiedCronJob, occurrenceMs?: number) => void;
  onRunNow?: (job: UnifiedCronJob) => void;
  onToggleEnabled?: (job: UnifiedCronJob) => void;
  onOpenHistory?: (job: UnifiedCronJob) => void;
  onEditJob?: (job: UnifiedCronJob) => void;
  busyIds?: Set<string>;
  runWillResumePaused?: (job: UnifiedCronJob) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.resolvedLanguage || i18n?.language;
  const [now, setNow] = useState(() => new Date());
  const nowRef = useRef(now);
  nowRef.current = now;
  const today = now;
  const nowHour = today.getHours();
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  // 分钟定时器只挂载一次，跨日回调改从 ref 取最新的，避免重排期。
  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [popoverState, setPopoverState] = useState<PopoverAnchorState | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasQuickActions = Boolean(onRunNow || onToggleEnabled || onOpenHistory || onEditJob);
  const popoverJob = useMemo(
    () => (popoverState
      ? jobs.find((item) => item.id === popoverState.jobId && item.backendId === popoverState.backendId) ?? null
      : null),
    [jobs, popoverState],
  );

  useEffect(() => {
    let timer = 0;
    // 每次都重新按分钟边界排期，避免后台挂起后 interval 累积漂移。
    const schedule = () => {
      timer = window.setTimeout(() => {
        const previous = nowRef.current;
        const next = new Date();
        nowRef.current = next;
        setNow(next);
        // 分钟 tick 只更新时间；跨日且仍跟随旧今天时才推进 cursor。
        if (shouldFollowCalendarDay(previous, next, cursorRef.current)) {
          cursorRef.current = next;
          onCursorChangeRef.current(next);
        }
        schedule();
      }, nextCalendarClockDelay());
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);

  // Sunday-first week to match the calendar design (SUN … SAT).
  const WEEKDAYS = [
    t("cron.weekdaySun"),
    t("cron.weekdayMon"),
    t("cron.weekdayTue"),
    t("cron.weekdayWed"),
    t("cron.weekdayThu"),
    t("cron.weekdayFri"),
    t("cron.weekdaySat"),
  ];

  const cells = useMemo<DayCell[]>(() => {
    const buildCell = (date: Date, inMonth: boolean) => {
      const entries: DayEntry[] = [];
      for (const job of jobs) {
        const occ = occurrencesOnDay(job, date);
        if (occ.count > 0) entries.push({ job, occ, first: occ.times[0] ?? 0 });
      }
      entries.sort((a, b) => {
        if (a.job.enabled !== b.job.enabled) return a.job.enabled ? -1 : 1;
        return a.first - b.first;
      });
      return { date, inMonth, entries };
    };

    const out: DayCell[] = [];
    if (mode === "month") {
      const first = startOfMonth(cursor);
      const offset = first.getDay(); // Sunday-start grid
      const gridStart = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
      for (let i = 0; i < 42; i += 1) {
        const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
        out.push(buildCell(date, date.getMonth() === cursor.getMonth()));
      }
    } else if (mode === "week") {
      const offset = cursor.getDay();
      const gridStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - offset);
      for (let i = 0; i < 7; i += 1) {
        const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
        out.push(buildCell(date, true));
      }
    } else if (mode === "day") {
      out.push(buildCell(cursor, true));
    }
    return out;
  }, [jobs, cursor, mode]);

  // Per-day hour buckets for the time views.
  const dayBuckets = useMemo(
    () => (mode === "month" ? [] : cells.map(hourBuckets)),
    [cells, mode],
  );
  useLayoutEffect(() => {
    setExpanded((previous) => (previous.size ? new Set() : previous));
    setPopoverState((previous) => (previous ? null : previous));
    const viewport = scrollRef.current;
    if (mode === "month" || !viewport) return;
    const rows = viewport.querySelectorAll<HTMLElement>(".cal-hrow");
    const first = rows[0];
    let lastScrollTop: number | undefined;
    const centerNow = () => {
      if (!viewport.clientHeight) return;
      // 窗口变高时浏览器会自动收紧滚动上限。只在用户已滚离上次定位时停止居中。
      const limit = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (lastScrollTop !== undefined && Math.abs(viewport.scrollTop - Math.min(lastScrollTop, limit)) > 1) return;
      const time = nowRef.current;
      const row = rows[time.getHours()].getBoundingClientRect();
      const line = row.top + row.height * (time.getMinutes() / 60);
      // 在 24 小时的自然范围内尽量居中，凌晨贴顶，深夜贴底。
      const offset = line - first.getBoundingClientRect().top - viewport.clientHeight / 2;
      viewport.scrollTop = Math.min(limit, Math.max(0, offset));
      lastScrollTop = viewport.scrollTop;
    };
    centerNow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(centerNow);
    observer.observe(viewport);
    rows.forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [mode, cursor]);

  const toggleCell = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // 月视图格高 = 日历高 ÷ 6，随窗口浮动；写死「每格 3 条」会在矮窗口下把最后一条
  // 裁成半截（.cal-cell 是 overflow:hidden）。这里按实测格高反推能整条放下几个：
  // 全部放得下就全放，放不下则先扣掉「+N」那一行再算，保证永远不出现半截。
  const monthGridRef = useRef<HTMLDivElement>(null);
  const [chipFit, setChipFit] = useState({ full: VISIBLE_CHIPS, withMore: VISIBLE_CHIPS });

  useEffect(() => {
    if (mode !== "month") return;
    const grid = monthGridRef.current;
    if (!grid) return;
    const measure = () => {
      const chips = grid.querySelector<HTMLElement>(".cal-chips");
      const chip = grid.querySelector<HTMLElement>(".cal-chip");
      if (!chips || !chip) return; // 整月无任务时无从测量，保持默认值即可
      const box = chips.clientHeight;
      const chipH = chip.getBoundingClientRect().height;
      if (!box || !chipH) return;
      const gap = parseFloat(getComputedStyle(chips).gap) || 0;
      const more = grid.querySelector<HTMLElement>(".cal-more");
      const moreH = more ? more.getBoundingClientRect().height : chipH / 2;
      const fit = (h: number) => Math.max(1, Math.floor((h + gap) / (chipH + gap)));
      const next = { full: fit(box), withMore: fit(box - moreH - gap) };
      // 值没变就返回同一引用，避免 ResizeObserver → setState → 布局 的自激循环。
      setChipFit((prev) => (prev.full === next.full && prev.withMore === next.withMore ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [mode]);

  // Month cell → that day's day view (the date-number row and the "+N" row are
  // both clickable shortcuts).
  const goToDay = (date: Date) => {
    onCursorChange(new Date(date.getFullYear(), date.getMonth(), date.getDate()));
    onModeChange("day");
  };

  const openPopover = (job: UnifiedCronJob, occurrenceMs: number, chipKey: string, anchorEl: HTMLElement) => {
    setPopoverState((prev) => (prev?.chipKey === chipKey
      ? null
      : { jobId: job.id, backendId: job.backendId, occurrenceMs, chipKey, anchorEl }));
  };

  const handleChipActivate = (job: UnifiedCronJob, occurrenceMs: number, chipKey: string, anchorEl: HTMLElement) => {
    const isFuture = occurrenceMs > today.getTime();
    if (isFuture && hasQuickActions) {
      openPopover(job, occurrenceMs, chipKey, anchorEl);
      return;
    }
    setPopoverState(null);
    onJobClick?.(job, occurrenceMs);
  };

  // Pill-style event (calendar design): name only, exact time lives in the
  // tooltip; the ×N badge stays for jobs that fire several times within the hour.
  const renderEvent = (g: JobGroup) => {
    const chipKey = `ev:${g.job.backendId}:${g.job.id}:${g.time}`;
    const isPopoverOpen = popoverState?.chipKey === chipKey;
    return (
      <div key={`${g.job.id}-${g.time}`} className={popoverStyles.evWrap}>
        <button
          type="button"
          className={
            `cal-ev cal-ev-${g.job.backendId}` +
            (g.job.enabled ? "" : " cal-ev-off") +
            // 触发时刻已过 → 底色抽空，只留文字（×N 的组按首次触发算）。
            (g.time < today.getTime() ? " is-past" : "") +
            (nextUp && g.job.id === nextUp.id && sameHour(g.time, nextUp.at) ? " is-next" : "")
          }
          title={`${g.job.name}${g.count > 1 ? ` ×${g.count}` : ""}${g.job.scheduleDisplay ? ` · ${g.job.scheduleDisplay}` : ""}\n${fmtHM(g.time)}`}
          onClick={(ev) => handleChipActivate(g.job, g.time, chipKey, ev.currentTarget)}
        >
          <span className="cal-ev-name">{g.job.name}</span>
          {g.count > 1 ? <span className="cal-ev-n">×{g.count}</span> : null}
        </button>
        {hasQuickActions && (
          <button
            type="button"
            className={`${popoverStyles.chipTrigger}${isPopoverOpen ? ` ${popoverStyles.chipTriggerOpen}` : ""}`}
            aria-label={`${g.job.name} ${t("cron.quickActions")}`}
            aria-expanded={isPopoverOpen}
            title={t("cron.quickActions")}
            onClick={(ev) => {
              ev.stopPropagation();
              openPopover(g.job, g.time, chipKey, ev.currentTarget.parentElement ?? ev.currentTarget);
            }}
          >
            <IconMoreDots />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className={`cal cal-mode-${mode}`}>
      {mode === "month" ? (
        <div className="cal-grid cal-grid-month" ref={monthGridRef}>
          {WEEKDAYS.map((w) => (
            <div key={w} className="cal-wd">
              {w}
            </div>
          ))}
          {cells.map((cell) => {
            const visible = cell.entries.slice(
              0,
              cell.entries.length <= chipFit.full ? cell.entries.length : chipFit.withMore,
            );
            const extra = cell.entries.length - visible.length;
            const cls =
              "cal-cell" +
              (cell.inMonth ? "" : " cal-out") +
              (sameDay(cell.date, today) ? " cal-today" : "");
            return (
              <div key={cell.date.toISOString()} className={cls}>
                <div
                  className="cal-day"
                  role="button"
                  tabIndex={0}
                  title={t("cron.calViewDay")}
                  onClick={() => goToDay(cell.date)}
                  onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); goToDay(cell.date); } }}
                >
                  {cell.date.getDate()}
                </div>
                <div className="cal-chips">
                  {visible.map((e) => {
                    const chipKey = `chip:${cell.date.toISOString()}:${e.job.backendId}:${e.job.id}`;
                    const isPopoverOpen = popoverState?.chipKey === chipKey;
                    return (
                      <div key={e.job.id} className={popoverStyles.chipWrap}>
                        <span
                          className={
                            `cal-chip cal-chip-${e.job.backendId}` +
                            (e.job.enabled ? "" : " cal-chip-off") +
                            (e.first < today.getTime() ? " is-past" : "") +
                            (nextUp && e.job.id === nextUp.id && sameDay(cell.date, new Date(nextUp.at)) ? " is-next" : "")
                          }
                          title={chipTitle(e, t)}
                          role="button"
                          tabIndex={0}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleChipActivate(e.job, e.first, chipKey, ev.currentTarget);
                          }}
                          onKeyDown={(ev) => {
                            if (ev.key === "Enter" || ev.key === " ") {
                              ev.preventDefault();
                              handleChipActivate(e.job, e.first, chipKey, ev.currentTarget);
                            }
                          }}
                        >
                          <span className="cal-chip-time">{fmtHM(e.first)}</span>
                          <span className="cal-chip-name">{e.job.name}</span>
                          {e.occ.count > 1 && <span className="cal-chip-n">×{e.occ.count}</span>}
                        </span>
                        {hasQuickActions && (
                          <button
                            type="button"
                            className={`${popoverStyles.chipTrigger}${isPopoverOpen ? ` ${popoverStyles.chipTriggerOpen}` : ""}`}
                            aria-label={`${e.job.name} ${t("cron.quickActions")}`}
                            aria-expanded={isPopoverOpen}
                            title={t("cron.quickActions")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openPopover(e.job, e.first, chipKey, ev.currentTarget.parentElement ?? ev.currentTarget);
                            }}
                          >
                            <IconMoreDots />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {extra > 0 && (
                    <span
                      className="cal-more"
                      role="button"
                      tabIndex={0}
                      title={t("cron.calViewDay")}
                      onClick={() => goToDay(cell.date)}
                      onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); goToDay(cell.date); } }}
                    >
                      +{extra}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={`cal-tg cal-tg-${mode}`}>
          <div className="cal-tg-head">
            <div className="cal-tg-gutter" />
            {cells.map((cell) => (
              <div
                key={cell.date.toISOString()}
                className={"cal-tg-chead" + (sameDay(cell.date, today) ? " is-today" : "")}
              >
                <span className="cal-tg-dow">{WEEKDAYS[cell.date.getDay()]}</span>
                <span className="cal-tg-date">{cell.date.getDate()}</span>
              </div>
            ))}
          </div>
          <div className="cal-tg-body" data-page-scroll="" ref={scrollRef}>
            {HOURS.map((h) => {
              const rowHasEv = dayBuckets.some((b) => (b.get(h)?.length ?? 0) > 0);
              return (
                <div key={h} className={"cal-hrow" + (rowHasEv ? " has-ev" : "")}>
                  <div className="cal-hlabel">{`${String(h).padStart(2, "0")}:00`}</div>
                  {cells.map((cell, ci) => {
                    const groups = dayBuckets[ci]?.get(h) ?? [];
                    const key = `${ci}-${h}`;
                    const isOpen = expanded.has(key);
                    const cap = mode === "day" ? groups.length : MAX_PER_CELL;
                    const shown = isOpen ? groups : groups.slice(0, cap);
                    const hidden = groups.length - shown.length;
                    const isNow = sameDay(cell.date, today) && h === nowHour;
                    return (
                      <div
                        key={ci}
                        className={"cal-hcell" + (isNow ? " is-now" : "")}
                        // 当前时间线按分钟落在小时格内的比例定位（CSS 画线，这里只给位置）。
                        style={isNow ? ({ "--cal-now-at": `${(today.getMinutes() / 60) * 100}%` } as CSSProperties) : undefined}
                      >
                        {shown.map(renderEvent)}
                        {hidden > 0 && (
                          <button className="cal-hmore" onClick={() => toggleCell(key)}>
                            {t("cron.calMorePlus", { count: hidden })}
                          </button>
                        )}
                        {isOpen && groups.length > MAX_PER_CELL && (
                          <button className="cal-hless" onClick={() => toggleCell(key)}>
                            {t("cron.calCollapse")}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hasQuickActions && (
        <Popover.Root
          open={Boolean(popoverState && popoverJob)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setPopoverState(null);
          }}
          modal={false}
        >
          <Popover.Portal>
            <Popover.Positioner
              anchor={popoverState?.anchorEl ?? null}
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              className={popoverStyles.positioner}
            >
              {popoverJob && popoverState && (
                <Popover.Popup
                  className={popoverStyles.popup}
                  aria-label={`${popoverJob.name} ${t("cron.quickActions")}`}
                  data-cron-calendar-popover="true"
                >
                  <div className={popoverStyles.header}>
                    <div className={popoverStyles.headerTop}>
                      <span className={popoverStyles.jobName} title={popoverJob.name}>{popoverJob.name}</span>
                      <span className={popoverStyles.statusPill}>
                        <span className={`${popoverStyles.statusDot}${popoverJob.enabled ? "" : ` ${popoverStyles.statusDotPaused}`}`} />
                        {popoverJob.enabled ? t("cron.enabled") : t("cron.paused")}
                      </span>
                    </div>
                    <span className={popoverStyles.nextTime}>
                      {popoverJob.nextRunAt
                        ? t("cron.nextRunLabel", { time: formatCronTime(popoverJob.nextRunAt, locale) })
                        : t("cron.scheduledForLabel", { time: formatCronTime(popoverState.occurrenceMs, locale) })}
                    </span>
                  </div>

                  {onRunNow && (
                    <button
                      type="button"
                      className={popoverStyles.actionItem}
                      disabled={busyIds?.has(popoverJob.id) || popoverJob.actions?.run === false}
                      onClick={() => {
                        const target = popoverJob;
                        setPopoverState(null);
                        onRunNow(target);
                      }}
                    >
                      <span className={popoverStyles.actionIcon}><IconPlay /></span>
                      <span>{t(runWillResumePaused?.(popoverJob) ? "cron.runAndEnable" : "cron.runNow")}</span>
                    </button>
                  )}

                  {onToggleEnabled && (
                    <button
                      type="button"
                      className={popoverStyles.actionItem}
                      disabled={busyIds?.has(popoverJob.id) || popoverJob.actions?.toggle === false}
                      title={popoverJob.actions?.reason === "system-managed" ? t("cron.systemManaged") : undefined}
                      onClick={() => {
                        const target = popoverJob;
                        setPopoverState(null);
                        onToggleEnabled(target);
                      }}
                    >
                      <span className={popoverStyles.actionIcon}>
                        {popoverJob.enabled ? <IconPause /> : <IconPlay />}
                      </span>
                      <span>{popoverJob.enabled ? t("cron.pause") : t("cron.resume")}</span>
                    </button>
                  )}

                  {onOpenHistory && (
                    <button
                      type="button"
                      className={popoverStyles.actionItem}
                      onClick={() => {
                        const target = popoverJob;
                        setPopoverState(null);
                        onOpenHistory(target);
                      }}
                    >
                      <span className={popoverStyles.actionIcon}><IconHistory /></span>
                      <span>{t("cron.history")}</span>
                    </button>
                  )}

                  {onEditJob && (
                    <button
                      type="button"
                      className={popoverStyles.actionItem}
                      disabled={popoverJob.actions?.edit === false}
                      title={popoverJob.actions?.reason === "system-managed" ? t("cron.systemManaged") : undefined}
                      onClick={() => {
                        const target = popoverJob;
                        setPopoverState(null);
                        onEditJob(target);
                      }}
                    >
                      <span className={popoverStyles.actionIcon}><IconEdit /></span>
                      <span>{t("common.edit")}</span>
                    </button>
                  )}
                </Popover.Popup>
              )}
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}
