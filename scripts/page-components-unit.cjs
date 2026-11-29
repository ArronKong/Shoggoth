"use strict";

const assert = require("node:assert/strict");
const { ShoggothPageStore } = require("../app/agent-service/page-store");

function pageWith(children) {
  return `import { Page } from "shoggoth/page";
export default function App() { return <Page title="Report">${children}</Page>; }`;
}

async function main() {
  const store = new ShoggothPageStore();
  try {
    const pages = await store.listPages();
    assert.equal(pages.length, 3, `expected 3 seeded pages, got ${pages.length}`);

    for (const p of pages) {
      const full = await store.getPage(p.id);
      if (!full.compiledJs) {
        console.error(`FAIL compiling ${p.id}:`, JSON.stringify(full.diagnostics, null, 2));
      }
      assert.ok(full.compiledJs, `seeded page ${p.id} must compile cleanly`);
      console.log(`PASS seeded compile: ${p.id} ("${p.title}", width=${p.width}, ${p.compileDurationMs}ms)`);
    }

    // Policy rejection tests
    const badCases = [
      {
        name: "forbid react import",
        source: `import { useState } from "react";\nimport { Page } from "shoggoth/page";\nexport default function App(){ const [x]=useState(0); return <Page title={String(x)} />; }`,
        code: "PAGE_IMPORT_FORBIDDEN",
      },
      {
        name: "forbid form tag",
        source: `import { Page } from "shoggoth/page";\nexport default function App(){ return <Page title="T"><form /></Page>; }`,
        code: "PAGE_FORM_FORBIDDEN",
      },
      {
        name: "forbid ReplyButton",
        source: `import { Page, ReplyButton } from "shoggoth/page";\nexport default function App(){ return <Page title="T"><ReplyButton /></Page>; }`,
        code: "PAGE_COMPONENT_UNAVAILABLE",
      },
      {
        name: "forbid fetch global",
        source: `import { Page } from "shoggoth/page";\nexport default function App(){ void fetch("https://example.com"); return <Page title="T" />; }`,
        code: "PAGE_GLOBAL_FORBIDDEN",
      },
      {
        name: "catch TS prop type error",
        source: `import { Page, LineChart } from "shoggoth/page";\nexport default function App(){ return <Page title="T"><LineChart points={[]} /></Page>; }`,
        code: "TS2741",
      },
      {
        name: "require the SDK Page root",
        source: `export default function App(){ return <div>Report</div>; }`,
        code: "PAGE_ROOT_REQUIRED",
      },
    ];

    for (const tc of badCases) {
      const res = await store.compileOnly(tc.source);
      assert.equal(res.ok, false, `${tc.name} should fail`);
      assert.ok(
        res.diagnostics.some((d) => d.code === tc.code),
        `${tc.name} expected diagnostic ${tc.code}, got ${JSON.stringify(res.diagnostics)}`,
      );
      console.log(`PASS rejection (${tc.name}): ${res.diagnostics[0].code} at L${res.diagnostics[0].line}`);
    }

    const nativeSubstitutes = [
      ["<h2>Trend</h2>", "Section"],
      ["<p>Weekly totals</p>", "Text"],
      ["<button onClick={() => {}}>Daily</button>", "Segmented"],
      ["<div role={'tablist'}>Weekly</div>", "Segmented"],
      ["<table><tbody><tr><td>2026</td></tr></tbody></table>", "Table"],
      ["<a href='https://example.com'>Source</a>", "TextLink"],
      ["<img src='asset:cover.png' alt='Cover' />", "Image"],
      ["<div style={{ width: `${25}%`, background: 'blue' }} />", "Bars"],
      ["<svg><path d='M0 10 L10 0' /></svg>", "LineChart"],
      ["{React.createElement('button', null, 'Daily')}", "JSX"],
    ];
    for (const [children, replacement] of nativeSubstitutes) {
      const result = await store.compileOnly(pageWith(children));
      assert.equal(result.ok, false, children);
      const diagnostic = result.diagnostics.find(item => item.code === "PAGE_STANDARD_COMPONENT_REQUIRED");
      assert.ok(diagnostic?.message.includes(replacement), children);
      assert.equal(diagnostic.line, 2);
      assert.ok(diagnostic.column > 0);
    }

    const aliasedPage = await store.compileOnly(`
import { Page as Report, Section, Text } from "grok/canvas";
export default function App() {
  return <Report title="Report"><Section heading="Weekly totals">
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <Text><strong>Active users</strong> from <em>this week</em>.</Text>
    </div>
  </Section></Report>;
}`);
    assert.equal(aliasedPage.ok, true, JSON.stringify(aliasedPage.diagnostics));
    assert.equal(aliasedPage.metadata.title, "Report");
    console.log("PASS standard replacements, inline semantics and compatibility alias");

    // Standalone HTML render test
    const rendered = await store.renderHtml({ id: "us-stocks-15d", theme: "dark", standalone: true });
    assert.equal(rendered.ok, true, "renderHtml should succeed");
    assert.ok(rendered.html.includes("<!doctype html>"), "html doctype");
    assert.ok(rendered.html.includes("connect-src 'none'"), "strict CSP");
    assert.ok(rendered.html.includes("__SHOGGOTH_PAGE_RUNTIME__"), "runtime embedded");
    console.log(`PASS standalone HTML export: ${(Buffer.byteLength(rendered.html) / 1024).toFixed(1)} KiB`);
  } finally {
    await store.compiler.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
