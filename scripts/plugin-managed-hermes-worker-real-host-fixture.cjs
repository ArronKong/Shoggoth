"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");
const { spawn } = require("node:child_process");
const { createManagedHermesHostSupervisor } = require("../app/managed-hermes-host-supervisor");
const {
  createManagedPluginHostRuntimeManager,
  snapshotRuntimeTree,
  hashFile,
} = require("../app/managed-plugin-host-runtime");
const { createManagedHermesHostClient } = require("../app/managed-hermes-host-client");
const { HermesGatewaySocket } = require("../app/core/hermes-gateway-rpc");
const pins = require("../app/managed-hermes-runtime-pins.json");
const ROOT = path.resolve(__dirname, ".."),
  MODEL = "managed-hermes-worker-local";
const FILES = [
  "app/managed-hermes-host-supervisor.js",
  "app/managed-hermes-host-worker.js",
  "app/managed-hermes-host-client.js",
  "app/managed-hermes-runtime-pins.json",
  "app/managed-plugin-host-runtime.js",
  "scripts/plugin-managed-hermes-worker-real-host-fixture.cjs",
  "scripts/plugin-managed-hermes-supervisor-unit.cjs",
  "scripts/plugin-managed-hermes-worker-unit.cjs",
  "resources/external-plugin-host-patches/" +
    pins.hosts.hermes.payloadRelative +
    "/" +
    pins.hosts.hermes.manifestFile,
];
const sources = () => Object.fromEntries(FILES.map((f) => [f, hashFile(path.join(ROOT, f))]));
const hashes = sources();
const root = fs.mkdtempSync("/private/tmp/sgh-hermes-worker-proof-");
fs.chmodSync(root, 0o700);
const input =
  process.env.SHOGGOTH_TEST_HERMES_MANAGED_INPUT ||
  "/private/tmp/shoggoth-hermes-test-candidate/input";
