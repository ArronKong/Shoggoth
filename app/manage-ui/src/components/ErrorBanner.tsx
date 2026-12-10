import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

export interface ErrorBannerProps {
  message: ReactNode;
  onRetry: () => void | Promise<unknown>;
  loading?: boolean;
  retryLabel?: string;
  className?: string;
}

export function ErrorBanner({
  message,
  onRetry,
  loading = false,
  retryLabel,
  className,
}: ErrorBannerProps) {
  const { t } = useTranslation();
  const [retrying, setRetrying] = useState(false);
  const retryingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const busy = Boolean(loading || retrying);

  const handleRetry = () => {
    if (busy || retryingRef.current) return;
    try {
      const result = onRetry();
      if (result && typeof (result as Promise<unknown>).then === "function") {
        retryingRef.current = true;
        setRetrying(true);
        void Promise.resolve(result)
          .catch(() => {})
          .finally(() => {
            retryingRef.current = false;
            if (mountedRef.current) setRetrying(false);
          });
      }
    } catch {
      // Errors from retry handlers are surfaced by the page's own error state.
    }
  };

  return (
    <div
      className={className ? `error error-banner ${className}` : "error error-banner"}
      role="alert"
    >
      <span className="error-banner-message">{message}</span>
      <button
        type="button"
        className="error-banner-retry"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={handleRetry}
      >
        {retryLabel ?? t("common.retry")}
      </button>
    </div>
  );
}
