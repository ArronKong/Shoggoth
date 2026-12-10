#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "../app/manage-ui/node_modules/typescript/lib/typescript.js";

let checks = 0;
const check = Object.fromEntries(
  ["equal", "deepEqual", "ok"].map((name) => [
    name,
    (...args) => {
      checks++;
      return assert[name](...args);
    },
  ]),
);

function loadTs(relative, extra = {}) {
  const fileUrl = new URL(relative, import.meta.url);
  const source = fs.readFileSync(fileUrl, "utf8");
  const module = { exports: {} };
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const localRequire = (specifier) => {
    const resolved = new URL(`${specifier}.ts`, fileUrl);
    if (fs.existsSync(resolved)) return loadTs(resolved.href, extra);
    return {};
  };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: localRequire, TextEncoder, ...extra });
  return module.exports;
}

const filter = loadTs("../app/manage-ui/src/lib/catalogFilter.ts");
const { mcpConnectorResources } = loadTs("../app/manage-ui/src/i18n/mcpConnectorResources.ts");
const enLocale = loadTs("../app/manage-ui/src/i18n/locales/en.ts").default;
const zhLocale = loadTs("../app/manage-ui/src/i18n/locales/zh-CN.ts").default;

// 1. sanitizeSkillQuery: control char stripping and 256-byte UTF-8 boundary truncation
check.equal(filter.sanitizeSkillQuery("hello\x00world\n\t\x1f\x7f!"), "helloworld!");
const asciiLong = "a".repeat(300);
const asciiSanitized = filter.sanitizeSkillQuery(asciiLong);
check.equal(Buffer.byteLength(asciiSanitized, "utf8"), 256);
check.equal(asciiSanitized.length, 256);

// 3-byte UTF-8 CJK characters: 85 * 3 = 255 bytes (86 would be 258 > 256)
const cjkLong = "技".repeat(100);
const cjkSanitized = filter.sanitizeSkillQuery(cjkLong);
check.equal(Buffer.byteLength(cjkSanitized, "utf8"), 255);
check.equal(cjkSanitized.length, 85);
check.equal(cjkSanitized.isWellFormed(), true);

// 4-byte UTF-8 emoji: 64 * 4 = 256 bytes, must never split surrogate pair
const emojiLong = "🔍".repeat(80);
const emojiSanitized = filter.sanitizeSkillQuery(emojiLong);
check.equal(Buffer.byteLength(emojiSanitized, "utf8"), 256);
check.equal(emojiSanitized.isWellFormed(), true);

// Unpaired surrogate becomes well-formed
const unpaired = "abc\uD800def";
check.equal(filter.sanitizeSkillQuery(unpaired).isWellFormed(), true);

// 2. matchesExternalSkill: name, title, description, category, and status
const skillEnabled = {
  name: "linear-triage",
  title: "Linear Triage",
  description: "Triage sprint issues quickly",
  category: "Engineering",
  enabled: true,
};
const skillDisabled = {
  name: "stripe-billing",
  title: "Stripe Billing",
  description: "Inspect invoices and payouts",
  category: "Finance",
  enabled: false,
};

check.equal(filter.matchesExternalSkill(skillEnabled, "", ""), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "", "on"), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "", "off"), false);
check.equal(filter.matchesExternalSkill(skillDisabled, "", "on"), false);
check.equal(filter.matchesExternalSkill(skillDisabled, "", "off"), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "TRIAGE", ""), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "sprint", "on"), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "engineering", "on"), true);
check.equal(filter.matchesExternalSkill(skillEnabled, "engineering", "off"), false);
check.equal(filter.matchesExternalSkill(skillDisabled, "invoices", "off"), true);
check.equal(filter.matchesExternalSkill(skillDisabled, "missing", ""), false);

// 3. matchesConnectorQuery: localized name, description, brand ID, developer
check.equal(filter.matchesConnectorQuery(["Linear", "Track team issues", "linear", "Linear"], "  linear "), true);
check.equal(filter.matchesConnectorQuery(["高德地图", "地图与路线规划", "amap", "高德"], "路线"), true);
check.equal(filter.matchesConnectorQuery(["高德地图", "地图与路线规划", "amap", "高德"], "amap"), true);
check.equal(filter.matchesConnectorQuery(["Stripe", "Query invoices", "stripe", "Stripe"], "Stripe"), true);
check.equal(filter.matchesConnectorQuery(["GitHub", "Explore repos", "github", undefined], "stripe"), false);
check.equal(filter.matchesConnectorQuery(["GitHub", "Explore repos", "github", null], "   "), true);

// 4. Locale keys completeness (en & zh-CN)
for (const lang of ["en", "zh-CN"]) {
  const res = mcpConnectorResources[lang];
  for (const key of [
    "searchPlaceholder",
    "filterAria",
    "filterAll",
    "filterAdded",
    "filterAvailable",
    "noMatch",
    "clearFilters",
  ]) {
    check.ok(typeof res[key] === "string" && res[key].length > 0, `mcpConnectorResources.${lang}.${key}`);
  }
}

for (const [lang, locale] of [
  ["en", enLocale],
  ["zh-CN", zhLocale],
]) {
  for (const key of [
    "searchPlaceholder",
    "filterAria",
    "filterAll",
    "filterOn",
    "filterOff",
    "noMatch",
    "clearFilters",
    "matchingStatLine",
  ]) {
    check.ok(typeof locale.skills[key] === "string" && locale.skills[key].length > 0, `${lang}.skills.${key}`);
  }
}

console.log(JSON.stringify({ outcome: "PASS", checks }));
