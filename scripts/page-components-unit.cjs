"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { ShoggothPageStore } = require("../app/agent-service/page-store");

function pageWith(children) {
  return `import { Page } from "shoggoth/page";
export default function App() { return <Page title="Report">${children}</Page>; }`;
}

async function verifyRevisionStorage() {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-page-history-"));
  const id = "legacy-report";
  const dir = path.join(storageDir, "records", id);
  const source = "legacy published source";
  const hash = crypto.createHash("sha256").update(source).digest("hex");
  const compiler = {
    compile: async (text) => ({ ok: true, compiledJs: text, metadata: { title: text } }),
  };
  const options = { storageDir, includeBuiltins: false, compiler };
  let store = new ShoggothPageStore(options);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "source.tsx"), source);
    fs.writeFileSync(path.join(dir, "compiled.js"), "legacy compiled code");
    fs.writeFileSync(path.join(dir, "assets.json"), JSON.stringify({ "asset:cover": "original" }));
    const index = path.join(storageDir, "index.json");
    fs.writeFileSync(
      index,
      JSON.stringify({
        schemaVersion: 1,
        pages: [{ id, revision: 4, title: "Legacy", sourceHash: hash }],
      }),
    );
    assert.equal(await store.getPage(id, 3), null);
    await store.attachAsset(id, "cover", "updated");
    await store.close();
    store = new ShoggothPageStore(options);
    assert.equal(store.getRegisteredAssets(await store.getPage(id))["asset:cover"], "updated");
    assert.equal((await store.getPage(id, 4)).assets["asset:cover"], "original");
    for (let n = 5; n <= 26; n++) {
      const result = await store.savePage({ id, source: "version " + n });
      assert.equal(result.page.revision, n);
    }
    fs.renameSync(index, index + ".saved");
    fs.mkdirSync(index);
    await assert.rejects(store.savePage({ id, source: "uncommitted publication" }));
    fs.rmdirSync(index);
    fs.renameSync(index + ".saved", index);
    assert.equal((await store.getPage(id)).revision, 26);
    await store.close();
    store = new ShoggothPageStore(options);
    assert.equal((await store.getPage(id)).firstAvailableRevision, 4);
    assert.equal((await store.getPage(id, 4)).source, source);
    assert.equal((await store.getPage(id, 5)).assets["asset:cover"], "updated");
    assert.equal(await store.getPage(id, 27), null);
    assert.equal(
      (await store.renderHtml({ id, revision: 3 })).diagnostics[0].code,
      "PAGE_REVISION_UNAVAILABLE",
    );
    await store.deletePage(id);
    assert.equal(fs.existsSync(dir), false);
    console.log(
      "PASS legacy migration, immutable assets, all 23 versions, atomic publication and restart",
    );
  } finally {
    await store.close();
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}

async function verifyLiveSourceBindings() {
  const { validDataSources } = require("../app/agent-service/page-data-sources");
  const { PageController } = require("../app/agent-service/page-controller");
  const binding = { id: "sample", kind: "https-json", url: "https://example.com/sample" };
  for (const invalid of [
    [binding, binding],
    [{ ...binding, id: "constructor" }],
    [{ ...binding, refreshSeconds: 0 }],
    [{ ...binding, headers: {} }],
    ...[
      "http://example.com",
      "https://localhost",
      "https://127.0.0.1",
      "https://user:password@example.com",
    ].map((url) => [{ ...binding, url }]),
  ]) {
    assert.equal(validDataSources(invalid), false);
  }
  const store = new ShoggothPageStore({
    includeBuiltins: false,
    compiler: {
      compile: async (source) => ({ ok: true, compiledJs: source, metadata: { title: "Sample" } }),
    },
  });
  let calls = 0,
    next;
  const controller = new PageController({
    store,
    sourceProvider: {
      read() {
        calls++;
        return new Promise((resolve) => {
          next = resolve;
        });
      },
    },
  });
  const page = { id: "live-test", source: "fixture" };
  const read = (revision) =>
    controller.handleRpc("page.source.read", { id: page.id, revision, sourceId: binding.id });
  try {
    await store.savePage({ ...page, dataSources: [binding] });
    const first = read(1),
      second = read(1);
    await new Promise(setImmediate);
    assert.equal(calls, 1);
    next(false);
    assert.deepEqual(await first, await second);
    assert.equal((await first).value, false);
    const obsolete = read(1);
    await new Promise(setImmediate);
    await store.savePage({ ...page, dataSources: [] });
    next("old result");
    assert.equal((await obsolete).clear, true);
    await assert.rejects(read(2), { code: "PAGE_REQUEST_INVALID" });
    assert.equal(calls, 2);
    assert.deepEqual((await store.getPage(page.id, 1)).dataSources, [binding]);
  } finally {
    await controller.close();
  }
  console.log(
    "PASS live binding validation, concurrent readers, falsy JSON, in-flight revision change and removal",
  );
}

