// Run from app/manage-ui using node preview/goal-ideas/export.mjs <preview directory>.
// Keep the approved original and the new comparison page as separate artifacts.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const out = process.argv[2];
const previous = readFileSync(join(out, "index.html"), "utf8");
const thumbs = ["overview", "idea-a", "idea-b", "idea-c", "idea-d", "idea-e"].map((name) => {
  const file = join(out, name + ".png");
  return existsSync(file) ? "data:image/png;base64," + readFileSync(file).toString("base64") : "";
});
const { output } = await build({
  root: "preview/goal-ideas",
  plugins: [react()],
  configFile: false,
  base: "./",
  publicDir: false,
  define: { __thumbs__: JSON.stringify(thumbs), __previous__: JSON.stringify(previous) },
  build: { write: false, assetsInlineLimit: 500000, cssCodeSplit: false, modulePreload: false },
});
const html = output.find((f) => f.fileName === "index.html").source;
const js = output.find((f) => f.type === "chunk" && f.isEntry).code;
const css = output.find((f) => f.fileName.endsWith(".css")).source;
if (output.length !== 3) throw Error("Unexpected external resources");
writeFileSync(
  join(out, "ideas.html"),
  html
    .replace(/<script[^>]+><\/script>/, "")
    .replace(/<link[^>]*stylesheet[^>]*>/, () => "<style>" + css + "</style>")
    .replace(
      "</body>",
      () => '<script type="module">' + js.replaceAll("</script", "<\\/script") + "</script></body>",
    ),
);
