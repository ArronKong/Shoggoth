#!/usr/bin/env electron
"use strict";

// Run with Electron after building the Page Kit. Pass a runtime directory for an isolated build.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const runtime = process.argv[2] || path.resolve(__dirname, "../app/page-kit/dist");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-jpg-export-"));
const appDir = path.join(scratch, "app");
const dist = path.join(appDir, "page-kit/dist");
fs.mkdirSync(dist, { recursive: true });
for (const name of ["page-runtime.js", "page-runtime.css"]) {
  fs.copyFileSync(path.join(runtime, name), path.join(dist, name));
}
fs.copyFileSync(
  path.resolve(__dirname, "../app/page-sandbox-html.js"),
  path.join(appDir, "page-sandbox-html.js"),
);
const { buildSandboxPageHtml } = require(path.join(appDir, "page-sandbox-html.js"));

app.setPath("userData", path.join(scratch, "profile"));
app.disableHardwareAcceleration();

function fixture(runtime, pageWidth, spacer) {
  const { createElement: h } = runtime.React;
  return () =>
    h(
      runtime.sdk.Page,
      { title: "JPG width", width: pageWidth },
      h("div", { style: { height: 24, background: "#ed2336" } }),
      h("div", { style: { height: spacer } }),
      h("div", { style: { height: 24, background: "#1a37ef" } }),
    );
}

async function measureExport(theme) {
  const frame = document.querySelector("iframe");
  const channel = new MessageChannel();
  const blob = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("No JPG from reader")), 15_000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data);
    };
    frame.contentWindow.postMessage({ type: "shoggoth-page:export-jpg" }, "*", [channel.port2]);
  });
  if (blob?.type !== "image/jpeg") throw Error("Reader returned no JPEG");
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  const red = (r, g, b) => r > 170 && g < 90 && b < 100;
  const blue = (r, g, b) => r < 90 && g < 100 && b > 170;
  const paper =
    theme === "dark"
      ? (r, g, b) => r < 45 && g < 45 && b < 45
      : (r, g, b) => Math.min(r, g, b) >= 250;

  const column = new OffscreenCanvas(1, height).getContext("2d");
  column.drawImage(bitmap, Math.floor(width / 2), 0, 1, height, 0, 0, 1, height);
  const vertical = column.getImageData(0, 0, 1, height).data;
  const firstRed =
    vertical.findIndex((r, i) => i % 4 === 0 && red(r, vertical[i + 1], vertical[i + 2])) / 4;
  if (firstRed < 0) throw Error("Missing content marker");

  const row = new OffscreenCanvas(width, 1).getContext("2d");
  row.drawImage(bitmap, 0, firstRed + 3, width, 1, 0, 0, width, 1);
  const horizontal = row.getImageData(0, 0, width, 1).data;
  const bounds = (matches) => {
    const pixels = [];
    for (let x = 0; x < width; x++) {
      const i = x * 4;
      if (matches(horizontal[i], horizontal[i + 1], horizontal[i + 2])) pixels.push(x);
    }
    return [pixels[0], width - 1 - pixels.at(-1)];
  };
  const tail = vertical.some(
    (r, i) => i > firstRed * 4 && i % 4 === 0 && blue(r, vertical[i + 1], vertical[i + 2]),
  );
  bitmap.close();
  return { width, height, paper: bounds(paper), content: bounds(red), tail };
}

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false },
    });
    const sizes = [1688, 1460, 1100, 390, 390];
    const pageWidths = ["wide", "wide", "column", "full", "full"];
    const host = path.join(scratch, "host.html");
    let wideHeight;
    try {
      for (const [i, viewport] of sizes.entries()) {
        const tall = i === sizes.length - 1;
        const theme = i === 3 ? "dark" : "light";
        const compiledJs = `(runtime => (${fixture.toString()})(runtime, "${pageWidths[i]}", ${tall ? 6000 : 180}))`;
        fs.writeFileSync(
          path.join(scratch, "page.html"),
          buildSandboxPageHtml({ compiledJs, theme }),
        );
        fs.writeFileSync(
          host,
          `<!doctype html><meta charset="utf-8">
        <script>window.ready = new Promise(resolve => addEventListener("message", event => {
          if (event.source === frames[0] && event.data?.type === "shoggoth-page:ready") resolve();
        }));</script>
        <iframe sandbox="allow-scripts" src="page.html" style="border:0;width:${viewport}px;height:640px"></iframe>`,
        );
        await window.loadFile(host);
        const result = await window.webContents.executeJavaScript(
          `Promise.race([ready.then(() => (${measureExport.toString()})("${theme}")), new Promise((_, reject) => setTimeout(() => reject(Error("Reader timed out")), 20000))])`,
        );
        const label = `${pageWidths[i]} at ${viewport}px${tall ? ", tall" : ""}`;
        if (tall) {
          assert.ok(
            result.width < 1920 &&
              result.height <= 16384 &&
              result.width * result.height <= 24_000_000,
            label,
          );
        } else {
          assert.equal(result.width, 1920, label);
        }
        for (const [insets, expected] of [
          [result.paper, 40],
          [result.content, 100],
        ]) {
          const scaled = (expected * result.width) / 1920;
          assert.ok(
            insets.every((inset) => Math.abs(inset - scaled) <= 3),
            `${label} expected insets of ${scaled}px, got ${insets}`,
          );
        }
        assert.equal(result.tail, true, `${label} retains the last content`);
        if (i === 0) wideHeight = result.height;
        if (i === 1)
          assert.equal(
            result.height,
            wideHeight,
            "Wide export should have the same size across wide readers",
          );
        console.log(
          `PASS ${label}: ${result.width} × ${result.height}, content insets ${result.content.join("/")}`,
        );
      }
    } finally {
      window.destroy();
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 2 });
    }
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
