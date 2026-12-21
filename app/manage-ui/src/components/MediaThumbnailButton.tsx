import type { ButtonHTMLAttributes, MouseEventHandler } from "react";
import styles from "./MediaThumbnailButton.module.css";

export interface MediaThumbnailButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children" | "onClick" | "onContextMenu"> {
  kind: "image" | "video";
  src: string;
  label: string;
  dataChatImage?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onContextMenu?: MouseEventHandler<HTMLButtonElement>;
  mediaClassName?: string;
  playClassName?: string;
}

export default function MediaThumbnailButton({
  kind,
  src,
  label,
  title,
  className,
  mediaClassName,
  playClassName,
  dataChatImage,
  onClick,
  onContextMenu,
  ...rest
}: MediaThumbnailButtonProps) {
  const isVideo = kind === "video";
  const buttonClassName = [styles.button, isVideo && styles.videoButton, className].filter(Boolean).join(" ");

  return (
    <button
      type="button"
      className={buttonClassName}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      onContextMenu={onContextMenu}
      {...rest}
    >
      {isVideo ? (
        <>
          <video
            className={mediaClassName}
            src={src}
            preload="metadata"
            muted
            playsInline
            aria-hidden="true"
          />
          <span className={playClassName} aria-hidden="true">▶</span>
        </>
      ) : (
        <img
          className={mediaClassName}
          src={src}
          alt=""
          decoding="async"
          data-chat-image={dataChatImage ? "" : undefined}
        />
      )}
    </button>
  );
}
