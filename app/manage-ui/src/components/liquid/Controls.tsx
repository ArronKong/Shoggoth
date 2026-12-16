import { useRef, useState, type PointerEvent } from "react";
import { Switch } from "@base-ui/react/switch";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle } from "@base-ui/react/toggle";
import { Slider } from "@base-ui/react/slider";
import { Spring, useSurface } from "./motion";
import { clamp, mix, smooth } from "./ink";
import { Icon } from "./icons";
import { useTranslation } from "react-i18next";
import s from "./LiquidControls.module.css";

type Control<T> = { value: T; onChange: (value: T) => void };

export function LiquidSwitch({ value, onChange }: Control<boolean>) {
  const { t } = useTranslation();
  const drag = useRef<{ id: number; start: number; travel: number }>();
  const skipClick = useRef(false);
  const [fraction, setFraction] = useState<number>();
  const main = useRef(new Spring(+value)),
    tail = useRef(new Spring(+value));
  const slider = useSurface(76, 40, (ink, { dt, changed }) => {
    const goal = fraction ?? +value;
    if (!changed && main.current.x === goal && tail.current.x === goal) return false;
    const lead = main.current.step(goal, dt, fraction === undefined ? 41 : 85);
    const lag = tail.current.step(goal, dt, 10.5);
    const q = Math.abs(lead - lag);
    const a = 20 + 36 * lead,
      b = 20 + 36 * lag;
    ink.shift = 0.24 * (lead - lag);
    const ar = 16 - 4 * q,
      br = 16 - 14.5 * q;
    if (q > 0.43) ink.bond({ x: a, y: 20, r: ar }, { x: b, y: 20, r: br }, 0.48);
    else {
      ink.ball(b, 20, br, 5);
      ink.ball(a, 20, ar, 11);
    }
  });
  function start(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    skipClick.current = false;
    drag.current = { id: e.pointerId, start: e.clientX, travel: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLElement>) {
    const a = drag.current;
    if (!a || a.id !== e.pointerId) return;
    const dx = e.clientX - a.start;
    if (Math.abs(dx) < 3 && !skipClick.current) return;
    skipClick.current = true;
    a.travel = clamp(+value + (dx * 76) / (36 * e.currentTarget.getBoundingClientRect().width));
    setFraction(a.travel);
  }
  function stop(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== e.pointerId) return;
    if (skipClick.current && e.type === "pointerup") onChange(drag.current.travel >= 0.5);
    drag.current = undefined;
    setFraction(undefined);
  }
  return (
    <Switch.Root
      aria-label={t("componentsGallery.gooeySwitchLabel")}
      className={s.toggle}
      checked={value}
      onCheckedChange={onChange}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onClickCapture={(e) => {
        if (e.detail !== 0 && skipClick.current) {
          e.preventDefault();
          e.stopPropagation();
          skipClick.current = false;
        }
      }}
    >
      <span className={s.track}>
        <span className={s.on} style={{ opacity: fraction ?? +value }} />
        <i style={{ opacity: fraction ?? +value }} />
        <b style={{ opacity: 1 - (fraction ?? +value) }} />
      </span>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas ref={slider} aria-hidden="true" />
    </Switch.Root>
  );
}

