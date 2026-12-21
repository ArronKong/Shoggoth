import { IconPlus } from "../components/ActionIcons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { displayExcerptText } from "../lib/chatAnnotations";
import type { ChatExcerpt } from "../lib/chatExcerpts";
import { IconPencil } from "./chatIcons";
import "./ChatSelectionTools.css";

export function ExcerptActions({ onAdd, onAsk }: { onAdd(): void; onAsk?: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onAdd}>
        {t("excerpt.add")}
      </button>
      {onAsk && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onAsk}>
          {t("excerpt.ask")}
        </button>
      )}
    </>
  );
}

// The editor can be wider than the preview it replaces. Focus before placement
// must not scroll the reader to reveal the editor at the preview's old position.
const focusComment = (input: HTMLInputElement | null) => input?.focus({ preventScroll: true });

export function CommentInput({
  initial,
  onSave,
}: {
  initial: string;
  onSave(value: string): void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  return (
    <form
      className="chat-excerpt-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value.trim());
      }}
    >
      <input
        ref={focusComment}
        value={value}
        aria-label={t("excerpt.comment")}
        placeholder={t("excerpt.optional")}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
            event.preventDefault();
        }}
      />
      <button type="submit" className="chat-excerpt-confirm" aria-label={t("excerpt.confirm")}>
        <IconPlus />
      </button>
    </form>
  );
}

export function ExcerptDetail({ item, onEdit }: { item: ChatExcerpt; onEdit(): void }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="chat-excerpt-number">{item.number}.</span>
      <div className="chat-excerpt-fields">
        <small>{t("excerpt.source")}</small>
        <p>{displayExcerptText(item.text)}</p>
        {item.comment && (
          <>
            <small>{t("excerpt.comment")}</small>
            <p>{item.comment}</p>
          </>
        )}
      </div>
      {!item.sent && (
        <div className="chat-excerpt-tools">
          <button type="button" aria-label={t("excerpt.edit")} onClick={onEdit}>
            <IconPencil />
          </button>
        </div>
      )}
    </>
  );
}
