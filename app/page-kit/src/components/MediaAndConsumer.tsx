import React, { useContext, useState } from "react";
import { PageHostContext, resolveAssetUrl, useGrokTheme } from "../theme";
import { AudioPlayer } from "./AudioPlayer";
import { Properties } from "./ListsAndData";
import type {
  AudioProps,
  CardCarouselProps,
  CardGridProps,
  FootnoteProps,
  GalleryProps,
  ImageProps,
  LinkButtonProps,
  PageHeroProps,
  PageMetaProps,
  PhotoStripProps,
  ProductCardProps,
  ProductRowsProps,
  RatingSummaryProps,
  TextLinkProps,
  VideoProps,
} from "../types";

function parseAspectRatio(ratio?: number | string): string | undefined {
  if (ratio === undefined) return undefined;
  if (typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0) return String(ratio);
  if (typeof ratio === "string" && ratio.trim()) return ratio.trim();
  return undefined;
}

export function Image({
  src,
  alt,
  caption,
  fit = "contain",
  width,
  height,
  ratio,
}: ImageProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const resolved = resolveAssetUrl(src, host.assets);
  const [broken, setBroken] = useState(false);

  return (
    <figure style={{ margin: 0, width: width ?? "100%", maxWidth: "100%" }}>
      <div
        className="spk-image-box"
        style={{
          height: height ?? undefined,
          aspectRatio: !height ? parseAspectRatio(ratio) : undefined,
        }}
      >
        {resolved && !broken ? (
          <img
            src={resolved}
            alt={alt}
            onError={() => setBroken(true)}
            style={{
              display: "block",
              width: "100%",
              height: height || ratio ? "100%" : "auto",
              objectFit: fit,
            }}
          />
        ) : (
          <div className="spk-image-placeholder">
            <span>{alt || `资源不可用 (${src})`}</span>
          </div>
        )}
      </div>
      {caption ? <figcaption className="spk-caption">{caption}</figcaption> : null}
    </figure>
  );
}

export function Video({
  src,
  alt,
  poster,
  caption,
  autoplay = true,
  loop,
  controls = true,
  fit = "contain",
  width,
  height,
  ratio = "16 / 9",
}: VideoProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const resolved = resolveAssetUrl(src, host.assets);
  const posterUrl = resolveAssetUrl(poster, host.assets) ?? undefined;

  return (
    <figure style={{ margin: 0, width: width ?? "100%", maxWidth: "100%" }}>
      <div
        className="spk-image-box"
        style={{
          height: height ?? undefined,
          aspectRatio: !height ? parseAspectRatio(ratio) : undefined,
        }}
      >
        {resolved ? (
          <video
            src={resolved}
            poster={posterUrl}
            autoPlay={autoplay}
            muted={autoplay}
            loop={loop ?? autoplay}
            controls={controls}
            playsInline
            aria-label={alt}
            style={{
              display: "block",
              width: "100%",
              height: "100%",
              objectFit: fit,
            }}
          />
        ) : (
          <div className="spk-image-placeholder">{alt}</div>
        )}
      </div>
      {caption ? <figcaption className="spk-caption">{caption}</figcaption> : null}
    </figure>
  );
}

export function Audio({ src, alt, caption, loop = false, width }: AudioProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const resolved = resolveAssetUrl(src, host.assets);

  return (
    <figure style={{ margin: 0, width: width ?? "100%", maxWidth: "100%" }}>
      {resolved ? (
        <AudioPlayer src={resolved} label={alt} loop={loop} />
      ) : (
        <div className="spk-image-box">
          <div className="spk-image-placeholder">{alt}</div>
        </div>
      )}
      {caption ? <figcaption className="spk-caption">{caption}</figcaption> : null}
    </figure>
  );
}

export function PageHero({ children, eyebrow, eyebrowMark }: PageHeroProps): React.JSX.Element {
  const theme = useGrokTheme();
  const host = useContext(PageHostContext);
  const markUrl = resolveAssetUrl(eyebrowMark, host.assets);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {children}
      {eyebrow ? (
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 13,
            fontWeight: 500,
            color: theme.text.secondary,
          }}
        >
          {markUrl ? (
            <img src={markUrl} alt="" style={{ width: 16, height: 16, borderRadius: 4 }} />
          ) : null}
          <span>{eyebrow}</span>
        </div>
      ) : null}
    </div>
  );
}
(PageHero as unknown as { __spkPageHero: boolean }).__spkPageHero = true;

