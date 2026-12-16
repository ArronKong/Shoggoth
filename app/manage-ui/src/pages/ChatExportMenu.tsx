import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatExportFormat } from "../lib/chatExport";
import { IconCodeBraces, IconDownload, IconFileText } from "./chatIcons";
import "./ChatExportMenu.css";

export default function ChatExportMenu({
  disabled = false,
  exporting = false,
  onExport,
}: {
  disabled?: boolean;
  exporting?: boolean;
  onExport: (format: ChatExportFormat) => void;
}) {
  const { t } = useTranslation();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isDisabled = disabled || exporting;

  useEffect(() => {
    if (isDisabled && open) setOpen(false);
  }, [isDisabled, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (format: ChatExportFormat) => {
    setOpen(false);
    if (!isDisabled) onExport(format);
  };

  return (
    <div className="chat-export-control" ref={rootRef}>
      <button
        type="button"
        className={`chat-headbtn${open ? " is-active" : ""}`}
        data-chat-export-trigger
        title={t("chat.exportConversation")}
        aria-label={t("chat.exportConversation")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={isDisabled}
        onClick={() => setOpen((current) => !current)}
      >
        <IconDownload />
      </button>
      {open && (
        <div
          id={menuId}
          className="chat-export-menu ui-floating-surface"
          role="menu"
          aria-label={t("chat.exportConversation")}
          data-chat-export-menu
        >
          <button
            type="button"
            className="chat-export-menu__item"
            role="menuitem"
            data-chat-export-format="markdown"
            onClick={() => choose("markdown")}
          >
            <span className="chat-export-menu__icon" aria-hidden="true">
              <IconFileText />
            </span>
            <span className="chat-export-menu__copy">
              <span className="chat-export-menu__title">{t("chat.exportMarkdown")}</span>
              <span className="chat-export-menu__desc">{t("chat.exportMarkdownDesc")}</span>
            </span>
          </button>
          <button
            type="button"
            className="chat-export-menu__item"
            role="menuitem"
            data-chat-export-format="json"
            onClick={() => choose("json")}
          >
            <span className="chat-export-menu__icon" aria-hidden="true">
              <IconCodeBraces />
            </span>
            <span className="chat-export-menu__copy">
              <span className="chat-export-menu__title">{t("chat.exportJson")}</span>
              <span className="chat-export-menu__desc">{t("chat.exportJsonDesc")}</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
