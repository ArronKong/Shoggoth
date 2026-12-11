import { useRef, type ReactNode } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useOptionalNavigationRequest } from "../lib/navigation-guard";
import { runPageRefresh, useHasPageRefresh, usePageLoading } from "../lib/page-refresh";
import { useToast } from "./ui";
import styles from "./PageHead.module.css";

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      className={`page-head-refresh-icon ${styles.refreshIcon}${spinning ? ` ${styles.refreshIconSpin}` : ""}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      aria-hidden="true"
    >
      <path
        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PageHeadRefreshAction() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const requestNavigation = useOptionalNavigationRequest();
  const toast = useToast();
  const refreshable = useHasPageRefresh(pathname);
  const loading = usePageLoading(pathname);
  const busyRef = useRef(false);

  if (!refreshable) return null;

  const refreshHere = () => {
    if (busyRef.current) return;
    const running = runPageRefresh(pathname);
    if (!running) return;
    busyRef.current = true;
    void running
      .then(
        () => toast.success(t("common.refreshed")),
        (e: unknown) =>
          toast.error(t("common.refreshFailed", { msg: e instanceof Error ? e.message : String(e) })),
      )
      .finally(() => {
        busyRef.current = false;
      });
  };

  return (
    <button
      type="button"
      className={`btn-secondary btn-sm page-head-refresh ${styles.refreshBtn}`}
      disabled={loading}
      aria-busy={loading || undefined}
      onClick={() => {
        if (requestNavigation) {
          requestNavigation(refreshHere);
        } else {
          refreshHere();
        }
      }}
    >
      <RefreshIcon spinning={loading} />
      <span>{loading ? t("common.refreshing") : t("common.refresh")}</span>
    </button>
  );
}

function PageHeadActions({ actions }: { actions?: ReactNode }) {
  const inRouter = useInRouterContext();
  if (!inRouter) {
    return actions != null ? <div className={`page-head-actions ${styles.actions}`}>{actions}</div> : null;
  }
  return <RouterPageHeadActions actions={actions} />;
}

function RouterPageHeadActions({ actions }: { actions?: ReactNode }) {
  const { pathname } = useLocation();
  const refreshable = useHasPageRefresh(pathname);
  if (actions == null && !refreshable) return null;
  return (
    <div className={`page-head-actions ${styles.actions}`}>
      {actions}
      {refreshable && <PageHeadRefreshAction />}
    </div>
  );
}

// 全站统一页头：左标题 + 副标题，右侧动作槽（Kanban/CLI/设置对齐后的 topbar 结构）。
// 除 module 类外挂全局锚点类 page-head*，页面级皮肤可按域覆盖（如设置页把
// actions 里的按钮胶囊化），不必穿透 CSS Module。
export function PageHead({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className={`page-head ${styles.head}`}>
      <div className={`page-head-titles ${styles.titles}`}>
        <h1 className={`page-head-title ${styles.title}`}>{title}</h1>
        {subtitle != null && <div className={`page-head-subtitle ${styles.subtitle}`}>{subtitle}</div>}
      </div>
      <PageHeadActions actions={actions} />
    </header>
  );
}
