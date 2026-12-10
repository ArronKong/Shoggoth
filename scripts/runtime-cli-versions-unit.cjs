"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRuntimeCliVersions } = require("../app/agent-service/runtime-cli-versions");
const { resolveInstallation } = require("../app/agent-service/runtime-cli-installation");
const protocol = require("../app/agent-service/runtime-cli-version-protocol");
const { RuntimeAccountAdmission } = require("../app/agent-service/runtime-account-admission");
const {
  DEFAULT_RUNTIME_ACCOUNTS,
  NATIVE_CODEX_RUNTIME_ACCOUNT_ID: accountId,
} = require("../app/agent-service/runtime-account");

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shg-versions-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, "bin"),
    pkg = path.join(home, "lib/node_modules/@openai/codex");
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(bin);
  const entry = path.join(pkg, "codex"),
    manager = path.join(bin, "npm");
  fs.writeFileSync(entry, "fixture CLI", { mode: 0o755 });
  fs.writeFileSync(manager, "fixture package manager", { mode: 0o755 });
  fs.symlinkSync(entry, path.join(bin, "codex"));
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "@openai/codex", bin: { codex: "codex" } }),
  );
  const values = { current: "1.2.0-rc.2", latest: "1.2.0", fetches: 0, updates: 0 };
  const calls = [];
  const admission = new RuntimeAccountAdmission({
    runtimeAccountLookup: (id) => DEFAULT_RUNTIME_ACCOUNTS.find((a) => a.id === id),
  });
  const service = createRuntimeCliVersions({
    homedir: home,
    parentEnv: { PATH: bin },
    admission,
    async fetch(url) {
      assert.equal(url, "https://registry.npmjs.org/@openai%2fcodex/latest");
      values.fetches++;
      if (values.offline) throw Error("offline");
      return Response.json({ version: values.latest });
    },
    async run(file, args, options) {
      calls.push({ file, args });
      if (args[0] === "--version") return "codex-cli " + values.current;
      assert.equal(file, manager);
      assert.deepEqual(args, [
        "install",
        "--global",
        "--prefix",
        home,
        "@openai/codex@" + values.latest,
      ]);
      assert.equal(options.env.PATH.split(":")[0], bin);
      values.updates++;
      await values.wait;
      if (values.failInstall) throw values.failInstall();
      if (values.reject) throw Error("private installer failure");
      if (!values.noChange) values.current = values.latest;
      return "";
    },
  });
  return {
    home,
    bin,
    pkg,
    entry,
    values,
    calls,
    service,
    admission,
    read: (check = "latest") => service.handle(protocol.READ, { runtime: "codex", check }),
    update: (offer) => service.handle(protocol.UPDATE, { runtime: "codex", offer }),
  };
}

test("an update preserves npm prefix, uses the displayed target and verifies the new CLI banner", async (t) => {
  const f = fixture(t);
  const retryAt = Date.now() + 60_000;
  f.admission.noteBackoff({ runtimeAccountId: accountId, retryAt });
  assert.equal((await f.read("installed")).current, "1.2.0-rc.2");
  assert.equal(f.values.fetches, 0);
  const row = await f.read();
  assert.equal(row.state, "available");
  assert.equal(JSON.stringify(row).includes(f.home), false);
  assert.equal((await f.read()).offer, row.offer);
  assert.equal(f.values.fetches, 1);
  const finished = await f.update(row.offer);
  assert.equal(finished.state, "current");
  assert.equal(finished.current, "1.2.0");
  assert.equal(f.calls.at(-1).args[0], "--version");
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_CHANGED" });
  assert.equal(f.values.updates, 1);
  assert.equal(f.admission.read(accountId).backoffUntil, retryAt);
});

test("offline checks keep the installed version and retry recovers without a downgrade", async (t) => {
  const f = fixture(t);
  f.values.offline = true;
  assert.deepEqual(await f.read(), {
    current: "1.2.0-rc.2",
    latest: null,
    source: "npm",
    state: "check-failed",
    offer: null,
  });
  await f.read();
  assert.equal(f.values.fetches, 1);
  f.values.latest = "1.2.0-rc.1";
  f.values.offline = false;
  assert.equal((await f.read("refresh")).state, "ahead");
  assert.equal(f.values.updates, 0);
});

test("an active account and a changed executable both invalidate an update", async (t) => {
  const f = fixture(t),
    row = await f.read();
  f.admission.admit({ runtimeAccountId: accountId, runId: "active" });
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_BUSY" });
  f.admission.release({ runtimeAccountId: accountId, runId: "active" });
  fs.appendFileSync(f.entry, "\nchanged");
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_CHANGED" });
  assert.equal(f.values.updates, 0);
});

