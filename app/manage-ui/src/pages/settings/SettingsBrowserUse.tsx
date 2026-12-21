import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "../../components/Field";
import { closeDesktopBrowserSession, desktopBrowserAvailable, getDesktopBrowserState } from "../../api/client";
import type { AppConfig, BrowserUseSettings, BrowserUseState } from "../../types";
import s from "./SettingsBrowserUse.module.css";
import { SettingsIcon } from "./SettingsIcons";

export default function SettingsBrowserUse({ cfg, onChange, disabled }: {
  cfg: AppConfig; onChange: (patch: Partial<AppConfig>) => void; disabled: boolean;
}) {
  const { t } = useTranslation();
  const desktop = desktopBrowserAvailable(), settings = cfg.browserUse;
  const [state, setState] = useState<BrowserUseState | null>(null);
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const mounted = useRef(false), sequence = useRef(0);
  const refresh = useCallback(async () => {
    const ticket = ++sequence.current;
    setBusy(true);
    try {
      const result = await getDesktopBrowserState();
      if (mounted.current && ticket === sequence.current) { setState(result); setError(false); }
    } catch {
      if (mounted.current && ticket === sequence.current) { setState(null); setError(true); }
    } finally { if (mounted.current && ticket === sequence.current) setBusy(false); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    if (desktop) void refresh();
    const check = () => { if (desktop && document.visibilityState === "visible") void refresh(); };
    const timer = desktop ? setInterval(check, 5000) : undefined;
    window.addEventListener("focus", check);
    return () => { mounted.current = false; sequence.current++; clearInterval(timer); window.removeEventListener("focus", check); };
  }, [desktop, refresh]);
  useEffect(() => { if (desktop) { setState(null); void refresh(); } }, [desktop, settings?.browser, settings?.enabled, refresh]);
  const change = (patch: Partial<BrowserUseSettings>) => { if (settings && !disabled) onChange({ browserUse: { ...settings, ...patch } }); };
  const closeSession = async (sessionId: string) => {
    if (!desktop || closingId) return;
    setClosingId(sessionId);
    setSessionError(null);
    try {
      await closeDesktopBrowserSession(sessionId);
      if (mounted.current && inspectedId === sessionId) setInspectedId(null);
      await refresh();
    } catch {
      if (mounted.current) setSessionError(t("settings.browserUse.sessionCloseFailed"));
    } finally {
      if (mounted.current) setClosingId(null);
    }
  };
  const controlsDisabled = disabled || !settings;
  const reason = !settings ? "checking" : !settings.enabled ? "disabled" : error ? "serviceUnavailable"
    : !desktop ? "desktopOnly" : !state ? "checking" : state.browser !== settings.browser ? "applying"
    : state.reason === "BROWSER_EXECUTABLE_UNAVAILABLE" ? "browserMissing"
    : state.reason === "BROWSER_ENGINE_UNAVAILABLE" ? "engineMissing"
    : state.reason === "BROWSER_DISABLED" ? "applying"
    : state.available ? "ready" : "serviceUnavailable";

  return <section className={`settings-section ${s.section}`} id="settings-browser-use" aria-labelledby="settings-browser-title" aria-busy={busy}>
    <header className="settings-section-head">
      <h3 className="settings-h" id="settings-browser-title">{t("settings.browserUse.title")}</h3>
      <p className="settings-sech">{t("settings.browserUse.description")}</p>
    </header>
    <div className="settings-card settings-list-card">
      <div className="settings-list-row">
        <Switch checked={settings?.enabled === true} disabled={controlsDisabled} onChange={enabled => change({ enabled })}
          label={<span className="settings-switch-label"><SettingsIcon name="cursor" /><span>{t("settings.browserUse.enable")}</span></span>} />
      </div>
      <div className="settings-list-row">
        <Switch checked={settings?.headless === true} disabled={controlsDisabled || !settings?.enabled}
          onChange={headless => change({ headless })} label={<span className="settings-switch-label"><SettingsIcon name="eyeOff" /><span className={s.copy}>
            <span>{t("settings.browserUse.headless")}</span><small>{t("settings.browserUse.headlessHint")}</small>
          </span></span>} />
      </div>
      <div className="settings-list-row">
        <Switch checked={settings?.isolated === false} disabled={controlsDisabled || !settings?.enabled}
          onChange={persistent => change({ isolated: !persistent })} label={<span className="settings-switch-label"><SettingsIcon name="key" /><span className={s.copy}>
            <span>{t("settings.browserUse.persistent")}</span><small>{t("settings.browserUse.persistentHint")}</small>
          </span></span>} />
      </div>
      <div className={s.footer}>
        <div className={s.statusRow}>
          <p className="ui-hint" role="status" data-browser-state={reason}>{t(`settings.browserUse.${reason}`)}</p>
          <button type="button" className="btn-secondary btn-sm" data-browser-refresh disabled={!desktop || busy} onClick={() => void refresh()}>
            {busy ? t("settings.serviceWorking") : t("settings.browserUse.refresh")}
          </button>
        </div>
        <p className="ui-hint">{t("settings.browserUse.settingsHint")}</p>
        {state?.engineVersion && <span className={s.version}>{t("settings.browserUse.engineVersion", { version: state.engineVersion })}</span>}
      </div>
      {desktop && state && <details className={s.sessions} open={state.sessions.length > 0}>
        <summary>{t("settings.browserUse.sessions", { count: state.sessions.length })}</summary>
        {sessionError && <p className={s.sessionError} role="alert">{sessionError}</p>}
        {state.sessions.length === 0 ? <p className="ui-hint">{t("settings.browserUse.sessionsEmpty")}</p>
          : <ul>{state.sessions.map(session => {
            const inspected = inspectedId === session.id;
            const closing = closingId === session.id;
            return <li key={session.id} data-browser-session-id={session.id}>
              <div className={s.sessionRow}>
                <span className={s.sessionPrimary}>
                  <strong>{session.profileId}</strong>
                  <span>Chrome</span>
                  <span>{t(`settings.browserUse.session.${session.status}`)}</span>
                  <small>{session.headless ? t("settings.browserUse.sessionModeHeadless") : t("settings.browserUse.sessionModeVisible")} · {session.isolated ? t("settings.browserUse.sessionProfileTemporary") : t("settings.browserUse.sessionProfileShared")}</small>
                </span>
                <span className={s.sessionActions}>
                  <button type="button" className="btn-secondary btn-sm" data-browser-inspect={session.id}
                    aria-expanded={inspected} onClick={() => setInspectedId(inspected ? null : session.id)}>
                    {inspected ? t("settings.browserUse.hideInspect") : t("settings.browserUse.inspectSession")}
                  </button>
                  <button type="button" className="btn-secondary btn-sm" data-browser-close={session.id}
                    disabled={closingId !== null} onClick={() => void closeSession(session.id)}>
                    {closing ? t("settings.browserUse.closingSession") : t("settings.browserUse.closeSession")}
                  </button>
                </span>
              </div>
              {inspected && <div className={s.sessionDetails} data-browser-session-details={session.id}>
                <span>{t("settings.browserUse.sessionIdLabel")}: <code>{session.id}</code></span>
                <span>{t("settings.browserUse.workRunLabel")}: <code>{session.workRunId}</code></span>
                <small>{t("settings.browserUse.sessionLifetime")}</small>
              </div>}
            </li>;
          })}</ul>}
      </details>}
    </div>
  </section>;
}
