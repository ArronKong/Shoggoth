import React from "react";
import { seriesColor, useGrokTheme } from "../theme";
import { ChartCard } from "./Charts";
import type {
  DAGLayoutEdge,
  DAGLayoutNode,
  DAGLayoutOptions,
  DAGLayoutRank,
  DAGLayoutResult,
  DiagramProps,
  Matrix2x2Props,
  SequenceMessage,
  SequenceProps,
  SvgArrowProps,
  VennProps,
} from "../types";

export function computeDAGLayout(options: DAGLayoutOptions): DAGLayoutResult {
  const {
    nodes,
    edges,
    direction = "vertical",
    nodeWidth = 160,
    nodeHeight = 40,
    rankGap = 64,
    nodeGap = 48,
    padding = 24,
  } = options;

  const ids = nodes.map((n) => n.id);
  const idSet = new Set(ids);
  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  ids.forEach((id) => {
    adj.set(id, []);
    indeg.set(id, 0);
  });

  // Detect back-edges with DFS
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const backEdges = new Set<string>();
  const validEdges = edges.filter((e) => idSet.has(e.from) && idSet.has(e.to));
  const rawAdj = new Map<string, string[]>();
  ids.forEach((id) => {
    rawAdj.set(id, []);
  });
  validEdges.forEach((e) => {
    rawAdj.get(e.from)!.push(e.to);
  });

  const dfs = (u: string) => {
    visiting.add(u);
    for (const v of rawAdj.get(u) ?? []) {
      if (visiting.has(v)) {
        backEdges.add(`${u}=>${v}`);
      } else if (!visited.has(v)) {
        dfs(v);
      }
    }
    visiting.delete(u);
    visited.add(u);
  };
  ids.forEach((id) => {
    if (!visited.has(id)) dfs(id);
  });

  const forwardEdges = validEdges.filter((e) => !backEdges.has(`${e.from}=>${e.to}`));
  forwardEdges.forEach((e) => {
    adj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  });

  // Topological longest-path rank assignment
  const rankMap = new Map<string, number>();
  ids.forEach((id) => {
    rankMap.set(id, 0);
  });
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const indegWork = new Map(indeg);
  while (queue.length > 0) {
    const u = queue.shift()!;
    const r = rankMap.get(u) ?? 0;
    for (const v of adj.get(u) ?? []) {
      rankMap.set(v, Math.max(rankMap.get(v) ?? 0, r + 1));
      const nextDeg = (indegWork.get(v) ?? 1) - 1;
      indegWork.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  const maxRank = Math.max(0, ...Array.from(rankMap.values()));
  const buckets: string[][] = Array.from({ length: maxRank + 1 }, () => []);
  ids.forEach((id) => {
    buckets[rankMap.get(id) ?? 0].push(id);
  });

  const maxPerRank = Math.max(1, ...buckets.map((b) => b.length));
  const layoutNodes: DAGLayoutNode[] = [];
  const nodePos = new Map<string, DAGLayoutNode>();
  const ranks: DAGLayoutRank[] = [];

  let totalW = padding * 2;
  let totalH = padding * 2;

  if (direction === "vertical") {
    const contentW = maxPerRank * nodeWidth + (maxPerRank - 1) * nodeGap;
    totalW = contentW + padding * 2;
    totalH = (maxRank + 1) * nodeHeight + maxRank * rankGap + padding * 2;

    buckets.forEach((b, r) => {
      const rowW = b.length * nodeWidth + Math.max(0, b.length - 1) * nodeGap;
      const startX = padding + (contentW - rowW) / 2;
      const y = padding + r * (nodeHeight + rankGap);
      b.forEach((id, order) => {
        const node: DAGLayoutNode = {
          id,
          x: startX + order * (nodeWidth + nodeGap),
          y,
          rank: r,
          order,
        };
        layoutNodes.push(node);
        nodePos.set(id, node);
      });
      ranks.push({ rank: r, x: startX, y, width: rowW, height: nodeHeight, nodeIds: [...b] });
    });
  } else {
    const contentH = maxPerRank * nodeHeight + (maxPerRank - 1) * nodeGap;
    totalW = (maxRank + 1) * nodeWidth + maxRank * rankGap + padding * 2;
    totalH = contentH + padding * 2;

    buckets.forEach((b, r) => {
      const colH = b.length * nodeHeight + Math.max(0, b.length - 1) * nodeGap;
      const startY = padding + (contentH - colH) / 2;
      const x = padding + r * (nodeWidth + rankGap);
      b.forEach((id, order) => {
        const node: DAGLayoutNode = {
          id,
          x,
          y: startY + order * (nodeHeight + nodeGap),
          rank: r,
          order,
        };
        layoutNodes.push(node);
        nodePos.set(id, node);
      });
      ranks.push({ rank: r, x, y: startY, width: nodeWidth, height: colH, nodeIds: [...b] });
    });
  }

  const layoutEdges: DAGLayoutEdge[] = validEdges.map((e) => {
    const src = nodePos.get(e.from)!;
    const dst = nodePos.get(e.to)!;
    const isBack = backEdges.has(`${e.from}=>${e.to}`);
    if (direction === "vertical") {
      return {
        from: e.from,
        to: e.to,
        sourceX: src.x + nodeWidth / 2,
        sourceY: src.y + nodeHeight,
        targetX: dst.x + nodeWidth / 2,
        targetY: dst.y,
        isBackEdge: isBack,
      };
    }
    return {
      from: e.from,
      to: e.to,
      sourceX: src.x + nodeWidth,
      sourceY: src.y + nodeHeight / 2,
      targetX: dst.x,
      targetY: dst.y + nodeHeight / 2,
      isBackEdge: isBack,
    };
  });

  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    ranks,
    direction,
    width: Math.max(totalW, 120),
    height: Math.max(totalH, 80),
  };
}

export function SvgArrow({
  from,
  to,
  bend = 0.25,
  color,
  strokeWidth = 2,
}: SvgArrowProps): React.JSX.Element {
  const theme = useGrokTheme();
  const stroke = color || theme.text.accent;
  const [x1, y1] = from;
  const [x2, y2] = to;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const mx = (x1 + x2) / 2 - (dy / len) * (len * bend * 0.45);
  const my = (y1 + y2) / 2 + (dx / len) * (len * bend * 0.45);

  // Tangent at end of quadratic curve (mx, my) -> (x2, y2)
  const angle = Math.atan2(y2 - my, x2 - mx);
  const headLen = Math.max(7, strokeWidth * 3.8);
  const hx1 = x2 - headLen * Math.cos(angle - Math.PI / 6);
  const hy1 = y2 - headLen * Math.sin(angle - Math.PI / 6);
  const hx2 = x2 - headLen * Math.cos(angle + Math.PI / 6);
  const hy2 = y2 - headLen * Math.sin(angle + Math.PI / 6);

  const path =
    Math.abs(bend) < 0.01
      ? `M ${x1} ${y1} L ${x2} ${y2}`
      : `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`;

  return (
    <g>
      <path d={path} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" />
      <path
        d={`M ${hx1} ${hy1} L ${x2} ${y2} L ${hx2} ${hy2}`}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}

export function Diagram({
  nodes,
  edges,
  direction = "vertical",
}: DiagramProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!nodes || nodes.length === 0) return null;

  const nodeW = 176;
  const nodeH = 56;
  const layout = computeDAGLayout({
    nodes: nodes.map((n) => ({ id: n.id })),
    edges: edges.map((e) => ({ from: e.from, to: e.to })),
    direction,
    nodeWidth: nodeW,
    nodeHeight: nodeH,
    rankGap: 58,
    nodeGap: 36,
    padding: 32,
  });

  const metaMap = new Map(nodes.map((n) => [n.id, n]));
  const edgeMeta = new Map(edges.map((e) => [`${e.from}=>${e.to}`, e]));

  return (
    <ChartCard>
      <div style={{ overflowX: "auto", display: "flex", justifyContent: "center" }}>
        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={{ display: "block", maxWidth: "100%", height: "auto" }}
        >
          {/* Edges */}
          {layout.edges.map((e, i) => {
            const spec = edgeMeta.get(`${e.from}=>${e.to}`);
            const dashed = spec?.dashed || e.isBackEdge;
            const mx = (e.sourceX + e.targetX) / 2;
            const my = (e.sourceY + e.targetY) / 2;
            const d =
              direction === "vertical"
                ? `M ${e.sourceX} ${e.sourceY + 4} C ${e.sourceX} ${my}, ${e.targetX} ${my}, ${e.targetX} ${e.targetY - 6}`
                : `M ${e.sourceX + 4} ${e.sourceY} C ${mx} ${e.sourceY}, ${mx} ${e.targetY}, ${e.targetX - 6} ${e.targetY}`;
            const tx = direction === "vertical" ? e.targetX : e.targetX - 6;
            const ty = direction === "vertical" ? e.targetY - 6 : e.targetY;
            const arrowHead =
              direction === "vertical"
                ? `M ${tx - 5} ${ty - 6} L ${tx} ${ty} L ${tx + 5} ${ty - 6}`
                : `M ${tx - 6} ${ty - 5} L ${tx} ${ty} L ${tx - 6} ${ty + 5}`;
            return (
              <g key={i}>
                <path
                  d={d}
                  fill="none"
                  stroke={theme.text.tertiary}
                  strokeWidth={1.5}
                  strokeDasharray={dashed ? "4 4" : undefined}
                />
                <path
                  d={arrowHead}
                  fill="none"
                  stroke={theme.text.tertiary}
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {spec?.label ? (
                  <g>
                    <rect
                      x={mx - 22}
                      y={my - 10}
                      width={44}
                      height={18}
                      rx={5}
                      fill={theme.bg.base}
                    />
                    <text
                      x={mx}
                      y={my + 3}
                      textAnchor="middle"
                      fill={theme.text.secondary}
                      fontSize={11.5}
                    >
                      {spec.label}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}

          {/* Nodes */}
          {layout.nodes.map((ln) => {
            const spec = metaMap.get(ln.id)!;
            const kind = spec.kind ?? "box";

            if (kind === "decision") {
              const cx = ln.x + nodeW / 2;
              const cy = ln.y + nodeH / 2;
              const rx = Math.min(
                nodeW / 2 + 12,
                Math.max(nodeW / 2 - 4, spec.label.length * 9.5 + 18),
              );
              const ry = nodeH / 2 + 6;
              return (
                <g key={ln.id}>
                  <polygon
                    points={`${cx},${cy - ry} ${cx + rx},${cy} ${cx},${cy + ry} ${cx - rx},${cy}`}
                    fill={theme.bg.subtle}
                    stroke={theme.border.strong}
                    strokeWidth={1.25}
                  />
                  <text
                    x={cx}
                    y={cy + 4}
                    textAnchor="middle"
                    fill={theme.text.primary}
                    fontSize={12.5}
                    fontWeight={500}
                  >
                    {spec.label}
                  </text>
                </g>
              );
            }

            if (kind === "terminal") {
              return (
                <g key={ln.id}>
                  <rect
                    x={ln.x + 14}
                    y={ln.y + 7}
                    width={nodeW - 28}
                    height={nodeH - 14}
                    rx={(nodeH - 14) / 2}
                    fill={theme.fill.secondary}
                    stroke={theme.border.default}
                    strokeWidth={1.25}
                  />
                  <text
                    x={ln.x + nodeW / 2}
                    y={ln.y + nodeH / 2 + 4}
                    textAnchor="middle"
                    fill={theme.text.primary}
                    fontSize={13}
                    fontWeight={600}
                  >
                    {spec.label}
                  </text>
                </g>
              );
            }

            if (kind === "person") {
              return (
                <g key={ln.id}>
                  <rect
                    x={ln.x}
                    y={ln.y}
                    width={nodeW}
                    height={nodeH}
                    rx={12}
                    fill={theme.bg.base}
                    stroke={theme.border.default}
                    strokeWidth={1.25}
                  />
                  <circle
                    cx={ln.x + 24}
                    cy={ln.y + nodeH / 2}
                    r={14}
                    fill={theme.dataviz.categorical[0]}
                  />
                  <text
                    x={ln.x + 24}
                    y={ln.y + nodeH / 2 + 4}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize={12}
                    fontWeight={600}
                  >
                    {spec.label.slice(-1)}
                  </text>
                  <text
                    x={ln.x + 46}
                    y={ln.y + (spec.detail ? 23 : 31)}
                    fill={theme.text.primary}
                    fontSize={13}
                    fontWeight={600}
                  >
                    {spec.label}
                  </text>
                  {spec.detail ? (
                    <text x={ln.x + 46} y={ln.y + 40} fill={theme.text.tertiary} fontSize={11}>
                      {spec.detail}
                    </text>
                  ) : null}
                </g>
              );
            }

            const leftAligned = Boolean(spec.detail || spec.series !== undefined);
            const stroke =
              spec.series === undefined ? theme.border.default : seriesColor(theme, spec.series);
            return (
              <g key={ln.id}>
                <rect
                  x={ln.x}
                  y={ln.y}
                  width={nodeW}
                  height={nodeH}
                  rx={10}
                  fill={theme.bg.base}
                  stroke={stroke}
                  strokeWidth={1.25}
                />
                <text
                  x={leftAligned ? ln.x + 14 : ln.x + nodeW / 2}
                  y={spec.detail ? ln.y + 23 : ln.y + nodeH / 2 + 4}
                  textAnchor={leftAligned ? "start" : "middle"}
                  fill={theme.text.primary}
                  fontSize={13}
                  fontWeight={500}
                >
                  {spec.label}
                </text>
                {spec.detail ? (
                  <text x={ln.x + 14} y={ln.y + 40} fill={theme.text.tertiary} fontSize={11.5}>
                    {spec.detail}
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

function isSequenceNote(
  row: SequenceProps["messages"][number],
): row is { note: string; over?: string } {
  return "note" in row;
}

export function Sequence({ actors, messages }: SequenceProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!actors || actors.length === 0) return null;

  const colW = 168;
  const padX = 24;
  const headerH = 54;
  const rowH = 50;
  const totalW = padX * 2 + actors.length * colW;
  const totalH = headerH + 20 + messages.length * rowH + 24;
  const actorX = new Map<string, number>();
  actors.forEach((a, i) => {
    actorX.set(a.id, padX + i * colW + colW / 2);
  });

  return (
    <ChartCard>
      <div style={{ overflowX: "auto", display: "flex", justifyContent: "center" }}>
        <svg
          aria-hidden="true"
          width={totalW}
          height={totalH}
          style={{ display: "block", maxWidth: "100%", height: "auto" }}
        >
          {/* Lifelines */}
          {actors.map((a) => {
            const cx = actorX.get(a.id)!;
            return (
              <g key={a.id}>
                <line
                  x1={cx}
                  x2={cx}
                  y1={headerH}
                  y2={totalH - 12}
                  stroke={theme.border.default}
                  strokeWidth={1.25}
                  strokeDasharray="4 4"
                />
                <rect
                  x={cx - 64}
                  y={6}
                  width={128}
                  height={44}
                  rx={10}
                  fill={theme.bg.subtle}
                  stroke={theme.border.default}
                />
                <text
                  x={cx}
                  y={a.detail ? 25 : 32}
                  textAnchor="middle"
                  fill={theme.text.primary}
                  fontSize={13}
                  fontWeight={600}
                >
                  {a.label}
                </text>
                {a.detail ? (
                  <text x={cx} y={41} textAnchor="middle" fill={theme.text.tertiary} fontSize={11}>
                    {a.detail}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Messages & Notes */}
          {messages.map((row, idx) => {
            const y = headerH + 34 + idx * rowH;
            if (isSequenceNote(row)) {
              const cx = row.over && actorX.has(row.over) ? actorX.get(row.over)! : totalW / 2;
              const bw = row.over ? 154 : totalW - padX * 2 - 40;
              return (
                <g key={idx}>
                  <rect
                    x={cx - bw / 2}
                    y={y - 16}
                    width={bw}
                    height={28}
                    rx={7}
                    fill={theme.fill.secondary}
                  />
                  <text
                    x={cx}
                    y={y + 2}
                    textAnchor="middle"
                    fill={theme.text.secondary}
                    fontSize={12}
                  >
                    {row.note}
                  </text>
                </g>
              );
            }

            const msg = row as SequenceMessage;
            const x1 = actorX.get(msg.from);
            const x2 = actorX.get(msg.to);
            if (x1 === undefined || x2 === undefined) return null;
            const color = msg.reply ? theme.dataviz.other : theme.dataviz.categorical[0];

            if (msg.from === msg.to) {
              const loopW = 36;
              const loopH = 22;
              return (
                <g key={idx}>
                  <path
                    d={`M ${x1} ${y - 10} H ${x1 + loopW} V ${y + loopH - 10} H ${x1 + 6}`}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.6}
                  />
                  <path
                    d={`M ${x1 + 11} ${y + loopH - 15} L ${x1 + 5} ${y + loopH - 10} L ${x1 + 11} ${y + loopH - 5}`}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {msg.label ? (
                    <text x={x1 + loopW + 8} y={y + 4} fill={theme.text.secondary} fontSize={12}>
                      {msg.label}
                    </text>
                  ) : null}
                </g>
              );
            }

            const dir = x2 > x1 ? 1 : -1;
            const endX = x2 - dir * 5;
            return (
              <g key={idx}>
                <line
                  x1={x1}
                  x2={endX}
                  y1={y}
                  y2={y}
                  stroke={color}
                  strokeWidth={1.75}
                  strokeDasharray={msg.reply ? "5 4" : undefined}
                />
                <path
                  d={`M ${endX - dir * 7} ${y - 5} L ${endX} ${y} L ${endX - dir * 7} ${y + 5}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {msg.label ? (
                  <text
                    x={(x1 + x2) / 2}
                    y={y - 8}
                    textAnchor="middle"
                    fill={theme.text.secondary}
                    fontSize={12}
                  >
                    {msg.label}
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

export function Matrix2x2({ axes, quadrants, points }: Matrix2x2Props): React.JSX.Element {
  const theme = useGrokTheme();
  const w = 360;
  const h = 260;
  const padL = axes.y ? 34 : 16;
  const padB = 30;
  const padT = 16;
  const padR = 16;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const clamp01 = (v: number) => Math.max(0.03, Math.min(0.97, Number.isFinite(v) ? v : 0.5));

  return (
    <ChartCard>
      <svg
        aria-hidden="true"
        width="100%"
        viewBox={`0 0 ${w} ${h}`}
        fontSize={9}
        style={{ display: "block" }}
      >
        <rect
          x={padL}
          y={padT}
          width={pw}
          height={ph}
          rx={10}
          fill={theme.bg.subtle}
          stroke={theme.border.weak}
        />
        <line
          x1={padL + pw / 2}
          x2={padL + pw / 2}
          y1={padT}
          y2={padT + ph}
          stroke={theme.border.default}
          strokeDasharray="4 4"
        />
        <line
          x1={padL}
          x2={padL + pw}
          y1={padT + ph / 2}
          y2={padT + ph / 2}
          stroke={theme.border.default}
          strokeDasharray="4 4"
        />

        {quadrants ? (
          <>
            <text x={padL + 10} y={padT + 18} fill={theme.text.tertiary}>
              {quadrants[0]}
            </text>
            <text x={padL + pw - 10} y={padT + 18} textAnchor="end" fill={theme.text.tertiary}>
              {quadrants[1]}
            </text>
            <text x={padL + 10} y={padT + ph - 10} fill={theme.text.tertiary}>
              {quadrants[2]}
            </text>
            <text x={padL + pw - 10} y={padT + ph - 10} textAnchor="end" fill={theme.text.tertiary}>
              {quadrants[3]}
            </text>
          </>
        ) : null}

        {points.map((pt, i) => {
          const cx = padL + clamp01(pt.x) * pw;
          const cy = padT + (1 - clamp01(pt.y)) * ph;
          const labelLeft = pt.x > 0.72;
          return (
            <g key={i}>
              <circle
                cx={cx}
                cy={cy}
                r={4.5}
                fill={theme.dataviz.categorical[0]}
                stroke={theme.bg.base}
                strokeWidth={1.5}
              />
              <text
                x={labelLeft ? cx - 9 : cx + 9}
                y={cy + 4}
                textAnchor={labelLeft ? "end" : "start"}
                fill={theme.text.primary}
                fontSize={9.5}
                fontWeight={500}
              >
                {pt.label}
              </text>
            </g>
          );
        })}

        {/* X Axis labels */}
        <text x={padL} y={h - 8} fill={theme.text.tertiary}>
          {axes.x[0]}
        </text>
        <text x={padL + pw} y={h - 8} textAnchor="end" fill={theme.text.tertiary}>
          {axes.x[1]} →
        </text>

        {/* Y Axis labels */}
        {axes.y ? (
          <>
            <text
              x={12}
              y={padT + ph}
              fill={theme.text.tertiary}
              transform={`rotate(-90 12 ${padT + ph})`}
            >
              {axes.y[0]}
            </text>
            <text
              x={12}
              y={padT}
              textAnchor="end"
              fill={theme.text.tertiary}
              transform={`rotate(-90 12 ${padT})`}
            >
              {axes.y[1]} →
            </text>
          </>
        ) : null}
      </svg>
    </ChartCard>
  );
}

export function Venn({ sets, overlap }: VennProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const visible = sets.slice(0, 3);
  if (visible.length === 0) return null;

  const w = 360;
  const h = 250;
  const centers: Array<[number, number]> =
    visible.length === 1
      ? [[180, 125]]
      : visible.length === 2
        ? [
            [138, 125],
            [222, 125],
          ]
        : [
            [142, 102],
            [218, 102],
            [180, 158],
          ];
  const r = visible.length === 3 ? 68 : 74;

  const labelPos: Array<{ x: number; y: number; anchor: "start" | "middle" | "end" }> =
    visible.length === 1
      ? [{ x: 180, y: 125, anchor: "middle" }]
      : visible.length === 2
        ? [
            { x: 96, y: 118, anchor: "middle" },
            { x: 264, y: 118, anchor: "middle" },
          ]
        : [
            { x: 102, y: 74, anchor: "middle" },
            { x: 258, y: 74, anchor: "middle" },
            { x: 180, y: 206, anchor: "middle" },
          ];

  return (
    <ChartCard>
      <svg
        aria-hidden="true"
        width="100%"
        viewBox={`0 0 ${w} ${h}`}
        fontSize={9}
        style={{ display: "block" }}
      >
        {visible.map((s, i) => {
          const [cx, cy] = centers[i];
          const color = seriesColor(theme, i);
          return (
            <circle
              key={i}
              cx={cx}
              cy={cy}
              r={r}
              fill={color}
              fillOpacity={theme.kind === "dark" ? 0.22 : 0.14}
              stroke={color}
              strokeWidth={1.25}
            />
          );
        })}

        {visible.map((s, i) => {
          const pos = labelPos[i];
          return (
            <g key={i}>
              <text
                x={pos.x}
                y={pos.y}
                textAnchor={pos.anchor}
                fill={theme.text.primary}
                fontSize={9.5}
                fontWeight={600}
              >
                {s.label}
              </text>
              {s.count !== undefined ? (
                <text x={pos.x} y={pos.y + 15} textAnchor={pos.anchor} fill={theme.text.secondary}>
                  {typeof s.count === "number" ? s.count.toLocaleString("en-US") : s.count}
                </text>
              ) : null}
            </g>
          );
        })}

        {overlap !== undefined && visible.length >= 2 ? (
          <text
            x={180}
            y={visible.length === 3 ? 127 : 129}
            textAnchor="middle"
            fill={theme.text.primary}
            fontWeight={600}
          >
            {typeof overlap === "number" ? overlap.toLocaleString("en-US") : overlap}
          </text>
        ) : null}
      </svg>
    </ChartCard>
  );
}
