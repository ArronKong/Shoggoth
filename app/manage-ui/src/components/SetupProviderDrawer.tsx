import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShoggothProviderSnapshot } from "../types";
import { CustomEndpointForm } from "./CustomEndpointForm";
import { ShoggothProviderSetup } from "./ShoggothProviderSetup";
import styles from "./SetupProviderDrawer.module.css";

type DrawerTab = "builtin" | "custom";

export default function SetupProviderDrawer({
  snapshot,
  onClose,
  onBuiltInConfigured,
  onCustomEndpointConfigured,
}: {
  snapshot: ShoggothProviderSnapshot | null;
  onClose: () => void;
  onBuiltInConfigured: () => Promise<void>;
  onCustomEndpointConfigured: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<DrawerTab>("builtin");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const profileId = snapshot?.profile?.id ?? null;

  return (
    <aside
      className={styles.drawer}
      data-setup-drawer="true"
      aria-labelledby="setup-drawer-title"
    >
      <div className={styles.header}>
        <h2 id="setup-drawer-title" className={styles.title}>
          {t("setup.configureShoggoth")}
        </h2>
        <button
          type="button"
          className={styles.closeBtn}
          aria-label={t("common.close")}
          onClick={onClose}
        >
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>

      <div className={styles.tabsWrap}>
        <div className={styles.tablist} role="tablist" aria-label={t("setup.configureShoggoth")}>
          <button
            type="button"
            role="tab"
            id="setup-tab-builtin"
            aria-selected={tab === "builtin"}
            aria-controls="setup-panel-builtin"
            className={`${styles.tab}${tab === "builtin" ? ` ${styles.tabActive}` : ""}`}
            onClick={() => setTab("builtin")}
          >
            {t("setup.builtinProviders")}
          </button>
          <button
            type="button"
            role="tab"
            id="setup-tab-custom"
            aria-selected={tab === "custom"}
            aria-controls="setup-panel-custom"
            className={`${styles.tab}${tab === "custom" ? ` ${styles.tabActive}` : ""}`}
            onClick={() => setTab("custom")}
          >
            {t("setup.customEndpoint")}
          </button>
        </div>
      </div>

      <div className={styles.body}>
        {tab === "builtin" ? (
          <div
            role="tabpanel"
            id="setup-panel-builtin"
            aria-labelledby="setup-tab-builtin"
            className={styles.panel}
          >
            <ShoggothProviderSetup
              snapshot={snapshot}
              profileId={profileId}
              onConfigured={onBuiltInConfigured}
            />
          </div>
        ) : (
          <div
            role="tabpanel"
            id="setup-panel-custom"
            aria-labelledby="setup-tab-custom"
            className={styles.panel}
          >
            <CustomEndpointForm
              profileId={profileId}
              onConfigured={onCustomEndpointConfigured}
            />
          </div>
        )}
      </div>

      <div className={styles.footer}>
        <button type="button" className={styles.notNowBtn} onClick={onClose}>
          {t("setup.skip")}
        </button>
      </div>
    </aside>
  );
}
