"use strict";
// Reuses only the exact previously production-prepared, sealed fixture candidate.
// No provider account/global Host/package or duplicate dependency copy.
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict"),
  http = require("node:http");
const { createManagedHermesProductHost } = require("../app/managed-hermes-product-host");
const { createManagedHermesProductAuth } = require("../app/managed-hermes-product-auth");
const { resolveManagedHermesProductInputs } = require("../app/managed-hermes-product-inputs");
const { createManagedHermesHostClient } = require("../app/managed-hermes-host-client");
const { HermesBackend } = require("../app/core/hermes-backend");
const { hashFile } = require("../app/managed-plugin-host-runtime");
const pins = require("../app/managed-hermes-runtime-pins.json");
const ROOT = path.resolve(__dirname, ".."),
  MODEL = "hermes-product-local-a",
  MODEL2 = "hermes-product-local-user",
  MODEL3 = "hermes-product-local-named",
  NAMED = "shoggoth-proof-coder";
const FILES = [
  "app/managed-hermes-product-host.js",
  "app/managed-hermes-product-auth.js",
  "app/managed-hermes-product-inputs.js",
  "app/managed-hermes-host-supervisor.js",
  "app/managed-hermes-host-worker.js",
  "app/managed-hermes-host-client.js",
  "app/managed-hermes-runtime-pins.json",
  "app/core/hermes-backend.js",
  "app/core/hermes-local-runtime-scope.js",
  "app/core/hermes-gateway-rpc.js",
  "scripts/plugin-managed-hermes-backend-real-host-fixture.cjs",
  "resources/external-plugin-adapters/hermes/__init__.py",
  "resources/external-plugin-adapters/hermes/plugin.yaml",
  "resources/external-plugin-adapters/hermes/transport.py",
];
const sources = () =>
  Object.fromEntries(FILES.map((file) => [file, hashFile(path.join(ROOT, file))]));
const hashes = sources();
const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sgh-hermes-product-proof-"));
fs.chmodSync(root, 0o700);
const state =
  process.env.SHOGGOTH_TEST_HERMES_PRODUCT_CANDIDATE_STATE ||
  "/private/tmp/shoggoth-hermes-test-candidate/worker-cache";
let host,
  client,
  backend,
  server,
  modelError,
  completedEvidence = null;
