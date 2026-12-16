import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle } from "@base-ui/react/toggle";
import Modal from "../Modal";
import { AgentOrb } from "./Agent";
import {
  Fusion,
  LiquidAction,
  LiquidMenu,
  LiquidSlider,
  LiquidSwitch,
  LiquidTabs,
  Waveform,
} from "./Controls";
import { Icon } from "./icons";
import { Motion } from "./motion";
import controls from "./LiquidControls.module.css";
import styles from "./LiquidShowcase.module.css";

const samples = {
  agent: { hint: "hintAgent" },
  switch: { hint: "hintSwitch", size: "76 × 40" },
  tabs: { hint: "hintTabs" },
  button: { hint: "hintButton" },
  menu: { hint: "hintMenu", size: "44 × 44" },
  loader: { hint: "hintLoader", size: "36 × 18 · 72 × 36" },
  volume: { hint: "hintVolume" },
  wave: { hint: "hintWave" },
} as const;
type Sample = keyof typeof samples;
type Pair = "switch" | "tabs" | "button" | "menu" | "loader";

const initial = {
  agent: 0,
  switch: true,
  tabs: 1,
  volume: 64,
  small: true,
  loader: true,
  wave: true,
  menu: true,
  button: 0,
};
type Model = typeof initial;

// One clock for the entire sequence. Changing the rate never restarts a gesture.
const sequence: [number, Partial<Model>][] = [
  [0, { ...initial, menu: false, tabs: 0 }],
  [0.55, { switch: false }],
  [1.17, { tabs: 2 }],
  [1.8, { agent: 1 }],
  [2.12, { switch: true }],
  [2.7, { menu: true }],
  [3.15, { tabs: 1 }],
  [3.82, { button: 1 }],
  [4.25, { agent: 2 }],
  [4.95, { wave: false }],
  [5.43, { wave: true }],
  [5.95, { menu: false }],
  [6.35, { agent: 3 }],
  [6.9, { tabs: 0 }],
  [7.43, { menu: true }],
  [7.98, { agent: 0 }],
];

function useDemo() {
  const [data, setData] = useState(initial);
  // The original labels have intrinsic widths. Keep the same geometry in both languages, including zoom.
  const [tabWidths, setTabWidths] = useState([55.39, 55.39, 55.39]);
  const [buttonWidth, setButtonWidth] = useState(120);
  const [playing, play] = useState(false);
  const [still, reduce] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [speed, setSpeed] = useState(1);
  const rate = useRef(speed);
  useEffect(() => {
    rate.current = speed;
  }, [speed]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      reduce(media.matches);
      play(false);
    };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let frame = 0,
      last = performance.now(),
      elapsed = 0,
      step = 0;
    function advance(now: number) {
      elapsed += Math.min(0.08, (now - last) / 1000) * rate.current;
      last = now;
      while (step < sequence.length && sequence[step][0] <= elapsed) {
        const patch = sequence[step++][1];
        setData((previous) => ({ ...previous, ...patch }));
      }
      if ((elapsed > 2.1 && elapsed < 3.64) || (elapsed > 6.5 && elapsed < 7.52)) {
        const volume =
          elapsed < 3.64
            ? Math.round(64 + 31 * Math.sin(((elapsed - 2.1) * Math.PI * 2) / 1.54))
            : Math.round(64 - 45 * Math.sin(((elapsed - 6.5) * Math.PI) / 1.02));
        setData((previous) => (previous.volume === volume ? previous : { ...previous, volume }));
      }
      if (elapsed > 8.9) {
        setData(initial);
        play(false);
        return;
      }
      frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  function control<K extends keyof Model>(key: K) {
    return {
      value: data[key],
      onChange(value: Model[K]) {
        play(false);
        setData((previous) => ({ ...previous, [key]: value }));
      },
    };
  }
  return {
    data,
    control,
    playing,
    play,
    speed,
    setSpeed,
    still,
    reduce,
    tabWidths,
    setTabWidths,
    buttonWidth,
    setButtonWidth,
  };
}

type Gallery = ReturnType<typeof useDemo> & {
  flat: boolean;
  setFlat: (flat: boolean) => void;
  expand: (name: Sample) => void;
};
const GalleryContext = createContext<Gallery | null>(null);
export function useLiquidGallery() {
  const value = useContext(GalleryContext);
  if (!value) throw new Error("Liquid samples must be inside LiquidShowcase");
  return value;
}

function Control({ name }: { name: Sample }) {
  const { t } = useTranslation();
  const { control, playing, tabWidths, buttonWidth } = useLiquidGallery();
  switch (name) {
    case "agent": {
      const agent = control("agent");
      return <AgentOrb mode={agent.value} onMode={agent.onChange} demo={playing} />;
    }
    case "switch":
      return <LiquidSwitch {...control("switch")} />;
    case "tabs":
      return <LiquidTabs {...control("tabs")} widths={tabWidths} />;
    case "button":
      return <LiquidAction {...control("button")} width={buttonWidth} />;
    case "menu":
      return <LiquidMenu {...control("menu")} />;
    case "volume":
      return <LiquidSlider {...control("volume")} />;
    case "wave":
      return <Waveform {...control("wave")} />;
    case "loader":
      return (
        <div className={styles.loaders}>
          <span>
            <Fusion {...control("small")} small />
            {t("common.loading")}
          </span>
          <span>
            <Fusion {...control("loader")} />
            {t("componentsGallery.fusionLoaderLabel")}
          </span>
        </div>
      );
  }
}

function Expand({ name }: { name: Sample }) {
  const { t } = useTranslation();
  const { expand } = useLiquidGallery();
  const title = t("liquidUI.expand", { name: t(`liquidUI.${name}`) });
  return (
    <button
      className={styles.expand}
      type="button"
      onClick={() => expand(name)}
      aria-label={title}
      title={title}
    >
      <Icon name="expand" size={15} />
    </button>
  );
}

export function LiquidPair({
  name,
  children,
  hint,
}: {
  name: Pair;
  children: ReactNode;
  hint: string;
}) {
  const { t } = useTranslation();
  const { flat, tabWidths, buttonWidth } = useLiquidGallery();
  const size =
    name === "tabs"
      ? `${Math.round(tabWidths.reduce((a, b) => a + b, 18))} × 48`
      : name === "button"
        ? `${Math.round(buttonWidth)} × 48`
        : samples[name].size;
  return (
    <div className={styles.row} data-pair={name}>
      <h3>
        {t(`liquidUI.${name}`)}
        <small>{size}</small>
      </h3>
      {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline ARIA role */}
      <div
        className={styles.original}
        role="group"
        aria-label={t("liquidUI.existing")}
        title={hint}
      >
        <span className={styles.mobileName}>{t("liquidUI.existing")}</span>
        {children}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline ARIA role */}
      <div className={styles.new} role="group" aria-label="Liquid UI">
        <span className={styles.mobileName}>Liquid UI</span>
        <div className={controls.surface} data-flat={flat} data-liquid={name}>
          <Control name={name} />
        </div>
        <Expand name={name} />
      </div>
    </div>
  );
}