async function verifyCardDelivery() {
  const { PageController } = require("../app/agent-service/page-controller");
  const events = new Map();
  const store = new ShoggothPageStore({
    compiler: {
      compile: async (source) => ({
        ok: true,
        compiledJs: source,
        metadata: { title: "Saved page" },
        durationMs: 5,
      }),
    },
  });
  const run = { id: "current", profileId: "owner" };
  const session = { profileId: "owner", id: "transcript", sessionKey: "new-chat" };
  let streamError;
  const controller = new PageController({
    store,
    workDispatcher: { getRun: () => run },
    chatSessionStore: { getSession: () => session },
    transcriptStore: {
      getEvent: (_profileId, _sessionId, id) => events.get(id),
      appendEvent(event) {
        assert.ok(!events.has(event.id));
        events.set(event.id, event);
        return event;
      },
    },
    coordinator: {
      getRunSessionKey: () => session.sessionKey,
      publishNativePageArtifact() {
        if (streamError) throw Object.assign(new Error(streamError), { code: streamError });
      },
    },
  });
  const scope = { runId: run.id, assertCurrent() {} };
  const auth = () => ({ profileId: run.profileId, callId: crypto.randomUUID() });
  try {
    const author = auth();
    const original = await controller.writePage({ source: "original" }, author, scope);
    const { pageId } = original;
    const sender = auth();
    streamError = "RUN_EVENT_STREAM_CLOSED";
    const delivered = await controller.sendPage({ pageId }, sender, scope);
    assert.equal(delivered.publishedInChat, true);
    assert.equal(delivered.liveDelivery, false);
    streamError = undefined;
    await controller.writePage({ pageId, source: "revision" }, auth(), scope);
    assert.deepEqual(await controller.writePage({ source: "original" }, author, scope), original);
    assert.deepEqual((await controller.sendPage({ pageId }, sender, scope)).part, delivered.part);
    assert.equal(events.size, 3, "pending receipts reuse the original transcript events");
    assert.equal((await store.getPage(pageId)).revision, 2);
    await assert.rejects(controller.sendPage({ pageId }, auth(), null), {
      code: "PAGE_SCOPE_MISMATCH",
    });

    const foreign = { pageId: "shoggoth-runtime-report" };
    await store.savePage({
      id: foreign.pageId,
      profileId: "other",
      source: "private revision of an example",
    });
    await assert.rejects(controller.sendPage(foreign, auth(), scope), {
      code: "PAGE_SCOPE_MISMATCH",
    });
    await assert.rejects(controller.readPage(foreign, auth(), scope), {
      code: "PAGE_SCOPE_MISMATCH",
    });
    await assert.rejects(controller.writePage({ ...foreign, source: "overwrite" }, auth(), scope), {
      code: "PAGE_SCOPE_MISMATCH",
    });
    await assert.rejects(store.attachAsset(foreign.pageId, "image", "data", "owner"), {
      code: "PAGE_SCOPE_MISMATCH",
    });
    for (let n = 0; n < 22; n++)
      await store.savePage({ id: "older-" + n, profileId: "owner", source: "old" });
    const first = await controller.readPage({}, auth(), scope);
    assert.equal(first.hasMore, true);
    assert.equal(first.nextOffset, 20);
    const last = await controller.readPage({ offset: first.nextOffset }, auth(), scope);
    assert.equal(last.hasMore, false);
    const ids = [...first.pages, ...last.pages].map((p) => p.pageId);
    assert.ok(!ids.includes(foreign.pageId));
    assert.equal(new Set(ids.filter((id) => id.startsWith("older-"))).size, 22);
    streamError = "RUN_EVENT_SECRET_REJECTED";
    await assert.rejects(controller.sendPage({ pageId }, sender, scope), { code: streamError });
    assert.equal(events.size, 3);
  } finally {
    await controller.close();
  }
  console.log(
    "PASS page_send history pagination, private ownership, lost stream and pending publication recovery",
  );
}

async function main() {
  await verifyCardDelivery();
  await verifyRevisionStorage();
  await verifyLiveSourceBindings();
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
      console.log(
        `PASS seeded compile: ${p.id} ("${p.title}", width=${p.width}, ${p.compileDurationMs}ms)`,
      );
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
      console.log(
        `PASS rejection (${tc.name}): ${res.diagnostics[0].code} at L${res.diagnostics[0].line}`,
      );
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
      const diagnostic = result.diagnostics.find(
        (item) => item.code === "PAGE_STANDARD_COMPONENT_REQUIRED",
      );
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
    const rendered = await store.renderHtml({
      id: "us-stocks-15d",
      theme: "dark",
      standalone: true,
    });
    assert.equal(rendered.ok, true, "renderHtml should succeed");
    assert.ok(rendered.html.includes("<!doctype html>"), "html doctype");
    assert.ok(rendered.html.includes("connect-src 'none'"), "strict CSP");
    assert.ok(rendered.html.includes("__SHOGGOTH_PAGE_RUNTIME__"), "runtime embedded");
    console.log(
      `PASS standalone HTML export: ${(Buffer.byteLength(rendered.html) / 1024).toFixed(1)} KiB`,
    );
  } finally {
    await store.compiler.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
