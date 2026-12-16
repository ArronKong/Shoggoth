import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";

interface RootErrorBoundaryState {
  failed: boolean;
  attempt: number;
}

function isZhLocale(): boolean {
  try {
    const lang = (typeof document !== "undefined" ? document.documentElement?.lang : "")
      || (typeof navigator !== "undefined" ? navigator.language : "");
    return /^zh\b/i.test(lang);
  } catch {
    return false;
  }
}

// Top-level fallback that uses no React Router, i18next, or UiProvider hooks
// so it still renders cleanly if a root provider fails.
export default class RootErrorBoundary extends Component<{ children: ReactNode }, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<RootErrorBoundaryState> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    try {
      console.error("[RootErrorBoundary]", error, info.componentStack);
    } catch {
      /* diagnostics must never throw */
    }
  }

  private handleRetry = () => {
    this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1 }));
  };

  private handleReload = () => {
    try {
      window.location.reload();
    } catch {
      /* ignore */
    }
  };

  render() {
    if (!this.state.failed) {
      return this.state.attempt === 0
        ? this.props.children
        : <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }

    const zh = isZhLocale();
    const title = zh ? "界面出现异常" : "Something went wrong";
    const description = zh
      ? "管理界面遇到了意外错误。你可以尝试原地恢复，或重新加载页面。"
      : "The interface ran into an unexpected error. You can retry in place or reload the page.";
    const retryLabel = zh ? "重试" : "Retry";
    const reloadLabel = zh ? "重新加载" : "Reload";

    return (
      <div
        role="alert"
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          background: "var(--ui-canvas, #f8f8f8)",
          color: "var(--ui-text-1, #1a1a1a)",
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "420px",
            padding: "24px",
            borderRadius: "20px",
            background: "var(--ui-surface-1, #ffffff)",
            border: "1px solid var(--ui-hairline, rgba(20, 24, 31, 0.08))",
            boxShadow: "var(--ui-shadow-card, 0 8px 10px rgba(0, 0, 0, 0.02))",
          }}
        >
          <h1 style={{ margin: "0 0 8px", fontSize: "18px", fontWeight: 600, lineHeight: 1.4 }}>
            {title}
          </h1>
          <p style={{ margin: "0 0 20px", fontSize: "14px", lineHeight: 1.5, color: "var(--ui-text-2, #6b7280)" }}>
            {description}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={this.handleRetry}
              style={{
                appearance: "none",
                border: "none",
                borderRadius: "9999px",
                padding: "8px 16px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
                background: "var(--ui-primary, #ffef84)",
                color: "var(--ui-primary-ink, #171717)",
              }}
            >
              {retryLabel}
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                appearance: "none",
                borderRadius: "9999px",
                padding: "8px 16px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
                background: "var(--ui-surface-2, #f3f3f3)",
                color: "var(--ui-text-1, #1a1a1a)",
                border: "1px solid var(--ui-control-border, rgba(20, 24, 31, 0.12))",
              }}
            >
              {reloadLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
