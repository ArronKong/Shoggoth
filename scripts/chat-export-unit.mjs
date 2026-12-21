import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const React = require("react");
const ts = require("typescript");
const { create, act } = require("react-test-renderer");

function transpile(relativePath) {
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadChatExportModule(context = {}) {
  const exports = {};
  vm.runInNewContext(transpile("app/manage-ui/src/lib/chatExport.ts"), {
    exports,
    require,
    Blob,
    Date,
    Error,
    JSON,
    Math,
    Number,
    String,
    Array,
    ...context,
  });
  return exports;
}

// 1. Filename sanitization
{
  const mod = loadChatExportModule();
  assert.equal(mod.sanitizeChatExportFilename("Research Assistant", "markdown"), "Research-Assistant.md");
  assert.equal(mod.sanitizeChatExportFilename("Research Assistant", "json"), "Research-Assistant.json");
  assert.equal(mod.sanitizeChatExportFilename("../../etc/passwd:bad*name?.md", "markdown"), "etc_passwd_bad_name.md");
  assert.equal(mod.sanitizeChatExportFilename("   ...   ", "json"), "chat-export.json");
  assert.equal(mod.sanitizeChatExportFilename("a".repeat(200), "markdown").length, 143);
}

// 2. Direct 1-on-1 Markdown and JSON serialization
{
  const mod = loadChatExportModule();
  const exportedAt = Date.UTC(2026, 6, 14, 18, 0, 0);
  const input = {
    sessionKey: "agent:research:main",
    title: "Research Assistant",
    agentName: "Research Assistant",
    backend: "shoggoth",
    exportedAt,
    messages: [
      {
        id: "m1",
        role: "user",
        ts: Date.UTC(2026, 6, 14, 17, 42, 0),
        parts: [{ type: "text", text: "Summarize Q3 launch notes." }],
        files: [{ name: "q3-notes.pdf", kind: "pdf" }],
      },
      {
        id: "m2",
        role: "assistant",
        ts: Date.UTC(2026, 6, 14, 17, 42, 30),
        model: "claude-sonnet-4-5",
        provider: "anthropic",
        parts: [{ type: "text", text: "Beta Rollout starts July 14." }],
      },
    ],
  };

  const md = mod.formatDirectChatMarkdown(input);
  assert.match(md, /^# Research Assistant\n/);
  assert.match(md, /- Session: `agent:research:main`/);
  assert.match(md, /- Backend: shoggoth/);
  assert.match(md, /### User · 2026-07-14T17:42:00.000Z/);
  assert.match(md, /Summarize Q3 launch notes\./);
  assert.match(md, /- Attachment: q3-notes\.pdf/);
  assert.match(md, /### Research Assistant · 2026-07-14T17:42:30.000Z/);
  assert.match(md, /Beta Rollout starts July 14\./);

  const json = JSON.parse(mod.formatDirectChatJson(input));
  assert.equal(json.format, "shoggoth.chat-export");
  assert.equal(json.version, 1);
  assert.equal(json.kind, "direct");
  assert.equal(json.sessionKey, "agent:research:main");
  assert.equal(json.messageCount, 2);
  assert.equal(json.messages[0].role, "user");
  assert.equal(json.messages[0].text, "Summarize Q3 launch notes.");
  assert.deepEqual(json.messages[0].files, [{ name: "q3-notes.pdf", kind: "pdf" }]);
  assert.equal(json.messages[1].model, "claude-sonnet-4-5");
}

// 3. Group chat Markdown and JSON serialization (including ordering, replyTo, attachments, and loaded scope)
{
  const mod = loadChatExportModule();
  const exportedAt = Date.UTC(2026, 6, 14, 19, 0, 0);
  const input = {
    groupId: "grp-1",
    groupName: "Product Planning Group",
    exportedAt,
    scope: "loaded",
    memberNames: { a1: "Architect" },
    messages: [
      {
        id: "g2",
        groupId: "grp-1",
        seq: 2,
        threadId: "t1",
        author: { kind: "member", memberId: "a1" },
        body: "Aligned on Friday beta rollout.",
        mentions: { memberIds: [], broadcast: false, unresolved: [] },
        replyTo: {
          seq: 1,
          messageId: "g1",
          author: { kind: "user" },
          excerpt: "Confirm beta date?",
        },
        createdAt: Date.UTC(2026, 6, 14, 18, 15, 0),
      },
      {
        id: "g1",
        groupId: "grp-1",
        seq: 1,
        threadId: "t1",
        author: { kind: "user" },
        body: "Confirm beta date?",
        mentions: { memberIds: ["a1"], broadcast: false, unresolved: [] },
        attachments: [{ id: "att-1", name: "roadmap.png", mimeType: "image/png", size: 1024 }],
        createdAt: Date.UTC(2026, 6, 14, 18, 10, 0),
      },
    ],
  };

  const md = mod.formatGroupChatMarkdown(input);
  assert.match(md, /^# Product Planning Group\n/);
  assert.match(md, /- Scope: Loaded messages only/);
  const userIdx = md.indexOf("### User");
  const archIdx = md.indexOf("### Architect");
  assert.ok(userIdx > 0 && archIdx > userIdx, "group messages must be ordered by seq ascending");
  assert.match(md, /- Attachment: roadmap\.png/);
  assert.match(md, /> Replying to User: Confirm beta date\?/);

  const json = JSON.parse(mod.formatGroupChatJson(input));
  assert.equal(json.kind, "group");
  assert.equal(json.groupId, "grp-1");
  assert.equal(json.scope, "loaded");
  assert.equal(json.messageCount, 2);
  assert.deepEqual(json.messages.map((m) => m.seq), [1, 2]);
  assert.equal(json.messages[0].attachments[0].name, "roadmap.png");
}

// 4. Desktop IPC save path (success, cancel, and error)
{
  const calls = [];
  let response = { ok: true, canceled: false };
  const mod = loadChatExportModule({
    window: {
      openclawDesktop: {
        async saveChatExport(payload) {
          calls.push(payload);
          return response;
        },
      },
    },
  });

  const saved = await mod.saveChatExport({ name: "chat.md", content: "# Hello", format: "markdown" });
  assert.deepEqual({ ...saved }, { saved: true, canceled: false });
  assert.deepEqual(calls.map((c) => ({ ...c })), [{ name: "chat.md", content: "# Hello" }]);

  response = { ok: true, canceled: true };
  const canceled = await mod.saveChatExport({ name: "chat.json", content: "{}", format: "json" });
  assert.deepEqual({ ...canceled }, { saved: false, canceled: true });

  response = { ok: false, error: "EXPORT_SAVE_FAILED" };
  await assert.rejects(
    () => mod.saveChatExport({ name: "chat.md", content: "# Fail", format: "markdown" }),
    /EXPORT_SAVE_FAILED/,
  );
}

// 5. Browser blob download fallback outside Electron
{
  const createdBlobs = [];
  const revokedUrls = [];
  const clicks = [];
  const timers = [];
  const mod = loadChatExportModule({
    window: {
      setTimeout(fn, delay) {
        timers.push({ fn, delay });
        return 1;
      },
    },
    URL: {
      createObjectURL(blob) {
        createdBlobs.push(blob);
        return "blob:chat-export-1";
      },
      revokeObjectURL(url) {
        revokedUrls.push(url);
      },
    },
    document: {
      createElement(tag) {
        assert.equal(tag, "a");
        const anchor = {
          href: "",
          download: "",
          click() {
            clicks.push({ href: this.href, download: this.download });
          },
        };
        return anchor;
      },
    },
  });

  const result = await mod.saveChatExport({ name: "thread.json", content: '{"ok":true}', format: "json" });
  assert.deepEqual({ ...result }, { saved: true, canceled: false });
  assert.equal(createdBlobs.length, 1);
  assert.equal(createdBlobs[0].type, "application/json;charset=utf-8");
  assert.equal(await createdBlobs[0].text(), '{"ok":true}');
  assert.deepEqual(clicks, [{ href: "blob:chat-export-1", download: "thread.json" }]);
  assert.equal(timers.length, 1);
  timers[0].fn();
  assert.deepEqual(revokedUrls, ["blob:chat-export-1"]);
}

// 6. ChatExportMenu UI: empty-thread disabled guard and format selection
{
  const listeners = new Map();
  const docStub = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };
  const actionIconsExports = {};
  vm.runInNewContext(transpile("app/manage-ui/src/components/ActionIcons.tsx"), {
    exports: actionIconsExports,
    require,
  });

  const iconsExports = {};
  vm.runInNewContext(transpile("app/manage-ui/src/pages/chatIcons.tsx"), {
    exports: iconsExports,
    require: (name) => (name === "../components/ActionIcons" ? actionIconsExports : require(name)),
  });

  const menuExports = {};
  const stubs = {
    "react-i18next": { useTranslation: () => ({ t: (key) => key }) },
    "./chatIcons": iconsExports,
    "./ChatExportMenu.css": {},
  };
  vm.runInNewContext(transpile("app/manage-ui/src/pages/ChatExportMenu.tsx"), {
    exports: menuExports,
    document: docStub,
    require: (name) => stubs[name] ?? require(name),
  });

  const chosen = [];
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(menuExports.default, {
      disabled: true,
      onExport: (fmt) => chosen.push(fmt),
    }));
  });
  const disabledBtn = renderer.root.findByProps({ "data-chat-export-trigger": true });
  assert.equal(disabledBtn.props.disabled, true, "empty thread disables export button");

  await act(async () => {
    renderer.update(React.createElement(menuExports.default, {
      disabled: false,
      onExport: (fmt) => chosen.push(fmt),
    }));
  });
  const trigger = renderer.root.findByProps({ "data-chat-export-trigger": true });
  assert.equal(trigger.props.disabled, false);
  assert.equal(renderer.root.findAllByProps({ "data-chat-export-menu": true }).length, 0);

  await act(async () => {
    trigger.props.onClick();
  });
  assert.equal(renderer.root.findAllByProps({ "data-chat-export-menu": true }).length, 1);

  const mdItem = renderer.root.findByProps({ "data-chat-export-format": "markdown" });
  await act(async () => {
    mdItem.props.onClick();
  });
  assert.deepEqual(chosen, ["markdown"]);
  assert.equal(renderer.root.findAllByProps({ "data-chat-export-menu": true }).length, 0, "menu closes after selection");

  await act(async () => {
    renderer.root.findByProps({ "data-chat-export-trigger": true }).props.onClick();
  });
  const jsonItem = renderer.root.findByProps({ "data-chat-export-format": "json" });
  await act(async () => {
    jsonItem.props.onClick();
  });
  assert.deepEqual(chosen, ["markdown", "json"]);
  act(() => renderer.unmount());
}

console.log("PASS chat-export-unit: formatters, sanitization, desktop IPC, browser blob fallback, and ChatExportMenu UI");
