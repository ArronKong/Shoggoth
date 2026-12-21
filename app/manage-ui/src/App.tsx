import ScrollBlur from "./components/ScrollBlur";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, type Location } from "react-router-dom";
import { useTranslation } from "react-i18next";
import i18next from "i18next";
import { useInspirationReturnTarget } from "./lib/inspiration-navigation";
import { pinnedPagePath, usePagePinNotice, usePinnedPages, type PageMetadata } from "./lib/pinnedPages";
import type { PinnedReportHost } from "./components/PinnedReportSlot";
import { useScrollFade } from "./lib/useScrollFade";
import { usePinnedPageReorder } from "./lib/usePinnedPageReorder";
import agentsIcon from "./assets/nav-icons/agents.svg";
import inspirationIcon from "./assets/nav-icons/inspiration.svg";
import chatIcon from "./assets/nav-icons/chat.svg";
import cronIcon from "./assets/nav-icons/cron.svg";
import dashboardIcon from "./assets/nav-icons/dashboard.svg";
import modelsIcon from "./assets/nav-icons/models.svg";
import pluginsIcon from "./assets/nav-icons/plugins.svg";
import settingsIcon from "./assets/nav-icons/settings.svg";
import skillsIcon from "./assets/nav-icons/skills.svg";
import tokenIcon from "./assets/nav-icons/token.svg";
import FusionLoader from "./components/FusionLoader";
import ScrollbarProvider from "./components/ScrollbarProvider";
import { useToast } from "./components/ui";
import UiResourceBoundary from "./components/UiResourceBoundary";
import OverlayBoundary from "./components/OverlayBoundary";
import { getConfig, getShoggothProductStatus, subscribeHealthCheckTrigger } from "./api/client";
import { useDebugEnabled } from "./components/debug/store";
import {
  INITIAL_AGENT_SERVICE_RESTART_STATE,
  observeAgentService,
  type AgentServiceHealthState,
} from "./lib/agentServiceRestart";
import { useNavigationRequest } from "./lib/navigation-guard";
import { runPageRefresh, useHasPageRefresh, usePageLoading } from "./lib/page-refresh";
import { NAV_ICON_COMPONENTS } from "./components/NavIcons";
import { installProductActivityListener } from "./lib/productTelemetry";
import { loadInspirationFonts } from "./pages/inspiration-fonts";

// Chat is loaded on its first visit, then App keeps that mounted instance across
// routes. A direct Dashboard/Settings launch therefore does not download the
// markdown/chat runtime, while leaving and returning to Chat still preserves its
// WebSocket/session state.
const navigationPages = {
  "/chat": () => import("./pages/ChatPage"),
  "/dashboard": () => import("./pages/DashboardPage"),
  "/inspirations": () => import("./pages/InspirationPage"),
  "/cron": () => import("./pages/CronPage"),
  "/agents": () => import("./pages/AgentsPage"),
  "/token": () => import("./pages/UsagePage"),
  "/models": () => import("./pages/ModelsPage"),
  "/skills": () => import("./pages/SkillsPage"),
  "/connectors": () => import("./pages/ConnectorsPage"),
  "/extensions": () => import("./pages/ExtensionsPage"),
  "/settings": () => import("./pages/SettingsPage"),
};

