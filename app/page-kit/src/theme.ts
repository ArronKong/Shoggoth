import { createContext, useContext } from "react";
import type { GrokTheme, PageWidth } from "./types";

const FONT_FAMILY =
  'system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif';
const FONT_MONO = 'Menlo, ui-monospace, "SF Mono", Monaco, Consolas, monospace';

const BASE_FONT = {
  family: FONT_FAMILY,
  mono: FONT_MONO,
  heading1: { fontSize: "30px", lineHeight: "36px", letterSpacing: "-0.025em" },
  heading2: { fontSize: "24px", lineHeight: "30px", letterSpacing: "-0.02em" },
  heading3: { fontSize: "20px", lineHeight: "26px", letterSpacing: "-0.015em" },
  body1: { fontSize: "16px", lineHeight: "24px", letterSpacing: "-0.005em" },
  subtext: { fontSize: "14px", lineHeight: "20px", letterSpacing: "0em" },
  table: { fontSize: "15px", lineHeight: "22px", letterSpacing: "0em" },
  metric: { fontSize: "24px", lineHeight: "30px", letterSpacing: "-0.02em" },
  body2: { fontSize: "13px", lineHeight: "18px", letterSpacing: "0em" },
  label: { fontSize: "12px", lineHeight: "16px", letterSpacing: "0em" },
  caption: { fontSize: "11px", lineHeight: "16px", letterSpacing: "0.01em" },
  code: { fontSize: "13px", lineHeight: "20px", letterSpacing: "0em" },
} as const;

const BASE_RADIUS = {
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  full: 9999,
} as const;

const BASE_MOTION = {
  hover: "140ms",
  easing: "cubic-bezier(0.22, 0.61, 0.36, 1)",
} as const;

export const LIGHT_THEME: GrokTheme = {
  kind: "light",
  bg: {
    base: "#ffffff",
    subtle: "#f7f7f8",
    elevated: "#ffffff",
  },
  text: {
    primary: "#141416",
    secondary: "#14141699",
    tertiary: "#14141666",
    onColor: "#ffffff",
    onPrimary: "#ffffff",
    accent: "#2563eb",
    success: "#15803d",
    warning: "#b45309",
    danger: "#dc2626",
    accentDeep: "#1d4ed8",
    successDeep: "#166534",
    warningDeep: "#92400e",
    dangerDeep: "#991b1b",
  },
  fill: {
    primary: "#141416",
    primaryHover: "#27272a",
    secondary: "#14141614",
    secondaryHover: "#14141624",
    hover: "#1414160f",
    pressed: "#14141617",
    accent: "#2563eb",
    controlChecked: "#141416",
    accentSubtle: "#2563eb14",
    successSubtle: "#16a34a14",
    warningSubtle: "#d9770617",
    dangerSubtle: "#dc262614",
  },
  border: {
    subtle: "#1414160d",
    weak: "#1414161a",
    default: "#14141624",
    strong: "#1414164d",
    focus: "#14141666",
  },
  font: BASE_FONT,
  weight: { regular: 400, medium: 500, semibold: 600 },
  radius: BASE_RADIUS,
  motion: BASE_MOTION,
  dataviz: {
    categorical: ["#2563eb", "#eab308", "#0891b2"],
    other: "#9ca3af",
    negative: "#dc2626",
    singleSeriesRest: "#93c5fd",
    areaAlpha: "29",
    bandAlpha: "40",
    blueTint: "#2563eb29",
    blue5: "#1d4ed8",
    sequential: ["#eff6ff", "#bfdbfe", "#60a5fa", "#2563eb", "#1d4ed8"],
    diverging: ["#dc2626", "#f87171", "#e5e7eb", "#60a5fa", "#2563eb"],
  },
  chart: ["#141416", "#14141666", "#14141633", "#14141614"],
};

