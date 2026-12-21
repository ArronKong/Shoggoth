import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import mediaTypes from "../../../managed-agent-file-media-types.json";
import {
  ApiError,
  getManagedAgentFile,
  managedAgentFileUrl,
  revealManagedAgentFile,
} from "../api/client";
import { managedAgentFileFromHref } from "../lib/appLinks";
import type { WatchFile } from "../types";
import ChatFileButton from "./ChatFileButton";
import { useToast } from "./ui";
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
type OpenMedia = (media: ChatLightboxMedia) => void;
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
  onOpen: OpenMedia;
}) {
  const { t } = useTranslation();
  const [media, setMedia] = useState<{ name: string; kind: ChatLightboxMedia["kind"] }>();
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
            onClick={(event) => onOpen({ src, kind, trigger: event.currentTarget })}
            aria-label={openLabel}
            title={openLabel}
          >
            <img
              className="chat-att-thumb"
              data-chat-image={!video || undefined}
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
  onOpen: OpenMedia;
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
        onClick={(event) => onOpen({ src, kind: "image", trigger: event.currentTarget })}
        aria-label={openLabel}
        title={openLabel}
      >
        <img
          className="chat-att-thumb"
          data-chat-image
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
  attachments?: readonly WatchFile[];
  onOpen: OpenMedia;
};

function arePublishedMediaPropsEqual(
  prev: ChatPublishedMediaProps,
  next: ChatPublishedMediaProps,
): boolean {
  if (prev.onOpen !== next.onOpen || prev.attachments !== next.attachments) return false;
  if (prev.markdownParts === next.markdownParts) return true;
  if (prev.markdownParts.length !== next.markdownParts.length) return false;
  for (let i = 0; i < prev.markdownParts.length; i += 1) {
    if (prev.markdownParts[i] !== next.markdownParts[i]) return false;
  }
  return true;
}

function ManagedFileButton({ file, name }: { file: FileLink; name: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const open = async () => {
    try {
      // The host rechecks ownership and file status, and only reveals file
      // types for which opening is not allowed.
      await revealManagedAgentFile(file.backend, file.agentId, file.fileId, true);
    } catch (error) {
      const fallback = t("agents.managedFiles.unavailable");
      toast.error(
        error instanceof ApiError && error.code
          ? t(`agents.managedFiles.errors.${error.code}`, { defaultValue: fallback })
          : fallback,
      );
    }
  };
  return (
    <ChatFileButton
      name={name}
      title={`${t("agents.managedFiles.open")} · ${name}`}
      onClick={() => void open()}
    />
  );
}

const ChatPublishedMedia = memo(function ChatPublishedMedia({
  markdownParts,
  attachments,
  onOpen,
}: ChatPublishedMediaProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const imageContext = useContext(ChatMediaContext);
  const { files, buttons } = useMemo(() => {
    const files = managedAgentFileLinksInMarkdown(markdownParts, window.location.href);
    const buttons = new Map<string, { file: FileLink; name: string }>();
    if (attachments && imageContext)
      for (const attachment of attachments) {
        const file = managedAgentFileFromHref(attachment.url, window.location.href);
        if (
          !file ||
          file.backend !== imageContext.backendId ||
          file.fileId !== attachment.id ||
          !imageContext.sessionKey.startsWith(`agent:${file.agentId}:`)
        )
          continue;
        const key = JSON.stringify([file.backend, file.agentId, file.fileId]);
        if (files.has(key)) continue;
        buttons.set(key, { file, name: attachment.name });
        if (
          mediaTypeByExtension.has(
            attachment.name.slice(attachment.name.lastIndexOf(".")).toLowerCase(),
          )
        )
          files.set(key, file);
      }
    return { files, buttons };
  }, [markdownParts, attachments, imageContext]);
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

  if (!hasMedia && !buttons.size) return null;
  return (
    <div ref={rowRef} className={`chat-att-row ${buttons.size ? styles.files : styles.row}`}>
      {nearViewport &&
        Array.from(files, ([key, file]) => (
          <PublishedMedia key={key} file={file} onOpen={onOpen} />
        ))}
      {nearViewport &&
        sessionImages.map((image) => (
          <SessionImageMedia key={image.src} image={image} onOpen={onOpen} />
        ))}
      {buttons.size > 0 && (
        <div className={styles.buttons} data-watch-files="">
          {Array.from(buttons, ([key, entry]) => (
            <ManagedFileButton key={key} {...entry} />
          ))}
        </div>
      )}
    </div>
  );
}, arePublishedMediaPropsEqual);

export default ChatPublishedMedia;
