import { useLayoutEffect } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useTranslation } from "react-i18next";

export type ChatLightboxMedia = { src: string; kind: "image" | "video"; alt?: string };

export default function ChatMediaLightbox({ media, onClose }: {
  media: ChatLightboxMedia;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  useLayoutEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement !== opener) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const title = t(media.kind === "video" ? "chat.videoPlayback" : "chat.imageViewer");
  const imageAlt = media.alt?.trim() || t("chat.imageViewer");

  return (
    <Dialog.Root
      open
      modal
      onOpenChange={(open, eventDetails) => {
        if (!open) {
          if (eventDetails.reason === "escape-key" && document.fullscreenElement) {
            eventDetails.cancel();
            return;
          }
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Popup
          className="chat-lightbox"
          aria-modal="true"
          onClick={event => { if (event.target === event.currentTarget) onClose(); }}
        >
          <Dialog.Title className="chat-lightbox__sr-only">{title}</Dialog.Title>
          <Dialog.Close className="chat-lightbox__close" aria-label={t("common.close")}>
            <span aria-hidden="true">✕</span>
          </Dialog.Close>
          {media.kind === "video"
            ? <video className="chat-lightbox__video" src={media.src} controls autoPlay playsInline />
            : <img className="chat-lightbox__img" src={media.src} alt={imageAlt} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
