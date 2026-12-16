import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import styles from "./ChatStatusNotice.module.css";

type Props = {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  tone?: "info" | "warning" | "error";
  role?: "status" | "alert";
  className?: string;
  testId?: string;
};

export default function ChatStatusNotice({
  title,
  children,
  action,
  onDismiss,
  tone = "info",
  role = "status",
  className = "",
  testId,
}: Props) {
  const { t } = useTranslation();
  return (
    <div
      className={`${styles.notice} ${className}`}
      data-tone={tone}
      role={role}
      data-testid={testId}
    >
      <div className={styles.heading}>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d={tone === "info" ? "M12 11v6m0-10v1" : "M12 7v6m0 3v1"} />
        </svg>
        <strong>{title}</strong>
        {onDismiss && (
          <button
            type="button"
            className={styles.dismiss}
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onDismiss}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </div>
      {children && <div className={styles.description}>{children}</div>}
      {action && <div className={styles.actions}>{action}</div>}
    </div>
  );
}
