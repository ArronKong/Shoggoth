import React, { Component, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import "./page-kit.css";
import scrollbarStyles from "../../manage-ui/src/components/ScrollbarProvider.css?inline";
import { installDocumentScrollbars } from "../../manage-ui/src/lib/documentScrollbars";
import {
  BRAND_PADDING,
  EXPORT_LABEL,
  EXPORT_STAMP_META,
  STAMP_FONT,
  exportBrandSrc,
  loadStampFont,
} from "./exportBrand";
import { PageLiveSources } from "./components/LiveSources";
import { PageChecklists } from "./components/Checklist";
import { connectPageSelection } from "./pageSelection";
import { exportPageJpg } from "./exportJpg";
import * as PageSdk from "./index";
import { PageHostContext } from "./theme";
import type { PageWidth } from "./types";

interface ErrorBoundaryState {
  error: Error | null;
}

class PageErrorBoundary extends Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 28,
            fontFamily: "system-ui, sans-serif",
            color: "#dc2626",
            background: "#fef2f2",
            borderRadius: 12,
            margin: 24,
            border: "1px solid #fecaca",
          }}
        >
          <strong>页面渲染出错</strong>
          <pre style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", fontSize: 13 }}>
            {this.state.error.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface MountOptions {
  target: HTMLElement;
  component: React.ComponentType;
  initialTheme?: "light" | "dark";
  initialWidth?: PageWidth | null;
  assets?: Record<string, string>;
  standalone?: boolean;
}

function SandboxShell({
  target,
  PageComponent,
  initialTheme,
  initialWidth,
  initialAssets,
  standalone,
}: {
  target: HTMLElement;
  PageComponent: React.ComponentType;
  initialTheme: "light" | "dark";
  initialWidth: PageWidth | null;
  initialAssets: Record<string, string>;
  standalone: boolean;
}) {
  const [themeKind, setThemeKind] = useState<"light" | "dark">(initialTheme);
  const [widthOverride, setWidthOverride] = useState<PageWidth | null>(initialWidth);
  const [assets, setAssets] = useState<Record<string, string>>(initialAssets);

  useEffect(() => {
    document.documentElement.dataset.theme = themeKind;
    document.body.style.background = standalone ? "" : themeKind === "dark" ? "#17171a" : "#ffffff";
  }, [standalone, themeKind]);

  useEffect(() => {
    if (standalone) void loadStampFont();
  }, [standalone]);

  useEffect(() => {
    if (standalone || new URLSearchParams(window.location.search).get("scrollbar") !== "app")
      return;
    const style = document.createElement("style");
    style.textContent = scrollbarStyles;
    document.head.appendChild(style);
    const uninstall = installDocumentScrollbars();
    return () => {
      uninstall?.();
      style.remove();
    };
  }, [standalone]);

  useEffect(() => {
    if (standalone) return;
    let closeSelection: (() => void) | undefined;
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (
        data.type === "shoggoth-page:theme" &&
        (data.theme === "light" || data.theme === "dark")
      ) {
        setThemeKind(data.theme);
      } else if (data.type === "shoggoth-page:width") {
        setWidthOverride(data.width ?? null);
      } else if (
        data.type === "shoggoth-page:assets" &&
        data.assets &&
        typeof data.assets === "object"
      ) {
        setAssets(data.assets as Record<string, string>);
      } else if (
        data.type === "shoggoth-page:selection" &&
        event.source === window.parent &&
        !target.hasAttribute("data-spk-thumbnail") &&
        event.ports.length === 1
      ) {
        closeSelection?.();
        closeSelection = connectPageSelection(target, event.ports[0]);
      } else if (
        data.type === "shoggoth-page:export-jpg" &&
        event.source === window.parent &&
        !target.hasAttribute("data-spk-thumbnail") &&
        event.ports.length === 1
      ) {
        const port = event.ports[0];
        void exportPageJpg(target)
          .catch(() => null)
          .then((blob) => {
            try {
              port.postMessage(blob);
            } finally {
              port.close();
            }
          });
      }
    };
    window.addEventListener("message", onMessage);
    window.parent?.postMessage({ type: "shoggoth-page:ready" }, "*");
    return () => {
      closeSelection?.();
      window.removeEventListener("message", onMessage);
    };
  }, [standalone, target]);

  const onExternalLink = standalone
    ? undefined
    : (href: string) => {
        window.parent?.postMessage({ type: "shoggoth-page:open-link", href }, "*");
      };

  const onWidthResolved = standalone
    ? undefined
    : (resolved: PageWidth) => {
        window.parent?.postMessage({ type: "shoggoth-page:width-resolved", width: resolved }, "*");
      };

  const themeToggleLabel = themeKind === "dark" ? "切换浅色" : "切换深色";
  const connected = !standalone && !target.hasAttribute("data-spk-thumbnail");
  const page = (
    <PageErrorBoundary>
      <PageChecklists connected={connected}>
        <PageLiveSources connected={connected}>
          <PageComponent />
        </PageLiveSources>
      </PageChecklists>
    </PageErrorBoundary>
  );

  return (
    <PageHostContext.Provider
      value={{ themeKind, widthOverride, assets, onExternalLink, onWidthResolved }}
    >
      {standalone ? (
        <div className="spk-export" data-theme={themeKind}>
          <header className="spk-export-header">
            <img
              className="spk-export-logo"
              src={exportBrandSrc()}
              alt="Shoggoth"
              style={{ margin: -BRAND_PADDING }}
            />
            <div className="spk-export-actions">
              <button
                className="spk-export-theme"
                type="button"
                aria-label={themeToggleLabel}
                title={themeToggleLabel}
                onClick={() => setThemeKind((t) => (t === "dark" ? "light" : "dark"))}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {themeKind === "dark" ? (
                    <>
                      <circle cx="8" cy="8" r="2.7" />
                      <path d="M8 1.75v1.3m0 9.9v1.3M1.75 8h1.3m9.9 0h1.3M3.58 3.58l.92.92m7 7 .92.92m0-8.84-.92.92m-7 7-.92.92" />
                    </>
                  ) : (
                    <path d="M13.6 8.69a5.8 5.8 0 1 1-6.29-6.29 4.75 4.75 0 0 0 6.29 6.29Z" />
                  )}
                </svg>
              </button>
              <span className="spk-export-stamp" style={{ font: STAMP_FONT, lineHeight: "16px" }}>
                {document.querySelector<HTMLMetaElement>(`meta[name="${EXPORT_STAMP_META}"]`)
                  ?.content || EXPORT_LABEL}
              </span>
            </div>
          </header>
          <main className="spk-export-content">{page}</main>
        </div>
      ) : (
        page
      )}
    </PageHostContext.Provider>
  );
}

let activeRoot: Root | null = null;

function mountPage(options: MountOptions): void {
  const thumbnail =
    options.standalone !== true &&
    new URLSearchParams(window.location.search).get("layout") === "thumbnail";
  options.target.toggleAttribute("data-spk-thumbnail", thumbnail);
  if (!activeRoot) {
    activeRoot = createRoot(options.target);
  }
  activeRoot.render(
    <SandboxShell
      target={options.target}
      PageComponent={options.component}
      initialTheme={options.initialTheme ?? "light"}
      initialWidth={options.initialWidth ?? null}
      initialAssets={options.assets ?? {}}
      standalone={options.standalone === true}
    />,
  );
}

// Expose runtime & React/SDK globally for compiled page IIFEs inside sandbox
const runtimeApi = {
  React,
  sdk: PageSdk,
  mountPage,
};

(window as unknown as { __SHOGGOTH_PAGE_RUNTIME__: typeof runtimeApi }).__SHOGGOTH_PAGE_RUNTIME__ =
  runtimeApi;