export function Gallery({ photos, height = 340 }: GalleryProps): React.JSX.Element | null {
  const host = useContext(PageHostContext);
  const [index, setIndex] = useState(0);
  const list = photos.slice(0, 8);
  if (list.length === 0) return null;

  const current = list[Math.min(index, list.length - 1)];
  const resolved = resolveAssetUrl(current.src, host.assets);

  return (
    <div className="spk-image-box" style={{ height, position: "relative" }}>
      {resolved ? (
        <img
          src={resolved}
          alt={current.alt || ""}
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        <div className="spk-image-placeholder" style={{ height: "100%" }}>
          {current.alt || current.src}
        </div>
      )}
      {list.length > 1 ? (
        <>
          <button
            type="button"
            className="spk-gallery-arrow spk-gallery-arrow--previous"
            aria-label="上一张"
            onClick={() => setIndex((i) => (i - 1 + list.length) % list.length)}
          >
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
              <path
                d="M15.5 5 8.5 12l7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="spk-gallery-arrow spk-gallery-arrow--next"
            aria-label="下一张"
            onClick={() => setIndex((i) => (i + 1) % list.length)}
          >
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
              <path
                d="M8.5 5 15.5 12l-7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <div
            style={{
              position: "absolute",
              bottom: 12,
              left: "50%",
              transform: "translateX(-50%)",
              display: "flex",
              gap: 6,
              padding: "5px 9px",
              borderRadius: 999,
              background: "rgba(0,0,0,0.36)",
            }}
          >
            {list.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`第 ${i + 1} 张`}
                onClick={() => setIndex(i)}
                style={{
                  width: 7,
                  height: 7,
                  padding: 0,
                  border: 0,
                  borderRadius: 999,
                  cursor: "pointer",
                  background: i === index ? "#ffffff" : "rgba(255,255,255,0.45)",
                }}
              />
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function RatingSummary({ rating, reviews }: RatingSummaryProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!Number.isFinite(rating)) return null;
  const clamped = Math.max(0, Math.min(5, rating));

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      <span
        style={{
          fontSize: 22,
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
          color: theme.text.primary,
        }}
      >
        {clamped.toFixed(1)}
      </span>
      <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute */}
        <div
          style={{ display: "inline-flex", gap: 2 }}
          aria-label={`评分 ${clamped.toFixed(1)} / 5`}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <svg
              aria-hidden="true"
              key={n}
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill={clamped >= n - 0.25 ? theme.text.warning : theme.border.default}
            >
              <path d="M8 1.4l2 4.1 4.5.7-3.3 3.2.8 4.5L8 11.7 4 13.9l.8-4.5L1.5 6.2 6 5.5 8 1.4z" />
            </svg>
          ))}
        </div>
        {reviews !== undefined ? (
          <span style={{ fontSize: 12, color: theme.text.tertiary }}>
            {typeof reviews === "number"
              ? `${reviews.toLocaleString("en-US")} 条评价`
              : `${reviews} 条评价`}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function PhotoStrip({
  items,
  tileWidth = 156,
  imageHeight,
}: PhotoStripProps): React.JSX.Element | null {
  const host = useContext(PageHostContext);
  const theme = useGrokTheme();
  if (!items || items.length === 0) return null;
  const imgH = imageHeight ?? tileWidth;

  return (
    <div style={{ display: "flex", gap: 12, overflowX: "auto", paddingBottom: 6 }}>
      {items.map((item, i) => {
        const resolved = resolveAssetUrl(item.image, host.assets);
        return (
          <div
            key={i}
            style={{
              width: tileWidth,
              flexShrink: 0,
              borderRadius: 14,
              border: `1px solid ${theme.border.default}`,
              background: theme.bg.base,
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div style={{ height: imgH, background: theme.bg.subtle }}>
              {resolved ? (
                <img
                  src={resolved}
                  alt={item.alt || item.title || ""}
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
              ) : (
                <div
                  className="spk-image-placeholder"
                  style={{ height: "100%", minHeight: 0, padding: 10 }}
                >
                  {item.alt || item.title || ""}
                </div>
              )}
            </div>
            {item.title ? (
              <div
                style={{ padding: "10px 11px", display: "flex", flexDirection: "column", gap: 2 }}
              >
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: theme.text.primary,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.title}
                </div>
                {item.price ? (
                  <div style={{ fontSize: 13, fontWeight: 500, color: theme.text.primary }}>
                    {item.price}
                  </div>
                ) : null}
                {item.store || item.note ? (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: theme.text.tertiary,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {[item.store, item.note].filter(Boolean).join(" · ")}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function ProductCard({
  title,
  price,
  note,
  store,
  rating,
  reviews,
  image,
  alt,
  badge,
  href,
  imageHeight = 200,
  photos,
  details,
  viewLabel = "查看",
  compact = false,
  children,
}: ProductCardProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const theme = useGrokTheme();
  const imgSrc = resolveAssetUrl(image ?? photos?.[0]?.src, host.assets);

  return (
    <div
      style={{
        borderRadius: 16,
        border: `1px solid ${theme.border.default}`,
        background: theme.bg.base,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        height: "100%",
      }}
    >
      {photos && photos.length > 1 ? (
        <Gallery photos={photos} height={compact ? 140 : imageHeight} />
      ) : image ? (
        <div
          style={{
            height: compact ? 140 : imageHeight,
            background: theme.bg.subtle,
            position: "relative",
          }}
        >
          {imgSrc ? (
            <img
              src={imgSrc}
              alt={alt || title}
              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
            />
          ) : (
            <div className="spk-image-placeholder" style={{ height: "100%", minHeight: 0 }}>
              {alt || title}
            </div>
          )}
          {badge ? (
            <span
              style={{
                position: "absolute",
                top: 10,
                left: 10,
                padding: "2px 8px",
                borderRadius: 999,
                fontSize: 11.5,
                fontWeight: 600,
                background: theme.fill.primary,
                color: theme.text.onPrimary,
              }}
            >
              {badge}
            </span>
          ) : null}
        </div>
      ) : null}

      <div
        style={{
          padding: compact ? "12px 13px" : "16px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
          flex: 1,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div
            style={{ fontSize: compact ? 14 : 15.5, fontWeight: 600, color: theme.text.primary }}
          >
            {title}
          </div>
          {price ? (
            <div
              style={{
                fontSize: compact ? 13.5 : 15,
                fontWeight: 600,
                fontVariantNumeric: "tabular-nums",
                flexShrink: 0,
              }}
            >
              {price}
            </div>
          ) : null}
        </div>
        {note ? (
          <div style={{ fontSize: 13, lineHeight: "18px", color: theme.text.secondary }}>
            {note}
          </div>
        ) : null}
        {store || rating !== undefined ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              fontSize: 12.5,
              color: theme.text.tertiary,
            }}
          >
            {store ? <span>{store}</span> : null}
            {rating !== undefined ? (
              <span>
                ★ {rating.toFixed(1)}
                {reviews !== undefined ? ` (${reviews})` : ""}
              </span>
            ) : null}
          </div>
        ) : null}
        {!compact && details && details.length > 0 ? (
          <div style={{ marginTop: 6 }}>
            <Properties items={details} />
          </div>
        ) : null}
        {!compact && (children || href) ? (
          <div
            style={{
              marginTop: "auto",
              paddingTop: 10,
              display: "flex",
              gap: 8,
              alignItems: "center",
            }}
          >
            {children}
            {href ? <LinkButton label={viewLabel} href={href} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ProductRows({ items }: ProductRowsProps): React.JSX.Element | null {
  const host = useContext(PageHostContext);
  const theme = useGrokTheme();
  if (!items || items.length === 0) return null;

  return (
    <div
      style={{
        border: `1px solid ${theme.border.default}`,
        borderRadius: 14,
        overflow: "hidden",
        background: theme.bg.base,
      }}
    >
      {items.map((item, i) => {
        const imgSrc = resolveAssetUrl(item.image, host.assets);
        return (
          <div
            key={i}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              padding: "12px 16px",
              borderBottom: i < items.length - 1 ? `1px solid ${theme.border.subtle}` : "none",
            }}
          >
            {item.image ? (
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 10,
                  overflow: "hidden",
                  background: theme.bg.subtle,
                  flexShrink: 0,
                }}
              >
                {imgSrc ? (
                  <img
                    src={imgSrc}
                    alt={item.alt || item.title}
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                ) : null}
              </div>
            ) : null}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 14.5, fontWeight: 600, color: theme.text.primary }}>
                  {item.title}
                </span>
                {item.badge ? (
                  <span
                    style={{
                      fontSize: 11,
                      padding: "1px 7px",
                      borderRadius: 999,
                      background: theme.fill.secondary,
                      color: theme.text.secondary,
                    }}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </div>
              <div style={{ fontSize: 13, color: theme.text.secondary }}>
                {[
                  item.store,
                  item.note,
                  item.rating !== undefined ? `★ ${item.rating.toFixed(1)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            {item.price ? (
              <div
                style={{
                  fontSize: 14.5,
                  fontWeight: 600,
                  fontVariantNumeric: "tabular-nums",
                  flexShrink: 0,
                }}
              >
                {item.price}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function CardCarousel({ children, label }: CardCarouselProps): React.JSX.Element | null {
  const items = React.Children.toArray(children).filter(Boolean);
  if (items.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
    <div
      aria-label={label}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${Math.min(3, items.length)}, minmax(240px, 1fr))`,
        gap: 16,
      }}
    >
      {items}
    </div>
  );
}

export function CardGrid({ children, label }: CardGridProps): React.JSX.Element | null {
  const items = React.Children.toArray(children).filter(Boolean);
  if (items.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
    <div
      aria-label={label}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
        gap: 14,
      }}
    >
      {items}
    </div>
  );
}

export function PageMeta({ children }: PageMetaProps): React.JSX.Element {
  const theme = useGrokTheme();
  return (
    <div style={{ fontSize: 13.5, lineHeight: "20px", color: theme.text.tertiary }}>{children}</div>
  );
}

export function Footnote({ children }: FootnoteProps): React.JSX.Element {
  const theme = useGrokTheme();
  return (
    <p
      style={{
        margin: "12px 0 0",
        textAlign: "center",
        fontSize: 12.5,
        lineHeight: "18px",
        color: theme.text.tertiary,
      }}
    >
      {children}
    </p>
  );
}

export function LinkButton({
  label,
  href,
  variant = "button",
  mark,
}: LinkButtonProps): React.JSX.Element | null {
  const host = useContext(PageHostContext);
  const theme = useGrokTheme();
  if (!label || !href) return null;
  const markUrl = resolveAssetUrl(mark, host.assets);

  const onClick = (e: React.MouseEvent) => {
    if (host.onExternalLink) {
      e.preventDefault();
      host.onExternalLink(href);
    }
  };

  if (variant === "text") {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          color: theme.text.accent,
          textDecoration: "none",
          fontSize: 14,
          fontWeight: 500,
        }}
      >
        {markUrl ? <img src={markUrl} alt="" style={{ width: 14, height: 14 }} /> : null}
        <span>{label}</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
      className="spk-btn spk-btn--quiet"
      style={{ textDecoration: "none", width: "fit-content" }}
    >
      {markUrl ? <img src={markUrl} alt="" style={{ width: 14, height: 14 }} /> : null}
      <span>{label}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}

export function TextLink({ children, href, mark }: TextLinkProps): React.JSX.Element {
  const host = useContext(PageHostContext);
  const theme = useGrokTheme();
  const markUrl = resolveAssetUrl(mark, host.assets);

  if (!href) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (host.onExternalLink) {
          e.preventDefault();
          host.onExternalLink(href);
        }
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        color: theme.text.accent,
        textDecoration: "none",
      }}
    >
      {markUrl ? <img src={markUrl} alt="" style={{ width: 13, height: 13 }} /> : null}
      <span>{children}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}