let client, second, socket, held, server, modelError;
const workers = [],
  requests = [],
  events = [],
  progress = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(fn, label, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (modelError) throw modelError;
    if (await fn()) return;
    await sleep(75);
  }
  throw Error(label + " timeout");
}
function loosen(d) {
  if (!fs.existsSync(d)) return;
  fs.chmodSync(d, 0o700);
  for (const x of fs.readdirSync(d, { withFileTypes: true }))
    if (x.isDirectory() && !x.isSymbolicLink()) loosen(path.join(d, x.name));
}
const last = (b) => {
  const c = b.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : JSON.stringify(c);
};
function reply(res, b) {
  if (res.destroyed || res.writableEnded) return;
  const msg = { role: "assistant", content: "Owned Hermes worker complete" };
  res.writeHead(200, { "content-type": b.stream ? "text/event-stream" : "application/json" });
  if (!b.stream)
    return res.end(
      JSON.stringify({
        id: "local-hermes-worker",
        object: "chat.completion",
        model: MODEL,
        choices: [{ index: 0, message: msg, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }),
    );
  for (const delta of [msg, {}])
    res.write(
      "data: " +
        JSON.stringify({
          id: "local-hermes-worker",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [{ index: 0, delta, finish_reason: delta.content ? null : "stop" }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
}
const factory = (file, options) => {
  const w = new Worker(file, options);
  workers.push(w);
  return w;
};
(async () => {
  assert.equal(process.argv.length, 2);
  try {
    assert.equal(fs.realpathSync(input), input);
    assert(input.startsWith("/private/tmp/sgh-hermes-managed-candidate-"));
    const tree = snapshotRuntimeTree(input);
    assert.equal(tree.sha256, pins.hosts.hermes.inputTreeSha256);
    const volume = fs.statfsSync(root);
    assert(
      Number(volume.bavail) * Number(volume.bsize) >= 2 * 1024 ** 3 + 2 * tree.bytes,
      "Disk preflight",
    );
    const state =
        process.env.SHOGGOTH_TEST_HERMES_WORKER_CANDIDATE_STATE || path.join(root, "manager"),
      hostState = path.join(root, "owned-host");
    if (process.env.SHOGGOTH_TEST_HERMES_WORKER_CANDIDATE_STATE) {
      assert(state.startsWith("/private/tmp/sgh-hermes-managed-candidate-"));
      assert.equal(fs.realpathSync(state), state);
      const origin = JSON.parse(fs.readFileSync(path.join(state, "fixture-owned-candidate.json")));
      assert.equal(origin.source, "production-manager-prepareCandidate");
      assert.equal(origin.runtimeTreeSha256, pins.hosts.hermes.outputTreeSha256);
    } else fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(hostState, { mode: 0o700 });
    const manager = createManagedPluginHostRuntimeManager({
      stateDir: state,
      resourcesRoot: path.join(ROOT, "resources/external-plugin-host-patches"),
      inputPins: pins,
    });
    const candidate = process.env.SHOGGOTH_TEST_HERMES_WORKER_CANDIDATE_STATE
      ? manager.getCandidate("hermes")
      : await manager.prepareCandidate({
          backendId: "hermes",
          sourceRoot: input,
          interpreterPath: path.join(input, "venv/bin/python"),
          architecture: "arm64",
        });
    assert.equal(candidate.runtimeTreeSha256, pins.hosts.hermes.outputTreeSha256);
    server = http.createServer((req, res) => {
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
          if (raw.length > 2000000) throw Error("body limit");
        }
        const b = JSON.parse(raw);
        requests.push(b);
        if (last(b).includes("worker held first")) {
          held = () => {
            reply(res, b);
            held = null;
          };
          return;
        }
        reply(res, b);
      })().catch((e) => {
        modelError = e;
        res.writeHead(500);
        res.end("rejected");
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const options = {
      stateDir: state,
      supervisorStateDir: hostState,
      serviceUserDataRoot: root,
      resourcesRoot: path.join(ROOT, "resources/external-plugin-host-patches"),
      adapterResourcesRoot: path.join(ROOT, "resources/external-plugin-adapters"),
      sourceRoot: input,
      interpreterPath: path.join(input, "venv/bin/python"),
      architecture: "arm64",
      hermesConfiguration: {
        model: {
          default: MODEL,
          provider: "custom",
          base_url: "http://127.0.0.1:" + server.address().port + "/v1",
          api_key: "fixture-only",
          api_mode: "chat_completions",
          context_length: 128000,
        },
      },
      workerFactory: factory,
    };
    client = createManagedHermesHostClient(options);
    client.onProgress((p) => progress.push(p));
    await client.ready;
    assert.equal(client.getStatus().ownership, "absent");
    assert.equal((await client.controller.getCandidate({})).candidateId, candidate.candidateId);
    const activated = await client.controller.activateCandidate({
      candidateId: candidate.candidateId,
      operationId: "hermes-worker-activate-one",
    });
    assert(activated.healthVerified);
    assert.equal(requests.length, 0);
    const firstEndpoint = client.getEndpoint(),
      firstStatus = client.getStatus();
    assert(firstEndpoint && firstStatus.selectionSupported);
    assert(firstStatus.identity.pid > 1);
    assert.equal(firstStatus.state, "running");
    await assert.rejects(
      client.request("prompt.submit", { session_id: "untrusted", text: "model bypass" }),
      (e) => e.code === "MANAGED_WORKER_METHOD_UNSUPPORTED",
    );
    await assert.rejects(
      client.request("runtime.managed.pause", { operationId: "bad", control_token: "forged" }),
      (e) => e.code === "MANAGED_WORKER_PARAMS_INVALID",
    );
    second = createManagedHermesHostClient(options);
    await second.ready;
    assert.equal(second.getStatus().ownership, "unknown");
    assert.equal(second.getEndpoint(), null);
    await assert.rejects(
      second.controller.stopOwned({ operationId: "must-not-kill-first", timeoutMs: 1000 }),
      (e) => e.code === "MANAGED_HERMES_WRITER_OWNER_UNKNOWN",
    );
    await assert.rejects(
      second.controller.activateCandidate({
        candidateId: candidate.candidateId,
        operationId: "must-not-start-second",
      }),
      (e) => e.code === "RUNTIME_WRITER_OWNER_UNKNOWN",
    );
    assert.equal(client.getStatus().identity.pid, firstStatus.identity.pid);
    assert.equal(requests.length, 0);
    await workers[1].terminate();
    second = null;
    socket = new HermesGatewaySocket(
      { baseUrl: firstEndpoint.baseUrl, token: firstEndpoint.token },
      { label: "owned-Hermes-worker-real-local", onEvent: (e) => events.push(e) },
    );
    await socket.ensureConnected();
    const session = await socket.request("session.create", {
      model: MODEL,
      provider: "custom",
      cwd: client.getExecution().workspace,
    });
    await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "worker held first",
    });
    await wait(() => held && requests.length === 1, "actual held first");
    await socket.request("prompt.submit", {
      session_id: session.session_id,
      text: "worker preaccepted second",
      queued: true,
    });
    const pause = await client.request("runtime.managed.pause", {
      operationId: "hermes-worker-manual-pause",
    });
    assert(pause.paused);
    assert.equal(pause.operation_id, "hermes-worker-manual-pause");
    assert.equal(pause.snapshot.running, 1);
    assert.equal(pause.snapshot.queued, 1);
    assert.equal(pause.snapshot.active_model_identities[0].ui_session_id, session.session_id);
    assert(
      pause.snapshot.active_model_identities[0].task_id &&
        pause.snapshot.active_model_identities[0].turn_id,
    );
    assert.equal(client.getEndpoint(), null);
    await assert.rejects(
      socket.request("prompt.submit", {
        session_id: session.session_id,
        text: "must reject paused",
        queued: true,
      }),
      /retiring|MANAGED_ADMISSION_PAUSED/,
    );
    await assert.rejects(
      client.controller.stopOwned({ operationId: "bounded-busy-stop", timeoutMs: 100 }),
      (e) => ["MANAGED_HERMES_DEADLINE_EXPIRED", "MANAGED_HERMES_RPC_TIMEOUT"].includes(e.code),
    );
    assert.equal(client.getEndpoint(), null);
    assert.equal(client.getStatus().identity.pid, firstStatus.identity.pid);
    assert.equal(requests.length, 1);
    held();
    await wait(() => requests.length === 2, "preaccepted queue model");
    await wait(async () => {
      const p = await client.request("runtime.managed.status", {
        operationId: "actual-drain-check",
      });
      return p.snapshot.complete && p.snapshot.idle;
    }, "actual queue drain");
    socket.close();
    socket = null;
    const stopped = await client.controller.stopOwned({
      operationId: "known-exit-one",
      timeoutMs: 15000,
    });
    assert.equal(stopped.ownership, "absent");
    const dataRoot = stopped.dataRoot;
    const originalFence = fs.readFileSync(path.join(dataRoot, "shoggoth-managed-writer.fence"));
    const known = JSON.parse(fs.readFileSync(path.join(dataRoot, "parent-writer.json")));
    assert.equal(known.phase, "known_exited");
    assert.equal(known.identity.pid, firstStatus.identity.pid);
    await client.close({ operationId: "close-known-one", timeoutMs: 15000 });
    client = null;
    // An actual unowned native flock holder is not inferred absent from known_exit JSON.
    const holder = spawn(
      candidate.launch.executable,
      [
        "-I",
        "-B",
        "-c",
        'import fcntl,os,sys,time; f=os.open(sys.argv[1],os.O_RDWR); fcntl.flock(f,fcntl.LOCK_EX); print("held",flush=True); time.sleep(60)',
        path.join(dataRoot, "shoggoth-managed-writer.fence"),
      ],
      {
        env: { PATH: "/usr/bin:/bin", PYTHONDONTWRITEBYTECODE: "1" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let holderReady = false;
    holder.stdout.on("data", () => {
      holderReady = true;
    });
    try {
      await wait(() => holderReady, "actual unknown flock ready");
      const supervisor = createManagedHermesHostSupervisor({
        stateDir: hostState,
        serviceUserDataRoot: root,
        adapterResourcesRoot: options.adapterResourcesRoot,
        getHermesConfiguration: () => options.hermesConfiguration,
      });
      const context = {
        backendId: "hermes",
        operationId: "refuse-native-flock-holder",
        nonce: crypto.randomBytes(32).toString("hex"),
        candidate,
        deadlineAt: Date.now() + 15000,
        signal: new AbortController().signal,
        assertCurrent() {},
      };
      const lease = await supervisor.controller.acquireDrain(context);
      const fence = await supervisor.controller.claimExclusiveDataFence(context);
      try {
        await assert.rejects(
          supervisor.controller.startPaused(context),
          (e) => e.code === "MANAGED_HERMES_PYTHON_FENCE_BUSY",
        );
        assert.equal(supervisor.getStatus().identity, null);
        assert.equal(holder.exitCode, null);
        assert.deepEqual(
          fs.readFileSync(path.join(dataRoot, "shoggoth-managed-writer.fence")),
          originalFence,
        );
        assert.equal(requests.length, 2);
      } finally {
        await fence.release(context);
        await lease.release(context);
      }
    } finally {
      holder.kill("SIGTERM");
      await new Promise((r) => holder.once("close", r));
    }
    // Unknown persisted fence never authorizes a new writer or adoption.
    fs.writeFileSync(
      path.join(dataRoot, "shoggoth-managed-writer.fence"),
      JSON.stringify({
        version: 1,
        data_root: dataRoot,
        runtime_root: candidate.runtimeRoot,
        nonce: "0".repeat(64),
      }),
    );
    second = createManagedHermesHostClient(options);
    await second.ready;
    assert.equal(second.getStatus().ownership, "unknown");
    assert.equal((await second.controller.recover({})).adoptionSupported, false);
    await assert.rejects(
      second.controller.activateCandidate({
        candidateId: candidate.candidateId,
        operationId: "unknown-fence-refuse",
      }),
      (e) => e.code === "RUNTIME_WRITER_OWNER_UNKNOWN",
    );
    assert.equal(requests.length, 2);
    await workers.at(-1).terminate();
    second = null;
    fs.writeFileSync(path.join(dataRoot, "shoggoth-managed-writer.fence"), originalFence);
    // Accurate known exit allows a fresh owned Writer, never adopting the old PID.
    client = createManagedHermesHostClient(options);
    await client.ready;
    assert.equal(client.getStatus().ownership, "absent");
    await client.controller.activateCandidate({
      candidateId: candidate.candidateId,
      operationId: "hermes-worker-restart-two",
    });
    const restarted = client.getStatus(),
      endpoint = client.getEndpoint();
    assert(endpoint);
    assert.notEqual(restarted.identity.pid, firstStatus.identity.pid);
    assert.notEqual(restarted.identity.nonce, firstStatus.identity.nonce);
    assert.notEqual(restarted.generation, firstStatus.generation);
    assert.equal(requests.length, 2);
    socket = new HermesGatewaySocket(
      { baseUrl: endpoint.baseUrl, token: endpoint.token },
      { label: "restarted-owned-Hermes-worker", onEvent: (e) => events.push(e) },
    );
    await socket.ensureConnected();
    const next = await socket.request("session.create", {
      model: MODEL,
      provider: "custom",
      cwd: client.getExecution().workspace,
    });
    await socket.request("prompt.submit", {
      session_id: next.session_id,
      text: "worker actual normal after owned restart",
    });
    await wait(() => requests.length === 3, "new owned normal model");
    await wait(
      () =>
        events.some(
          (e) =>
            e.type === "message.complete" &&
            e.session_id === next.session_id &&
            e.payload?.status === "complete",
        ),
      "normal restarted complete",
    );
    socket.close();
    socket = null;
    await client.close({ operationId: "final-owned-close", timeoutMs: 15000 });
    assert.equal(client.getStatus().state, "closed");
    client = null;
    assert(
      progress.every(
        (p) =>
          !JSON.stringify(p).includes(root) &&
          !Object.hasOwn(p, "token") &&
          !Object.hasOwn(p, "identity") &&
          !Object.hasOwn(p, "endpoint"),
      ),
    );
    for (const b of requests) {
      const text = JSON.stringify(b);
      for (const value of [
        firstEndpoint.token,
        endpoint.token,
        firstStatus.identity.nonce,
        restarted.identity.nonce,
        pins.hosts.hermes.outputTreeSha256,
      ])
        assert(!text.includes(value), "private value entered model");
    }
    assert.deepEqual(sources(), hashes);
    const result = {
      version: 1,
      verifiedAt: new Date().toISOString(),
      status: "PASS",
      sourceHashes: hashes,
      runtimeTreeSha256: candidate.runtimeTreeSha256,
      inputTreeSha256: tree.sha256,
      actualPrivateWorker: true,
      productionCandidateCopies: process.env.SHOGGOTH_TEST_HERMES_WORKER_CANDIDATE_STATE ? 0 : 1,
      reusedFrozenProductionCandidate: !!process.env.SHOGGOTH_TEST_HERMES_WORKER_CANDIDATE_STATE,
      modelRequests: requests.length,
      actualPausedHealthAndResume: true,
      actualCoreTurnIdentity: true,
      heldBusyStopBounded: true,
      preacceptedQueueDrained: true,
      unknownWriterNoAdoptKillOrSecondStart: true,
      unknownPersistentFenceRefused: true,
      actualUnknownNativeFlockNotSignaledOrOverwritten: true,
      knownExitPersistentNonceRotated: true,
      actualRestartFreshPidAndGeneration: true,
      actualOwnedClose: true,
      privateProgressScrubbed: true,
      privateControlsAbsentFromModel: true,
      globalWrites: 0,
      scope:
        "Dedicated Supervisor/Worker/Client normal isolated serve lifecycle; no Backend/UI/Service business or all auxiliary ingress claim",
    };
    if (process.env.SHOGGOTH_TEST_HERMES_WORKER_EVIDENCE_OUTPUT)
      fs.writeFileSync(
        process.env.SHOGGOTH_TEST_HERMES_WORKER_EVIDENCE_OUTPUT,
        JSON.stringify(result, null, 2) + "\n",
      );
    console.log(JSON.stringify(result));
  } catch (e) {
    console.error(e.stack);
    process.exitCode = 1;
  } finally {
    held?.();
    socket?.close();
    if (client)
      await client.close({ operationId: "fixture-cleanup", timeoutMs: 60000 }).catch((e) => {
        console.error(e.code);
      });
    for (const w of workers) await w.terminate();
    if (server) await new Promise((r) => server.close(r));
    loosen(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
