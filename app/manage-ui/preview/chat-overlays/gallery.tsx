import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { IconSearch } from "../../src/pages/chatIcons";
import { scenes, sections, type Scene, type Section, type Theme } from "./catalog";
import "./gallery.css";

const thumbnail = { width: 1120, height: 700 };
const galleryUrl = (section: Section | "all", theme: Theme, view?: string) => {
  const params = new URLSearchParams();
  if (section !== "all") params.set("section", section);
  if (theme === "dark") params.set("theme", theme);
  if (view) params.set("view", view);
  return location.pathname + (params.size ? `?${params}` : "");
};
const readUrl = () => {
  const params = new URLSearchParams(location.search);
  return {
    section:
      sections.find((section) => section.id === params.get("section"))?.id ?? ("all" as const),
    theme: params.get("theme") === "dark" ? ("dark" as const) : ("light" as const),
    scene: scenes.find((scene) => scene[1] === params.get("view")),
  };
};
const sceneSrc = (scene: Scene, theme: Theme, thumbnail = false) => {
  return `?scene=${scene[1]}&theme=${theme}${thumbnail ? "&thumbnail=1" : ""}`;
};

function Arrow({ back = false }: { back?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
      <path
        d={back ? "M13 8H3m4-4L3 8l4 4" : "M3 8h10m-4-4 4 4-4 4"}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Thumbnail({ scene, theme }: { scene: Scene; theme: Theme }) {
  const frame = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const visible = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      rootMargin: "100px",
    });
    const resized = new ResizeObserver(([entry]) =>
      setScale(entry.contentRect.width / thumbnail.width),
    );
    visible.observe(element);
    resized.observe(element);
    return () => {
      visible.disconnect();
      resized.disconnect();
    };
  }, []);
  return (
    <div
      className="thumb"
      ref={frame}
      aria-hidden="true"
      {...{ inert: "" }}
      style={{ "--frame-scale": scale } as CSSProperties}
    >
      {near && (
        <iframe
          title={scene[2]}
          src={sceneSrc(scene, theme, true)}
          tabIndex={-1}
          width={thumbnail.width}
          height={thumbnail.height}
        />
      )}
    </div>
  );
}