test("a release published after the offer requires a fresh click on the new target", async (t) => {
  const f = fixture(t),
    row = await f.read();
  f.values.latest = "1.3.0";
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_CHANGED" });
  assert.equal(f.values.updates, 0);
  const latest = await f.read();
  assert.equal(latest.latest, "1.3.0");
  assert.equal((await f.update(latest.offer)).current, latest.latest);
});

test("concurrent updates share one installation and new runs wait until verification", async (t) => {
  const f = fixture(t),
    row = await f.read(),
    gate = Promise.withResolvers();
  f.values.wait = gate.promise;
  const pending = f.update(row.offer);
  while (!f.values.updates) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.read()).state, "updating");
  assert.ok(f.service.isChanging(accountId));
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_BUSY" });
  assert.equal(
    f.admission.admit({ runtimeAccountId: accountId, runId: "next" }).disposition,
    "queued",
  );
  gate.resolve();
  await pending;
  assert.equal(
    f.admission.admit({ runtimeAccountId: accountId, runId: "next" }).disposition,
    "started",
  );
});

test("an unchanged binary and a failed installer both release the account and allow retry", async (t) => {
  const f = fixture(t),
    row = await f.read();
  f.values.noChange = true;
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_UNVERIFIED" });
  f.values.reject = true;
  await assert.rejects(f.update(row.offer), { code: "CLI_UPDATE_FAILED" });
  assert.equal(f.admission.read(accountId).mutationActive, false);
  f.values.reject = f.values.noChange = false;
  assert.equal((await f.update(row.offer)).state, "current");
});

test("quota failure restores a missing npm link and keeps independent replacement links", async (t) => {
  const f = fixture(t),
    link = path.join(f.bin, "codex"),
    alias = path.join(f.bin, "alias");
  fs.writeFileSync(
    path.join(f.pkg, "package.json"),
    JSON.stringify({ name: "@openai/codex", bin: { codex: "codex", alias: "codex" } }),
  );
  fs.symlinkSync(f.entry, alias);
  const unrelated = path.join(f.home, "other-cli");
  fs.writeFileSync(unrelated, "", { mode: 0o755 });
  const offer = (await f.read()).offer;
  f.values.failInstall = () => {
    fs.unlinkSync(link);
    fs.unlinkSync(alias);
    fs.symlinkSync(unrelated, alias);
    return Object.assign(new Error("private quota details"), { code: "EDQUOT" });
  };
  await assert.rejects(f.update(offer), { code: "STORAGE_FULL" });
  assert.equal(fs.realpathSync(link), f.entry);
  assert.equal(fs.realpathSync(alias), unrelated);
  assert.equal((await f.read()).offer, offer);
});

test("rollback leaves an independently replaced package and other retired directories intact", async (t) => {
  const f = fixture(t),
    parent = path.dirname(f.pkg),
    retired = path.join(parent, ".codex-old");
  const other = path.join(parent, ".codex-unrelated");
  fs.mkdirSync(other);
  const offer = (await f.read()).offer;
  f.values.failInstall = () => {
    fs.renameSync(f.pkg, retired);
    fs.mkdirSync(f.pkg);
    fs.writeFileSync(
      path.join(f.pkg, "package.json"),
      JSON.stringify({ name: "independent", version: "2.0.0" }),
    );
    return Error("installation failed");
  };
  await assert.rejects(f.update(offer), { code: "CLI_UPDATE_FAILED" });
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.pkg, "package.json"))).name, "independent");
  assert.ok(fs.existsSync(path.join(retired, "codex")));
  assert.ok(fs.statSync(other).isDirectory());
});

test("a custom command or a project-local npm package is version-only; unknown input never executes", async (t) => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.bin, "codex"));
  fs.writeFileSync(path.join(f.bin, "codex"), "local wrapper", { mode: 0o755 });
  assert.equal((await f.read()).state, "manual");
  assert.equal(f.values.fetches, 0);
  for (const runtime of ["shoggoth-internal-codex-default-v1", "ext-custom", "__proto__"]) {
    await assert.rejects(f.service.handle(protocol.READ, { runtime, check: "latest" }), {
      code: "INVALID_PARAMS",
    });
  }
  await assert.rejects(
    f.service.handle(protocol.UPDATE, { runtime: "codex", offer: "latest", path: f.entry }),
    { code: "INVALID_PARAMS" },
  );
  assert.equal(f.values.updates, 0);
});

