import exportBrand from "./assets/shoggoth-page-export-brand.svg?raw";

export const EXPORT_LABEL = "Shoggoth Page";
export const EXPORT_STAMP_META = "shoggoth-page-export-stamp";
export const STAMP_FONT = '274.315 12px "Shoggoth Page SF Pro", "SF Pro", system-ui, sans-serif';
export const BRAND_PADDING = 2;
let stampFontReady: Promise<void> | undefined;

export function loadStampFont(): Promise<void> {
  // Register the local variable font across its weight range so Chromium can
  // render the design's weight between the system's named instances.
  stampFontReady ??= new FontFace("Shoggoth Page SF Pro", 'local("SFPro-Regular")', {
    weight: "100 900",
  })
    .load()
    .then(
      (font) => {
        document.fonts.add(font);
      },
      () => undefined,
    );
  return stampFontReady;
}

export function formatPageExportStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  const time = [pad(date.getHours()), pad(date.getMinutes())].join(":");
  return `${EXPORT_LABEL} ${day} ${time}`;
}

export function exportBrandSrc(): string {
  // Give the SVG room to antialias when its edges land between output pixels.
  // The nested brand SVG retains its original Figma viewport and paths.
  const width = 141.001 + BRAND_PADDING * 2;
  const height = 20 + BRAND_PADDING * 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="-${BRAND_PADDING} -${BRAND_PADDING} ${width} ${height}">${exportBrand}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
