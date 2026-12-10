import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "app/manage-ui/src");

function readSrc(rel) {
  return fs.readFileSync(path.join(srcDir, rel), "utf8");
}

function hexToLuminance(hex) {
  const clean = hex.replace("#", "");
  const rgb = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(a, b) {
  const l1 = hexToLuminance(a);
  const l2 = hexToLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function walkFiles(dir, predicate, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, results);
    else if (predicate(full)) results.push(full);
  }
  return results;
}

// 1. Toast contrast & anchored info theming in ui.module.css
const uiCss = readSrc("components/ui.module.css");
assert.match(uiCss, /\.success\s*\{\s*background:\s*#047857;\s*\}/, "ui.module.css .success must use #047857");
assert.match(uiCss, /\.error\s*\{\s*background:\s*#b91c1c;\s*\}/, "ui.module.css .error must use #b91c1c");
assert.ok(contrastRatio("#ffffff", "#047857") >= 4.5, "Toast success contrast must meet WCAG AA");
assert.ok(contrastRatio("#ffffff", "#b91c1c") >= 4.5, "Toast error contrast must meet WCAG AA");
assert.match(
  uiCss,
  /\.toastPositioner\s+\.info\s*\{[^}]*background:\s*var\(--ui-surface-1\);[^}]*color:\s*var\(--ui-text-1\);[^}]*\}/s,
  "ui.module.css .toastPositioner .info must use var(--ui-surface-1) and var(--ui-text-1)",
);

// 2. Dark Select selected & disabled item contrast in Field.module.css
const fieldCss = readSrc("components/Field.module.css");
assert.match(
  fieldCss,
  /\.item\[data-selected\]\s*\{[^}]*background:\s*light-dark\(#000000,\s*#ffffff\);[^}]*color:\s*light-dark\(#ffffff,\s*#171717\);[^}]*\}/s,
  "Field.module.css .item[data-selected] must invert colors with light-dark()",
);
assert.match(
  fieldCss,
  /\.item\[data-selected\]\[data-disabled\]\s*\{[^}]*color:\s*light-dark\(#b3b3b3,\s*#52525b\);[^}]*\}/s,
  "Field.module.css .item[data-selected][data-disabled] must use light-dark(#b3b3b3, #52525b)",
);
assert.ok(contrastRatio("#ffffff", "#1f1f23") >= 4.5, "Dark selected item pill vs surface must meet contrast");
assert.ok(contrastRatio("#171717", "#ffffff") >= 4.5, "Dark selected item text vs pill must meet WCAG AA");
assert.ok(contrastRatio("#52525b", "#ffffff") >= 4.5, "Dark selected disabled item text vs pill must meet WCAG AA");
assert.ok(contrastRatio("#b3b3b3", "#000000") >= 4.5, "Light selected disabled item text vs pill must meet WCAG AA");

// 3. Global --ui-danger alias and .field-error in styles.css, removed from lazy drawer CSS
const stylesCss = readSrc("styles.css");
assert.match(stylesCss, /--ui-danger:\s*var\(--ui-error\);/, "styles.css must alias --ui-danger to var(--ui-error)");
assert.match(
  stylesCss,
  /\.field-error\s*\{[^}]*font-size:\s*12px;[^}]*color:\s*var\(--ui-error\);[^}]*\}/s,
  "styles.css must define global .field-error with 12px text and var(--ui-error)",
);
const drawerCss = readSrc("pages/models/ModelEditorDrawer.module.css");
assert.doesNotMatch(drawerCss, /:global\(\.field-error\)/, "ModelEditorDrawer.module.css must not hold :global(.field-error)");

// 4. Zero undefined className="btn" attributes across manage-ui/src
const tsxFiles = walkFiles(srcDir, (file) => file.endsWith(".tsx"));
const offenders = [];
for (const file of tsxFiles) {
  const content = fs.readFileSync(file, "utf8");
  if (/className="btn"/.test(content)) {
    offenders.push(path.relative(root, file));
  }
}
assert.deepEqual(offenders, [], `Found undefined className="btn" in: ${offenders.join(", ")}`);

// 5. No gold checked-switch overrides or redundant management-page revert in manage-skin.css
const skinCss = readSrc("manage-skin.css");
assert.doesNotMatch(skinCss, /\[role="switch"\]\[data-checked\]\s*\{[^}]*--u-gold/s, "manage-skin.css must not override checked switches to --u-gold");
assert.doesNotMatch(skinCss, /\.switch\s+input:checked\s*\+\s*\.switch-track\s*\{[^}]*--u-gold/s, "manage-skin.css must not override legacy switches to --u-gold");
assert.doesNotMatch(
  skinCss,
  /\.management-page\s+\[role="switch"\]\[data-checked\]:not\(\[data-disabled\]\)/,
  "manage-skin.css must not keep the redundant checked-switch revert",
);

console.log("PASS manage contrast tokens & shared component styles regression");
