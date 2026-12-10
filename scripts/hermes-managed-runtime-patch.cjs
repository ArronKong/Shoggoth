"use strict";
// Trusted, machine-local input freezer. Never modifies the installed Hermes tree.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const {
  snapshotRuntimeTree,
  hashFile,
  patchedTreeDigest,
} = require("../app/managed-plugin-host-runtime");
const selection = require("./hermes-selection-host-patch.cjs");
const DEFAULT_SOURCE = selection.DEFAULT_SOURCE;
const PAYLOAD = path.resolve(
  __dirname,
  "../resources/external-plugin-host-patches/hermes/managed-v4",
);
const POLICY = path.resolve(__dirname, "../app/managed-hermes-runtime-pins.json");
const SELECTION_SHA = "eb031dac92ee7a1bafddcae09420d9b87d7a0b99c89427bdbcea65423e973489";
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const demand = (v, code) => {
  if (!v) throw Object.assign(Error(code), { code });
};
const inside = (r, p) => p === r || p.startsWith(r + path.sep);
const excluded = (n) =>
  n === "__pycache__" || n === ".DS_Store" || n === ".lock" || /\.py[co]$/.test(n);
const cleanEnv = {
  PATH: "/usr/bin:/bin",
  PYTHONDONTWRITEBYTECODE: "1",
  PYTHONPATH: "",
  PYTHONHOME: "",
};
function pythonProbe(executable, cwd) {
  return JSON.parse(
    execFileSync(
      executable,
      [
        "-I",
        "-B",
        "-c",
        "import sys,json,platform,importlib.util; print(json.dumps({'version':platform.python_version(),'architecture':{'arm64':'arm64','aarch64':'arm64','x86_64':'x64'}.get(platform.machine(),platform.machine()),'platform':sys.platform,'executable':sys.executable,'baseExecutable':sys._base_executable,'prefix':sys.prefix,'basePrefix':sys.base_prefix,'paths':sys.path,'uvicorn':importlib.util.find_spec('uvicorn') is not None,'hermesOrigin':importlib.util.find_spec('hermes_cli').origin}))",
      ],
      { cwd, env: cleanEnv, encoding: "utf8", timeout: 10000, maxBuffer: 65536 },
    ),
  );
}
function collect(root) {
  const rows = [];
  const walk = (d, p) => {
    for (const n of fs.readdirSync(d).sort()) {
      if (excluded(n)) continue;
      const f = path.join(d, n),
        rel = p ? p + "/" + n : n,
        s = fs.lstatSync(f);
      demand((s.mode & 2) === 0 || s.isSymbolicLink(), "HERMES_INPUT_WORLD_WRITABLE");
      if (s.isDirectory()) {
        rows.push({ path: rel, kind: "directory" });
        walk(f, rel);
      } else if (s.isSymbolicLink()) {
        const real = fs.realpathSync(f);
        demand(inside(root, real), "HERMES_DEPENDENCY_LINK_ESCAPE");
        rows.push({
          path: rel,
          kind: "link",
          target: path.relative(root, real).split(path.sep).join("/"),
        });
      } else {
        demand(s.isFile() && s.nlink >= 1, "HERMES_INPUT_SPECIAL_FILE");
        rows.push({
          path: rel,
          kind: "file",
          executable: !!(s.mode & 73),
          size: s.size,
          sha256: hashFile(f),
        });
      }
    }
  };
  walk(root, "");
  return {
    records: rows,
    sha256: sha(JSON.stringify(rows)),
    bytes: rows.reduce((n, x) => n + (x.size || 0), 0),
  };
}
function copyRecords(source, target, inventory) {
  fs.mkdirSync(target, { mode: 0o700 });
  for (const x of inventory.records) {
    const dest = path.join(target, x.path);
    if (x.kind === "directory") fs.mkdirSync(dest, { mode: 0o700 });
    else if (x.kind === "link")
      fs.symlinkSync(path.relative(path.dirname(dest), path.join(target, x.target)), dest);
    else {
      demand(hashFile(path.join(source, x.path)) === x.sha256, "HERMES_SOURCE_CHANGED");
      fs.copyFileSync(path.join(source, x.path), dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, x.executable ? 0o700 : 0o600);
      demand(hashFile(dest) === x.sha256, "HERMES_COPY_CHANGED");
    }
  }
}
function parseMach(file) {
  const text = execFileSync("/usr/bin/otool", ["-l", file], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: 5000,
  });
  const b = text.split(/Load command \d+\n/).slice(1);
  return {
    deps: b
      .filter((x) => /cmd LC_(?:LOAD|LOAD_WEAK|REEXPORT|LAZY_LOAD)_DYLIB\n/.test(x))
      .map((x) => x.match(/name (.*?) \(offset/)[1]),
    rpaths: b.filter((x) => /cmd LC_RPATH\n/.test(x)).map((x) => x.match(/path (.*?) \(offset/)[1]),
  };
}
function nativeFiles(root) {
  const out = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n),
        s = fs.lstatSync(f);
      if (s.isDirectory()) walk(f);
      else if (s.isFile() && s.size >= 4) {
        const fd = fs.openSync(f, "r"),
          b = Buffer.alloc(4);
        fs.readSync(fd, b, 0, 4, 0);
        fs.closeSync(fd);
        if (
          ["cffaedfe", "cefaedfe", "cafebabe", "bebafeca", "feedfacf", "feedface"].includes(
            b.toString("hex"),
          )
        )
          out.push(f);
      }
    }
  };
  walk(root);
  return out.sort();
}
function auditNative(root, executable) {
  const rows = [];
  for (const f of nativeFiles(root)) {
    const m = parseMach(f),
      expand = (x) =>
        x
          .replace(/^@loader_path/, path.dirname(f))
          .replace(/^@executable_path/, path.dirname(fs.realpathSync(executable)));
    const system = (x) => x.startsWith("/usr/lib/") || x.startsWith("/System/Library/");
    for (const rp of m.rpaths) {
      const p = expand(rp);
      demand(
        !path.isAbsolute(p) || inside(root, path.resolve(p)) || system(p),
        "HERMES_NATIVE_RPATH_ESCAPE",
      );
    }
    for (const d of m.deps) {
      if (system(d)) continue;
      const candidates = d.startsWith("@rpath/")
        ? m.rpaths.map((rp) => path.resolve(expand(rp), d.slice(7)))
        : [path.resolve(expand(d))];
      demand(
        candidates.some((p) => fs.existsSync(p) && inside(root, fs.realpathSync(p))),
        "HERMES_NATIVE_DEPENDENCY_ESCAPE",
      );
    }
    rows.push({
      path: path.relative(root, f).split(path.sep).join("/"),
      sha256: hashFile(f),
      deps: m.deps,
      rpaths: m.rpaths,
    });
  }
  return rows;
}
function assertClosure(root, probe) {
  root = fs.realpathSync(root);
  const owned = (p) =>
    typeof p === "string" &&
    inside(root, path.resolve(p)) &&
    (!fs.existsSync(p) || inside(root, fs.realpathSync(p)));
  demand(
    inside(root, fs.realpathSync(probe.executable)) &&
      inside(root, fs.realpathSync(probe.prefix)) &&
      inside(root, fs.realpathSync(probe.basePrefix)) &&
      probe.paths.filter(Boolean).every(owned) &&
      owned(probe.hermesOrigin) &&
      probe.version === "3.11.15" &&
      probe.architecture === "arm64" &&
      probe.platform === "darwin" &&
      probe.uvicorn,
    "HERMES_RUNTIME_NOT_SELF_CONTAINED",
  );
}
async function archive(source, output) {
  await new Promise((resolve, reject) => {
    const a = spawn("git", ["archive", "--format=tar", selection.MANIFEST.sourceCommit], {
        cwd: source,
        stdio: ["ignore", "pipe", "pipe"],
      }),
      b = spawn("tar", ["-x", "-C", output], { stdio: ["pipe", "ignore", "pipe"] });
    a.stdout.pipe(b.stdin);
    a.stderr.resume();
    b.stderr.resume();
    let ac,
      bc,
      done = false;
    const finish = () => {
      if (done || ac === undefined || bc === undefined) return;
      done = true;
      ac === 0 && bc === 0 ? resolve() : reject(Error("HERMES_ARCHIVE_FAILED"));
    };
    const fail = () => {
      if (done) return;
      done = true;
      a.kill();
      b.kill();
      reject(Error("HERMES_ARCHIVE_FAILED"));
    };
    a.on("error", fail);
    b.on("error", fail);
    b.stdin.on("error", fail);
    a.on("close", (c) => {
      ac = c;
      finish();
    });
    b.on("close", (c) => {
      bc = c;
      finish();
    });
  });
}
function notices(root) {
  const site = path.join(root, "venv/lib/python3.11/site-packages"),
    rows = [];
  for (const n of fs.readdirSync(site).sort()) {
    if (!n.endsWith(".dist-info")) continue;
    const dir = path.join(site, n),
      meta = path.join(dir, "METADATA");
    if (!fs.existsSync(meta)) continue;
    const t = fs.readFileSync(meta, "utf8"),
      licenseFiles = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d)) {
        const f = path.join(d, e),
          s = fs.lstatSync(f);
        if (s.isDirectory()) walk(f);
        else if (s.isFile() && /license|notice|copying/i.test(e))
          licenseFiles.push({
            path: path.relative(root, f).split(path.sep).join("/"),
            sha256: hashFile(f),
          });
      }
    };
    walk(dir);
    rows.push({
      name: t.match(/^Name: (.+)$/m)?.[1] || n,
      version: t.match(/^Version: (.+)$/m)?.[1] || null,
      declaredLicense: t.match(/^License(?:-Expression)?: (.+)$/m)?.[1] || null,
      metadataSha256: hashFile(meta),
      licenseFiles,
    });
  }
  return {
    version: 1,
    scope: "Installed dependency metadata; retains notices but does not approve redistribution",
    distributions: rows,
  };
}
async function materializeInput({ source = DEFAULT_SOURCE, output }) {
  selection.verifyArchivedRevision(source);
  demand(
    hashFile(path.join(selection.PAYLOAD, "manifest.json")) === SELECTION_SHA,
    "HERMES_SELECTION_PAYLOAD_CHANGED",
  );
  source = fs.realpathSync(source);
  demand(
    typeof output === "string" && path.isAbsolute(output) && !fs.existsSync(output),
    "HERMES_NEW_OUTPUT_REQUIRED",
  );
  const parent = fs.realpathSync(path.dirname(output));
  demand(
    inside("/private/tmp", parent) && fs.realpathSync("/private/tmp") === "/private/tmp",
    "HERMES_OUTPUT_OUTSIDE_TEMP",
  );
  const initial = pythonProbe(path.join(source, "venv/bin/python"), source),
    base = fs.realpathSync(initial.basePrefix);
  demand(inside(source, base), "HERMES_BASE_OUTSIDE_SOURCE");
  const deps = collect(path.join(source, "venv")),
    py = collect(base),
    web = collect(path.join(source, "hermes_cli/web_dist"));
  const tracked = execFileSync("git", ["ls-tree", "-r", "-l", selection.MANIFEST.sourceCommit], {
    cwd: source,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  })
    .split("\n")
    .reduce((n, l) => n + (Number(l.match(/^\d+ blob [a-f0-9]+\s+(\d+)\t/)?.[1]) || 0), 0);
  const expected = fs.existsSync(POLICY) ? JSON.parse(fs.readFileSync(POLICY, "utf8")) : null;
  if (expected) {
    const n = expected.provenance.inputNormalization;
    demand(
      n.sourceDependencyTreeSha256 === deps.sha256 &&
        n.sourcePythonTreeSha256 === py.sha256 &&
        n.webDistTreeSha256 === web.sha256,
      "HERMES_ORIGINAL_CLOSURE_UNPINNED",
    );
  }
  const estimated = tracked + deps.bytes + py.bytes + web.bytes;
  const disk = fs.statfsSync(parent);
  demand(
    Number(disk.bavail) * Number(disk.bsize) >= 2 * 1024 ** 3 + 2 * estimated,
    "HERMES_DISK_PREFLIGHT_FAILED",
  );
  fs.mkdirSync(output, { mode: 0o700 });
  try {
    await archive(source, output);
    demand(!fs.existsSync(path.join(output, ".venv")), "HERMES_ARCHIVE_OLD_VENV");
    copyRecords(path.join(source, "venv"), path.join(output, "venv"), deps);
    copyRecords(base, path.join(output, "python"), py);
    const wd = path.join(output, "hermes_cli/web_dist");
    if (fs.existsSync(wd)) fs.rmSync(wd, { recursive: true });
    copyRecords(path.join(source, "hermes_cli/web_dist"), wd, web);
    const cfg = path.join(output, "venv/pyvenv.cfg"),
      cfgBefore = hashFile(cfg);
    fs.writeFileSync(
      cfg,
      "implementation = CPython\nversion_info = 3.11\ninclude-system-site-packages = false\nrelocatable = true\n",
    );
    const exe = path.join(output, "venv/bin/python");
    fs.unlinkSync(exe);
    fs.symlinkSync("../../python/bin/python3.11", exe);
    const finder = path.join(
        output,
        "venv/lib/python3.11/site-packages/__editable___hermes_agent_0_21_4_finder.py",
      ),
      finderBefore = hashFile(finder);
    let text = fs.readFileSync(finder, "utf8");
    demand(
      text.includes(source + "/") &&
        text.includes(
          "PATH_PLACEHOLDER = '__editable__.hermes_agent-0.21.4.finder' + \".__path_hook__\"",
        ),
      "HERMES_EDITABLE_ANCHOR_MISMATCH",
    );
    text = text
      .replace(
        /MAPPING: dict\[str, str\] = (.+)\n/,
        (_, literal) =>
          "_ROOT = Path(__file__).resolve().parents[4]\nMAPPING: dict[str, str] = {key: str(_ROOT / value.removeprefix(" +
          JSON.stringify(source + "/") +
          ")) for key, value in " +
          literal +
          ".items()}\n",
      )
      .replace(
        /NAMESPACES: dict\[str, list\[str\]\] = (.+)\n/,
        (_, literal) =>
          "NAMESPACES: dict[str, list[str]] = {key: [str(_ROOT / value.removeprefix(" +
          JSON.stringify(source + "/") +
          ")) for value in values] for key, values in " +
          literal +
          ".items()}\n",
      );
    // No original installation path remains in executable finder code or constants.
    text = text.split(source + "/").join("");
    text = text.replace('value.removeprefix("")', "value");
    text = text.replace(
      "PATH_PLACEHOLDER = '__editable__.hermes_agent-0.21.4.finder' + \".__path_hook__\"",
      "PATH_PLACEHOLDER = str(_ROOT / '.hermes-editable-finder')",
    );
    demand(!text.includes(source), "HERMES_EDITABLE_PATH_REMAINS");
    fs.writeFileSync(finder, text);
    const jpeg = path.join(
        output,
        "venv/lib/python3.11/site-packages/PIL/.dylibs/libjpeg.62.4.0.dylib",
      ),
      jpegBefore = hashFile(jpeg),
      foreign = "/Users/runner/work/Pillow/Pillow/build/deps/darwin/lib";
    demand(parseMach(jpeg).rpaths.join("\n") === foreign, "HERMES_NATIVE_NORMALIZATION_ANCHOR");
    execFileSync("/usr/bin/install_name_tool", ["-delete_rpath", foreign, jpeg], {
      stdio: "ignore",
    });
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", jpeg], {
      stdio: "ignore",
    });
    const note = notices(output);
    fs.writeFileSync(
      path.join(output, "hermes-managed-dependency-notices.json"),
      JSON.stringify(note, null, 2) + "\n",
    );
    const normalization = {
      version: 1,
      sourceCommit: selection.MANIFEST.sourceCommit,
      selectionPayloadManifestSha256: SELECTION_SHA,
      exclude: ["old .venv (not archived)", "__pycache__", "*.pyc", "*.pyo", ".lock", ".DS_Store"],
      sourceDependencyTreeSha256: deps.sha256,
      sourcePythonTreeSha256: py.sha256,
      webDistTreeSha256: web.sha256,
      normalized: [
        { path: "venv/pyvenv.cfg", before: cfgBefore, after: hashFile(cfg) },
        { path: path.relative(output, finder), before: finderBefore, after: hashFile(finder) },
        { path: path.relative(output, jpeg), before: jpegBefore, after: hashFile(jpeg) },
        { path: "venv/bin/python", target: "../../python/bin/python3.11" },
      ],
      nativeFiles: auditNative(output, exe).length,
      distributions: note.distributions.length,
    };
    fs.writeFileSync(
      path.join(output, "hermes-managed-input-provenance.json"),
      JSON.stringify(normalization, null, 2) + "\n",
    );
    const probe = pythonProbe(exe, output);
    assertClosure(output, probe);
    const tree = snapshotRuntimeTree(output);
    if (expected)
      demand(
        tree.sha256 === expected.hosts.hermes.inputTreeSha256,
        "HERMES_NORMALIZED_INPUT_UNPINNED",
      );
    demand(
      collect(path.join(source, "venv")).sha256 === deps.sha256 &&
        collect(base).sha256 === py.sha256 &&
        collect(path.join(source, "hermes_cli/web_dist")).sha256 === web.sha256,
      "HERMES_SOURCE_CHANGED",
    );
    return {
      output,
      tree,
      dependency: snapshotRuntimeTree(path.join(output, "venv"), { containmentRoot: output }),
      probe,
      normalization,
    };
  } catch (e) {
    fs.rmSync(output, { recursive: true, force: true });
    throw e;
  }
}
function patchChanges(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(PAYLOAD, "manifest.json")));
  return manifest.files.map((x) => {
    const p = path.join(root, x.path);
    demand(
      x.originalSha256 === null ? !fs.existsSync(p) : hashFile(p) === x.originalSha256,
      "HERMES_MANAGED_PATCH_INPUT_MISMATCH",
    );
    const b = fs.readFileSync(path.join(PAYLOAD, "patched", x.path));
    demand(sha(b) === x.patchedSha256, "HERMES_MANAGED_PATCH_PAYLOAD_MISMATCH");
    return { path: x.path, bytes: b };
  });
}
function applyManaged(root) {
  for (const c of patchChanges(root)) {
    const f = path.join(root, c.path);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, c.bytes);
  }
}
function freezePolicy(input) {
  demand(
    path.isAbsolute(input) && inside("/private/tmp", fs.realpathSync(input)),
    "HERMES_PIN_INPUT_OUTSIDE_TEMP",
  );
  const tree = snapshotRuntimeTree(input),
    changes = patchChanges(input),
    m = JSON.parse(fs.readFileSync(path.join(PAYLOAD, "manifest.json"))),
    probe = pythonProbe(path.join(input, "venv/bin/python"), input);
  assertClosure(input, probe);
  const n = JSON.parse(fs.readFileSync(path.join(input, "hermes-managed-input-provenance.json")));
  if (fs.existsSync(POLICY)) {
    const previous = JSON.parse(fs.readFileSync(POLICY));
    demand(previous.hosts.hermes.inputTreeSha256 === tree.sha256, "HERMES_PIN_INPUT_CHANGED");
  }
  const pin = {
    version: 1,
    backendId: "hermes",
    hostVersion: m.sourceCommit,
    inputTreeSha256: tree.sha256,
    outputTreeSha256: patchedTreeDigest(tree, changes),
    dependencyTreeSha256: snapshotRuntimeTree(path.join(input, "venv"), { containmentRoot: input })
      .sha256,
    payloadTreeSha256: snapshotRuntimeTree(PAYLOAD).sha256,
    payloadManifestSha256: hashFile(path.join(PAYLOAD, "manifest.json")),
    identityFile: "pyproject.toml",
    identityFileSha256: hashFile(path.join(input, "pyproject.toml")),
    dependencyPath: "venv",
    entryRelative: "hermes_cli/main.py",
    payloadRelative: "hermes/managed-v4",
    manifestFile: "manifest.json",
    licenseFiles: m.licenseFiles,
    interpreter: {
      version: probe.version,
      architecture: probe.architecture,
      platform: probe.platform,
      sha256: hashFile(fs.realpathSync(path.join(input, "venv/bin/python"))),
    },
  };
  const policy = {
    version: 1,
    hosts: { hermes: pin },
    provenance: {
      scope:
        "Fixed original Hermes commit plus exact observed macOS arm64 Python and installed dependency closure, normalized only in new private copies; not an official rebuilt wheel/installer or redistribution approval",
      inputNormalization: n,
      dependencyNoticesSha256: hashFile(path.join(input, "hermes-managed-dependency-notices.json")),
      requiresActualColdStartAndSupervisorProof: true,
    },
  };
  fs.writeFileSync(POLICY, JSON.stringify(policy, null, 2) + "\n");
  return policy;
}

module.exports = {
  freezePolicy,
  DEFAULT_SOURCE,
  PAYLOAD,
  POLICY,
  materializeInput,
  pythonProbe,
  assertClosure,
  auditNative,
  patchChanges,
  applyManaged,
  collect,
  notices,
};
if (require.main === module) {
  const a = process.argv.slice(2);
  if (a.length !== 2 || a[0] !== "--output")
    throw Error(
      "Usage: node scripts/hermes-managed-runtime-patch.cjs --output NEW_PRIVATE_TMP_PATH",
    );
  materializeInput({ output: a[1] }).then(
    (r) =>
      console.log(
        JSON.stringify({
          ok: true,
          output: r.output,
          inputTreeSha256: r.tree.sha256,
          bytes: r.tree.bytes,
          files: r.tree.files,
          nativeFiles: r.normalization.nativeFiles,
          distributions: r.normalization.distributions,
          selfContained: true,
        }),
      ),
    (e) => {
      console.error(e.code || e.message);
      process.exitCode = 1;
    },
  );
}