export const DARK_THEME: GrokTheme = {
  kind: "dark",
  bg: {
    base: "#17171a",
    subtle: "#202025",
    elevated: "#27272d",
  },
  text: {
    primary: "#f4f4f6",
    secondary: "#f4f4f699",
    tertiary: "#f4f4f666",
    onColor: "#ffffff",
    onPrimary: "#141416",
    accent: "#60a5fa",
    success: "#4ade80",
    warning: "#fbbf24",
    danger: "#f87171",
    accentDeep: "#93c5fd",
    successDeep: "#86efac",
    warningDeep: "#fde68a",
    dangerDeep: "#fca5a5",
  },
  fill: {
    primary: "#f4f4f6",
    primaryHover: "#e4e4e7",
    secondary: "#ffffff1f",
    secondaryHover: "#ffffff33",
    hover: "#ffffff14",
    pressed: "#ffffff1f",
    accent: "#3b82f6",
    controlChecked: "#f4f4f6",
    accentSubtle: "#3b82f62b",
    successSubtle: "#22c55e29",
    warningSubtle: "#f59e0b2b",
    dangerSubtle: "#ef44442b",
  },
  border: {
    subtle: "#ffffff0f",
    weak: "#ffffff1a",
    default: "#ffffff26",
    strong: "#ffffff4d",
    focus: "#ffffff66",
  },
  font: BASE_FONT,
  weight: { regular: 400, medium: 500, semibold: 600 },
  radius: BASE_RADIUS,
  motion: BASE_MOTION,
  dataviz: {
    categorical: ["#3b82f6", "#facc15", "#22d3ee"],
    other: "#71717a",
    negative: "#f87171",
    singleSeriesRest: "#1e3a8a",
    areaAlpha: "3d",
    bandAlpha: "40",
    blueTint: "#3b82f63d",
    blue5: "#93c5fd",
    sequential: ["#1e293b", "#1e3a8a", "#1d4ed8", "#3b82f6", "#93c5fd"],
    diverging: ["#f87171", "#991b1b", "#3f3f46", "#1d4ed8", "#60a5fa"],
  },
  chart: ["#f4f4f6", "#f4f4f666", "#f4f4f633", "#ffffff1f"],
};

export function createPageTheme(
  kind: "light" | "dark",
  palette?: readonly string[],
): GrokTheme {
  const base = kind === "dark" ? DARK_THEME : LIGHT_THEME;
  if (!palette || palette.length === 0) return base;
  const merged = palette.filter((c) => typeof c === "string" && c.trim().length > 0);
  if (!merged.length) return base;
  const categorical = [
    ...merged,
    ...base.dataviz.categorical.slice(merged.length),
  ];
  return {
    ...base,
    dataviz: {
      ...base.dataviz,
      categorical,
    },
  };
}

export interface PageHostEnv {
  themeKind: "light" | "dark";
  widthOverride?: PageWidth | null;
  assets: Record<string, string>;
  onExternalLink?: (href: string) => void;
  onWidthResolved?: (width: PageWidth) => void;
}

export const PageHostContext = createContext<PageHostEnv>({
  themeKind: "light",
  widthOverride: null,
  assets: {},
});

export const ThemeContext = createContext<GrokTheme>(LIGHT_THEME);

export interface SectionLayoutContextValue {
  depth: number;
  inGrid: boolean;
  pageWidth: PageWidth;
  registerHeadingId?: (base: string) => string;
}

export const SectionLayoutContext = createContext<SectionLayoutContextValue>({
  depth: 0,
  inGrid: false,
  pageWidth: "column",
});

export function useGrokTheme(): GrokTheme {
  return useContext(ThemeContext);
}

export const usePageTheme = useGrokTheme;

export function seriesColor(theme: GrokTheme, index: number): string {
  if (index >= 0 && index < theme.dataviz.categorical.length && index < 3) {
    return theme.dataviz.categorical[index];
  }
  return theme.dataviz.other;
}

export function resolveAssetUrl(
  src: string | undefined,
  assets: Record<string, string>,
): string | null {
  if (!src || typeof src !== "string") return null;
  if (src.startsWith("data:image/") || src.startsWith("data:audio/") || src.startsWith("data:video/")) {
    return src;
  }
  if (src.startsWith("asset:")) {
    const key = src.slice("asset:".length).trim();
    if (assets[src]) return assets[src];
    if (assets[key]) return assets[key];
    return null;
  }
  // Never fetch arbitrary external URLs from inside the page kit.
  return null;
}

export function slugifyHeading(text: string): string {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "section";
}
