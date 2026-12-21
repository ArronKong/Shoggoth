import { lazy, Suspense, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import FilterTabs from "../components/FilterTabs";
import { usePageCacheRevision } from "../lib/usePageCache";
import ImmersiveOverlay from "./immersive/ImmersiveOverlay";
import styles from "./ChatAgentTasks.module.css";

const FollowUps = lazy(() => import("./ChatFollowUps"));

// Keep the existing Cron view mounted, including its scroll position and editor.
// Follow-ups are not fetched until explicitly requested.
export default function ChatAgentTasks({
  backendId,
  agentId,
  connected,
  immersive,
  onClose,
  children,
}: {
  backendId: string;
  agentId: string;
  connected: boolean;
  immersive?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState("cron");
  const [visited, setVisited] = useState(false);
  const revision = usePageCacheRevision();
  const cron = t("chat.agentPanelCron");
  const follow = t("chat.followUp.tab");
  const moveTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    const index =
      event.key === "Home" ? 0 : event.key === "End" ? 1 : event.target === buttons[0] ? 1 : 0;
    event.preventDefault();
    buttons[index].focus();
    buttons[index].click();
  };
  const tabs = (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    <div className={immersive ? styles.glassTabs : styles.tabs} onKeyDown={moveTab}>
      <FilterTabs
        ariaLabel={cron}
        value={tab}
        onChange={(value) => {
          if (value === "follow-ups") setVisited(true);
          setTab(value);
        }}
        scrollable
        items={[
          { value: "cron", label: cron },
          { value: "follow-ups", label: follow },
        ]}
      />
    </div>
  );
  const panels = (
    <>
      <div className={styles.pane} role="tabpanel" aria-label={cron} hidden={tab !== "cron"}>
        {children}
      </div>
      <div
        className={styles.pane}
        role="tabpanel"
        aria-label={follow}
        hidden={tab !== "follow-ups"}
        data-immersive={!!immersive}
      >
        {visited && (
          <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
            <FollowUps
              key={JSON.stringify([revision, backendId, agentId])}
              active={tab === "follow-ups"}
              connected={connected}
              backendId={backendId}
              agentId={agentId}
              onClose={onClose}
            />
          </Suspense>
        )}
      </div>
    </>
  );
  return immersive ? (
    <ImmersiveOverlay title={cron} heading={tabs} onClose={onClose}>
      {panels}
    </ImmersiveOverlay>
  ) : (
    <>
      {tabs}
      {panels}
    </>
  );
}
