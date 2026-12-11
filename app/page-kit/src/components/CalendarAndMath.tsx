import React from "react";
import { useGrokTheme } from "../theme";
import { ChartCard } from "./Charts";
import type {
  DayViewProps,
  EquationProps,
  FracProps,
  MonthViewProps,
  ParenProps,
  PowProps,
  SqrtProps,
  SumProps,
  WeekViewProps,
} from "../types";

function formatHour(h: number): string {
  const hr = Math.floor(h);
  const min = Math.round((h - hr) * 60);
  return `${String(hr).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export function DayView({ start, end, events, mark }: DayViewProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const s = Math.max(0, Math.min(24, start));
  const e = Math.max(0, Math.min(24, end));
  if (e <= s) return null;

  const hours = [];
  for (let h = Math.ceil(s); h <= Math.floor(e); h++) hours.push(h);
  const pxPerHour = 44;
  const totalH = (e - s) * pxPerHour;

  return (
    <ChartCard>
      <div style={{ display: "grid", gridTemplateColumns: "48px 1fr", gap: 10 }}>
        <div style={{ position: "relative", height: totalH }}>
          {hours.map((h) => (
            <span
              key={h}
              style={{
                position: "absolute",
                top: (h - s) * pxPerHour - 7,
                right: 2,
                fontSize: 11.5,
                color: theme.text.tertiary,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatHour(h)}
            </span>
          ))}
        </div>

        <div style={{ position: "relative", height: totalH }}>
          {hours.map((h) => (
            <div
              key={h}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: (h - s) * pxPerHour,
                borderTop: `1px solid ${theme.border.weak}`,
              }}
            />
          ))}

          {events.map((ev, i) => {
            const top = Math.max(ev.start, s);
            const bot = Math.min(ev.end, e);
            if (bot <= top) return null;
            const y = (top - s) * pxPerHour + 1;
            const h = Math.max(22, (bot - top) * pxPerHour - 2);
            const bg = ev.selected
              ? theme.dataviz.categorical[0]
              : ev.free
                ? "transparent"
                : theme.dataviz.blueTint;
            const fg = ev.selected
              ? "#ffffff"
              : ev.free
                ? theme.text.secondary
                : theme.dataviz.blue5;
            return (
              <div
                key={i}
                title={`${ev.title} (${formatHour(ev.start)}–${formatHour(ev.end)})`}
                style={{
                  position: "absolute",
                  left: 2,
                  right: mark ? 90 : 4,
                  top: y,
                  height: h,
                  borderRadius: 7,
                  background: bg,
                  color: fg,
                  border: ev.free ? `1.5px dashed ${theme.border.strong}` : "none",
                  padding: "4px 10px",
                  fontSize: 13,
                  fontWeight: 500,
                  overflow: "hidden",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {ev.title}
                </span>
                <span style={{ fontSize: 11, opacity: 0.78, flexShrink: 0 }}>
                  {formatHour(ev.start)}–{formatHour(ev.end)}
                </span>
              </div>
            );
          })}

          {mark && mark.at >= s && mark.at <= e ? (
            <div
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: (mark.at - s) * pxPerHour,
                display: "flex",
                alignItems: "center",
                pointerEvents: "none",
              }}
            >
              <div style={{ flex: 1, borderTop: `1.5px solid ${theme.text.danger}` }} />
              <span
                style={{
                  marginLeft: 6,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: theme.text.danger,
                  whiteSpace: "nowrap",
                }}
              >
                {mark.label}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </ChartCard>
  );
}

const WEEKDAY_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export function WeekView({
  week,
  start,
  end,
  events,
  today,
  now,
}: WeekViewProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return null;
  const s = Math.max(0, Math.min(24, start));
  const e = Math.max(0, Math.min(24, end));
  if (e <= s) return null;

  const baseDate = new Date(`${week}T00:00:00Z`);
  if (Number.isNaN(baseDate.getTime())) return null;

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(baseDate);
    d.setUTCDate(baseDate.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10);
    return {
      iso,
      dayNum: d.getUTCDate(),
      weekday: WEEKDAY_ZH[(d.getUTCDay() + 6) % 7],
    };
  });

  const pxPerHour = 34;
  const totalH = (e - s) * pxPerHour;
  const hours: number[] = [];
  for (let h = Math.ceil(s); h <= Math.floor(e); h += 2) hours.push(h);

  return (
    <ChartCard>
      <div style={{ overflowX: "auto" }}>
        <div style={{ minWidth: 520 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "46px repeat(7, minmax(0, 1fr))",
              gap: 4,
              marginBottom: 8,
            }}
          >
            <div />
            {days.map((d) => {
              const isToday = d.iso === today;
              return (
                <div
                  key={d.iso}
                  style={{ textAlign: "center", fontSize: 12, color: theme.text.secondary }}
                >
                  <div>{d.weekday}</div>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 24,
                      height: 24,
                      borderRadius: 999,
                      marginTop: 2,
                      fontWeight: 600,
                      background: isToday ? theme.fill.primary : "transparent",
                      color: isToday ? theme.text.onPrimary : theme.text.primary,
                    }}
                  >
                    {d.dayNum}
                  </span>
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "46px repeat(7, minmax(0, 1fr))",
              gap: 4,
            }}
          >
            <div style={{ position: "relative", height: totalH }}>
              {hours.map((h) => (
                <span
                  key={h}
                  style={{
                    position: "absolute",
                    top: (h - s) * pxPerHour - 6,
                    right: 4,
                    fontSize: 11,
                    color: theme.text.tertiary,
                  }}
                >
                  {formatHour(h)}
                </span>
              ))}
            </div>

            {days.map((d) => {
              const dayEvents = events.filter((ev) => ev.date === d.iso);
              const isToday = d.iso === today;
              return (
                <div
                  key={d.iso}
                  style={{
                    position: "relative",
                    height: totalH,
                    borderLeft: `1px solid ${theme.border.subtle}`,
                  }}
                >
                  {hours.map((h) => (
                    <div
                      key={h}
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: (h - s) * pxPerHour,
                        borderTop: `1px solid ${theme.border.subtle}`,
                      }}
                    />
                  ))}
                  {dayEvents.map((ev, i) => {
                    const top = Math.max(ev.start, s);
                    const bot = Math.min(ev.end, e);
                    if (bot <= top) return null;
                    return (
                      <div
                        key={i}
                        title={`${ev.title} (${formatHour(ev.start)}–${formatHour(ev.end)})`}
                        style={{
                          position: "absolute",
                          left: 2,
                          right: 2,
                          top: (top - s) * pxPerHour + 1,
                          height: Math.max(20, (bot - top) * pxPerHour - 2),
                          borderRadius: 5,
                          background: theme.dataviz.blueTint,
                          color: theme.dataviz.blue5,
                          padding: "2px 5px",
                          fontSize: 11.5,
                          lineHeight: "15px",
                          fontWeight: 500,
                          overflow: "hidden",
                        }}
                      >
                        {ev.title}
                      </div>
                    );
                  })}
                  {isToday && now !== undefined && now >= s && now <= e ? (
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: (now - s) * pxPerHour,
                        borderTop: `1.5px solid ${theme.text.danger}`,
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </ChartCard>
  );
}

export function MonthView({ month, events, today }: MonthViewProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const mIdx = Number(match[2]) - 1;
  if (mIdx < 0 || mIdx > 11) return null;

  const first = new Date(Date.UTC(year, mIdx, 1));
  const daysInMonth = new Date(Date.UTC(year, mIdx + 1, 0)).getUTCDate();
  const leadingBlanks = (first.getUTCDay() + 6) % 7;

  const byDate = new Map<string, string[]>();
  events.forEach((ev) => {
    const arr = byDate.get(ev.date) ?? [];
    arr.push(ev.title);
    byDate.set(ev.date, arr);
  });

  const cells: Array<{ day: number | null; iso?: string }> = [];
  for (let i = 0; i < leadingBlanks; i++) cells.push({ day: null });
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      iso: `${match[1]}-${match[2]}-${String(d).padStart(2, "0")}`,
    });
  }
  while (cells.length % 7 !== 0) cells.push({ day: null });

  return (
    <ChartCard>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
          borderBottom: `1px solid ${theme.border.weak}`,
          paddingBottom: 6,
          marginBottom: 4,
        }}
      >
        {WEEKDAY_ZH.map((w) => (
          <div key={w} style={{ textAlign: "center", fontSize: 12, color: theme.text.tertiary }}>
            {w}
          </div>
        ))}
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
          gap: 1,
          background: theme.border.subtle,
        }}
      >
        {cells.map((cell, idx) => {
          const evs = cell.iso ? (byDate.get(cell.iso) ?? []) : [];
          const isToday = cell.iso && cell.iso === today;
          return (
            <div
              key={idx}
              style={{
                minHeight: 68,
                padding: 6,
                background: theme.bg.base,
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
            >
              {cell.day !== null ? (
                <>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: isToday ? 600 : 400,
                      background: isToday ? theme.fill.primary : "transparent",
                      color: isToday ? theme.text.onPrimary : theme.text.secondary,
                    }}
                  >
                    {cell.day}
                  </span>
                  {evs.slice(0, 2).map((title, ei) => (
                    <div
                      key={ei}
                      title={title}
                      style={{
                        fontSize: 11,
                        lineHeight: "15px",
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: theme.dataviz.blueTint,
                        color: theme.dataviz.blue5,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {title}
                    </div>
                  ))}
                  {evs.length > 2 ? (
                    <span style={{ fontSize: 10.5, color: theme.text.tertiary }}>
                      +{evs.length - 2} 项
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>
          );
        })}
      </div>
    </ChartCard>
  );
}

/* Display Math */
export function Equation({ label, children }: EquationProps): React.JSX.Element | null {
  if (!children) return null;
  return (
    <div className="spk-equation" role="math">
      {children}
      {label ? <span className="spk-equation-num">{label}</span> : null}
    </div>
  );
}

export function Frac({ num, den }: FracProps): React.JSX.Element {
  return (
    <span className="spk-frac">
      <span className="spk-frac-num">{num}</span>
      <span className="spk-frac-den">{den}</span>
    </span>
  );
}

export function Pow({ base, exp }: PowProps): React.JSX.Element {
  return (
    <span style={{ display: "inline-flex", alignItems: "flex-start" }}>
      <span>{base}</span>
      <sup style={{ fontSize: "0.72em", lineHeight: 1, marginLeft: 1 }}>{exp}</sup>
    </span>
  );
}

export function Paren({ open = "(", close = ")", children }: ParenProps): React.JSX.Element {
  return (
    <span className="spk-paren">
      <span className="spk-paren-delim" aria-hidden="true">
        {open}
      </span>
      <span>{children}</span>
      <span className="spk-paren-delim" aria-hidden="true">
        {close}
      </span>
    </span>
  );
}

export function Sqrt({ children }: SqrtProps): React.JSX.Element {
  return (
    <span className="spk-sqrt">
      <span style={{ fontSize: "1.15em", lineHeight: 1, marginRight: 1 }} aria-hidden="true">
        √
      </span>
      <span className="spk-sqrt-rad">{children}</span>
    </span>
  );
}

export function Sum({ from, to, sign = "∑" }: SumProps): React.JSX.Element {
  return (
    <span className="spk-sum">
      {to ? <span className="spk-sum-limit">{to}</span> : null}
      <span className="spk-sum-sign">{sign}</span>
      {from ? <span className="spk-sum-limit">{from}</span> : null}
    </span>
  );
}
