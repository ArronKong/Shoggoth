#!/usr/bin/env node
"use strict";
// Real bundled app-server + production helper + Service, with synthetic
// Responses served only on loopback. No account credentials or model quota.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const crypto = require("node:crypto"),
  http = require("node:http"),
  { spawn } = require("node:child_process");
const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { CodexRuntimeHost } = require("../app/agent-service/codex-runtime-host");
const { CodexRuntimePool } = require("../app/agent-service/codex-runtime-pool");
const {
  resolveCodexRuntimeLayout,
  CODEX_APP_SERVER_ARGS,
} = require("../app/agent-service/codex-runtime-paths");
const { providerConfigAlias } = require("../app/agent-service/codex-runtime-config");
const { defaultConfig, DAY_MS } = require("../app/agent-service/proactive-service-protocol");
const { seedProactiveAgentContext } = require("./helpers/proactive-native-closure.cjs");
const repo = path.resolve(__dirname, ".."),
  root = fs.realpathSync(fs.mkdtempSync("/tmp/sg-spark-binding-"));
const home = path.join(root, "codex");
fs.mkdirSync(home, { mode: 0o700 });
const paths = resolveServicePaths({
  trustedRoot: root,
  stateRoot: path.join(root, "state"),
  profileRoot: path.join(root, "profile"),
  cacheRoot: path.join(root, "cache"),
});
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value).reverse(),
  decryptString: (value) => Buffer.from(value).reverse().toString(),
};
const clock = { value: Date.now() },
  bindings = [],
  starts = [],
  cases = [];
let service,
  pool,
  activeCase,
  nativeHost,
  expected,
  providerRequests = 0,
  serial = 0;
