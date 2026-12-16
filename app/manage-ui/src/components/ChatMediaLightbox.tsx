import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

export type ChatLightboxMedia = { src: string; kind: "image" | "video" };

export default function ChatMediaLightbox({
  media,
  onClose,
}: {
  media: ChatLightboxMedia;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.fullscreenElement) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
    <div
      ref={dialogRef}
      className="chat-lightbox"
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label={t(media.kind === "video" ? "chat.videoPlayback" : "chat.imageViewer")}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        className="chat-lightbox__close"
        aria-label={t("common.close")}
        onClick={onClose}
      >
        <span aria-hidden="true">✕</span>
      </button>
      {media.kind === "video" ? (
        // biome-ignore lint/a11y/useMediaCaption: preserve baseline media element
        <video className="chat-lightbox__video" src={media.src} controls autoPlay playsInline />
      ) : (
        <img className="chat-lightbox__img" src={media.src} alt="" />
      )}
    </div>
  );
}
