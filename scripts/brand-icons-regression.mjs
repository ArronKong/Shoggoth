#!/usr/bin/env node
// Check source records and real Vite output without a browser or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "../app/manage-ui/node_modules/vite/dist/node/index.js";

const ui = path.resolve(import.meta.dirname, "../app/manage-ui");
const mcp = path.join(ui, "src/assets/mcp-logos");
const providers = path.join(ui, "src/assets/provider-logos");
const { assets } = JSON.parse(fs.readFileSync(path.join(mcp, "sources.json"), "utf8"));
assert.deepEqual(assets.map(a => a.asset).sort(), fs.readdirSync(mcp).filter(name => name.endsWith(".png")).sort(),
  "each bundled PNG needs exactly one provenance record");
const pngs = new Map();
const pngDigests = new Map();
for (const { id, asset, page, assetUrl, bytes, sha256 } of assets) {
  assert.equal(asset, id + ".png");
  assert.equal(new URL(page).protocol, "https:", id);
  assert.equal(new URL(assetUrl).protocol, "https:", id);
  const png = fs.readFileSync(path.join(mcp, asset));
  assert.equal(png.length, bytes, asset + " manifest size");
  assert.equal(createHash("sha256").update(png).digest("hex"), sha256, asset + " manifest digest");
  pngs.set(id, png);
  pngDigests.set(id, sha256);
}
const svgs = new Map(fs.readdirSync(providers).filter(name => name.endsWith(".svg"))
  .map(name => [path.basename(name, ".svg"), fs.readFileSync(path.join(providers, name), "utf8")]));

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-brand-icons-"));
try {
  const result = await build({ root: ui, publicDir: false, logLevel: "error", build: {
    outDir, lib: { formats: ["cjs"], entry: {
      icons: "src/lib/bundledMcpIcons.ts",
      catalog: "src/lib/mcpRecommendationCatalog.ts",
      providers: "src/pages/keys/ProviderLogo.tsx",
    } },
  } });
  const { output } = Array.isArray(result) ? result[0] : result;
  const modules = output.filter(item => item.type === "chunk").flatMap(chunk => chunk.moduleIds);
  const emittedPngAssets = output.filter(item => item.type === "asset" && item.fileName.endsWith(".png"));
  assert.equal(emittedPngAssets.length, new Set(pngDigests.values()).size,
    "mcp-logos should emit one asset per unique image");
  const bundledProviders = modules.filter(id => id.includes("/provider-logos/"));
  assert.equal(bundledProviders.length, new Set(svgs.values()).size,
    "provider-logos should emit one module per unique image");

  const require = createRequire(path.join(outDir, "icons.cjs"));
  const { bundledMcpIcon } = require("./icons.cjs");
  const { mcpRegistryBrands, mcpRecommendationOrder } = require("./catalog.cjs");
  const { providerLogoFor } = require("./providers.cjs");
  for (const [id, png] of pngs) {
    const src = bundledMcpIcon(id)?.src;
    assert.ok(typeof src === "string" && !src.startsWith("data:") && src.endsWith(".png"),
      id + " should resolve to an emitted PNG asset URL");
    const emittedPath = path.join(outDir, src.replace(/^\/+/, ""));
    assert.deepEqual(fs.readFileSync(emittedPath), png, id + " PNG mismatch");
  }
  for (const id of mcpRecommendationOrder) assert.ok(pngs.has(id), id + " missing artwork");
  for (const [name, id] of Object.entries(mcpRegistryBrands)) {
    assert.ok(pngs.has(id) && bundledMcpIcon(name)?.src === bundledMcpIcon(id)?.src, name + " registry identity mismatch");
  }
  assert.equal(bundledMcpIcon("untrusted/github"), undefined);
  for (const [id, svg] of svgs) assert.ok(providerLogoFor(id) === svg, id + " SVG mismatch");
  assert.equal(providerLogoFor("DeepSeek Harness"), svgs.get("deepseek"));
  assert.match(providerLogoFor("DeepSeek Harness"), /currentColor/);
  assert.equal(providerLogoFor("unknown-provider"), "");
  console.log(`Brand icons passed: ${pngs.size} MCP, ${Object.keys(mcpRegistryBrands).length} registry IDs, ${svgs.size} providers.`);
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
