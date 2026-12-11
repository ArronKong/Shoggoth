#!/usr/bin/env node
// Build a portable review page. Pass --serve to open the same page over loopback.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--serve")) {
  throw new Error("Usage: node scripts/chat-composer-gallery.mjs [--serve]");
}

const root = path.resolve(import.meta.dirname, "..");
const ui = path.join(root, "app/manage-ui");
const out = path.join(root, "output/chat-composer-gallery");
const entry = path.join(import.meta.dirname, "fixtures/chat-composer-gallery/Gallery.tsx");
const { build } = createRequire(path.join(ui, "package.json"))("esbuild");
const result = await build({
  absWorkingDir: ui,
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  target: "es2022",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  loader: {
    ".svg": "dataurl",
    ".png": "dataurl",
    ".jpg": "dataurl",
    ".webp": "dataurl",
    ".woff2": "dataurl",
    ".mp4": "dataurl",
  },
  nodePaths: [path.join(ui, "node_modules")],
  plugins: [viteArtworkFixturePlugin(root)],
  outfile: "gallery.js",
});
const script = result.outputFiles
  .find((file) => file.path.endsWith(".js"))
  .text.replace(/<\/script/gi, "<\\/script");
const css = result.outputFiles
  .find((file) => file.path.endsWith(".css"))
  .text.replace(/<\/style/gi, "<\\/style");
const csp =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
const html = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>聊天输入框状态预览 · Shoggoth</title>
  <style>${css}</style>
</head>
<body class="review-page"><div id="root"></div><script>${script}</script></body>
</html>`;

await mkdir(out, { recursive: true });
const file = path.join(out, "index.html");
const pendingFile = `${file}.${process.pid}.tmp`;
await writeFile(pendingFile, html);
await rename(pendingFile, file);
console.log(file);
if (args.includes("--serve")) {
  const server = createServer(async (request, response) => {
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      !["/", "/index.html"].includes(request.url)
    ) {
      response.writeHead(404).end();
      return;
    }
    try {
      const page = request.method === "HEAD" ? undefined : await readFile(file);
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(page);
    } catch {
      response.writeHead(503).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  console.log(`http://127.0.0.1:${server.address().port}/`);
}
