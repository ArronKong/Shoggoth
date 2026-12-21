import RuntimeCliDetails from "./RuntimeCliDetails";
import { useTranslation } from "react-i18next";
import type { RuntimeStatus } from "../../types";
import { BackendMark } from "./BackendOverview";
import { RuntimeResumeNotice } from "../../components/RuntimeFeatureNotice";

export default function RuntimeStatusList({
  runtimes,
  loading,
  error,
  busy,
  onToggle,
  onUpdated,
}: {
  runtimes: RuntimeStatus[];
  loading: boolean;
  error: boolean;
  busy: boolean;
  onUpdated?: (runtime: RuntimeStatus) => void;
  onToggle: (runtime: RuntimeStatus) => void;
}) {
  const { t } = useTranslation();
  const ready = runtimes.filter(
    (runtime) =>
      runtime.releaseEnabled &&
      runtime.enabled &&
      runtime.installation === "available" &&
      runtime.serviceConnected &&
      runtime.readiness === "ready",
  ).length;
  return (
    <section className="settings-subsection" id="settings-local-runtimes">
      <header className="settings-subsection-head">
        <div>
          <h5>{t("settings.localRuntimes")}</h5>
          <p>{t("settings.localRuntimeStatusHint")}</p>
        </div>
        {runtimes.length > 0 && !error && (
          <span className="settings-subsection-meta">
            {t("settings.localRuntimesReady", { ready, total: runtimes.length })}
          </span>
        )}
      </header>
      {loading && !runtimes.length ? (
        <p className="ui-hint">{t("settings.serviceWorking")}</p>
      ) : error || !runtimes.length ? (
        <p className="ui-hint" role="status">
          {t("settings.localRuntimeStatusFailed")}
        </p>
      ) : (
        <div className="settings-cli-grid">
          {runtimes.map((runtime) => {
            const status = !runtime.releaseEnabled
              ? "runtimeReleaseDisabled"
              : runtime.installation === "unknown"
                ? "runtimeUnverified"
                : runtime.installation !== "available"
                  ? runtime.installsOnSignIn
                    ? "runtimeInstallsOnSignIn"
                    : "runtimeUnavailable"
                  : !runtime.enabled
                    ? "backendDisabled"
                    : !runtime.serviceConnected
                      ? "runtimeServiceOffline"
                      : runtime.readiness === "incompatible"
                        ? "runtimeIncompatible"
                        : runtime.readiness === "auth-required"
                          ? "runtimeAuthRequired"
                          : runtime.readiness === "ready"
                            ? "runtimeReady"
                            : "runtimeUnverified";
            const tone =
              status === "runtimeReady"
                ? "is-healthy"
                : status === "backendDisabled" || status === "runtimeReleaseDisabled"
                  ? "is-off"
                  : "is-down";
            return (
              <article
                className={`settings-cli-tile ${tone}`}
                key={`${runtime.backendId}:${runtime.runtimeAccountId}`}
                data-runtime={runtime.runtime}
              >
                <BackendMark id={runtime.runtime} name={runtime.name} />
                <div className="settings-cli-tile-copy">
                  <RuntimeCliDetails
                    runtime={runtime}
                    onUpdated={onUpdated}
                    health={
                      <span className={`settings-health ${tone === "is-off" ? "" : tone}`}>
                        <i />
                        {t(`settings.${status}`)}
                      </span>
                    }
                  />
                  {runtime.enabled &&
                    runtime.serviceConnected &&
                    runtime.features?.resume === "unsupported" && <RuntimeResumeNotice />}
                </div>
                {runtime.toggleable !== false &&
                  runtime.releaseEnabled &&
                  runtime.installation === "available" && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => onToggle(runtime)}
                    >
                      {t(
                        runtime.enabled
                          ? status === "runtimeReady"
                            ? "settings.disconnect"
                            : "agents.disable"
                          : "settings.reconnect",
                      )}
                    </button>
                  )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
