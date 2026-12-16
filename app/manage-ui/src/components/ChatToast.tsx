import { useTranslation } from "react-i18next";

export interface ChatToastNotice {
  text: string;
  kind: "pending" | "success" | "error";
  action?: { label: string; run(): void };
}

export default function ChatToast({
  notice,
  onDismiss,
}: {
  notice: ChatToastNotice;
  onDismiss(): void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`chat-toast chat-toast--${notice.kind}`}
      role={notice.kind === "error" ? "alert" : "status"}
    >
      <span className="chat-toast__text" title={notice.text}>
        {notice.text}
      </span>
      {notice.action && (
        <button
          type="button"
          className="chat-toast__act"
          onClick={() => {
            notice.action?.run();
            onDismiss();
          }}
        >
          {notice.action.label}
        </button>
      )}
      {notice.kind === "error" && (
        <button
          type="button"
          className="chat-toast__dismiss"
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
  );
}
