import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { publishSystemIssue } from "../lib/system-issues";
import s from "./UiResourceBoundary.module.css";

interface DesktopLogsHost {
  openLogsFolder?: (relativeFile?: string) => Promise<"opened" | "failed">;
  recordUiCrash?: (payload: {
    message: string;
    stack?: string;
    componentStack?: string;
    route?: string;
  }) => Promise<boolean>;
  productTelemetry?: {
    openLogsFolder?: (relativeFile?: string) => Promise<"opened" | "failed">;
    recordUiCrash?: (payload: {
      message: string;
      stack?: string;
      componentStack?: string;
      route?: string;
    }) => Promise<boolean>;
  };
}

function getDesktopHost(): DesktopLogsHost | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { openclawDesktop?: DesktopLogsHost }).openclawDesktop;
}

function sanitizeClientText(value: string): string {
  return value
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gu, "$1[REDACTED]")
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-proj-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,})\b/gu, "[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/gu, "[REDACTED]")
    .replace(/([?&](?:token|key|api_key|access_token|secret)=)[^&\s]+/giu, "$1[REDACTED]");
}

function extractErrorDetails(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    const rawMessage = error.message ? `${error.name || "Error"}: ${error.message}` : (error.name || "Error");
    const rawStack = typeof error.stack === "string"
      ? error.stack.split("\n").slice(1, 20).map((line) => line.trim()).filter(Boolean).join("\n")
      : "";
    return {
      message: sanitizeClientText(rawMessage).slice(0, 500),
      stack: sanitizeClientText(rawStack).slice(0, 4000),
    };
  }
  return {
    message: sanitizeClientText(String(error ?? "Unexpected error")).slice(0, 500),
    stack: "",
  };
}

function ResourceFailure({
  scope,
  message,
  stack,
  onTryAgain,
}: {
  scope?: "chat" | "page";
  message: string;
  stack: string;
  onTryAgain: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const host = getDesktopHost();
  const openLogsFn = host?.openLogsFolder ?? host?.productTelemetry?.openLogsFolder;

  useEffect(() => () => {
    if (copyTimer.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copyTimer.current);
    }
  }, []);

  async function handleCopy() {
    const details = [message, stack].filter(Boolean).join("\n\n");
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details);
      }
      setCopied(true);
      if (typeof window !== "undefined") {
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
      }
    } catch {
      /* best-effort */
    }
  }

  function handleOpenLogs() {
    if (typeof openLogsFn !== "function") return;
    void openLogsFn("ui.log").catch(() => {});
  }

  const title = scope === "chat"
    ? t("common.crashRecovery.chatTitle")
    : t("common.crashRecovery.pageTitle");

  return (
    <div className={`page ${s.shell ?? ""}`} role="status">
      <section className={s.card} aria-labelledby="crash-recovery-title">
        <div className={s.header}>
          <div className={s.iconBadge} aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <div className={s.headerCopy}>
            <h1 className={s.title} id="crash-recovery-title">{title}</h1>
            <p className={s.subtitle}>{t("common.crashRecovery.subtitle")}</p>
          </div>
        </div>

        <div className={s.detailsPanel}>
          <div className={s.detailsHeader}>
            <span className={s.detailsTitle}>{t("common.crashRecovery.errorDetails")}</span>
            <span className={s.savedBadge}>{t("common.crashRecovery.savedToLog")}</span>
          </div>
          <div className={s.errorSummary}>{message || t("common.uiResourceUnavailable")}</div>
          {stack && (
            <details className={s.stackDisclosure} open>
              <summary className={s.stackSummary}>{t("common.crashRecovery.stackTrace")}</summary>
              <pre className={s.stackBox}>{stack}</pre>
            </details>
          )}
        </div>

        <div className={s.actions}>
          <button type="button" className={s.primaryBtn} data-crash-action="try-again" onClick={onTryAgain}>
            {t("common.crashRecovery.tryAgain")}
          </button>
          <button type="button" className={s.secondaryBtn} data-crash-action="copy" onClick={() => void handleCopy()}>
            {copied ? t("common.crashRecovery.copied") : t("common.crashRecovery.copyErrorDetails")}
          </button>
          <button
            type="button"
            className={s.secondaryBtn}
            data-crash-action="open-logs"
            disabled={typeof openLogsFn !== "function"}
            onClick={handleOpenLogs}
          >
            {t("common.crashRecovery.openLogsFolder")}
          </button>
          <button
            type="button"
            className={s.secondaryBtn}
            data-crash-action="reload"
            onClick={() => window.location.reload()}
          >
            {t("common.reloadPage")}
          </button>
        </div>
      </section>
    </div>
  );
}

interface UiResourceBoundaryProps {
  children: ReactNode;
  resetKey: string | number;
  scope?: "chat" | "page";
  onReset?: () => void;
}

interface UiResourceBoundaryState {
  failed: boolean;
  message: string;
  stack: string;
}

// A failed lazy page must leave the application shell and its toast provider
// mounted. Navigation can recover other pages without discarding healthy Chat.
export default class UiResourceBoundary extends Component<UiResourceBoundaryProps, UiResourceBoundaryState> {
  state: UiResourceBoundaryState = { failed: false, message: "", stack: "" };

  static getDerivedStateFromError(error: unknown): UiResourceBoundaryState {
    const { message, stack } = extractErrorDetails(error);
    return { failed: true, message, stack };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    publishSystemIssue("UI_RESOURCE_UNAVAILABLE");
    const { message, stack } = extractErrorDetails(error);
    const componentStack = typeof info?.componentStack === "string"
      ? sanitizeClientText(info.componentStack.trim()).slice(0, 4000)
      : "";
    if (!stack && componentStack) {
      this.setState({ stack: componentStack });
    }
    const host = getDesktopHost();
    const recordFn = host?.recordUiCrash ?? host?.productTelemetry?.recordUiCrash;
    if (typeof recordFn === "function") {
      const route = typeof window !== "undefined"
        ? (window.location?.hash || window.location?.pathname || "")
        : "";
      void recordFn({ message, stack, componentStack, route }).catch(() => {});
    }
  }

  componentDidUpdate(previous: Readonly<UiResourceBoundaryProps>) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false, message: "", stack: "" });
    }
  }

  handleTryAgain = () => {
    this.setState({ failed: false, message: "", stack: "" });
    this.props.onReset?.();
  };

  render() {
    return this.state.failed ? (
      <ResourceFailure
        scope={this.props.scope}
        message={this.state.message}
        stack={this.state.stack}
        onTryAgain={this.handleTryAgain}
      />
    ) : this.props.children;
  }
}
