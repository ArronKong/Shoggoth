import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useTranslation } from "react-i18next";
import { IconClose } from "./ActionIcons";

export type ChatLightboxMedia = { src: string; kind: "image" | "video"; alt?: string; trigger?: HTMLElement };

type GalleryImage = { src: string; alt?: string };

export default function ChatMediaLightbox({ media, onClose }: {
  media: ChatLightboxMedia;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [current, setCurrent] = useState(media.src);
  const index = images.findIndex(item => item.src === current);
  const multiple = media.kind === "image" && images.length > 1 && index >= 0;

  useLayoutEffect(() => {
    setCurrent(media.src);
    // Only use images rendered by this message. In particular, a video cover
    // or a file that failed validation must never become a gallery item.
    const message = media.kind === "image" && media.trigger?.closest("[data-message-key], [data-immersive-message], [data-seq]");
    if (!message) {
      setImages([]);
      return;
    }
    const collect = () => {
      const sources = new Map<string, GalleryImage>();
      for (const img of message.querySelectorAll<HTMLImageElement>("img[data-chat-image], img.markdown-inline-image")) {
        if (!img.complete || !img.naturalWidth || img.closest("[hidden]")) continue;
        const alt = img.alt?.trim() || undefined;
        if (media.trigger?.contains(img)) {
          sources.set(img.src, { src: media.src, alt: media.alt?.trim() || alt });
        } else if (!sources.has(img.src)) {
          sources.set(img.src, { src: img.getAttribute("src") || img.src, alt });
        }
      }
      setImages([...sources.values()]);
    };
    collect();
    // Other thumbnails may finish decoding after the viewer opens.
    let frame: number;
    const onLoad = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(collect);
    };
    message.addEventListener("load", onLoad, true);
    return () => {
      cancelAnimationFrame(frame);
      message.removeEventListener("load", onLoad, true);
    };
  }, [media]);

  const step = useCallback((direction: number) => {
    if (!multiple) return;
    setCurrent(src => {
      const currentIndex = images.findIndex(item => item.src === src);
      const nextIndex = (currentIndex + direction + images.length) % images.length;
      return images[nextIndex]?.src ?? src;
    });
  }, [images, multiple]);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement !== opener) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (!multiple) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.fullscreenElement || event.metaKey || event.ctrlKey || event.altKey) return;
      const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      step(direction);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [multiple, step]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!multiple || !dialog) return;
    // A single trackpad swipe also sends a tail of inertial wheel events.
    let last = 0, distance = 0, moved = false;
    const swipe = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (event.timeStamp - last > 160) { distance = 0; moved = false; }
      last = event.timeStamp;
      if (moved) return;
      distance += event.deltaX;
      if (Math.abs(distance) < 48) return;
      moved = true;
      step(Math.sign(distance));
    };
    dialog.addEventListener("wheel", swipe, { passive: false });
    return () => dialog.removeEventListener("wheel", swipe);
  }, [multiple, step]);

  const title = t(media.kind === "video" ? "chat.videoPlayback" : "chat.imageViewer");
  const currentImage = index >= 0 ? images[index] : undefined;
  const imageAlt = currentImage?.alt?.trim() || (current === media.src ? media.alt?.trim() : undefined) || t("chat.imageViewer");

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
          ref={dialogRef}
          className="chat-lightbox"
          aria-modal="true"
          onClick={event => { if (event.target === event.currentTarget) onClose(); }}
        >
          <Dialog.Title className="chat-lightbox__sr-only">{title}</Dialog.Title>
          <Dialog.Close className="chat-lightbox__close" aria-label={t("common.close")}>
            <IconClose size={24} />
          </Dialog.Close>
          {media.kind === "video"
            ? <video className="chat-lightbox__video" src={media.src} controls autoPlay playsInline />
            : <img className="chat-lightbox__img" src={current} alt={imageAlt} referrerPolicy="no-referrer" />}
          {multiple && <>
            {[-1, 1].map(direction => {
              const label = t(direction < 0 ? "chat.previousImage" : "chat.nextImage");
              return <button key={direction} type="button" className={`chat-lightbox__nav is-${direction < 0 ? "prev" : "next"}`}
                aria-label={label} title={label} onClick={() => step(direction)}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={direction < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
                </svg>
              </button>;
            })}
            <span className="chat-lightbox__count" role="status" aria-atomic="true">{index + 1} / {images.length}</span>
          </>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