export function preloadNavigationPage(route: string) {
  const pathname = route.split(/[?#]/u, 1)[0] || "/";
  const key = pathname === "/" ? "/chat" : pathname;
  if (Object.hasOwn(navigationPages, key)) {
    // Speculation only loads the module. The router still owns navigation,
    // config changes, API reads and any error shown on the actual visit.
    void navigationPages[key as keyof typeof navigationPages]().catch(() => {});
  }
}

const ChatPage = lazy(navigationPages["/chat"]);
const DashboardPage = lazy(navigationPages["/dashboard"]);
const InspirationPage = lazy(async () => {
  const [page] = await Promise.all([navigationPages["/inspirations"](), loadInspirationFonts()]);
  return page;
});
const CronPage = lazy(navigationPages["/cron"]);
const PinnedPageView = lazy(() => import("./pages/PinnedPageView"));
const ComponentsPage = lazy(() => import("./pages/ComponentsPage"));
const TasksPage = lazy(() => import("./pages/FederatedTasksPage"));
const ModelsPage = lazy(navigationPages["/models"]);
const UsagePage = lazy(navigationPages["/token"]);
const SkillsPage = lazy(navigationPages["/skills"]);
const McpApprovalInbox = lazy(() => import("./components/McpApprovalInbox"));
const DebugInspector = lazy(() => import("./components/debug/DebugInspector"));
const SetupOverlay = lazy(() => import("./components/SetupOverlay"));
const Notifier = lazy(() => import("./components/Notifier"));
const AppUpdateReminder = lazy(() => import("./components/AppUpdateReminder"));
const SETUP_SEEN_KEY = "shoggoth.setup.seen";
function readSetupSeen(): boolean {
  try {
    // A changed loopback port or cleared web storage loses the local flag.
    // The preload still knows whether this installation completed onboarding.
    const host = (window as Window & { openclawDesktop?: { getConfig?: () => { setupCompleted?: boolean } } }).openclawDesktop;
    if (host?.getConfig?.()?.setupCompleted === true) return true;
    return window.localStorage.getItem(SETUP_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}
function SetupOverlayGate() {
  const [mountSetup, setMountSetup] = useState(() => !readSetupSeen());
  useEffect(() => {
    if (mountSetup) return;
    let alive = true;
    void getConfig()
      .then((cfg) => {
        if (alive && !cfg.setupCompletedAt && !cfg.token) setMountSetup(true);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [mountSetup]);
  return mountSetup ? <Suspense fallback={null}><SetupOverlay /></Suspense> : null;
}
const ConnectorsPage = lazy(async () => {
  const [page, { officialConnectorResources }] = await Promise.all([
    navigationPages["/connectors"](),
    import("./i18n/officialConnectorResources"),
  ]);
  for (const [language, officialConnectors] of Object.entries(officialConnectorResources)) {
    i18next.addResourceBundle(language, "translation", { officialConnectors }, true);
  }
  return page;
});
const ExtensionsPage = lazy(async () => {
  const [page, { nativeExtensionResources }] = await Promise.all([
    navigationPages["/extensions"](),
    import("./i18n/nativeExtensionResources"),
  ]);
  for (const [language, nativeExtensions] of Object.entries(nativeExtensionResources)) {
    i18next.addResourceBundle(language, "translation", { nativeExtensions }, true);
  }
  return page;
});
const CliPage = lazy(() => import("./pages/CliPage"));
const AgentsPage = lazy(navigationPages["/agents"]);
const GlassLab = lazy(() => import("./pages/GlassLab"));
const TurnLabPage = lazy(() => import("./pages/turnlab/TurnLabPage"));
const SettingsPage = lazy(navigationPages["/settings"]);

type NavEntry = { to: string; labelKey: string; iconSrc: string };

// 顶部导航顺序 = Figma 7036:1497 自上而下。
// 看板暂时移出主导航；/tasks 页面及内部深链保留，恢复步骤见 docs/kanban-resume.md。
// 玻璃实验台暂时移出主导航；保留 /glass 页面，方便后续恢复入口。
// 本版本暂时隐藏 CLI 导航入口；保留 /cli 页面，方便后续恢复入口。
// 组件展厅暂时移出主导航；保留 /components 页面，方便后续恢复入口。
// 插件暂时移出主导航，保留已安装插件的管理和详情深链。
const PRIMARY_NAV: NavEntry[] = [
  { to: "/dashboard", labelKey: "nav.dashboard", iconSrc: dashboardIcon },
  { to: "/chat", labelKey: "nav.chat", iconSrc: chatIcon },
  { to: "/inspirations", labelKey: "nav.inspiration", iconSrc: inspirationIcon },
  { to: "/cron", labelKey: "nav.cron", iconSrc: cronIcon },
  { to: "/agents", labelKey: "nav.agents", iconSrc: agentsIcon },
  { to: "/token", labelKey: "nav.token", iconSrc: tokenIcon },
  { to: "/models", labelKey: "nav.models", iconSrc: modelsIcon },
  { to: "/skills", labelKey: "nav.skills", iconSrc: skillsIcon },
  { to: "/connectors", labelKey: "nav.connectors", iconSrc: pluginsIcon },
];

// 设置入口固定在导航栏底部，匹配 Figma 中独立贴底的齿轮按钮。
const BOTTOM_NAV: NavEntry[] = [{ to: "/settings", labelKey: "nav.settings", iconSrc: settingsIcon }];

// 选中态的黄色圆背景不再由 .nav-link.active 自己画，而是这一颗在导航项之间「流」过去
// （R236，与 PillTabs R235 同一套运动语言，参数也同一组）：外层管位移、内层管形变，
// 形变以「前缘」为 transform-origin —— 前缘先冲到位、尾巴被拖在后面再收回。
// 全程只动 transform（合成层），不碰布局；导航栏在每个页面上都常驻，不能拖累重页面。
const BLOB_SIZE = 40; // 与 .nav-link 同宽高
const BLOB_LEAD_MS = 250; // 前缘（位移）到位
const BLOB_LAG_MS = 330; // 尾巴收回 = 整体完成
const BLOB_LEAD_EASE = "cubic-bezier(0.22, 0.61, 0.36, 1)";
const BLOB_STRETCH = 0.32; // 拉长量 = 行程的 32%（PillTabs 两条边的最大进度差）
const BLOB_STRETCH_MAX = 34; // px。导航项跨度能到 500px+，不封顶会拉成一条黄带
const BLOB_NARROW = 0.34; // 纵向拉多长，横向按比例收多窄（体积守恒的错觉）

function NavActiveBlob({ pinCount }: { pinCount: number }) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const prevY = useRef<number | null>(null);
  const running = useRef<Animation[]>([]);
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const fill = fillRef.current;
    if (!wrap || !fill) return;
    const nav = wrap.parentElement;
    if (!nav) return;

    const primary = nav.querySelector<HTMLElement>(".nav-primary");
    const scroller = nav.querySelector<HTMLElement>(".nav-pinned");
    const place = (animate: boolean) => {
      const active = nav.querySelector<HTMLElement>(".nav-link.active");
      if (!active) {
        wrap.style.opacity = "0";
        prevY.current = null;
        return;
      }
      const viewport = scroller?.contains(active) ? scroller : null;
      const y = active.offsetTop + (active.offsetHeight - BLOB_SIZE) / 2 - (viewport?.scrollTop ?? 0);
      const clipTop = viewport ? viewport.offsetTop - y : 0;
      const clipBottom = viewport ? y + BLOB_SIZE - viewport.offsetTop - viewport.clientHeight : 0;
      wrap.style.opacity = clipTop >= BLOB_SIZE || clipBottom >= BLOB_SIZE ? "0" : "1";
      // 把选中态的阴影也裁在滚动区域内，避免它在渐隐边缘外重新出现。
      wrap.style.clipPath = viewport && viewport.scrollHeight > viewport.clientHeight
        ? `inset(${clipTop}px -12px ${clipBottom}px)` : "";
      const from = prevY.current;
      prevY.current = y;
      wrap.style.transform = `translateY(${y}px)`;
      if (!animate || from === null || from === y) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

      running.current.forEach((a) => a.cancel());
      const down = y > from;
      const stretch = Math.min(Math.abs(y - from) * BLOB_STRETCH, BLOB_STRETCH_MAX);
      const sy = (BLOB_SIZE + stretch) / BLOB_SIZE;
      const sx = 1 - (sy - 1) * BLOB_NARROW;
      // 原点放在前缘：拉长时只往「来的方向」长出去 = 尾巴，前缘始终跟着位移曲线。
      fill.style.transformOrigin = down ? "center bottom" : "center top";
      running.current = [
        wrap.animate(
          [{ transform: `translateY(${from}px)` }, { transform: `translateY(${y}px)` }],
          { duration: BLOB_LEAD_MS, easing: BLOB_LEAD_EASE },
        ),
        fill.animate(
          [
            { transform: "scaleY(1) scaleX(1)" },
            { transform: `scaleY(${sy}) scaleX(${sx})`, offset: 0.19 },
            { transform: "scaleY(1) scaleX(1)" },
          ],
          { duration: BLOB_LAG_MS, easing: "ease-in-out" },
        ),
      ];
    };

    const selected = scroller?.querySelector<HTMLElement>(".nav-link.active");
    selected?.scrollIntoView({ block: "nearest" });
    const onScroll = () => {
      running.current.forEach(a => a.cancel());
      place(false);
    };
    scroller?.addEventListener("scroll", onScroll);
    const pinMoves = new MutationObserver(onScroll);
    if (scroller) pinMoves.observe(scroller, { childList: true });
    place(true);
    const ro = new ResizeObserver(() => {
      if (scroller) {
        nav.style.setProperty("--pin-list-top", `${scroller.offsetTop}px`);
        nav.style.setProperty("--pin-list-height", `${scroller.clientHeight}px`);
      }
      place(false);
    });
    ro.observe(nav);
    // 窄窗页头或底部更新按钮可改变图标组的位置，而导航栏的外框尺寸不变。
    if (primary) ro.observe(primary);
    if (scroller) ro.observe(scroller);
    return () => {
      ro.disconnect();
      pinMoves.disconnect();
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [pathname, pinCount]);

  return (
    <span className="nav-blob" ref={wrapRef} aria-hidden="true">
      <span className="nav-blob-fill" ref={fillRef} />
    </span>
  );
}

// 刷新反馈至少播满这么久；数据没变化时这段动画就是唯一的可见反馈（R371）。
// 1200ms 是**动画契约的基准周期**，不是随手取的数：styles.css 里每个图标动画的周期
// 都是它的整数分之一（1200 / 600 / 400 / 300），且首尾关键帧都等于静止态——两条合起来
// 保证动画停下的那一刻正好落在原位，不会跳一下（R373 用户要求）。改这个数就要同步
// 复核那一整组周期。
const SPIN_MS = 1200;
const AGENT_SERVICE_STATUS_POLL_MS = 5_000;

// 统一渲染图标按钮，避免导航项之间的尺寸和可访问性属性漂移。
// 再点一次已选中的那颗 = 刷新本页数据（R361：全站唯一刷新入口，页面上不再各摆
// 一颗刷新按钮）。查 lib/page-refresh 的登记表，跑完弹右上角 toast；没登记的页
//（玻璃/组件这类无数据自建页）静默无操作。刷新同样过 requestNavigation
// 这道门，白拿「有页面正在提交就阻断 + 有未保存改动先确认」两条现成保护。
function GuardedNavLink({ entry, label, pinId, pinNoticeAnchor }: {
  entry: { to: string; iconSrc?: string }; label: string; pinId?: string; pinNoticeAnchor?: Ref<HTMLAnchorElement>;
}) {
  const { t } = useTranslation();
  const requestNavigation = useNavigationRequest();
  const toast = useToast();
  const { pathname, search } = useLocation();
  const inspirationDestination = useInspirationReturnTarget(pathname, search);
  const destination = entry.to === "/inspirations" ? inspirationDestination : entry.to;
  const busyRef = useRef(false);
  const hoverPreload = useRef<number>();
  const [minPlay, setMinPlay] = useState(false);
  // "/" 会被重定向到 /chat，两者都算聊天页的「当前」态。
  const isCurrent = pathname === entry.to || (entry.to === "/chat" && pathname === "/");
  const refreshable = useHasPageRefresh(entry.to);
  const InlineIcon = NAV_ICON_COMPONENTS[entry.to];
  // 页面自报的加载态。只在「当前页」采信：ChatPage 在路由间常驻不卸载，它后台的
  // 加载不该让聊天图标在别的页面上自己动起来。
  const pageLoading = usePageLoading(entry.to);
  const minPlayTimerRef = useRef<number | null>(null);
  const minPlayGenerationRef = useRef(0);

  // 最短播放只有一份 timer 所有权；新一代开始或离页时，旧回调不得再改写 minPlay。
  const clearMinPlayTimer = useCallback(() => {
    if (minPlayTimerRef.current !== null) {
      window.clearTimeout(minPlayTimerRef.current);
      minPlayTimerRef.current = null;
    }
  }, []);
  const beginMinPlay = useCallback((): number => {
    const generation = minPlayGenerationRef.current + 1;
    minPlayGenerationRef.current = generation;
    clearMinPlayTimer();
    setMinPlay(true);
    return generation;
  }, [clearMinPlayTimer]);
  const finishMinPlay = useCallback((generation: number, startedAt: number) => {
    if (minPlayGenerationRef.current !== generation) return;
    clearMinPlayTimer();
    minPlayTimerRef.current = window.setTimeout(() => {
      if (minPlayGenerationRef.current !== generation) return;
      minPlayTimerRef.current = null;
      setMinPlay(false);
    }, Math.max(0, SPIN_MS - (Date.now() - startedAt)));
  }, [clearMinPlayTimer]);
  const cancelMinPlay = useCallback(() => {
    minPlayGenerationRef.current += 1;
    clearMinPlayTimer();
    setMinPlay(false);
  }, [clearMinPlayTimer]);

  // GuardedNavLink 平时常驻，但 App 卸载时仍要作废异步刷新留下的完成回调。
  useEffect(() => () => {
    minPlayGenerationRef.current += 1;
    clearMinPlayTimer();
    window.clearTimeout(hoverPreload.current);
  }, [clearMinPlayTimer]);

  // 切到这一页就播一轮（R373 用户定案：切 tab 也要有反馈）。数据还没到位的话，
  // pageLoading 会接着把动画撑住，直到加载完成——「快页闪一下、慢页一直转」是同一套
  // 逻辑的两种表现，不需要各写一份。
  useEffect(() => {
    if (!isCurrent) {
      cancelMinPlay();
      return;
    }
    const startedAt = Date.now();
    const generation = beginMinPlay();
    finishMinPlay(generation, startedAt);
    return () => {
      // 若手动刷新已接管播放代次，这个进页 effect 的 cleanup 不能误清新的 timer。
      if (minPlayGenerationRef.current !== generation) return;
      minPlayGenerationRef.current += 1;
      clearMinPlayTimer();
    };
  }, [beginMinPlay, cancelMinPlay, clearMinPlayTimer, finishMinPlay, isCurrent]);

  const wantSpin = minPlay || (isCurrent && pageLoading);
  const [spinning, setSpinning] = useState(false);
  const spinStartRef = useRef(0);

  // 收尾必须落在**整轮边界**上。加载结束的时刻不由我们决定，直接摘 class 会把动画掐死
  // 在任意角度——那同样是跳跃，只是触发条件比「一次动画」隐蔽。所有动画周期都整除
  // SPIN_MS，所以「播放已进行的时长 % SPIN_MS == 0」这一刻它们全都在自己的整轮边界上，
  // 一次对齐通吃十个图标。
  useEffect(() => {
    if (wantSpin) {
      if (!spinning) {
        spinStartRef.current = Date.now();
        setSpinning(true);
      }
      return;
    }
    if (!spinning) return;
    const elapsed = Date.now() - spinStartRef.current;
    const timer = window.setTimeout(
      () => setSpinning(false),
      (SPIN_MS - (elapsed % SPIN_MS)) % SPIN_MS,
    );
    return () => window.clearTimeout(timer);
  }, [wantSpin, spinning]);

  const refreshHere = () => {
    if (busyRef.current) return; // 刷新途中连点：忽略，别叠 toast
    const running = runPageRefresh(entry.to);
    if (!running) return;
    busyRef.current = true;
    const startedAt = Date.now();
    const generation = beginMinPlay();
    void running
      .then(
        () => toast.success(t("common.refreshed")),
        (e: unknown) =>
          toast.error(t("common.refreshFailed", { msg: e instanceof Error ? e.message : String(e) })),
      )
      .finally(() => {
        busyRef.current = false;
        // 至少播满一轮再停：后端数据本来就没变时，这段动画是「确实刷了」唯一的可见
        // 证据（否则页面一动不动，用户只能怀疑刷新是假的）。
        finishMinPlay(generation, startedAt);
      });
  };

  return (
    <NavLink
      key={entry.to}
      to={destination}
      onPointerEnter={event => {
        if (!isCurrent && !pinId && event.pointerType === "mouse" && !event.buttons) {
          hoverPreload.current = window.setTimeout(() => preloadNavigationPage(entry.to), 100);
        }
      }}
      onPointerLeave={() => window.clearTimeout(hoverPreload.current)}
      onPointerDown={event => { if (!isCurrent && event.button === 0) preloadNavigationPage(entry.to); }}
      onFocus={() => { if (!isCurrent) preloadNavigationPage(entry.to); }}
      ref={pinNoticeAnchor}
      data-pin-id={pinId}
      draggable={pinId ? false : undefined}
      aria-keyshortcuts={pinId ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      aria-description={pinId ? [isCurrent && refreshable && t("nav.clickToRefresh"), t("chat.pageArtifact.reorderPin")].filter(Boolean).join(" · ") : undefined}
      caseSensitive={!entry.iconSrc}
      className={({ isActive }) =>
        `nav-link${isActive ? " active" : ""}${spinning ? " is-refreshing" : ""}`
      }
      aria-label={label}
      title={pinId ? undefined : isCurrent && refreshable ? `${label} · ${t("nav.clickToRefresh")}` : label}
      onClick={(event) => {
        event.preventDefault();
        requestNavigation(isCurrent ? refreshHere : destination);
      }}
    >
      {/* 有专属刷新动画的图标走内联 SVG（外部 CSS 才够得到内部节点）；其余仍是
          <img>，靠 styles.css 里 `img.nav-icon` 的整体旋转（定时任务/设置）。 */}
      {InlineIcon ? (
        <InlineIcon className="nav-icon" />
      ) : entry.iconSrc ? (
        <img className="nav-icon" src={entry.iconSrc} alt="" aria-hidden="true" />
      ) : (
        <svg className="nav-icon" viewBox="0 0 40 40" aria-hidden="true" fill="none">
          <path d="M14 11h8l5 5v11.5a1.5 1.5 0 0 1-1.5 1.5h-11a1.5 1.5 0 0 1-1.5-1.5v-15a1.5 1.5 0 0 1 1.5-1.5Z M22 11v5h5"
            stroke="black" strokeLinejoin="round" />
          <text x="20" y="25" textAnchor="middle" fontSize="9" fontWeight="600" fill="black">{Array.from(label)[0]}</text>
        </svg>
      )}
    </NavLink>
  );
}

function pagePinNoticeTitle(title: string) {
  const limit = 20;
  const characters = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title), part => part.segment);
  return characters.length > limit ? characters.slice(0, limit).join("") + "…" : title;
}

function PinnedPageLinks({ pages, label }: { pages: PageMetadata[]; label: string }) {
  const fade = useScrollFade(true, pages.length, false);
  const { t } = useTranslation();
  const toast = useToast();
  const reorder = usePinnedPageReorder(() => toast.error(t("chat.pageArtifact.pinFailed")));
  const justPinnedId = usePagePinNotice();
  const [hoveredId, setHoveredId] = useState<string>();
  const hoveredPage = pages.find(page => page.id === hoveredId);
  const noticePage = hoveredPage ?? pages.find(page => page.id === justPinnedId);
  const revealNewPin = !!noticePage && !hoveredPage;
  const noticeAnchor = useRef<HTMLAnchorElement>(null);
  const noticePill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const anchor = noticeAnchor.current;
    const pill = noticePill.current;
    const list = anchor?.parentElement;
    if (!anchor || !pill || !list) return;
    if (revealNewPin) anchor.scrollIntoView({ block: "nearest", inline: "nearest" });
    const place = () => {
      const icon = anchor.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      const center = icon.top + icon.height / 2;
      pill.style.top = `${center}px`;
      pill.style.visibility = center >= viewport.top && center <= viewport.bottom ? "visible" : "hidden";
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(list);
    list.addEventListener("scroll", place);
    return () => {
      resize.disconnect();
      list.removeEventListener("scroll", place);
    };
  }, [noticePage?.id, revealNewPin, pages]);

  if (!pages.length) return null;
  return (
    <>
      <div className="nav-pin-divider" aria-hidden="true" />
      <div className="nav-pinned" role="group" aria-label={label} {...fade} {...reorder}
        onPointerOver={event => {
          if (event.pointerType === "mouse" && !event.buttons) {
            setHoveredId((event.target as Element).closest<HTMLElement>("[data-pin-id]")?.dataset.pinId);
          }
        }}
        onPointerLeave={() => setHoveredId(undefined)}>
        {pages.map(page => <GuardedNavLink key={page.id} pinId={page.id} entry={{ to: pinnedPagePath(page.id) }}
          label={page.title} pinNoticeAnchor={page.id === noticePage?.id ? noticeAnchor : undefined} />)}
      </div>
      {noticePage && createPortal(
        <span className="nav-pin-notice" ref={noticePill} aria-hidden="true">{pagePinNoticeTitle(noticePage.title)}</span>,
        document.body,
      )}
    </>
  );
}

// App 只负责壳层和路由，页面功能保持原有组件实现。
export default function App() {
  const { t } = useTranslation();
  const pinnedPages = usePinnedPages();
  const toast = useToast();
  const debugOn = useDebugEnabled();
  useEffect(installProductActivityListener, []);
  const agentServiceRestartState = useRef(INITIAL_AGENT_SERVICE_RESTART_STATE);
  const [agentServiceHealth, setAgentServiceHealth] = useState<AgentServiceHealthState>("healthy");
  const [retryingServiceStatus, setRetryingServiceStatus] = useState(false);
  const pollServiceStatusRef = useRef<((options?: { force?: boolean; manual?: boolean }) => Promise<void>) | null>(null);
  const [serviceNeedsApplicationsFolder, setServiceNeedsApplicationsFolder] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const sample = async (options?: { force?: boolean; manual?: boolean }) => {
      if (inFlight || (!options?.force && document.visibilityState !== "visible")) return;
      inFlight = true;
      if (options?.manual) setRetryingServiceStatus(true);
      try {
        const status = await getShoggothProductStatus(AbortSignal.timeout(10_000));
        if (cancelled) return;
        setServiceNeedsApplicationsFolder(status.service?.healthy === false && status.background?.supported === false
          && status.background.reason === "unstable-install-location");
        const observed = observeAgentService(agentServiceRestartState.current, status.service, status.background);
        agentServiceRestartState.current = observed.state;
        setAgentServiceHealth(observed.health);
        if (observed.notice === "recovering") toast.error(t("common.agentServiceRecovering"));
        else if (observed.notice === "restarted") toast.info(t("common.agentServiceRestarted"));
      } catch {
        if (cancelled) return;
        const observed = observeAgentService(agentServiceRestartState.current, null);
        agentServiceRestartState.current = observed.state;
        setAgentServiceHealth(observed.health);
        if (observed.notice === "recovering") toast.error(t("common.agentServiceRecovering"));
      } finally {
        inFlight = false;
        if (!cancelled && options?.manual) setRetryingServiceStatus(false);
      }
    };
    pollServiceStatusRef.current = sample;
    void sample();
    const interval = window.setInterval(() => void sample(), AGENT_SERVICE_STATUS_POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void sample(); };
    document.addEventListener("visibilitychange", onVisible);
    const stopHealthTrigger = typeof subscribeHealthCheckTrigger === "function"
      ? subscribeHealthCheckTrigger(() => { void sample(); })
      : undefined;
    return () => {
      cancelled = true;
      pollServiceStatusRef.current = null;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      stopHealthTrigger?.();
    };
  }, [t, toast]);
  const handleRetryServiceStatus = useCallback(() => {
    void pollServiceStatusRef.current?.({ force: true, manual: true });
  }, []);
  // ChatPage 在路由间保活：切到别的功能时只隐藏不卸载，WS 连接与列表/排序等内存态全部冻结，
  // 切回零重建（不再重拉 sessions.list / chat.history，左侧列表也不会重排跳动）。其余页面仍按需挂载/卸载。
  const [deferredShellReady, setDeferredShellReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDeferredShellReady(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  const location = useLocation();
  const navigate = useNavigate();
  const settingsOpen = location.pathname === "/settings";
  const lastPage = useRef<Location | null>(null);
  useLayoutEffect(() => {
    if (!settingsOpen) lastPage.current = location;
  }, [location, settingsOpen]);
  const historyBackground = (location.state as { settingsBackground?: Location } | null)?.settingsBackground;
  const pageLocation = settingsOpen ? historyBackground ?? lastPage.current : location;
  const onChat = pageLocation?.pathname === "/chat" || pageLocation?.pathname === "/";
  const [keepSettings, setKeepSettings] = useState(settingsOpen);
  useEffect(() => {
    if (settingsOpen) setKeepSettings(true);
  }, [settingsOpen]);
  const closeSettings = () => {
    if (historyBackground) navigate(-1);
    else navigate(pageLocation ?? "/chat", { replace: true, state: pageLocation?.state });
  };
  const [reportHost, setReportHost] = useState<PinnedReportHost | null>(null);
  const pinnedReport = reportHost && pageLocation?.pathname === pinnedPagePath(reportHost.pageId) ? reportHost : null;
  const needsChat = onChat || !!pinnedReport;
  const [chatMounted, setChatMounted] = useState(needsChat);
  const [chatRecoveryKey, setChatRecoveryKey] = useState(0);
  const chatCrashedRef = useRef(false);
  const prevOnChatRef = useRef(onChat);
  useEffect(() => {
    const wasOnChat = prevOnChatRef.current;
    prevOnChatRef.current = onChat;
    if (needsChat) setChatMounted(true);
    if (onChat && !wasOnChat && chatCrashedRef.current) {
      chatCrashedRef.current = false;
      setChatRecoveryKey((current) => current + 1);
    }
  }, [needsChat, onChat]);
  const handleChatBoundaryError = useCallback(() => {
    chatCrashedRef.current = true;
  }, []);
  const handleChatBoundaryRetry = useCallback(() => {
    chatCrashedRef.current = false;
    setChatRecoveryKey((current) => current + 1);
  }, []);
  // Electron 菜单「设置连接…」经 preload 的 onNavigate 桥送进来一个应用内路径
  //（原生 gateway-config 弹窗已退役，连接设置只有设置页一处）。
  const requestNavigation = useNavigationRequest();
  useEffect(() => {
    const host = (window as unknown as { openclawDesktop?: { onNavigate?: (cb: (p: string) => void) => () => void } })
      .openclawDesktop;
    if (!host?.onNavigate) return;
    return host.onNavigate((p) => {
      if (typeof p === "string" && p.startsWith("/")) requestNavigation(p);
    });
  }, [requestNavigation]);
  return (
    <div className="app">
      <ScrollbarProvider />
      <OverlayBoundary name="Notifier">
        {deferredShellReady && <Suspense fallback={null}><Notifier /></Suspense>}
      </OverlayBoundary>
      <OverlayBoundary name="SetupOverlayGate">
        <SetupOverlayGate />
      </OverlayBoundary>
      <OverlayBoundary name="DebugInspector">
        {debugOn && <Suspense fallback={null}><DebugInspector /></Suspense>}
      </OverlayBoundary>
      <aside className="sidebar" aria-label={t("a11y.mainNav")}>
        <nav className="nav" aria-label={t("a11y.mainNav")}>
          <NavActiveBlob pinCount={pinnedPages.length} />
          <div className={pinnedPages.length ? "nav-primary nav-primary-with-pins" : "nav-primary"}>
            <div className="nav-primary-links">
              {PRIMARY_NAV.map(entry => <GuardedNavLink key={entry.to} entry={entry} label={t(entry.labelKey)} />)}
            </div>
            <PinnedPageLinks pages={pinnedPages} label={t("chat.pageArtifact.pinnedPages")} />
          </div>
          <div className="nav-bottom">
            <OverlayBoundary name="AppUpdateReminder">
              {deferredShellReady && <Suspense fallback={null}><AppUpdateReminder /></Suspense>}
            </OverlayBoundary>
            {BOTTOM_NAV.map((entry) => <GuardedNavLink key={entry.to} entry={entry} label={t(entry.labelKey)} />)}
          </div>
        </nav>
      </aside>
      <OverlayBoundary name="McpApprovalInbox">
        <Suspense fallback={null}><McpApprovalInbox /></Suspense>
      </OverlayBoundary>
      <main className="content">
        {agentServiceHealth === "outage" && (
          <div className="service-outage-banner" role="status" aria-live="polite" data-testid="service-outage-banner">
            <div className="service-outage-banner__body">
              <svg className="service-outage-banner__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" x2="12" y1="9" y2="13" />
                <line x1="12" x2="12.01" y1="17" y2="17" />
              </svg>
              <p className="service-outage-banner__text">
                <span className="service-outage-banner__primary">{t("common.agentServiceRecovering")}</span>
                <span className="service-outage-banner__secondary">{t("common.reconnectingAutomatically")}</span>
              </p>
            </div>
            <button
              type="button"
              className="service-outage-banner__retry"
              disabled={retryingServiceStatus}
              onClick={handleRetryServiceStatus}
            >
              {t("common.retryNow")}
            </button>
          </div>
        )}
        {/* 常驻保活：display:contents 让 .chat-shell 仍是 .content 的直接子（不破坏其 grid/flex 布局），隐藏时彻底不占位。 */}
        {(chatMounted || needsChat) && (
          <div style={{ display: onChat ? "contents" : "none" }}>
            <UiResourceBoundary
              resetKey={`/chat:${chatRecoveryKey}`}
              onError={handleChatBoundaryError}
              onRetry={handleChatBoundaryRetry}
            >
              <Suspense fallback={onChat ? <div className="page page-loading"><FusionLoader ariaLabel={t("common.loading")} /></div> : null}>
                <ChatPage serviceNeedsApplicationsFolder={serviceNeedsApplicationsFolder} pinnedReport={pinnedReport} />
              </Suspense>
            </UiResourceBoundary>
          </div>
        )}
        {pageLocation && <UiResourceBoundary resetKey={pageLocation.pathname}>
          <Suspense fallback={<div className="page page-loading"><FusionLoader ariaLabel={t("common.loading")} /></div>}>
            <Routes location={pageLocation}>
              <Route path="/" element={<Navigate to="/chat" replace />} />
              {/* /chat 由上方常驻渲染；此处占位，避免 * 兜底把 /chat 重定向成死循环。 */}
              <Route path="/chat" element={null} />
              <Route path="/pinned-pages/:pageId" element={<PinnedPageView registerChat={setReportHost} />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/inspirations" element={<InspirationPage />} />
              <Route
                path="/cron"
                element={
                  <div className="page">
                    <CronPage />
                  </div>
                }
              />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/agents" element={<AgentsPage />} />
              <Route path="/token" element={<UsagePage />} />
              <Route path="/skills" element={<SkillsPage />} />
              <Route path="/connectors" element={<ConnectorsPage />} />
              <Route path="/extensions" element={<ExtensionsPage />} />
              <Route path="/extensions/:extensionId" element={<ExtensionsPage />} />
              <Route path="/plugins/*" element={<Navigate to="/connectors?legacy=1" replace />} />
              <Route path="/cli" element={<CliPage />} />
              <Route path="/models" element={<ModelsPage />} />
              <Route path="/glass" element={<GlassLab />} />
              <Route path="/components" element={<ComponentsPage />} />
              {/* Turn Lab:回合过程可视化的临时演示页 —— 故意不进 PRIMARY_NAV(隐藏路由,直达 #/turnlab)。 */}
              <Route path="/turnlab" element={<TurnLabPage />} />
              <Route path="*" element={<Navigate to="/chat" replace />} />
            </Routes>
          </Suspense>
        </UiResourceBoundary>}
      </main>
      {!onChat && <ScrollBlur className="page-scroll-blur" />}
      {(settingsOpen || keepSettings) && (
        <UiResourceBoundary resetKey="/settings">
          <Suspense fallback={null}>
            <SettingsPage open={settingsOpen} onClose={closeSettings}
              onOpenChangeComplete={(open) => { if (!open) setKeepSettings(false); }} />
          </Suspense>
        </UiResourceBoundary>
      )}
    </div>
  );
}
