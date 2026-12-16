import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopStorage } from "../../api/client";
import type { DesktopStorageUsage, StorageGroup } from "../../types";
import { SettingsIcon } from "./SettingsIcons";
import styles from "./SettingsStorage.module.css";

const groups: StorageGroup[] = [
  "workspaces",
  "background",
  "integration",
  "agents",
  "programs",
  "accounts",
  "other",
];

function bytes(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(n, 1)) / 10)));
  return (n / 1024 ** i).toFixed(i > 2 ? 2 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}

export default function SettingsStorage({ onInspect }: { onInspect: () => void }) {
  const { t } = useTranslation();
  if (!getDesktopStorage()) return null;
  return (
    <div className="settings-card settings-list-card">
      <div
        className="settings-list-row settings-list-row--split settings-list-row--icon"
        id="settings-storage"
      >
        <SettingsIcon name="storage" />
        <div className="settings-list-copy">
          <h4>{t("settings.storage.title")}</h4>
          <p>{t("settings.storage.description")}</p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={onInspect}>
          {t("settings.storage.view")}
        </button>
      </div>
    </div>
  );
}

export function StorageUsage() {
  const { t, i18n } = useTranslation();
  const bridge = getDesktopStorage();
  const [usage, setUsage] = useState<DesktopStorageUsage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const text = (key: string) => t("settings.storage." + key);
  async function refresh() {
    if (!bridge) return;
    const id = ++request.current;
    setBusy(true);
    setError("");
    const result = await bridge.read().catch(() => null);
    if (id !== request.current) return;
    if (result) setUsage(result);
    else setError("failed");
    setBusy(false);
  }
  async function show(kind: "workspaces" | "background") {
    if (!bridge) return;
    const id = request.current;
    const ok = await bridge.open(kind).catch(() => false);
    if (id === request.current) setError(ok ? "" : "openFailed");
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, []);

  return (
    <div className={styles.body} aria-busy={busy}>
      <div className={styles.summary}>
        <div>
          <div className={styles.label}>{text("total")}</div>
          <strong>{usage ? bytes(usage.total) : "—"}</strong>
        </div>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {busy ? text("scanning") : t("settings.runtimeRefresh")}
        </button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {text(error)}
        </p>
      )}
      {usage && (
        <>
          <div className={styles.bar} aria-hidden="true">
            {groups.map((key) => (
              <span key={key} style={{ flexGrow: usage.groups[key] }} />
            ))}
          </div>
          <ul className={styles.list}>
            {groups.map((key) => (
              <li key={key}>
                <i aria-hidden="true" />
                <span>{text(key)}</span>
                {(key === "workspaces" || key === "background") && usage.groups[key] > 0 && (
                  <button
                    type="button"
                    onClick={() => void show(key)}
                    aria-label={t("settings.storage.showGroup", { group: text(key) })}
                  >
                    {text("show")}
                  </button>
                )}
                <span className={styles.size}>{bytes(usage.groups[key])}</span>
              </li>
            ))}
          </ul>
          {usage.lastCheck && (
            <p className={styles.status}>
              {t("settings.storage.checked", {
                time: new Date(usage.lastCheck.at).toLocaleString(i18n.language, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })}
              {usage.lastCheck.pending && " · " + text("pending")}
            </p>
          )}
        </>
      )}
      {!usage && busy && (
        <p role="status" className={styles.status}>
          {text("wait")}
        </p>
      )}
      <p className={styles.note}>{text("note")}</p>
    </div>
  );
}
