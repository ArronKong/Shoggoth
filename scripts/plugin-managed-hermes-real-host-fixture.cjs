"use strict";
// Real copied, sealed Hermes runtime + production socket/adapter + local model.
// This is foreground serve evidence, not product Supervisor or all-host ingress.
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  http = require("node:http"),
  net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const {
  createManagedPluginHostRuntimeManager,
  snapshotRuntimeTree,
  hashFile,
} = require("../app/managed-plugin-host-runtime");
const { HermesGatewaySocket } = require("../app/core/hermes-gateway-rpc");
const generator = require("./hermes-managed-runtime-patch.cjs");
const pins = require("../app/managed-hermes-runtime-pins.json");
const SOURCE_FILES = [
  "scripts/hermes-managed-runtime-patch.cjs",
  "scripts/plugin-managed-hermes-real-host-fixture.cjs",
  "scripts/plugin-hermes-managed-closure-unit.cjs",
  "scripts/fixtures/hermes-managed-runtime-unit.py",
  "app/managed-hermes-runtime-pins.json",
  "app/managed-plugin-host-runtime.js",
  "app/core/hermes-gateway-rpc.js",
  "resources/external-plugin-host-patches/" +
    pins.hosts.hermes.payloadRelative +
    "/" +
    pins.hosts.hermes.manifestFile,
  "resources/external-plugin-adapters/hermes/__init__.py",
  "resources/external-plugin-adapters/hermes/transport.py",
  "resources/external-plugin-adapters/hermes/plugin.yaml",
];
const sources = () =>
  Object.fromEntries(SOURCE_FILES.map((p) => [p, hashFile(path.resolve(__dirname, "..", p))]));
const sourceHashes = sources();
const MODEL = "sgh-managed-hermes-offline",
  OWNER = "shoggoth_shared_capabilities";
const root = fs.mkdtempSync("/private/tmp/sgh-hermes-managed-proof-");
fs.chmodSync(root, 0o700);
const input = process.env.SHOGGOTH_TEST_HERMES_MANAGED_INPUT || path.join(root, "input");
const requests = [],
  events = [];
