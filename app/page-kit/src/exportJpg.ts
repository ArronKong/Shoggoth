import {
  BRAND_PADDING,
  STAMP_FONT,
  exportBrandSrc,
  formatPageExportStamp,
  loadStampFont,
} from "./exportBrand";

const EXPORT_WIDTH = 1_920;
const MAX_IMAGE_SIDE = 16_384;
const MAX_IMAGE_PIXELS = 24_000_000;
const FRAME_INSET = 40;
const PAGE_INLINE_INSET = 60;
const PAGE_WIDTH = EXPORT_WIDTH - 2 * FRAME_INSET;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * PAGE_INLINE_INSET;
const PAGE_TOP = 100;
const PAGE_RADIUS = 24;

interface ExportLayout {
  pageHeight: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
}

async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

function fitExportLayout(pageHeight: number): ExportLayout {
  const height = PAGE_TOP + pageHeight + FRAME_INSET;
  const aspect = EXPORT_WIDTH / height;
  // Retain the full page when an unusually tall export must fit the canvas budget.
  const pixelWidth = Math.max(
    1,
    Math.floor(
      Math.min(EXPORT_WIDTH, MAX_IMAGE_SIDE * aspect, Math.sqrt(MAX_IMAGE_PIXELS * aspect)),
    ),
  );
  const pixelHeight = Math.max(
    1,
    Math.min(
      MAX_IMAGE_SIDE,
      Math.floor(MAX_IMAGE_PIXELS / pixelWidth),
      Math.round(pixelWidth / aspect),
    ),
  );
  return { pageHeight, height, pixelWidth, pixelHeight };
}

function composeExport(
  context: CanvasRenderingContext2D,
  page: HTMLImageElement,
  brand: HTMLImageElement,
  stamp: string,
  { pageHeight, height, pixelWidth, pixelHeight }: ExportLayout,
): void {
  const { canvas } = context;
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  context.scale(pixelWidth / EXPORT_WIDTH, pixelHeight / height);

  context.fillStyle = "#f8f5ee";
  context.fillRect(0, 0, EXPORT_WIDTH, height);
  context.drawImage(brand, FRAME_INSET - BRAND_PADDING, FRAME_INSET - BRAND_PADDING);
  context.fillStyle = "rgba(0, 0, 0, 0.5)";
  context.font = STAMP_FONT;
  context.textAlign = "right";
  context.textBaseline = "top";
  context.fillText(stamp, EXPORT_WIDTH - FRAME_INSET, 42);

  context.beginPath();
  context.roundRect(FRAME_INSET, PAGE_TOP, PAGE_WIDTH, pageHeight, PAGE_RADIUS);
  context.clip();
  context.drawImage(page, FRAME_INSET, PAGE_TOP, PAGE_WIDTH, pageHeight);
}

function videoStill(video: HTMLVideoElement): string {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth)
    return video.poster;

  const scale = Math.min(1, 1_920 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return video.poster;
  try {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.92);
  } catch {
    return video.poster;
  }
}

function cloneContent(target: HTMLElement): HTMLElement {
  const clone = target.cloneNode(true) as HTMLElement;
  const selector = "input, textarea, select, canvas, video";
  const originals = target.querySelectorAll(selector);
  const copies = clone.querySelectorAll(selector);

  originals.forEach((element, i) => {
    const copy = copies[i];
    if (element instanceof HTMLInputElement) {
      copy.setAttribute("value", element.value);
      copy.toggleAttribute("checked", element.checked);
    } else if (element instanceof HTMLTextAreaElement) {
      copy.textContent = element.value;
    } else if (element instanceof HTMLSelectElement && copy instanceof HTMLSelectElement) {
      Array.from(copy.options).forEach((option, index) => {
        option.toggleAttribute("selected", element.options[index].selected);
      });
    } else if (element instanceof HTMLCanvasElement || element instanceof HTMLVideoElement) {
      const image = document.createElement("img");
      image.className = element.className;
      image.style.cssText = element.style.cssText;
      const { width, height } = element.getBoundingClientRect();
      const { objectFit, objectPosition } = getComputedStyle(element);
      Object.assign(image.style, {
        width: `${width}px`,
        height: `${height}px`,
        objectFit,
        objectPosition,
      });
      try {
        const src = element instanceof HTMLVideoElement ? videoStill(element) : element.toDataURL();
        if (src) image.src = src;
      } catch {
        // Keep the media slot in place if its pixels cannot be read.
      }
      copy.replaceWith(image);
    }
  });
  return clone;
}

