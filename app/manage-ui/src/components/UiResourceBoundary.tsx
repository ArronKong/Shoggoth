import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { publishSystemIssue } from "../lib/system-issues";

function ResourceFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="page ui-boundary-page" role="status">
      <div className="ui-boundary-card">
        <p className="ui-boundary-message">{t("common.uiResourceUnavailable")}</p>
        <div className="ui-boundary-actions">
          <button type="button" className="btn primary" onClick={onRetry}>{t("common.retry")}</button>
          <button type="button" className="btn" onClick={() => window.location.reload()}>{t("common.reloadPage")}</button>
        </div>
      </div>
    </div>
  );
}

interface UiResourceBoundaryProps {
  children: ReactNode;
  resetKey: string;
  onError?: (error: Error, info: ErrorInfo) => void;
  onRetry?: () => void;
}

interface UiResourceBoundaryState {
  failed: boolean;
  error: Error | null;
  componentStack: string | null;
  retryCount: number;
}

// A failed lazy page or view must leave the application shell and its toast provider
// mounted. Users can retry in place or navigate to recover without discarding healthy Chat.
export default class UiResourceBoundary extends Component<UiResourceBoundaryProps, UiResourceBoundaryState> {
  state: UiResourceBoundaryState = { failed: false, error: null, componentStack: null, retryCount: 0 };

  static getDerivedStateFromError(error: Error): Partial<UiResourceBoundaryState> {
    return { failed: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ error, componentStack: info.componentStack ?? null });
    try {
      console.error("[UiResourceBoundary]", error, info.componentStack);
    } catch {
      /* diagnostics must never throw */
    }
    publishSystemIssue("UI_RESOURCE_UNAVAILABLE");
    this.props.onError?.(error, info);
  }

  componentDidUpdate(previous: Readonly<UiResourceBoundaryProps>) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false, error: null, componentStack: null });
    }
  }

  private handleRetry = () => {
    this.props.onRetry?.();
    this.setState((prev) => ({
      failed: false,
      error: null,
      componentStack: null,
      retryCount: prev.retryCount + 1,
    }));
  };

  render() {
    if (this.state.failed) return <ResourceFailure onRetry={this.handleRetry} />;
    return this.state.retryCount === 0
      ? this.props.children
      : <Fragment key={this.state.retryCount}>{this.props.children}</Fragment>;
  }
}
