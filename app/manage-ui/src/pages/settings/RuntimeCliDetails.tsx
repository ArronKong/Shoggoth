import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getRuntimeCliVersion, runtimeCliUpdater } from "../../api/client";
import type { RuntimeCliVersion, RuntimeStatus } from "../../types";
import SettingsUpdateButton from "./SettingsUpdateButton";

const updateErrors: Record<string, string> = {
  CLI_UPDATE_BUSY: "settings.cliUpdateBusy",
  CLI_UPDATE_CHANGED: "settings.cliUpdateChanged",
  CLI_UPDATE_UNVERIFIED: "settings.cliUpdateUnverified",
  STORAGE_FULL: "common.diskFull",
};

export default function RuntimeCliDetails({
  runtime,
  health,
  onUpdated,
}: {
  runtime: RuntimeStatus;
  health: ReactNode;
  onUpdated?: (runtime: RuntimeStatus) => void;
}) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<RuntimeCliVersion | null>(null);
  const [checking, setChecking] = useState(false);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const enabled =
    !!runtime.versionManagement &&
    runtime.releaseEnabled &&
    runtime.serviceConnected &&
    runtime.installation === "available";
  const backend = runtime.backendId,
    id = runtime.runtime;
  const updater = runtimeCliUpdater();

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!enabled) return;
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    const read = async (mode: "refresh" | "latest") => {
      if (!active) return;
      setChecking(true);
      try {
        const result = await getRuntimeCliVersion(backend, id, mode);
        if (!active) return;
        setVersion(result);
        if (result.state === "updating") timer = setTimeout(() => void read("latest"), 1500);
      } catch {
        if (active)
          setVersion((old) => ({
            current: old?.current ?? null,
            source: old?.source ?? "unknown",
            latest: null,
            offer: null,
            state: "check-failed",
          }));
      } finally {
        if (active) setChecking(false);
      }
    };
    // StrictMode can discard the first mount before the dialog opens.
    queueMicrotask(() => void read("refresh"));
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [enabled, backend, id, reload]);

  const update = async () => {
    if (!updater || !version?.offer || inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setNotice("");
    try {
      const { result, error } = await updater(backend, id, version.offer);
      if (!result) {
        setNotice(updateErrors[error || ""] || "settings.cliUpdateFailed");
        if (error === "CLI_UPDATE_CHANGED" || error === "CLI_UPDATE_UNVERIFIED")
          setReload((n) => n + 1);
        return;
      }
      setVersion(result);
      setNotice("settings.cliUpdated");
      onUpdated?.(runtime);
    } catch {
      setNotice("settings.cliUpdateFailed");
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  };

  const row = enabled ? version : null;
  const updating = working || row?.state === "updating";
  const source =
    row?.source === "vendor"
      ? t("settings.cliVendor")
      : row?.source === "acp"
        ? "ACP Server"
        : row?.source === "brew"
          ? "Homebrew"
          : row?.source === "unknown"
            ? ""
            : row?.source;
  const updateLabel = row?.latest ? t("settings.cliUpdateTo", { version: row.latest }) : null;
  const retry = () => {
    setNotice("");
    setReload((n) => n + 1);
  };
  const message =
    row?.state === "current"
      ? notice === "settings.cliUpdated"
        ? "cliUpdated"
        : "cliCurrent"
      : row?.state === "ahead"
        ? "cliAhead"
        : row?.state === "manual"
          ? "cliManual"
          : row?.state === "unknown" || row?.state === "missing"
            ? "cliVersionUnknown"
            : row?.state === "check-failed"
              ? "cliCheckFailed"
              : checking && enabled
                ? "cliChecking"
                : null;

  return (
    <>
      <div className="settings-cli-title">
        <h6>{runtime.name}</h6>
        {row?.current && (
          <span className="settings-cli-version" title={source}>
            {row.source === "acp" && "ACP "}v{row.current}
          </span>
        )}
      </div>
      <div className="settings-cli-meta">
        {health}
        {(updating || (row?.state === "available" && updater)) && (
          <SettingsUpdateButton
            label={updateLabel || t("settings.updateOperationUpdate")}
            busy={updating}
            onClick={() => void update()}
            title={updateLabel + " · " + t("settings.cliUpdateVia", { source })}
            accessibleName={t("settings.cliUpdateNamed", {
              name: runtime.name,
              version: row?.latest,
            })}
          />
        )}
        {row?.state === "available" && !updating && !updater && (
          <span>{t("settings.cliDesktopUpdate", { version: row.latest })}</span>
        )}
        {!updating && message && <span role="status">{t(`settings.${message}`)}</span>}
        {["check-failed", "unknown"].includes(row?.state || "") && !updating && (
          <button type="button" className="settings-cli-link" onClick={retry}>
            {t("common.retry")}
          </button>
        )}
      </div>
      {notice && notice !== "settings.cliUpdated" && !updating && (
        <span className="settings-cli-notice" role="status">
          {t(notice)}
        </span>
      )}
    </>
  );
}