function Gallery() {
  const [{ section, theme, scene }, setLocation] = useState(readUrl);
  const [query, setQuery] = useState("");
  const [reset, setReset] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const scrollTop = useRef(0);
  const returnFocus = useRef<string | null>(null);
  useEffect(() => {
    const sync = () => setLocation(readUrl());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    if (scene) {
      window.scrollTo(0, 0);
      return;
    }
    window.scrollTo(0, scrollTop.current);
    if (returnFocus.current) {
      document.getElementById(`card-${returnFocus.current}`)?.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [scene]);
  const go = (url: string) => {
    if (url === location.pathname + location.search) return;
    history.pushState(null, "", url);
    setLocation(readUrl());
  };
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    event.preventDefault();
    go(event.currentTarget.pathname + event.currentTarget.search);
  };
  const terms = query.trim().toLowerCase();
  const matching = scenes.filter(
    (item) =>
      (section === "all" || item[0] === section) && item.join(" ").toLowerCase().includes(terms),
  );
  const siblings = scene ? scenes.filter((item) => item[0] === scene[0]) : [];
  const position = scene ? siblings.indexOf(scene) : -1;
  const step = (offset: number) => {
    const next = siblings[position + offset];
    if (next) go(galleryUrl(section, theme, next[1]));
  };
  const toggleTheme = (next: Theme) => go(galleryUrl(section, next, scene?.[1]));
  const themeControls = (
    // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
    <div className="segmented" role="group" aria-label="预览主题">
      <button type="button" aria-pressed={theme === "light"} onClick={() => toggleTheme("light")}>
        浅色
      </button>
      <button type="button" aria-pressed={theme === "dark"} onClick={() => toggleTheme("dark")}>
        深色
      </button>
    </div>
  );

  return (
    <main className={scene ? "gallery focus-view" : "gallery"}>
      <header className="masthead">
        <div className="masthead-title">
          <img src="/logo.png" alt="" width="32" height="32" />
          <h1>聊天浮层预览</h1>
        </div>
        {themeControls}
      </header>

      {scene ? (
        <>
          <header className="scene-toolbar">
            <div className="scene-heading">
              <a className="back-link" href={galleryUrl(section, theme)} onClick={follow}>
                <Arrow back />
                总览
              </a>
              <div>
                <h2>{scene[2]}</h2>
                <p>{scene[3]}</p>
              </div>
            </div>
            <div className="scene-actions">
              {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
              <div className="segmented frame-width" role="group" aria-label="预览宽度">
                <button type="button" aria-pressed={!narrow} onClick={() => setNarrow(false)}>
                  随窗口
                </button>
                <button type="button" aria-pressed={narrow} onClick={() => setNarrow(true)}>
                  窄窗
                </button>
              </div>
              <button
                type="button"
                className="action"
                onClick={() => setReset((value) => value + 1)}
              >
                重置
              </button>
              {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute */}
              <div className="stepper" aria-label="切换场景">
                <button
                  type="button"
                  className="action"
                  aria-label="上一个浮层"
                  disabled={position === 0}
                  onClick={() => step(-1)}
                >
                  <Arrow back />
                </button>
                <button
                  type="button"
                  className="action"
                  aria-label="下一个浮层"
                  disabled={position === siblings.length - 1}
                  onClick={() => step(1)}
                >
                  <Arrow />
                </button>
              </div>
            </div>
          </header>
          <div className="stage">
            <iframe
              className={narrow ? "stage-frame is-narrow" : "stage-frame"}
              title={scene[2]}
              key={`${scene[1]}:${theme}:${reset}`}
              src={sceneSrc(scene, theme)}
            />
          </div>
        </>
      ) : (
        <>
          <div className="gallery-tools">
            <nav aria-label="浮层位置">
              {[{ id: "all" as const, title: "全部" }, ...sections].map((item) => (
                <a
                  key={item.id}
                  href={galleryUrl(item.id, theme)}
                  aria-current={section === item.id ? "page" : undefined}
                  onClick={(event) => {
                    follow(event);
                    window.scrollTo(0, 0);
                  }}
                >
                  {item.title}
                  <span>
                    {item.id === "all"
                      ? scenes.length
                      : scenes.filter((scene) => scene[0] === item.id).length}
                  </span>
                </a>
              ))}
            </nav>
            <label className="gallery-search">
              <IconSearch />
              <input
                type="search"
                value={query}
                placeholder="搜索浮层"
                aria-label="搜索浮层"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          {sections.map((group) => {
            const items = matching.filter((item) => item[0] === group.id);
            return (
              items.length > 0 && (
                <section
                  className="gallery-section"
                  key={group.id}
                  aria-labelledby={`section-${group.id}`}
                >
                  <h2 id={`section-${group.id}`}>
                    {group.title}
                    <span>{items.length} 项</span>
                  </h2>
                  <div className="gallery-grid">
                    {items.map((item) => (
                      <article className="scene-card" key={item[1]}>
                        <Thumbnail scene={item} theme={theme} />
                        <div className="scene-caption">
                          <div>
                            <h3>
                              <a
                                id={`card-${item[1]}`}
                                href={galleryUrl(section, theme, item[1])}
                                onClick={(event) => {
                                  returnFocus.current = item[1];
                                  scrollTop.current = window.scrollY;
                                  follow(event);
                                }}
                              >
                                {item[2]}
                              </a>
                            </h3>
                            <p>{item[3]}</p>
                          </div>
                          <Arrow />
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              )
            );
          })}
          {matching.length === 0 && <p className="empty">没有匹配的浮层</p>}
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Gallery />);