const labels = ["chat", "tasks", "files"] as const;
export function LiquidTabs({ value, onChange, widths }: Control<number> & { widths: number[] }) {
  const { t } = useTranslation();
  const head = useRef(new Spring(value)),
    trail = useRef(new Spring(value));
  const drag = useRef<{ id: number; start: number; scale: number; origin: number; next: number }>();
  const skipClick = useRef(false);
  const [position, setPosition] = useState<number>();
  const width = widths.reduce((total, w) => total + w, 18);
  // Interpolate the actual centres rather than stretching a fixed-size texture.
  function metric(position: number) {
    const index = Math.floor(position);
    const w = widths[index],
      next = widths[index + 1] ?? w;
    const left = widths.slice(0, index).reduce((total, v) => total + v, 9);
    return {
      x: left + w / 2 + ((position - index) * (w + next)) / 2,
      w: mix(w, next, position - index),
    };
  }
  const ref = useSurface(width, 48, (ink, { dt, changed }) => {
    const goal = position ?? value;
    if (!changed && head.current.x === goal && trail.current.x === goal) return false;
    const front = head.current.step(goal, dt, position === undefined ? 28 : 80);
    const rear = trail.current.step(goal, dt, position === undefined ? 15 : 34);
    ink.shift = (front - rear) * 0.2;
    const a = metric(front),
      b = metric(rear);
    ink.pill(a.x, b.x, 24, (a.w + b.w) / 4 - 16, 16);
  });
  function start(e: PointerEvent<HTMLDivElement>) {
    const button = (e.target as HTMLElement).closest("button");
    if (!button || e.button !== 0 || !e.isPrimary || drag.current) return;
    skipClick.current = false;
    const box = button.getBoundingClientRect();
    const origin = Array.from(button.parentElement!.children).indexOf(button);
    drag.current = {
      id: e.pointerId,
      start: e.clientX,
      scale: widths[origin] / box.width,
      origin,
      next: origin,
    };
    button.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const p = drag.current;
    if (p?.id !== e.pointerId) return;
    const dx = e.clientX - p.start;
    if (!skipClick.current && Math.abs(dx) < 4) return;
    skipClick.current = true;
    const x = metric(p.origin).x + dx * p.scale;
    const i = x <= metric(1).x ? 0 : 1;
    const from = metric(i).x;
    p.next = i + clamp((x - from) / (metric(i + 1).x - from));
    setPosition(p.next);
  }
  function stop(e: PointerEvent<HTMLDivElement>) {
    const p = drag.current;
    if (p?.id !== e.pointerId) return;
    drag.current = undefined;
    setPosition(undefined);
    if (skipClick.current && e.type === "pointerup") {
      const next = Math.round(p.next);
      onChange(next);
      e.currentTarget.querySelectorAll("button")[next]?.focus({ preventScroll: true });
    }
  }
  return (
    <div
      className={s.tabs}
      data-dragging={position !== undefined}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onClickCapture={(e) => {
        if (skipClick.current && e.detail !== 0) {
          e.preventDefault();
          e.stopPropagation();
          skipClick.current = false;
        }
      }}
    >
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas ref={ref} aria-hidden="true" />
      <ToggleGroup
        aria-label={t("liquidUI.workspace")}
        value={[String(value)]}
        onValueChange={(v) => {
          if (v.length) onChange(+v[0]);
        }}
      >
        {labels.map((label, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
          <Toggle key={i} style={{ width: widths[i] }} value={String(i)}>
            {t(`liquidUI.${label}`)}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}

export function LiquidSlider({ value, onChange }: Control<number>) {
  const { t } = useTranslation();
  const [down, setDown] = useState(false),
    prev = useRef(value || 64);
  const trail = useRef(new Spring(value)),
    contact = useRef(new Spring(0));
  const ref = useSurface(208, 60, (ink, { dt, changed }) => {
    if (!changed && trail.current.x === value && contact.current.x === +down) return false;
    const drag = contact.current.step(+down, dt, 26);
    const a = 20 + value * 1.68,
      b = 20 + trail.current.step(value, dt, 21) * 1.68;
    const lag = clamp(b - a, -32, 32),
      r = 16 + drag * 2.2,
      end = a + lag;
    ink.shift = lag * 0.008;
    ink.rod(20, 30, Math.max(20, a), 30, 3.3);
    ink.rod(a, 30, end, 30, r * 0.82, 4.5, 6);
    ink.ball(a, 30, r, 7.5);
  });
  return (
    <div className={s.volume}>
      <button
        type="button"
        className={s.speaker}
        aria-label={t(value ? "liquidUI.mute" : "liquidUI.restore")}
        onClick={() => {
          if (value) prev.current = value;
          onChange(value ? 0 : prev.current);
        }}
      >
        <Icon name={value ? "audio" : "mute"} size={20} />
      </button>
      <Slider.Root className={s.slider} min={0} max={100} value={value} onValueChange={onChange}>
        <Slider.Control
          onPointerDown={() => setDown(true)}
          onLostPointerCapture={() => setDown(false)}
          onPointerCancel={() => setDown(false)}
          onPointerUp={() => setDown(false)}
          onBlur={() => setDown(false)}
          onMouseLeave={(e) => {
            if (!e.buttons) setDown(false);
          }}
        >
          <Slider.Track />
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
          <canvas aria-hidden="true" ref={ref} />
          <Slider.Thumb aria-label={t("liquidUI.level")} getAriaValueText={(_, n) => n + "%"} />
        </Slider.Control>
      </Slider.Root>
      <output>
        {value}
        <small>%</small>
      </output>
    </div>
  );
}

export function Fusion({ value, onChange, small = false }: Control<boolean> & { small?: boolean }) {
  const { t } = useTranslation();
  const time = useRef(0.38);
  const ref = useSurface(180, 90, (ink, { dt, snap, changed }) => {
    ink.margin = 15;
    if (!value && !changed) return false;
    if (value && !snap) time.current += dt;
    const a = time.current * 3.15,
      co = Math.cos(a),
      si = Math.sin(a);
    const x = 90 + co * 39,
      y = 45 - 5 * si,
      r = 16 + 3 * si * si;
    const left = 42 + 4 * si,
      right = 138 + 4 * si;
    ink.ball(left, 45, 21 - 3 * co, 12);
    ink.ball(right, 45, 21 + 3 * co, 12);
    for (const p of [left, right]) {
      const k = smooth(54, 34, Math.abs(p - x));
      if (k > 0) ink.rod(p, 45, x, y, 6 * k, 6 * k, 8 * k);
    }
    ink.ball(x, y, r, 15);
    ink.shift = si * 0.13;
  });
  return (
    <button
      type="button"
      className={s.loading}
      data-small={small}
      aria-label={t(
        small
          ? value
            ? "liquidUI.pauseSmall"
            : "liquidUI.resumeSmall"
          : value
            ? "liquidUI.pause"
            : "liquidUI.resume",
      )}
      onClick={() => onChange(!value)}
      data-paused={!value}
    >
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas ref={ref} aria-hidden="true" />
      <span>
        <Icon name={value ? "pause" : "play"} size={12} />
      </span>
    </button>
  );
}

export function Waveform({ value, onChange }: Control<boolean>) {
  const { t } = useTranslation();
  const time = useRef(0.2),
    strength = useRef(new Spring(+value));
  const ref = useSurface(300, 106, (ink, { dt, snap, changed }) => {
    if (!changed && strength.current.x === 0 && !value) return false;
    const active = strength.current.step(+value, dt, 19);
    if (value && !snap) time.current += dt;
    const t = time.current;
    const bump = (x: number) => Math.exp(-x * x);
    for (let i = 0; i < 37; i++) {
      const x = 6 + 8 * i;
      const pulse =
        0.88 * bump((x - 125 - 43 * Math.sin(t * 3)) / 29) +
        0.74 * bump((x - 212 - 21 * Math.sin(t * 5)) / 23) +
        0.52 * bump((x - 62 + 21 * Math.cos(t * 3.5)) / 26) +
        0.2 * bump((x - 156) / 92);
      const e = 0.32 + 0.68 * Math.pow(Math.sin(i * 0.82 + t * 6.6), 2);
      const h = Math.min(43, 2 + 39 * pulse * e) * active;
      ink.rod(x, 53 - h, x, 53 + h, 3.15, 3.05);
      if (h > 28 && i % 3 === 1) ink.ball(x, 53 - h - 7.5, 1.4);
    }
  });
  return (
    <div className={s.voice}>
      <button
        type="button"
        className={s.waveButton}
        aria-label={t(value ? "liquidUI.pauseWave" : "liquidUI.playWave")}
        onClick={() => onChange(!value)}
      >
        <Icon name={value ? "pause" : "play"} size={19} />
      </button>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas ref={ref} aria-hidden="true" />
    </div>
  );
}

const entries = [
  ["image", "addImage", "pickedImage"],
  ["file", "addFile", "pickedFile"],
  ["link", "addLink", "pickedLink"],
] as const;
export function LiquidMenu({ value, onChange }: Control<boolean>) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<(typeof entries)[number][2]>();
  const keys = useRef<(HTMLButtonElement | null)[]>([]),
    base = useRef<HTMLButtonElement | null>(null);
  const phases = useRef([0, 1, 2, 3].map(() => new Spring(+value)));
  const ref = useSurface(240, 88, (ink, { dt, changed }) => {
    if (!changed && phases.current.every((p) => p.x === +value)) return false;
    ink.margin = 23;
    let prev = 0;
    phases.current.forEach((p, i) => {
      const f = p.step(+value, dt, value ? [28, 23, 18, 15][i] : [15, 18, 23, 28][i]);
      const x = 120 + (i - 1.5) * 60 * f;
      const y = 44 - (i === 0 ? 0 : 1) * Math.sin(f * Math.PI) * 7;
      const el = keys.current[i];
      if (el) {
        el.style.transform = "translate(" + (x - 120) + "px," + (y - 44) + "px)";
        if (!i && el.firstElementChild instanceof SVGElement)
          el.firstElementChild.style.transform = "rotate(" + f * 135 + "deg)";
        el.style.opacity = String(i ? smooth(0.42, 0.94, f) : 1);
      }
      if (i > 0) {
        const link = smooth(59, 45, x - prev);
        if (link > 0) ink.rod(prev, 44, x, y, link * 7, link * 8, link * 11);
      }
      ink.ball(x, y, i ? 22 * f : 22, 12 * f);
      prev = x;
    });
  });
  function toggle() {
    setChosen(undefined);
    onChange(!value);
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    <div
      className={s.menu}
      onKeyDown={(e) => {
        if (e.key === "Escape" && value) {
          e.stopPropagation();
          toggle();
          base.current?.focus();
        }
      }}
    >
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas ref={ref} aria-hidden="true" />
      <button
        type="button"
        className={s.anchor}
        ref={(el) => {
          keys.current[0] = el;
          base.current = el;
        }}
        aria-label={t(value ? "liquidUI.closeMenu" : "liquidUI.openMenu")}
        aria-expanded={value}
        onClick={toggle}
      >
        <Icon name="plus" size={21} />
      </button>
      {entries.map(([icon, label, message], i) => (
        <button
          type="button"
          key={icon}
          ref={(el) => {
            keys.current[i + 1] = el;
          }}
          aria-label={t(`liquidUI.${label}`)}
          title={t(`liquidUI.${label}`)}
          disabled={!value}
          onClick={() => {
            setChosen(message);
            onChange(false);
            base.current?.focus();
          }}
        >
          <Icon name={icon} size={18} />
        </button>
      ))}
      <span role="status">{!value && chosen ? t(`liquidUI.${chosen}`) : ""}</span>
    </div>
  );
}

export function LiquidAction({ value, onChange, width }: Control<number> & { width: number }) {
  const { t } = useTranslation();
  const last = useRef(value),
    start = useRef(-10),
    body = useRef(new Spring(1)),
    quick = useRef(false);
  const [status, setStatus] = useState(0);
  const ref = useSurface(
    width + 32,
    72,
    (ink, { t, dt, snap, changed }) => {
      if (value !== last.current) {
        last.current = value;
        quick.current = snap;
        start.current = value ? t : -10;
      }
      const age = t - start.current;
      const state = quick.current ? (age < 1.25 ? 2 : 0) : age < 1.56 ? 1 : age < 2.95 ? 2 : 0;
      if (state !== status) setStatus(state);
      if (state === 0 && !changed && body.current.x === 1) return false;
      const f = body.current.step(state === 1 ? 0 : 1, dt, 20);
      const x = width / 2 + 16,
        y = 36,
        reach = (width / 2 - 24) * f;
      const r = mix(16, 24, f);
      if (f > 0.01) ink.rod(x - reach, y, x + reach, y, r);
      const d = 38 * (1 - f) * Math.sin(age * 4.65);
      ink.ball(x, y, r, 4 * (1 - f));
      for (const sign of [-1, 1]) {
        ink.ball(x + d * sign, y, (1 - f) * 13, 13 * (1 - f));
        if (Math.abs(d) > 24) ink.rod(x, y, x + d * sign, y, 4, 4, 6);
      }
    },
    true,
  );
  return (
    <button
      className={s.generate}
      style={{ width }}
      type="button"
      data-state={status}
      onClick={() => onChange(value + 1)}
      aria-label={t(
        status === 1 ? "liquidUI.restart" : status === 2 ? "liquidUI.again" : "liquidUI.generate",
      )}
    >
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline ARIA attribute */}
      <canvas aria-hidden="true" ref={ref} />
      <span role="status">
        {status === 1 ? (
          <span className={s.hidden}>{t("liquidUI.generating")}</span>
        ) : (
          <>
            <Icon name={status === 2 ? "check" : "magic"} size={18} />
            {t(status === 2 ? "liquidUI.complete" : "liquidUI.generate")}
          </>
        )}
      </span>
    </button>
  );
}
