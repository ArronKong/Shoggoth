#!/usr/bin/env node
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Isolate HOME before requiring app/static-server.js so module-level MEDIA_ROOTS
// (which resolve from os.homedir()) point into our temporary test tree.
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-media-sandbox-"));
const fakeHome = path.join(tempRoot, "home");
const userDataRoot = path.join(tempRoot, "user-data");
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(userDataRoot, { recursive: true });
const previousHome = process.env.HOME;
process.env.HOME = fakeHome;

const { startStaticServer } = require("../app/static-server");

const SVG_MARKER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
    '<rect width="32" height="32" fill="#09f"/>' +
    "<script>window.__svgXssExecuted = true;</script>" +
    "</svg>",
  "utf8",
);
const PNG_PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5ZkAAAAASUVORK5CYII=",
  "base64",
);

function writeFixture(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
}

function assertSandboxedMediaHeaders(response, expectedContentType) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), expectedContentType);
  const csp = response.headers.get("content-security-policy") || "";
  assert.equal(csp, "default-src 'none'; sandbox");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
}

test.after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("untrusted media endpoints enforce sandboxed CSP, nosniff, and CORP headers on SVG and raster responses", async () => {
  const hermesSvg = writeFixture(
    path.join(fakeHome, ".hermes/desktop-attachments/marker.svg"),
    SVG_MARKER,
  );
  const hermesPng = writeFixture(
    path.join(fakeHome, ".hermes/desktop-attachments/marker.png"),
    PNG_PIXEL,
  );
  const openclawSvg = writeFixture(path.join(fakeHome, ".openclaw/marker.svg"), SVG_MARKER);
  writeFixture(path.join(fakeHome, ".openclaw/desktop/agent-avatars/marker-agent.svg"), SVG_MARKER);
  writeFixture(path.join(fakeHome, ".openclaw/desktop/agent-avatars/raster-agent.png"), PNG_PIXEL);
  writeFixture(path.join(userDataRoot, "immersive-bg/idle.png"), PNG_PIXEL);

  const previewSvg = writeFixture(path.join(tempRoot, "artifacts/preview.svg"), SVG_MARKER);
  const previewPng = writeFixture(path.join(tempRoot, "artifacts/preview.png"), PNG_PIXEL);

  const inspirationFixtures = new Map([
    [
      "svg-item",
      {
        attachment: {
          id: "svg-item",
          name: "vector.svg",
          mimeType: "image/svg+xml",
          size: SVG_MARKER.length,
          local: false,
        },
        content: SVG_MARKER.toString("base64"),
      },
    ],
    [
      "png-item",
      {
        attachment: {
          id: "png-item",
          name: "photo.png",
          mimeType: "image/png",
          size: PNG_PIXEL.length,
          local: false,
        },
        content: PNG_PIXEL.toString("base64"),
      },
    ],
  ]);

  const mockBackend = {
    isActive: () => true,
    resolveArtifactPreview: async (reqPath) => {
      if (reqPath === "preview.svg") return { absPath: previewSvg };
      if (reqPath === "preview.png") return { absPath: previewPng };
      return null;
    },
  };
  const registry = {
    getBackend: (id) => (id === "openclaw" ? mockBackend : null),
    readInspirationMedia: async ({ id }) => {
      const hit = inspirationFixtures.get(id);
      if (!hit) throw Object.assign(new Error("not found"), { code: "NOT_FOUND", status: 404 });
      return hit;
    },
  };

  const server = await startStaticServer(0, { homeDir: fakeHome, userDataRoot, registry });
  try {
    // 1. GET /__media (rel and path forms, SVG and PNG)
    const mediaRelSvg = await fetch(
      `${server.url}/__media?rel=.hermes/desktop-attachments/marker.svg`,
    );
    assertSandboxedMediaHeaders(mediaRelSvg, "image/svg+xml");
    assert.deepEqual(Buffer.from(await mediaRelSvg.arrayBuffer()), SVG_MARKER);

    const mediaRelPng = await fetch(
      `${server.url}/__media?rel=.hermes/desktop-attachments/marker.png`,
    );
    assertSandboxedMediaHeaders(mediaRelPng, "image/png");
    assert.deepEqual(Buffer.from(await mediaRelPng.arrayBuffer()), PNG_PIXEL);

    const mediaPathSvg = await fetch(
      `${server.url}/__media?path=${encodeURIComponent(openclawSvg)}`,
    );
    assertSandboxedMediaHeaders(mediaPathSvg, "image/svg+xml");
    assert.deepEqual(Buffer.from(await mediaPathSvg.arrayBuffer()), SVG_MARKER);

    // 2. GET /avatar/<agentId> (SVG and PNG)
    const avatarSvg = await fetch(`${server.url}/avatar/marker-agent`);
    assertSandboxedMediaHeaders(avatarSvg, "image/svg+xml");
    assert.deepEqual(Buffer.from(await avatarSvg.arrayBuffer()), SVG_MARKER);

    const avatarPng = await fetch(`${server.url}/avatar/raster-agent`);
    assertSandboxedMediaHeaders(avatarPng, "image/png");
    assert.deepEqual(Buffer.from(await avatarPng.arrayBuffer()), PNG_PIXEL);

    // 3. GET /__api/dashboard/preview (SVG and PNG)
    const dashSvg = await fetch(
      `${server.url}/__api/dashboard/preview?backend=openclaw&path=preview.svg`,
    );
    assertSandboxedMediaHeaders(dashSvg, "image/svg+xml");
    assert.deepEqual(Buffer.from(await dashSvg.arrayBuffer()), SVG_MARKER);

    const dashPng = await fetch(
      `${server.url}/__api/dashboard/preview?backend=openclaw&path=preview.png`,
    );
    assertSandboxedMediaHeaders(dashPng, "image/png");
    assert.deepEqual(Buffer.from(await dashPng.arrayBuffer()), PNG_PIXEL);

    // 4. GET /__api/inspirations/media (SVG forced attachment + sandboxed; PNG inline + sandboxed)
    const inspSvg = await fetch(`${server.url}/__api/inspirations/media?id=svg-item`);
    assertSandboxedMediaHeaders(inspSvg, "image/svg+xml");
    assert.match(
      inspSvg.headers.get("content-disposition") || "",
      /^attachment; filename\*=UTF-8''vector\.svg$/u,
    );
    assert.deepEqual(Buffer.from(await inspSvg.arrayBuffer()), SVG_MARKER);

    const inspPng = await fetch(`${server.url}/__api/inspirations/media?id=png-item`);
    assertSandboxedMediaHeaders(inspPng, "image/png");
    assert.equal(inspPng.headers.get("content-disposition"), null);
    assert.deepEqual(Buffer.from(await inspPng.arrayBuffer()), PNG_PIXEL);

    // 5. GET /__immersive/bg/<name>
    const bgPng = await fetch(`${server.url}/__immersive/bg/idle.png`);
    assertSandboxedMediaHeaders(bgPng, "image/png");
    assert.deepEqual(Buffer.from(await bgPng.arrayBuffer()), PNG_PIXEL);

    // Sanity-check that fixture paths exist and were exercised.
    assert.ok(fs.existsSync(hermesSvg) && fs.existsSync(hermesPng));
  } finally {
    await server.close();
  }
});
