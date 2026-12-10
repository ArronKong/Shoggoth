import { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import ScrollbarProvider from "../../../app/manage-ui/src/components/ScrollbarProvider";
import i18n from "../../../app/manage-ui/src/i18n";
import "../../../app/manage-ui/src/styles.css";
import "../../../app/manage-ui/src/manage-skin.css";
import "../../../app/manage-ui/src/pages/ChatPage.css";
import "../../../app/manage-ui/src/debug-overrides.css";
import { ComposerSample } from "./ComposerSample";
import { brandLogo, reviewSections, type Scene } from "./scenes";
import "./gallery.css";

type Theme = "light" | "dark";
type Width = "paired" | "full" | "compact";
const total = reviewSections.reduce((count, section) => count + section.cases.length, 0);
const sectionsFromBottom = [...reviewSections].reverse();

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange(next: T): void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
    <div className="review-choice" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            onClick={() => onChange(key)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function SampleCard({ scene }: { scene: Scene }) {
  const [revision, reset] = useState(0);
  return (
    <article className="review-card" id={`state-${scene.id}`} data-review-case={scene.id}>
      <header className="review-card-header">
        <div>
          <h3>{scene.title}</h3>
          {scene.note && <p>{scene.note}</p>}
        </div>
        <button
          type="button"
          className="review-reset"
          aria-label={`重置「${scene.title}」`}
          title="恢复示例初始状态"
          onClick={() => reset((current) => current + 1)}
        >
          ↺
        </button>
      </header>
      <ComposerSample scene={scene} key={revision} />
    </article>
  );
}

function Gallery() {
  const [theme, setTheme] = useState<Theme>("light");
  const [width, setWidth] = useState<Width>("paired");
  const [current, setCurrent] = useState(reviewSections[0].id);
  const [revision, resetAll] = useState(0);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const syncSection = () => {
      const cutoff =
        (document.querySelector(".review-toolbar")?.getBoundingClientRect().bottom ?? 0) + 64;
      const section = sectionsFromBottom.find(
        (item) =>
          (document.getElementById(item.id)?.getBoundingClientRect().top ?? Infinity) <= cutoff,
      );
      setCurrent(section?.id ?? reviewSections[0].id);
    };
    syncSection();
    window.addEventListener("scroll", syncSection, { passive: true });
    window.addEventListener("resize", syncSection);
    return () => {
      window.removeEventListener("scroll", syncSection);
      window.removeEventListener("resize", syncSection);
    };
  }, []);

  return (
    <div className="composer-review" data-review-width={width}>
      <header className="review-toolbar">
        <div className="review-toolbar-inner">
          <a className="review-brand" href="#top">
            <img src={brandLogo} alt="" width="28" height="28" />
            Shoggoth
          </a>
          <div className="review-controls">
            <Choice<Theme>
              label="主题"
              options={[
                ["light", "浅色"],
                ["dark", "深色"],
              ]}
              value={theme}
              onChange={setTheme}
            />
            <Choice<Width>
              label="宽度"
              options={[
                ["paired", "双列"],
                ["full", "全宽"],
                ["compact", "紧凑"],
              ]}
              value={width}
              onChange={setWidth}
            />
            <button
              type="button"
              className="review-reset-all"
              onClick={() => resetAll((value) => value + 1)}
            >
              重置全部
            </button>
          </div>
        </div>
      </header>
      <div className="review-layout">
        <aside className="review-sidebar">
          <nav aria-label="输入框状态">
            {reviewSections.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                aria-current={current === section.id ? "location" : undefined}
              >
                {section.title}
              </a>
            ))}
          </nav>
        </aside>
        <main className="review-main" id="top">
          <div className="review-heading">
            <h1>聊天输入框</h1>
            <p>
              {total} 个可操作样例。可以输入草稿、打开菜单、移除引用和附件。发送和停止使用本地示例。
            </p>
          </div>
          {reviewSections.map((section) => (
            <section
              className="review-section"
              key={`${section.id}-${revision}`}
              id={section.id}
              aria-labelledby={`heading-${section.id}`}
            >
              <div className="review-section-heading">
                <h2 id={`heading-${section.id}`}>{section.title}</h2>
                <span>{section.cases.length} 个样例</span>
              </div>
              <div className="review-grid">
                {section.cases.map((scene) => (
                  <SampleCard key={scene.id} scene={scene} />
                ))}
              </div>
            </section>
          ))}
        </main>
      </div>
    </div>
  );
}

void i18n.changeLanguage("zh-CN").then(() => {
  document.title = "聊天输入框状态预览 · Shoggoth";
  createRoot(document.getElementById("root")!).render(
    <>
      <ScrollbarProvider />
      <Gallery />
    </>,
  );
});
