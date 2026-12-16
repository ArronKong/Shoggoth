"use strict";

// Production Settings → desktop IPC → authenticated Service → real npm, all writes in a temporary prefix.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { _electron } = require("playwright");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { startStaticServer } = require("../app/static-server");
const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
const { requestService } = require("../app/agent-service/client");
const { resolveServicePaths } = require("../app/agent-service/paths");
const {
  DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME: ids,
} = require("../app/agent-service/runtime-account");

const option = (key) =>
  process.argv.find((arg) => arg.startsWith(key + "="))?.slice(key.length + 1);
const project = path.join(__dirname, "..");
const names = {
  codex: "Codex",
  "grok-build": "Grok",
  antigravity: "Antigravity",
  pi: "Pi",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  "deepseek-harness": "DeepSeek",
};

async function run() {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/shg-cliver-"));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shg-cli-electron-"));
  const home = path.join(root, "home"),
    bin = path.join(home, "bin");
  const pkg = "@openai/codex",
    dir = path.join(home, "lib/node_modules", pkg);
  const output = option("--screenshots"),
    snapshots = option("--versions");
  const observed = new Map(
    (snapshots ? JSON.parse(fs.readFileSync(snapshots, "utf8")) : []).map((r) => [r.runtime, r]),
  );
  const current = observed.get("codex")?.current || "1.2.0",
    target = observed.get("codex")?.latest || "1.3.0";
  assert.ok(require("semver").gt(target, current), "fixture needs an upgrade");
  const manifest = (version) => ({ name: pkg, version, bin: { codex: "cli.js" } });
  const writePackage = (directory, v) => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify(manifest(v)));
    fs.writeFileSync(
      path.join(directory, "cli.js"),
      '#!/usr/bin/env node\nconsole.log("codex-cli " + require("./package.json").version);\n',
      { mode: 0o755 },
    );
  };
  let service,
    server,
    app,
    tarRequests = 0;
  const fetching = Promise.withResolvers(),
    permitTarball = Promise.withResolvers();
  const registry = http.createServer();
  try {
    writePackage(dir, current);
    writePackage(path.join(root, "package"), target);
    fs.mkdirSync(bin);
    fs.symlinkSync(path.join(dir, "cli.js"), path.join(bin, "codex"));
    fs.symlinkSync(process.execPath, path.join(bin, "node"));
    const npm = process.env.PATH.split(path.delimiter)
      .map((d) => path.join(d, "npm"))
      .find((f) => fs.existsSync(f));
    const failOnce = path.join(root, "simulate-full-volume");
    fs.writeFileSync(
      path.join(bin, "npm"),
      `#!/usr/bin/env node
      const fs = require("node:fs"), path = require("node:path"), marker = ${JSON.stringify(failOnce)};
      if (fs.existsSync(marker)) {
        const root = ${JSON.stringify(dir)}, link = ${JSON.stringify(path.join(bin, "codex"))};
        fs.unlinkSync(marker);
        fs.renameSync(root, path.join(path.dirname(root), ".codex-retired"));
        fs.renameSync(link, path.join(path.dirname(link), ".codex-retired"));
        fs.mkdirSync(root);
        fs.writeFileSync(path.join(root, "package.json"), ${JSON.stringify(JSON.stringify(manifest(target)))});
        process.stderr.write("npm warn tar TAR_ENTRY_ERROR ENO");
        setTimeout(() => { process.stderr.write("SPC: private diagnostic\\n"); process.exitCode = 1; }, 20);
      } else {
        require(${JSON.stringify(fs.realpathSync(npm))});
      }
    `,
      { mode: 0o755 },
    );
    const tgz = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", root, "package"]);
    await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + registry.address().port;
    registry.on("request", async (req, res) => {
      if (req.url === "/codex.tgz") {
        tarRequests++;
        fetching.resolve();
        await permitTarball.promise;
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(tgz);
        return;
      }
      if (decodeURIComponent(req.url) !== "/@openai/codex") {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: pkg,
          "dist-tags": { latest: target },
          versions: {
            [target]: {
              ...manifest(target),
              dist: {
                tarball: base + "/codex.tgz",
                integrity: "sha512-" + crypto.createHash("sha512").update(tgz).digest("base64"),
              },
            },
          },
        }),
      );
    });
    fs.writeFileSync(
      path.join(home, ".npmrc"),
      `registry=${base}/\n@openai:registry=${base}/\ncache=${root}/npm-cache\naudit=false\nfund=false\nupdate-notifier=false\n`,
    );
    const paths = resolveServicePaths({
      trustedRoot: root,
      stateRoot: path.join(root, "state"),
      cacheRoot: path.join(root, "cache"),
    });
    const parentEnv = {
      PATH: bin + ":/usr/bin:/bin",
      NPM_CONFIG_USERCONFIG: path.join(home, ".npmrc"),
    };
    service = createAgentService({
      paths,
      version: "fixture",
      parentEnv,
      runtimeStorageHomedir: home,
      runtimeCliVersionFetch: async (url) => {
        assert.match(url, /registry\.npmjs\.org\/@openai%2fcodex\/latest$/u);
        return Response.json({ version: target });
      },
    });
    await service.start();
    await assert.rejects(
      requestService(paths, {
        token: "invalid",
        version: PROTOCOL_VERSION,
        method: "runtime.cli.update",
        params: { runtime: "codex", offer: "a".repeat(64) },
      }),
      { code: "AUTH_FAILED" },
    );
    const backend = new ShoggothBackend({ paths }),
      backends = new BackendRegistry();
    backend.getStatus = async () => ({
      id: "shoggoth",
      name: "Shoggoth",
      connected: true,
      info: { readyAgentIds: [] },
    });
    backend.getRuntimeStatuses = async () =>
      Object.entries(names).map(([runtime, name]) => ({
        runtime,
        name,
        runtimeAccountId: ids[runtime],
        enabled: true,
        releaseEnabled: true,
        installation: "available",
        versionManagement: true,
        serviceConnected: true,
        readiness: runtime === "grok-build" ? "unverified" : "ready",
      }));
    const read = backend.getRuntimeCliVersion.bind(backend),
      requests = [];
    backend.getRuntimeCliVersion = (params) => {
      requests.push({ runtime: params.runtime, check: params.check });
      if (params.runtime === "codex") return read(params);
      const row = observed.get(params.runtime) || {
        source: "unknown",
        current: "1.0.0",
        latest: null,
        state: "manual",
      };
      return {
        source: row.source,
        current: row.current,
        latest: row.latest,
        state: row.state,
        offer: row.state === "available" ? "b".repeat(64) : null,
      };
    };
    backends.register(backend);
    const config = {
      locale: "zh-CN",
      theme: "light",
      setupCompletedAt: 1,
      disabledBackends: [],
      gatewayUrl: "",
      token: "",
    };
    server = await startStaticServer(0, {
      registry: backends,
      homeDir: home,
      userDataRoot: path.join(root, "data"),
      configStore: { read: () => config },
    });
    const input = await read({ runtime: "codex", check: "latest" });
    assert.equal(input.current, current);
    assert.equal(input.state, "available");
    const host = path.join(root, "host.cjs");
    fs.writeFileSync(
      host,
      `const { app, BrowserWindow, ipcMain } = require("electron");
      const path = require("node:path"), root = ${JSON.stringify(project)}, url = ${JSON.stringify(server.url)};
      app.setPath("userData", ${JSON.stringify(profile)}); app.disableHardwareAcceleration();
      ipcMain.on("openclaw:get-config", event => {event.returnValue = { locale: "zh-CN", effectiveLocale: "zh-CN" };});
      const {BackendRegistry} = require(path.join(root,"app/core/backend-registry"));
      const {ShoggothBackend} = require(path.join(root,"app/core/shoggoth-backend"));
      const backends = new BackendRegistry(); backends.register(new ShoggothBackend({paths:${JSON.stringify(paths)}}));
      let win;
      require(path.join(root,"app/desktop-runtime-cli-update")).registerRuntimeCliUpdate({ipcMain, getRegistry:()=>backends,
        getMainWindow:()=>win, getUiOrigin:()=>url});
      app.whenReady().then(async()=>{ win = new BrowserWindow({show:false,width:1280,height:900, webPreferences:{
        sandbox:true, contextIsolation:true, backgroundThrottling:false, preload:path.join(root,"app/preload.js") }});
        await win.loadURL(url + "/#/settings"); });`,
    );
    app = await _electron.launch({ executablePath: require("electron"), args: [host] });
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(15_000);
    const open = page.locator('[data-manage="shoggoth"]');
    await open.waitFor();
    assert.equal(requests.length, 0);
    await open.click();
    const dialog = page.locator(".settings-manage-modal");
    const codex = dialog.locator('[data-runtime="codex"]');
    const action = codex.getByRole("button", { name: `将 Codex 更新至 v${target}` });
    await action.waitFor();
    assert.equal(await dialog.locator("[data-runtime]").count(), 7);
    const verifyOpens = (count) => {
      const expected = Object.keys(names).sort();
      for (let i = 0; i < count; i++)
        assert.deepEqual(
          requests
            .slice(i * expected.length, (i + 1) * expected.length)
            .map((r) => r.runtime)
            .sort(),
          expected,
        );
      assert.equal(requests.length, count * expected.length);
      assert.ok(requests.every((r) => r.check === "refresh"));
    };
    verifyOpens(1);
    assert.equal(await dialog.getByRole("button", { name: "检查更新" }).count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await open.click();
    await action.waitFor();
    verifyOpens(2);
    const isOutlinedPill = (locator) =>
      locator.evaluate((el) => {
        const style = getComputedStyle(el);
        return (
          style.backgroundColor === "rgba(0, 0, 0, 0)" &&
          style.backgroundImage === "none" &&
          style.borderTopStyle === "solid" &&
          parseFloat(style.borderTopWidth) >= 1 &&
          parseFloat(style.borderTopLeftRadius) >= el.getBoundingClientRect().height / 2
        );
      });
    const metrics = (locator) =>
      locator.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        font: getComputedStyle(el).fontSize,
      }));
    const health = await metrics(codex.locator(".settings-health"));
    assert.deepEqual(await metrics(action), health);
    const originalWidth = (await action.boundingBox()).width;
    assert.ok(await isOutlinedPill(action));
    const capture = async (name) => {
      if (!output) return;
      fs.mkdirSync(output, { recursive: true });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: path.join(output, name + ".png"),
        scale: "css",
        animations: "disabled",
      });
      if (name !== "narrow")
        await dialog.screenshot({
          path: path.join(output, name + "-dialog.png"),
          animations: "disabled",
        });
    };
    await capture("available");
    service.runtimeAccountAdmission.admit({ runtimeAccountId: ids.codex, runId: "in-use" });
    await action.click();
    await codex.getByText(/工具正在使用中/).waitFor();
    assert.equal(tarRequests, 0);
    service.runtimeAccountAdmission.release({ runtimeAccountId: ids.codex, runId: "in-use" });
    fs.writeFileSync(failOnce, "");
    await action.click();
    await codex.getByText("磁盘空间不足。请释放空间后重试。", { exact: true }).waitFor();
    assert.equal(await codex.getByText(/private diagnostic/).count(), 0);
    assert.equal(await action.isEnabled(), true);
    assert.equal(
      execFileSync(path.join(bin, "codex"), ["--version"], { encoding: "utf8" }).trim(),
      "codex-cli " + current,
    );
    assert.equal(fs.existsSync(path.join(bin, ".codex-retired")), false);
    assert.equal(tarRequests, 0);
    await capture("disk-full");
    if (output)
      await codex.screenshot({
        path: path.join(output, "disk-full-row.png"),
        animations: "disabled",
      });
    await action.click();
    const updating = codex.getByRole("button", { name: "更新中…" });
    await updating.waitFor();
    assert.ok(await updating.isDisabled());
    assert.ok(await isOutlinedPill(updating));
    assert.deepEqual(await metrics(updating), health);
    assert.equal((await updating.boundingBox()).width, originalWidth);
    const ring = updating.locator(".ui-activity-indicator");
    const rotates = await ring.evaluate(async (el) => {
      const animation = el.getAnimations()[0];
      if (!animation) return false;
      await animation.ready;
      const before = getComputedStyle(el).transform;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return animation.playState === "running" && getComputedStyle(el).transform !== before;
    });
    assert.ok(rotates, "the progress ring must rotate while the installation is pending");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await ring.evaluate((el) => getComputedStyle(el).animationName), "none");
    assert.ok(await updating.getByText("更新中…", { exact: true }).isVisible());
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await Promise.race([
      fetching.promise,
      new Promise((_, reject) => {
        const timer = setTimeout(
          () => reject(Error("npm did not request the fixture release")),
          15_000,
        );
        timer.unref();
      }),
    ]);
    await capture("updating");
    permitTarball.resolve();
    await codex.getByText("已更新", { exact: true }).waitFor();
    assert.equal(await ring.count(), 0);
    assert.equal(await codex.locator(".settings-cli-version").innerText(), "v" + target);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package.json"))).version, target);
    assert.equal(tarRequests, 1);
    await capture("updated");
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(420, 800),
    );
    assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    await capture("narrow");
    verifyOpens(2);
    console.log(`Update pill and status label: ${health.height}px high, ${health.font} text`);
    console.log(
      "PASS production Settings, real preload/IPC and Service, busy guard, disk-full rollback, retry through npm, re-probe and narrow layout",
    );
  } finally {
    permitTarball.resolve();
    await app?.close();
    await server?.close();
    await service?.stop();
    registry.closeAllConnections();
    await new Promise((resolve) => registry.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
