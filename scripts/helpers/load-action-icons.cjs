// Share the actual SVG components in the isolated React VM tests.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const fileName = path.resolve(__dirname, "../../app/manage-ui/src/components/ActionIcons.tsx");
const requireUi = createRequire(fileName);
const ts = requireUi("typescript");
const { outputText } = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
  fileName,
  compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
vm.runInNewContext(
  outputText,
  { exports: module.exports, require: requireUi },
  { filename: fileName },
);
