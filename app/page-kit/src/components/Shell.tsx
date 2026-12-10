import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import LiquidPill from "../../../manage-ui/src/components/LiquidPill";
import filterTabs from "../../../manage-ui/src/components/FilterTabs.module.css";
import { centerTabAtEdge } from "../../../manage-ui/src/lib/centerTabAtEdge";
import { useScrollFade } from "../../../manage-ui/src/lib/useScrollFade";
import {
  createPageTheme,
  PageHostContext,
  SectionLayoutContext,
  slugifyHeading,
  ThemeContext,
  useGrokTheme,
} from "../theme";
import type {
  CalloutProps,
  DividerProps,
  PageProps,
  SectionProps,
  TableOfContentsProps,
  TextProps,
} from "../types";

/** Renders backtick-delimited inline code spans inside plain text strings. */
export function renderRichInline(node: React.ReactNode): React.ReactNode {
  if (typeof node !== "string") return node;
  if (!node.includes("`")) return node;
  const parts = node.split(/(`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.length >= 2 && part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={index} className="spk-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

export function Page({
  title,
  summary,
  sources,
  width = "column",
  lang,
  palette,
  children,
}: PageProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const effectiveWidth = host.widthOverride ?? width;
  const theme = useMemo(() => createPageTheme(host.themeKind, palette), [host.themeKind, palette]);

  useEffect(() => {
    host.onWidthResolved?.(width);
  }, [host, width]);

  const seenIdsRef = useRef<Map<string, number>>(new Map());
  seenIdsRef.current.clear();

  const registerHeadingId = (base: string) => {
    const slug = slugifyHeading(base);
    const count = seenIdsRef.current.get(slug) ?? 0;
    seenIdsRef.current.set(slug, count + 1);
    return count === 0 ? slug : `${slug}-${count + 1}`;
  };

  // Detect if first child is PageHero so it can sit above the title
  const childArray = React.Children.toArray(children);
  let heroChild: React.ReactNode = null;
  let restChildren = childArray;
  if (
    childArray.length > 0 &&
    React.isValidElement(childArray[0]) &&
    (childArray[0].type as { __spkPageHero?: boolean })?.__spkPageHero
  ) {
    heroChild = childArray[0];
    restChildren = childArray.slice(1);
  }

  return (
    <ThemeContext.Provider value={theme}>
      <SectionLayoutContext.Provider
        value={{ depth: 0, inGrid: false, pageWidth: effectiveWidth, registerHeadingId }}
      >
        <div className="spk-root" data-theme={theme.kind} lang={lang || undefined}>
          <article className={`spk-page spk-page--${effectiveWidth}`}>
            {heroChild ? <div style={{ marginBottom: 24 }}>{heroChild}</div> : null}
            <header className="spk-page-header">
              <h1 className="spk-page-title">{title}</h1>
              {summary ? <p className="spk-page-summary">{renderRichInline(summary)}</p> : null}
            </header>
            <div className="spk-page-body">{restChildren}</div>
            {sources && sources.length > 0 ? (
              <footer className="spk-sources-footer">
                <div>数据与参考来源</div>
                <ul>
                  {sources.map((src, i) => (
                    <li key={i}>{src}</li>
                  ))}
                </ul>
              </footer>
            ) : null}
          </article>
        </div>
      </SectionLayoutContext.Provider>
    </ThemeContext.Provider>
  );
}

export function Section({
  heading,
  id,
  caption,
  actions,
  collapsible = false,
  defaultOpen = false,
  children,
}: SectionProps): React.JSX.Element | null {
  const layout = useContext(SectionLayoutContext);
  const [open, setOpen] = useState(!collapsible || defaultOpen);

  const resolvedId = useMemo(() => {
    if (id) return id;
    if (!heading) return undefined;
    return layout.registerHeadingId ? layout.registerHeadingId(heading) : slugifyHeading(heading);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, heading]);

  const isNested = layout.depth > 0 && !layout.inGrid;
  const HeadingTag = layout.inGrid || isNested ? "h3" : "h2";

  const classNames = [
    "spk-section",
    isNested ? "spk-section--nested" : "",
    layout.inGrid ? "spk-section--in-grid" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <SectionLayoutContext.Provider
      value={{
        ...layout,
        depth: layout.depth + 1,
      }}
    >
      <section className={classNames} id={resolvedId}>
        {heading || actions ? (
          <div className="spk-section-head">
            <div className="spk-section-heading-group">
              {heading ? (
                collapsible ? (
                  <button
                    type="button"
                    className="spk-section-toggle"
                    aria-expanded={open}
                    onClick={() => setOpen((v) => !v)}
                  >
                    <svg
                      aria-hidden="true"
                      className={`spk-section-chevron${open ? " spk-section-chevron--open" : ""}`}
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M6 3.5L10.5 8L6 12.5" />
                    </svg>
                    <HeadingTag className="spk-section-heading">{heading}</HeadingTag>
                  </button>
                ) : (
                  <HeadingTag className="spk-section-heading">{heading}</HeadingTag>
                )
              ) : null}
              {caption && (!collapsible || open) ? (
                <p className="spk-section-caption">{renderRichInline(caption)}</p>
              ) : null}
            </div>
            {actions ? <div className="spk-section-actions">{actions}</div> : null}
          </div>
        ) : caption ? (
          <p className="spk-section-caption">{renderRichInline(caption)}</p>
        ) : null}
        {(!collapsible || open) && children ? (
          <div className="spk-section-content">{children}</div>
        ) : null}
      </section>
    </SectionLayoutContext.Provider>
  );
}

export function Text({ children }: TextProps): React.JSX.Element {
  const rendered = React.Children.map(children, (child) => renderRichInline(child));
  return <p className="spk-text">{rendered}</p>;
}

function CalloutIcon({ tone }: { tone?: CalloutProps["tone"] }) {
  if (!tone) return null;
  if (tone === "success") {
    return (
      <svg
        aria-hidden="true"
        className="spk-callout-icon"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M6.8 10.3L9 12.5L13.5 7.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === "warning") {
    return (
      <svg
        aria-hidden="true"
        className="spk-callout-icon"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M10 2.8L18 16.8H2L10 2.8Z" strokeLinejoin="round" />
        <path d="M10 8v4" strokeLinecap="round" />
        <circle cx="10" cy="14.2" r="0.8" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (tone === "danger") {
    return (
      <svg
        aria-hidden="true"
        className="spk-callout-icon"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M7.2 7.2L12.8 12.8M12.8 7.2L7.2 12.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className="spk-callout-icon"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9v5" strokeLinecap="round" />
      <circle cx="10" cy="6.2" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function Callout({ lead, tone, children }: CalloutProps): React.JSX.Element | null {
  if (!lead && !children) return null;
  const toneClass = tone ? ` spk-callout--${tone}` : "";
  return (
    <div className={`spk-callout${toneClass}`} role="note">
      <CalloutIcon tone={tone} />
      <div className="spk-callout-body">
        {lead ? <div className="spk-callout-lead">{renderRichInline(lead)}</div> : null}
        {children ? <div>{React.Children.map(children, (c) => renderRichInline(c))}</div> : null}
      </div>
    </div>
  );
}

const TOC_SECTION_GAP = 16;
const CURRENT_TOC_LINK = '.spk-toc-link[aria-current="location"]';

export function TableOfContents({ items, title }: TableOfContentsProps): React.JSX.Element | null {
  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const selectedTop = useRef<number | null>(null);
  const jumpFrame = useRef(0);
  const [selection, setSelection] = useState<{ id: string | null; animate: boolean }>({
    id: null,
    animate: false,
  });
  const { id: activeId, animate } = selection;
  const resolved = useMemo(
    () =>
      (items ?? []).map((item) => ({
        ...item,
        targetId: item.id || slugifyHeading(item.label),
      })),
    [items],
  );
  const { ref: observeRow, ...fade } = useScrollFade(true, resolved, false, "horizontal");
  const setRow = useCallback(
    (row: HTMLDivElement | null) => {
      listRef.current = row;
      observeRow(row);
    },
    [observeRow],
  );

  useLayoutEffect(() => {
    const nav = navRef.current;
    const row = listRef.current;
    if (!nav || !row) return;
    let frame = 0;

    const syncActive = () => {
      frame = 0;
      if (
        jumpFrame.current ||
        (selectedTop.current !== null && Math.abs(window.scrollY - selectedTop.current) <= 1)
      )
        return;
      selectedTop.current = null;
      const cutoff = nav.offsetHeight + TOC_SECTION_GAP + 1;
      const sections = resolved
        .flatMap(({ targetId }) => {
          const section = document.getElementById(targetId);
          return section?.getClientRects().length
            ? [{ targetId, top: section.getBoundingClientRect().top }]
            : [];
        })
        .sort((a, b) => a.top - b.top);
      const scroll = document.scrollingElement;
      const atBottom =
        scroll &&
        scroll.scrollTop > 0 &&
        scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 1;
      const current = atBottom
        ? sections.at(-1)
        : (sections.filter((section) => section.top <= cutoff).at(-1) ?? sections[0]);
      const id = current?.targetId ?? null;
      setSelection((previous) =>
        previous.id === id ? previous : { id, animate: previous.id !== null },
      );
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(syncActive);
    };
    const stopJump = () => {
      if (!jumpFrame.current) return;
      window.cancelAnimationFrame(jumpFrame.current);
      jumpFrame.current = 0;
      selectedTop.current = null;
      schedule();
    };
    const scroll = () => {
      if (!jumpFrame.current) schedule();
    };
    const resize = () => {
      stopJump();
      selectedTop.current = null;
      const link = row.querySelector<HTMLElement>(CURRENT_TOC_LINK);
      if (link) centerTabAtEdge(row, link, false);
      schedule();
    };
    const wheel = (event: WheelEvent) => {
      // Keep native horizontal gestures and pinch zoom. At either end the page can scroll.
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const end = row.scrollWidth - row.clientWidth;
      if (event.deltaY > 0 ? row.scrollLeft >= end - 1 : row.scrollLeft <= 1) return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? row.clientWidth
            : 1;
      event.preventDefault();
      row.scrollLeft += event.deltaY * unit;
    };
    const layout = new ResizeObserver(schedule);
    layout.observe(nav.closest(".spk-page") ?? nav);
    layout.observe(nav);
    row.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("resize", resize);
    window.addEventListener("wheel", stopJump, { passive: true });
    window.addEventListener("pointerdown", stopJump, { passive: true });
    window.addEventListener("keydown", stopJump);
    syncActive();
    return () => {
      layout.disconnect();
      row.removeEventListener("wheel", wheel);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", resize);
      window.removeEventListener("wheel", stopJump);
      window.removeEventListener("pointerdown", stopJump);
      window.removeEventListener("keydown", stopJump);
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(jumpFrame.current);
      jumpFrame.current = 0;
      selectedTop.current = null;
    };
  }, [resolved]);

  useLayoutEffect(() => {
    const row = listRef.current;
    const link = row?.querySelector<HTMLElement>(CURRENT_TOC_LINK);
    if (row && link) centerTabAtEdge(row, link, selection.animate);
  }, [selection, resolved]);

  if (!resolved.length) return null;

  const jumpTo = (targetId: string, fromPointer: boolean) => {
    const nav = navRef.current;
    const target = document.getElementById(targetId);
    const scroll = document.scrollingElement;
    if (!nav || !target?.getClientRects().length || !scroll) return;
    const start = window.scrollY;
    const offset = start + target.getBoundingClientRect().top - nav.offsetHeight - TOC_SECTION_GAP;
    const top = Math.max(0, Math.min(offset, scroll.scrollHeight - scroll.clientHeight));
    const distance = top - start;
    const smooth = fromPointer && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setSelection({ id: targetId, animate: fromPointer });
    selectedTop.current = top;
    window.cancelAnimationFrame(jumpFrame.current);
    jumpFrame.current = 0;
    if (!smooth || Math.abs(distance) <= 1) {
      window.scrollTo({ top, behavior: "instant" });
      return;
    }

    // The embedded reader can skip native smooth scrolling.
    const duration = Math.min(360, 180 + Math.abs(distance) * 0.06);
    const startedAt = performance.now();
    const step = (now: number) => {
      const time = Math.max(0, Math.min(1, (now - startedAt) / duration));
      const progress = time * time * (3 - 2 * time);
      window.scrollTo({ top: start + distance * progress, behavior: "instant" });
      jumpFrame.current = time < 1 ? window.requestAnimationFrame(step) : 0;
    };
    jumpFrame.current = window.requestAnimationFrame(step);
  };

  return (
    <nav ref={navRef} className="spk-toc" aria-label={title || "On this page"}>
      <div
        ref={setRow}
        className={`spk-toc-list ${filterTabs.scrollable}`}
        data-scrollbar="hidden"
        {...fade}
      >
        <div className="spk-toc-track" data-instant={!animate || undefined}>
          <LiquidPill
            value={activeId ?? ""}
            activeSelector={CURRENT_TOC_LINK}
            className="spk-toc-pill"
            animate={animate}
          />
          <ul className="spk-toc-items">
            {resolved.map((item, i) => (
              <li
                key={`${item.targetId}-${i}`}
                style={item.depth ? { paddingInlineStart: item.depth * 14 } : undefined}
              >
                <button
                  type="button"
                  className="spk-toc-link"
                  aria-current={activeId === item.targetId ? "location" : undefined}
                  onClick={(event) => jumpTo(item.targetId, event.detail > 0)}
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </nav>
  );
}

export function Divider(_props: DividerProps): React.JSX.Element {
  const theme = useGrokTheme();
  return <hr className="spk-divider" style={{ borderTopColor: theme.border.weak }} />;
}
