// Browser/Vite runtime i18n bootstrap: loads ONLY the active locale chunk
// dynamically so the unused language (~290 KB) is never downloaded or parsed
// at startup. Node/esbuild unit tests continue using src/i18n/index.ts directly.

import i18next from "i18next";
import { initReactI18next } from "react-i18next";

export const I18N_LOCALE_KEY = "openclaw.i18n.locale";
type SupportedLocale = "zh-CN" | "en";

const DOCUMENT_TITLES: Record<SupportedLocale, string> = {
  "zh-CN": "管理 · Shoggoth",
  en: "Shoggoth Dashboard",
};

function systemLocale(): SupportedLocale {
  const sys = (navigator.language || "").toLowerCase();
  return sys.startsWith("zh") ? "zh-CN" : "en";
}

export function resolveInitialLng(): SupportedLocale {
  try {
    const seeded = localStorage.getItem(I18N_LOCALE_KEY);
    if (seeded === "zh-CN" || seeded === "en") return seeded;
  } catch {
    /* localStorage unavailable — fall through to navigator */
  }
  return systemLocale();
}

const loadedLocales = new Set<SupportedLocale>();
const pendingLocales = new Map<SupportedLocale, Promise<void>>();
// Separate import sites keep Vite's dependency preloads scoped to one locale.
// A conditional inside Promise.all can preload English even on a Chinese launch.
const loadDictionary = {
  "zh-CN": () => import("./locales/zh-CN"),
  en: () => import("./locales/en"),
};

export async function ensureLocaleLoaded(rawLocale?: string | null): Promise<void> {
  const lng: SupportedLocale =
    rawLocale === "zh-CN" || rawLocale === "en" ? rawLocale : systemLocale();
  if (loadedLocales.has(lng)) return;
  const inflight = pendingLocales.get(lng);
  if (inflight) return inflight;
  const load = (async () => {
    const [baseMod, mcpMod, larkMod] = await Promise.all([
      loadDictionary[lng](),
      import("./mcpConnectorResources"),
      import("./larkCliResources"),
    ]);
    const bundle = {
      ...baseMod.default,
      mcpConnectors: mcpMod.mcpConnectorResources[lng],
      larkCli: larkMod.larkCliResources[lng],
    };
    // deep=true, overwrite=false preserves feature-specific bundles added by
    // lazy pages (officialConnectors, webSettings, chatArtifacts, etc.).
    i18next.addResourceBundle(lng, "translation", bundle, true, false);
    loadedLocales.add(lng);
  })().finally(() => {
    pendingLocales.delete(lng);
  });
  pendingLocales.set(lng, load);
  return load;
}

const initialLng = resolveInitialLng();

void i18next.use(initReactI18next).init({
  resources: {
    "zh-CN": { translation: { common: { documentTitle: DOCUMENT_TITLES["zh-CN"] } } },
    en: { translation: { common: { documentTitle: DOCUMENT_TITLES.en } } },
  },
  lng: initialLng,
  fallbackLng: "zh-CN",
  supportedLngs: ["zh-CN", "en"],
  interpolation: { escapeValue: false }, // React already escapes
  react: {
    useSuspense: false,
    bindI18n: "languageChanged loaded",
    bindI18nStore: "added",
  },
});

const rawChangeLanguage = i18next.changeLanguage.bind(i18next);
i18next.changeLanguage = (async (
  lng?: string,
  callback?: Parameters<typeof rawChangeLanguage>[1],
) => {
  if (lng === "zh-CN" || lng === "en") {
    await ensureLocaleLoaded(lng);
  }
  return rawChangeLanguage(lng, callback);
}) as typeof i18next.changeLanguage;

// Apply the configured language to the browser tab as well as the React UI.
function syncDocumentLocale(lng: string) {
  try {
    document.documentElement.lang = lng;
    const translated = i18next.getFixedT(lng)("common.documentTitle");
    document.title =
      translated && translated !== "common.documentTitle"
        ? translated
        : DOCUMENT_TITLES[lng === "en" ? "en" : "zh-CN"];
  } catch {
    /* no document (non-browser context) — ignore */
  }
}
i18next.on("languageChanged", syncDocumentLocale);
syncDocumentLocale(initialLng);

// Kick off loading the active locale immediately on module import so any
// harness that imports i18n directly gets strings as soon as possible.
void ensureLocaleLoaded(initialLng);

// Electron preload 会先写 localStorage；standalone 浏览器没有 preload，必须在首个
// React render 前把 config.locale 应用到同一缓存与 i18next，避免一直沿用旧缓存/系统值。
export async function applyConfiguredLocale(locale: string | null | undefined): Promise<void> {
  const configured = locale === "zh-CN" || locale === "en" ? locale : null;
  try {
    if (configured) localStorage.setItem(I18N_LOCALE_KEY, configured);
    else localStorage.removeItem(I18N_LOCALE_KEY);
  } catch {
    /* localStorage unavailable — runtime language still follows config/system */
  }
  const next = configured || systemLocale();
  await ensureLocaleLoaded(next);
  await rawChangeLanguage(next);
  syncDocumentLocale(next);
}

export default i18next;
