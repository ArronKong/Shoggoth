import { IconClose } from "./ActionIcons";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export type ChatLightboxMedia = { src: string; kind: "image" | "video"; trigger?: HTMLElement };

export default function ChatMediaLightbox({
  media,
  onClose,
}: {
  media: ChatLightboxMedia;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [images, setImages] = useState<string[]>([]);
  const [current, setCurrent] = useState(media.src);
  const index = images.indexOf(current);
  const multiple = media.kind === "image" && images.length > 1 && index >= 0;

  useLayoutEffect(() => {
    setCurrent(media.src);
    // Only use images rendered by this message. In particular, a video cover
    // or a file that failed validation must never become a gallery item.
    const message =
      media.kind === "image" &&
      media.trigger?.closest("[data-message-key], [data-immersive-message], [data-seq]");
    if (!message) return;
    const collect = () => {
      const sources = new Map<string, string>();
      for (const img of message.querySelectorAll<HTMLImageElement>(
        "img[data-chat-image], img.markdown-inline-image",
      )) {
        if (!img.complete || !img.naturalWidth || img.closest("[hidden]")) continue;
        if (media.trigger?.contains(img)) sources.set(img.src, media.src);
        else if (!sources.has(img.src)) sources.set(img.src, img.getAttribute("src") || img.src);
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

  const step = useCallback(
    (direction: number) => {
      if (!multiple) return;
      setCurrent(
        (src) => images[(images.indexOf(src) + direction + images.length) % images.length],
      );
    },
    [images, multiple],
  );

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
      if (document.fullscreenElement) return;
      const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (
        event.key !== "Escape" &&
        (!direction || !multiple || event.metaKey || event.ctrlKey || event.altKey)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (direction) step(direction);
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, multiple, step]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!multiple || !dialog) return;
    // A single trackpad swipe also sends a tail of inertial wheel events.
    let last = 0,
      distance = 0,
      moved = false;
    const swipe = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (event.timeStamp - last > 160) {
        distance = 0;
        moved = false;
      }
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
        <IconClose size={24} />
      </button>
      {media.kind === "video" ? (
        // biome-ignore lint/a11y/useMediaCaption: preserve baseline media element
        <video className="chat-lightbox__video" src={media.src} controls autoPlay playsInline />
      ) : (
        <img className="chat-lightbox__img" src={current} alt="" referrerPolicy="no-referrer" />
      )}
      {multiple && (
        <>
          {[-1, 1].map((direction) => {
            const label = t(direction < 0 ? "chat.previousImage" : "chat.nextImage");
            return (
              <button
                key={direction}
                type="button"
                className={`chat-lightbox__nav is-${direction < 0 ? "prev" : "next"}`}
                aria-label={label}
                title={label}
                onClick={() => step(direction)}
              >
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={direction < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
                </svg>
              </button>
            );
          })}
          <span className="chat-lightbox__count" role="status" aria-atomic="true">
            {index + 1} / {images.length}
          </span>
        </>
      )}
    </div>
  );
}