let candidate,
  manager,
  host,
  socket,
  held,
  modelError,
  modelServer,
  hostError = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function loosen(d) {
  if (!fs.existsSync(d)) return;
  fs.chmodSync(d, 0o700);
  for (const n of fs.readdirSync(d, { withFileTypes: true }))
    if (n.isDirectory() && !n.isSymbolicLink()) loosen(path.join(d, n.name));
}
function seal(d) {
  for (const n of fs.readdirSync(d)) {
    const f = path.join(d, n),
      s = fs.lstatSync(f);
    if (s.isDirectory()) seal(f);
    else if (s.isFile()) fs.chmodSync(f, s.mode & 0o111 ? 0o500 : 0o400);
  }
  fs.chmodSync(d, 0o500);
}
async function wait(fn, label, timeout = 40000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (modelError) throw modelError;
    if (host?.exitCode !== null && host?.exitCode !== undefined)
      throw Error(
        "Copied Host exited before " +
          label +
          " [" +
          (hostError.match(/MANAGED_[A-Z_]+/)?.[0] ||
            hostError.match(/([A-Za-z]+Error):/)?.[1] ||
            "unavailable") +
          "]",
      );
    if (await fn()) return;
    await sleep(75);
  }
  throw Error(label + " timeout");
}
async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
function latest(body) {
  const c = body.messages?.filter((x) => x.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : JSON.stringify(c);
}
function reply(res, body) {
  if (res.destroyed || res.writableEnded) return;
  const msg = { role: "assistant", content: "Managed local turn complete" };
  res.writeHead(200, { "content-type": body.stream ? "text/event-stream" : "application/json" });
  if (!body.stream) {
    res.end(
      JSON.stringify({
        id: "local-managed",
        object: "chat.completion",
        model: MODEL,
        choices: [{ index: 0, message: msg, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }),
    );
    return;
  }
  res.write(
    "data: " +
      JSON.stringify({
        id: "local-managed",
        object: "chat.completion.chunk",
        model: MODEL,
        choices: [{ index: 0, delta: msg, finish_reason: null }],
      }) +
      "\n\n",
  );
  res.write(
    "data: " +
      JSON.stringify({
        id: "local-managed",
        object: "chat.completion.chunk",
        model: MODEL,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      }) +
      "\n\n",
  );
  res.end("data: [DONE]\n\n");
}
async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("close", r)), sleep(10000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("close", r));
  }
}
(async () => {
  assert.equal(process.argv.length, 2, "No live/provider mode exists");
  try {
    if (process.env.SHOGGOTH_TEST_HERMES_MANAGED_INPUT) {
      assert(input.startsWith("/private/tmp/sgh-hermes-managed-candidate-"));
      assert.equal(fs.realpathSync(input), input);
      assert.equal(snapshotRuntimeTree(input).sha256, pins.hosts.hermes.inputTreeSha256);
    } else await generator.materializeInput({ output: input });
    const state = path.join(root, "state");
    fs.mkdirSync(state, { mode: 0o700 });
    manager = createManagedPluginHostRuntimeManager({
      stateDir: state,
      resourcesRoot: path.resolve(__dirname, "../resources/external-plugin-host-patches"),
      inputPins: pins,
      stageTimeoutMs: 60000,
    });
    await assert.rejects(
      manager.inspectSource({
        backendId: "hermes",
        sourceRoot: input,
        interpreterPath: path.join(input, "venv/bin/python"),
        architecture: "x64",
      }),
      (e) => e.code === "RUNTIME_INTERPRETER_PLATFORM_MISMATCH",
    );
    if (process.env.SHOGGOTH_TEST_HERMES_MANAGED_FAST_COPY === "1") {
      const volume = fs.statfsSync(root);
      assert(
        Number(volume.bavail) * Number(volume.bsize) >=
          2 * 1024 ** 3 + 2 * snapshotRuntimeTree(input).bytes,
      );
      const runtimeRoot = path.join(root, "debug-runtime");
      fs.cpSync(input, runtimeRoot, {
        recursive: true,
        verbatimSymlinks: true,
        mode: fs.constants.COPYFILE_FICLONE,
      });
      generator.applyManaged(runtimeRoot);
      seal(runtimeRoot);
      candidate = {
        runtimeRoot,
        runtimeTreeSha256: snapshotRuntimeTree(runtimeRoot, { immutable: true }).sha256,
        dependencyMode: "candidate-owned",
        launch: { executable: path.join(runtimeRoot, "venv/bin/python") },
      };
    } else
      candidate = await manager.prepareCandidate({
        backendId: "hermes",
        sourceRoot: input,
        interpreterPath: path.join(input, "venv/bin/python"),
        architecture: "arm64",
      });
    assert.equal(candidate.runtimeTreeSha256, pins.hosts.hermes.outputTreeSha256);
    assert.equal(candidate.dependencyMode, "candidate-owned");
    generator.assertClosure(
      candidate.runtimeRoot,
      generator.pythonProbe(candidate.launch.executable, candidate.runtimeRoot),
    );
    const native = generator.auditNative(candidate.runtimeRoot, candidate.launch.executable);
    assert.equal(native.length, 73);
    const home = path.join(root, "home");
    fs.mkdirSync(home, { mode: 0o700 });
    const plugins = path.join(home, "plugins");
    fs.mkdirSync(plugins, { mode: 0o700 });
    const adapter = path.join(plugins, OWNER);
    fs.mkdirSync(adapter, { mode: 0o700 });
    for (const name of ["__init__.py", "transport.py", "plugin.yaml"])
      fs.copyFileSync(
        path.resolve(__dirname, "../resources/external-plugin-adapters/hermes", name),
        path.join(adapter, name),
      );
    seal(adapter);
    const adapterHash = snapshotRuntimeTree(adapter).sha256;
    modelServer = http.createServer((req, res) => {
      void (async () => {
        if (req.method === "GET" && req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model" }] }),
          );
        }
        if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
          res.writeHead(404);
          return res.end();
        }
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 2000000) throw Error("Model body limit");
        }
        const body = JSON.parse(raw);
        requests.push(body);
        assert(!JSON.stringify(body).includes("runtime_tree_sha256"));
        if (latest(body).includes("SGH managed held first")) {
          held = () => {
            reply(res, body);
            held = null;
          };
          return;
        }
        reply(res, body);
      })().catch((e) => {
        modelError = e;
        res.writeHead(500);
        res.end("local fixture rejected");
      });
    });
    await new Promise((r) => modelServer.listen(0, "127.0.0.1", r));
    fs.writeFileSync(
      path.join(home, "config.yaml"),
      `model:\n  default: ${MODEL}\n  provider: custom\n  base_url: http://127.0.0.1:${modelServer.address().port}/v1\n  api_key: fixture-only\n  api_mode: chat_completions\n  context_length: 128000\nauxiliary:\n  title_generation:\n    enabled: false\n    model_upgrade_enabled: false\nplugins:\n  enabled: [${OWNER}]\n  entries:\n    ${OWNER}:\n      allow_selection_dispatch_gate: true\ndashboard:\n  input_mode: queue\n  process_isolation:\n    enabled: false\n`,
      { mode: 0o600 },
    );
    const nonce = crypto.randomBytes(32).toString("hex"),
      controlToken = crypto.randomBytes(32).toString("hex"),
      sessionToken = "sgh-local-managed-hermes-session";
    const descriptor = path.join(home, "managed-control.json");
    fs.writeFileSync(
      descriptor,
      JSON.stringify({
        version: 1,
        backend_id: "hermes",
        runtime_root: candidate.runtimeRoot,
        runtime_tree_sha256: candidate.runtimeTreeSha256,
        data_root: home,
        nonce,
        control_token: controlToken,
        required_adapter_id: OWNER,
        adapter_tree_sha256: adapterHash,
      }),
      { mode: 0o600 },
    );
    const port = await freePort();
    const args = [
      "-B",
      "-m",
      "hermes_cli.main",
      "serve",
      "--isolated",
      "--port",
      String(port),
      "--no-open",
    ];
    const env = {
      HOME: root,
      HERMES_HOME: home,
      PATH: "/usr/bin:/bin",
      PYTHONPATH: candidate.runtimeRoot,
      PYTHONHOME: "",
      PYTHONDONTWRITEBYTECODE: "1",
      LANG: "en_US.UTF-8",
      HERMES_DASHBOARD_SESSION_TOKEN: sessionToken,
      SHOGGOTH_HERMES_MANAGED_CONTROL_FILE: descriptor,
      SHOGGOTH_SERVICE_USER_DATA_ROOT: root,
    };
    host = spawn(candidate.launch.executable, args, {
      cwd: candidate.runtimeRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    host.stdout.resume();
    host.stderr.on("data", (b) => {
      if (hostError.length < 65536) hostError += b.toString();
    });
    await wait(async () => {
      const s = new HermesGatewaySocket(
        { baseUrl: "http://127.0.0.1:" + port, token: sessionToken },
        { label: "managed-Hermes-copied-Host", onEvent: (e) => events.push(e) },
      );
      try {
        await s.ensureConnected();
        socket = s;
        return true;
      } catch {
        s.close();
        if (host?.exitCode !== null) {
          throw Error(
            "Host early exit " + (hostError.match(/MANAGED_[A-Z_]+/)?.[0] || "unavailable"),
          );
        }
        return false;
      }
    }, "managed copied Gateway ready");
    const params = (generation, overrides = {}) => ({
      version: 1,
      control_token: controlToken,
      nonce,
      operation_id: "managed-proof-operation",
      deadline_at: Date.now() + 10000,
      generation,
      ...overrides,
    });
    const status = () => socket.request("runtime.managed.status", params(null));
    let proof;
    await wait(async () => {
      proof = await status();
      return proof.snapshot.complete && proof.snapshot.idle;
    }, "paused cold idle");
    assert.equal(proof.protocol, "hermes-managed-v1");
    assert.equal(proof.operation_id, "managed-proof-operation");
    assert.equal(proof.pid, host.pid);
    assert.equal(
      proof.start_identity,
      spawnSync("/bin/ps", ["-p", String(host.pid), "-o", "lstart="], {
        encoding: "utf8",
      }).stdout.trim(),
    );
    assert.equal(proof.runtime_tree_sha256, candidate.runtimeTreeSha256);
    assert.equal(proof.runtime_root, candidate.runtimeRoot);
    assert.equal(proof.adapter_tree_sha256, adapterHash);
    assert.equal(proof.selection_supported, true);
    assert.equal(proof.paused, true);
    assert.equal(requests.length, 0);
    const generation = proof.generation,
      adapterGeneration = proof.adapter_generation;
    await assert.rejects(
      socket.request("runtime.managed.resume", params(null)),
      /MANAGED_CONTROL_GENERATION_REQUIRED/,
    );
    await assert.rejects(
      socket.request(
        "runtime.managed.resume",
        params(generation, { control_token: "0".repeat(64) }),
      ),
      /MANAGED_CONTROL_REJECTED/,
    );
    await assert.rejects(
      socket.request(
        "runtime.managed.pause",
        params(generation, { deadline_at: Date.now() - 1000 }),
      ),
      /MANAGED_CONTROL_REJECTED/,
    );
    await assert.rejects(
      socket.request("session.create", { model: MODEL, provider: "custom" }),
      /retiring|MANAGED_ADMISSION_PAUSED/,
    );
    assert.equal(requests.length, 0);
    assert.equal((await status()).paused, true);
    proof = await socket.request("runtime.managed.resume", params(generation));
    assert.equal(proof.paused, false);
    assert.equal(proof.adapter_generation, adapterGeneration);
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace, { mode: 0o700 });
    const session = await socket.request("session.create", {
      model: MODEL,
      provider: "custom",
      cwd: workspace,
    });
    assert.equal(typeof session.session_id, "string");
    await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "SGH managed held first",
    });
    await wait(() => held && requests.length === 1, "owned first model");
    proof = await status();
    assert.equal(proof.snapshot.running, 1);
    assert.equal(proof.snapshot.active_model_turns, 1);
    const identity = proof.snapshot.active_model_identities[0];
    assert.equal(identity.ui_session_id, session.session_id);
    assert.equal(typeof identity.runtime_session_id, "string");
    assert(identity.runtime_session_id);
    assert(identity.task_id && identity.turn_id);
    const queued = await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "SGH managed queued second",
      queued: true,
    });
    assert.equal(queued.status, "queued");
    proof = await socket.request("runtime.managed.pause", params(generation));
    assert.equal(proof.paused, true);
    assert.equal(proof.snapshot.running, 1);
    assert.equal(proof.snapshot.queued, 1);
    assert.equal(proof.snapshot.unknown_queued, 0);
    assert.equal(proof.snapshot.idle, false);
    await assert.rejects(
      socket.request("prompt.submit", {
        session_id: session.session_id,
        text: "must not enter paused Host",
        queued: true,
      }),
      /retiring|MANAGED_ADMISSION_PAUSED/,
    );
    assert.equal(requests.length, 1);
    held();
    await wait(() => requests.length === 2, "pre-admitted queue drains");
    await wait(async () => {
      proof = await status();
      return proof.snapshot.complete && proof.snapshot.idle;
    }, "actual paused drain settles");
    assert.equal(proof.snapshot.running, 0);
    assert.equal(proof.snapshot.queued, 0);
    assert.equal(proof.snapshot.active_model_turns, 0);
    assert.equal(proof.snapshot.active_work, 0);
    assert.equal(proof.paused, true);
    assert.equal(proof.adapter_generation, adapterGeneration);
    await socket.request("runtime.managed.resume", params(generation));
    await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "SGH managed ordinary after resume",
    });
    await wait(() => requests.length === 3, "ordinary resume model");
    await wait(async () => {
      proof = await status();
      return proof.snapshot.complete && proof.snapshot.idle;
    }, "ordinary turn complete");
    const second = spawn(candidate.launch.executable, args, {
      cwd: candidate.runtimeRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let secondError = "";
    second.stdout.resume();
    second.stderr.on("data", (b) => {
      if (secondError.length < 65536) secondError += b.toString();
    });
    const code = await new Promise((r) => second.once("close", r));
    assert.notEqual(code, 0);
    assert(secondError.includes("MANAGED_WRITER_ALREADY_OWNED"));
    assert.equal(requests.length, 3);
    assert(!secondError.includes(controlToken));
    // Immutable adapter tamper cannot continue an otherwise authenticated turn.
    const eventOffset = events.length;
    const adapterFile = path.join(adapter, "transport.py");
    fs.chmodSync(adapterFile, 0o600);
    fs.appendFileSync(adapterFile, "\n# copied fixture mutation\n");
    await assert.rejects(status(), /MANAGED_(ADAPTER_HASH_MISMATCH|RUNTIME_MUTABLE)/);
    await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "SGH corrupted adapter must not reach model",
    });
    await wait(
      () =>
        events
          .slice(eventOffset)
          .some(
            (e) =>
              e.type === "message.complete" &&
              e.session_id === session.session_id &&
              e.payload?.status === "error",
          ),
      "tampered adapter terminal",
    );
    assert.equal(requests.length, 3);
    await assert.rejects(
      socket.request("runtime.managed.resume", params(generation)),
      /MANAGED_(ADAPTER_HASH_MISMATCH|RUNTIME_MUTABLE)/,
    );
    await assert.rejects(
      socket.request("prompt.submit", {
        session_id: session.session_id,
        text: "failed resume remains closed",
      }),
      /retiring|MANAGED_ADMISSION_PAUSED/,
    );
    assert.equal(requests.length, 3);
    socket.close();
    socket = null;
    await stopChild(host);
    host = null;
    // A modified runtime digest cannot cold-start even after the exact owned child exited.
    const originalDescriptor = JSON.parse(fs.readFileSync(descriptor));
    fs.writeFileSync(
      descriptor,
      JSON.stringify({ ...originalDescriptor, runtime_tree_sha256: "0".repeat(64) }),
    );
    const damaged = spawn(candidate.launch.executable, args, {
      cwd: candidate.runtimeRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let damagedError = "";
    damaged.stdout.resume();
    damaged.stderr.on("data", (b) => {
      if (damagedError.length < 65536) damagedError += b.toString();
    });
    assert.notEqual(await new Promise((r) => damaged.once("close", r)), 0);
    assert(damagedError.includes("MANAGED_RUNTIME_HASH_MISMATCH"));
    assert.equal(requests.length, 3);
    assert(!damagedError.includes(controlToken));
    // Without a private descriptor the same patched source preserves ordinary serve.
    const ordinaryHome = path.join(root, "ordinary-home");
    fs.mkdirSync(ordinaryHome, { mode: 0o700 });
    fs.copyFileSync(path.join(home, "config.yaml"), path.join(ordinaryHome, "config.yaml"));
    const ordinaryPort = await freePort();
    const ordinaryEnv = { ...env, HERMES_HOME: ordinaryHome };
    delete ordinaryEnv.SHOGGOTH_HERMES_MANAGED_CONTROL_FILE;
    hostError = "";
    host = spawn(
      candidate.launch.executable,
      [
        "-B",
        "-m",
        "hermes_cli.main",
        "serve",
        "--isolated",
        "--port",
        String(ordinaryPort),
        "--no-open",
      ],
      { cwd: candidate.runtimeRoot, env: ordinaryEnv, stdio: ["ignore", "pipe", "pipe"] },
    );
    host.stdout.resume();
    host.stderr.on("data", (b) => {
      if (hostError.length < 65536) hostError += b.toString();
    });
    await wait(async () => {
      const peer = new HermesGatewaySocket(
        { baseUrl: "http://127.0.0.1:" + ordinaryPort, token: sessionToken },
        { label: "ordinary-Hermes-no-private-descriptor", onEvent: (e) => events.push(e) },
      );
      try {
        await peer.ensureConnected();
        socket = peer;
        return true;
      } catch {
        peer.close();
        return false;
      }
    }, "ordinary no-descriptor Gateway");
    await assert.rejects(
      socket.request("runtime.managed.status", params(null)),
      /MANAGED_CONTROL_UNAVAILABLE/,
    );
    const normalSession = await socket.request("session.create", {
      model: MODEL,
      provider: "custom",
      cwd: workspace,
    });
    const normalOffset = events.length;
    await socket.request("prompt.submit", {
      session_id: normalSession.session_id,
      text: "SGH ordinary no-descriptor unchanged",
    });
    await wait(() => requests.length === 4, "ordinary no-descriptor model");
    await wait(
      () =>
        events
          .slice(normalOffset)
          .some(
            (e) =>
              e.type === "message.complete" &&
              e.session_id === normalSession.session_id &&
              e.payload?.status === "complete",
          ),
      "ordinary no-descriptor complete",
    );
    assert(!fs.existsSync(path.join(ordinaryHome, "shoggoth-managed-writer.fence")));
    for (const body of requests) {
      const text = JSON.stringify(body);
      for (const hidden of [controlToken, nonce, sessionToken, candidate.runtimeTreeSha256])
        assert(!text.includes(hidden), "private managed control leaked into model");
    }
    assert.deepEqual(sources(), sourceHashes, "Proof source changed during the actual run");
    const result = {
      version: 1,
      sourceHashes,
      verifiedAt: new Date().toISOString(),
      status: "PASS",
      sourceCommit: pins.hosts.hermes.hostVersion,
      inputTreeSha256: pins.hosts.hermes.inputTreeSha256,
      runtimeTreeSha256: candidate.runtimeTreeSha256,
      payloadManifestSha256: pins.hosts.hermes.payloadManifestSha256,
      python: pins.hosts.hermes.interpreter,
      nativeFiles: native.length,
      sourceGlobalWrites: 0,
      borrowedPython: false,
      candidatePreparation:
        process.env.SHOGGOTH_TEST_HERMES_MANAGED_FAST_COPY === "1"
          ? "CLONED_DEBUG_ONLY"
          : "PRODUCTION_MANAGER",
      modelRequests: requests.length,
      pausedBeforeModel: true,
      wrongTokenExpiredGenerationRefused: true,
      actualPrivatePidAndStart: true,
      heldOwnerIdentityVerified: true,
      preacceptedQueueDrainedWhilePaused: true,
      newPausedAdmissionZeroModel: true,
      adapterGenerationStable: true,
      exclusiveSecondWriterZeroModel: true,
      tamperedAdapterZeroModel: true,
      tamperedRuntimeDigestZeroModel: true,
      failedResumeRemainsClosed: true,
      ordinaryNoDescriptorUnchanged: true,
      privateControlsAbsentFromModel: true,
      scope:
        "Isolated sealed foreground serve/normal turns only; no product Supervisor or all Hermes ingress claim",
    };
    assert(
      !process.env.SHOGGOTH_TEST_HERMES_MANAGED_EVIDENCE_OUTPUT ||
        process.env.SHOGGOTH_TEST_HERMES_MANAGED_FAST_COPY !== "1",
      "Debug copy cannot write acceptance evidence",
    );
    if (process.env.SHOGGOTH_TEST_HERMES_MANAGED_EVIDENCE_OUTPUT)
      fs.writeFileSync(
        process.env.SHOGGOTH_TEST_HERMES_MANAGED_EVIDENCE_OUTPUT,
        JSON.stringify(result, null, 2) + "\n",
      );
    console.log(JSON.stringify(result));
  } catch (e) {
    console.error(e.stack);
    process.exitCode = 1;
  } finally {
    held?.();
    socket?.close();
    await stopChild(host);
    if (modelServer) await new Promise((r) => modelServer.close(r));
    loosen(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
