import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { SectionLayoutContext, seriesColor, useGrokTheme } from "../theme";
import type {
  BarsProps,
  CalendarHeatmapProps,
  ColumnSeriesProps,
  ColumnsProps,
  HeatmapProps,
  LegendProps,
  LineChartProps,
  PieProps,
  ScatterProps,
  StackedBarsProps,
} from "../types";

/** Wraps a chart in its own bordered card unless already inside a Grid cell. */
export function ChartCard({ children }: { children: React.ReactNode }): React.JSX.Element {
  const layout = useContext(SectionLayoutContext);
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);

  const handlePointerOver = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const label = (event.target as Element).closest<HTMLElement>("[data-spk-chart-label]")?.dataset
      .spkChartLabel;
    setHoverLabel(label ?? null);
  };

  return (
    <div
      className={`spk-chart-card ${layout.inGrid ? "spk-card--flat" : "spk-card"}`}
      onPointerOver={handlePointerOver}
      onPointerLeave={() => setHoverLabel(null)}
      onScrollCapture={() => setHoverLabel(null)}
    >
      {children}
      {hoverLabel ? (
        <div className="spk-chart-tooltip spk-chart-tooltip--label" aria-hidden="true">
          {hoverLabel}
        </div>
      ) : null}
    </div>
  );
}

/** Measures container CSS width with ResizeObserver so SVG draws in true CSS pixels. */
function useContainerWidth(fallback = 560): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w >= 1) setWidth(Math.floor(w));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}

function niceCeiling(maxVal: number): number {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return 10;
  const exp = Math.floor(Math.log10(maxVal));
  const base = 10 ** exp;
  const norm = maxVal / base;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * base;
}

function fmtTick(v: number, format?: (n: number) => string, unit?: string): string {
  if (format) return format(v);
  const rounded =
    Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : Number(v.toFixed(2)).toString();
  return unit ? `${rounded}${unit}` : rounded;
}

const AXIS_FONT_SIZE = 11.5;
const compactTick = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
let textMeasureContext: CanvasRenderingContext2D | null | undefined;

function measureChartText(label: string, family: string, size: number, weight = 400): number {
  if (textMeasureContext === undefined && typeof document !== "undefined") {
    textMeasureContext = document.createElement("canvas").getContext("2d");
  }
  if (!textMeasureContext) return Array.from(label).length * size;
  textMeasureContext.font = `${weight} ${size}px ${family}`;
  return Math.ceil(textMeasureContext.measureText(label).width);
}

function fitAxisLabel(label: string, available: number, family: string): string {
  const measure = (text: string) => measureChartText(text, family, AXIS_FONT_SIZE);
  if (measure(label) <= available) return label;
  if (measure("…") > available) return "";
  const characters = Array.from(label);
  let start = 0;
  let end = characters.length;
  while (start < end) {
    const mid = Math.ceil((start + end) / 2);
    if (measure(characters.slice(0, mid).join("") + "…") <= available) start = mid;
    else end = mid - 1;
  }
  return characters.slice(0, start).join("") + "…";
}

function ColumnAxisLabel({
  label,
  text,
  x,
  y,
  fill,
  anchor,
}: {
  label: string;
  text: string;
  x: number;
  y: number;
  fill: string;
  anchor?: "start" | "end" | "middle";
}): React.JSX.Element {
  return (
    <text
      x={x}
      y={y}
      fill={fill}
      textAnchor={anchor}
      fontSize={AXIS_FONT_SIZE}
      data-spk-chart-label={label === text ? undefined : label}
      aria-label={label === text ? undefined : label}
    >
      {text}
    </text>
  );
}

export function Legend({ names, comparison = [], dots = false }: LegendProps): React.JSX.Element {
  const theme = useGrokTheme();
  const compSet = new Set(comparison);
  let colorIdx = 0;

  return (
    <div className="spk-legend">
      {names.map((name, i) => {
        if (!name) return null;
        const isComp = compSet.has(i);
        const color = isComp ? theme.dataviz.other : seriesColor(theme, colorIdx++);
        return (
          <span key={`${name}-${i}`} className="spk-legend-item">
            <span
              className={`spk-legend-swatch${isComp ? " spk-legend-swatch--dashed" : dots ? " spk-legend-swatch--dot" : ""}`}
              style={isComp ? { borderTopColor: color } : { background: color }}
            />
            <span>{name}</span>
          </span>
        );
      })}
    </div>
  );
}

