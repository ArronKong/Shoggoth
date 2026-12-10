#!/usr/bin/env node
// Build an offline state preview using the same presentation components as Chat.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const { clipSearchText, searchResultBudget } = require(
  path.join(root, "app/agent-service/search-result-budget.js"),
);
const entry = path.join(root, "scripts/fixtures/native-context-preview/preview.tsx");
const output = path.join(root, "output/native-context-preview");

const neighborhood = [
  "确认本周讨论范围。",
  "设计稿已归档。",
  "评审意见统一记在本文档。",
  "确认首版内容清单。",
  "本周交付计划如下。",
  "周五下午四点交付首版预览。",
  "设计与工程共同参加评审。",
  "当日回收评审意见。",
  "下周一复核修改结果。",
  "记录到此结束。",
];
const lines = Array.from({ length: 760 }, (_, i) => {
  const line = i + 1;
  const content =
    neighborhood[line - 417] ||
    "项目周会进展记录。参会者核对工作项、设计清单与评审安排，并将后续事项记录到归档中。";
  return `会议纪要.md:${line}: ${content}`;
});
const text = lines.join("\n"),
  match = neighborhood[5],
  budget = searchResultBudget(128000);
const trimmed = clipSearchText(text, budget, match);
if (trimmed === text || !trimmed.includes("[Output shortened.") || !trimmed.includes(match))
  throw Error("Search fixture lost its match");
const sample = {
  firstLine: trimmed.split("\n")[0],
  match,
  budget,
  lines: neighborhood,
  totalLines: lines.length,
  marker: trimmed.split("\n").find((line) => line.startsWith("[Output shortened.")),
};
const result = await require("esbuild").build({
  entryPoints: [entry],
  write: false,
  bundle: true,
  minify: true,
  legalComments: "none",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', __SEARCH_SAMPLE__: JSON.stringify(sample) },
  loader: {
    ".jpg": "dataurl",
    ".webp": "dataurl",
    ".png": "dataurl",
    ".woff2": "dataurl",
    ".svg": "dataurl",
  },
  outfile: "preview.js",
  nodePaths: [path.join(root, "app/manage-ui/node_modules")],
  logLevel: "silent",
});
const css = result.outputFiles.find((file) => file.path.endsWith(".css")).text;
const js = result.outputFiles.find((file) => file.path.endsWith(".js")).text;
const html = `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>原生聊天状态预览 · Shoggoth</title><style>${css.replace(/<\/style/gi, "<\\/style")}</style></head>
<body><div id="root"></div><script>${js.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, "index.html"), html);
console.log(path.join(output, "index.html"));
