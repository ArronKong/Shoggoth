import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import mediaTypes from "../../../managed-agent-file-media-types.json";
import { getManagedAgentFile, managedAgentFileUrl } from "../api/client";
import type { managedAgentFileFromHref } from "../lib/appLinks";
import {
  managedAgentFileLinksInMarkdown,
  sessionImageLinksInMarkdown,
  type SessionImageLink,
} from "../lib/markdown";
import { CHAT_MEDIA_READY_EVENT } from "../lib/chatReplyScroll";
import { ChatMediaContext } from "./ChatMediaContext";
import type { ChatLightboxMedia } from "./ChatMediaLightbox";
import styles from "./ChatPublishedMedia.module.css";

type FileLink = NonNullable<ReturnType<typeof managedAgentFileFromHref>>;
type MediaKind = ChatLightboxMedia["kind"];
const mediaTypeByExtension = new Map(Object.entries(mediaTypes));
const supportedMimeTypes = new Set(mediaTypeByExtension.values());

function formatVideoDuration(duration: number): string {
  const seconds = Math.floor(duration);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainingSeconds = String(seconds % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${remainingSeconds}`
    : `${minutes}:${remainingSeconds}`;
}

function videoCoverFromFrame(video: HTMLVideoElement): string | undefined {
  if (!video.videoWidth || !video.videoHeight) return;
  const scale = Math.min(1, 480 / video.videoWidth, 440 / video.videoHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.86);
}

function PublishedMedia({
  file: { backend, agentId, fileId },
  onOpen,
}: {
  file: FileLink;
  onOpen: (src: string, kind: MediaKind) => void;
}) {
  const { t } = useTranslation();
  const [media, setMedia] = useState<{ name: string; kind: MediaKind }>();
  const [videoCover, setVideoCover] = useState<{ src: string; duration?: number }>();
  const [loaded, setLoaded] = useState(false);
  const readingPosition = useRef<{ viewport: HTMLElement; top: number; height: number }>();

  useEffect(() => {
    const controller = new AbortController();
    void getManagedAgentFile(backend, agentId, fileId, controller.signal)
      .then(({ file }) => {
        if (controller.signal.aborted || file?.fileId !== fileId || file.status !== "available")
          return;
        const previewType = mediaTypeByExtension.get(
          file.name.slice(file.name.lastIndexOf(".")).toLowerCase(),
        );
        if (!previewType) return;
        const kind = previewType.startsWith("video/") ? "video" : "image";
        // Older publications sometimes have missing or generic metadata. The
        // browser still has to decode a frame before the preview becomes visible.
        const mimeType = file.mimeType === "video/x-m4v" ? "video/mp4" : file.mimeType;
        if (
          mimeType &&
          mimeType !== "application/octet-stream" &&
          (!mimeType.startsWith(`${kind}/`) || !supportedMimeTypes.has(mimeType))
        )
          return;
        setMedia({ name: file.name, kind });
      })
      .catch(() => {
        /* The original message link remains available. */
      });
    return () => controller.abort();
  }, [backend, agentId, fileId]);

  useLayoutEffect(() => {
    const previous = readingPosition.current;
    readingPosition.current = undefined;
    if (!loaded || !previous) return;
    const { viewport, top, height } = previous;
    const addedHeight = viewport.scrollHeight - height;
    if (addedHeight <= 0 || Math.abs(viewport.scrollTop - top) > 2) return;
    viewport.dispatchEvent(new Event(CHAT_MEDIA_READY_EVENT));
  }, [loaded]);

  if (!media) return null;
  const { name, kind } = media;
  const video = kind === "video";
  const src = managedAgentFileUrl(backend, agentId, fileId, true);
  const openLabel = t(video ? "chat.publishedVideoPlay" : "chat.publishedImageOpen", { name });
  const coverSrc = video ? videoCover?.src : src;
  const duration = videoCover?.duration;
  const showPreview = (element: HTMLElement) => {
    const viewport = element.closest<HTMLElement>("[data-chat-media-viewport]");
    if (
      !loaded &&
      viewport?.clientHeight &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2
    ) {
      readingPosition.current = {
        viewport,
        top: viewport.scrollTop,
        height: viewport.scrollHeight,
      };
    }
    setLoaded(true);
  };
  return (
    <>
      {video && !videoCover && (
        // biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline aria-hidden markup
        <video
          className={styles.decoder}
          src={src}
          preload="auto"
          muted
          playsInline
          aria-hidden="true"
          onLoadedData={({ currentTarget }) => {
            if (!currentTarget.videoWidth || currentTarget.duration === 0) {
              setMedia(undefined);
              return;
            }
            // Snapshot a frame after the compositor has received it.
            let frame: number | undefined = currentTarget.requestVideoFrameCallback(() => {
              frame = undefined;
              currentTarget.pause();
              if (!currentTarget.isConnected) return;
              try {
                const cover = videoCoverFromFrame(currentTarget);
                if (cover) {
                  const duration = currentTarget.duration;
                  setVideoCover({
                    src: cover,
                    duration: Number.isFinite(duration) && duration >= 0 ? duration : undefined,
                  });
                  return;
                }
              } catch {
                /* Keep the link if a frame cannot be captured. */
              }
              setMedia(undefined);
            });
            void currentTarget.play().catch(() => {
              if (frame === undefined) return;
              currentTarget.cancelVideoFrameCallback(frame);
              if (currentTarget.isConnected) setMedia(undefined);
            });
          }}
          onError={() => setMedia(undefined)}
        />
      )}
      <div
        className={styles.media}
        hidden={!loaded}
        data-chat-published-image={!video || undefined}
        data-chat-published-video={video || undefined}
      >
        {coverSrc && (
          <button
            type="button"
            className={video ? `${styles.open} ${styles.play}` : styles.open}
            onClick={() => onOpen(src, kind)}
            aria-label={openLabel}
            title={openLabel}
          >
            <img
              className="chat-att-thumb"
              src={coverSrc}
              alt={name}
              decoding="async"
              onLoad={(event) => showPreview(event.currentTarget)}
              onError={() => setMedia(undefined)}
            />
            {video && (
              <span className="chat-att-play" aria-hidden="true">
                ▶
              </span>
            )}
            {duration !== undefined && (
              <time className={styles.duration} dateTime={`PT${duration}S`}>
                {formatVideoDuration(duration)}
              </time>
            )}
          </button>
        )}
      </div>
    </>
  );
}

function SessionImageMedia({
  image: { src, label },
  onOpen,
}: {
  image: SessionImageLink;
  onOpen: (src: string, kind: MediaKind) => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const readingPosition = useRef<{ viewport: HTMLElement; top: number; height: number }>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [src]);

  useLayoutEffect(() => {
    const previous = readingPosition.current;
    readingPosition.current = undefined;
    if (!loaded || !previous) return;
    const { viewport, top, height } = previous;
    const addedHeight = viewport.scrollHeight - height;
    if (addedHeight <= 0 || Math.abs(viewport.scrollTop - top) > 2) return;
    viewport.dispatchEvent(new Event(CHAT_MEDIA_READY_EVENT));
  }, [loaded]);

  if (failed) return null;
  const openLabel = t("chat.publishedImageOpen", { name: label });
  const showPreview = (element: HTMLElement) => {
    const viewport = element.closest<HTMLElement>("[data-chat-media-viewport]");
    if (
      !loaded &&
      viewport?.clientHeight &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2
    ) {
      readingPosition.current = {
        viewport,
        top: viewport.scrollTop,
        height: viewport.scrollHeight,
      };
    }
    setLoaded(true);
  };
  return (
    <div className={styles.media} hidden={!loaded} data-chat-session-image>
      <button
        type="button"
        className={styles.open}
        onClick={() => onOpen(src, "image")}
        aria-label={openLabel}
        title={openLabel}
      >
        <img
          className="chat-att-thumb"
          src={src}
          alt={label}
          decoding="async"
          onLoad={(event) => showPreview(event.currentTarget)}
          onError={() => setFailed(true)}
        />
      </button>
    </div>
  );
}

type ChatPublishedMediaProps = {
  markdownParts: readonly string[];
  onOpen: (src: string, kind: MediaKind) => void;
};

function arePublishedMediaPropsEqual(
  prev: ChatPublishedMediaProps,
  next: ChatPublishedMediaProps,
): boolean {
  if (prev.onOpen !== next.onOpen) return false;
  if (prev.markdownParts === next.markdownParts) return true;
  if (prev.markdownParts.length !== next.markdownParts.length) return false;
  for (let i = 0; i < prev.markdownParts.length; i += 1) {
    if (prev.markdownParts[i] !== next.markdownParts[i]) return false;
  }
  return true;
}

const ChatPublishedMedia = memo(function ChatPublishedMedia({
  markdownParts,
  onOpen,
}: ChatPublishedMediaProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const imageContext = useContext(ChatMediaContext);
  const files = useMemo(
    () => managedAgentFileLinksInMarkdown(markdownParts, window.location.href),
    [markdownParts],
  );
  const sessionImages = useMemo(
    () => sessionImageLinksInMarkdown(markdownParts, imageContext),
    [markdownParts, imageContext],
  );
  const hasMedia = files.size > 0 || sessionImages.length > 0;
  useEffect(() => {
    if (!hasMedia || nearViewport) return;
    // The reply body is laid out even while the preview row has no visible children.
    const body = rowRef.current?.previousElementSibling;
    if (!body || typeof IntersectionObserver !== "function") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setNearViewport(true);
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [hasMedia, nearViewport]);

  if (!hasMedia) return null;
  return (
    <div ref={rowRef} className={`chat-att-row ${styles.row}`}>
      {nearViewport &&
        Array.from(files, ([key, file]) => (
          <PublishedMedia key={key} file={file} onOpen={onOpen} />
        ))}
      {nearViewport &&
        sessionImages.map((image) => (
          <SessionImageMedia key={image.src} image={image} onOpen={onOpen} />
        ))}
    </div>
  );
}, arePublishedMediaPropsEqual);

export default ChatPublishedMedia;
