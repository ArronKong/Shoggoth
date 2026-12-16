import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import App, { preloadNavigationPage } from "./App";
import { UiProvider } from "./components/ui";
import SystemIssueToasts from "./components/SystemIssueToasts";
import LocalFileLinks from "./components/LocalFileLinks";
import { applyConfiguredLocale, ensureLocaleLoaded, resolveInitialLng } from "./i18n";
import "./styles.css";
// 管理面聊天质感皮肤（R68）：靠 import 顺序覆盖 styles.css，须在其后。
import "./manage-skin.css";
// Imported last so debug-inspector tweaks (设置 → 调试 → 保存到源码) win on source order.
import "./debug-overrides.css";
import { initThemeFromCache, setTheme } from "./lib/theme";
import { getConfig } from "./api/client";
import type { AppConfig } from "./types";
import { NavigationGuardProvider } from "./lib/navigation-guard";
import { loadInspirationFonts } from "./pages/inspiration-fonts";
const DesktopInspiration = lazy(async () => {
  const [page] = await Promise.all([import("./pages/DesktopInspiration"), loadInspirationFonts()]);
  return page;
});
const desktopInspiration = window.location.hash.split("?")[0] === "#/desktop-inspiration";
const desktopCompanion = window.location.hash.split("?")[0] === "#/desktop-companion";
if (desktopInspiration) document.documentElement.setAttribute("data-desktop-inspiration", "");

function getDesktopStartupAppearance() {
  const desktop = (
    window as Window & {
      openclawDesktop?: { getConfig?: () => Partial<Pick<AppConfig, "theme" | "locale">> };
    }
  ).openclawDesktop;
  try {
    // Electron preload already read the current config from Main for this window.
    const appearance = desktop?.getConfig?.();
    return appearance?.theme && typeof appearance.locale === "string"
      ? { theme: appearance.theme, locale: appearance.locale }
      : null;
  } catch {
    return null;
  }
}

// Apply the cached theme before first render (index.html already seeded the
// attribute pre-paint); then re-sync from config — the source of truth.
async function bootstrap() {
  if (desktopCompanion) {
    document.documentElement.setAttribute("data-desktop-companion", "");
    const { default: DesktopCompanion } = await import("./pages/DesktopCompanion");
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <HashRouter>
        <NavigationGuardProvider>
          <UiProvider>
            <LocalFileLinks />
            <DesktopCompanion />
          </UiProvider>
        </NavigationGuardProvider>
      </HashRouter>,
    );
    return;
  }
  initThemeFromCache();
  const localePreload = ensureLocaleLoaded(resolveInitialLng());
  if (!desktopInspiration) preloadNavigationPage(window.location.hash.slice(1));
  try {
    const config = getDesktopStartupAppearance() ?? (await getConfig());
    setTheme(config.theme || "system");
    await applyConfiguredLocale(config.locale);
  } catch {
    // Config 不可读时沿用 HTML/cache 已建立的主题与语言，页面仍然可用。
    await localePreload.catch(() => {});
  }

  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <HashRouter>
        <NavigationGuardProvider>
          <UiProvider>
            <SystemIssueToasts />
            <LocalFileLinks />
            {desktopInspiration ? (
              <Suspense fallback={null}>
                <DesktopInspiration />
              </Suspense>
            ) : (
              <App />
            )}
          </UiProvider>
        </NavigationGuardProvider>
      </HashRouter>
    </React.StrictMode>,
  );

  if (!desktopInspiration) {
    window.setTimeout(() => {
      void import("./lib/oauthAccountQuota")
        .then(({ warmOAuthAccountQuotas }) => warmOAuthAccountQuotas())
        .catch(() => {});
    }, 1_000);
  }
}

void bootstrap();
