import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { Ink } from "./ink";

export const Motion = createContext({ flat: false, speed: 1, still: false, enlarged: false });
export class Spring {
  v = 0;
  constructor(public x: number) {}
  // Exact critically damped solution. Changing the target preserves velocity.
  step(goal: number, dt: number, k = 23) {
    if (dt === Infinity || (Math.abs(this.x - goal) < 0.0001 && Math.abs(this.v) < 0.001)) {
      this.x = goal;
      this.v = 0;
      return goal;
    }
    const d = this.x - goal,
      c = this.v + k * d,
      decay = Math.exp(-k * dt);
    this.v = (this.v - k * c * dt) * decay;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    return (this.x = goal + (d + c * dt) * decay);
  }
}

type Frame = { t: number; dt: number; snap: boolean; changed: boolean };
type Draw = (ink: Ink, frame: Frame) => void | false;
export function useSurface(width: number, height: number, draw: Draw, timed = false) {
  const node = useRef<HTMLCanvasElement>(null);
  const options = useContext(Motion);
  const current = useRef({ draw, options });
  const wake = useRef<() => void>();
  useLayoutEffect(() => {
    current.current = { draw, options };
    wake.current?.();
  });
  useLayoutEffect(() => {
    const canvas = node.current!;
    const ink = new Ink(
      canvas,
      width,
      height,
      options.enlarged ? 3 : Math.min(2, Math.max(1, (canvas.clientWidth * 2) / width)),
    );
    let raf = 0,
      visible = true,
      t = 0,
      last = 0,
      seen: typeof current.current | undefined;
    function render(now: number) {
      raf = 0;
      const config = current.current,
        { speed, still, flat } = config.options;
      const changed = seen !== config;
      const dt = (last ? Math.min(0.065, (now - last) * 0.001) : 1 / 60) * speed;
      last = now;
      if (!still || timed) t += dt;
      ink.clear(flat);
      const snap = still;
      const active = config.draw(ink, { t, dt: snap ? Infinity : dt, snap, changed }) !== false;
      if (active) ink.paint();
      seen = config;
      if (visible && active && (!still || timed)) raf = requestAnimationFrame(render);
      else last = 0;
    }
    wake.current = () => {
      if (visible && !raf) raf = requestAnimationFrame(render);
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      cancelAnimationFrame(raf);
      last = 0;
      if (visible) raf = requestAnimationFrame(render);
    });
    observer.observe(canvas);
    render(performance.now());
    return () => {
      visible = false;
      wake.current = undefined;
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [width, height, options.enlarged, timed]);
  return node;
}
