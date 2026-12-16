#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const uiDir = path.join(root, "app/manage-ui");
const { build } = createRequire(path.join(uiDir, "package.json"))("esbuild");

function findBrowser() {
  const candidates = [
    process.env.SHOGGOTH_TEST_CHROME,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return { kind: "chrome", bin: candidate };
  }
  const electronBin = path.join(root, "node_modules/.bin/electron");
  if (fs.existsSync(electronBin)) return { kind: "electron", bin: electronBin };
  throw new Error("No Chromium or Electron binary found to run DOMParser HTML artifact tests");
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-html-artifacts-csp-"));

try {
  await build({
    entryPoints: [path.join(uiDir, "src/lib/htmlArtifacts.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile: path.join(temp, "htmlArtifacts.js"),
    logLevel: "silent",
  });

  const bundleSource = fs.readFileSync(path.join(temp, "htmlArtifacts.js"), "utf8");
  let probeHits = 0;

  let resolveReport;
  let rejectReport;
  const reportPromise = new Promise((resolve, reject) => {
    resolveReport = resolve;
    rejectReport = reject;
  });

  const testPageHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>HTML Artifacts CSP Unit Test</title></head>
<body>
<div id="host"></div>
<script type="module">
import * as mod from "/htmlArtifacts.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

function parseHtml(html) {
  return new DOMParser().parseFromString(html, "text/html");
}

function verifyInjectedDocument(label, html, theme, extraCheck) {
  assert(html.startsWith("<!doctype html>"), label + ": missing <!doctype html> prefix");
  const doc = parseHtml(html);
  assert(doc.head, label + ": missing <head>");
  assert(doc.body, label + ": missing <body>");

  const headChildren = Array.from(doc.head.children);
  assert(headChildren.length >= 3, label + ": expected at least 3 injected head elements");

  const [charsetEl, styleEl, headScriptEl] = headChildren;
  assert(charsetEl.tagName === "META" && charsetEl.getAttribute("charset") === "utf-8", label + ": first head child must be charset meta");
  assert(styleEl.tagName === "STYLE" && (styleEl.textContent || "").includes("color-scheme:" + theme), label + ": second head child must be theme style");
  assert(headScriptEl.tagName === "SCRIPT" && (headScriptEl.textContent || "").includes("window.sendPrompt"), label + ": third head child must be HEAD_SCRIPT");

  const bodyScripts = Array.from(doc.body.querySelectorAll("script"));
  assert(bodyScripts.length >= 1, label + ": expected BODY_SCRIPT in <body>");
  const lastBodyScript = bodyScripts[bodyScripts.length - 1];
  assert((lastBodyScript.textContent || "").includes('__chatHtmlArtifact: "height"'), label + ": last script in body must be height reporter");

  if (extraCheck) extraCheck(doc);
}

async function run() {
  const results = [];

  const cases = [
    {
      name: "commented-head",
      html: "<!doctype html><!-- <head> --><body><p>marker</p></body>",
      theme: "light",
      check: (doc) => assert(doc.body.textContent.includes("marker"), "commented-head: marker lost"),
    },
    {
      name: "commented-html",
      html: "<!-- <html> --><div>from-commented-html</div>",
      theme: "dark",
      check: (doc) => assert(doc.body.textContent.includes("from-commented-html"), "commented-html: body lost"),
    },
    {
      name: "title-rcdata-head",
      html: "<title><head></title><p>after-title</p>",
      theme: "light",
      check: (doc) => {
        assert(doc.title === "<head>", "title-rcdata-head: title text altered");
        assert(doc.body.textContent.includes("after-title"), "title-rcdata-head: body lost");
      },
    },
    {
      name: "attribute-value-head",
      html: '<div data-x="<head>">attr-body</div>',
      theme: "light",
      check: (doc) => {
        const div = doc.body.querySelector("div");
        assert(div && div.getAttribute("data-x") === "<head>", "attribute-value-head: attribute corrupted");
        assert(div.textContent === "attr-body", "attribute-value-head: body text corrupted");
      },
    },
    {
      name: "style-rawtext-head",
      html: "<style>/* <head> */ p { color: rgb(1, 2, 3); }</style><p>styled</p>",
      theme: "light",
      check: (doc) => {
        const styles = Array.from(doc.querySelectorAll("style"));
        assert(styles.length >= 2, "style-rawtext-head: widget style missing");
        assert(styles[styles.length - 1].textContent.includes("rgb(1, 2, 3)"), "style-rawtext-head: widget CSS not preserved after theme style");
      },
    },
    {
      name: "script-rawtext-head-and-body",
      html: '<script>var x = "<head></head></body>";</scr' + 'ipt><p>after-script</p>',
      theme: "light",
      check: (doc) => {
        assert(doc.body.textContent.includes("after-script"), "script-rawtext-head-and-body: body content lost");
        const lastEl = doc.body.lastElementChild;
        assert(lastEl && lastEl.tagName === "SCRIPT" && (lastEl.textContent || "").includes('__chatHtmlArtifact: "height"'), "script-rawtext-head-and-body: BODY_SCRIPT not appended at end of body");
      },
    },
    {
      name: "commented-closing-body",
      html: "<!-- </body> --><p>before-real-end</p>",
      theme: "light",
      check: (doc) => {
        assert(doc.body.textContent.includes("before-real-end"), "commented-closing-body: body content lost");
        const lastEl = doc.body.lastElementChild;
        assert(lastEl && lastEl.tagName === "SCRIPT" && (lastEl.textContent || "").includes('__chatHtmlArtifact: "height"'), "commented-closing-body: BODY_SCRIPT not appended at end of body");
      },
    },
    {
      name: "bare-fragment",
      html: "<p>bare fragment</p>",
      theme: "dark",
      check: (doc) => assert(doc.body.textContent.includes("bare fragment"), "bare-fragment: content lost"),
    },
    {
      name: "full-document-preserves-widget-meta-and-style",
      html: '<!doctype html><html lang="en"><head><meta name="widget" content="ok"><style>.w{color:tomato}</style></head><body><div class="w">hello</div></body></html>',
      theme: "light",
      check: (doc) => {
        assert(doc.documentElement.getAttribute("lang") === "en", "full-doc: html lang attribute lost");
        const widgetMeta = doc.head.querySelector('meta[name="widget"]');
        assert(widgetMeta && widgetMeta.getAttribute("content") === "ok", "full-doc: widget meta lost");
        const headChildren = Array.from(doc.head.children);
        const headScriptIdx = headChildren.findIndex((el) => el.tagName === "SCRIPT" && (el.textContent || "").includes("window.sendPrompt"));
        const widgetMetaIdx = headChildren.indexOf(widgetMeta);
        assert(headScriptIdx >= 0 && widgetMetaIdx > headScriptIdx, "full-doc: widget meta must remain after injected head elements");
      },
    },
  ];

  for (const tc of cases) {
    const html = mod.buildPreviewDocument(tc.html, tc.theme);
    verifyInjectedDocument(tc.name, html, tc.theme, tc.check);
    results.push({ name: tc.name, ok: true });
  }

  // End-to-end mount verification with /__chat-html-preview shell + HTTP CSP:
  const host = document.getElementById("host");
  const artifact = document.createElement("div");
  artifact.className = "chat-html-artifact";
  artifact.setAttribute("data-html-scope", "legacy-session-1");
  const inertInput =
    '<!doctype html><!-- <head> --><body><div id="m" style="height:360px">marker</div><script>' +
    'fetch(' + JSON.stringify(location.origin + "/probe") + ').catch(function(){});' +
    'if (typeof window.sendPrompt !== "function") { document.getElementById("m").style.height = "80px"; }' +
    "</scr" + "ipt></body>";
  artifact.setAttribute("data-html", encodeURIComponent(inertInput));
  host.appendChild(artifact);

  mod.installHtmlArtifacts();
  mod.setHtmlArtifactScope("legacy-session-1");

  const iframe = artifact.querySelector("iframe.chat-html-frame");
  assert(iframe, "mount: iframe.chat-html-frame not created");
  assert(iframe.getAttribute("sandbox") === "allow-scripts", "mount: sandbox attribute mismatch");
  assert(new URL(iframe.src).pathname === "/__chat-html-preview", "mount: iframe src must point to /__chat-html-preview");

  // Wait for the sandboxed preview shell to complete MessageChannel delivery, render, and report height.
  await new Promise((resolve, reject) => {
    const check = () => {
      if (parseInt(iframe.style.height || "0", 10) >= 360) {
        observer.disconnect();
        resolve();
        return true;
      }
      return false;
    };
    const observer = new MutationObserver(() => { check(); });
    observer.observe(iframe, { attributes: true, attributeFilter: ["style"] });
    if (check()) return;
    setTimeout(() => {
      observer.disconnect();
      if (parseInt(iframe.style.height || "0", 10) >= 360) resolve();
      else reject(new Error("mount: expected BODY_SCRIPT height >= 360px (and HEAD_SCRIPT window.sendPrompt defined), got: " + iframe.style.height));
    }, 5000);
  });
  results.push({ name: "mount-end-to-end-and-csp", ok: true });

  await fetch("/report", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passed: true, results }),
  });
}

run().catch(async (err) => {
  await fetch("/report", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passed: false, error: err && err.stack ? err.stack : String(err) }),
  });
});
</script>
</body>
</html>`;

  const chatHtmlShell = `<!doctype html><meta charset="utf-8"><script>
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      channel.port1.close();
      if (typeof data !== "string") return;
      document.open();
      document.write(data);
      document.close();
    };
    parent.postMessage({ __chatHtmlArtifact: "ready" }, location.origin, [channel.port2]);
  </script>`;
  const chatHtmlCsp = [
    "sandbox allow-scripts",
    "frame-ancestors 'self'",
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "connect-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
  ].join("; ");

  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(testPageHtml);
      return;
    }
    if (req.url === "/__chat-html-preview") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": chatHtmlCsp,
      });
      res.end(chatHtmlShell);
      return;
    }
    if (req.url === "/htmlArtifacts.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(bundleSource);
      return;
    }
    if (req.url === "/probe") {
      probeHits += 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("probe-reached");
      return;
    }
    if (req.url === "/report" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        try {
          resolveReport(JSON.parse(body));
        } catch (err) {
          rejectReport(err);
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  const browser = findBrowser();
  let child;
  if (browser.kind === "chrome") {
    child = spawn(browser.bin, [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      `--user-data-dir=${path.join(temp, "chrome-profile")}`,
      url,
    ], { stdio: ["ignore", "pipe", "pipe"] });
  } else {
    const mainFile = path.join(temp, "electron-main.cjs");
    fs.writeFileSync(mainFile, `
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", ${JSON.stringify(path.join(temp, "electron-profile"))});
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
        await win.loadURL(${JSON.stringify(url)});
      });
    `);
    child = spawn(browser.bin, [mainFile], {
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitPromise = new Promise((resolve) => child.once("close", resolve));

  const timeout = setTimeout(() => {
    rejectReport(new Error(`Timed out waiting for browser test report. stderr:\n${stderr}`));
  }, 30_000);

  let report;
  try {
    report = await reportPromise;
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
    server.close();
  }

  assert.equal(report.passed, true, `HTML artifact CSP test failed:\n${report.error || JSON.stringify(report)}`);
  assert.equal(probeHits, 0, `CSP failed to block fetch('/probe') from <!-- <head> --> artifact (hits=${probeHits})`);
  console.log(JSON.stringify({ passed: true, cases: report.results.length, probeHits }));
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