const requests = [],
  events = [],
  progress = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(test, label, ms = 45000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (modelError) throw modelError;
    if (await test()) return;
    await delay(50);
  }
  throw Error(label + " timeout");
}
function cleanupDirectory(dir) {
  if (!fs.existsSync(dir)) return;
  const walk = (d) => {
    const s = fs.lstatSync(d);
    if (!s.isDirectory() || s.isSymbolicLink()) return;
    fs.chmodSync(d, 0o700);
    for (const name of fs.readdirSync(d)) {
      const f = path.join(d, name);
      if (fs.lstatSync(f).isDirectory() && !fs.lstatSync(f).isSymbolicLink()) walk(f);
    }
  };
  walk(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}
async function request(auth, url, method = "GET", body) {
  const res = await fetch(url, {
    method,
    headers: {
      ...auth.getHttpHeaders(url),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(res.status, 200, "private HTTP status");
  return res.json();
}
function reply(res, body) {
  const message = { role: "assistant", content: "Hermes product private turn complete" };
  res.writeHead(200, { "content-type": body.stream ? "text/event-stream" : "application/json" });
  if (!body.stream)
    return res.end(
      JSON.stringify({
        id: "local-product",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  for (const delta of [message, {}])
    res.write(
      "data: " +
        JSON.stringify({
          id: "local-product",
          object: "chat.completion.chunk",
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: delta.content ? null : "stop" }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
}
(async () => {
  try {
    assert.equal(process.argv.length, 2);
    assert.equal(fs.realpathSync(state), state);
    assert(state.startsWith("/private/tmp/sgh-hermes-managed-candidate-"));
    const globalWrapper = path.join(require("node:os").userInfo().homedir, ".local", "bin", NAMED);
    assert(!fs.existsSync(globalWrapper), "isolated profile name must not already exist globally");
    const origin = JSON.parse(
      fs.readFileSync(path.join(state, "fixture-owned-candidate.json"), "utf8"),
    );
    assert.equal(origin.source, "production-manager-prepareCandidate");
    assert.equal(origin.runtimeTreeSha256, pins.hosts.hermes.outputTreeSha256);
    const volume = fs.statfsSync(root);
    assert(
      Number(volume.bavail) * Number(volume.bsize) >= 128 * 1024 * 1024,
      "bounded private Host free space",
    );
    server = http.createServer((req, res) => {
      void (async () => {
        if (req.method === "GET" && req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            JSON.stringify({
              object: "list",
              data: [MODEL, MODEL2, MODEL3].map((id) => ({ id, object: "model" })),
            }),
          );
        }
        if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
          res.writeHead(404);
          return res.end();
        }
        let text = "";
        for await (const chunk of req) {
          text += chunk;
          assert(text.length < 2000000);
        }
        const body = JSON.parse(text);
        requests.push(body);
        reply(res, body);
      })().catch((error) => {
        modelError = error;
        res.writeHead(500);
        res.end("rejected");
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const input = resolveManagedHermesProductInputs({
      hermesBin: require("node:path").join(require("node:os").homedir(), ".local", "bin", "hermes"),
      architecture: "arm64",
    });
    assert.equal(input.inputMode, "original");
    const hostState = path.join(root, "private-host");
    fs.mkdirSync(hostState, { mode: 0o700 });
    let mode = "existing",
      clientStarts = 0,
      withdrawals = 0,
      ready = 0;
    host = createManagedHermesProductHost({
      getMode: () => mode,
      setManagedMode: () => {
        mode = "managed";
      },
      createClient: () => {
        clientStarts++;
        client = createManagedHermesHostClient({
          stateDir: state,
          supervisorStateDir: hostState,
          serviceUserDataRoot: root,
          ...input,
          resourcesRoot: path.join(ROOT, "resources/external-plugin-host-patches"),
          adapterResourcesRoot: path.join(ROOT, "resources/external-plugin-adapters"),
          hermesConfiguration: {
            model: {
              default: MODEL,
              provider: "custom",
              base_url: "http://127.0.0.1:" + server.address().port + "/v1",
              api_key: "local-fixture-only",
              api_mode: "chat_completions",
              context_length: 128000,
            },
          },
        });
        client.onProgress((value) => progress.push(value));
        return client;
      },
      onUnavailable: async () => {
        withdrawals++;
        await backend.stop();
      },
      onReady: async () => {
        ready++;
        let ok = false;
        try {
          ok = await backend.start();
        } catch (error) {
          backend.lastError =
            error.code === "MANAGED_HERMES_HOST_UNAVAILABLE"
              ? "App 管理的 Hermes 运行环境尚未验证，请先完成启动"
              : "joined-start-other";
        }
        if (!ok) {
          const ex = host.getExecution();
          const diagnostics = Object.fromEntries(
            [
              "runtimeRoot",
              "interpreterPath",
              "entryPath",
              "home",
              "stateDir",
              "workspace",
              "configPath",
            ].map((key) => {
              try {
                const p = ex[key],
                  st = fs.lstatSync(p);
                return [
                  key,
                  {
                    canonical: fs.realpathSync(p) === p,
                    symlink: st.isSymbolicLink(),
                    private: (st.mode & 0o077) === 0,
                  },
                ];
              } catch {
                return [key, { present: false }];
              }
            }),
          );
          const profiles = path.join(ex.stateDir, "profiles");
          diagnostics.homeParentMatches = path.dirname(ex.home) === ex.stateDir;
          diagnostics.workspaceParentMatches = path.dirname(ex.workspace) === ex.stateDir;
          diagnostics.configMatches = ex.configPath === path.join(ex.stateDir, "config.yaml");
          diagnostics.envMatches =
            ex.env.HOME === ex.home &&
            ex.env.HERMES_HOME === ex.stateDir &&
            Object.values(ex.env).every((v) => typeof v === "string");
          diagnostics.profilesExists = fs.existsSync(profiles);
          if (diagnostics.profilesExists)
            diagnostics.profilesPrivate = (fs.lstatSync(profiles).mode & 0o077) === 0;
          console.error(
            JSON.stringify({
              managedBackendStart: false,
              diagnostics,
              error:
                backend.lastError === "App 管理的 Hermes 运行环境尚未验证，请先完成启动"
                  ? "scope-unavailable"
                  : "other",
            }),
          );
        }
        assert.equal(ok, true);
      },
    });
    const auth = createManagedHermesProductAuth({
      host,
      legacyResolver: () => {
        throw Error("legacy path prohibited");
      },
    });
    backend = new HermesBackend({
      getManagedExecution: () => host.getExecution(),
      getManagedEndpoint: () => auth.resolveEndpoint(),
      getConfig: () => ({
        hermesMode: "remote",
        hermesRemotes: [{ profile: "ordinary-user", baseUrl: "http://127.0.0.1:1" }],
      }),
    });
    assert.equal(host.getExecution(), undefined);
    assert.equal(clientStarts, 0);
    host.prepare({ operationId: "product-prepare" });
    host.prepare({ operationId: "product-prepare" });
    assert.equal(host.getExecution(), null);
    const result = await host.waitForOperation("product-prepare");
    if (result.state !== "running") console.error(JSON.stringify({ publicHostFailure: result }));
    assert.equal(result.state, "running");
    assert(result.selectionSupported);
    assert.equal(clientStarts, 1);
    assert.equal(requests.length, 0);

    const endpoint = auth.resolveEndpoint(),
      firstIdentity = endpoint.identity,
      firstGeneration = client.getStatus().generation;
    assert.equal(new URL(auth.getWebSocketUrl()).pathname, "/api/ws");
    const unauthorized = await fetch(endpoint.baseUrl + "/api/config", {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(unauthorized.status, 401);
    const raw = await request(auth, endpoint.baseUrl + "/api/config/raw");
    assert(raw.path.startsWith(endpoint.dataRoot + "/"));
    assert(raw.yaml.includes(MODEL));
    const key = await backend.createSession("hermes-default", {
      model: MODEL,
      provider: "custom",
      workspace: host.getExecution().workspace,
    });
    let final1 = "";
    await Promise.race([
      backend.sendMessage(key, "Backend private normal first", "backend-joined-first", {
        final: (text) => {
          final1 = text;
        },
        error: () => {
          modelError = Error("backend turn failed");
        },
      }),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(Error("backend first turn deadline")), 60000);
        t.unref();
      }),
    ]);
    assert(final1.includes("Hermes product private turn complete"));
    assert.equal(requests.length, 1);
    assert.equal(backend.acpClients.size, 0);
    const publicStatus = await backend.getStatus();
    assert(publicStatus.connected);
    assert(!JSON.stringify(publicStatus).includes(endpoint.baseUrl));
    // Use the actual private config API, not a stale constructor/DB injection.
    const yaml = require("js-yaml"),
      userConfig = yaml.load(raw.yaml);
    userConfig.model.default = MODEL2;
    userConfig.agent = { ...userConfig.agent, max_turns: 7 };
    userConfig.skills = { disabled: ["fixture-user-skill"] };
    userConfig.providers = { fixture: { label: "private user configured provider" } };
    userConfig.dashboard = {
      ...userConfig.dashboard,
      theme: "user-theme",
      input_mode: "steer",
      process_isolation: { enabled: true },
    };
    userConfig.plugins = {
      enabled: ["untrusted-user-toggle"],
      entries: { shoggoth_shared_capabilities: { allow_selection_dispatch_gate: false } },
    };
    userConfig.auxiliary = {
      ...userConfig.auxiliary,
      summary: { model: "kept-summary" },
      title_generation: { enabled: true },
    };
    await request(auth, endpoint.baseUrl + "/api/config/raw", "PUT", {
      yaml_text: JSON.stringify(userConfig),
    });
    host.restart({ operationId: "product-restart" });
    assert.equal(host.getEndpoint(), null);
    assert.throws(() => auth.resolveEndpoint(), { code: "MANAGED_HERMES_ENDPOINT_UNVERIFIED" });
    assert.equal((await host.waitForOperation("product-restart")).state, "running");
    assert.equal(clientStarts, 1);
    assert.equal(requests.length, 1);
    const restarted = auth.resolveEndpoint();
    assert.notEqual(restarted.identity.pid, firstIdentity.pid);
    assert.notEqual(restarted.identity.nonce, firstIdentity.nonce);
    assert.notEqual(client.getStatus().generation, firstGeneration);
    const current = await request(auth, restarted.baseUrl + "/api/config/raw");
    const config = yaml.load(current.yaml);
    assert.equal(config.model.default, MODEL2);
    assert.equal(config.agent.max_turns, 7);
    assert.deepEqual(config.skills, userConfig.skills);
    assert.deepEqual(config.providers, userConfig.providers);
    assert.equal(config.dashboard.theme, "user-theme");
    assert.equal(config.dashboard.input_mode, "queue");
    assert.equal(config.dashboard.process_isolation.enabled, false);
    assert.deepEqual(config.plugins.enabled, ["shoggoth_shared_capabilities"]);
    assert.equal(
      config.plugins.entries.shoggoth_shared_capabilities.allow_selection_dispatch_gate,
      true,
    );
    assert.equal(config.auxiliary.title_generation.enabled, false);
    assert.deepEqual(config.auxiliary.summary, { model: "kept-summary" });
    host.prepare({ operationId: "product-prepare" });
    assert.equal(host.getOperationStatus("product-prepare").selectionSupported, false);
    assert.equal(client.getStatus().identity.pid, restarted.identity.pid);
    assert.equal(requests.length, 1);
    const nextKey = await backend.createSession("hermes-default", {
      workspace: host.getExecution().workspace,
    });
    let final2 = "";
    await Promise.race([
      backend.sendMessage(
        nextKey,
        "Backend current private user model after restart",
        "backend-joined-second",
        {
          final: (text) => {
            final2 = text;
          },
          error: () => {
            modelError = Error("backend second turn failed");
          },
        },
      ),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(Error("backend second turn deadline")), 60000);
        t.unref();
      }),
    ]);
    assert(final2.includes("Hermes product private turn complete"));
    assert.equal(requests.length, 2);
    assert.equal(requests[1].model, MODEL2);
    assert.equal(backend.acpClients.size, 0);
    // The actual production profile API must bind a new private dashboard without
    // restarting the Host or consulting a user-global profile/CLI.
    const created = await backend.createAgent({
      name: NAMED,
      cloneFromDefault: true,
      noSkills: false,
    });
    assert.equal(created.ok, true);
    const namedId = [...backend.profileById.entries()].find(
      ([, profile]) => profile === NAMED,
    )?.[0];
    assert(namedId);
    const namedDash = backend.dashboards.get(NAMED);
    assert(namedDash, "new production profile immediately bound");
    const namedRoot = path.join(host.getExecution().stateDir, "profiles", NAMED);
    for (const dir of [path.dirname(namedRoot), namedRoot]) {
      const st = fs.lstatSync(dir);
      assert(!st.isSymbolicLink());
      assert.equal(fs.realpathSync(dir), dir);
      assert.equal(st.mode & 0o077, 0);
    }
    const namedDto = await backend.getAgent(namedId);
    assert.equal(namedDto.profile, NAMED);
    assert.equal(Object.hasOwn(namedDto, "workspace"), false);
    const namedRaw = await backend._httpGet(
      namedDash.baseUrl + "/api/config/raw",
      { token: namedDash.token },
      namedDash,
    );
    assert.equal(namedRaw.status, 200);
    const namedData = JSON.parse(namedRaw.body);
    assert.equal(namedData.path, path.join(namedRoot, "config.yaml"));
    assert.equal(yaml.load(namedData.yaml).model.default, MODEL2);
    // A distinct persisted model is required: a silent default-profile fallback
    // cannot pass by producing the same canned reply with the default model.
    const namedConfig = yaml.load(namedData.yaml);
    namedConfig.model.default = MODEL3;
    const updatedNamed = await backend._httpRequest(
      "PUT",
      namedDash.baseUrl + "/api/config/raw",
      { token: namedDash.token, body: { yaml_text: JSON.stringify(namedConfig) } },
      namedDash,
    );
    assert.equal(updatedNamed.status, 200);
    const namedAgain = await backend._httpGet(
      namedDash.baseUrl + "/api/config/raw",
      { token: namedDash.token },
      namedDash,
    );
    assert.equal(namedAgain.status, 200);
    const namedVerified = JSON.parse(namedAgain.body);
    assert.equal(namedVerified.path, path.join(namedRoot, "config.yaml"));
    assert.equal(yaml.load(namedVerified.yaml).model.default, MODEL3);
    const defaultAgain = await request(auth, restarted.baseUrl + "/api/config/raw");
    assert.equal(defaultAgain.path, current.path);
    assert.equal(yaml.load(defaultAgain.yaml).model.default, MODEL2);
    const namedKey = await backend.createSession(namedId, {
      workspace: host.getExecution().workspace,
    });
    assert(namedKey.startsWith("agent:" + namedId + ":"));
    let final3 = "";
    await Promise.race([
      backend.sendMessage(
        namedKey,
        "Backend new private named profile model",
        "backend-joined-named",
        {
          final: (text) => {
            final3 = text;
          },
          error: () => {
            modelError = Error("backend named turn failed");
          },
        },
      ),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(Error("backend named turn deadline")), 60000);
        t.unref();
      }),
    ]);
    assert(final3.includes("Hermes product private turn complete"));
    assert.equal(requests.length, 3);
    assert.equal(requests[2].model, MODEL3);
    assert.equal(backend.acpClients.size, 0);
    assert.equal(client.getStatus().identity.pid, restarted.identity.pid);
    assert.deepEqual(await backend.listSlashCommands(namedId), {
      supported: false,
      reason: "profile-scope-unavailable",
      commands: [],
    });
    assert.deepEqual(await backend.completeSlash(namedId, "/"), {
      supported: false,
      reason: "profile-scope-unavailable",
      items: [],
    });
    assert(!fs.existsSync(globalWrapper), "named profile wrapper must remain under private HOME");
    host.stop({ operationId: "product-stop" });
    assert.equal((await host.waitForOperation("product-stop")).state, "stopped");
    assert.equal(client.getStatus().ownership, "absent");
    assert.equal(host.getExecution(), null);
    assert.throws(() => auth.resolveEndpoint(), { code: "MANAGED_HERMES_ENDPOINT_UNVERIFIED" });
    await host.close({ operationId: "product-close", timeoutMs: 15000 });
    assert.equal(client.getStatus().state, "closed");
    assert.equal(clientStarts, 1);
    assert(ready === 2 && withdrawals >= 4);
    const status = host.getStatus();
    assert.deepEqual(
      Object.keys(status).sort(),
      [
        "version",
        "backendId",
        "mode",
        "state",
        "operationId",
        "selectionSupported",
        "errorCode",
      ].sort(),
    );
    for (const value of [status, ...progress]) {
      const text = JSON.stringify(value);
      assert(!text.includes(root));
      assert(!text.includes(endpoint.token));
      assert(!text.includes(restarted.token));
      assert(!text.includes(firstIdentity.nonce));
    }
    for (const body of requests) {
      const text = JSON.stringify(body);
      for (const privateValue of [
        endpoint.token,
        restarted.token,
        firstIdentity.nonce,
        restarted.identity.nonce,
        pins.hosts.hermes.outputTreeSha256,
      ])
        assert(!text.includes(privateValue));
    }
    assert.deepEqual(sources(), hashes);
    const evidence = {
      version: 1,
      status: "PASS",
      verifiedAt: new Date().toISOString(),
      sourceHashes: hashes,
      modelRequests: requests.length,
      privateHttpWsActualTokenRequired: true,
      realPrivateProductWorkerSupervisor: true,
      actualRestartPreservesUserModelProviderAgentSkills: true,
      fixedPluginQueueTitleFencesRestored: true,
      actualRestartNewIdentityGeneration: true,
      originalOperationNoNewHostOrModel: true,
      knownOwnedStopAndClose: true,
      originalInstalledInputsDiscovery: true,
      reusedFrozenProductionCandidate: true,
      productionCandidateCopies: 0,
      newNormalizationCopies: 0,
      privateValuesAbsentFromPublicAndModel: true,
      actualNamedProfileImmediatelyBound: true,
      actualNamedModelTurn: true,
      namedDistinctPersistedModelAndUnchangedDefault: true,
      privateProfileParentAndRootModesVerified: true,
      managedAgentDtoOmitsLegacyWorkspace: true,
      namedMetadataExplicitlyUnsupported: true,
      userGlobalNamedWrapperWrites: 0,
      remoteCalls: 0,
      actualProductionBackend: true,
      legacyCliFallbacks: 0,
      backendPrivateHttpWsGenerationChecked: true,
      scope:
        "Actual production HermesBackend→ProductHost/Auth/Worker/Supervisor→owned serve→three local model turns including a newly created private named profile; sealed prior candidate reused. Only the targeted user-global named wrapper sentinel is measured here. New full normalization, named-profile selected MCP chain, remote provider and installed App remain separate gates",
    };
    completedEvidence = evidence;
  } catch (error) {
    console.error(
      JSON.stringify({
        code: error.code || "FIXTURE_FAILED",
        where:
          error.stack
            ?.split("\n")
            .find((line) => line.includes("plugin-managed-hermes-backend-real-host-fixture.cjs:"))
            ?.trim() || null,
      }),
    );
    process.exitCode = 1;
  } finally {
    if (backend) await backend.stop().catch(() => {});
    let confirmedAbsent = !host;
    if (host) {
      try {
        await host.close({ operationId: "fixture-cleanup", timeoutMs: 60000 });
        const finalStatus = client?.getStatus();
        confirmedAbsent =
          finalStatus?.ownership === "absent" ||
          (finalStatus?.state === "closed" &&
            client.getEndpoint() === null &&
            client.getExecution() === null);
      } catch (error) {
        console.error(
          JSON.stringify({
            code: error.code || "FIXTURE_CLEANUP_UNKNOWN",
            retainedPrivateFixture: true,
          }),
        );
      }
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    if (confirmedAbsent) cleanupDirectory(root);
    else {
      console.error(
        JSON.stringify({ code: "FIXTURE_OWNED_EXIT_UNCONFIRMED", retainedPrivateFixture: true }),
      );
      process.exitCode = 1;
    }
    if (completedEvidence && !process.exitCode) {
      assert.deepEqual(sources(), hashes);
      if (process.env.SHOGGOTH_TEST_HERMES_BACKEND_EVIDENCE_OUTPUT)
        fs.writeFileSync(
          process.env.SHOGGOTH_TEST_HERMES_BACKEND_EVIDENCE_OUTPUT,
          JSON.stringify(completedEvidence, null, 2) + "\n",
        );
      console.log(JSON.stringify(completedEvidence));
    }
  }
})().catch((error) => {
  console.error(
    JSON.stringify({
      code: error.code || "FIXTURE_FAILED",
      where:
        error.stack
          ?.split("\n")
          .find((line) => line.includes("plugin-managed-hermes-backend-real-host-fixture.cjs:"))
          ?.trim() || null,
    }),
  );
  process.exitCode = 1;
});
