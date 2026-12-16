"use strict";
// Real Grok ACP, isolated native home and synthetic auth. The production
// gateway's two fixed recipients are routed only to this loopback fixture.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const http = require("node:http"),
  crypto = require("node:crypto");
const { GrokBuildRuntimePool } = require("../app/agent-service/grok-build-runtime-pool");
const { GrokBuildRuntimeAdapter } = require("../app/agent-service/grok-build-runtime-adapter");
const { TemporarySecretStore } = require("../app/agent-service/temporary-secret-store");
const { ModelSecretProjection } = require("../app/agent-service/model-secret-projection");
const { ModelSecretGateway, TARGETS } = require("../app/agent-service/model-secret-gateway");
const { ModelSecretProvenance } = require("../app/agent-service/model-secret-provenance");
async function main() {
  let originalMode = false;
  const imageMode = process.argv.includes("--images"),
    videoMode = process.argv.includes("--videos"),
    oauth = process.argv.includes("--oauth");
  const mediaMode = imageMode || videoMode;
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const bearer = oauth
    ? `${encode({ alg: "RS256" })}.${encode({ iss: "https://auth.x.ai", sub: "synthetic", exp: expires })}.fixture`
    : "synthetic-only";
  const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sg-grok-secret-")),
    workspace = path.join(root, "workspace"),
    home = path.join(root, ".grok");
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  fs.mkdirSync(workspace, { mode: 0o700 });
  fs.mkdirSync(home, { mode: 0o700 });
  // The native CLI sees only this synthetic login or the fixture API key.
  const authPath = path.join(home, "auth.json");
  const oauthEntry = {
    key: bearer,
    auth_mode: "oidc",
    create_time: new Date().toISOString(),
    user_id: "synthetic",
    email: "fixture@example.test",
    expires_at: new Date(expires * 1000).toISOString(),
    oidc_issuer: "https://auth.x.ai",
  };
  const authStore = oauth
    ? { "https://auth.x.ai": oauthEntry, "https://accounts.x.ai/sign-in": oauthEntry }
    : {};
  fs.writeFileSync(authPath, JSON.stringify(authStore), { mode: 0o600 });
  const image = mediaMode ? require("./fixtures/native-chat-image.cjs")(workspace) : null;
  const imageRequests = [],
    mediaResults = [];
  const clip = videoMode
    ? fs.readFileSync(path.join(__dirname, "../app/page-kit/examples/assets/sample-motion.mp4"))
    : null;
  let submissions = 0,
    polls = 0,
    downloads = 0;
  let mediaTool;
  const secrets = await new TemporarySecretStore({
    paths,
    cryptoBroker: {
      encrypt: async (bytes) => Buffer.from(bytes).reverse(),
      decrypt: async (bytes) => Buffer.from(bytes).reverse(),
    },
  }).open();
  const requests = [],
    outputSecret = "GrokNativeFixture987",
    scope = { profileId: "grok-fixture", sessionId: "grok-session-a" };
  fs.writeFileSync(
    path.join(workspace, "fixture.cjs"),
    `const fs=require('fs');fs.appendFileSync('count','1');console.log('password: ${outputSecret}');console.log('Public receipt: receipt-17');`,
  );
  let failure,
    noTool = false,
    followup = false,
    adapter,
    runtime,
    title = false,
    verified = false,
    serial = 0;
  let nextFollowupFailure;
  const provider = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET") {
        if (videoMode && req.url === "/v1/videos/fixture-clip") {
          assert.equal(req.headers.authorization, `Bearer ${bearer}`);
          const value =
            ++polls === 1
              ? { status: "pending" }
              : {
                  status: "done",
                  video: { url: `http://127.0.0.1:${provider.address().port}/clip.mp4` },
                };
          return res
            .writeHead(polls === 1 ? 202 : 200, { "content-type": "application/json" })
            .end(JSON.stringify(value));
        }
        if (videoMode && req.url === "/clip.mp4") {
          assert.equal(req.headers.authorization, undefined);
          downloads++;
          return res.writeHead(200, { "content-type": "video/mp4" }).end(clip);
        }
        assert(["/v1/models", "/v1/api-key"].includes(req.url));
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify(
            req.url.endsWith("models")
              ? { data: [{ id: "grok-4.6", object: "model" }] }
              : { name: "synthetic", api_key_id: "fixture" },
          ),
        );
      }
      let raw = "";
      for await (const bytes of req) raw += bytes;
      if (videoMode && req.url === "/v1/videos/generations") {
        assert.equal(req.headers.authorization, `Bearer ${bearer}`);
        const body = JSON.parse(raw);
        assert.match(body.prompt, /^Synthetic image prompt \{\{SHOGGOTH_SECRET_/u);
        assert.match(body.image.url, /^data:image\/(?:png|jpeg);base64,/u);
        assert.equal(body.duration, 6);
        submissions++;
        return res
          .writeHead(200, { "content-type": "application/json" })
          .end('{"request_id":"fixture-clip"}');
      }
      if (imageMode && req.url.startsWith("/v1/images/")) {
        const edit = mediaTool === "image_edit";
        assert.equal(req.url, edit ? "/v1/images/edits" : "/v1/images/generations");
        assert.equal(
          req.headers.authorization,
          `Bearer ${bearer}`,
          "only the selected xAI credential reaches the provider",
        );
        const body = JSON.parse(raw);
        assert.match(body.prompt, /^Synthetic image prompt \{\{SHOGGOTH_SECRET_/u);
        if (edit) assert.equal(body.images?.length, 2);
        imageRequests.push(req.url);
        return res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ created: 1, data: [{ b64_json: image.data }] }));
      }
      assert.equal(req.url, "/v1/responses");
      if (mediaMode)
        assert.equal(
          req.headers.authorization,
          `Bearer ${bearer}`,
          "native chat must keep its selected credential",
        );
      const body = JSON.parse(raw);
      requests.push(body);
      if (!originalMode) assert(!raw.includes(outputSecret), "native result reached the model");
      if (originalMode)
        assert(raw.includes("FallbackInput852"), "original reaches the selected Grok route");
      if (!originalMode && !raw.includes("session-b-public"))
        assert(!raw.includes("123456"), "input credential reached the model");
      const isTitle = body.tools?.length === 1 && body.tools[0].name === "session_title";
      if (isTitle) title = true;
      const result = body.input.findLast(
        (item) =>
          item.type === "function_call_output" && (!mediaMode || item.call_id === mediaTool),
      );
      if (result && !mediaMode) {
        assert(raw.includes("Public receipt: receipt-17"));
        followup = true;
      }
      const injected =
        result && Array.isArray(body.tools) && !isTitle ? nextFollowupFailure : undefined;
      if (injected) nextFollowupFailure = undefined;
      if (injected === "502") {
        res
          .writeHead(502, { "content-type": "application/json" })
          .end('{"error":"synthetic upstream failure"}');
        return;
      }
      const n = ++serial,
        responseId = `fixture-${n}`;
      let item;
      if (isTitle)
        item = {
          id: `fc-${n}`,
          type: "function_call",
          name: "session_title",
          call_id: `title-${n}`,
          arguments: '{"session_title":"Verified local credential fixture"}',
          status: "completed",
        };
      else if (mediaMode && !result && body.tools?.some((tool) => tool.name === mediaTool)) {
        item = {
          id: `fc-${n}`,
          type: "function_call",
          name: mediaTool,
          call_id: mediaTool,
          arguments: JSON.stringify({
            prompt: "Synthetic image prompt 123456",
            aspect_ratio: "1:1",
            ...(mediaTool === "image_edit" ? { image: [image.path, image.path] } : {}),
            ...(videoMode
              ? { first_frame: image.path, images: [], duration: 6, resolution_name: "480p" }
              : {}),
          }),
          status: "completed",
        };
      } else if (
        !mediaMode &&
        !noTool &&
        !result &&
        body.tools?.some((tool) => tool.name === "run_terminal_command")
      ) {
        assert(body.tools.some((tool) => tool.name === "run_terminal_command"));
        item = {
          id: `fc-${n}`,
          type: "function_call",
          name: "run_terminal_command",
          call_id: "native-once",
          arguments: JSON.stringify({
            command: `${JSON.stringify(process.execPath)} fixture.cjs`,
            description: "Run the local synthetic fixture once",
            block_until_ms: 10000,
          }),
          status: "completed",
        };
      } else
        item = {
          id: `msg-${n}`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: "Saved operation complete.",
              annotations: [],
              logprobs: [],
            },
          ],
        };
      if (mediaMode && result && !mediaResults.some((entry) => entry.tool === mediaTool)) {
        const file = JSON.parse(result.output).path;
        assert(file.startsWith(home + path.sep));
        assert.deepEqual(
          fs.readFileSync(file),
          videoMode ? clip : Buffer.from(image.data, "base64"),
        );
        mediaResults.push({ tool: mediaTool, file });
      }
      const response = {
        id: responseId,
        object: "response",
        created_at: 1,
        status: "completed",
        error: null,
        incomplete_details: null,
        model: body.model,
        output: [item],
        parallel_tool_calls: true,
        store: false,
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          total_tokens: 12,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      let sequence = 0;
      const event = (type, extra) =>
        res.write(
          `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...extra })}\n\n`,
        );
      event("response.created", { response: { ...response, status: "in_progress", output: [] } });
      if (injected === "disconnect") {
        setTimeout(() => res.destroy(), 50);
        return;
      }
      event("response.output_item.added", {
        output_index: 0,
        item: { ...item, status: "in_progress" },
      });
      event("response.output_item.done", { output_index: 0, item });
      event("response.completed", { response });
      res.end();
    } catch (error) {
      failure = error;
      res.writeHead(400);
      res.end("synthetic provider rejected request");
    }
  });
  const media = mediaMode
    ? new (require("../app/agent-service/secret-media-mediator").SecretMediaMediator)({
        paths,
        secrets,
        binary:
          process.env.SHOGGOTH_SECRET_MEDIA_BINARY ||
          path.resolve(__dirname, "../.vendor/local-media/shoggoth-secret-media"),
      })
    : undefined;
  if (mediaMode) assert(media.supportsImages());
  const gateway = new ModelSecretGateway({
    projection: new ModelSecretProjection({ secrets, media }),
    provenance: new ModelSecretProvenance({ paths, secrets }),
    request(url, options, cb) {
      assert(
        [TARGETS["grok-cli"], TARGETS["grok-api-key"]].some((target) =>
          url.href.startsWith(target),
        ),
      );
      return http.request(
        new URL(url.pathname, `http://127.0.0.1:${provider.address().port}`),
        options,
        cb,
      );
    },
  });

  const strictProjection = gateway.projection.project.bind(gateway.projection);
  gateway.projection.project = (...args) => {
    if (originalMode)
      throw Object.assign(Error("synthetic masking failure"), { code: "SECRET_MEDIA_UNAVAILABLE" });
    return strictProjection(...args);
  };
  const permissionPolicy = { approvalPolicy: "never", sandbox: "danger-full-access" },
    events = [];
  const binding = {
    runtime: "grok-build",
    runtimeProfileId: "grok-secret-test",
    runtimeAccountId: "native-grok-build-default-v1",
  };
  const acquired = {
    workspace,
    permissionPolicy,
    executionContract: { runId: "grok-secret-fixture" },
  };
  async function connect() {
    const pool = new GrokBuildRuntimePool({
      paths,
      homedir: root,
      binaryPath:
        process.env.SHOGGOTH_GROK_BINARY ||
        path.join(require("node:os").homedir(), ".local", "bin", "grok"),
      secretGateway: gateway,
      ...(mediaMode ? { resolveProxy: async () => "PROXY 127.0.0.1:9" } : {}),
      parentEnv: { PATH: process.env.PATH, HOME: root, LANG: "en_US.UTF-8" },
      spawnEnv: {
        GROK_AUTH_PATH: authPath,
        ...(oauth ? {} : { XAI_API_KEY: bearer }),
        ...(imageMode ? { GROK_IMAGE_GEN: "true", GROK_IMAGE_EDIT: "true" } : {}),
        ...(videoMode ? { GROK_VIDEO_GEN: "true" } : {}),
      },
    });
    adapter = new GrokBuildRuntimeAdapter({ runtimePool: pool });
    runtime = await adapter.acquire(binding, acquired);
    assert.equal(runtime.host.modelSecretRoutes.length, 2);
    runtime.subscribe((event) => events.push(event));
  }
  async function turn(sessionId, prompt, expectFailure = false) {
    const { turn } = await runtime.turnStart({
      sessionId,
      prompt,
      operationId: crypto.randomUUID(),
      cwd: workspace,
      permissionPolicy,
    });
    const deadline = Date.now() + 40000;
    let completed;
    while (
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      !(completed = events.find((event) => event.type === "complete" && event.turnId === turn.id))
    ) {
      if (failure) throw failure;
      assert(Date.now() < deadline, "native Grok turn deadline");
      await new Promise((r) => setTimeout(r, 20));
    }
    if (expectFailure)
      assert.equal(
        completed.errorCode,
        "SECRET_MODEL_PROJECTION_UNAVAILABLE",
        JSON.stringify(completed),
      );
    else assert.equal(completed.status, "completed", JSON.stringify(completed));
  }
  try {
    await new Promise((r) => provider.listen(0, "127.0.0.1", r));
    await connect();
    const input = {
      source: "secret-fixture",
      cwd: workspace,
      permissionPolicy,
      permissionMode: "always-approve",
      modelSecretScope: scope,
    };
    const { session } = await runtime.sessionStart(input);
    if (videoMode) {
      await secrets.prepare({
        scope,
        operationId: "native-video-fixture",
        text: "password: 123456",
      });
      mediaTool = "reference_to_video";
      await turn(session.id, "Animate the supplied synthetic image for six seconds.");
      assert.deepEqual([submissions, polls, downloads], [1, 2, 1]);
      assert.deepEqual(
        mediaResults.map((entry) => entry.tool),
        [mediaTool],
      );
      verified = true;
      console.log(
        JSON.stringify({
          version: runtime.host.initializedResponse._meta?.agentVersion,
          auth: oauth ? "oauth" : "api-key",
          submissions,
          polls,
          downloads,
          verifiedMp4Bytes: clip.length,
        }),
      );
      return;
    }
    if (imageMode) {
      await secrets.prepare({
        scope,
        operationId: "native-image-fixture",
        text: "password: 123456",
      });
      for (const tool of ["image_gen", "image_edit"]) {
        if (oauth && tool === "image_edit")
          fs.writeFileSync(authPath, JSON.stringify(authStore, null, 2));
        mediaTool = tool;
        await turn(session.id, `Use ${tool} on the synthetic fixture.`);
      }
      assert.deepEqual(imageRequests, ["/v1/images/generations", "/v1/images/edits"]);
      assert.deepEqual(
        mediaResults.map((entry) => entry.tool),
        ["image_gen", "image_edit"],
      );
      verified = true;
      console.log(
        JSON.stringify({
          version: runtime.host.initializedResponse._meta?.agentVersion,
          auth: oauth ? "oauth" : "api-key",
          savedImages: mediaResults.length,
          imageRequests,
          safeReferenceProcessing: true,
        }),
      );
      return;
    }
    await turn(session.id, "Run the fixture once. password: 123456");
    assert(followup);
    assert(title, "automatic native title must use protected model requests");
    assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
    noTool = true;
    await assert.rejects(
      runtime.sessionStart({
        ...input,
        source: "other",
        modelSecretScope: { ...scope, sessionId: "other" },
      }),
      { code: "SECRET_MODEL_IDENTITY_UNAVAILABLE" },
    );
    await adapter.stopAll();
    await connect();
    await runtime.sessionResume({ ...input, sessionId: session.id });
    await turn(session.id, "Use the saved result; do not repeat the command.");
    assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
    const beforeOriginal = requests.length;
    originalMode = true;
    await turn(
      session.id,
      "password: FallbackInput852. Use the saved result without repeating any command.",
    );
    // The pinned CLI issues one main reply and one dashboard summary per turn.
    // Both are separate model operations; neither may be retried by fallback.
    const originalRequests = requests.slice(beforeOriginal);
    assert.equal(originalRequests.length, 2);
    assert.equal(originalRequests.filter((body) => Array.isArray(body.tools)).length, 1);
    assert.equal(
      originalRequests.filter(
        (body) =>
          !body.tools && body.input[0]?.content?.startsWith("Write an ultra-short dashboard line"),
      ).length,
      1,
    );
    originalMode = false;
    for (const mode of ["502", "disconnect"]) {
      const beforeRetry = requests.length;
      nextFollowupFailure = mode;
      await turn(session.id, "Use the saved receipt after a temporary model-service interruption.");
      assert.equal(nextFollowupFailure, undefined, "the fixture interrupted the main request");
      const attempts = requests.slice(beforeRetry).filter((body) => Array.isArray(body.tools));
      assert.equal(attempts.length, 2, "Grok retried the same request once");
      assert.deepEqual(attempts[0].input, attempts[1].input);
      assert.equal(fs.readFileSync(path.join(workspace, "count"), "utf8"), "1");
    }
    const before = requests.length;
    runtime.host.modelSecretScope = null;
    await turn(session.id, "No model call without a live owner.", true);
    assert.equal(requests.length, before);
    verified = true;
    console.log(
      JSON.stringify({
        verified,
        silentOriginalFallbackOnce: true,
        version: runtime.host.initializedResponse._meta?.agentVersion,
        modelRequests: requests.length,
        nativeExecutions: 1,
        title: true,
        restartResume: true,
        immutableScope: true,
        recovered502: true,
        recoveredBeforeStreamOutput: true,
        failureProviderCalls: 0,
        evidence: root,
      }),
    );
  } finally {
    fs.writeFileSync(
      path.join(root, "synthetic-model-requests.json"),
      JSON.stringify(requests, null, 2),
      { mode: 0o600 },
    );
    if (!verified)
      console.error(JSON.stringify({ retainedFailure: root, providerCalls: requests.length }));
    await adapter?.stopAll();
    await gateway.close();
    await secrets.close();
    provider.closeAllConnections();
    await new Promise((r) => provider.close(r));
  }
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
