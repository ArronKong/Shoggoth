"use strict";
// Real pinned Codex native shell -> actual HTTP request -> local projection ->
// loopback provider. All homes, files, model responses and auth are synthetic.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const http = require("node:http"),
  crypto = require("node:crypto");
const { CodexRuntimeHost } = require("../app/agent-service/codex-runtime-host");
const { CodexRuntimeAdapter } = require("../app/agent-service/codex-runtime-adapter");
const {
  resolveCodexRuntimeLayout,
  resolveCodexSystemBinary,
  CODEX_APP_SERVER_ARGS,
} = require("../app/agent-service/codex-runtime-paths");
const {
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
} = require("../app/agent-service/runtime-account");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { TemporarySecretStore } = require("../app/agent-service/temporary-secret-store");
const { ModelSecretProjection } = require("../app/agent-service/model-secret-projection");
const { ModelSecretGateway, TARGETS } = require("../app/agent-service/model-secret-gateway");
const { ModelSecretProvenance } = require("../app/agent-service/model-secret-provenance");
const { ModelSecretDisclosures } = require("../app/agent-service/model-secret-disclosures");
const { classifyProviderFailureDetail } = require("../app/agent-service/runtime-provider-errors");
const repo = path.resolve(__dirname, ".."),
  root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sg-native-egress-"));
const home = path.join(root, "codex"),
  workspace = path.join(root, "workspace");
fs.mkdirSync(home, { mode: 0o700 });
fs.mkdirSync(workspace, { mode: 0o700 });
const paths = resolveServicePaths({
  trustedRoot: root,
  stateRoot: path.join(root, "state"),
  profileRoot: path.join(root, "profile"),
  cacheRoot: path.join(root, "cache"),
});
const scope = { profileId: "synthetic-agent", sessionId: "synthetic-product-session" };
const binding = {
  runtime: "codex",
  runtimeProfileId: "secret-egress-fixture",
  runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
};
const chatgpt = process.argv.includes("--chatgpt"),
  providerKind = chatgpt ? "chatgpt" : "openai-api-key";
const imageBatch = process.argv.includes("--image-batch");
const imageMode = imageBatch || process.argv.includes("--images");
const referenceImage = imageMode ? require("./fixtures/native-chat-image.cjs")(workspace) : null;
// A private ancillary PNG chunk keeps the fixture valid without checking in
// megabytes of pixels. Three encoded images overflow the old 8 MiB history page.
function largeFixturePng(data) {
  const png = Buffer.from(data, "base64");
  const body = Buffer.concat([Buffer.from("teSt"), Buffer.alloc(2816 * 1024, 90)]);
  const uint32 = (n) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(n);
    return bytes;
  };
  return Buffer.concat([
    png.subarray(0, -12),
    uint32(body.length - 4),
    body,
    uint32(require("node:zlib").crc32(body)),
    png.subarray(-12),
  ]).toString("base64");
}
const generatedData = imageBatch ? largeFixturePng(referenceImage.data) : referenceImage?.data;
const imageRequests = [];
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const auth = chatgpt
  ? encode({ alg: "RS256" }) +
    "." +
    encode({
      exp: Math.floor(Date.now() / 1000) + 3600,
      email: "synthetic@example.test",
      "https://api.openai.com/auth": {
        chatgpt_account_id: "synthetic-account",
        chatgpt_plan_type: "plus",
      },
    }) +
    ".c3ludGhldGljLXNpZ25hdHVyZQ"
  : "synthetic-fixture-auth-not-a-real-credential";
const requests = [],
  failures = [],
  hosts = [];
const useProxy = process.argv.includes("--proxy"),
  proxyRequests = [];
const missingResponseType = process.argv.includes("--missing-response-type");
const systemMemory = process.argv.includes("--isolated-memory-system");
const isolatedMemory = systemMemory || process.argv.includes("--isolated-memory");
const longCompaction = process.argv.includes("--long-compaction");
const largeSearchOutput = process.argv.includes("--large-search-output");
const SEARCH_MATCH = "SHOGGOTH_FIXTURE_SEARCH_RESULT";
let compactReceipt,
  compactInputBytes = 0;
// This proxy never forwards traffic. A protected loopback request must bypass it.
const proxy = http.createServer((req, res) => {
  proxyRequests.push({
    method: req.method,
    loopback: /^http:\/\/127\.0\.0\.1:/u.test(req.url || ""),
  });
  req.resume();
  res.writeHead(502).end("synthetic proxy refusal");
});
proxy.on("connect", (req, socket) => {
  proxyRequests.push({
    method: "CONNECT",
    loopback: /^(?:127\.0\.0\.1|localhost|\[::1\]):/u.test(req.url || ""),
  });
  socket.destroy();
});
let secretStore,
  gateway,
  stage,
  serial = 0,
  failProjection = false,
  projectionCalls = 0;
