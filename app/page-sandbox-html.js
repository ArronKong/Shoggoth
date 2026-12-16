"use strict";

const fs = require("node:fs");
const path = require("node:path");

const PAGE_RUNTIME_JS = path.resolve(__dirname, "page-kit/dist/page-runtime.js");
const PAGE_RUNTIME_CSS = path.resolve(__dirname, "page-kit/dist/page-runtime.css");

const PAGE_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const PAGE_SANDBOX_HTTP_CSP = [
  "sandbox allow-scripts",
  PAGE_SANDBOX_CSP,
  "frame-ancestors 'self'",
].join("; ");

let cachedRuntime = null;

function loadPageRuntimeAssets({ reload = false } = {}) {
  if (!reload && cachedRuntime) return cachedRuntime;
  const js = fs.readFileSync(PAGE_RUNTIME_JS, "utf8");
  const css = fs.readFileSync(PAGE_RUNTIME_CSS, "utf8");
  cachedRuntime = { js, css };
  return cachedRuntime;
}

function escapeInlineScript(code) {
  return String(code)
    .replace(/<\/script/gi, "<\\/script")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function safeJsonLiteral(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtmlAttr(value) {
  return String(value ?? "").replace(
    /[<>&"']/g,
    (ch) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch],
  );
}

/**
 * Generates either an isolated sandbox iframe HTML document or a standalone
 * self-contained offline HTML export file for a compiled Shoggoth Page.
 */
function buildSandboxPageHtml({
  title = "Shoggoth Page",
  compiledJs,
  assets = {},
  theme = "light",
  widthOverride = null,
  standalone = false,
}) {
  const { js: runtimeJs, css: runtimeCss } = loadPageRuntimeAssets();
  const safeTheme = theme === "dark" ? "dark" : "light";
  const safeWidth = ["column", "wide", "full"].includes(widthOverride) ? widthOverride : null;

  return `<!doctype html>
<html data-theme="${safeTheme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="${PAGE_SANDBOX_CSP}" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtmlAttr(title)}</title>
  <style>
    html, body { margin: 0; padding: 0; min-height: 100%; background: ${safeTheme === "dark" ? "#17171a" : "#ffffff"}; }
    #root { min-height: 100vh; }
  </style>
  <style>${runtimeCss.replace(/<\/style/gi, "<\\/style")}</style>
</head>
<body>
  <div id="root"></div>
  <script id="spk-source-snapshot" type="application/json">{}</script>
  <script>${escapeInlineScript(runtimeJs)}</script>
  <script>
    (function () {
      "use strict";
      var rt = window.__SHOGGOTH_PAGE_RUNTIME__;
      var root = document.getElementById("root");
      try {
        var factory = ${escapeInlineScript(compiledJs)};
        var App = factory(rt);
        if (typeof App !== "function") {
          throw new Error("页面模块未导出有效的默认组件");
        }
        rt.mountPage({
          target: root,
          component: App,
          initialTheme: ${safeJsonLiteral(safeTheme)},
          initialWidth: ${safeJsonLiteral(safeWidth)},
          assets: ${safeJsonLiteral(assets)},
          standalone: ${standalone ? "true" : "false"}
        });
      } catch (err) {
        root.innerHTML = '<div style="padding:28px;font-family:system-ui,sans-serif;color:#dc2626;"><strong>页面初始化失败</strong><pre style="white-space:pre-wrap;margin-top:8px;">' + String(err && err.message ? err.message : err) + '</pre></div>';
      }
    })();
  </script>
</body>
</html>`;
}

module.exports = {
  PAGE_SANDBOX_CSP,
  PAGE_SANDBOX_HTTP_CSP,
  loadPageRuntimeAssets,
  buildSandboxPageHtml,
};
