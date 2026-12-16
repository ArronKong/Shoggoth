import { useContext, useRef, useState, type PointerEvent } from "react";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle } from "@base-ui/react/toggle";
import { Icon } from "./icons";
import { clamp, mix, smooth, type Point } from "./ink";
import { Motion, Spring, useSurface } from "./motion";
import { useTranslation } from "react-i18next";
import s from "./LiquidControls.module.css";

const states = ["idle", "thinking", "collab", "done"] as const;
const dust = [
  [51, 107, 7],
  [79, 64, 3.6],
  [319, 47, 6],
  [362, 188, 8.5],
  [347, 233, 3.5],
  [110, 287, 5.1],
  [46, 207, 2.4],
];
const W = 400,
  H = 324;
const logo = (i: number): Point => ({
  x: 200 + (i % 2 ? 1 : -1) * 67.18,
  y: 162 + (i > 1 ? 1 : -1) * 67.18,
  r: 44.41,
});
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function position(mode: number, i: number, time: number) {
  const p = logo(i),
    phase = time * 1.42 + i * 1.2;
  if (mode === 0)
    return {
      x: p.x + Math.sin(phase) * 1.85,
      y: p.y + Math.cos(phase) * 2.85,
      r: p.r + 0.48 * Math.sin(phase),
    };
  if (mode === 1) {
    const a = ([0, 1, 3, 2][i] * Math.PI) / 2 + time * 1.65;
    const d = 56 + Math.sin(time * 3.3 + i * Math.PI) * 19;
    return {
      x: 200 + Math.cos(a) * d,
      y: 162 + Math.sin(a) * d,
      r: 32 + Math.sin(time * 3.3 + i * 1.37) * 6,
    };
  }
  if (mode === 2) {
    if (i === 2) return { x: 200, y: 162, r: 27 + Math.sin(time * 3) * 2 };
    const a = [-2.76, -0.69, 0, 1.42][i] + 0.18 * Math.sin(time * 1.2);
    return { x: 200 + Math.cos(a) * 103, y: 162 + Math.sin(a) * 103, r: 31 + Math.sin(phase) * 4 };
  }
  return [
    { x: 108, y: 157, r: 21 },
    { x: 286, y: 91, r: 22 },
    { x: 171, y: 222, r: 23 },
    { x: 171, y: 222, r: 20 },
  ][i];
}

