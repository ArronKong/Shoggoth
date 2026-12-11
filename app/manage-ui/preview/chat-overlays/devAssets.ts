import { readFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import type { Plugin } from "vite";
import { imageId, videoId } from "./sampleData.ts";

const avatars = new URL("../../../assets/agent-avatars/", import.meta.url);
const library = readdirSync(new URL("library/", avatars))
  .filter((name) => name.endsWith(".jpg"))
  .slice(0, 24);
const libraryPaths = new Map(
  library.map((name, index) => [
    `/avatar/library/preset-${index + 1}`,
    new URL(`library/${name}`, avatars),
  ]),
);
const builtins = new Map([
  ["/avatar/preview-studio", "Shoggoth.jpg"],
  ["/avatar/preview-writer", "shoggoth_claude.jpg"],
  ["/avatar/preview-reviewer", "shoggoth_codex.jpg"],
  ["/avatar/preview-researcher", "shoggoth_pi.jpg"],
]);
const picture = new URL("../../src/assets/inspiration-paper-figma.png", import.meta.url);
const page = new URL("./samplePage.html", import.meta.url);

export function chatOverlayPreviewAssets(): Plugin {
  return {
    name: "shoggoth-chat-overlay-preview-assets",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        const url = new URL(request.url ?? "/", "http://preview");
        const path = url.pathname;
        if (path === "/") {
          response.writeHead(302, { Location: "/chat-overlays.html" }).end();
          return;
        }
        if (path === "/avatar/library/") {
          response.setHeader("Content-Type", "application/json");
          response.end(
            JSON.stringify({
              presets: [...libraryPaths.keys()].map((path) => path.split("/").pop()),
            }),
          );
          return;
        }
        if (path === "/__immersive/bg-manifest") {
          response.setHeader("Content-Type", "application/json");
          response.end("{}");
          return;
        }
        const builtin = builtins.get(path);
        const avatar =
          libraryPaths.get(path) ?? (builtin ? new URL(`builtin/${builtin}`, avatars) : undefined);
        const mediaId = path === "/__api/inspirations/media" ? url.searchParams.get("id") : null;
        if (mediaId === videoId) {
          response.writeHead(302, { Location: "/glass-bg.mp4" }).end();
          return;
        }
        const isPicture = mediaId === imageId;
        const isPage =
          path === "/__api/pages/frame" && url.searchParams.get("ticket") === "a".repeat(32);
        const file = avatar ?? (isPicture ? picture : isPage ? page : undefined);
        if (!file) {
          if (path.startsWith("/__api/") || path.startsWith("/avatar/"))
            response.writeHead(404).end();
          else next();
          return;
        }
        void readFile(file).then(
          (data) => {
            response.setHeader(
              "Content-Type",
              avatar ? "image/jpeg" : isPicture ? "image/png" : "text/html; charset=utf-8",
            );
            response.end(request.method === "HEAD" ? undefined : data);
          },
          () => {
            response.writeHead(404).end();
          },
        );
      });
    },
  };
}
