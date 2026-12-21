import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { IconChevronRight } from "../../components/ActionIcons";
import { Option, Select } from "../../components/Field";
import { APP_UPDATE_SECTION_ID } from "../../lib/appUpdate";
import { companionSettings } from "../../lib/desktop-companion";
import { getDesktopStorage } from "../../api/client";
import type { ShoggothProductStatus } from "../../types";
import "./SettingsWorkspace.css";

const topics = [
  "general",
  "companion",
  "computer",
  "browser",
  "connections",
  "data",
  "about",
] as const;
type Topic = (typeof topics)[number];
const groups: { key: string; topics: readonly Topic[] }[] = [
  { key: "preferences", topics: companionSettings ? ["general", "companion"] : ["general"] },
  { key: "access", topics: ["computer", "browser"] },
  { key: "system", topics: ["connections", "data", "about"] },
];

const paths = {
  general: (
    <>
      <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
      <circle cx="9" cy="7" r="3" />
      <circle cx="15" cy="17" r="3" />
    </>
  ),
  companion: (
    <>
      <rect x="2.8" y="4" width="18.4" height="15.5" rx="5.8" />
      <path d="M8.5 10v1.4m7-1.4v1.4m-6 3.1q2.5 2 5 0M16 4l2-2" />
    </>
  ),
  computer: (
    <>
      <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
      <path d="M12 17v3.5m-4 0h8" />
    </>
  ),
  browser: (
    <>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="3.9" ry="9" />
      <path d="M3 12h18" />
    </>
  ),
  connections: (
    <>
      <path d="m10.5 7.4 2.8-2.8a4.4 4.4 0 1 1 6.2 6.2l-3 3a4.4 4.4 0 0 1-6.1 0M13.5 16.6l-2.8 2.8a4.4 4.4 0 1 1-6.2-6.2l3-3a4.4 4.4 0 0 1 6.1 0" />
    </>
  ),
  data: (
    <>
      <path d="M12 2.5c2 1.6 5.3 2.9 8 3.3v5.5c0 4.4-3.1 7.8-8 10.2-4.9-2.4-8-5.8-8-10.2V5.8c2.7-.4 6-1.7 8-3.3Z" />
      <path d="m8.8 11.6 2.1 2.2 4.5-4.5" />
    </>
  ),
  about: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5m0-8.2V8" strokeWidth="2" />
    </>
  ),
};
function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
const BLOB_LEAD_MS = 250; // 前缘（位移）到位
const BLOB_LAG_MS = 330; // 尾巴收回 = 整体完成
const BLOB_LEAD_EASE = "cubic-bezier(0.22, 0.61, 0.36, 1)";
const BLOB_STRETCH = 0.32; // 拉长量 = 行程的 32%（PillTabs 两条边的最大进度差）
const BLOB_STRETCH_MAX = 34; // px。导航项跨度能到 500px+，不封顶会拉成一条黄带
const BLOB_NARROW = 0.34; // 纵向拉多长，横向按比例收多窄（体积守恒的错觉）

