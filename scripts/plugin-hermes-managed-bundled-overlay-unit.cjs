"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const repo = path.resolve(__dirname, "..");
const build = require("../app/managed-hermes-host-supervisor")._protocol.managedBundledPlugins;
const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sgh-hermes-bundled-unit-"));
fs.chmodSync(root, 0o700);
const cases = [];
const mutable = (dir) => {
  if (!fs.existsSync(dir)) return;
  const st = fs.lstatSync(dir);
  if (st.isDirectory() && !st.isSymbolicLink()) {
    fs.chmodSync(dir, 0o700);
    for (const name of fs.readdirSync(dir)) mutable(path.join(dir, name));
  }
};
function source(name) {
  const r = path.join(root, name);
  fs.mkdirSync(r, { mode: 0o700 });
  const plugins = path.join(r, "plugins");
  fs.mkdirSync(plugins, { mode: 0o700 });
  for (const entry of ["web", "memory", "platforms", "model-providers"]) {
    const dir = path.join(plugins, entry);
    fs.mkdirSync(dir, { mode: 0o500 });
  }
  fs.writeFileSync(path.join(plugins, "__init__.py"), "# sealed builtin package\n", {
    mode: 0o400,
  });
  fs.chmodSync(plugins, 0o500);
  return r;
}
function data(name) {
  const r = path.join(root, name);
  fs.mkdirSync(r, { mode: 0o700 });
  fs.mkdirSync(path.join(r, "plugins"), { mode: 0o700 });
  const adapter = path.join(r, "plugins", "shoggoth_shared_capabilities");
  fs.mkdirSync(adapter, { mode: 0o700 });
  for (const name of ["__init__.py", "plugin.yaml", "transport.py"])
    fs.writeFileSync(path.join(adapter, name), "# fixed " + name + "\n", { mode: 0o400 });
  fs.chmodSync(adapter, 0o500);
  return { r, adapter };
}
try {
  const runtime = source("runtime"),
    d = data("data");
  const bundled = build(d.r, runtime, d.adapter);
  assert.deepEqual(fs.readdirSync(bundled).sort(), [
    "__init__.py",
    "memory",
    "model-providers",
    "platforms",
    "shoggoth_shared_capabilities",
    "web",
  ]);
  for (const name of fs.readdirSync(bundled)) {
    const expected =
      name === "shoggoth_shared_capabilities" ? d.adapter : path.join(runtime, "plugins", name);
    assert.equal(fs.readlinkSync(path.join(bundled, name)), expected);
    assert.equal(fs.realpathSync(path.join(bundled, name)), expected);
  }
  assert.equal(fs.lstatSync(bundled).mode & 0o777, 0o500);
  assert.equal(build(d.r, runtime, d.adapter), bundled);
  cases.push(
    "all original sealed builtin entries and exact adapter preserved by immutable owner-private overlay; restart exact links unchanged",
  );
  const originalLinks = fs
    .readdirSync(bundled)
    .map((name) => [name, fs.readlinkSync(path.join(bundled, name))]);
  const next = source("runtime-next");
  fs.chmodSync(path.join(next, "plugins"), 0o700);
  fs.mkdirSync(path.join(next, "plugins", "new-builtin"), { mode: 0o500 });
  fs.chmodSync(path.join(next, "plugins"), 0o500);
  const nextBundled = build(d.r, next, d.adapter);
  assert.notEqual(nextBundled, bundled);
  assert.equal(path.dirname(nextBundled), path.dirname(bundled));
  assert.ok(fs.readdirSync(nextBundled).includes("new-builtin"));
  assert.equal(fs.lstatSync(nextBundled).mode & 0o777, 0o500);
  assert.equal(fs.lstatSync(bundled).mode & 0o777, 0o500);
  assert.deepEqual(
    fs.readdirSync(bundled).map((name) => [name, fs.readlinkSync(path.join(bundled, name))]),
    originalLinks,
  );
  assert.equal(build(d.r, runtime, d.adapter), bundled);
  cases.push(
    "new candidate with added builtin gets distinct immutable generation; prior overlay bytes/links/mode and rollback identity remain unchanged",
  );
  fs.chmodSync(bundled, 0o700);
  fs.symlinkSync(root, path.join(bundled, "foreign"));
  assert.throws(() => build(d.r, runtime, d.adapter), { code: "MANAGED_HERMES_BUNDLED_CHANGED" });
  fs.unlinkSync(path.join(bundled, "foreign"));
  cases.push("unexpected overlay entry fails instead of adopting it");
  fs.unlinkSync(path.join(bundled, "web"));
  fs.symlinkSync(root, path.join(bundled, "web"));
  assert.throws(() => build(d.r, runtime, d.adapter), { code: "MANAGED_HERMES_BUNDLED_CHANGED" });
  cases.push("changed symbolic target fails before spawn");
  const foreign = source("foreign-runtime"),
    d2 = data("data2");
  fs.chmodSync(path.join(foreign, "plugins"), 0o700);
  fs.symlinkSync(root, path.join(foreign, "plugins", "escape"));
  fs.chmodSync(path.join(foreign, "plugins"), 0o500);
  assert.throws(() => build(d2.r, foreign, d2.adapter), {
    code: "MANAGED_HERMES_BUNDLED_SOURCE_UNSAFE",
  });
  cases.push("source symbolic entry outside sealed anchor is rejected");
  const collision = source("collision-runtime"),
    d3 = data("data3");
  fs.chmodSync(path.join(collision, "plugins"), 0o700);
  fs.mkdirSync(path.join(collision, "plugins", "shoggoth_shared_capabilities"), { mode: 0o500 });
  fs.chmodSync(path.join(collision, "plugins"), 0o500);
  assert.throws(() => build(d3.r, collision, d3.adapter), {
    code: "MANAGED_HERMES_BUNDLED_SOURCE_COLLISION",
  });
  cases.push("builtin same-id collision is never silently replaced");
  const write = source("write-runtime"),
    d4 = data("data4");
  fs.chmodSync(path.join(write, "plugins", "__init__.py"), 0o600);
  assert.throws(() => build(d4.r, write, d4.adapter), {
    code: "MANAGED_HERMES_BUNDLED_SOURCE_UNSAFE",
  });
  cases.push("mutable builtin source rejected");
  const d5 = data("data5");
  fs.chmodSync(d5.adapter, 0o700);
  fs.writeFileSync(path.join(d5.adapter, "foreign.py"), "# unexpected\n", { mode: 0o400 });
  fs.chmodSync(d5.adapter, 0o500);
  assert.throws(() => build(d5.r, runtime, d5.adapter), { code: "MANAGED_HERMES_ADAPTER_CHANGED" });
  cases.push("adapter whitelist stays exact and does not accept additional infrastructure files");
  console.log(
    JSON.stringify({
      status: "PASS",
      groups: cases.length,
      cases,
      hostStarts: 0,
      modelRequests: 0,
      remoteRequests: 0,
      productionSourceChanges: 0,
    }),
  );
} finally {
  mutable(root);
  fs.rmSync(root, { recursive: true, force: true });
}
