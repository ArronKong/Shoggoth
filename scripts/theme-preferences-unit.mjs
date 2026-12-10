#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const require = createRequire(import.meta.url);
const uiRequire = createRequire(path.join(uiRoot, "package.json"));

const { normalizeConfig, createConfigStore } = require(path.join(root, "app/core/config-store.js"));
const themeInitSource = fs.readFileSync(path.join(uiRoot, "public/theme-init.js"), "utf8");
const themeTsPath = path.join(uiRoot, "src/lib/theme.ts");
const { buildSync } = uiRequire("esbuild");
const ts = uiRequire("typescript");

function runThemeInit({ cached = null, prefersDark = false } = {}) {
  const store = new Map();
  if (cached !== null) store.set("openclaw.theme", cached);
  const documentElement = { dataset: {} };
  const context = vm.createContext({
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
    },
    matchMedia: (query) => ({
      matches: query === "(prefers-color-scheme: dark)" && prefersDark,
    }),
    document: { documentElement },
  });
  vm.runInContext(themeInitSource, context);
  return documentElement.dataset.theme;
}

function loadThemeModule({ cached = null, prefersDark = false } = {}) {
  const result = buildSync({
    entryPoints: [themeTsPath],
    bundle: false,
    format: "cjs",
    write: false,
    platform: "browser",
  });
  const code = result.outputFiles[0].text;
  const store = new Map();
  if (cached !== null) store.set("openclaw.theme", cached);
  const listeners = new Set();
  const media = {
    matches: prefersDark,
    addEventListener: (event, fn) => {
      if (event === "change") listeners.add(fn);
    },
  };
  const documentElement = { dataset: {} };
  const localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const exportsObj = {};
  const moduleObj = { exports: exportsObj };
  const context = vm.createContext({
    exports: exportsObj,
    module: moduleObj,
    window: {
      matchMedia: () => media,
    },
    localStorage,
    document: { documentElement },
  });
  vm.runInContext(code, context);
  return {
    mod: moduleObj.exports,
    store,
    documentElement,
    setOsDark(dark) {
      media.matches = dark;
      for (const fn of listeners) fn({ matches: dark });
    },
  };
}

test("normalizeConfig accepts light, dark, system and defaults unset or invalid values to system", () => {
  assert.equal(normalizeConfig({}).theme, "system");
  assert.equal(normalizeConfig({ theme: undefined }).theme, "system");
  assert.equal(normalizeConfig({ theme: null }).theme, "system");
  assert.equal(normalizeConfig({ theme: "" }).theme, "system");
  assert.equal(normalizeConfig({ theme: "sepia" }).theme, "system");
  assert.equal(normalizeConfig({ theme: "light" }).theme, "light");
  assert.equal(normalizeConfig({ theme: "dark" }).theme, "dark");
  assert.equal(normalizeConfig({ theme: "system" }).theme, "system");
});