function slideHighlight(
  wrap: HTMLElement,
  fill: HTMLElement,
  from: number,
  y: number,
  width: number,
  height: number,
): Animation[] {
  const down = y > from;
  // Limit the stretch for a wide capsule, keeping the same timing as the main navigation.
  const stretch =
    Math.min(Math.abs(y - from) * BLOB_STRETCH, BLOB_STRETCH_MAX) *
    Math.min(1, Math.sqrt(height / width));
  const sy = (height + stretch) / height;
  const sx = 1 - (stretch / width) * BLOB_NARROW;
  // 原点放在前缘：拉长时只往「来的方向」长出去 = 尾巴，前缘始终跟着位移曲线。
  fill.style.transformOrigin = down ? "center bottom" : "center top";
  return [
    wrap.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${y}px)` }], {
      duration: BLOB_LEAD_MS,
      easing: BLOB_LEAD_EASE,
    }),
    fill.animate(
      [
        { transform: "scaleY(1) scaleX(1)" },
        { transform: `scaleY(${sy}) scaleX(${sx})`, offset: 0.19 },
        { transform: "scaleY(1) scaleX(1)" },
      ],
      { duration: BLOB_LAG_MS, easing: "ease-in-out" },
    ),
  ];
}

function DirectoryHighlight({ topic }: { topic: Topic }) {
  const marker = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ top: number; height: number } | null>(null);
  const running = useRef<Animation[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const wrap = marker.current;
    const nav = wrap?.parentElement;
    const fill = wrap?.firstElementChild as HTMLElement | null;
    const active = nav?.querySelector<HTMLElement>('button[aria-current="page"]');
    if (!wrap || !nav || !fill || !active) return;
    const directory = nav;
    const pill = wrap;
    const background = fill;
    const row = active;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    function stop() {
      running.current.forEach((a) => {
        a.cancel();
      });
      running.current = [];
      delete directory.dataset.sliding;
    }
    function place(animate: boolean) {
      const top = row.offsetTop,
        height = row.offsetHeight,
        width = row.offsetWidth;
      if (!height || !width) {
        stop();
        previous.current = null;
        return;
      }
      const last = previous.current;
      if (last?.top === top && last.height === height) return;
      // A second click can arrive between frames. Continue from the visible position.
      const from =
        last && running.current.length
          ? new DOMMatrixReadOnly(getComputedStyle(pill).transform).m42
          : last?.top;
      stop();
      previous.current = { top, height };
      pill.style.height = height + "px";
      pill.style.transform = "translateY(" + top + "px)";
      if (!animate || motion.matches || from == null || Math.abs(from - top) < 0.5) return;
      directory.dataset.sliding = "true";
      const animations = slideHighlight(pill, background, from, top, width, height);
      running.current = animations;
      animations[1].onfinish = () => {
        if (running.current !== animations) return;
        running.current = [];
        delete directory.dataset.sliding;
      };
    }
    if (row.offsetHeight) row.scrollIntoView({ block: "nearest", inline: "nearest" });
    place(true);
    const observer = new ResizeObserver(() => place(false));
    observer.observe(directory);
    for (const group of directory.querySelectorAll(":scope > div")) observer.observe(group);
    observer.observe(row);
    motion.addEventListener("change", stop);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", stop);
    };
  }, [topic]);
  useLayoutEffect(
    () => () => {
      running.current.forEach((a) => {
        a.cancel();
      });
    },
    [],
  );
  return (
    <span ref={marker} className="settings-directory-highlight" aria-hidden="true">
      <span />
    </span>
  );
}

interface WorkspaceProps {
  sections: Record<Topic, ReactNode>;
  detail: { title: string; body: ReactNode } | null;
  closeDetail: () => void;
  status: ShoggothProductStatus | null;
  statusError: boolean;
  error: ReactNode;
}

export default function SettingsWorkspace({
  sections,
  detail,
  closeDetail,
  status,
  statusError,
  error,
}: WorkspaceProps) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const content = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const serviceRequested = useRef(false);
  const previousDetail = useRef(false);
  const requested = new URLSearchParams(location.search).get("section");
  const visibleTopics = groups.flatMap((group) => group.topics);
  const topic =
    location.hash === `#${APP_UPDATE_SECTION_ID}`
      ? "about"
      : (visibleTopics.find((id) => id === requested) ?? "general");
  const labels: Record<Topic, string> = {
    general: t("settings.workspace.general"),
    companion: t("settings.workspace.companion"),
    computer: t("settings.computerUse.title"),
    browser: t("settings.browserUse.title"),
    connections: t("settings.workspace.connections"),
    data: t(getDesktopStorage() ? "settings.workspace.data" : "settings.workspace.privacy"),
    about: t("settings.workspace.about"),
  };
  const stopped = status && !status.service.healthy && !status.background.loaded;
  const serviceIssue =
    statusError ||
    (status &&
      (!status.service.healthy ||
        status.service.pendingCommandsLocked ||
        status.background.needsRepair ||
        (status.background.supported && !status.background.loaded) ||
        !status.service.domainAvailability.kanban ||
        !status.service.domainAvailability.cron));

  function selectTopic(next: Topic, revealService = false) {
    if (detail) closeDetail();
    serviceRequested.current = revealService;
    if (next === topic && !location.hash && location.pathname === "/settings") {
      if (revealService) revealServiceCard();
      return;
    }
    navigate(
      {
        pathname: "/settings",
        search: next === "general" ? "" : `?section=${next}`,
      },
      { replace: true, state: location.state },
    );
  }

  function revealServiceCard() {
    const card = content.current?.querySelector<HTMLElement>("#settings-service");
    if (!card) return;
    serviceRequested.current = false;
    card.scrollIntoView({ block: "nearest" });
    card.focus({ preventScroll: true });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    if (topic === "connections" && serviceRequested.current) revealServiceCard();
  }, [topic]);

  const detailOpen = Boolean(detail);
  useLayoutEffect(() => {
    if (detailOpen) back.current?.focus({ preventScroll: true });
    else if (previousDetail.current) lastTrigger.current?.focus({ preventScroll: true });
    previousDetail.current = detailOpen;
  }, [detailOpen]);

  return (
    <div className="settings-workspace-frame" data-detail={detailOpen}>
      <aside className="settings-workspace-index">
        <nav className="settings-directory" aria-label={t("settings.pageTitle")}>
          <DirectoryHighlight topic={topic} />
          {groups.map((group) => (
            <div key={group.key}>
              <h2>{t(`settings.workspace.${group.key}`)}</h2>
              {group.topics.map((id) => (
                <button
                  type="button"
                  key={id}
                  data-section={id}
                  aria-current={topic === id ? "page" : undefined}
                  onClick={() => selectTopic(id)}
                >
                  <Icon name={id} />
                  <span>{labels[id]}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        {serviceIssue && (
          <button
            type="button"
            className="settings-service-jump"
            onClick={() => selectTopic("connections", true)}
          >
            <span className="settings-service-indicator" aria-hidden="true" />
            {t(stopped ? "settings.workspace.stopped" : "settings.workspace.serviceIssue")}
            <IconChevronRight size={14} />
          </button>
        )}
        <div className="settings-mobile-directory">
          <Select
            title={t("settings.workspace.chooseCategory")}
            value={topic}
            onChange={(value) => {
              const next = visibleTopics.find((id) => id === value);
              if (next) selectTopic(next);
            }}
            triggerClassName="settings-category-trigger"
            popupClassName="ui-floating-surface"
          >
            {visibleTopics.map((id) => (
              <Option key={id} value={id}>
                {labels[id]}
              </Option>
            ))}
          </Select>
          {serviceIssue && (
            <button
              type="button"
              className="settings-mobile-service-jump"
              onClick={() => selectTopic("connections", true)}
              aria-label={t("settings.workspace.serviceIssue")}
            >
              <span className="settings-service-indicator" aria-hidden="true" />
            </button>
          )}
        </div>
      </aside>
      <div className="settings-workspace-main">
        <div className="settings-workspace-heading">
          {detail && (
            <button
              ref={back}
              type="button"
              className="settings-detail-back"
              aria-label={t("common.back")}
              onClick={closeDetail}
            >
              <IconChevronRight size={20} />
            </button>
          )}
          <h2 id="settings-workspace-title">{detail?.title ?? labels[topic]}</h2>
        </div>
        {error}
        {detail && (
          // biome-ignore lint/a11y/useSemanticElements: preserve baseline ARIA role
          <div
            className="settings-workspace-pane settings-manage-modal"
            role="region"
            aria-labelledby="settings-workspace-title"
          >
            {detail.body}
          </div>
        )}
        {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline ARIA role */}
        <div
          className="settings-workspace-pane"
          ref={content}
          hidden={detailOpen}
          onClickCapture={(event) => {
            if (event.target instanceof Element)
              lastTrigger.current = event.target.closest("button");
          }}
          role="region"
          aria-labelledby="settings-workspace-title"
        >
          {visibleTopics.map((id) => (
            <div className="settings-topic" key={id} data-topic={id} hidden={id !== topic}>
              {sections[id]}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
