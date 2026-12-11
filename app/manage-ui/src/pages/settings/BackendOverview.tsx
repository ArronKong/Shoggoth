import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { BackendDescriptor, BackendSelfUpdate, BackendStatus, BackendVersionStatus } from "../../types";
import BackendTabIcon, { sortBackendTabs } from "../../components/BackendTabIcon";
import SettingsUpdateButton from "./SettingsUpdateButton";

function getDesktopOpenLogsFolder(): ((relativeFile?: string) => Promise<"opened" | "failed">) | null {
  if (typeof window === "undefined") return null;
  const host = (window as unknown as {
    openclawDesktop?: {
      openLogsFolder?: (relativeFile?: string) => Promise<"opened" | "failed">;
      productTelemetry?: { openLogsFolder?: (relativeFile?: string) => Promise<"opened" | "failed"> };
    };
  }).openclawDesktop;
  return typeof host?.openLogsFolder === "function"
    ? host.openLogsFolder
    : (typeof host?.productTelemetry?.openLogsFolder === "function" ? host.productTelemetry.openLogsFolder : null);
}

function sanitizeBackendLogId(id: string): string {
  const cleaned = id.trim().replace(/[^a-zA-Z0-9._-]+/gu, "-").replace(/^\.+/, "").replace(/\.{2,}/gu, ".");
  return cleaned || "unknown";
}

export type ConnectionStatusState = "loading" | "ready" | "failed";
type BackendIdentity = Pick<BackendStatus, "id" | "name">;
type ConnectionCard = BackendIdentity & { status?: BackendStatus };

export function BackendMark({ id, name }: { id: string; name: string }) {
  return <span className="settings-backend-mark" aria-hidden="true">
    <BackendTabIcon backend={id} label={name} />
  </span>;
}