test("createConfigStore preserves explicit light and dark values and defaults missing theme to system", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-theme-config-"));
  try {
    const configPath = path.join(tmpDir, "config.json");
    const store = createConfigStore(configPath);
    assert.equal(store.read().theme, "system");

    fs.writeFileSync(configPath, JSON.stringify({ theme: "light" }));
    assert.equal(store.read().theme, "light");

    fs.writeFileSync(configPath, JSON.stringify({ theme: "dark" }));
    assert.equal(store.read().theme, "dark");

    fs.writeFileSync(configPath, JSON.stringify({ theme: "system" }));
    assert.equal(store.read().theme, "system");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("theme-init.js follows prefers-color-scheme when cache is empty or system, and honors explicit light/dark", () => {
  assert.equal(runThemeInit({ cached: null, prefersDark: false }), "light");
  assert.equal(runThemeInit({ cached: null, prefersDark: true }), "dark");
  assert.equal(runThemeInit({ cached: "system", prefersDark: false }), "light");
  assert.equal(runThemeInit({ cached: "system", prefersDark: true }), "dark");
  assert.equal(runThemeInit({ cached: "light", prefersDark: true }), "light");
  assert.equal(runThemeInit({ cached: "light", prefersDark: false }), "light");
  assert.equal(runThemeInit({ cached: "dark", prefersDark: false }), "dark");
  assert.equal(runThemeInit({ cached: "dark", prefersDark: true }), "dark");
  assert.equal(runThemeInit({ cached: "invalid", prefersDark: true }), "dark");
});

test("theme.ts defaults to system, persists explicit light/dark in localStorage, and reacts to OS changes", () => {
  // Missing cache on dark OS defaults to system -> resolves to dark
  {
    const env = loadThemeModule({ cached: null, prefersDark: true });
    env.mod.initThemeFromCache();
    assert.equal(env.documentElement.dataset.theme, "dark");

    // OS switches to light while following system
    env.setOsDark(false);
    assert.equal(env.documentElement.dataset.theme, "light");
    env.setOsDark(true);
    assert.equal(env.documentElement.dataset.theme, "dark");
  }

  // Explicit light persists in localStorage and does not revert on dark OS
  {
    const env = loadThemeModule({ cached: null, prefersDark: true });
    env.mod.setTheme("light");
    assert.equal(env.documentElement.dataset.theme, "light");
    assert.equal(env.store.get(env.mod.THEME_KEY), "light");

    // OS change should not override explicit light
    env.setOsDark(false);
    env.setOsDark(true);
    assert.equal(env.documentElement.dataset.theme, "light");

    // Reloading with persisted "light" on dark OS stays light
    const reloaded = loadThemeModule({ cached: env.store.get(env.mod.THEME_KEY), prefersDark: true });
    reloaded.mod.initThemeFromCache();
    assert.equal(reloaded.documentElement.dataset.theme, "light");
  }

  // Explicit dark persists in localStorage and stays dark on light OS
  {
    const env = loadThemeModule({ cached: null, prefersDark: false });
    env.mod.setTheme("dark");
    assert.equal(env.documentElement.dataset.theme, "dark");
    assert.equal(env.store.get(env.mod.THEME_KEY), "dark");

    const reloaded = loadThemeModule({ cached: env.store.get(env.mod.THEME_KEY), prefersDark: false });
    reloaded.mod.initThemeFromCache();
    assert.equal(reloaded.documentElement.dataset.theme, "dark");
  }

  // Switching back to system clears localStorage seed and follows OS
  {
    const env = loadThemeModule({ cached: "light", prefersDark: true });
    env.mod.initThemeFromCache();
    assert.equal(env.documentElement.dataset.theme, "light");

    env.mod.setTheme("system");
    assert.equal(env.store.has(env.mod.THEME_KEY), false);
    assert.equal(env.documentElement.dataset.theme, "dark");
  }
});

test("ui-entry.js applyConfigChange defaults themeSource to system and syncs mainWindow backgroundColor", async () => {
  const source = fs.readFileSync(path.join(root, "app/ui-entry.js"), "utf8");
  const ast = ts.createSourceFile("ui-entry.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const functions = ast.statements
    .filter((node) => ts.isFunctionDeclaration(node) && ["connectionFieldsChanged", "applyConfigChange"].includes(node.name?.text))
    .map((node) => node.getText(ast))
    .join("\n");

  const backgrounds = [];
  let config = { gatewayUrl: "", hermesMode: "local", hermesRemotes: [], disabledBackends: [] };
  const nativeTheme = {
    themeSource: "light",
    shouldUseDarkColors: true,
  };
  const context = vm.createContext({
    configStore: { read: () => config },
    appliedConfig: config,
    configApplyQueue: Promise.resolve(),
    appBackendRegistry: null,
    managedOpenClawProductHost: null,
    managedHermesProductHost: null,
    openClawEndpointGeneration: 0,
    gatewayProxy: null,
    nativeTheme,
    appIconController: null,
    buildMenu() {},
    mainWindow: {
      isDestroyed: () => false,
      setBackgroundColor: (color) => backgrounds.push(color),
    },
    console,
  });
  vm.runInContext(functions, context);

  // Unset theme falls back to "system" and sets dark window background when shouldUseDarkColors is true
  await context.applyConfigChange();
  assert.equal(nativeTheme.themeSource, "system");
  assert.deepEqual(backgrounds, ["#18181b"]);

  // Explicit light theme with light nativeTheme updates window background to #f8f8f8
  config = { ...config, theme: "light" };
  nativeTheme.shouldUseDarkColors = false;
  await context.applyConfigChange();
  assert.equal(nativeTheme.themeSource, "light");
  assert.deepEqual(backgrounds, ["#18181b", "#f8f8f8"]);

  // Explicit dark theme updates window background to #18181b
  config = { ...config, theme: "dark" };
  nativeTheme.shouldUseDarkColors = true;
  await context.applyConfigChange();
  assert.equal(nativeTheme.themeSource, "dark");
  assert.deepEqual(backgrounds, ["#18181b", "#f8f8f8", "#18181b"]);

  // Startup also defaults to "system" and subscribes to nativeTheme "updated"
  assert.match(source, /nativeTheme\.themeSource\s*=\s*configStore\.read\(\)\.theme\s*\|\|\s*"system"/);
  assert.match(source, /nativeTheme\.on\("updated"/);
  assert.match(source, /backgroundColor:\s*nativeTheme\.shouldUseDarkColors\s*\?\s*"#18181b"\s*:\s*"#f8f8f8"/);
});