test("Antigravity offers only the app-pinned signed ACP distribution, not the terminal agy", async (t) => {
  const f = fixture(t);
  let version = "1.4.3",
    installed = 0;
  const serverPath = (v) => path.join(f.home, "acp", v, "server");
  for (const v of ["1.4.3", "1.5.2"]) {
    fs.mkdirSync(path.dirname(serverPath(v)), { recursive: true });
    fs.writeFileSync(serverPath(v), "fixture", { mode: 0o755 });
  }
  const service = createRuntimeCliVersions({
    homedir: f.home,
    admission: f.admission,
    acp: {
      ANTIGRAVITY_ACP_SERVER_VERSION: "1.5.2",
      verifyAntigravityAcpServer: async () => ({ version, serverPath: serverPath(version) }),
      installAntigravityAcpServer: async () => {
        installed++;
        version = "1.5.2";
      },
    },
    fetch: assert.fail,
    run: assert.fail,
  });
  const read = await service.handle(protocol.READ, { runtime: "antigravity", check: "latest" });
  assert.equal(read.source, "acp");
  const done = await service.handle(protocol.UPDATE, { runtime: "antigravity", offer: read.offer });
  assert.equal(installed, 1);
  assert.equal(done.current, "1.5.2");
});

test("Homebrew retains its prefix and cask token, including the selected Claude channel", async (t) => {
  const f = fixture(t);
  const real = path.join(f.home, "Caskroom/claude-code@latest/2.0.0/claude");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, "fixture", { mode: 0o755 });
  fs.writeFileSync(path.join(f.bin, "brew"), "fixture", { mode: 0o755 });
  const selection = { binaryPath: real, candidatePath: real },
    ctx = { home: f.home, env: { PATH: f.bin } };
  assert.equal(await resolveInstallation("claude-code", selection, "2.0.0", ctx), null);
  fs.symlinkSync(real, path.join(f.bin, "claude"));
  const plan = await resolveInstallation("claude-code", selection, "2.0.0", ctx);
  assert.equal(plan.latest.token, "claude-code@latest");
  await plan.update("2.0.1", (file, args) => {
    assert.equal(file, path.join(f.bin, "brew"));
    assert.deepEqual(args, ["upgrade", "--cask", "claude-code@latest"]);
  });
});

for (const manager of ["pnpm", "bun"]) {
  test(manager + " upgrades only the package behind its active global entry", async (t) => {
    const f = fixture(t),
      base = path.join(f.home, manager),
      bin = path.join(base, "bin");
    const global = path.join(base, "global"),
      modules = path.join(global, "node_modules");
    const pkg = path.join(modules, "@openai/codex"),
      entry = path.join(pkg, "cli"),
      link = path.join(bin, "codex");
    fs.mkdirSync(pkg, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(pkg, "package.json"),
      JSON.stringify({ name: "@openai/codex", bin: { codex: "cli" } }),
    );
    fs.writeFileSync(entry, "fixture", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, manager), "fixture package manager", { mode: 0o755 });
    fs.symlinkSync(entry, link);
    const env = { PATH: bin, PNPM_HOME: bin, BUN_INSTALL: base, BUN_INSTALL_GLOBAL_DIR: global };
    const ctx = { home: f.home, env, run: (_, args) => (args[0] === "root" ? modules : bin) };
    const selection = { candidatePath: link, binaryPath: entry };
    const plan = await resolveInstallation("codex", selection, "1.0.0", ctx);
    assert.equal(plan.source, manager);
    await plan.update("1.2.3", (file, args) => {
      assert.equal(file, path.join(bin, manager));
      assert.deepEqual(args, ["add", "--global", "@openai/codex@1.2.3"]);
    });
    fs.unlinkSync(link);
    assert.equal(await resolveInstallation("codex", selection, "1.0.0", ctx), null);
  });
}

test("OpenCode's native installer stays on its major line and receives the checked version", async (t) => {
  const f = fixture(t),
    file = path.join(f.home, ".opencode/bin/opencode");
  for (const [current, expected] of [
    ["1.19.3", "opencode-ai"],
    ["2.2.0", "@opencode%2fcli"],
  ]) {
    const plan = await resolveInstallation(
      "opencode",
      { binaryPath: file, candidatePath: file },
      current,
      { home: f.home, env: { PATH: f.bin } },
    );
    assert.equal(plan.latest.url, `https://registry.npmjs.org/${expected}/latest`);
    await plan.update(current, (command, args) => {
      assert.equal(command, file);
      assert.deepEqual(args, ["upgrade", current]);
    });
  }
});
