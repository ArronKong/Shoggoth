"use strict";
// Run with --opencode to exercise the pinned OpenCode build instead.
// Real Shoggoth Service RPC, account admission, WorkDispatcher, local
// CLI and Seatbelt writer. Only a loopback model, throwaway API
// key and empty MCP catalogue. The dialog and visible DOM are fixture
// responses. Both private socket protocols and the native CLI are real.
// Never uses an installed account, project or key.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
const { createFederationHostServer } = require("../app/federation-host-server");
const { registerDesktopDeferredWriteIpc } = require("../app/desktop-deferred-write-ipc");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { createInspirationService } = require("./fixtures/inspiration-service-fixture.cjs");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { PROTOCOL_VERSION } = require("../app/agent-service/server");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const openCode = process.argv.includes("--opencode");
const runtime = openCode ? "opencode" : "pi";
const flag = openCode ? "SHOGGOTH_OPENCODE_DEFER_WRITE" : "SHOGGOTH_PI_DEFER_WRITE";
const {
  NATIVE_OPENCODE_RUNTIME_ACCOUNT_ID,
  NATIVE_PI_RUNTIME_ACCOUNT_ID,
} = require("../app/agent-service/runtime-account");
const account = openCode ? NATIVE_OPENCODE_RUNTIME_ACCOUNT_ID : NATIVE_PI_RUNTIME_ACCOUNT_ID;
const Host = openCode
  ? require("../app/agent-service/opencode-runtime-host").OpenCodeRuntimeHost
  : require("../app/agent-service/pi-runtime-host").PiRuntimeHost;
const bin = fs.realpathSync(
  openCode
    ? process.env.SHOGGOTH_TEST_OPENCODE || "/opt/homebrew/bin/opencode"
    : process.env.SHOGGOTH_TEST_PI || path.join(process.env.HOME, ".local/bin/pi"),
);