export function AgentOrb({
  mode,
  onMode,
  demo,
}: {
  mode: number;
  demo: boolean;
  onMode: (m: number) => void;
}) {
  const { t } = useTranslation();
  const options = useContext(Motion);
  const movement = useRef(
    Array.from({ length: 4 }, (_, i) => {
      const p = logo(i);
      return { x: new Spring(p.x), y: new Spring(p.y), r: new Spring(p.r), p };
    }),
  );
  const drag = useRef<{
    id: number;
    index: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
  }>();
  const pull = useRef({ x: 200, y: 162, power: new Spring(0), over: false, wake: 0 });
  const morph = useRef({ mode, start: -10, from: mode });
  const [held, setHeld] = useState(false);
  const entry = useRef({ start: -10, demo: false });
  const canvas = useSurface(W, H, (ink, { t, dt, snap }) => {
    const a = drag.current,
      m = morph.current,
      hover = pull.current;
    ink.margin = 42;
    if (demo && !entry.current.demo) entry.current.start = t;
    entry.current.demo = demo;
    const opening = t - entry.current.start;
    const stretch =
      !snap && demo && !a && mode === 0
        ? smooth(0.04, 0.51, opening) * smooth(1.14, 0.54, opening)
        : 0;
    if (m.mode !== mode) {
      m.start = t;
      m.from = m.mode;
      m.mode = mode;
    }
    const age = snap ? 2 : t - m.start,
      u = smooth(0, 0.43, age);
    const influence = hover.power.step(hover.over && !a ? 1 : 0, dt, 14);
    hover.wake *= Math.exp(-6 * dt);
    const points = movement.current.map(({ x, y, r }, i) => {
      const base = position(mode, i, t);
      if (i === 1 || i === 2) {
        base.x += stretch * (i === 1 ? 38 : -38);
        base.y += stretch * (i === 1 ? -30 : 30);
        base.r -= stretch * 6;
      }
      const vx = hover.x - base.x,
        vy = hover.y - base.y;
      const attraction = influence * 0.125 * Math.exp(-(vx * vx + vy * vy) / 10500);
      const held = a?.index === i;
      const tx = held ? a.x : base.x + vx * attraction;
      const ty = held ? a.y : base.y + vy * attraction;
      const size = r.step(base.r * (held ? 0.94 : 1), dt, 16);
      const k = held ? 69 : mode === 1 ? 19 : 15;
      const px = clamp(x.step(tx, dt, k), size + 5, W - size - 5);
      const py = clamp(y.step(ty, dt, k), size + 5, H - size - 5);
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      return (movement.current[i].p = { x: px, y: py, r: size });
    });
    const [l, r, b, d] = points;
    const gap = dist(r, b),
      breath = Math.sin(t * 2.1);
    ink.shift = 0.068 * Math.sin(t * 0.94) + influence * (hover.x - 200) * 0.001;
    ink.ripple = 0.035 * Math.cos(t * 1.44) + hover.wake * 0.09 * Math.sin(44 * t);
    // The logo always joins the lower-left and upper-right lobes. Stretching
    // beyond their capillary reach breaks that neck and leaves two free drops.
    const rest = mode === 0 ? 1 : m.from === 0 ? 1 - u : 0;
    if (rest > 0) {
      const split = Math.max(1 - rest, smooth(216, 272, gap));
      ink.bond(
        b,
        r,
        0.24024 * clamp(190 / Math.max(gap, 1), 0.6, 1.16),
        split,
        0.054 * breath + 0.18 * hover.wake,
      );
    }
    const join = (x: Point, y: Point, width: number) => {
      const k = width * clamp(192 / Math.max(192, dist(x, y)), 0.5, 1);
      if (k > 0.1) ink.rod(x.x, x.y, y.x, y.y, k, k, k * 1.1);
    };
    if (mode === 1 || (m.from === 1 && u < 1)) {
      const k = (mode === 1 ? u : 1 - u) * 10;
      for (const [x, y] of [
        [l, r],
        [r, d],
        [d, b],
        [b, l],
      ])
        join(x, y, k * smooth(113, 71, dist(x, y)));
    }
    const network = mode === 2 ? u : m.from === 2 ? 1 - u : 0;
    if (network > 0) {
      const nodes = [l, r, d];
      nodes.forEach((x, i) => {
        join(b, x, network * (7 + 1.6 * Math.cos(t * 3 - i)));
      });
    }
    const done = mode === 3 ? u : m.from === 3 ? 1 - u : 0;
    if (done > 0) {
      join(l, b, done * 20);
      join(b, r, done * 20);
      if (a?.index === 3) join(b, d, done * 8);
    }
    for (const [i, point] of points.entries()) {
      if (rest > 0 && (i === 1 || i === 2)) continue;
      const { x, y, r } = point;
      ink.ball(x, y, r, r * (mode === 3 ? 0.55 : 0.86));
    }
    ink.margin = 0;
    for (const [i, [x, y, r]] of dust.entries()) {
      const phase = t * 0.78 + i * 4.7;
      const swell = 1 + 0.22 * Math.sin(phase * 1.6) * Math.exp(-age * 3);
      const dx = 200 + (x - 200) * swell + 6 * Math.sin(phase);
      const dy = 162 + (y - 162) * swell + 7 * Math.cos(phase * 1.3);
      const pull = 1 - smooth(35, 118, Math.hypot(dx - hover.x, dy - hover.y));
      ink.ball(
        mix(dx, hover.x, 0.32 * influence * pull),
        mix(dy, hover.y, 0.32 * influence * pull),
        r * (1 - 0.45 * done),
        r * 1.3,
      );
    }
  });
  function local(e: PointerEvent<HTMLButtonElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const scale = Math.min(box.width / W, box.height / H);
    return {
      x: (e.clientX - box.left - box.width / 2) / scale + W / 2,
      y: (e.clientY - box.top - box.height / 2) / scale + H / 2,
    };
  }
  function down(e: PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    const { x, y } = local(e),
      pts = movement.current.map((v) => v.p);
    const index = pts.reduce(
      (best, p, i) =>
        Math.hypot(x - p.x, y - p.y) < Math.hypot(x - pts[best].x, y - pts[best].y) ? i : best,
      0,
    );
    const p = pts[index];
    drag.current = { id: e.pointerId, index, x: p.x, y: p.y, dx: p.x - x, dy: p.y - y };
    e.currentTarget.setPointerCapture(e.pointerId);
    setHeld(true);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary) return;
    const { x, y } = local(e),
      a = drag.current;
    Object.assign(pull.current, { x, y, over: e.pointerType === "mouse" && !options.still });
    if (a && e.pointerId === a.id) {
      a.x = x + a.dx;
      a.y = y + a.dy;
      if (options.still) redraw((n) => n + 1);
    }
  }
  const [, redraw] = useState(0);
  function up(e: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = undefined;
    setHeld(false);
    pull.current.wake = 1;
    pull.current.over = false;
  }
  return (
    <div className={s.agent}>
      <button
        type="button"
        className={s.orb}
        aria-label={t("liquidUI.moveAgent")}
        data-held={held}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onLostPointerCapture={up}
        onPointerCancel={up}
        onPointerLeave={() => {
          pull.current.over = false;
        }}
        onClick={(e) => {
          if (e.detail === 0) onMode((mode + 1) % states.length);
        }}
      >
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
        <canvas ref={canvas} aria-hidden="true" />
      </button>
      <div className={s.modes}>
        <div className={s.drag}>
          <Icon name="drag" size={14} />
          {t(held ? "liquidUI.drop" : "liquidUI.drag")}
        </div>
        <ToggleGroup
          aria-label={t("liquidUI.agent")}
          className={s.picker}
          value={[String(mode)]}
          onValueChange={(v) => {
            if (v.length) onMode(+v[0]);
          }}
        >
          {states.map((label, i) => (
            <Toggle key={label} value={String(i)}>
              {t(`liquidUI.${label}`)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}