function Tools({ preview = false }: { preview?: boolean }) {
  const { t } = useTranslation();
  const { flat, setFlat, speed, setSpeed, still, reduce, playing, play } = useLiquidGallery();
  return (
    <div className={styles.tools}>
      <ToggleGroup
        className={styles.material}
        aria-label={t("liquidUI.material")}
        value={[flat ? "flat" : "gloss"]}
        onValueChange={(next) => {
          if (next.length) setFlat(next[0] === "flat");
        }}
      >
        <Toggle value="gloss">
          <i className={styles.gloss} />
          {t("liquidUI.gloss")}
        </Toggle>
        <Toggle value="flat">
          <i className={styles.ink} />
          {t("liquidUI.flat")}
        </Toggle>
      </ToggleGroup>
      {still ? (
        <button type="button" className={styles.rate} onClick={() => reduce(false)}>
          {t("liquidUI.enable")}
        </button>
      ) : (
        <label className={styles.rate}>
          <Icon name="speed" size={17} />
          {speed}×<Icon name="down" size={13} />
          <select
            aria-label={t("liquidUI.speed")}
            value={speed}
            onChange={(event) => setSpeed(Number(event.target.value))}
          >
            {[0.25, 0.5, 1, 1.5].map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
        </label>
      )}
      {!preview && (
        <button
          type="button"
          className={styles.play}
          aria-pressed={playing}
          onClick={() => {
            reduce(false);
            play(!playing);
          }}
        >
          <Icon name={playing ? "pause" : "play"} size={15} />
          {t(playing ? "liquidUI.stop" : "liquidUI.play")}
        </button>
      )}
    </div>
  );
}

export default function LiquidShowcase({
  children,
  loaders,
}: {
  children: ReactNode;
  loaders: ReactNode;
}) {
  const { t } = useTranslation();
  const demo = useDemo();
  const [flat, setFlat] = useState(false);
  const [focus, setFocus] = useState<Sample | null>(null);
  const expand = (name: Sample) => {
    demo.play(false);
    setFocus(name);
  };
  const options = { flat, speed: demo.speed, still: demo.still };
  return (
    <GalleryContext.Provider value={{ ...demo, flat, setFlat, expand }}>
      <Motion.Provider value={{ ...options, still: demo.still || focus !== null, enlarged: false }}>
        <section
          className={styles.showcase}
          data-gallery="liquid-ui"
          aria-label={t("liquidUI.motion")}
        >
          <header className={styles.toolbar}>
            <h2>Liquid UI</h2>
            <Tools />
          </header>
          <div
            className={styles.layout}
            onPointerDownCapture={() => demo.play(false)}
            onKeyDownCapture={() => demo.play(false)}
          >
            <div className={styles.comparison}>
              <header className={styles.titles}>
                <span>{t("liquidUI.component")}</span>
                <span>
                  <i className={styles.ink} />
                  {t("liquidUI.existing")}
                </span>
                <span>
                  <i className={flat ? styles.ink : styles.gloss} />
                  Liquid UI
                </span>
              </header>
              {children}
              <article>
                <LiquidPair name="loader" hint={t("componentsGallery.loaderDescription")}>
                  {loaders}
                </LiquidPair>
              </article>
            </div>
            <div className={styles.features}>
              {(["agent", "volume", "wave"] as const).map((name) => (
                <section className={styles.feature} key={name} data-feature={name}>
                  <header>
                    <h3>{t(`liquidUI.${name}`)}</h3>
                    <Expand name={name} />
                  </header>
                  <div className={controls.surface} data-flat={flat} data-liquid={name}>
                    <Control name={name} />
                  </div>
                </section>
              ))}
            </div>
          </div>
        </section>
      </Motion.Provider>
      <Modal
        open={focus !== null}
        title={focus && t(`liquidUI.${focus}`)}
        width={740}
        onClose={() => setFocus(null)}
      >
        {focus && (
          <Motion.Provider value={{ ...options, enlarged: true }}>
            <div className={styles.preview} data-preview={focus}>
              <div className={controls.surface} data-flat={flat}>
                <Control name={focus} />
              </div>
              <p>{t(`liquidUI.${samples[focus].hint}`)}</p>
              <Tools preview />
            </div>
          </Motion.Provider>
        )}
      </Modal>
    </GalleryContext.Provider>
  );
}
