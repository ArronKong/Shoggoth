import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconQuote, IconRemoveAttachment } from "./chatIcons";

export default function ChatComposerQuote({
  text,
  children,
  onRemove,
}: {
  text: string;
  children?: ReactNode;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="chat-quote-bar">
      <IconQuote className="chat-quote-icon" />
      {children}
      <span
        className="chat-quote-bar__text"
        title={text.length > 600 ? `${text.slice(0, 600)}…` : text}
      >
        {text.length > 300 ? `${text.slice(0, 300)}…` : text}
      </span>
      {onRemove && (
        <button
          type="button"
          className="chat-quote-bar__x"
          title={t("chat.removeQuote")}
          aria-label={t("chat.removeQuote")}
          onClick={onRemove}
        >
          <IconRemoveAttachment />
        </button>
      )}
    </div>
  );
}
