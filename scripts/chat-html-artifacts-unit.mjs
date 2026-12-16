#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const htmlArtifactsFile = path.join(root, "app/manage-ui/src/lib/htmlArtifacts.ts");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-html-artifacts-"));
const outFile = path.join(outDir, "html-artifacts.cjs");

function createMockElement(tagName) {
  const attrs = new Map();
  const children = [];
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    srcdoc: "",
    style: {},
    dataset: {},
    parentElement: null,
    children,
    contentWindow: tagName.toLowerCase() === "iframe" ? { postMessage() {} } : null,
    get firstChild() {
      return children[0] ?? null;
    },
    get firstElementChild() {
      return children[0] ?? null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    insertAdjacentElement(position, sibling) {
      if (position === "afterend" && el.parentElement) {
        sibling.parentElement = el.parentElement;
        const siblings = el.parentElement.children;
        const idx = siblings.indexOf(el);
        siblings.splice(idx + 1, 0, sibling);
      }
      return sibling;
    },
    remove() {
      if (!el.parentElement) return;
      const siblings = el.parentElement.children;
      const idx = siblings.indexOf(el);
      if (idx >= 0) siblings.splice(idx, 1);
      el.parentElement = null;
    },
    matches(selector) {
      if (selector === ".chat-html-artifact")
        return el.className.split(/\s+/).includes("chat-html-artifact");
      if (selector === ".chat-html-artifact[data-mounted]") {
        return el.matches(".chat-html-artifact") && el.hasAttribute("data-mounted");
      }
      if (selector === ".chat-html-artifact:not([data-mounted])") {
        return el.matches(".chat-html-artifact") && !el.hasAttribute("data-mounted");
      }
      if (selector === "iframe.chat-html-frame") {
        return el.tagName === "IFRAME" && el.className.split(/\s+/).includes("chat-html-frame");
      }
      if (selector === ".chat-html-bar") return el.className.split(/\s+/).includes("chat-html-bar");
      return false;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(selector) {
      for (const child of children) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      for (const child of children) {
        if (child.matches(selector)) results.push(child);
        results.push(...child.querySelectorAll(selector));
      }
      return results;
    },
  };
  return el;
}

try {
  execFileSync(
    path.join(root, "app/manage-ui/node_modules/.bin/esbuild"),
    [htmlArtifactsFile, "--bundle", "--platform=node", "--format=cjs", `--outfile=${outFile}`],
    { stdio: "pipe" },
  );

  const messageListeners = [];
  const docRoot = createMockElement("html");
  docRoot.setAttribute("data-theme", "light");
  const body = createMockElement("body");
  docRoot.appendChild(body);

  const mockDocument = {
    documentElement: docRoot,
    body,
    visibilityState: "visible",
    activeElement: body,
    hasFocus: () => true,
    createElement: (tag) => createMockElement(tag),
    querySelectorAll: (selector) => docRoot.querySelectorAll(selector),
    addEventListener: () => {},
  };

  const mockWindow = {
    addEventListener(type, fn) {
      if (type === "message") messageListeners.push(fn);
    },
    setTimeout,
    clearTimeout,
  };

  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  let currentNow = 100_000;
  const realDateNow = Date.now;
  Date.now = () => currentNow;

  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalMutationObserver = globalThis.MutationObserver;
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  let mockNavigator = { userActivation: { isActive: false, hasBeenActive: false } };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    get: () => mockNavigator,
  });
  globalThis.window = mockWindow;
  globalThis.document = mockDocument;
  globalThis.MutationObserver = MockMutationObserver;

  try {
    const artifacts = createRequire(import.meta.url)(outFile);
    const received = [];

    function addArtifact(scope, html = "<p>widget</p>") {
      const container = createMockElement("div");
      container.className = "chat-html-artifact";
      container.dataset.htmlScope = scope;
      container.setAttribute("data-html", encodeURIComponent(html));
      body.appendChild(container);
      return container;
    }

    function dispatchMessage(event) {
      for (const fn of messageListeners) fn(event);
    }

    artifacts.installHtmlArtifacts();
    artifacts.setSendPromptHandler((text, scope) => received.push({ text, scope }));

    const containerA = addArtifact("scope-a", "<p>A</p>");
    artifacts.setHtmlArtifactScope("scope-a");
    const iframeA = containerA.querySelector("iframe.chat-html-frame");
    assert.ok(iframeA, "artifact in active scope must mount an iframe");
    assert.equal(iframeA.src, "/__chat-html-preview");
    const documents = [];
    const ready = {
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "ready" },
      ports: [{ postMessage: (html) => documents.push(html), close() {} }],
    };
    dispatchMessage({ ...ready, origin: "http://localhost" });
    dispatchMessage({ ...ready, source: {} });
    assert.equal(documents.length, 0);
    dispatchMessage(ready);
    dispatchMessage(ready);
    assert.equal(documents.length, 1, "only the owning preview can claim its document, once");
    assert.match(documents[0], /<p>A<\/p>/);

    // 1. Unfocused, hidden, unactivated state: sendPrompt rejected, height still updates.
    mockDocument.visibilityState = "hidden";
    mockDocument.activeElement = mockDocument.body;
    mockDocument.hasFocus = () => false;
    mockNavigator = { userActivation: { isActive: false, hasBeenActive: false } };

    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "inert-marker-prompt" },
    });
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "/status" },
    });
    assert.equal(received.length, 0, "unfocused/hidden/unactivated sendPrompt must be rejected");

    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "height", height: 420 },
    });
    assert.equal(
      iframeA.style.height,
      "420px",
      "height messages must continue working without activation or focus",
    );
    const resize = (height) =>
      dispatchMessage({
        source: iframeA.contentWindow,
        origin: "null",
        data: { __chatHtmlArtifact: "height", height },
      });
    resize(Infinity);
    assert.equal(iframeA.style.height, "420px");
    resize(100_000);
    assert.equal(iframeA.style.height, "8000px");
    resize(119.5);
    assert.equal(iframeA.style.height, "120px");

    // Helper to set all prompt preconditions to valid for iframeA.
    function setAllValid(frame) {
      mockDocument.visibilityState = "visible";
      mockDocument.hasFocus = () => true;
      mockDocument.activeElement = frame;
      mockNavigator = { userActivation: { isActive: true, hasBeenActive: true } };
    }

    // 2. Individual gate rejections (all other conditions valid).
    setAllValid(iframeA);
    mockNavigator = { userActivation: { isActive: false, hasBeenActive: true } };
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "no gesture" },
    });
    assert.equal(received.length, 0, "unactivated sendPrompt must be rejected");

    setAllValid(iframeA);
    mockNavigator = {};
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "missing userActivation" },
    });
    assert.equal(received.length, 0, "missing navigator.userActivation must fail closed");

    setAllValid(iframeA);
    mockDocument.activeElement = mockDocument.body;
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "unfocused frame" },
    });
    assert.equal(received.length, 0, "unfocused iframe sendPrompt must be rejected");

    setAllValid(iframeA);
    mockDocument.hasFocus = () => false;
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "unfocused doc" },
    });
    assert.equal(received.length, 0, "unfocused document sendPrompt must be rejected");

    setAllValid(iframeA);
    mockDocument.visibilityState = "hidden";
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "hidden doc" },
    });
    assert.equal(received.length, 0, "hidden document sendPrompt must be rejected");

    setAllValid(iframeA);
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "http://127.0.0.1:5173",
      data: { __chatHtmlArtifact: "sendPrompt", text: "non-null origin" },
    });
    assert.equal(received.length, 0, "non-null origin sendPrompt must be rejected");

    setAllValid(iframeA);
    dispatchMessage({
      source: {},
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "foreign window" },
    });
    assert.equal(received.length, 0, "foreign source window sendPrompt must be rejected");

    setAllValid(iframeA);
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "/status" },
    });
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "  /reset" },
    });
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "   " },
    });
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: 12345 },
    });
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "x".repeat(4001) },
    });
    assert.equal(
      received.length,
      0,
      "slash commands, empty, non-string, and overlong prompts must be rejected",
    );

    // 3. Valid prompt succeeds and is trimmed.
    setAllValid(iframeA);
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "  hello from widget  " },
    });
    assert.deepEqual(received, [{ text: "hello from widget", scope: "scope-a" }]);

    // 4. Rate limiting (10 per 60s rolling window) and scope isolation.
    for (let i = 1; i < 10; i += 1) {
      currentNow += 100;
      dispatchMessage({
        source: iframeA.contentWindow,
        origin: "null",
        data: { __chatHtmlArtifact: "sendPrompt", text: `prompt-${i}` },
      });
    }
    assert.equal(received.length, 10, "first 10 prompts within 60s window must succeed");

    currentNow += 100;
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "over-limit" },
    });
    assert.equal(received.length, 10, "11th prompt within 60s window must be rate-limited");

    // Switch to scope-b: quota is independent of scope-a.
    const containerB = addArtifact("scope-b", "<p>B</p>");
    artifacts.setHtmlArtifactScope("scope-b");
    const iframeB = containerB.querySelector("iframe.chat-html-frame");
    assert.ok(iframeB, "scope-b artifact must mount an iframe");
    setAllValid(iframeB);

    // Old scope-a frame must not be able to send to scope-b.
    dispatchMessage({
      source: iframeA.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "stale scope" },
    });
    assert.equal(received.length, 10, "stale iframe from previous scope must be rejected");

    dispatchMessage({
      source: iframeB.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "fresh scope prompt" },
    });
    assert.equal(received.length, 11, "switching scope must not exhaust the new scope's quota");
    assert.deepEqual(received[10], { text: "fresh scope prompt", scope: "scope-b" });

    // Switch back to scope-a before 60s window expires: still rate-limited.
    artifacts.setHtmlArtifactScope("scope-a");
    const iframeA2 = containerA.querySelector("iframe.chat-html-frame");
    assert.ok(iframeA2, "scope-a artifact must remount when switching back");
    setAllValid(iframeA2);
    dispatchMessage({
      source: iframeA2.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "still-limited" },
    });
    assert.equal(received.length, 11, "switching away and back must not bypass scope-a rate limit");

    // Advance past the 60s window: scope-a can send again.
    currentNow += 60_001;
    dispatchMessage({
      source: iframeA2.contentWindow,
      origin: "null",
      data: { __chatHtmlArtifact: "sendPrompt", text: "after-window" },
    });
    assert.equal(received.length, 12, "scope-a must recover after rolling 60s window expires");
    assert.deepEqual(received[11], { text: "after-window", scope: "scope-a" });

    // 5. Source-level invariants mirroring openclaw-chat-widget-unit.mjs.
    const source = fs.readFileSync(htmlArtifactsFile, "utf8");
    assert.match(source, /isOwnedChatWidgetWindowMessage/);
    assert.match(source, /normalizeChatWidgetPrompt/);
    assert.match(source, /consumeChatWidgetPromptRate/);
    assert.match(source, /setAttribute\("sandbox",\s*"allow-scripts"\)/);
    assert.doesNotMatch(source, /allow-same-origin\b(?!\))/);

    console.log("chat-html-artifacts-unit: PASS");
  } finally {
    Date.now = realDateNow;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.MutationObserver = originalMutationObserver;
    if (originalNavigatorDesc)
      Object.defineProperty(globalThis, "navigator", originalNavigatorDesc);
    else delete globalThis.navigator;
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
