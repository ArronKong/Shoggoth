#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const i18nPath = path.join(uiRoot, "src/i18n/index.ts");
const mainSource = fs.readFileSync(path.join(uiRoot, "src/main.tsx"), "utf8");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-i18n-bootstrap-"));
const outfile = path.join(outDir, "i18n.cjs");

const saved = {
  localStorage: globalThis.localStorage,
  navigator: globalThis.navigator,
  document: globalThis.document,
};
const values = new Map([["openclaw.i18n.locale", "en"]]);
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "en-US" },
});
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: { documentElement: { lang: "" } },
});

try {
  // Chat registers operational errors in both languages even if the user
  // only loads one locale. Their translations must not pull in a full UI.
  const { buildSync } = createRequire(path.join(uiRoot, "package.json"))("esbuild");
  const { metafile } = buildSync({
    entryPoints: [path.join(uiRoot, "src/i18n/chatErrorMessages.en.ts")],
    bundle: true,
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(metafile.inputs).filter((id) => /locales\/(en|zh-CN)\.ts$/u.test(id)),
    [],
    "Chat errors must not statically import an entire locale",
  );
  execFileSync(path.join(uiRoot, "node_modules/.bin/esbuild"), [
    i18nPath,
    "--bundle",
    "--platform=node",
    "--format=cjs",
    `--outfile=${outfile}`,
  ]);
  const runtime = createRequire(import.meta.url)(outfile);
  assert.equal(typeof runtime.applyConfiguredLocale, "function");
  assert.equal(globalThis.document.title, "Shoggoth Dashboard");

  await runtime.applyConfiguredLocale("zh-CN");
  assert.equal(runtime.default.language, "zh-CN", "config.locale 应覆盖陈旧 localStorage");
  assert.equal(values.get("openclaw.i18n.locale"), "zh-CN");
  assert.equal(globalThis.document.documentElement.lang, "zh-CN");
  assert.equal(globalThis.document.title, "管理 · Shoggoth");
  assert.equal(runtime.default.t("common.loadMore"), "加载更多");
  assert.equal(runtime.default.t("cronForm.intervalHours", { count: 1 }), "每 1 小时");

  await runtime.applyConfiguredLocale("");
  assert.equal(runtime.default.language, "en", "follow-system 应回落 navigator.language");
  assert.equal(globalThis.document.title, "Shoggoth Dashboard");
  assert.equal(runtime.default.t("common.loadMore"), "Load more");
  assert.equal(runtime.default.t("cronForm.intervalHours", { count: 1 }), "Every hour");
  assert.equal(runtime.default.t("cronForm.intervalHours", { count: 2 }), "Every 2 hours");
  assert.equal(runtime.default.t("mcpConnectors.toolCount", { count: 1 }), "1 tool");
  assert.equal(values.has("openclaw.i18n.locale"), false);

  assert.match(mainSource, /await getConfig\(\)[\s\S]{0,220}await applyConfiguredLocale/);
  assert.ok(
    mainSource.indexOf("await applyConfiguredLocale") < mainSource.indexOf(".render("),
    "首个 React render 前必须应用 config locale",
  );
  console.log("PASS BUG-024 standalone locale 在首帧前以 config 为准");
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete globalThis[key];
    else Object.defineProperty(globalThis, key, { configurable: true, value });
  }
}