function snapshotStyles(): string {
  // Keep the reader's responsive layout when the SVG viewport grows wider.
  const rules = Array.from(document.head.querySelectorAll("style")).flatMap((style) =>
    Array.from(style.sheet?.cssRules ?? []),
  );
  return rules
    .map((rule) => {
      if (!(rule instanceof CSSMediaRule)) return rule.cssText;
      if (!window.matchMedia(rule.conditionText).matches) return "";
      return Array.from(rule.cssRules, (activeRule) => activeRule.cssText).join("\n");
    })
    .join("\n");
}

async function renderPageImage(
  target: HTMLElement,
  readerWidth: number,
): Promise<{ image: HTMLImageElement; layout: ExportLayout }> {
  const clone = cloneContent(target);
  const originalPage = target.querySelector<HTMLElement>(".spk-page");
  const clonedPage = clone.querySelector<HTMLElement>(".spk-page");
  let width = readerWidth;
  if (originalPage && clonedPage) {
    const style = getComputedStyle(originalPage);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const contentWidth = originalPage.getBoundingClientRect().width - padding;
    if (contentWidth > 0) {
      // Keep the reader's line breaks and add only the export's own side padding.
      const cssPixelsPerOutputPixel = contentWidth / CONTENT_WIDTH;
      width = PAGE_WIDTH * cssPixelsPerOutputPixel;
      clonedPage.style.maxWidth = "none";
      clonedPage.style.paddingInline = `${PAGE_INLINE_INSET * cssPixelsPerOutputPixel}px`;
    }
  }

  const snapshot = document.createElement("div");
  snapshot.style.width = `${width}px`;
  snapshot.style.background = getComputedStyle(document.body).backgroundColor;
  snapshot.style.colorScheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";

  const stylesheet = document.createElement("style");
  stylesheet.textContent =
    snapshotStyles() +
    `
    .spk-toc, .spk-floating { position: static !important; }
    [data-spk-back-to-top] { display: none !important; }
    .spk-table-cell--long { min-width: 0; }
  `;
  snapshot.append(stylesheet, clone);

  // Measure the reflowed copy in isolation before serializing it.
  const measurement = document.createElement("div");
  measurement.inert = true;
  Object.assign(measurement.style, {
    position: "fixed",
    inset: "0",
    overflow: "hidden",
    visibility: "hidden",
  });
  measurement.attachShadow({ mode: "closed" }).append(snapshot);
  document.body.append(measurement);
  let height: number;
  try {
    await Promise.allSettled(Array.from(clone.querySelectorAll("img"), (image) => image.decode()));
    height = snapshot.scrollHeight;
  } finally {
    measurement.remove();
  }
  snapshot.style.minHeight = `${height}px`;

  const layout = fitExportLayout((height * PAGE_WIDTH) / width);
  const imageWidth = Math.max(1, Math.round((PAGE_WIDTH * layout.pixelWidth) / EXPORT_WIDTH));
  const imageHeight = Math.max(
    1,
    Math.round((layout.pageHeight * layout.pixelHeight) / layout.height),
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">` +
    `<foreignObject width="${width}" height="${height}">${new XMLSerializer().serializeToString(snapshot)}</foreignObject></svg>`;
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  return { image, layout };
}

export async function exportPageJpg(target: HTMLElement): Promise<Blob> {
  const stamp = formatPageExportStamp(new Date());
  const [brand] = await Promise.all([
    loadImage(exportBrandSrc()),
    document.fonts.ready,
    loadStampFont(),
  ]);
  const readerWidth = Math.ceil(target.getBoundingClientRect().width);
  if (!readerWidth || !target.scrollHeight) throw new Error("Page has no image content");

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Page image canvas is unavailable");
  const { image, layout } = await renderPageImage(target, readerWidth);
  composeExport(context, image, brand, stamp, layout);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === "image/jpeg") resolve(blob);
        else reject(new Error("Page image could not be encoded as JPG"));
      },
      "image/jpeg",
      0.96,
    );
  });
}
