import { defineConfig, normalizePath } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { IncomingMessage } from "node:http";
import type { Plugin, ProxyOptions } from "vite";
import { devAgentWorkspace } from "./dev-agent-workspace.ts";
import { debugInspectorSource } from "./debug-inspector-source.ts";

const DESKTOP_TARGET = "http://127.0.0.1:18799";

// rewriteWsOrigin is only safe after proving the browser came from this exact
// Vite origin. Vite 5 does not run bypass() for WebSocket upgrades, so the
// upgrade must also be rejected at http-proxy's proxyReqWs boundary.
function isAllowedDevOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== "string" || typeof host !== "string") return false;

  try {
    const url = new URL(origin);
    return (
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      url.port !== "" &&
      url.origin === origin &&
      url.host === host
    );
  } catch {
    return false;
  }
}

function isAllowedDevFetchSite(req: IncomingMessage): boolean {
  const fetchSite = String(req.headers["sec-fetch-site"] || "")
    .trim()
    .toLowerCase();
  return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}

function isAllowedDevApiRequest(req: IncomingMessage): boolean {
  if (!isAllowedDevFetchSite(req) || req.headers.host !== `127.0.0.1:${req.socket.localPort}`)
    return false;
  if (req.headers.origin !== undefined) return isAllowedDevOrigin(req);
  return true;
}

function devApiProxy(): ProxyOptions {
  return {
    target: DESKTOP_TARGET,
    changeOrigin: true,
    bypass: (req) => (isAllowedDevApiRequest(req) ? undefined : false),
    configure: (proxy, options) => {
      const targetOrigin = typeof options?.target === "string" ? options.target : DESKTOP_TARGET;
      proxy.on("proxyReq", (proxyReq, req, res) => {
        if (!isAllowedDevApiRequest(req)) {
          proxyReq.destroy();
          if (!res.headersSent) {
            res.writeHead(403);
            res.end("Forbidden");
          }
          return;
        }
        if (typeof req.headers.origin === "string") {
          proxyReq.setHeader("origin", targetOrigin);
        }
      });
    },
  };
}

function devWsProxy(): ProxyOptions {
  return {
    target: DESKTOP_TARGET,
    ws: true,
    changeOrigin: true,
    rewriteWsOrigin: true,
    bypass: (req) => (isAllowedDevOrigin(req) ? undefined : false),
    configure: (proxy) => {
      proxy.on("proxyReqWs", (proxyReq, req, socket) => {
        if (isAllowedDevOrigin(req)) return;
        proxyReq.destroy();
        socket.destroy();
      });
    },
  };
}

// Shared app modules stay CommonJS for the Service and Electron. The production
// build converts them, but the dev server serves files as written, so there
// their `module.exports = { ... }` names are re-exported as ES exports.
const SHARED_COMMONJS = new Set([
  fileURLToPath(new URL("../group-journal-recovery.js", import.meta.url)),
  fileURLToPath(new URL("../agent-service/group-mentions.js", import.meta.url)),
]);
const I18N_INDEX_PATH = fileURLToPath(new URL("./src/i18n/index.ts", import.meta.url));
const I18N_BROWSER_PATH = fileURLToPath(new URL("./src/i18n/browser.ts", import.meta.url));

function dynamicLocaleBundle(): Plugin {
  return {
    name: "shoggoth-dynamic-locale-bundle",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (importer && importer.split("?", 1)[0] === I18N_BROWSER_PATH) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved && resolved.id.split("?", 1)[0] === I18N_INDEX_PATH) {
        return I18N_BROWSER_PATH;
      }
      return null;
    },
  };
}
function sharedCommonJsDevExports(): Plugin {
  return {
    name: "shoggoth-shared-commonjs-dev",
    apply: "serve",
    transform(code, id) {
      if (!SHARED_COMMONJS.has(id.split("?")[0])) return null;
      const match = /^module\.exports = \{([\w$,\s]+)\};$/mu.exec(code);
      if (!match || /\brequire\(/u.test(code))
        throw new Error(`${id} is not a plain shared CommonJS module`);
      return { code: code.replace(match[0], `export {${match[1]}};`), map: null };
    },
  };
}

// Keep every glob key and publisher identity, but ship identical artwork only
// once. Choose the first filename deterministically, and leave HMR untouched.
function sharedBrandArtwork(): Plugin {
  const aliases = new Map<string, string>();
  return {
    name: "shoggoth-shared-brand-artwork",
    apply: "build",
    enforce: "pre",
    buildStart() {
      aliases.clear();
      for (const [directory, suffix, query] of [
        ["mcp-logos", ".png", "?inline"],
        ["provider-logos", ".svg", "?raw"],
      ]) {
        const folder = new URL(`./src/assets/${directory}/`, import.meta.url);
        const originals = new Map<string, string>();
        for (const name of readdirSync(folder).sort()) {
          if (!name.endsWith(suffix)) continue;
          const file = new URL(name, folder);
          const bytes = readFileSync(file, "base64");
          const original = originals.get(bytes);
          if (original) aliases.set(normalizePath(fileURLToPath(file)) + query, original);
          else originals.set(bytes, "./" + name + query);
        }
      }
    },
    load(id) {
      const original = aliases.get(id);
      if (original) return `export { default } from ${JSON.stringify(original)};`;
    },
  };
}

// The React control plane is the primary UI, served at the loopback root by
// static-server.js.
export default defineConfig(async ({ mode }) => {
  const preview = mode === "chat-overlays";
  const plugins = preview
    ? [(await import("./preview/chat-overlays/devAssets.ts")).chatOverlayPreviewAssets()]
    : [debugInspectorSource(), devAgentWorkspace(DESKTOP_TARGET)];
  return {
    base: "/",
    plugins: [
      dynamicLocaleBundle(),
      react(),
      ...plugins,
      sharedCommonJsDevExports(),
      sharedBrandArtwork(),
    ],
    server: {
      host: "127.0.0.1",
      proxy: preview
        ? undefined
        : {
            "/__api": devApiProxy(),
            "/__widget": DESKTOP_TARGET,
            "/__chat-html-preview": DESKTOP_TARGET,
            "/avatar": devApiProxy(),
            "/__chatws": devWsProxy(),
            "/__kanbanws": devWsProxy(),
          },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
    },
  };
});
