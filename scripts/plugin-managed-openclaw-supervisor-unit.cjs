"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createManagedOpenClawHostSupervisor } = require("../app/managed-openclaw-host-supervisor");
const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sg-managed-supervisor-unit-"));
fs.chmodSync(root, 0o700);
const production = path.resolve(__dirname, "../resources/external-plugin-adapters");
const cases = [];
const makeState = (name) => {
  const value = path.join(root, name);
  fs.mkdirSync(value, { mode: 0o700 });
  return value;
};
async function main() {
  try {
    assert.throws(
      () =>
        createManagedOpenClawHostSupervisor({
          stateDir: "relative",
          adapterResourcesRoot: production,
          serviceUserDataRoot: root,
        }),
      (e) => e.code === "MANAGED_HOST_OPTIONS_REQUIRED",
    );
    const actual = makeState("actual");
    const link = path.join(root, "link");
    fs.symlinkSync(actual, link);
    assert.throws(
      () =>
        createManagedOpenClawHostSupervisor({
          stateDir: link,
          adapterResourcesRoot: production,
          serviceUserDataRoot: root,
        }),
      (e) => e.code === "MANAGED_HOST_PRIVATE_PATH_UNSAFE",
    );
    assert.deepEqual(fs.readdirSync(actual), []);
    cases.push("noncanonical or relative App state cannot create or adopt host data");
    const populated = makeState("populated");
    const data = path.join(populated, "external-plugin-host-data/openclaw/v1");
    fs.mkdirSync(data, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(data, "user-data"), "preserve", { mode: 0o600 });
    assert.throws(
      () =>
        createManagedOpenClawHostSupervisor({
          stateDir: populated,
          adapterResourcesRoot: production,
          serviceUserDataRoot: root,
        }),
      (e) => e.code === "MANAGED_HOST_UNKNOWN_DATA_OWNER",
    );
    assert.equal(fs.readFileSync(path.join(data, "user-data"), "utf8"), "preserve");
    assert.equal(fs.existsSync(path.join(data, "owner-root.json")), false);
    cases.push("existing populated unmarked data is preserved and refused");
    const resources = path.join(root, "resources");
    fs.mkdirSync(path.join(resources, "openclaw"), { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(path.join(production, "openclaw")))
      fs.copyFileSync(
        path.join(production, "openclaw", name),
        path.join(resources, "openclaw", name),
      );
    fs.writeFileSync(path.join(resources, "openclaw", "extra.js"), "unexpected");
    assert.throws(
      () =>
        createManagedOpenClawHostSupervisor({
          stateDir: makeState("extra"),
          adapterResourcesRoot: resources,
          serviceUserDataRoot: root,
        }),
      (e) => e.code === "MANAGED_HOST_ADAPTER_RESOURCE_INVALID",
    );
    fs.unlinkSync(path.join(resources, "openclaw", "extra.js"));
    fs.unlinkSync(path.join(resources, "openclaw", "transport.mjs"));
    fs.symlinkSync(
      path.join(production, "openclaw", "transport.mjs"),
      path.join(resources, "openclaw", "transport.mjs"),
    );
    assert.throws(
      () =>
        createManagedOpenClawHostSupervisor({
          stateDir: makeState("adapter-link"),
          adapterResourcesRoot: resources,
          serviceUserDataRoot: root,
        }),
      (e) => e.code === "MANAGED_HOST_ADAPTER_RESOURCE_INVALID",
    );
    cases.push(
      "adapter whitelist and regular packaged files exclude extra payloads and escaped symlinks",
    );
    const supervisor = createManagedOpenClawHostSupervisor({
      stateDir: makeState("unknown"),
      adapterResourcesRoot: production,
      serviceUserDataRoot: root,
    });
    assert.equal(supervisor.getEndpoint(), null);
    assert.equal(supervisor.getExecution(), null);
    const fence = path.join(supervisor.getStatus().dataRoot, "writer.fence");
    fs.writeFileSync(fence, JSON.stringify({ pid: process.pid, ready: true }), { mode: 0o600 });
    assert.equal(supervisor.getStatus().ownership, "unknown");
    assert.equal(supervisor.getStatus().state, "unknown_writer");
    await assert.rejects(
      supervisor.stopOwned({ operationId: "stop-unknown" }),
      (e) => e.code === "MANAGED_HOST_WRITER_OWNER_UNKNOWN",
    );
    await assert.rejects(
      supervisor.request("chat.send", {}),
      (e) => e.code === "MANAGED_HOST_ENDPOINT_UNVERIFIED",
    );
    assert.equal(process.kill(process.pid, 0), true);
    assert.ok(fs.existsSync(fence));
    cases.push(
      "persisted ready JSON and unknown fence cannot authorize endpoint, model send, process adoption or termination",
    );
    const fresh = createManagedOpenClawHostSupervisor({
      stateDir: makeState("fresh"),
      adapterResourcesRoot: production,
      serviceUserDataRoot: root,
    });
    const before = fs.readdirSync(fresh.getStatus().dataRoot).sort();
    await assert.rejects(
      fresh.controller.startPaused({
        operationId: "forged",
        nonce: "0".repeat(64),
        deadlineAt: Date.now() - 1,
      }),
      (e) => e.code === "MANAGED_HOST_DEADLINE_EXPIRED",
    );
    assert.deepEqual(fs.readdirSync(fresh.getStatus().dataRoot).sort(), before);
    assert.equal(fresh.getStatus().ownership, "absent");
    await fresh.stopOwned({ operationId: "absent-noop" });
    cases.push("expired actual start guard has zero side effects and absent stop is a no-op");
    process.stdout.write(
      JSON.stringify({
        status: "PASS",
        groups: cases.length,
        cases,
        hostStarts: 0,
        globalWrites: 0,
      }) + "\n",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch((error) => {
  process.stderr.write(error.stack + "\n");
  process.exitCode = 1;
});