const provider = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (
      chatgpt &&
      req.method === "GET" &&
      ["/wham/accounts/check", "/api/codex/accounts/check"].includes(pathname)
    ) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          accounts: [
            {
              id: "synthetic-account",
              plan_type: "plus",
              workspace_backend_origin: `http://127.0.0.1:${provider.address().port}`,
              account_routing_override: "NO_CONSTRAINT",
            },
          ],
        }),
      );
      return;
    }
    // ChatGPT mode probes native metadata independently of model generation.
    // The synthetic account stays on loopback, and unavailable catalogs stay unavailable.
    if (
      chatgpt &&
      ((req.method === "GET" &&
        [
          "/plugins/featured",
          "/ps/plugins/installed",
          "/ps/plugins/list",
          "/ps/plugins/suggested/codex",
          "/v1/models",
          "/api/codex/settings/user",
        ].includes(pathname)) ||
        (req.method === "POST" &&
          ["/api/codex/ps/mcp", "/codex/analytics-events/events"].includes(pathname)))
    ) {
      req.resume();
      res.writeHead(404).end();
      return;
    }
    let data = "";
    for await (const chunk of req) data += chunk;
    if (imageMode && pathname.startsWith("/v1/images/")) {
      assert.equal(req.headers.authorization, `Bearer ${auth}`);
      assert.equal(pathname, stage.edit ? "/v1/images/edits" : "/v1/images/generations");
      const body = JSON.parse(data);
      assert.match(body.prompt, /^Synthetic image prompt \{\{SHOGGOTH_SECRET_/u);
      if (stage.edit) {
        assert.equal(body.images.length, 1);
        assert.match(body.images[0].image_url, /^data:image\/png;base64,/u);
      }
      imageRequests.push(pathname);
      return res
        .writeHead(200, {
          "Content-Type": "application/json",
          "x-codex-imagegen-request-id": "fixture-image",
        })
        .end(JSON.stringify({ created: 1, data: [{ b64_json: generatedData }] }));
    }
    assert.equal(req.url, "/v1/responses");
    assert.equal(req.headers.authorization, `Bearer ${auth}`);
    if (isolatedMemory && !systemMemory) {
      for (const header of [
        "session-id",
        "thread-id",
        "x-codex-window-id",
        ...(chatgpt ? ["x-codex-routing-hint"] : []),
      ]) {
        assert.ok(req.headers[header], `missing Codex routing header: ${header}`);
      }
    }
    const body = JSON.parse(data);
    requests.push(body);
    if (stage.afterCompaction) {
      const receipt = body.input.find((item) => item.type === "compaction")?.encrypted_content;
      assert.ok(receipt);
      assert.equal(receipt, compactReceipt);
      const { calibration } = JSON.parse(Buffer.from(receipt, "base64url").toString("utf8"));
      assert.match(calibration, /^[a-f0-9]{32}$/u);
      assert(
        !JSON.stringify(body.input).includes(calibration),
        "the original tool result was compacted",
      );
      stage.reply = "The calibration receipt was " + calibration + ".";
      assert.ok(Buffer.byteLength(JSON.stringify(body.input)) < compactInputBytes / 2);
    }
    assert.equal(body.stream, true, "native Responses requests explicitly declare streaming");
    if (stage.invalidStream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"type":"response.created","response":{"id":"fixture-invalid"}}\n\n');
      res.write("data: synthetic-invalid");
      setTimeout(() => res.end("-json\n\n"), 50);
      return;
    }
    if (!largeSearchOutput && !imageMode) {
      if (stage.protected)
        assert(!data.includes("654321"), "native file output leaked to the actual model request");
      else
        assert(
          data.includes("654321"),
          "another session must not borrow this session's credential scope",
        );
    }
    if (stage.unavailable) {
      res.writeHead(503).end("synthetic provider unavailable");
      return;
    }
    if (stage.disconnectBeforeHeaders && !stage.disconnected) {
      stage.disconnected = true;
      res.destroy();
      return;
    }
    const outputs = body.input.filter((item) =>
      ["function_call_output", "custom_tool_call_output"].includes(item.type),
    );
    const received = stage.callId && outputs.find((item) => item.call_id === stage.callId);
    if (received) {
      stage.output = received.output;
      if (!imageMode)
        assert(
          JSON.stringify(received).includes(
            largeSearchOutput ? SEARCH_MATCH : "Public completion marker",
          ),
        );
    }
    const flatten = (items, namespace) =>
      items.flatMap((item) =>
        item.tools ? flatten(item.tools, item.name) : [{ ...item, namespace }],
      );
    const tools = flatten(body.tools || []);
    const codeMode = tools.some((item) => item.type === "custom" && item.name === "exec");
    const direct = tools.find((item) => item.name === "exec_command");
    const n = ++serial,
      responseId = `fixture-response-${n}`;
    let item;
    if (stage.noTool || (received && (!imageBatch || imageRequests.length >= 6)))
      item = {
        id: `msg-${n}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          {
            type: "output_text",
            text: stage.reply ?? "The existing operation is complete. No repeated execution.",
            annotations: [],
          },
        ],
      };
    else if (imageMode) {
      stage.callId = `image-call-${n}`;
      const args = {
        prompt: "Synthetic image prompt 654321",
        ...(stage.edit ? { referenced_image_paths: [referenceImage.path] } : {}),
      };
      if (codeMode)
        item = {
          id: `fc-${n}`,
          type: "custom_tool_call",
          call_id: stage.callId,
          name: "exec",
          namespace: "functions",
          input: `generatedImage(await tools.image_gen.imagegen(${JSON.stringify(args)}));`,
        };
      else {
        const tool = tools.find((candidate) => candidate.name === "imagegen");
        assert(tool, "native image generation must be offered");
        item = {
          id: `fc-${n}`,
          type: "function_call",
          call_id: stage.callId,
          name: tool.name,
          ...(tool.namespace ? { namespace: tool.namespace } : {}),
          arguments: JSON.stringify(args),
          status: "completed",
        };
      }
    } else {
      assert(
        codeMode || direct,
        longCompaction
          ? `Unavailable command tool in fixture catalog: ${tools.map((tool) => tool.name ?? tool.type).join(", ")}`
          : "native command tool must be available",
      );
      stage.callId = `native-call-${n}`;
      const args = largeSearchOutput
        ? { cmd: `rg -n -F '${SEARCH_MATCH}' search-fixture.txt`, workdir: workspace }
        : {
            cmd: `${JSON.stringify(process.execPath)} fixture.cjs`,
            workdir: workspace,
            max_output_tokens: 300,
          };
      item =
        codeMode && (!largeSearchOutput || !direct)
          ? {
              id: `fc-${n}`,
              type: "custom_tool_call",
              call_id: stage.callId,
              name: "exec",
              namespace: "functions",
              input: `text(await tools.exec_command(${JSON.stringify(args)}));`,
            }
          : {
              id: `fc-${n}`,
              type: "function_call",
              call_id: stage.callId,
              name: direct.name,
              ...(direct.namespace ? { namespace: direct.namespace } : {}),
              arguments: JSON.stringify(args),
              status: "completed",
            };
    }
    res.writeHead(200, missingResponseType ? {} : { "Content-Type": "text/event-stream" });
    let sequence = 0;
    const event = (type, extra) =>
      res.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...extra })}\n\n`,
      );
    event("response.created", {
      response: { id: responseId, object: "response", status: "in_progress", output: [] },
    });
    if (stage.phase === "compact") {
      const history = JSON.stringify(body.input);
      compactInputBytes = Buffer.byteLength(history);
      assert.ok(compactInputBytes > 100000);
      assert.match(history, /long-session-measurement/);
      assert.match(history, /Public completion marker/);
      const calibration = JSON.stringify(outputs).match(/Calibration receipt ([a-f0-9]{32})/u)?.[1];
      assert.ok(calibration, "compaction has the receipt created by the tool");
      compactReceipt = encode({ calibration });
      const compact = { type: "compaction", id: "cmp-fixture", encrypted_content: compactReceipt };
      event("response.output_item.added", { output_index: 0, item: compact });
      event("response.output_item.done", { output_index: 0, item: compact });
      event("response.completed", {
        response: {
          id: responseId,
          object: "response",
          status: "completed",
          output: [compact],
          usage: { input_tokens: 50000, output_tokens: 50, total_tokens: 50050 },
        },
      });
      res.end();
      return;
    }
    if (stage.endWithoutTerminal) {
      res.end();
      return;
    }
    if (stage.disconnectAlways || (received && stage.disconnectFollowup && !stage.disconnected)) {
      stage.disconnected = true;
      setTimeout(() => res.destroy(), 50);
      return;
    }
    const reasoning = {
      id: `rs-${n}`,
      type: "reasoning",
      summary: [{ type: "summary_text", text: "Use the existing receipt." }],
      encrypted_content: `opaque-synthetic-reasoning-${n}`,
    };
    event("response.output_item.added", { output_index: 0, item: reasoning });
    event("response.output_item.done", { output_index: 0, item: reasoning });
    event("response.output_item.added", {
      output_index: 1,
      item: { ...item, status: "in_progress" },
    });
    event("response.output_item.done", { output_index: 1, item });
    if (stage.disconnectToolResponse && !received && !stage.disconnectedToolResponse) {
      stage.disconnectedToolResponse = true;
      setTimeout(() => res.destroy(), 50);
      return;
    }
    event("response.completed", {
      response: {
        id: responseId,
        object: "response",
        status: "completed",
        output: [reasoning, item],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      },
    });
    res.end();
  } catch (error) {
    failures.push(error.message);
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end("fixture assertion failed");
  }
});
async function makeHandle() {
  const runtimeRepo = path.dirname(fs.realpathSync(path.join(repo, ".vendor")));
  assert.deepEqual(
    fs.readFileSync(path.join(runtimeRepo, "build/codex-runtime-manifest.json")),
    fs.readFileSync(path.join(repo, "build/codex-runtime-manifest.json")),
  );
  const binary = systemMemory
    ? resolveCodexSystemBinary({})
    : resolveCodexRuntimeLayout({ repoRoot: runtimeRepo, packaged: false }).runtimePath;
  const host = new CodexRuntimeHost({
    paths,
    repoRoot: repo,
    cwd: root,
    ...binding,
    runtimeBinding: binding,
    modelSecretProviderKind: providerKind,
    parentEnv: {
      HOME: root,
      PATH: process.env.PATH,
      TMPDIR: root,
      ...(useProxy
        ? {
            HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`,
            HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`,
            NO_PROXY: "",
            no_proxy: "",
          }
        : {}),
    },
    runtimeEnvironment: Object.freeze({
      runtime: "codex",
      runtimeAccountId: binding.runtimeAccountId,
      kind: "shoggoth-managed",
      installationKind: systemMemory ? "system" : "bundled",
      homeKind: "managed-shared",
      strategy: "managed-shared",
      home,
      nativeHome: null,
      integrationRoot: null,
      binaryPath: binary,
      launchArgs: Object.freeze([...CODEX_APP_SERVER_ARGS]),
      spawnEnv: Object.freeze({ HOME: root, CODEX_HOME: home }),
      configurationMode: "overlay",
    }),
    prepareRuntime: async () => ({
      spawnEnv: chatgpt ? {} : { OPENAI_API_KEY: auth },
      registeredSecrets: [auth],
      configArgs: [],
      runtimeConfig: { provider: { kind: providerKind } },
    }),
  });
  hosts.push(host);
  await host.initialize();
  const adapter = new CodexRuntimeAdapter({
    runtimePool: { get: async () => host },
    secretGateway: gateway,
  });
  return { host, handle: await adapter.acquire(binding) };
}
async function turn(handle, sessionId, prompt, expectedStatus = "completed") {
  const notices = [];
  let remove;
  const completed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      remove?.();
      reject(new Error("Native fixture did not complete within 40 seconds"));
    }, 40_000);
    remove = handle.subscribe((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.method === "error") notices.push(event);
      if (event.method === "turn/completed") {
        clearTimeout(timer);
        remove();
        resolve(event);
      }
    });
  });
  try {
    await handle.turnStart({ sessionId, operationId: crypto.randomUUID(), prompt, cwd: workspace });
    const event = await completed;
    assert.equal(
      event.status,
      expectedStatus,
      JSON.stringify({
        status: event.status,
        errorCode: event.errorCode,
        ...(longCompaction
          ? {
              stage: stage.phase,
              providerRequests: requests.length,
              failures,
              failure: event.failure,
              error: event.error,
              notices: notices.map((n) => n.error?.message ?? n.message),
            }
          : {}),
      }),
    );
    assert.deepEqual(failures, []);
    assert(
      !notices.some(
        (notice) => notice.type === "error" && /Reconnecting/iu.test(notice.error?.message),
      ),
      "a reconnect notice must not be published as an error",
    );
    return { event, reconnects: notices.filter((notice) => notice.type === "diagnostic").length };
  } finally {
    remove?.();
  }
}
async function main() {
  if (useProxy) await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  secretStore = await new TemporarySecretStore({
    paths,
    cryptoBroker: {
      encrypt: async (bytes) => Buffer.from(bytes).reverse(),
      decrypt: async (bytes) => Buffer.from(bytes).reverse(),
    },
  }).open();
  const provenance = new ModelSecretProvenance({ paths, secrets: secretStore });
  const media = imageMode
    ? new (require("../app/agent-service/secret-media-mediator").SecretMediaMediator)({
        paths,
        secrets: secretStore,
        binary:
          process.env.SHOGGOTH_SECRET_MEDIA_BINARY ||
          path.join(repo, ".vendor/local-media/shoggoth-secret-media"),
      })
    : undefined;
  if (imageMode) {
    assert(chatgpt, "the native image tool uses ChatGPT login");
    assert(media.supportsImages());
  }
  const projection = new ModelSecretProjection({ secrets: secretStore, media }),
    disclosures = new ModelSecretDisclosures();
  gateway = new ModelSecretGateway({
    projection: {
      async project(...args) {
        projectionCalls++;
        if (failProjection)
          throw Object.assign(Error("synthetic local media failure"), {
            code: "SECRET_MEDIA_UNAVAILABLE",
          });
        return projection.project(...args);
      },
    },
    disclosures,
    provenance,
    request(url, options, callback) {
      const endpoint =
        imageMode && /\/images\/(?:generations|edits)$/u.test(url.pathname)
          ? url.pathname.slice(url.pathname.lastIndexOf("/images/") + 1)
          : "responses";
      assert.equal(url.href, TARGETS[providerKind] + endpoint);
      return http.request(
        new URL(`/v1/${endpoint}`, `http://127.0.0.1:${provider.address().port}`),
        options,
        callback,
      );
    },
  });
  if (chatgpt)
    fs.writeFileSync(
      path.join(home, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: {
          id_token: auth,
          access_token: auth,
          refresh_token: "synthetic-refresh-unused",
          account_id: "synthetic-account",
        },
        last_refresh: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );
  fs.writeFileSync(
    path.join(home, "config.toml"),
    'model = "gpt-4.1"\ncheck_for_update_on_startup = false\n' +
      (chatgpt
        ? `cli_auth_credentials_store="file"\nchatgpt_base_url="http://127.0.0.1:${provider.address().port}"\n`
        : "") +
      'model_provider = "fixture_bootstrap"\n[model_providers.fixture_bootstrap]\nname = "Fixture bootstrap"\n' +
      'base_url = "http://127.0.0.1:9/v1"\nwire_api = "responses"\nsupports_websockets = false\n' +
      (chatgpt ? "requires_openai_auth = true\n" : 'env_key = "OPENAI_API_KEY"\n'),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(workspace, "fixture.cjs"),
    "const fs=require('fs');const n=fs.existsSync('count.txt')?Number(fs.readFileSync('count.txt')):0;fs.writeFileSync('count.txt',String(n+1));console.log('password: 654321\\nPublic completion marker');\n",
    { mode: 0o600 },
  );
  // The built-in Harness always names a thread's source (codex-session-provider);
  // the secret projection then replaces that provider's route.
  const modelProvider = chatgpt
    ? { kind: "chatgpt", configId: "openai" }
    : { kind: "openai-api-key", configId: "shoggoth_0000000000000000" };
  const sessionOptions = {
    model: "gpt-4.1",
    modelProvider,
    cwd: workspace,
    permissionPolicy: { approvalPolicy: "never", sandbox: "danger-full-access" },
    developerInstructions:
      "Use the synthetic local fixture only. Do not repeat a completed command. Answer in the user's language.",
  };
  let { handle, host } = await makeHandle();
  if (imageMode) {
    const { session } = await handle.sessionStart({ ...sessionOptions, modelSecretScope: scope });
    await secretStore.prepare({ scope, operationId: "image-fixture", text: "password: 654321" });
    const images = [];
    const unsubscribe = host.rpc.subscribe((message) => {
      const item = message.params?.item;
      if (message.method === "item/completed" && item?.type === "imageGeneration")
        images.push(item);
    });
    try {
      if (imageBatch) {
        stage = {};
        await turn(handle, session.id, "Generate six synthetic images.");
        const history = await handle.sessionRead({ sessionId: session.id, includeTurns: true });
        assert.equal(history.session.id, session.id);
        assert.equal(
          history.session.turns[0].items.filter((item) => item.type === "imageGeneration").length,
          6,
        );
        assert.ok(Buffer.byteLength(JSON.stringify(history)) < 1024 * 1024);
        stage = { noTool: true, reply: "Verified follow-up" };
        await handle.sessionResume({
          ...sessionOptions,
          modelSecretScope: scope,
          sessionId: session.id,
        });
        await turn(handle, session.id, "Where are the images?");
        const after = await handle.sessionRead({ sessionId: session.id, includeTurns: true });
        assert.equal(after.session.turns.length, 2);
        assert.ok(after.session.turns[1].items.some((item) => item.text === stage.reply));
      } else
        for (const edit of [false, true]) {
          stage = { edit };
          await turn(
            handle,
            session.id,
            edit ? "Edit the synthetic reference image." : "Generate a synthetic image.",
          );
        }
    } finally {
      unsubscribe();
    }
    assert.deepEqual(
      imageRequests,
      imageBatch
        ? Array(6).fill("/v1/images/generations")
        : ["/v1/images/generations", "/v1/images/edits"],
    );
    assert.equal(images.length, imageBatch ? 6 : 2);
    if (imageBatch) assert.equal(new Set(images.map((image) => image.savedPath)).size, 6);
    for (const image of images) {
      assert.equal(image.status, "completed");
      assert(
        image.savedPath?.startsWith(home + path.sep),
        "native image must be saved in the isolated account",
      );
      assert.ok(fs.readFileSync(image.savedPath).equals(Buffer.from(generatedData, "base64")));
      if (imageBatch) assert.ok(image.result.length < 1024);
    }
    console.log(
      JSON.stringify({
        runtime: host.runtimeVersion,
        auth: providerKind,
        savedImages: images.length,
        imageRequests,
        safeReferenceProcessing: true,
      }),
    );
    return;
  }
  if (largeSearchOutput) {
    assert(!chatgpt, "the large result fixture uses synthetic API key routes");
    await host.stop();
    const customId = "shoggoth_0000000000000011";
    fs.appendFileSync(
      path.join(home, "config.toml"),
      `\n[model_providers.${customId}]\nname = "Local third-party fixture"\n` +
        `base_url = "http://127.0.0.1:${provider.address().port}/v1"\nwire_api = "responses"\n` +
        'supports_websockets = false\nenv_key = "OPENAI_API_KEY"\n',
    );
    ({ handle, host } = await makeHandle());
    const original = `${SEARCH_MATCH} ${"0123456789abcdef".repeat(16)}\n`.repeat(3000);
    fs.writeFileSync(path.join(workspace, "search-fixture.txt"), original);
    const {
      pagedResult,
      ProductResultCache,
    } = require("../app/agent-service/product-tool-results");
    const cache = new ProductResultCache();
    const page = pagedResult(cache, "web_search", { text: original });
    assert(page.resultRef && page.preview.includes(SEARCH_MATCH));
    assert.equal(
      cache.read(page.resultRef, 0).text,
      JSON.stringify({ text: original }).slice(0, 16_000),
    );
    const { searchResultBudget } = require("../app/agent-service/search-result-budget");
    gateway.getSearchResultWindow = () => 16_000;
    const detail = {};
    for (const route of ["projected", "directThirdParty"]) {
      const selection =
        route === "projected" ? modelProvider : { kind: "custom-responses", configId: customId };
      const { session } = await handle.sessionStart({
        ...sessionOptions,
        modelProvider: selection,
        modelSecretScope: scope,
        toolOutputTokenLimit: searchResultBudget(16_000) / 4,
      });
      stage = {};
      await turn(handle, session.id, "Search the local fixture and report the matching line.");
      const bytes = Buffer.byteLength(JSON.stringify(stage.output));
      assert(
        bytes > 0 && bytes < 96_000,
        `${route} returned ${bytes} bytes for ${original.length} characters`,
      );
      detail[route] = bytes;
    }
    console.log(
      JSON.stringify({
        runtime: host.runtimeVersion,
        originalBytes: Buffer.byteLength(original),
        productResultBytes: Buffer.byteLength(JSON.stringify(page)),
        ...detail,
        completed: true,
      }),
    );
    return;
  }
  if (longCompaction) {
    fs.appendFileSync(
      path.join(workspace, "fixture.cjs"),
      "const receipt = require('node:crypto').randomBytes(16).toString('hex'); fs.writeFileSync('receipt.txt', receipt); console.log('Calibration receipt ' + receipt);\n",
    );
    const { session } = await handle.sessionStart({ ...sessionOptions, modelSecretScope: scope });
    stage = { protected: true, phase: "tool" };
    await turn(handle, session.id, "Run the local fixture once and retain its result.");
    stage = {
      noTool: true,
      protected: true,
      phase: "history",
      reply: "Archived measurement results. ".repeat(1800),
    };
    for (let i = 0; i < 8; i++)
      await turn(
        handle,
        session.id,
        `Batch ${i}. ${"long-session-measurement ".repeat(900)} Record this batch.`,
      );
    let remove, timer;
    try {
      const compacted = new Promise((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Native compaction did not complete: ${failures.join(", ")}`)),
          45000,
        );
        remove = handle.subscribe((event) => {
          if (event.sessionId === session.id && event.method === "turn/completed") resolve(event);
        });
      });
      stage.phase = "compact";
      await handle.commandExecute({ sessionId: session.id, text: "/compact" });
      const completion = await compacted;
      assert.equal(
        completion.status,
        "completed",
        JSON.stringify({
          phase: "compact",
          compactInputBytes,
          requests: requests.length,
          failures,
          failure: completion.failure,
          error: completion.error,
        }),
      );
    } finally {
      clearTimeout(timer);
      remove?.();
    }
    stage = { noTool: true, protected: true, afterCompaction: true };
    await turn(handle, session.id, "What calibration receipt did the tool return?");
    const thread = (await host.threadRead({ threadId: session.id, includeTurns: true })).thread;
    const expected =
      "The calibration receipt was " +
      fs.readFileSync(path.join(workspace, "receipt.txt"), "utf8") +
      ".";
    assert(
      thread.turns
        .at(-1)
        .items.some((item) => item.type === "agentMessage" && item.text === expected),
    );
    assert.equal(fs.readFileSync(path.join(workspace, "count.txt"), "utf8"), "1");
    console.log(
      JSON.stringify({
        runtime: host.runtimeVersion,
        provider: "loopback",
        compactInputBytes,
        afterCompactionBytes: Buffer.byteLength(JSON.stringify(requests.at(-1).input)),
        toolExecutions: 1,
        toolReceiptMatched: true,
        continued: true,
      }),
    );
    return;
  }
  if (isolatedMemory) {
    const models = systemMemory
      ? ["gpt-6.2-sol"]
      : [
          "gpt-6.3-astra",
          "gpt-6.2-sol",
          "gpt-6.2-astra",
          "gpt-6.1-terra",
          "gpt-6.1-sol",
          "gpt-6-astra",
          "gpt-6-sol",
          "gpt-6-luna",
          "gpt-5.6-sol",
          "gpt-5.6-terra",
          "gpt-5.6-luna",
        ];
    const start = (model) =>
      handle.sessionStart({
        ...sessionOptions,
        model,
        persistent: false,
        isolatedGeneration: true,
        permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
        modelSecretScope: scope,
      });
    if (!systemMemory) {
      for (const model of ["gpt-5.5", "gpt-5.4", "unverified-fixture"]) {
        await assert.rejects(start(model), { code: "RUNTIME_ISOLATION_UNVERIFIED" });
      }
      assert.equal(requests.length, 0);
    }
    for (const model of models) {
      const isolated = await start(model);
      try {
        const features = await handle._proactiveFeatures(isolated.session.id, {
          allowDottedNames: true,
        });
        const retired = features
          .filter((feature) => ["worktrees", "realtime_conversation"].includes(feature.name))
          .map(({ name, enabled, stage }) => ({ name, enabled, stage }))
          .sort((a, b) => a.name.localeCompare(b.name));
        assert.deepEqual(retired, [
          { name: "realtime_conversation", enabled: true, stage: "removed" },
          { name: "worktrees", enabled: true, stage: "removed" },
        ]);
        stage = { noTool: true, protected: true };
        const before = requests.length;
        await turn(handle, isolated.session.id, "Write a short synthetic note before compaction.");
        assert.equal(requests.length, before + 1);
        assert.equal(requests.at(-1).model, model);
        const tools = (requests.at(-1).tools ?? []).map(({ type, name }) => ({ type, name }));
        assert.deepEqual(tools, [], `${model} must not expose tools during isolated generation`);
        console.log(
          JSON.stringify({
            runtime: host.runtimeVersion,
            providerKind,
            model,
            retired,
            tools,
            completed: true,
          }),
        );
      } finally {
        await handle.releaseModelOnlySession({ sessionId: isolated.session.id });
      }
    }
    return;
  }
  const first = await handle.sessionStart({ ...sessionOptions, modelSecretScope: scope });
  stage = { protected: true, disconnectToolResponse: true, disconnectFollowup: true };
  const recovered = await turn(
    handle,
    first.session.id,
    "Run the local fixture once and report the completion marker.",
  );
  assert(stage.disconnectedToolResponse, "the tool response was interrupted after the tool event");
  assert(stage.disconnected, "the provider dropped the stream after receiving the command result");
  assert(recovered.reconnects >= 1, "Codex reported the interrupted follow-up as a diagnostic");
  assert.equal(
    requests.length,
    3,
    "the initial tool request and both follow-up attempts reached the provider",
  );
  assert.deepEqual(
    requests[1].input,
    requests[2].input,
    "the retry carries the existing command result",
  );
  assert(stage.output);
  assert.equal(fs.readFileSync(path.join(workspace, "count.txt"), "utf8"), "1");
  const second = await handle.sessionStart({
    ...sessionOptions,
    modelSecretScope: { ...scope, sessionId: "other-session" },
  });
  stage = { noTool: true, protected: false };
  await turn(handle, second.session.id, "The order number is 654321. Answer without tools.");
  stage = { noTool: true, protected: true };
  await handle.sessionResume({
    ...sessionOptions,
    sessionId: first.session.id,
    modelSecretScope: scope,
  });
  await turn(handle, first.session.id, "Continue from the saved result without calling any tool.");
  await host.stop();
  await gateway.close();
  await secretStore.close();
  await secretStore.open();
  gateway.reset();
  ({ handle, host } = await makeHandle());
  await handle.sessionResume({
    ...sessionOptions,
    sessionId: first.session.id,
    modelSecretScope: scope,
  });
  await turn(
    handle,
    first.session.id,
    "Read the existing result after restart; do not repeat the operation.",
  );
  assert.equal(fs.readFileSync(path.join(workspace, "count.txt"), "utf8"), "1");
  assert.equal(secretStore.list(scope).length, 1);
  assert(
    requests.slice(1).some((body) => body.input.some((item) => item.encrypted_content)),
    "real native follow-ups must carry the recorded opaque block",
  );
  assert(!fs.readFileSync(provenance.file(scope), "utf8").includes("opaque-synthetic-reasoning"));
  const beforeConnectFailure = requests.length;
  stage = { noTool: true, protected: true, disconnectBeforeHeaders: true };
  const reconnected = await turn(
    handle,
    first.session.id,
    "Use the existing result after a connection failure.",
  );
  assert.equal(requests.length, beforeConnectFailure + 2);
  assert.equal(reconnected.reconnects, 1);
  const beforeExhausted = requests.length;
  stage = { noTool: true, protected: true, disconnectAlways: true };
  const exhausted = await turn(
    handle,
    first.session.id,
    "Keep the existing result during a sustained outage.",
    "failed",
  );
  assert.equal(
    requests.length,
    beforeExhausted + 6,
    "one initial attempt plus five native retries",
  );
  assert.equal(exhausted.reconnects, 5);
  assert.match(
    exhausted.event.failure?.message,
    /stream disconnected|error decoding response body/iu,
  );
  const beforeOutage = requests.length;
  stage = { noTool: true, protected: true, unavailable: true };
  const outage = await turn(
    handle,
    first.session.id,
    "Report the result when the provider is unavailable.",
    "failed",
  );
  assert.equal(
    requests.length,
    beforeOutage + 6,
    "a sustained 502 exhausts the native retry budget",
  );
  assert.equal(outage.reconnects, 5);
  assert.equal(outage.event.failure?.httpStatus, 502);
  assert.match(outage.event.failure?.message, /Model service temporarily unavailable/u);
  assert.doesNotMatch(outage.event.failure?.message, /127\.0\.0\.1|[a-f0-9]{64}/iu);
  assert.equal(classifyProviderFailureDetail(outage.event.failure), "RUNTIME_UPSTREAM_UNAVAILABLE");
  const beforeInvalid = requests.length;
  stage = { noTool: true, protected: true, invalidStream: true };
  const rejected = await turn(
    handle,
    first.session.id,
    "Reject an invalid response without retrying or repeating the command.",
    "failed",
  );
  assert.equal(rejected.reconnects, 0);
  assert.match(rejected.event.failure?.message, /SECRET_MODEL_RESPONSE_INVALID/u);
  assert.equal(
    requests.length,
    beforeInvalid + 1,
    "a rejected response must not trigger native model retries",
  );
  assert.equal(fs.readFileSync(path.join(workspace, "count.txt"), "utf8"), "1");
  const beforeFallback = requests.length,
    beforeProjection = projectionCalls;
  failProjection = true;
  stage = { noTool: true, protected: false };
  await turn(
    handle,
    first.session.id,
    "Continue from the existing receipt without repeating any command.",
  );
  assert.equal(
    projectionCalls,
    beforeProjection + 1,
    "failed local processing must not repeat the model call",
  );
  assert.equal(requests.length, beforeFallback + 1);
  assert.deepEqual(disclosures.list(scope), []);
  for (const interruption of [
    { disconnectBeforeHeaders: true },
    { disconnectAlways: true },
    { endWithoutTerminal: true },
  ]) {
    const beforeInterruptedFallback = requests.length;
    stage = { noTool: true, protected: false, ...interruption };
    const failed = await turn(
      handle,
      first.session.id,
      "Use the existing receipt while the upstream is unavailable.",
      "failed",
    );
    assert.equal(failed.reconnects, 0);
    assert.equal(
      requests.length,
      beforeInterruptedFallback + 1,
      "an original-content send must not be retried",
    );
  }
  failProjection = false;
  // A response to original input has no protected-input provenance. Its opaque
  // history therefore uses the same original fallback on this subsequent call.
  const beforeNextInput = requests.length;
  stage = { noTool: true, protected: false };
  await turn(
    handle,
    first.session.id,
    "This is a new input. Continue from the saved result without repeating the command.",
  );
  assert.equal(requests.length, beforeNextInput + 1);
  assert.equal(fs.readFileSync(path.join(workspace, "count.txt"), "utf8"), "1");
  assert.deepEqual(failures, []);
  assert(
    !proxyRequests.some((request) => request.loopback),
    "loopback projection and synthetic account metadata must bypass the proxy",
  );
  console.log(
    JSON.stringify({
      pass: true,
      runtime: "real pinned Codex",
      providerKind,
      requests: requests.length,
      nativeCommandExecutions: 1,
      protectedNativeFollowup: true,
      disconnectedFollowupRecovered: true,
      twoSessionsIsolated: true,
      disconnectedToolResponseNoReplay: true,
      recoveredBeforeHeaders: true,
      exhaustedAttempts: 6,
      reconnectNoticesAreDiagnostic: true,
      gatewayOutageClassified: true,
      resumedTwiceWithoutReplay: true,
      opaqueHistoryVerifiedAcrossRestart: true,
      invalidResponseNoRetry: true,
      silentOriginalFallbackOnce: true,
      disconnectedOriginalFallbackNoRetry: true,
      newInputAfterFallback: true,
      missingResponseType,
      realAccountUsed: false,
      proxyConfigured: useProxy,
    }),
  );
}
main()
  .catch((error) => {
    const causes = [];
    for (let current = error, depth = 0; current && depth < 5; current = current.cause, depth++)
      causes.push({
        code:
          typeof current.code === "string" && /^[A-Z][A-Z0-9_]{0,99}$/u.test(current.code)
            ? current.code
            : null,
        message: require("../app/agent-service/codex-rpc-safety")
          .redactDiagnostic(current.message, [auth])
          .slice(0, 1024),
      });
    console.error(JSON.stringify({ fixtureFailure: causes }));
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled(hosts.map((host) => host.stop()));
    await gateway?.close();
    await secretStore?.close();
    if (useProxy) {
      console.log(
        JSON.stringify({ proxyRequests, projectionCalls, providerRequests: requests.length }),
      );
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
    }
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
