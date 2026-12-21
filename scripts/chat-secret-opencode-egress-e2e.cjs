"use strict";
// Real OpenCode + production Host/Adapter, synthetic values and loopback model.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const { randomUUID } = require("node:crypto");
const { RuntimeAccountResolver } = require("../app/agent-service/runtime-account-resolver");
const {
  DEFAULT_RUNTIME_ACCOUNTS,
  NATIVE_OPENCODE_RUNTIME_ACCOUNT_ID,
} = require("../app/agent-service/runtime-account");
const { OpenCodeRuntimeHost } = require("../app/agent-service/opencode-runtime-host");
const { OpenCodeRuntimeAdapter } = require("../app/agent-service/opencode-runtime-adapter");
const { TemporarySecretStore } = require("../app/agent-service/temporary-secret-store");
const { ModelSecretProjection } = require("../app/agent-service/model-secret-projection");
const { ModelSecretGateway } = require("../app/agent-service/model-secret-gateway");
const { rejectingModelProxy } = require("./fixtures/rejecting-model-proxy.cjs");
async function main() {
  const direct = process.argv.includes("--direct");
  const large = process.argv.includes("--large-output");
  if (direct) assert.equal(require("../app/core/chat-privacy.json").enabled, false);
  let originalMode = false;
  const autoDetect = !process.argv.includes("--manual-secrets");
  const root = fs.mkdtempSync("/private/tmp/sg-opencode-secret-"),
    paths = { trustedRoot: root, stateDir: path.join(root, "state") };
  for (const name of ["home", "workspace", "state", "data", "config", "config/opencode"])
    fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  const workspace = path.join(root, "workspace"),
    outputSecret = "SyntheticNativeOutput987",
    requests = [],
    approvals = [];
  const newsRow = "] / 解开谷物保存的低碳密码 / 11-10 11:08";
  const ordinaryExample = "Example syntax: password: ordinary-example.";
  const secrets = await new TemporarySecretStore({
    paths,
    autoDetect,
    cryptoBroker: {
      encrypt: async (bytes) => Buffer.from(bytes).reverse(),
      decrypt: async (bytes) => Buffer.from(bytes).reverse(),
    },
  }).open();
  const diagnostics = [],
    terminals = [];
  const gateway = new ModelSecretGateway({
    projection: new ModelSecretProjection({ secrets }),
    onDiagnostic: (event) => diagnostics.push(event),
  });

  let disconnect = true,
    busy = 1,
    followupAttempts = 0;
  const handle = gateway.handle.bind(gateway);
  gateway.handle = async (req, res) => {
    // Cut the real loopback socket after the native tool has written its
    // receipt, before the follow-up can reach the local model.
    if (
      disconnect &&
      req.url.endsWith("/project") &&
      fs.existsSync(path.join(workspace, "count"))
    ) {
      disconnect = false;
      req.destroy();
      return;
    }
    return handle(req, res);
  };
  const strictProjection = gateway.projection.project.bind(gateway.projection);
  gateway.projection.project = (...args) => {
    if (originalMode)
      throw Object.assign(Error("synthetic masking failure"), { code: "SECRET_MEDIA_UNAVAILABLE" });
    if (args[1].messages?.some((message) => message.role === "tool")) {
      followupAttempts++;
      if (busy > 0) {
        busy--;
        throw Object.assign(Error("private diagnostic must stay local"), {
          code: "SECRET_MODEL_GATEWAY_BUSY",
        });
      }
    }
    return strictProjection(...args);
  };
  fs.writeFileSync(
    path.join(workspace, "fixture.cjs"),
    `
const fs = require("node:fs");
fs.appendFileSync("count", "1");
${large ? 'console.log(("Z".repeat(127) + "\\n").repeat(2048));' : ""}
console.log(${JSON.stringify(`password: ${outputSecret}`)});
console.log("Public receipt: receipt-17");
console.log(${JSON.stringify(newsRow)});
console.log(${JSON.stringify(ordinaryExample)});
${large ? "setTimeout(() => {}, 450);" : ""}
`,
  );
  let providerError,
    noTool = false,
    host,
    adapter,
    followup = false,
    verified = false,
    proxy,
    toolBytes;
  const modelServer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers["x-shoggoth-local-model-session"], undefined);
      assert.equal(req.headers["x-shoggoth-projection-retry"], undefined);
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(body);
      if (!direct && !originalMode)
        assert(!raw.includes(outputSecret), "native tool output reached provider");
      if (originalMode)
        assert(raw.includes("FallbackInput852"), "original reaches the custom model URL");
      if (!direct && !originalMode && !raw.includes("session-b-public"))
        assert(!raw.includes("123456"), "session credential reached provider");
      const bash = body.tools?.find((tool) => tool.function?.name === "bash");
      const hasResult = body.messages.some((message) => message.role === "tool");
      if (hasResult) {
        if (large) {
          const result = JSON.stringify(
            body.messages.find((message) => message.role === "tool").content,
          );
          toolBytes = Buffer.byteLength(result);
          const dir = path.join(root, "data/opencode/tool-output");
          const native = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name)));
          assert(
            native.some(
              (data) => data.length >= 256 * 1024 && data.includes("Public receipt: receipt-17"),
            ),
          );
          assert(result.includes("output truncated") && result.includes("Full output saved to:"));
          assert(toolBytes < 64 * 1024, "the native tool response must be bounded");
        }
        if (direct)
          assert(
            raw.includes(outputSecret) && raw.includes("123456"),
            "synthetic text must travel unchanged",
          );
        assert(raw.includes("Public receipt: receipt-17"));
        assert(
          raw.includes(newsRow),
          "a public news row reached the model with rewritten separators",
        );
        if (!autoDetect)
          assert(raw.includes(ordinaryExample), "unselected example text was rewritten");
        assert(
          !bash?.function.parameters?.$schema?.includes("SHOGGOTH_SECRET_"),
          "the Bash schema dialect was rewritten",
        );
        followup = true;
      }
      const execute = bash && !hasResult && !noTool;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (delta, finish_reason = null) =>
        res.write(
          `data: ${JSON.stringify({
            id: `fixture-${requests.length}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason }],
          })}\n\n`,
        );
      send(
        execute
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "native-once",
                  type: "function",
                  function: {
                    name: "bash",
                    arguments: JSON.stringify({
                      command: `${JSON.stringify(process.execPath)} fixture.cjs`,
                      description: "Run the local synthetic fixture once",
                    }),
                  },
                },
              ],
            }
          : { role: "assistant", content: "The saved operation is complete." },
      );
      send({}, execute ? "tool_calls" : "stop");
      res.end("data: [DONE]\n\n");
    } catch (error) {
      providerError = error;
      res.writeHead(500);
      res.end("local fixture rejected request");
    }
  });
  try {
    proxy = await rejectingModelProxy(process.argv.includes("--proxy"));
    await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
    const model = "secret-fixture/fixture";
    fs.writeFileSync(
      path.join(root, "config/opencode/opencode.json"),
      JSON.stringify({
        model,
        small_model: model,
        ...(direct
          ? {
              permission: { "*": "allow" },
              mcp: { unrelated: { type: "local", enabled: false, command: ["unrelated"] } },
            }
          : {}),
        enabled_providers: ["secret-fixture"],
        provider: {
          "secret-fixture": {
            npm: "@ai-sdk/openai-compatible",
            options: {
              apiKey: "synthetic-model-auth",
              baseURL: `http://127.0.0.1:${modelServer.address().port}/v1`,
            },
            models: { fixture: { name: "Fixture", limit: { context: 32000, output: 2048 } } },
          },
        },
      }),
    );
    const binding = {
      runtime: "opencode",
      runtimeProfileId: "secret-fixture",
      runtimeAccountId: NATIVE_OPENCODE_RUNTIME_ACCOUNT_ID,
    };
    const account = DEFAULT_RUNTIME_ACCOUNTS.find(
      (item) => item.id === NATIVE_OPENCODE_RUNTIME_ACCOUNT_ID,
    );
    const parentEnv = {
      PATH: process.env.PATH,
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_CONFIG_HOME: path.join(root, "config"),
      TMPDIR: root,
      ...proxy.env,
    };
    const resolver = new RuntimeAccountResolver({
      paths,
      parentEnv,
      homedir: path.join(root, "home"),
    });
    const environment = resolver.resolve(
      binding,
      account,
      process.env.SHOGGOTH_OPENCODE_TEST_BINARY
        ? { binaryPath: process.env.SHOGGOTH_OPENCODE_TEST_BINARY }
        : {},
    );
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "danger-full-access" };
    host = new OpenCodeRuntimeHost({
      paths,
      runtimeBinding: binding,
      runtimeEnvironment: environment,
      workspace,
      permissionPolicy,
      parentEnv,
      secretGateway: direct ? null : gateway,
      spawnProcess: (...args) => {
        if (direct && args[1][0] === "serve") {
          assert(args[1].includes("--pure"));
          assert.equal(args[2].env.SHOGGOTH_OPENCODE_SECRET_PROJECTION, undefined);
          assert.equal(args[2].env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
          assert.equal(args[2].env.OPENCODE_DISABLE_EXTERNAL_SKILLS, "1");
          assert.notEqual(args[2].env.HOME, path.join(root, "home"));
          const config = JSON.parse(
            fs.readFileSync(
              path.join(args[2].env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
              "utf8",
            ),
          );
          assert(!config.mcp && !config.permission && config.provider["secret-fixture"]);
        }
        const child = require("node:child_process").spawn(...args);
        child.stderr?.on("data", (bytes) =>
          fs.appendFileSync(path.join(root, "native-stderr.log"), bytes, { mode: 0o600 }),
        );
        return child;
      },
    });
    host.registerServerRequestHandler("item/commandExecution/requestApproval", async (input) => {
      approvals.push(input.toolName);
      assert(["bash", "external_directory"].includes(input.toolName));
      return { decision: "accept" };
    });
    await host.initialize();
    host.subscribe((event) => {
      if (event.type === "complete") terminals.push(event);
    });
    adapter = new OpenCodeRuntimeAdapter({
      runtimePool: { get: async () => host, stop: () => host.stop(), stopAll: () => host.stop() },
    });
    const runtime = await adapter.acquire(binding);
    const scope = { profileId: "fixture-agent", sessionId: "product-session-a" };
    if (!autoDetect)
      for (const text of ["123456", outputSecret]) {
        await secrets.prepare({
          scope,
          operationId: randomUUID(),
          text,
          selections: [{ start: 0, end: text.length }],
        });
      }
    const options = {
      model,
      cwd: workspace,
      permissionPolicy,
      ...(!direct ? { modelSecretScope: scope } : {}),
    };
    const { session } = await runtime.sessionStart({ ...options, source: "secret-session-a" });
    const run = async (sessionId, prompt, failure = false) => {
      const started = await runtime.turnStart({
        sessionId,
        operationId: randomUUID(),
        prompt,
        model,
        cwd: workspace,
        permissionPolicy,
      });
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        if (providerError) throw providerError;
        const { session: current } = await runtime.sessionRead({ sessionId, includeTurns: true });
        const turn = current.turns.find((item) => item.id === started.turn.id);
        if (turn && turn.status !== "inProgress" && !host.activeTurns.has(sessionId)) {
          if (failure) assert.notEqual(turn.status, "completed", JSON.stringify(turn));
          else assert.equal(turn.status, "completed", JSON.stringify(turn));
          return turn;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("OpenCode turn did not settle within the original fixture deadline");
    };
    await run(session.id, "Run the local fixture once. password: 123456");
    assert(followup);
    assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
    if (direct) {
      assert.equal(host.modelSecretRoute, null);
      assert.equal(gateway.routes.size, 0);
      assert.equal(followupAttempts, 0);
      assert.deepEqual(diagnostics, []);
      noTool = true;
      await runtime.sessionResume({ ...options, sessionId: session.id });
      await run(session.id, "Continue from the saved result without repeating any command.");
      assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
      assert.equal(
        requests.filter((body) => body.tools?.some((tool) => tool.function?.name === "bash"))
          .length,
        3,
      );
      assert.equal(terminals.length, 2);
      proxy.assertLoopbackBypassed();
      console.log(
        JSON.stringify({
          verified: true,
          runtime: host.cliVersion.join("."),
          direct,
          resumed: true,
          nativeExecutions: 1,
          projectionAttempts: followupAttempts,
          toolBytes,
        }),
      );
      verified = true;
      return;
    }
    assert.equal(disconnect, false);
    assert.equal(followupAttempts, 2);
    // OpenCode can also issue a separate, tool-free title request.
    assert.equal(
      requests.filter((body) => body.tools?.some((tool) => tool.function?.name === "bash")).length,
      2,
    );
    assert.equal(
      requests.filter((body) => body.messages.some((message) => message.role === "tool")).length,
      1,
    );
    assert.deepEqual(
      diagnostics.map((event) => event.attempt),
      [1, 2],
    );
    assert.equal(diagnostics[1].reason, "projection_retry_SECRET_MODEL_GATEWAY_BUSY");
    noTool = true;
    const oldConfig = structuredClone(host.sessionConfigs.get(session.id));
    const other = {
      ...options,
      developerInstructions: "Must not replace the existing session's instructions",
      modelSecretScope: { ...scope, sessionId: "unrelated-session" },
    };
    await assert.rejects(runtime.sessionResume({ ...other, sessionId: session.id }), {
      code: "SECRET_MODEL_IDENTITY_UNAVAILABLE",
    });
    await assert.rejects(runtime.sessionStart({ ...other, source: "secret-session-a" }), {
      code: "SECRET_MODEL_IDENTITY_UNAVAILABLE",
    });
    assert.deepEqual(host.sessionConfigs.get(session.id), oldConfig);
    await runtime.sessionResume({ ...options, sessionId: session.id });
    await run(session.id, "Report the saved result without repeating the operation.");
    const b = await runtime.sessionStart({
      ...options,
      source: "secret-session-b",
      modelSecretScope: { ...scope, sessionId: "product-session-b" },
    });
    await run(b.session.id, "session-b-public: 123456");
    assert(requests.some((body) => JSON.stringify(body).includes("session-b-public: 123456")));
    const beforeOriginal = requests.length;
    originalMode = true;
    await run(
      session.id,
      "password: FallbackInput852. Use the saved result without repeating any command.",
    );
    assert.equal(requests.length, beforeOriginal + 1);
    originalMode = false;
    const beforeFailure = requests.length;
    busy = 10;
    const failed = await run(session.id, "This local failure must exhaust its retry budget.", true);
    assert.equal(busy, 7);
    assert.equal(terminals.at(-1).errorCode, "SECRET_MODEL_PROJECTION_UNAVAILABLE");
    assert.deepEqual(terminals.at(-1).failure, {
      message: "本地隐私保护服务正忙（已重试 2 次）",
      upstreamCode: "SECRET_MODEL_GATEWAY_BUSY",
    });
    assert.deepEqual(failed.error, terminals.at(-1).failure, "receipt matches the live error");
    assert.equal(requests.length, beforeFailure);
    const beforeIdentityFailure = diagnostics.length;
    host.modelSecretScopes.delete(session.id);
    await run(session.id, "This request must stop before reaching the model.", true);
    assert.equal(terminals.at(-1).failure?.upstreamCode, "SECRET_MODEL_IDENTITY_UNAVAILABLE");
    assert.equal(diagnostics.length, beforeIdentityFailure, "missing ownership cannot be retried");
    assert.equal(requests.length, beforeFailure);
    assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
    proxy.assertLoopbackBypassed();
    console.log(
      JSON.stringify({
        verified: true,
        runtime: `OpenCode ${host.cliVersion.join(".")}`,
        modelRequests: requests.length,
        nativeExecutions: 1,
        toolFollowup: true,
        resumed: true,
        separateScopes: true,
        failureProviderCalls: 0,
        projectionRecovery: diagnostics.slice(0, 2),
        exhaustedAttempts: 3,
        identityRetries: 0,
        silentOriginalFallbackOnce: true,
        autoDetect,
        proxyConfigured: process.argv.includes("--proxy"),
      }),
    );
    verified = true;
  } finally {
    await adapter?.stopAll();
    await host?.stop();
    await gateway.close();
    await secrets.close();
    await proxy?.close();
    modelServer.closeAllConnections();
    await new Promise((resolve) => modelServer.close(resolve));
    if (verified) fs.rmSync(root, { recursive: true, force: true });
    else console.error(JSON.stringify({ retainedFailure: root, providerCalls: requests.length }));
  }
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