// One compact row per backend: identity, connection state, version and actions.
// Backend-owned settings (gateway, local CLIs) open in a dialog from `manage`.
function BackendRow({ card, cli, statusState, version, update, updatePending, updateFailed, onUpdate, manage, canToggle, toggleDisabled, lastEnabled, onToggle }: {
  card: ConnectionCard;
  cli: boolean;
  statusState: ConnectionStatusState;
  version?: BackendVersionStatus;
  update?: BackendSelfUpdate;
  updatePending: boolean;
  updateFailed: boolean;
  onUpdate: (action: "update" | "repair") => void;
  manage?: ReactNode;
  canToggle: boolean;
  toggleDisabled: boolean;
  lastEnabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const b = card.status;
  const visibleStatus = statusState === "failed" ? undefined : b;
  const status = visibleStatus
    ? t(visibleStatus.disabled ? "settings.backendDisabled" : visibleStatus.info.starting ? "settings.serviceWorking"
      : visibleStatus.connected ? "common.connected" : "common.disconnected")
    : t(statusState === "loading" ? "common.loading" : "settings.connectionStatusUnavailable");
  const healthClass = !visibleStatus || visibleStatus.disabled ? "" : visibleStatus.connected ? " is-healthy"
    : visibleStatus.info.starting ? " is-pending" : " is-down";
  const toggleButton = canToggle && <button className="btn-secondary btn-sm" onClick={onToggle} disabled={toggleDisabled}
    title={lastEnabled ? t("settings.disconnectLastHint") : undefined}>
    {t(b?.disabled ? "settings.reconnect" : "settings.disconnect")}
  </button>;
  const health = <span className={`settings-health${healthClass}`}><i />{status}</span>;
  const run = update?.supported ? update.status : undefined;
  const busy = updatePending || !!run?.running;
  const repair = run?.phase === "repair_required" && update?.actions?.includes("repair");
  const review = run?.phase === "capability_review_required";
  const offered = version?.updateAvailable && version.comparisonSupported !== false;
  const target = version?.updateTarget === undefined ? version?.latest : version.updateTarget;
  const label = repair ? t("settings.updateOperationRepair") : target
    ? t("settings.cliUpdateTo", { version: target }) : t("settings.updateOperationUpdate");
  const canUpdate = update?.supported && (repair || (offered && !review));
  const issue = busy ? null : review ? t("settings.capabilityReviewRequired")
    : repair ? t("settings.updateRepairRequired")
    : updateFailed || run?.ok === false ? t("settings.updateFailed", { name: card.name,
      msg: run?.postUpdateError || run?.error || t("common.retry") }) : null;
  const openLogsFn = getDesktopOpenLogsFolder();
  const revealLogBtn = openLogsFn ? (
    <button
      type="button"
      className="btn-secondary btn-sm"
      style={{ marginLeft: "10px" }}
      data-reveal-backend-log={card.id}
      onClick={() => void openLogsFn(`backend-${sanitizeBackendLogId(card.id)}.log`)}
    >
      {t("common.revealLog")}
    </button>
  ) : null;
  return (
    <article className={`settings-backend ${cli ? "settings-backend--local" : "settings-backend--card"}`} data-backend={card.id}>
      <div className="settings-backend-row">
        <BackendMark id={card.id} name={card.name} />
        <div className="settings-backend-copy">
          <div className="settings-backend-title">
            <h4>{card.name}</h4>{health}
            {version?.current && <span className="settings-backend-version mono" title={`v${version.current}`}>v{version.current}</span>}
            {busy || canUpdate ? <SettingsUpdateButton label={label} busy={busy} accessibleName={`${card.name} · ${label}`}
              onClick={() => onUpdate(repair ? "repair" : "update")} />
              : offered && !review ? <span className="settings-backend-version mono">
                {t("settings.updateAvailable")}{target ? ` · v${target}` : ""}
              </span> : run?.ok && version?.updateAvailable === false && !issue
                && <span className="settings-cli-updated" role="status">{t("settings.cliUpdated")}</span>}
          </div>
        </div>
        <div className="settings-backend-actions">{manage}{toggleButton}</div>
      </div>
      {issue && <p className="settings-backend-notice status-error" role="status">{issue}{!visibleStatus?.info.error && revealLogBtn}</p>}
      {b?.disabled && <p className="settings-backend-notice">{t("settings.backendDisabledNote")}</p>}
      {visibleStatus?.info.error && <p className="settings-backend-notice status-error" role="status">{visibleStatus.info.error}{revealLogBtn}</p>}
    </article>
  );
}

export default function BackendOverview({ backends, descriptors, fallbackBackends = [], statusState = "ready", versions, updates = [],
  updatePending = [], updateFailed = [], onUpdate, loading, renderManage, isDisconnectable, enabledCount, configFailed, onToggle }: {
  backends: BackendStatus[];
  descriptors: Map<string, BackendDescriptor>;
  fallbackBackends?: BackendIdentity[];
  statusState?: ConnectionStatusState;
  versions: Map<string, BackendVersionStatus>;
  updates?: BackendSelfUpdate[];
  updatePending?: string[];
  updateFailed?: string[];
  onUpdate?: (id: string, action: "update" | "repair") => void;
  loading: boolean;
  /** Optional action that opens the backend's own settings dialog. */
  renderManage?: (id: string) => ReactNode;
  isDisconnectable: (backend: BackendStatus) => boolean;
  enabledCount: number;
  configFailed: boolean;
  onToggle: (backend: BackendStatus) => void;
  /** @deprecated Connection editors now live inside their backend card. */
  onConfigure?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const byId = new Map<string, ConnectionCard>(fallbackBackends.map((card) => [card.id, card]));
  if (backends.length === 0 && statusState !== "ready") {
    for (const descriptor of descriptors.values()) byId.set(descriptor.id, descriptor);
  }
  for (const b of backends) byId.set(b.id, { id: b.id, name: b.name, status: b });
  const cards = sortBackendTabs([...byId.values()]);
  const isCli = (card: ConnectionCard) => (descriptors.get(card.id)?.connectionMode || card.status?.info.connectionMode) === "native-runtime";
  const cliBackends = cards.filter(isCli);
  const serviceBackends = cards.filter((card) => !isCli(card));
  const row = (card: ConnectionCard) => {
    const b = card.status;
    const lastEnabled = statusState === "ready" && !!b && !b.disabled && enabledCount <= 1;
    return <BackendRow key={card.id} card={card} cli={isCli(card)} statusState={statusState} version={versions.get(card.id)}
      update={onUpdate ? updates.find(row => row.id === card.id) : undefined} updatePending={updatePending.includes(card.id)}
      updateFailed={updateFailed.includes(card.id)} onUpdate={action => onUpdate?.(card.id, action)}
      manage={renderManage?.(card.id)} canToggle={!!b && isDisconnectable(b)}
      toggleDisabled={statusState !== "ready" || loading || configFailed || lastEnabled}
      lastEnabled={lastEnabled} onToggle={() => { if (b) onToggle(b); }} />;
  };
  return <section className="settings-section" id="settings-conn">
    <header className="settings-section-head settings-heading-row">
      <div><h3 className="settings-h">{t("settings.connectionsTitle")}</h3><p className="settings-sech">{t("settings.connStatusDesc")}</p></div>
      {backends.length > 0 && statusState !== "failed" && <span className="settings-count">{t("settings.backendsConnected", { connected: backends.filter((b) => b.connected && !b.disabled).length, total: backends.length })}</span>}
    </header>
    {(statusState === "failed" || (statusState === "ready" && backends.length === 0)) && <p className="ui-hint" role="status">{t("settings.backendsEmpty")}</p>}
    {serviceBackends.length > 0 && <div className="settings-backend-stack">{serviceBackends.map(row)}</div>}
    {cliBackends.length > 0 && <div className="settings-native-list">
      <div className="settings-list-heading"><strong>{t("settings.localRuntimes")}</strong><span>{t("settings.localRuntimesHint")}</span></div>
      {cliBackends.map(row)}
    </div>}
  </section>;
}
