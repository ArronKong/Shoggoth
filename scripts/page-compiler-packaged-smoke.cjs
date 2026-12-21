"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Before signing, the build host's Electron can load either architecture's JS.
// The post-build smoke runs the same probe with the candidate executable.
function verifyPackagedPageCompiler(appPath, electron = require("electron")) {
  const archive = path.resolve(appPath, "Contents/Resources/app.asar");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-page-compiler-"));
  try {
    const output = execFileSync(electron, [__filename, archive], {
      cwd: scratch,
      encoding: "utf8",
      timeout: 45_000,
      env: { ELECTRON_RUN_AS_NODE: "1", HOME: scratch, PATH: "/usr/bin:/bin", TMPDIR: scratch },
    });
    assert.match(output, /PASS packaged Page compiler/u);
    console.log(output.trim());
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function probe(archive) {
  assert.ok(
    process.versions.electron && path.basename(archive) === "app.asar",
    "Use the packaged Electron archive",
  );
  const { PageCompiler } = require(path.join(archive, "app/agent-service/page-compiler.js"));
  const compiler = new PageCompiler();
  try {
    const source = `import { Page, Segmented, Text, useState } from "shoggoth/page";
      export default function Trip() {
        const [day, setDay] = useState("D1");
        const days = Array.from({ length: 15 }, (_, i) => "D" + (i + 1));
        return <Page title="Itinerary">
          <Segmented options={days} value={day} onChange={setDay} />
          <Text>{day}</Text>
        </Page>;
      }`;
    const page = await compiler.compile(source);
    assert.equal(page.ok, true, JSON.stringify(page.diagnostics));
    assert.equal(page.metadata.title, "Itinerary");
    assert.ok(page.compiledJs.length > 0);
    const invalid = await compiler.compile(
      source.replace("onChange={setDay}", "onChange={() => setDay(42)}"),
    );
    assert.equal(invalid.ok, false, "React hook types must be available offline");
    assert.ok(
      invalid.diagnostics.some((d) => d.stage === "type" && d.code === "TS2345"),
      JSON.stringify(invalid.diagnostics),
    );
    // skipLibCheck can hide missing transitive declarations in a valid Page.
    const inputs = path.join(path.dirname(archive), "page-compiler");
    for (const file of [
      "@types/react/global.d.ts",
      "csstype/index.d.ts",
      "typescript/lib/lib.dom.d.ts",
    ]) {
      assert.ok(fs.statSync(path.join(inputs, file)).size > 0, file);
    }
    for (const asset of ["page-runtime.js", "page-runtime.css"]) {
      assert.ok(fs.statSync(path.join(archive, "app/page-kit/dist", asset)).size > 0);
    }
    console.log("PASS packaged Page compiler, type diagnostics and reader assets");
  } finally {
    await compiler.close();
  }
}

if (require.main === module) {
  probe(process.argv[2]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { verifyPackagedPageCompiler };