function model(plan) {
  return http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      return res.end();
    }
    const request = JSON.parse(text);
    if (plan.hold && request.tools?.length) {
      plan.started();
      await plan.hold;
    }
    const use =
      plan.args &&
      request.tools?.some((tool) => tool.function.name === "write") &&
      !request.messages.some((m) => m.role === "tool");
    const chunk = (delta, finish_reason = null) => ({
      id: "test",
      object: "chat.completion.chunk",
      created: 1,
      model: "controlled",
      choices: [{ index: 0, delta, finish_reason }],
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const delta = use
      ? {
          tool_calls: [
            {
              id: "call_" + randomUUID(),
              index: 0,
              type: "function",
              function: {
                name: "write",
                arguments: JSON.stringify({
                  [openCode ? "filePath" : "path"]: plan.args.file_path,
                  content: plan.args.content,
                }),
              },
            },
          ],
        }
      : { content: "ok" };
    res.write("data: " + JSON.stringify(chunk({ role: "assistant", ...delta })) + "\n\n");
    res.write("data: " + JSON.stringify(chunk({}, use ? "tool_calls" : "stop")) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
}
test("native " +
  runtime +
  " refuses one Write, exits, and a new Service readmits exactly one confirmed file creation", {
  timeout: openCode ? 180000 : 90000,
}, async (t) => {
  const root = fs.mkdtempSync("/private/tmp/sg-appr-"),
    workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { mode: 0o700 });
  const plan = {},
    provider = model(plan);
  let service,
    paths,
    key = "test-" + randomUUID(),
    offset = 0;
  const children = [],
    revoked = [],
    dialogs = [],
    refusals = [];
  let federation,
    backend,
    bridge,
    submit,
    response = 1,
    visible = true;
  const frame = { url: "http://127.0.0.1:9000/#/chat" };
  const win = {
    isVisible: () => true,
    isFocused: () => true,
    webContents: { mainFrame: frame, executeJavaScriptInIsolatedWorld: async () => visible },
  };
  // Local authenticated encryption fixture. No OS Keychain or account access.
  const secret = randomBytes(32);
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", secret, iv);
      return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const cipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    },
  };
  const stop = async () => {
    bridge?.dispose();
    await federation?.stop();
    await backend?.stop();
    await service?.stop();
  };
  const previous = process.env[flag];
  process.env[flag] = "1";
  t.after(async () => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
    provider.closeAllConnections();
    provider.close();
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) =>
    provider.on("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const port = provider.address().port;
  const home = openCode ? path.join(root, ".config", "opencode") : path.join(root, ".pi", "agent");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const configure = () =>
    openCode
      ? fs.writeFileSync(
          path.join(home, "opencode.json"),
          JSON.stringify({
            model: "fixture/controlled",
            small_model: "fixture/controlled",
            enabled_providers: ["fixture"],
            provider: {
              fixture: {
                npm: "@ai-sdk/openai-compatible",
                options: { apiKey: key, baseURL: "http://127.0.0.1:" + port + "/v1" },
                models: {
                  controlled: { name: "Controlled", limit: { context: 32000, output: 512 } },
                },
              },
            },
          }),
          { mode: 0o600 },
        )
      : fs.writeFileSync(
          path.join(home, "models.json"),
          JSON.stringify({
            providers: {
              fixture: {
                baseUrl: "http://127.0.0.1:" + port + "/v1",
                api: "openai-completions",
                apiKey: key,
                models: [
                  {
                    id: "controlled",
                    name: "Controlled",
                    reasoning: false,
                    input: ["text"],
                    contextWindow: 32000,
                    maxTokens: 512,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                  },
                ],
              },
            },
          }),
          { mode: 0o600 },
        );
  configure();
  if (!openCode)
    fs.writeFileSync(
      path.join(home, "settings.json"),
      JSON.stringify({ defaultProvider: "fixture", defaultModel: "controlled" }),
      { mode: 0o600 },
    );
  const relay = path.join(root, "catalog-relay.cjs");
  fs.writeFileSync(
    relay,
    `"use strict"; const readline = require("node:readline");
    readline.createInterface({input: process.stdin}).on("line", line => { const m=JSON.parse(line);
      if(m.id===undefined)return; const result=m.method==="initialize"?{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"isolated-empty-catalog",version:"1"}}:m.method==="tools/list"?{tools:[]}:null;
      process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n"); });`,
    { mode: 0o600 },
  );
  const env = {
    HOME: root,
    TMPDIR: root,
    PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
    LANG: "C.UTF-8",
  };
  const sandbox = openCode
    ? '(version 1)(allow default)(deny network*)(allow network-inbound network-bind (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:' +
      port +
      '"))(deny file-read-data file-write* (subpath "/Users"))(allow file-read-data (subpath ' +
      JSON.stringify(path.resolve(__dirname, "../resources/opencode")) +
      ") (literal " +
      JSON.stringify(process.execPath) +
      "))"
    : '(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:' +
      port +
      '"))(deny file-read-data file-write* (subpath "/Users"))(allow file-read-data (subpath ' +
      JSON.stringify(path.resolve(bin, "../../../../..")) +
      ") (subpath " +
      JSON.stringify(path.resolve(__dirname, "../resources/pi")) +
      ") (literal " +
      JSON.stringify(process.execPath) +
      "))";
  const start = async () => {
    ({ service, paths } = createInspirationService(root, {
      isolatedHome: true,
      serviceOptions: {
        safeStorage,
        [openCode ? "openCodeBinaryPath" : "piBinaryPath"]: bin,
        runtimeStorageHomedir: () => root,
        parentEnv: env,
        autoSparkNotes: false,
        prewarmMcpAuth: false,
        now: () => Date.now() + offset,
        setCronTimer: () => 1,
        clearCronTimer() {},
      },
    }));
    const pool = openCode ? service.openCodeRuntimePool : service.piRuntimePool;
    pool.hostFactory = (options) => {
      const host = new Host({
        ...options,
        mcpGateIssuer: {
          reserveMcpServer() {
            return {
              reservationId: randomUUID(),
              command: process.execPath,
              args: [relay],
              env: [],
            };
          },
          bindMcpServer() {},
          revokeMcpServer({ reservationId }) {
            revoked.push(reservationId);
          },
        },
        spawnProcess(command, args, settings) {
          const route =
            settings.env.SHOGGOTH_PI_SECRET_PROJECTION ||
            settings.env.SHOGGOTH_OPENCODE_SECRET_PROJECTION;
          const url = route && new URL(route);
          if (url) assert.equal(url.hostname, "127.0.0.1");
          const child = spawn(
            "/usr/bin/sandbox-exec",
            [
              "-p",
              sandbox +
                (url ? '(allow network-outbound (remote ip "localhost:' + url.port + '"))' : ""),
              command,
              ...args,
            ],
            settings,
          );

          if (openCode ? args[0] === "serve" && options.mcpExecutionRunId : command === "/bin/sh")
            children.push(child);
          return child;
        },
      });
      if (openCode && options.mcpExecutionRunId) {
        const init = host.initialize.bind(host);
        host.initialize = async () => {
          await init();
          const request = host.client.request.bind(host.client);
          host.client.request = async (...args) => {
            const result = await request(...args);
            if (args[1].startsWith("/permission/") && result.data === true) refusals.push(args[2]);
            return result;
          };
          return host;
        };
      }
      return host;
    };
    await service.start();
    const registry = new BackendRegistry();
    backend = new ShoggothBackend({
      paths,
      pollIntervalMs: 50,
      readinessIntervalMs: 10,
      readinessTimeoutMs: 5000,
    });
    registry.register(backend);
    assert.equal((await registry.start()).get(backend.id), true);
    bridge = registerDesktopDeferredWriteIpc({
      ipcMain: {
        handle(_name, handler) {
          submit = handler;
        },
        removeHandler() {},
      },
      getMainWindow: () => win,
      getUiOrigin: () => "http://127.0.0.1:9000",
      getRegistry: () => registry,
      getLocale: () => "zh-CN",
      dialog: {
        async showMessageBox(_, options) {
          dialogs.push(options);
          return { response };
        },
      },
    });
    federation = createFederationHostServer({
      paths,
      registry,
      checkFollowUpApproval: bridge.checkApproval,
    });
    await federation.start();
  };
  const rpc = (method, params) =>
    requestService(
      paths,
      { token: readClientToken(paths), version: PROTOCOL_VERSION, method, params },
      { timeoutMs: 20000 },
    );
  const list = async () => (await rpc("connector.mcp.approvals.list", {})).items;
  const payload = ({ requestId, argumentDigest }, approved = true) => ({
    requestId,
    argumentDigest,
    approved,
  });
  const decide = (card, approved) =>
    submit({ sender: win.webContents, senderFrame: frame }, payload(card, approved));
  await start();
  const profileId = DEFAULT_AGENT_PROFILE_ID;
  const { binding } = service.productStore.addAgentRuntimeBinding(
    profileId,
    {
      runtime,
      runtimeAccountId: account,
    },
    { operationId: randomUUID() },
  );
  const run = async (name, live = false) => {
    const session = service.chatSessionStore.createSession({
      operationId: randomUUID(),
      profileId,
      defaultBindingId: binding.id,
      workspace,
      permissionMode: "request-approval",
      createdAt: Date.now(),
    });
    plan.args = name
      ? { file_path: path.join(workspace, name), content: "原文\nsecond line\n" }
      : null;
    const { run } = await rpc("chat.send", {
      operationId: randomUUID(),
      sessionKey: session.sessionKey,
      prompt: name ? "Create " + name : "Reply ok",
      createdAt: Date.now(),
    });
    let current;
    for (let i = 0; i < 300; i++) {
      current = service.workDispatcher.getRun(run.id);
      if (!["queued", "starting", "running"].includes(current?.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (live) {
      assert.equal(current.status, "waiting_approval");
      assert.ok(!(await list()).some((item) => item.sessionId === session.sessionKey));
      const before = refusals.length;
      await service.workRunCoordinator.respondApproval({
        operationId: randomUUID(),
        runId: current.id,
        requestId: current.waitingRequestId,
        choice: "deny",
      });
      if (openCode) {
        // 1.19.6 can go idle after explicit rejection with no final assistant
        // message. Confirm the actual refusal, then cancel this fixture turn.
        for (let i = 0; i < 150 && refusals.length === before; i++)
          await new Promise((resolve) => setTimeout(resolve, 40));
        assert.deepEqual(refusals.slice(before), [{ reply: "reject" }]);
        await service.workRunCoordinator.abort({
          operationId: randomUUID(),
          runId: current.id,
          sessionKey: session.sessionKey,
        });
        assert.equal(service.workDispatcher.getRun(current.id).status, "canceled");
        assert.ok(!fs.existsSync(plan.args.file_path));
        return;
      }
      for (let i = 0; i < 150 && current.status !== "completed"; i++) {
        current = service.workDispatcher.getRun(run.id);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      assert.equal(current.status, "completed");
      assert.ok(!fs.existsSync(plan.args.file_path));
      return;
    }
    assert.equal(current.status, "completed", JSON.stringify(current));
    if (!name) return;
    let pending;
    for (let i = 0; i < 50 && !pending; i++) {
      pending = (await list()).find((item) => item.sessionId === session.sessionKey);
      if (!pending) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.ok(pending);
    assert.equal(pending.sessionId, session.sessionKey);
    assert.equal(pending.backendId, "shoggoth");
    assert.equal(pending.serverId, runtime);
    assert.deepEqual(JSON.parse(pending.argumentsPreview), plan.args);
    assert.equal(fs.existsSync(plan.args.file_path), false);
    assert.equal(service.runtimeAccountAdmission.read(account).active, 0);
    assert.equal(service.workRunCoordinator.getMemoryStats().pendingRequests, 0);
    return pending;
  };
  const card = await run("test.txt");
  if (openCode) assert.deepEqual(refusals, [{ reply: "reject" }]);
  assert.ok(
    children.length && children.every((child) => child.exitCode !== null || child.signalCode),
  );
  assert.ok(revoked.length);
  assert.equal(service.workRunCoordinator.hostCapabilityIssuer.activeCount, 0);
  assert.equal(service.workRunCoordinator.hookWorkspaceWriters.runs.size, 0);
  if (openCode)
    for (const child of children)
      assert.throws(() => process.kill(-child.pid, 0), { code: "ESRCH" });
  const dir = path.join(paths.stateDir, "deferred-approvals");
  const bytes = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]));
  assert.ok(!bytes.includes("second line") && !bytes.includes(workspace));
  const started = new Promise((resolve) => {
    plan.started = resolve;
  });
  let release;
  plan.hold = new Promise((resolve) => {
    release = resolve;
  });
  const peer = run("peer.txt");
  try {
    await Promise.race([peer, started]);
    assert.equal(service.runtimeAccountAdmission.read(account).active, 1);
    assert.equal((await decide(card)).code, "MCP_EXTERNAL_CAPACITY");
    assert.equal(service.runtimeAccountAdmission.read(account).active, 1);
    assert.ok(!fs.existsSync(path.join(workspace, "test.txt")));
  } finally {
    release();
    plan.hold = null;
    await peer;
  }
  const other = await peer;
  assert.notEqual(other.sessionId, card.sessionId);
  assert.equal((await decide(other)).ok, true);
  assert.equal(fs.readFileSync(path.join(workspace, "peer.txt"), "utf8"), "原文\nsecond line\n");
  assert.ok(!fs.existsSync(path.join(workspace, "test.txt")));
  assert.deepEqual(await list(), [card]);
  dialogs.length = 0;
  await stop();
  await start();
  const [restored] = await list();
  assert.ok(restored);
  assert.notEqual(restored.requestId, card.requestId);
  assert.equal((await decide(card)).ok, false);
  assert.equal((await decide({ ...restored, argumentDigest: "0".repeat(64) })).ok, false);
  await assert.rejects(rpc("connector.mcp.approvals.resolve", payload(restored, false)), {
    code: "MCP_REQUEST_ACCESS_DENIED",
  });
  await assert.rejects(rpc("connector.mcp.approvals.resolve", payload(restored)), {
    code: "MCP_REQUEST_ACCESS_DENIED",
  });
  visible = false;
  assert.equal((await decide(restored)).ok, false);
  visible = true;
  assert.equal(dialogs.length, 0);
  response = 0;
  assert.equal((await decide(restored)).code, "USER_CANCELED");
  assert.equal(dialogs[0].defaultId, 0);
  assert.ok(dialogs[0].message.includes(openCode ? "OpenCode" : "Pi"));
  assert.ok(
    dialogs[0].detail.includes("原文\nsecond line\n") && dialogs[0].detail.includes(workspace),
  );
  assert.ok(!fs.existsSync(path.join(workspace, "test.txt")));
  response = 1;
  const decisions = await Promise.all([decide(restored), decide(restored)]);
  assert.equal(decisions.filter((item) => item.ok).length, 1, JSON.stringify(decisions));
  assert.equal(fs.readFileSync(path.join(workspace, "test.txt"), "utf8"), "原文\nsecond line\n");
  assert.equal((await decide(restored)).ok, false);
  assert.deepEqual(await list(), []);
  assert.equal(service.runtimeAccountAdmission.read(account).active, 0);
  assert.equal(service.workRunCoordinator.hostCapabilityIssuer.activeCount, 0);
  assert.equal(service.workRunCoordinator.hookWorkspaceWriters.runs.size, 0);
  await run("AGENTS.md", true);
  const denied = await run("deny.md");
  assert.equal((await decide(denied, false)).ok, true);
  assert.equal((await decide(denied)).ok, false);
  assert.ok(!fs.existsSync(plan.args.file_path));
  const changed = await run("permission.txt");
  service.chatSessionStore.setPermissionMode(changed.sessionId, "auto-review");
  assert.equal((await decide(changed)).ok, false);
  assert.ok(!fs.existsSync(plan.args.file_path));
  const redirected = await run("redirect.md");
  const outside = path.join(root, "outside.md");
  fs.symlinkSync(outside, plan.args.file_path);
  assert.equal((await decide(redirected)).ok, false);
  assert.ok(!fs.existsSync(outside));
  const replaced = await run("replaced.txt");
  fs.renameSync(workspace, workspace + "-old");
  fs.mkdirSync(workspace, { mode: 0o700 });
  assert.equal((await decide(replaced)).ok, false);
  assert.ok(!fs.existsSync(plan.args.file_path));
  const revokedKey = await run("key.md");
  key = "changed-" + randomUUID();
  configure();
  assert.equal((await decide(revokedKey)).ok, false);
  assert.ok(!fs.existsSync(plan.args.file_path));
  const expired = await run("expired.md");
  offset = expired.expiresAt - Date.now() + 1000;
  assert.equal((await decide(expired)).ok, false);
  assert.ok(!fs.existsSync(plan.args.file_path));
  assert.deepEqual(await list(), []);
});
