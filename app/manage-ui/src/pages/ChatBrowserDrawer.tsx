import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  closeDesktopBrowserSession,
  desktopBrowserAvailable,
  getDesktopBrowserSessionPreview,
  getDesktopBrowserState,
  reopenDesktopBrowserSessionHeaded,
  resumeDesktopBrowserSession,
  takeoverDesktopBrowserSession,
} from "../api/client";
import type { BrowserPreviewAction, BrowserSessionPreview, BrowserUseSession } from "../types";
import s from "./ChatBrowserDrawer.module.css";

const POLL_INTERVAL_MS = 1500;

function formatActionTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return "";
  try {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

function displayHostPath(rawUrl: string): string {
  if (!rawUrl) return "about:blank";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

function ActionIcon({ toolName, status }: { toolName: string; status: BrowserPreviewAction["status"] }) {
  if (status === "paused" || toolName === "browser_takeover" || toolName === "browser_reopen_headed") {
    return (
      <svg className={`${s.actionIcon} ${s.actionIconPaused}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M5 2.5h6M5 13.5h6M5.5 2.5v2.2L8 7.5l2.5-2.8V2.5M5.5 13.5v-2.2L8 8.5l2.5 2.8v2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (toolName === "browser_type" || toolName === "browser_fill_form") {
    return (
      <svg className={s.actionIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M11.2 2.8 13.2 4.8 5.5 12.5H3.5v-2l7.7-7.7Z" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg className={s.actionIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M2 6h12" />
    </svg>
  );
}

export interface ChatBrowserDrawerProps {
  agentId: string;
  open: boolean;
  sessions?: BrowserUseSession[];
  onSessionsChange?: (sessions: BrowserUseSession[]) => void;
}

export default function ChatBrowserDrawer({
  agentId,
  open,
  sessions: externalSessions,
  onSessionsChange,
}: ChatBrowserDrawerProps) {
  const { t } = useTranslation();
  const desktop = desktopBrowserAvailable();
  const [localSessions, setLocalSessions] = useState<BrowserUseSession[]>(externalSessions ?? []);
  const sessions = externalSessions ?? localSessions;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<BrowserSessionPreview | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const inFlight = useRef(false);

  const prioritizedSessions = useMemo(() => {
    const owned = sessions.filter(item => item.profileId === agentId);
    const others = sessions.filter(item => item.profileId !== agentId);
    return [...owned, ...others];
  }, [sessions, agentId]);

  const activeSession = useMemo(() => {
    if (!prioritizedSessions.length) return null;
    if (selectedId) {
      const match = prioritizedSessions.find(item => item.id === selectedId);
      if (match) return match;
    }
    return prioritizedSessions[0];
  }, [prioritizedSessions, selectedId]);

  const syncSessions = useCallback(async () => {
    if (!desktop) return;
    try {
      const state = await getDesktopBrowserState();
      if (!mounted.current) return;
      if (onSessionsChange) onSessionsChange(state.sessions);
      else setLocalSessions(state.sessions);
    } catch {
      // Keep current session list if transient read fails.
    }
  }, [desktop, onSessionsChange]);

  const pollPreview = useCallback(async (sessionId: string) => {
    if (!desktop || inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await getDesktopBrowserSessionPreview(sessionId);
      if (mounted.current) {
        setPreview(next);
        setError(null);
      }
    } catch (cause) {
      if (mounted.current) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
      }
    } finally {
      inFlight.current = false;
    }
  }, [desktop]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open || !desktop) return;
    void syncSessions();
  }, [open, desktop, syncSessions]);

  useEffect(() => {
    if (!activeSession) {
      setPreview(null);
      return;
    }
    if (!open || !desktop) return;
    const sessionId = activeSession.id;
    const tick = () => {
      if (document.visibilityState === "visible") {
        void pollPreview(sessionId);
      }
    };
    tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    const onVisibility = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open, desktop, activeSession?.id, pollPreview]);

  const runAction = async (kind: "takeover" | "resume" | "reopen" | "close") => {
    if (!activeSession || busyAction) return;
    setBusyAction(kind);
    setError(null);
    try {
      if (kind === "takeover") {
        await takeoverDesktopBrowserSession(activeSession.id);
      } else if (kind === "resume") {
        await resumeDesktopBrowserSession(activeSession.id);
      } else if (kind === "reopen") {
        await reopenDesktopBrowserSessionHeaded(activeSession.id);
      } else if (kind === "close") {
        await closeDesktopBrowserSession(activeSession.id);
        if (mounted.current) setPreview(null);
      }
      await syncSessions();
      if (kind !== "close" && mounted.current) {
        await pollPreview(activeSession.id);
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mounted.current) setBusyAction(null);
    }
  };

  if (!desktop) {
    return (
      <div className={s.drawer} data-testid="chat-browser-drawer">
        <div className={s.empty}>
          <p className={s.emptyTitle}>{t("chat.browserDrawer.title")}</p>
          <p className={s.emptyHint}>{t("chat.browserDrawer.desktopOnly")}</p>
        </div>
      </div>
    );
  }

  if (!activeSession) {
    return (
      <div className={s.drawer} data-testid="chat-browser-drawer">
        <div className={s.empty}>
          <p className={s.emptyTitle}>{t("chat.browserDrawer.emptyTitle")}</p>
          <p className={s.emptyHint}>{t("chat.browserDrawer.emptyHint")}</p>
        </div>
      </div>
    );
  }

  const effectiveStatus = preview?.sessionId === activeSession.id ? preview.status : activeSession.status;
  const effectiveHeadless = preview?.sessionId === activeSession.id ? preview.headless : activeSession.headless;
  const effectiveIsolated = preview?.sessionId === activeSession.id ? preview.isolated : activeSession.isolated;
  const isPausedByUser = effectiveStatus === "paused_by_user";
  const statusLabel = effectiveStatus === "paused_by_user" ? t("chat.browserDrawer.statusPausedByUser")
    : effectiveStatus === "starting" ? t("chat.browserDrawer.statusStarting")
      : effectiveStatus === "closing" ? t("chat.browserDrawer.statusClosing")
        : effectiveStatus === "close_failed" ? t("chat.browserDrawer.statusCloseFailed")
          : t("chat.browserDrawer.statusReady");
  const actions = preview?.sessionId === activeSession.id ? preview.recentActions : [];
  const previewUrl = preview?.sessionId === activeSession.id ? preview.url : "";
  const previewWidth = preview?.sessionId === activeSession.id ? preview.width : 1280;
  const previewHeight = preview?.sessionId === activeSession.id ? preview.height : 800;

  return (
    <div className={s.drawer} data-testid="chat-browser-drawer" data-browser-session-status={effectiveStatus}>
      <div className={s.header}>
        <div className={s.titleGroup}>
          <h2 className={s.title}>{t("chat.browserDrawer.title")}</h2>
          <span className={`${s.statusPill} ${isPausedByUser ? s.statusPillPaused : ""}`} data-testid="browser-drawer-status">
            {statusLabel}
          </span>
        </div>
        {prioritizedSessions.length > 1 && (
          <select
            className={s.sessionSelect}
            aria-label={t("chat.browserDrawer.sessionPicker")}
            value={activeSession.id}
            onChange={event => setSelectedId(event.target.value)}
          >
            {prioritizedSessions.map(item => (
              <option key={item.id} value={item.id}>
                {item.profileId} ({item.id.slice(0, 8)})
              </option>
            ))}
          </select>
        )}
      </div>

      <div className={s.content}>
        <div className={s.previewSection}>
          <div className={s.frame}>
            <div className={s.urlBar}>
              <div className={s.dots} aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <div className={s.urlPill} title={previewUrl || "about:blank"}>
                <svg className={s.lockIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
                  <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
                </svg>
                <span className={s.urlText}>{displayHostPath(previewUrl)}</span>
              </div>
            </div>

            <div className={s.viewport}>
              {preview?.secretMasked ? (
                <div className={s.secretBanner} role="status" data-testid="browser-secret-banner">
                  <svg className={s.secretIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <path d="M12 3 5 6v5.5c0 4.5 3 8.4 7 9.5 4-1.1 7-5 7-9.5V6l-7-3Z" strokeLinejoin="round" />
                    <path d="M9.5 11.5h5v4h-5zM10.5 11.5V10a1.5 1.5 0 0 1 3 0v1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <p className={s.secretTitle}>{t("chat.browserDrawer.secretBannerTitle")}</p>
                  <p className={s.secretHint}>{t("chat.browserDrawer.secretBannerHint")}</p>
                </div>
              ) : preview?.imageBase64 && preview.mimeType ? (
                <img
                  className={s.previewImage}
                  src={`data:${preview.mimeType};base64,${preview.imageBase64}`}
                  alt={preview.title || t("chat.browserDrawer.livePreview")}
                />
              ) : (
                <div className={s.placeholder}>
                  <p>{effectiveHeadless ? t("chat.browserDrawer.headlessHint") : t("chat.browserDrawer.previewUnavailable")}</p>
                </div>
              )}
            </div>
          </div>

          <div className={s.previewMeta}>
            <span>{t("chat.browserDrawer.livePreview")}</span>
            <span className={s.dimensions}>{previewWidth} × {previewHeight}</span>
          </div>
        </div>

        {error && <p className={s.error} role="alert">{error}</p>}

        <div className={s.actionsBar}>
          {effectiveHeadless ? (
            <button
              type="button"
              className={s.primaryBtn}
              disabled={busyAction !== null}
              data-testid="browser-reopen-headed-btn"
              onClick={() => void runAction("reopen")}
            >
              {busyAction === "reopen" ? t("chat.browserDrawer.working") : t("chat.browserDrawer.reopenVisible")}
            </button>
          ) : isPausedByUser ? (
            <>
              <button
                type="button"
                className={s.primaryBtn}
                disabled={busyAction !== null}
                data-testid="browser-resume-btn"
                onClick={() => void runAction("resume")}
              >
                {busyAction === "resume" ? t("chat.browserDrawer.working") : t("chat.browserDrawer.returnToAgent")}
              </button>
              <button
                type="button"
                className={s.secondaryBtn}
                disabled={busyAction !== null}
                data-testid="browser-focus-btn"
                onClick={() => void runAction("takeover")}
              >
                {t("chat.browserDrawer.focusChrome")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={s.primaryBtn}
              disabled={busyAction !== null || effectiveStatus !== "ready"}
              data-testid="browser-takeover-btn"
              onClick={() => void runAction("takeover")}
            >
              {busyAction === "takeover" ? t("chat.browserDrawer.working") : t("chat.browserDrawer.takeControl")}
            </button>
          )}
          <button
            type="button"
            className={s.ghostBtn}
            disabled={busyAction !== null}
            data-testid="browser-close-btn"
            onClick={() => void runAction("close")}
          >
            {busyAction === "close" ? t("chat.browserDrawer.working") : t("chat.browserDrawer.closeSession")}
          </button>
        </div>

        <div className={s.actionsSection}>
          <h3 className={s.sectionTitle}>{t("chat.browserDrawer.recentActions")}</h3>
          {actions.length === 0 ? (
            <p className={s.emptyActions}>{t("chat.browserDrawer.noActions")}</p>
          ) : (
            <ul className={s.actionList}>
              {[...actions].reverse().slice(0, 8).map((item, idx) => (
                <li key={`${item.timestamp}-${idx}`} className={`${s.actionRow} ${item.status === "paused" ? s.actionRowPaused : ""}`}>
                  <span className={s.actionMain}>
                    <ActionIcon toolName={item.toolName} status={item.status} />
                    <span className={s.actionSummary}>{item.summary}</span>
                  </span>
                  <span className={s.actionTime}>{formatActionTime(item.timestamp)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className={s.footer}>
        <span className={s.footerDot} aria-hidden="true" />
        <span>{effectiveIsolated ? t("chat.browserDrawer.footerTemporary") : t("chat.browserDrawer.footerPersistent")}</span>
      </div>
    </div>
  );
}