export function Bars({ bars, emphasis }: BarsProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!bars || bars.length === 0) return null;

  const finiteVals = bars.map((b) => (Number.isFinite(b.value) ? Math.abs(b.value) : 0));
  const maxAbs = Math.max(...finiteVals, 1e-9);
  const defaultEmph =
    emphasis === "none"
      ? -1
      : typeof emphasis === "number"
        ? emphasis
        : finiteVals.indexOf(Math.max(...finiteVals));

  return (
    <ChartCard>
      <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
        {bars.map((bar, i) => {
          const valid = Number.isFinite(bar.value);
          const pct = valid ? Math.min(100, (Math.abs(bar.value) / maxAbs) * 100) : 0;
          const isNeg = valid && bar.value < 0;
          const isEmph = emphasis === "none" || i === defaultEmph;
          const fill = isNeg
            ? theme.dataviz.negative
            : isEmph
              ? theme.dataviz.categorical[0]
              : theme.dataviz.singleSeriesRest;

          return (
            <div
              key={`${bar.label}-${i}`}
              style={{ display: "flex", flexDirection: "column", gap: 5 }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  gap: 12,
                  fontSize: 13.5,
                  lineHeight: "19px",
                }}
              >
                <span
                  style={{
                    color: theme.text.primary,
                    fontWeight: isEmph && emphasis !== "none" ? 500 : 400,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  data-spk-chart-label={bar.label}
                >
                  {bar.label}
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    gap: 6,
                    flexShrink: 0,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  <span
                    style={{
                      color: isNeg ? theme.text.danger : theme.text.primary,
                      fontWeight: 500,
                    }}
                  >
                    {valid ? bar.display : "—"}
                  </span>
                  {bar.meta ? <span style={{ color: theme.text.tertiary }}>{bar.meta}</span> : null}
                </span>
              </div>
              <div
                style={{
                  height: 7,
                  borderRadius: 999,
                  background: theme.fill.secondary,
                  overflow: "hidden",
                }}
              >
                {valid ? (
                  <div
                    style={{
                      width: `${Math.max(pct, pct > 0 ? 2 : 0)}%`,
                      height: "100%",
                      borderRadius: 999,
                      background: fill,
                      transition: "width 240ms ease",
                    }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </ChartCard>
  );
}

export function Columns({ points, emphasis }: ColumnsProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [wrapRef, width] = useContainerWidth(420);
  if (!points || points.length === 0) return null;

  const validVals = points.map((p) => (Number.isFinite(p.value) ? p.value : 0));
  const maxPos = Math.max(0, ...validVals);
  const minNeg = Math.min(0, ...validVals);
  const span = Math.max(maxPos - minNeg, 1e-9);
  const defaultEmph =
    emphasis === "none"
      ? -1
      : typeof emphasis === "number"
        ? emphasis
        : validVals.indexOf(Math.max(...validVals));

  const plotH = 148;
  const topPad = 24;
  const bottomPad = 26;
  const totalH = plotH + topPad + bottomPad;
  const zeroY = topPad + (maxPos / span) * plotH;
  const count = points.length;
  const slotW = width / count;
  const barW = Math.min(30, Math.max(4, slotW * 0.62));
  const labelEvery = Math.max(1, Math.ceil((count * 44) / Math.max(width, 1)));

  return (
    <ChartCard>
      <div ref={wrapRef} style={{ position: "relative", width: "100%" }}>
        <svg
          aria-hidden="true"
          width={width}
          height={totalH}
          style={{ display: "block", overflow: "visible" }}
        >
          <line
            x1={0}
            x2={width}
            y1={zeroY}
            y2={zeroY}
            stroke={theme.border.default}
            strokeWidth={1}
          />
          {points.map((pt, i) => {
            const valid = Number.isFinite(pt.value);
            const cx = slotW * (i + 0.5);
            const h = valid ? (Math.abs(pt.value) / span) * plotH : 0;
            const isNeg = valid && pt.value < 0;
            const y = isNeg ? zeroY : zeroY - h;
            const isEmph = emphasis === "none" || i === defaultEmph;
            const isHover = hoverIdx === i;
            const fill = isNeg
              ? theme.dataviz.negative
              : isEmph || isHover
                ? theme.dataviz.categorical[0]
                : theme.dataviz.singleSeriesRest;
            const showLabel =
              i === 0 || i === count - 1 || i === defaultEmph || i % labelEvery === 0;
            const showValue = isHover || (count <= 7 && valid) || (i === defaultEmph && valid);

            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
              <g
                key={`${pt.label}-${i}`}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                style={{ cursor: "default" }}
              >
                <rect
                  x={slotW * i}
                  y={topPad}
                  width={slotW}
                  height={plotH + bottomPad}
                  fill="transparent"
                />
                {valid && h > 0 ? (
                  <rect
                    x={cx - barW / 2}
                    y={y}
                    width={barW}
                    height={Math.max(h, 2)}
                    rx={Math.min(4, barW / 2)}
                    fill={fill}
                  />
                ) : null}
                {showValue ? (
                  <text
                    x={cx}
                    y={isNeg ? y + h + 13 : y - 6}
                    textAnchor="middle"
                    fill={isHover || isEmph ? theme.text.primary : theme.text.secondary}
                    fontSize={11.5}
                    fontWeight={isEmph || isHover ? 600 : 400}
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {pt.display ?? String(pt.value)}
                  </text>
                ) : null}
                {showLabel && pt.label ? (
                  <text
                    x={cx}
                    y={totalH - 6}
                    textAnchor="middle"
                    fill={isHover ? theme.text.primary : theme.text.tertiary}
                    fontSize={11.5}
                  >
                    {pt.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </ChartCard>
  );
}

export function StackedBars({ series, bars }: StackedBarsProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!bars || bars.length === 0) return null;

  const totals = bars.map((b) =>
    b.values.reduce(
      (acc, v, idx) => (idx < series.length && Number.isFinite(v) && v > 0 ? acc + v : acc),
      0,
    ),
  );
  const maxTotal = Math.max(...totals, 1e-9);

  return (
    <ChartCard>
      <Legend names={series} />
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {bars.map((bar, rIdx) => {
          const total = totals[rIdx];
          return (
            <div
              key={`${bar.label}-${rIdx}`}
              style={{ display: "flex", flexDirection: "column", gap: 5 }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 13.5,
                  lineHeight: "19px",
                }}
              >
                <span style={{ color: theme.text.primary }}>{bar.label}</span>
                <span
                  style={{
                    color: theme.text.secondary,
                    fontVariantNumeric: "tabular-nums",
                    fontWeight: 500,
                  }}
                >
                  {bar.display ?? String(total)}
                </span>
              </div>
              <div style={{ display: "flex", gap: 2, height: 10, width: "100%" }}>
                {series.map((sName, sIdx) => {
                  const val = bar.values[sIdx];
                  if (!Number.isFinite(val) || val <= 0) return null;
                  const pct = (val / maxTotal) * 100;
                  const label = `${sName}: ${val}`;
                  return (
                    <div
                      key={`${sName}-${sIdx}`}
                      role="img"
                      aria-label={label}
                      data-spk-chart-label={label}
                      style={{
                        width: `${pct}%`,
                        minWidth: 4,
                        height: "100%",
                        background: seriesColor(theme, sIdx),
                        borderRadius: sIdx === 0 ? "3px 2px 2px 3px" : 2,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </ChartCard>
  );
}

function monotoneTangent(
  previous: number | undefined,
  current: number,
  next: number | undefined,
): number {
  if (previous === undefined) return (next ?? current) - current;
  if (next === undefined) return current - previous;

  const incoming = current - previous;
  const outgoing = next - current;
  if (incoming * outgoing <= 0) return 0;
  // For evenly spaced samples, the harmonic mean keeps each segment monotone.
  return (2 * incoming * outgoing) / (incoming + outgoing);
}

export function LineChart({
  points,
  ceiling,
  floor,
  unit,
  format,
  lines = [],
  secondary,
  labels,
  annotations = [],
  legend = true,
}: LineChartProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [wrapRef, width] = useContainerWidth(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!points || points.length === 0) return null;

  const allValues: number[] = [];
  for (const pt of points) if (Number.isFinite(pt.value)) allValues.push(pt.value);
  for (const s of lines) for (const v of s.values) if (Number.isFinite(v)) allValues.push(v);
  if (secondary) for (const v of secondary.values) if (Number.isFinite(v)) allValues.push(v);

  const dataMin = allValues.length ? Math.min(...allValues) : 0;
  const dataMax = allValues.length ? Math.max(...allValues) : 100;
  const yMax = Number.isFinite(ceiling) ? Math.max(ceiling, dataMax) : niceCeiling(dataMax);
  const rawFloor =
    floor !== undefined && Number.isFinite(floor) ? Math.min(floor, dataMin) : Math.min(0, dataMin);
  const yMin = rawFloor < yMax ? rawFloor : yMax - 1;
  const ySpan = Math.max(yMax - yMin, 1e-9);

  const yTicks = useMemo(() => {
    const mid = (yMin + yMax) / 2;
    const ticks = [yMin, mid, yMax];
    if (yMin < 0 && yMax > 0) ticks.push(0);
    return Array.from(new Set(ticks)).sort((a, b) => a - b);
  }, [yMin, yMax]);

  const maxTickChars = Math.max(...yTicks.map((t) => fmtTick(t, format, unit).length), 3);
  const leftGutter = Math.min(Math.max(40, maxTickChars * 7.5 + 12), width * 0.25);
  const rightPad = 14;
  const topPad = 18;
  const bottomPad = 28;
  const plotW = Math.max(80, width - leftGutter - rightPad);
  const plotH = 210;
  const totalH = topPad + plotH + bottomPad;

  const n = points.length;
  const xAt = (idx: number) =>
    n <= 1 ? leftGutter + plotW / 2 : leftGutter + (idx / (n - 1)) * plotW;
  const yAt = (v: number) => topPad + ((yMax - v) / ySpan) * plotH;

  const buildPath = (values: readonly number[]) => {
    const ys = values.map((value) => (Number.isFinite(value) ? yAt(value) : undefined));
    const commands: string[] = [];
    let previous: { x: number; y: number; tangent: number } | undefined;
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      if (y === undefined) {
        previous = undefined;
        continue;
      }

      const x = xAt(i);
      const tangent = monotoneTangent(ys[i - 1], y, ys[i + 1]);
      if (previous) {
        const dx = (x - previous.x) / 3;
        const startControl = `${previous.x + dx},${previous.y + previous.tangent / 3}`;
        const endControl = `${x - dx},${y - tangent / 3}`;
        commands.push(`C${startControl} ${endControl} ${x},${y}`);
      } else {
        commands.push(`M${x},${y}`);
      }
      previous = { x, y, tangent };
    }
    return commands.join(" ");
  };

  const mainVals = points.map((p) => p.value);
  const mainPath = buildPath(mainVals);
  const areaPath =
    mainVals.every(Number.isFinite) && lines.length === 0
      ? `${mainPath} L${xAt(n - 1)},${topPad + plotH} L${xAt(0)},${topPad + plotH} Z`
      : "";

  const legendNames: string[] = [];
  const legendComparison: number[] = [];
  if (labels?.[0]) legendNames.push(labels[0]);
  else if (lines.length > 0) legendNames.push("系列 1");
  lines.forEach((l) => {
    legendNames.push(l.label);
  });
  if (secondary?.label) {
    legendComparison.push(legendNames.length);
    legendNames.push(secondary.label);
  }
  const showLegend = legend && (legendNames.length > 1 || Boolean(labels?.[0]));

  const gradId = useMemo(() => `spk-area-${Math.random().toString(36).slice(2, 8)}`, []);

  return (
    <ChartCard>
      {showLegend ? <Legend names={legendNames} comparison={legendComparison} /> : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
      <div
        ref={wrapRef}
        style={{ position: "relative", width: "100%", userSelect: "none" }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = e.clientX - rect.left - leftGutter;
          const ratio = Math.max(0, Math.min(1, relX / Math.max(plotW, 1)));
          const idx = Math.round(ratio * (n - 1));
          setHoverIdx(idx);
        }}
      >
        <svg
          aria-hidden="true"
          width={width}
          height={totalH}
          style={{ display: "block", overflow: "visible" }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={theme.dataviz.categorical[0]}
                stopOpacity={theme.kind === "dark" ? 0.26 : 0.16}
              />
              <stop offset="100%" stopColor={theme.dataviz.categorical[0]} stopOpacity={0} />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines & Y ticks */}
          {yTicks.map((t, i) => {
            const y = yAt(t);
            return (
              <g key={i}>
                <line
                  x1={leftGutter}
                  x2={leftGutter + plotW}
                  y1={y}
                  y2={y}
                  stroke={t === 0 ? theme.border.default : theme.border.subtle}
                  strokeWidth={1}
                />
                <text
                  x={leftGutter - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill={theme.text.tertiary}
                  fontSize={11.5}
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {fmtTick(t, format, unit)}
                </text>
              </g>
            );
          })}

          {/* Soft area under single series */}
          {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}

          {/* Dashed secondary baseline */}
          {secondary ? (
            <path
              d={buildPath(secondary.values)}
              fill="none"
              stroke={theme.dataviz.other}
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          ) : null}

          {/* Additional series */}
          {lines.map((line, lIdx) => (
            <path
              key={`${line.label}-${lIdx}`}
              d={buildPath(line.values)}
              fill="none"
              stroke={seriesColor(theme, lIdx + 1)}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}

          {/* Main series */}
          <path
            d={mainPath}
            fill="none"
            stroke={theme.dataviz.categorical[0]}
            strokeWidth={2.25}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Annotations */}
          {annotations.map((ann, aIdx) => {
            let idx = 0;
            if (ann.at === "zero") {
              const found = mainVals.findIndex(
                (v, i) =>
                  i > 0 && ((mainVals[i - 1] < 0 && v >= 0) || (mainVals[i - 1] > 0 && v <= 0)),
              );
              idx = found >= 0 ? found : 0;
            } else {
              idx = Math.max(0, Math.min(n - 1, ann.at));
            }
            const seriesVals =
              ann.line && ann.line > 0 ? (lines[ann.line - 1]?.values ?? mainVals) : mainVals;
            const val = ann.value ?? seriesVals[Math.round(idx)];
            if (!Number.isFinite(val)) return null;
            const ax = xAt(idx);
            const ay = yAt(val);
            const anchorRight = ax > leftGutter + plotW * 0.65;
            const placeAbove = ay > topPad + plotH * 0.42;
            const ty = placeAbove
              ? Math.max(topPad + 12, ay - 24)
              : Math.min(topPad + plotH - 6, ay + 26);
            return (
              <g key={aIdx}>
                <circle
                  cx={ax}
                  cy={ay}
                  r={4}
                  fill={theme.bg.base}
                  stroke={seriesColor(theme, ann.line ?? 0)}
                  strokeWidth={2}
                />
                <line
                  x1={ax}
                  y1={placeAbove ? ay - 5 : ay + 5}
                  x2={ax}
                  y2={placeAbove ? ty + 5 : ty - 12}
                  stroke={theme.border.strong}
                  strokeWidth={1}
                />
                <text
                  x={anchorRight ? ax - 6 : ax + 6}
                  y={ty}
                  textAnchor={anchorRight ? "end" : "start"}
                  fill={theme.text.secondary}
                  stroke={theme.bg.base}
                  strokeWidth={4}
                  paintOrder="stroke"
                  fontSize={11.5}
                  fontWeight={500}
                >
                  {ann.label}
                </text>
              </g>
            );
          })}

          {/* Hover vertical hairline and dots */}
          {hoverIdx !== null ? (
            <g>
              <line
                x1={xAt(hoverIdx)}
                x2={xAt(hoverIdx)}
                y1={topPad}
                y2={topPad + plotH}
                stroke={theme.border.strong}
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              {Number.isFinite(mainVals[hoverIdx]) ? (
                <circle
                  cx={xAt(hoverIdx)}
                  cy={yAt(mainVals[hoverIdx])}
                  r={4.5}
                  fill={theme.dataviz.categorical[0]}
                  stroke={theme.bg.base}
                  strokeWidth={2}
                />
              ) : null}
              {lines.map((line, lIdx) => {
                const v = line.values[hoverIdx];
                if (!Number.isFinite(v)) return null;
                return (
                  <circle
                    key={lIdx}
                    cx={xAt(hoverIdx)}
                    cy={yAt(v)}
                    r={4}
                    fill={seriesColor(theme, lIdx + 1)}
                    stroke={theme.bg.base}
                    strokeWidth={2}
                  />
                );
              })}
            </g>
          ) : null}

          {/* X Axis Labels (collision-free thinning, always preserving first & last) */}
          {(() => {
            const minGapPx = 48;
            const lastX = xAt(n - 1);
            let prevDrawnX = -Infinity;
            return points.map((pt, i) => {
              if (!pt.label) return null;
              const x = xAt(i);
              const isFirst = i === 0;
              const isLast = i === n - 1;
              if (!isFirst && !isLast) {
                if (x - prevDrawnX < minGapPx || lastX - x < minGapPx) return null;
              }
              prevDrawnX = x;
              const anchor = isFirst ? "start" : isLast ? "end" : "middle";
              return (
                <text
                  key={i}
                  x={x}
                  y={totalH - 6}
                  textAnchor={anchor}
                  fill={hoverIdx === i ? theme.text.primary : theme.text.tertiary}
                  fontSize={11.5}
                >
                  {pt.label}
                </text>
              );
            });
          })()}
        </svg>

        {/* Interactive hover tooltip */}
        {hoverIdx !== null ? (
          <div
            className="spk-chart-tooltip"
            style={{
              top: 8,
              left:
                xAt(hoverIdx) > leftGutter + plotW * 0.58
                  ? Math.max(leftGutter, xAt(hoverIdx) - 185)
                  : Math.min(width - 170, xAt(hoverIdx) + 12),
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 4, color: theme.text.secondary }}>
              {points[hoverIdx]?.label || `点 #${hoverIdx + 1}`}
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 99,
                    background: theme.dataviz.categorical[0],
                  }}
                />
                <span>{labels?.[0] || "主系列"}</span>
              </span>
              <strong>{fmtTick(mainVals[hoverIdx], format, unit)}</strong>
            </div>
            {lines.map((l, idx) => (
              <div
                key={idx}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 99,
                      background: seriesColor(theme, idx + 1),
                    }}
                  />
                  <span>{l.label}</span>
                </span>
                <strong>{fmtTick(l.values[hoverIdx], format, unit)}</strong>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </ChartCard>
  );
}

export function ColumnSeries({
  labels,
  series,
  stacked = false,
  ceiling,
  unit,
  format,
  reference,
  legend = true,
}: ColumnSeriesProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [wrapRef, width] = useContainerWidth(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!labels.length || !series.length) return null;

  const maxData = stacked
    ? Math.max(
        ...labels.map((_, i) =>
          series.reduce(
            (sum, s) => sum + (Number.isFinite(s.values[i]) && s.values[i] > 0 ? s.values[i] : 0),
            0,
          ),
        ),
      )
    : Math.max(...series.flatMap((s) => s.values.filter(Number.isFinite)), 0);
  const yMax = Math.max(ceiling ?? niceCeiling(maxData), maxData, reference?.value ?? 0, 1e-9);

  const yTicks = [0, yMax / 2, yMax].map((value) => ({
    value,
    label: fmtTick(value, format, unit),
  }));
  const measure = (label: string) => measureChartText(label, theme.font.family, AXIS_FONT_SIZE);
  const leftGutter = Math.min(
    Math.max(44, Math.max(...yTicks.map((tick) => measure(tick.label))) + 12),
    width / 3,
  );
  const rightPad = reference
    ? Math.min(Math.max(64, measure(reference.label) + 10), width / 3)
    : Math.min(12, width / 6);
  const topPad = 14;
  const bottomPad = 26;
  const plotW = width - leftGutter - rightPad;
  const plotH = 180;
  const totalH = topPad + plotH + bottomPad;
  const slotW = plotW / labels.length;
  const yAt = (v: number) => topPad + ((yMax - v) / yMax) * plotH;

  return (
    <ChartCard>
      {legend ? <Legend names={series.map((s) => s.name)} /> : null}
      <div ref={wrapRef} style={{ position: "relative", width: "100%" }}>
        <svg
          aria-hidden="true"
          width={width}
          height={totalH}
          fontFamily={theme.font.family}
          style={{ display: "block" }}
        >
          {yTicks.map(({ value, label }, i) => {
            const available = leftGutter - 12;
            const compact =
              !format && measure(label) > available
                ? compactTick.format(value) + (unit ?? "")
                : label;
            return (
              <g key={i}>
                <line
                  x1={leftGutter}
                  x2={leftGutter + plotW}
                  y1={yAt(value)}
                  y2={yAt(value)}
                  stroke={value === 0 ? theme.border.default : theme.border.subtle}
                />
                <ColumnAxisLabel
                  label={label}
                  text={fitAxisLabel(compact, available, theme.font.family)}
                  x={leftGutter - 8}
                  y={yAt(value) + 4}
                  anchor="end"
                  fill={theme.text.tertiary}
                />
              </g>
            );
          })}

          {labels.map((lbl, gIdx) => {
            const gx = leftGutter + slotW * gIdx;
            const tickLabel = (
              <ColumnAxisLabel
                label={lbl}
                text={fitAxisLabel(lbl, slotW - 4, theme.font.family)}
                x={gx + slotW / 2}
                y={totalH - 6}
                anchor="middle"
                fill={hoverIdx === gIdx ? theme.text.primary : theme.text.tertiary}
              />
            );
            if (stacked) {
              const bw = Math.min(34, slotW, Math.max(8, slotW * 0.56));
              let acc = 0;
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                <g
                  key={gIdx}
                  onMouseEnter={() => setHoverIdx(gIdx)}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <rect
                    x={gx}
                    y={topPad}
                    width={slotW}
                    height={plotH + bottomPad}
                    fill="transparent"
                  />
                  {series.map((s, sIdx) => {
                    const v = s.values[gIdx];
                    if (!Number.isFinite(v) || v <= 0) return null;
                    const y1 = yAt(acc + v);
                    const y0 = yAt(acc);
                    acc += v;
                    return (
                      <rect
                        key={sIdx}
                        x={gx + (slotW - bw) / 2}
                        y={y1}
                        width={bw}
                        height={Math.max(1, y0 - y1)}
                        rx={sIdx === series.length - 1 ? 3 : 0}
                        fill={seriesColor(theme, sIdx)}
                        opacity={hoverIdx === null || hoverIdx === gIdx ? 1 : 0.45}
                      />
                    );
                  })}
                  {tickLabel}
                </g>
              );
            }

            const groupW = Math.min(slotW * 0.72, series.length * 24);
            const step = groupW / series.length;
            const bw = step - Math.min(3, step / 2);
            const startX = gx + (slotW - groupW) / 2;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
              <g
                key={gIdx}
                onMouseEnter={() => setHoverIdx(gIdx)}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <rect
                  x={gx}
                  y={topPad}
                  width={slotW}
                  height={plotH + bottomPad}
                  fill="transparent"
                />
                {series.map((s, sIdx) => {
                  const v = s.values[gIdx];
                  if (!Number.isFinite(v)) return null;
                  const h = (Math.max(0, v) / yMax) * plotH;
                  return (
                    <rect
                      key={sIdx}
                      x={startX + sIdx * step}
                      y={topPad + plotH - h}
                      width={bw}
                      height={Math.max(h, 1)}
                      rx={3}
                      fill={v < 0 ? theme.dataviz.negative : seriesColor(theme, sIdx)}
                      opacity={hoverIdx === null || hoverIdx === gIdx ? 1 : 0.45}
                    />
                  );
                })}
                {tickLabel}
              </g>
            );
          })}

          {reference ? (
            <g>
              <line
                x1={leftGutter}
                x2={leftGutter + plotW}
                y1={yAt(reference.value)}
                y2={yAt(reference.value)}
                stroke={theme.dataviz.other}
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
              <ColumnAxisLabel
                label={reference.label}
                text={fitAxisLabel(reference.label, rightPad - 10, theme.font.family)}
                x={leftGutter + plotW + 6}
                y={yAt(reference.value) + 4}
                fill={theme.text.secondary}
              />
            </g>
          ) : null}
        </svg>

        {hoverIdx !== null ? (
          <div
            className="spk-chart-tooltip"
            style={{
              top: 6,
              right: 8,
              maxWidth: "calc(100% - 16px)",
              whiteSpace: "normal",
              overflowWrap: "anywhere",
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 4, color: theme.text.secondary }}>
              {labels[hoverIdx]}
            </div>
            {series.map((s, idx) => (
              <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: seriesColor(theme, idx),
                    }}
                  />
                  <span>{s.name}</span>
                </span>
                <strong>{fmtTick(s.values[hoverIdx], format, unit)}</strong>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </ChartCard>
  );
}

export function Pie({ parts, total, label }: PieProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const valid = parts.filter((p) => Number.isFinite(p.value) && p.value > 0);
  if (valid.length === 0) return null;

  const sum = valid.reduce((acc, p) => acc + p.value, 0);
  let folded = valid;
  if (valid.length > 8) {
    const major = valid.filter((p) => p.value / sum >= 0.02);
    const minor = valid.filter((p) => p.value / sum < 0.02);
    if (minor.length > 1) {
      const minorSum = minor.reduce((acc, p) => acc + p.value, 0);
      folded = [...major, { label: `其他 (${minor.length})`, value: minorSum }];
    }
  }

  const size = 132;
  const r = 48;
  const strokeW = 18;
  const hoverStrokeW = strokeW + 3;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const centerText = total === true ? sum.toLocaleString("en-US") : total ? String(total) : null;
  // Leave room for the text's four corners, including when a segment thickens on hover.
  const safeRadius = r - hoverStrokeW / 2 - 3;
  const textHalfHeight = label ? 18 : 10;
  const centerWidth = 2 * Math.sqrt(safeRadius ** 2 - textHalfHeight ** 2);
  const fitsCenter =
    centerText !== null &&
    measureChartText(centerText, theme.font.family, 16, 600) <= centerWidth &&
    (!label || measureChartText(label, theme.font.family, 11) <= centerWidth);

  return (
    <ChartCard>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 24,
          flexWrap: "wrap",
        }}
      >
        <div style={{ width: size, maxWidth: "100%", flexShrink: 0, marginInline: "auto" }}>
          <svg
            aria-hidden="true"
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            fontFamily={theme.font.family}
            style={{ display: "block", width: "100%", height: "auto" }}
          >
            {folded.map((part, i) => {
              const frac = part.value / sum;
              const dash = Math.max(0, frac * circ - 2);
              const segOffset = offset;
              offset += frac * circ;
              const color = seriesColor(theme, i);
              const dimmed = hoverIdx !== null && hoverIdx !== i;
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                <circle
                  key={`${part.label}-${i}`}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke={color}
                  strokeWidth={hoverIdx === i ? hoverStrokeW : strokeW}
                  strokeDasharray={`${dash} ${circ}`}
                  strokeDashoffset={-segOffset}
                  transform={`rotate(-90 ${size / 2} ${size / 2})`}
                  opacity={dimmed ? 0.35 : 1}
                  style={{
                    transition: "opacity 140ms ease, stroke-width 140ms ease",
                    cursor: "pointer",
                  }}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                />
              );
            })}
            {fitsCenter ? (
              <g textAnchor="middle" pointerEvents="none">
                <text
                  x={size / 2}
                  y={size / 2 + (label ? -3 : 5)}
                  fontSize={16}
                  fontWeight={600}
                  fill={theme.text.primary}
                >
                  {centerText}
                </text>
                {label ? (
                  <text x={size / 2} y={size / 2 + 14} fontSize={11} fill={theme.text.tertiary}>
                    {label}
                  </text>
                ) : null}
              </g>
            ) : null}
          </svg>
          {centerText && !fitsCenter ? (
            <div className="spk-pie-summary">
              <strong>{centerText}</strong>
              {label ? <span>{label}</span> : null}
            </div>
          ) : null}
        </div>

        <div
          style={{
            flex: "1 1 160px",
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {folded.map((part, i) => {
            const pct = Math.round((part.value / sum) * 100);
            const disp = part.display ?? part.value.toLocaleString("en-US");
            const showPct = !disp.includes("%");
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
              <div
                key={`${part.label}-${i}`}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  fontSize: 13.5,
                  opacity: hoverIdx !== null && hoverIdx !== i ? 0.45 : 1,
                  transition: "opacity 140ms ease",
                  cursor: "default",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: 99,
                      background: seriesColor(theme, i),
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ overflowWrap: "anywhere" }}>{part.label}</span>
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    gap: 8,
                    maxWidth: "65%",
                    textAlign: "right",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  <span
                    style={{
                      minWidth: 0,
                      overflowWrap: "anywhere",
                      fontWeight: 500,
                      color: theme.text.primary,
                    }}
                  >
                    {disp}
                  </span>
                  {showPct ? (
                    <span style={{ color: theme.text.tertiary, minWidth: 32, textAlign: "right" }}>
                      {pct}%
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </ChartCard>
  );
}

export function Scatter({
  points,
  x: xAxis,
  y: yAxis,
  size: sizeMeasure,
  trend = false,
  legend = true,
}: ScatterProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [wrapRef, width] = useContainerWidth(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (valid.length === 0) return null;

  const seriesNames = Array.from(new Set(valid.map((p) => p.series).filter(Boolean) as string[]));
  const xs = valid.map((p) => p.x);
  const ys = valid.map((p) => p.y);
  const xMin = xAxis?.floor !== undefined ? Math.min(xAxis.floor, ...xs) : Math.min(0, ...xs);
  const xMax =
    xAxis?.ceiling !== undefined
      ? Math.max(xAxis.ceiling, ...xs)
      : niceCeiling(Math.max(...xs) * 1.1);
  const yMin = yAxis?.floor !== undefined ? Math.min(yAxis.floor, ...ys) : Math.min(0, ...ys);
  const yMax =
    yAxis?.ceiling !== undefined
      ? Math.max(yAxis.ceiling, ...ys)
      : niceCeiling(Math.max(...ys) * 1.1);
  const sizes = valid
    .map((p) => p.size)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const maxSize = sizes.length ? Math.max(...sizes) : 1;

  const leftGutter = 46;
  const rightPad = 18;
  const topPad = 16;
  const bottomPad = 34;
  const plotW = Math.max(80, width - leftGutter - rightPad);
  const plotH = 210;
  const totalH = topPad + plotH + bottomPad;

  const xAt = (v: number) => leftGutter + ((v - xMin) / Math.max(xMax - xMin, 1e-9)) * plotW;
  const yAt = (v: number) => topPad + ((yMax - v) / Math.max(yMax - yMin, 1e-9)) * plotH;

  // Least-squares trend line
  let trendCoords: [number, number, number, number] | null = null;
  if (trend && valid.length >= 2) {
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0;
    let den = 0;
    valid.forEach((p) => {
      num += (p.x - mx) * (p.y - my);
      den += (p.x - mx) ** 2;
    });
    if (den > 1e-9) {
      const slope = num / den;
      const intercept = my - slope * mx;
      const tx1 = Math.min(...xs);
      const tx2 = Math.max(...xs);
      trendCoords = [tx1, slope * tx1 + intercept, tx2, slope * tx2 + intercept];
    }
  }

  return (
    <ChartCard>
      {legend && seriesNames.length > 0 ? <Legend names={seriesNames} dots /> : null}
      <div ref={wrapRef} style={{ position: "relative", width: "100%" }}>
        <svg
          aria-hidden="true"
          width={width}
          height={totalH}
          style={{ display: "block", overflow: "visible" }}
        >
          {[yMin, (yMin + yMax) / 2, yMax].map((t, i) => (
            <g key={i}>
              <line
                x1={leftGutter}
                x2={leftGutter + plotW}
                y1={yAt(t)}
                y2={yAt(t)}
                stroke={theme.border.subtle}
              />
              <text
                x={leftGutter - 8}
                y={yAt(t) + 4}
                textAnchor="end"
                fill={theme.text.tertiary}
                fontSize={11.5}
              >
                {fmtTick(t, yAxis?.format, yAxis?.unit)}
              </text>
            </g>
          ))}
          {[xMin, (xMin + xMax) / 2, xMax].map((t, i) => (
            <text
              key={i}
              x={xAt(t)}
              y={topPad + plotH + 18}
              textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
              fill={theme.text.tertiary}
              fontSize={11.5}
            >
              {fmtTick(t, xAxis?.format, xAxis?.unit)}
            </text>
          ))}
          {trendCoords ? (
            <line
              x1={xAt(trendCoords[0])}
              y1={yAt(trendCoords[1])}
              x2={xAt(trendCoords[2])}
              y2={yAt(trendCoords[3])}
              stroke={theme.dataviz.other}
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          ) : null}
          {valid.map((p, i) => {
            const sIdx = p.series ? seriesNames.indexOf(p.series) : 0;
            const color = seriesColor(theme, Math.max(0, sIdx));
            const r = p.size ? 5 + Math.sqrt(Math.max(0, p.size) / maxSize) * 9 : 6;
            const isHover = hoverIdx === i;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
              <circle
                key={i}
                cx={xAt(p.x)}
                cy={yAt(p.y)}
                r={isHover ? r + 2 : r}
                fill={color}
                fillOpacity={0.78}
                stroke={isHover ? theme.text.primary : theme.bg.base}
                strokeWidth={1.5}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                style={{ cursor: "pointer" }}
              />
            );
          })}
        </svg>

        {hoverIdx !== null ? (
          <div className="spk-chart-tooltip" style={{ top: 8, right: 8 }}>
            {valid[hoverIdx].label ? (
              <div style={{ fontWeight: 600, marginBottom: 3 }}>{valid[hoverIdx].label}</div>
            ) : null}
            <div>
              {xAxis?.name || "x"}: {fmtTick(valid[hoverIdx].x, xAxis?.format, xAxis?.unit)}
            </div>
            <div>
              {yAxis?.name || "y"}: {fmtTick(valid[hoverIdx].y, yAxis?.format, yAxis?.unit)}
            </div>
            {valid[hoverIdx].size !== undefined ? (
              <div>
                {sizeMeasure?.name || "Size"}:{" "}
                {fmtTick(valid[hoverIdx].size!, sizeMeasure?.format, sizeMeasure?.unit)}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ChartCard>
  );
}

export function Heatmap({ rows, columns, values, max }: HeatmapProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!rows.length || !columns.length) return null;

  const flat = values.flat().filter((v) => Number.isFinite(v) && v > 0);
  const topVal = max ?? (flat.length ? Math.max(...flat) : 1);
  const ramp = theme.dataviz.sequential;

  const cellColor = (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v) || v <= 0) return theme.fill.secondary;
    const ratio = Math.min(1, v / Math.max(topVal, 1e-9));
    const idx = Math.min(ramp.length - 1, Math.floor(ratio * (ramp.length - 1)));
    return ramp[idx];
  };

  return (
    <ChartCard>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 6,
          marginBottom: 12,
          fontSize: 11.5,
          color: theme.text.tertiary,
        }}
      >
        <span>少</span>
        {ramp.map((c, i) => (
          <span key={i} style={{ width: 12, height: 12, borderRadius: 3, background: c }} />
        ))}
        <span>多</span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "separate", borderSpacing: 4, width: "100%" }}>
          <thead>
            <tr>
              <th style={{ width: 56 }} />
              {columns.map((col, i) => (
                <th
                  key={i}
                  style={{
                    fontSize: 12,
                    fontWeight: 400,
                    color: theme.text.tertiary,
                    paddingBottom: 4,
                  }}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                <td
                  style={{
                    fontSize: 12,
                    color: theme.text.secondary,
                    paddingRight: 8,
                    whiteSpace: "nowrap",
                  }}
                >
                  {row}
                </td>
                {columns.map((col, c) => {
                  const val = values[r]?.[c];
                  const label = `${row} · ${col}: ${val ?? 0}`;
                  return (
                    <td
                      key={c}
                      aria-label={label}
                      data-spk-chart-label={label}
                      style={{
                        height: 28,
                        minWidth: 28,
                        borderRadius: 6,
                        background: cellColor(val),
                        textAlign: "center",
                        fontSize: 11.5,
                        fontVariantNumeric: "tabular-nums",
                        color: val && val / topVal > 0.65 ? "#ffffff" : theme.text.secondary,
                      }}
                    >
                      {Number.isFinite(val) ? val : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartCard>
  );
}

export function CalendarHeatmap({
  days,
  from,
  to,
  max,
  note,
}: CalendarHeatmapProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const map = new Map<string, number>();
  for (const d of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) continue;
    const v = Number.isFinite(d.value) && d.value > 0 ? d.value : 0;
    map.set(d.date, (map.get(d.date) ?? 0) + v);
  }
  const sortedDates = Array.from(map.keys()).sort();
  const startStr = from || sortedDates[0];
  const endStr = to || sortedDates[sortedDates.length - 1];
  if (!startStr || !endStr) return null;

  const start = new Date(`${startStr}T00:00:00Z`);
  const end = new Date(`${endStr}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return null;

  const topVal = max ?? Math.max(...Array.from(map.values()), 1);
  const ramp = theme.dataviz.sequential;

  // Align to Monday
  const cur = new Date(start);
  const dow = (cur.getUTCDay() + 6) % 7;
  cur.setUTCDate(cur.getUTCDate() - dow);

  const weeks: Array<Array<{ date: string; value: number; inRange: boolean }>> = [];
  while (cur <= end) {
    const wk: Array<{ date: string; value: number; inRange: boolean }> = [];
    for (let d = 0; d < 7; d++) {
      const iso = cur.toISOString().slice(0, 10);
      wk.push({
        date: iso,
        value: map.get(iso) ?? 0,
        inRange: cur >= start && cur <= end,
      });
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    weeks.push(wk);
  }

  return (
    <ChartCard>
      <div style={{ overflowX: "auto" }}>
        <div style={{ display: "inline-flex", gap: 4, alignItems: "flex-start" }}>
          <div
            style={{
              display: "grid",
              gridTemplateRows: "repeat(7, 13px)",
              gap: 3,
              paddingRight: 4,
              fontSize: 10.5,
              color: theme.text.tertiary,
              lineHeight: "13px",
            }}
          >
            <span>一</span>
            <span />
            <span>三</span>
            <span />
            <span>五</span>
            <span />
            <span />
          </div>
          {weeks.map((wk, wIdx) => (
            <div
              key={wIdx}
              style={{ display: "grid", gridTemplateRows: "repeat(7, 13px)", gap: 3 }}
            >
              {wk.map((cell) => {
                const color = !cell.inRange
                  ? "transparent"
                  : cell.value <= 0
                    ? theme.fill.secondary
                    : ramp[
                        Math.min(
                          ramp.length - 1,
                          Math.max(1, Math.ceil((cell.value / topVal) * (ramp.length - 1))),
                        )
                      ];
                const label = cell.inRange ? `${cell.date}: ${cell.value}` : undefined;
                return (
                  // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
                  <span
                    key={cell.date}
                    role={cell.inRange ? "img" : undefined}
                    aria-label={label}
                    data-spk-chart-label={label}
                    style={{
                      width: 13,
                      height: 13,
                      borderRadius: 3,
                      background: color,
                      display: "block",
                    }}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginTop: 10,
          fontSize: 12,
          color: theme.text.tertiary,
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <span>{note || ""}</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span>少</span>
          <span
            style={{ width: 11, height: 11, borderRadius: 2.5, background: theme.fill.secondary }}
          />
          {ramp.slice(1).map((c, i) => (
            <span key={i} style={{ width: 11, height: 11, borderRadius: 2.5, background: c }} />
          ))}
          <span>多</span>
        </span>
      </div>
    </ChartCard>
  );
}