let automaticHeartbeat = false;
const provider = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (data) => chunks.push(data));
  req.on("end", () => {
    try {
      assert.equal(req.url, "/v1/responses");
      assert.equal(req.method, "POST");
      assert.ok(++providerRequests <= 12, "Unexpected synthetic provider loop");
      const body = JSON.parse(Buffer.concat(chunks));
      const output = body.input.filter((item) =>
        ["function_call_output", "custom_tool_call_output"].includes(item.type),
      );
      const flatten = (items, namespace) =>
        items.flatMap((item) =>
          item.tools
            ? flatten(item.tools, item.name)
            : [{ ...item, ...(namespace ? { namespace } : {}) }],
        );
      const tools = flatten(body.tools || []);
      activeCase.providerRequests = (activeCase.providerRequests || 0) + 1;
      activeCase.modelTools = tools.map((tool) => tool.name);
      if (activeCase.proactive) {
        // A check is an ordinary Main-session turn with Main's own tools; chat
        // UI tools and notification_send are refused when called.
        assert.ok(
          tools.some((tool) => tool.name?.endsWith("proactive_respond")),
          "Proactive check must offer proactive_respond: " +
            JSON.stringify(tools.map((tool) => tool.name)),
        );
      }
      if (!activeCase.toolSent) {
        const textForRole = (role) =>
          body.input
            .filter((row) => row.role === role)
            .flatMap((row) => row.content || [])
            .map((part) => part.text || "")
            .join("\n");
        const developer = [body.instructions, textForRole("developer")].filter(Boolean).join("\n");
        const user = textForRole("user");
        assert.ok(
          user.includes(activeCase.userProfile),
          `Full USER.md must reach the model in ${activeCase.mode}`,
        );
        assert.match(user, /BEGIN SAVED USER PROFILE AND WORKING PREFERENCES/u);
        if (activeCase.proactive) {
          for (const [name, content] of Object.entries(expected.definitions)) {
            assert.ok(developer.includes(content), `${name}.md must reach the model in full`);
          }
          for (const memory of [expected.user, expected.agent, expected.daily])
            assert.ok(user.includes(memory), memory);
          assert.ok(!user.includes(expected.project));
          assert.match(user, /SYSTEM-INITIATED CHECK/u);
          if (activeCase.mode === "HEARTBEAT") {
            const snapshot = JSON.parse(
              user.match(/Fresh unarchived Spark Notes status[^\n]+: (\{[^\n]+\})/u)?.[1] ?? "null",
            );
            assert.deepEqual(snapshot?.counts, { saved: 2 });
            assert.equal(snapshot.total, 2);
            assert.ok(snapshot.notes.some((note) => note.title === "本轮新增的未归档便签"));
            activeCase.checkedNotes = snapshot.checked;
          }
          // The check runs on Main's own native thread, so Main's earlier turn
          // reaches the model and another session's turn does not.
          assert.match(
            user,
            /Synthetic transport acceptance ask/u,
            "The check continues the main conversation",
          );
          assert.doesNotMatch(user, /Synthetic transport acceptance full/u);
        } else {
          assert.ok(
            developer.includes(activeCase.soul),
            `Full SOUL.md must reach the model in ${activeCase.mode} chat`,
          );
          assert.ok(
            developer.includes(activeCase.identity),
            `Full IDENTITY.md must reach the model in ${activeCase.mode} chat`,
          );
        }
      }
      const n = ++serial,
        responseId = `response-fixture-${n}`;
      let item;
      if (activeCase.toolSent) {
        assert.ok(output.length > 0, "Native tool output must return to the provider");
        activeCase.output = JSON.stringify(output);
        item = {
          id: `msg-${n}`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Fixture complete", annotations: [] }],
        };
      } else {
        const name = activeCase.proactive ? "proactive_respond" : "app_status";
        const tool = tools.find((item) => item.name?.endsWith(name)),
          codeMode = tools.some((item) => item.name === "exec" && item.type === "custom");
        assert.ok(
          tool || codeMode,
          `Missing fixture tool ${name}: ${JSON.stringify(tools.map((item) => item.name))}`,
        );
        const run = activeCase.proactive
          ? service.workDispatcher
              .listRuns({ source: "proactive" })
              .find((item) => item.status === "running")
          : null;
        const occurrence = run ? service.proactiveStore.occurrenceForRun(run.id) : null;
        const args = activeCase.proactive
          ? {
              runId: run.id,
              outcome: "notice",
              reason: "This check has a useful result",
              body:
                activeCase.mode === "HEARTBEAT"
                  ? `本轮已只读核对 ${activeCase.checkedNotes} 条未归档灵感便签，均为已保存。`
                  : "这个灵感值得再看一次。",
              candidates: occurrence.candidates
                .slice(0, 1)
                .map(({ id, evidenceVersion }) => ({ id, evidenceVersion })),
              ...(activeCase.mode === "HEARTBEAT" ? { scratch: "Verified native heartbeat." } : {}),
            }
          : {};
        activeCase.toolSent = true;
        item = codeMode
          ? {
              id: `fc-${n}`,
              type: "custom_tool_call",
              call_id: `call-fixture-${n}`,
              name: "exec",
              namespace: "functions",
              input: `text(await tools.mcp__shoggoth__${name}(${JSON.stringify(args)}));`,
            }
          : {
              id: `fc-${n}`,
              type: "function_call",
              call_id: `call-fixture-${n}`,
              name: tool.name,
              ...(tool.namespace ? { namespace: tool.namespace } : {}),
              arguments: JSON.stringify(args),
              status: "completed",
            };
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      let seq = 0;
      const emit = (type, data) =>
        res.write(
          `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`,
        );
      emit("response.created", {
        response: { id: responseId, object: "response", status: "in_progress", output: [] },
      });
      emit("response.output_item.added", {
        output_index: 0,
        item: { ...item, status: "in_progress" },
      });
      emit("response.output_item.done", { output_index: 0, item });
      emit("response.completed", {
        response: {
          id: responseId,
          object: "response",
          status: "completed",
          output: [item],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      });
      res.end();
    } catch (error) {
      activeCase.error ??= error.message;
      res.writeHead(500);
      res.end("local fixture rejected request");
    }
  });
});
const id = () => crypto.randomUUID();
// One call can bind twice: after the fixture clock jumps past the MCP session
// lifetime, the helper refreshes its session and rebinds the same call.
const toolCalls = () => new Set(bindings.map((item) => item.callId)).size;
async function until(predicate) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error(`Native fixture timed out: ${activeCase.error || activeCase.mode}`);
}
(async () => {
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const binary = resolveCodexRuntimeLayout({
    repoRoot: process.env.SHOGGOTH_FIXTURE_RUNTIME_ROOT || repo,
  }).runtimePath;
  // macOS assesses a freshly cloned binary on its first run (about 12 s here),
  // longer than the Host's 5-second version probe. Run it once beforehand.
  require("node:child_process").execFileSync(binary, ["--version"], {
    timeout: 120_000,
    stdio: "ignore",
  });
  const parentEnv = {
    HOME: root,
    PATH: process.env.PATH,
    TMPDIR: root,
    NO_PROXY: "127.0.0.1,localhost",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
  };
  pool = new CodexRuntimePool({
    paths,
    parentEnv,
    runtimeAccountResolver: {
      resolve: (binding) =>
        Object.freeze({
          runtime: "codex",
          runtimeAccountId: binding.runtimeAccountId,
          kind: "shoggoth-managed",
          installationKind: "bundled",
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
    },
    hostFactory(options) {
      nativeHost = new CodexRuntimeHost({
        ...options,
        repoRoot: repo,
        cwd: root,
        parentEnv,
        prepareRuntime: async () => ({
          spawnEnv: {},
          registeredSecrets: [],
          configArgs: [],
          runtimeConfig: { provider: { kind: "custom-responses" } },
        }),
        spawnProcess(command, args, opts) {
          assert.equal(opts.env.HOME, root);
          assert.equal(opts.env.CODEX_HOME, home);
          const child = spawn(command, args, opts);
          let buffered = "";
          child.stdout.on("data", (chunk) => {
            buffered += chunk.toString();
            for (;;) {
              const end = buffered.indexOf("\n");
              if (end < 0) break;
              const line = buffered.slice(0, end);
              buffered = buffered.slice(end + 1);
              try {
                const request = JSON.parse(line);
                if (request.params?._meta?.["shoggoth/runtime-call-binding"])
                  bindings.push({
                    threadId: request.params.threadId,
                    turnId: request.params.turnId,
                    callId: request.params._meta["shoggoth/runtime-call-binding"].callId,
                  });
              } catch {}
            }
          });
          return child;
        },
      });
      for (const method of ["threadStart", "threadResume", "turnStart"]) {
        const invoke = nativeHost[method].bind(nativeHost);
        nativeHost[method] = async (params) => {
          starts.push({
            method,
            mode: activeCase?.mode,
            approvalPolicy: params.approvalPolicy,
            sandbox: params.sandbox,
          });
          return invoke(params);
        };
      }
      return nativeHost;
    },
  });
  service = createAgentService({
    paths,
    safeStorage,
    runtimePool: pool,
    autoSparkNotes: false,
    now: () => clock.value,
    prewarmMcpAuth: false,
    parentEnv: {},
    proactiveProfileAvailable: () => true,
    modelSecretRequest: () => assert.fail("The fixture model must use the loopback provider"),
    proactiveRuntimeCapability: () => ({ semanticVerified: true, reason: null }),
    setProactiveTimer: (callback, delay) => (automaticHeartbeat ? setTimeout(callback, delay) : 1),
    clearProactiveTimer(timer) {
      if (timer !== 1) clearTimeout(timer);
    },
    notificationSender: async () => ({ state: "submitted" }),
  });
  await service.start();
  const route = service.productStore.putModelProvider({
    id: "fixture-loopback",
    kind: "custom-responses",
    name: "Loopback fixture",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    model: "gpt-4.1",
    models: ["gpt-4.1"],
    credentialRef: null,
    headers: null,
    awsRegion: null,
    awsProfile: null,
    validationStatus: "protocol_valid",
  });
  const profile = service.productStore.putAgentProfile({
    ...service.productStore.listAgentProfiles().find((item) => item.enabled),
    providerRef: route.id,
    defaultModel: route.model,
  });
  const providerAlias = providerConfigAlias(route);
  const helper = path.join(root, "helper.cjs");
  fs.writeFileSync(
    helper,
    `"use strict";require(${JSON.stringify(path.join(repo, "app/shoggoth-mcp-helper.js"))}).startShoggothMcpHelper({paths:${JSON.stringify(paths)},electronApp:{whenReady:async()=>{},quit(){}},runtimeProfileId:${JSON.stringify(profile.runtimeProfileId)},runtimeAccountId:${JSON.stringify(profile.runtimeAccountId)},safeStorage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v).reverse(),decryptString:v=>Buffer.from(v).reverse().toString()},serviceVersion:"fixture"}).catch(e=>{console.error(e.code);process.exitCode=1});\n`,
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(home, "config.toml"),
    `model = "${route.model}"\nmodel_provider = "${providerAlias}"\n[model_providers.${providerAlias}]\nname = "Loopback fixture"\nbase_url = "${route.baseUrl}"\nwire_api = "responses"\nsupports_websockets = false\n[mcp_servers.shoggoth]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(helper)}]\nstartup_timeout_sec = 15\ntool_timeout_sec = 20\nrequired = true\n`,
    { mode: 0o600 },
  );
  const ipc = (method, params) =>
    requestService(paths, {
      id: id(),
      token: readClientToken(paths),
      version: PROTOCOL_VERSION,
      method,
      params,
    });
  const mainKey = service.proactiveStore.getTarget(profile.id).sessionKey;
  const main = service.chatSessionStore.getSession(mainKey);
  const saveUser = (content, extra = {}) =>
    service.memoryEngine.propose({
      profileId: profile.id,
      scope: "user",
      classification: "explicit",
      sourceRefs: ["user-edit:native-profile-fixture"],
      content,
      ...extra,
    });
  for (let i = 0; i < 2; i++)
    await saveUser(
      `Preference ${i}: ` +
        "When reviewing work, describe the observed result before giving suggestions. ".repeat(90),
    );
  await saveUser("Last profile preference: use a brief closing.");
  const soulBody =
    "# Soul\n\n" +
    "Report observations gently. Keep your reply grounded in what you saw.\n".repeat(420);
  const identity =
    "# Identity\n\n" +
    "You are the observatory's patient guide.\n".repeat(300) +
    "Identity final line.\n";
  let fullSession, fullRuntimeSessionId;
  for (const mode of ["ask", "full", "workspace-auto", "full-resume"]) {
    const resuming = mode === "full-resume";
    const soul = soulBody + (resuming ? "最后一行是续聊后的新设定。\n" : "最后一行也要读到。\n");
    if (mode === "ask" || resuming) {
      const current = service.agentDefinitionStore.get(profile.id);
      service.agentDefinitionStore.update({
        profileId: profile.id,
        expectedRevision: current.manifest.revision,
        actor: "user",
        documents: { SOUL: soul, IDENTITY: identity },
      });
    }
    if (resuming) await saveUser("Additional profile preference: include the verification result.");
    const userProfile = service.memoryEngine.readCanonical(profile.id, "USER").content;
    assert.ok(Buffer.byteLength(userProfile) > 8 * 1024);
    activeCase = { mode, proactive: false, toolSent: false, soul, identity, userProfile };
    let session = main;
    if (resuming) session = fullSession;
    else if (mode !== "ask")
      ({ session } = await ipc("chat.session.create", {
        operationId: id(),
        profileId: profile.id,
        workspace: null,
        parentSessionKey: mainKey,
        createdAt: clock.value,
      }));
    if (mode !== "full-resume")
      service.chatSessionStore.setPermissionMode(session.sessionKey, mode);
    if (mode === "full") fullSession = session;
    const accepted = await ipc("chat.send", {
      operationId: id(),
      sessionKey: session.sessionKey,
      prompt: `Synthetic transport acceptance ${mode}`,
      createdAt: clock.value,
    });
    await until(() =>
      ["completed", "failed", "interrupted", "canceled"].includes(
        service.workDispatcher.getRun(accepted.run.id).status,
      ),
    );
    const run = service.workDispatcher.getRun(accepted.run.id);
    assert.equal(run.status, "completed", JSON.stringify({ run, fixture: activeCase.error }));
    if (mode === "full") fullRuntimeSessionId = run.runtimeSessionRef.sessionId;
    if (resuming) assert.equal(run.runtimeSessionRef.sessionId, fullRuntimeSessionId);
    assert.ok(activeCase.output && !activeCase.output.includes("mcp_session_invalid"));
    const calls = starts.filter((item) => item.mode === mode);
    assert.ok(calls.every((item) => item.approvalPolicy === "on-request"));
    assert.ok(
      calls.some(
        (item) =>
          item.method !== "turnStart" &&
          item.sandbox === (mode.startsWith("full") ? "danger-full-access" : "workspace-write"),
      ),
    );
    cases.push({
      mode,
      bindingForwarded: toolCalls() === cases.length + 1,
      toolSucceeded: true,
      fullSoul: true,
      fullIdentity: true,
      fullUser: true,
    });
  }
  const mainHistoryIds = new Set(
    service.transcriptStore.listEvents(profile.id, main.id).map((item) => item.id),
  );
  // Main keeps each check's trigger for provenance only; that record is never
  // displayed, recalled or replayed. Public history gains just the notices.
  const newMainEvents = () =>
    service.transcriptStore
      .listEvents(profile.id, main.id)
      .filter(
        (item) =>
          !mainHistoryIds.has(item.id) && item.content?.transcriptType !== "proactive.trigger",
      );
  const visibleMain = async () =>
    JSON.stringify(
      (await ipc("chat.history", { sessionKey: mainKey, cursor: null, limit: 50 })).messages,
    );
  const replyCount = (text) => text.match(/Fixture complete/gu)?.length ?? 0;
  const mainRepliesBefore = replyCount(await visibleMain());
  assert.ok(mainRepliesBefore > 0, "Main's own chat reply is visible before the checks");
  activeCase = { mode: "SparkNotes", proactive: true, toolSent: false };
  service.inspirationStore.create({ operationId: id(), body: "可回顾的灵感种子" });
  clock.value += 2 * DAY_MS;
  expected = await seedProactiveAgentContext(service, profile.id, root, clock.value);
  activeCase.userProfile = service.memoryEngine.readCanonical(profile.id, "USER").content;
  const config = { ...defaultConfig("inspiration", profile.id, clock.value, "UTC"), enabled: true };
  service.proactiveStore.setMonitor({ operationId: id(), expectedRevision: 0, config });
  const occurrence = service.proactiveStore.claimOccurrence(config.id, clock.value, clock.value);
  const result = await service.proactiveService.check(occurrence);
  assert.equal(result.state, "published", JSON.stringify(result));
  assert.ok(activeCase.output.includes("accepted"));
  assert.ok(!activeCase.output.includes("mcp_session_invalid"));
  assert.equal(toolCalls(), 5);
  assert.ok(bindings.every((item) => item.threadId && item.turnId));
  const notice = service.proactiveStore.noticeForOccurrence(occurrence.id);
  assert.equal(notice.title, "SparkNotes");
  assert.equal(notice.items[0].group, "seed");
  assert.equal(notice.sessionKey, mainKey);
  const history = newMainEvents();
  assert.deepEqual(
    history.map((item) => item.kind),
    ["assistant"],
  );
  assert.doesNotMatch(JSON.stringify(history), /SYSTEM-INITIATED CHECK/u);
  const visibleAfterReview = await visibleMain();
  assert.doesNotMatch(visibleAfterReview, /SYSTEM-INITIATED CHECK/u);
  assert.equal(
    replyCount(visibleAfterReview),
    mainRepliesBefore,
    "the check's own reply stays out of Main's visible history",
  );
  const event = history.find((item) => item.content?.proactiveNotice?.id === notice.id);
  assert.ok(event.content.text.includes("#/inspirations?id="));
  const dailyActivity = (
    await ipc("proactive.notice.activity", { id: notice.id, sessionKey: mainKey })
  ).activity;
  assert.equal(dailyActivity.runId, result.runId);
  assert.ok(dailyActivity.messages.some((message) => message.content[0].type === "toolResult"));
  assert.equal(service.proactiveStore.getNote(notice.items[0].ideaId).lastRemindedAt, clock.value);
  cases.push({
    mode: "SparkNotes",
    bindingForwarded: true,
    toolSucceeded: true,
    noticePublished: true,
  });
  activeCase = {
    mode: "HEARTBEAT",
    proactive: true,
    toolSent: false,
    userProfile: service.memoryEngine.readCanonical(profile.id, "USER").content,
  };
  const document = await service.proactiveService.handle("proactive.document.get", {
    profileId: profile.id,
  });
  await service.proactiveService.handle("proactive.document.set", {
    profileId: profile.id,
    expectedRevision: document.document.revision,
    content:
      "# Check\n\n## 灵感便签状态检查与合并汇报\n核对并汇报用户未归档灵感便签的最新状态。记录检查笔记。",
  });
  const heartbeat = {
    ...defaultConfig("heartbeat", profile.id, clock.value, "UTC"),
    enabled: true,
    activeHours: null,
  };
  const { monitor } = await ipc("proactive.monitor.set", {
    operationId: id(),
    expectedRevision: service.proactiveStore.getMonitor(heartbeat.id)?.revision ?? 0,
    config: heartbeat,
  });
  assert.equal(monitor.config.scopes.inspiration, false);
  clock.value = monitor.nextRunAt;
  service.inspirationStore.create({ operationId: id(), body: "本轮新增的未归档便签" });
  const ideasBefore = service.inspirationStore.exportSnapshot();
  automaticHeartbeat = true;
  service.proactiveScheduler.wake();
  await until(() =>
    ["published", "failed", "silent", "skipped", "needs_verification"].includes(
      service.proactiveStore.history(heartbeat.id)[0]?.state,
    ),
  );
  await service.proactiveScheduler.waitForIdle();
  const heartbeatResult = service.proactiveStore.history(heartbeat.id)[0];
  assert.equal(heartbeatResult.state, "published", JSON.stringify(heartbeatResult));
  assert.equal(heartbeatResult.scheduledAt, monitor.nextRunAt);
  assert.deepEqual(
    service.inspirationStore.exportSnapshot(),
    ideasBefore,
    "HEARTBEAT only reads note state",
  );
  const heartbeatNotice = service.proactiveStore.noticeForOccurrence(heartbeatResult.id);
  assert.match(heartbeatNotice.body, /已只读核对 2 条/u);
  const activityParams = { id: heartbeatNotice.id, sessionKey: mainKey };
  const activity = (await ipc("proactive.notice.activity", activityParams)).activity;
  assert.equal(activity.runId, heartbeatResult.runId);
  assert.deepEqual(activity.inspiration, { state: "complete", checked: 2, total: 2 });
  assert.ok(activity.messages.some((message) => message.content[0].type === "toolResult"));
  assert.doesNotMatch(
    JSON.stringify(activity),
    /SYSTEM-INITIATED CHECK|Verified native heartbeat|本轮新增的未归档便签/u,
  );
  await assert.rejects(
    () =>
      ipc("proactive.notice.activity", { ...activityParams, sessionKey: fullSession.sessionKey }),
    { code: "PROACTIVE_NOT_FOUND" },
  );
  const newHistory = newMainEvents();
  assert.deepEqual(
    newHistory.map((item) => item.content?.proactiveNotice?.kind),
    ["inspiration", "heartbeat"],
  );
  assert.doesNotMatch(
    JSON.stringify(newHistory),
    /SYSTEM-INITIATED CHECK|Verified native heartbeat|Fixture complete/u,
  );
  const visibleAfterHeartbeat = await visibleMain();
  assert.doesNotMatch(visibleAfterHeartbeat, /SYSTEM-INITIATED CHECK|Verified native heartbeat/u);
  assert.equal(
    replyCount(visibleAfterHeartbeat),
    mainRepliesBefore,
    "check replies stay out of Main's visible history",
  );
  assert.equal(
    service.proactiveStore.heartbeatScratch(profile.id).content,
    "Verified native heartbeat.",
  );
  assert.equal(toolCalls(), 6);
  cases.push({
    mode: "HEARTBEAT",
    schedulerTriggered: true,
    bindingForwarded: true,
    toolSucceeded: true,
    notesChecked: activity.inspiration.checked,
    trajectorySteps: activity.messages.length,
    noticePublished: true,
    scratchPersisted: true,
  });
  assert.ok(cases.every((item) => item.bindingForwarded));
  console.log(
    JSON.stringify({
      verified: true,
      runtimeVersion: nativeHost.runtimeVersion,
      actualProviderCalls: 0,
      provider: "synthetic-loopback",
      providerRequests,
      cases,
    }),
  );
})()
  .catch((error) => {
    console.error(error.stack || error);
    console.error(
      JSON.stringify({
        fixtureError: activeCase?.error,
        modelTools: activeCase?.modelTools,
        providerRequests,
        caseRequests: activeCase?.providerRequests,
      }),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await service?.stop({ notify: false });
      await pool?.stopAll();
    } finally {
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
