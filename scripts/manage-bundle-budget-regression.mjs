import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const explicitDist = process.argv.find(value => value.startsWith("--dist="))?.slice(7);
const distDir = explicitDist ? path.resolve(explicitDist) : path.join(projectRoot, "app/manage-ui/dist");
const htmlPath = path.join(distDir, "index.html");
const html = fs.readFileSync(htmlPath, "utf8");
const entryMatch = /<script[^>]+type="module"[^>]+src="([^"]+\.js)"/.exec(html)
  || /<script[^>]+src="([^"]+\.js)"[^>]+type="module"/.exec(html);
assert.ok(entryMatch, "构建产物 index.html 中缺少 module entry");

const initialAssets = new Set([entryMatch[1]]);
for (const match of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g)) {
  initialAssets.add(match[1]);
}
const assetSizes = [...initialAssets].map((asset) => {
  const assetPath = path.join(distDir, asset.replace(/^\//, ""));
  return { asset, bytes: fs.statSync(assetPath).size };
});
const initialBytes = assetSizes.reduce((total, item) => total + item.bytes, 0);
const auditedBaselineBytes = 1_924_760;
const maxInitialBytes = Math.floor(auditedBaselineBytes * 0.6);

assert.ok(initialBytes <= maxInitialBytes,
  `Manage initial JS ${initialBytes} bytes 超过预算 ${maxInitialBytes} bytes（entry + modulepreload，须较 1,924,760 baseline 至少下降 40%）`);

console.log(`PASS manage initial JS budget: ${initialBytes} <= ${maxInitialBytes} bytes`);
for (const item of assetSizes) console.log(`  ${item.asset}: ${item.bytes} bytes`);

const assetsDir = path.join(distDir, "assets");
const mcpIconChunks = fs.readdirSync(assetsDir)
  .filter(name => /^McpConnectorIcon-.*\.js$/u.test(name))
  .sort();
assert.ok(mcpIconChunks.length > 0, "构建产物 assets/ 中缺少 McpConnectorIcon-*.js chunk");
const maxMcpIconChunkBytes = 50 * 1024;
const mcpIconSummary = [];
for (const chunk of mcpIconChunks) {
  const chunkPath = path.join(assetsDir, chunk);
  const bytes = fs.statSync(chunkPath).size;
  const content = fs.readFileSync(chunkPath, "utf8");
  assert.ok(!content.includes("data:image/png;base64,"),
    `${chunk} 包含内联 PNG base64 data URI（MCP 连接器图标应作为独立哈希 PNG 静态资源输出）`);
  assert.ok(bytes <= maxMcpIconChunkBytes,
    `${chunk} 大小 ${bytes} bytes 超过预算 ${maxMcpIconChunkBytes} bytes (50 KB)`);
  mcpIconSummary.push(`${chunk} (${bytes} bytes)`);
}
console.log(`PASS McpConnectorIcon chunk budget: ${mcpIconSummary.join(", ")} <= ${maxMcpIconChunkBytes} bytes`);
