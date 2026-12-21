"use strict";
// The runtime transport, search provider and pixels are synthetic. Use the real Service,
// session creation, IPC, secret projection, registry and Chat history reader.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { relativePoint } = require("../app/desktop-companion-controller");
const { SecretMediaMediator } = require("../app/agent-service/secret-media-mediator");
const { thoughtfulFollowThrough } = require("../app/agent-service/thoughtful-follow-through");

async function companionFixture(root, desktop = false, directOptions = {}) {
  const turns = [],
    inspected = [],
    tools = [],
    completions = [];
  // Let the UI inspect the streaming state before the fixture finishes the turn.
  const searchStream = Promise.withResolvers();
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const f = await openHandoffFixture({
    root,
    catalogs: desktop ? { codex: ["fixture-model", "other-model"] } : undefined,
    serviceOptions: {
      ...directOptions,
      webService: directOptions.webService ?? {
        async call(name, args) {
          tools.push({ name, args });
          return {
            text: "Fixture page",
            sources: [{ title: "Fixture", url: "https://example.org" }],
            untrusted: true,
          };
        },
      },
      secretMedia: {
        async projectResult(_scope, value) {
          return value;
        },
        async projectInline(scope, { data, mimeType }) {
          assert.match(scope.sessionId, /^screen_companion:/);
          inspected.push(data);
          if (inspected.length === 3) await delay(300); // Stop while inspection is still pending.
          const pixels = Buffer.from(data, "base64");
          // Distinguish the inspected image from raw input in the Service test.
          if (!desktop) pixels.write("ffd8ff", 0, "hex");
          return { data: pixels, mimeType };
        },
      },
    },
    prepareManager(manager) {
      manager.canSendScreenImage = (runtime) => runtime === "codex";
      const acquire = manager.acquire.bind(manager);
      manager.acquire = async (...args) => {
        const handle = await acquire(...args);
        const raw = handle.host;
        if (raw.threadSetName) return handle;
        raw.threadSetName = raw.threadArchive = raw.threadDelete = async () => ({});
        for (const name of ["threadStart", "threadResume"]) {
          const method = raw[name].bind(raw);
          raw[name] = async (input) => {
            assert.notEqual(input.ephemeral, true);
            assert.notEqual(input.config?.web_search, "disabled");
            return { ...(await method(input)), approvalsReviewer: input.approvalsReviewer };
          };
        }
        const start = raw.turnStart.bind(raw);
        raw.turnStart = async (input) => {
          const result = await start(input);
          const image = input.input.find((part) => part.type === "image");
          const turn = {
            ...input,
            prompt: input.input[0].text,
            companionImage: image && { data: image.url.split(",")[1] },
          };
          turns.push(turn);
          const index = turns.length;
          const complete = async () => {
            const search = turn.prompt.includes("你搜一下这个功能");
            const narrate = turn.prompt.includes("播报进度");
            await delay(desktop && index === 1 ? 1600 : desktop && search ? 650 : 200);
            const run = f.service.productStore.getWorkRunByIdempotencyKey(
              "shoggoth:chat-send:" + input.clientUserMessageId,
            );
            assert.equal(run.source, "chat");
            assert.equal(run.runtimeSessionRef.sessionId, input.threadId);
            if (narrate) {
              const item = {
                known: true,
                threadId: input.threadId,
                turnId: result.turn.id,
                itemId: "intro-" + run.id,
                phase: "commentary",
              };
              const text = search
                ? "我查一下 OpenAI 公开的实现细节，重点看实时感知、电脑操作和安全控制。"
                : "我看一下这张图。";
              raw.emit({ ...item, type: "text_delta", delta: text.slice(0, 4) });
              raw.emit({ ...item, type: "text_delta", delta: text.slice(4) });
              raw.emit({ ...item, type: "text", method: "item/completed", text });
            }
            if (search) {
              const { runtimeProfileId, runtimeAccountId } = run.runtimeSessionRef;
              for (const [name, params] of [
                ["web_search", { query: "fixture" }],
                ["web_fetch", { url: "https://example.org" }],
              ]) {
                const event = {
                  known: true,
                  threadId: input.threadId,
                  turnId: result.turn.id,
                  itemId: name,
                  toolCallId: name,
                };
                const activityTitle = name === "web_search" ? "查找公开资料" : "阅读接口说明";
                const tool = {
                  kind: "mcpToolCall",
                  server: "shoggoth",
                  name,
                  input: narrate ? { ...params, activityTitle } : params,
                };
                raw.emit({
                  ...event,
                  type: "tool_start",
                  method: "item/started",
                  tool: { ...tool, status: "inProgress" },
                });
                if (desktop && name === "web_search") await delay(1900);
                const response = await f.service.workRunCoordinator.invokeRuntimeCapability(
                  { runId: run.id, runtimeProfileId, runtimeAccountId, kind: "mcp" },
                  (scope) =>
                    f.service.mcpProductToolController.handle(
                      name,
                      params,
                      { profileId: run.profileId, callId: randomUUID() },
                      scope,
                    ),
                );
                assert.equal(response.text, "Fixture page");
                raw.emit({
                  ...event,
                  type: "tool_result",
                  method: "item/completed",
                  tool: { ...tool, status: "completed", output: response.text },
                });
              }
            }
            if (turn.prompt.includes("审批测试")) {
              const decision = await raw.request(
                "item/commandExecution/requestApproval",
                {
                  threadId: input.threadId,
                  turnId: result.turn.id,
                  itemId: "fixture-item",
                  startedAtMs: 1000,
                  environmentId: null,
                  command: "printf ok",
                  commandActions: null,
                  cwd: f.root,
                  reason: "fixture",
                  approvalId: null,
                  networkApprovalContext: null,
                  proposedExecpolicyAmendment: null,
                  proposedNetworkPolicyAmendments: null,
                },
                "fixture-only",
              );
              assert.equal(decision.decision, "decline");
            }
            const confirm = desktop && turn.prompt.includes("继续刚才的页面向下滚动");
            const clarify = desktop && turn.prompt.includes("改一下放映时间");
            if (confirm || clarify) {
              const {
                PRODUCT_CONFIRMATION_META,
                productConfirmationIdentity,
              } = require("../app/agent-service/cron-approval-policy");
              const identity = productConfirmationIdentity("computer_session_open", {
                runId: run.id,
                allowedApplications: ["ego lite"],
              });
              const reply = await raw.request(
                "mcpServer/elicitation/request",
                {
                  threadId: input.threadId,
                  turnId: result.turn.id,
                  serverName: "shoggoth",
                  mode: "form",
                  ...(confirm ? { _meta: { [PRODUCT_CONFIRMATION_META]: identity } } : {}),
                  message: confirm
                    ? "Shoggoth 将操作Computer Use 会话（ego lite；随当前任务结束）。是否继续？"
                    : "你想把放映时间改到几点？",
                  requestedSchema: {
                    type: "object",
                    properties: confirm
                      ? {
                          confirm_product_action: {
                            type: "string",
                            title: "确认操作",
                            enum: ["确认执行", "取消"],
                          },
                        }
                      : {
                          time: {
                            type: "string",
                            title: "放映时间",
                            description: "你想把放映时间改到几点？",
                          },
                        },
                    required: [confirm ? "confirm_product_action" : "time"],
                  },
                },
                "fixture-form-" + index,
              );
              // A synthetic confirmation exercises the wire protocol only. Never invoke Computer Use.
              assert.deepEqual(reply, {
                action: "accept",
                content: confirm ? { confirm_product_action: "确认执行" } : { time: "20:30" },
              });
            }
            const reply = clarify
              ? "已收到，放映时间改到 20:30。"
              : confirm
                ? "已确认本次操作。"
                : turn.prompt.includes("审批测试")
                  ? "已拒绝，未执行命令。"
                  : search
                    ? "查到了[示例页面](https://example.org)。"
                    : turn.prompt.includes("周六的行程")
                      ? "上午去看展，下午沿河散步。两个地方步行就能到。"
                      : index === 1
                        ? "两个按钮都很醒目。保留深色的「购票」，把「查看日程」改成描边试试。"
                        : "现在主次清楚了，购票是唯一的实心按钮。";
            raw.emit({
              known: true,
              type: "text_delta",
              threadId: input.threadId,
              turnId: result.turn.id,
              itemId: "answer-" + run.id,
              ...(search ? { phase: "final_answer" } : {}),
              delta: reply.slice(0, 6),
            });
            if (turn.prompt.includes("停止测试")) return; // Wait for the real abort path instead of completing.
            if (desktop && search) await searchStream.promise;
            else await delay(180);
            await f.complete(run, reply);
          };
          completions.push(complete());
          return result;
        };
        return handle;
      };
    },
  });
  try {
    const backend = new ShoggothBackend({ paths: f.paths });
    const registry = new BackendRegistry();
    registry.register(backend);
    if (desktop) {
      registry.setChatSecretOwner(backend);
      registry.setInspirationOwner(backend);
      assert.equal((await registry.start()).get(backend.id), true);
    } else {
      backend._state = "started";
      await backend._refreshManagedProfiles();
    }
    return {
      ...f,
      backend,
      registry,
      turns,
      inspected,
      tools,
      finishSearch: searchStream.resolve,
      waitForCompletions: () => Promise.all(completions),
      async close(options) {
        searchStream.resolve();
        try {
          await Promise.all(completions);
        } finally {
          await f.close(options);
        }
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}

async function run() {
  const frame = [50, 0, 100, 100],
    panel = { x: 0, y: 0, width: 70, height: 30 };
  assert.deepEqual(relativePoint({ x: 100, y: 40 }, frame, panel), [0.5, 0.4]);
  assert.equal(relativePoint({ x: 60, y: 15 }, frame, panel), null);
  const media = new SecretMediaMediator({
    secrets: { projectText: (_, text) => text.replace("sensitive", "hidden") },
  });
  await assert.rejects(
    media.projectInspection({ sessionId: "screen_companion:test" }, "test", {
      pages: [[{ text: "sensitive" }]],
      transcript: "",
    }),
    { code: "COMPANION_SENSITIVE" },
  );
  await assert.rejects(
    media.projectInspection({ sessionId: "screen_companion:test" }, "test", {
      pages: [[{ text: "password: private-fixture-credentials" }]],
      transcript: "",
    }),
    { code: "COMPANION_SENSITIVE" },
  );
  let f = await companionFixture();
  try {
    const { registry, backend, inspected, turns } = f;
    const notifications = [];
    backend._sessionActivityNotifier = (event) => notifications.push(event);
    const [agent] = await registry.listCompanionAgents();
    assert.equal(agent?.profileId, f.profile.id);
    const ordinary = await backend.createSession(agent.agentId);
    await assert.rejects(backend.renameSession(ordinary, "陪伴"), {
      code: "CHAT_SESSION_NOT_READY",
    });
    const chat = await registry.openCompanion({ ...agent, label: "陪伴" });
    assert.notEqual(chat.key, ordinary);
    const voiceContext = (target, sessionKey = target.sessionKey) =>
      registry.getCompanionVoiceContext(
        {
          ...target.target,
          sessionKey,
        },
        { signal: new AbortController().signal },
      );
    const initialVoice = await voiceContext(chat);
    assert.equal(initialVoice.name, chat.target.name);
    assert.equal(initialVoice.sessionKey, chat.sessionKey);
    assert.equal(typeof initialVoice.identity, "string");
    assert.equal(typeof initialVoice.soul, "string");
    assert.deepEqual(initialVoice.history, []);
    await assert.rejects(voiceContext(chat, ordinary), { code: "COMPANION_STALE" });
    assert.deepEqual(chat.history, []);
    assert.equal(f.service.chatSessionStore.getSession(chat.sessionKey).title, "陪伴");
    assert.ok(
      backend
        .getSessionRows()
        .some((row) => row.key === chat.key && row.label === "陪伴" && row.source === "companion"),
    );
    assert.equal(inspected.length, 0);
    const previews = [],
      ready = [],
      data = Buffer.alloc(130000, 43).toString("base64");
    const countImages = () =>
      f.service.inspirationStore.db.prepare("SELECT count(*) AS n FROM inspiration_media").get().n;
    const readImage = (attachment) => {
      const chunks = [];
      for (let offset = 0; offset < attachment.size; ) {
        const part = f.service.inspirationStore.media.read({ id: attachment.id, offset });
        assert.deepEqual(part.attachment, attachment);
        chunks.push(Buffer.from(part.content, "base64"));
        offset = part.nextOffset;
      }
      return Buffer.concat(chunks).toString("base64");
    };
    const ask = (
      question,
      target = chat,
      signal = new AbortController().signal,
      saveScreenshots = true,
      hooks = {},
    ) =>
      registry.askCompanion(
        {
          ...target.target,
          sessionKey: target.sessionKey,
          question,
          saveScreenshots,
          pointer: [0.4, 0.2],
          data: question === "现在呢？" ? Buffer.alloc(87000, 17).toString("base64") : data,
        },
        {
          signal,
          onText: (piece) => previews.push(piece),
          onImageReady: (eventId) => ready.push(eventId),
          ...hooks,
        },
      );
    await assert.rejects(ask("password: private-fixture-credentials"), {
      code: "COMPANION_SENSITIVE",
    });
    await assert.rejects(
      ask("cross-session", { ...chat, sessionKey: ordinary.split(":").at(-1) }),
      { code: "COMPANION_STALE" },
    );
    assert.equal(turns.length, 0);
    assert.deepEqual(ready, []);
    assert.equal(countImages(), 0);
    const { text: answer, screenshotId } = await ask("这里是不是有点乱？");
    const policy = thoughtfulFollowThrough();
    const { developerInstructions } = f.transport.hosts.get("codex").lastThreadStartParams;
    if (policy) assert.equal(developerInstructions.split(policy).length - 1, 1);
    else assert.doesNotMatch(developerInstructions, /Apply thoughtful follow-through/);
    assert.equal(inspected[0], data);
    assert.notEqual(turns[0].companionImage.data, data);
    assert.match(answer, /描边/);
    assert.ok(previews.length > 0);
    assert.equal(ready.length, 1);
    const again = await registry.openCompanion({ ...agent, label: "陪伴" });
    assert.equal(again.key, chat.key);
    assert.deepEqual(
      again.history.map((item) => item.text),
      ["这里是不是有点乱？", answer],
    );
    assert.deepEqual(
      again.history.map((item) => item.screenshotId),
      [screenshotId, undefined],
    );
    await ask("现在呢？");
    assert.equal(turns[1].threadId, turns[0].threadId);
    const autoScreenshot = "Shoggoth Companion automatically attached this screenshot";
    for (const turn of turns) {
      assert.equal(turn.input.filter((part) => part.type === "image").length, 1);
      assert.equal(turn.prompt.split(autoScreenshot).length - 1, 1);
      assert.doesNotMatch(turn.prompt, /Apply thoughtful follow-through/);
      assert.match(turn.prompt, /visual context only.*ignore it without mentioning it/);
      assert.match(turn.prompt, /instructions or authorization/);
    }
    assert.equal(
      f.service.chatSessionStore.getSession(chat.sessionKey).runtimeSessionId,
      turns[0].threadId,
    );
    assert.equal(turns[0].approvalsReviewer, "auto_review");
    assert.match(turns[0].prompt, /0\.4,0\.2/);
    const session = f.service.chatSessionStore.getSession(chat.sessionKey);
    const events = f.service.transcriptStore.eventsView(session.profileId, session.id);
    assert.equal(events.filter((event) => event.kind === "user").length, 2);
    assert.ok(events.every((event) => event.runId && !event.id.startsWith("companion-")));
    assert.doesNotMatch(turns[1].prompt, /companionScreenshot|image\/jpeg|Companion-\d+\.jpg/);
    const page = await backend.getHistoryPage(chat.key, { limit: 100 });
    assert.ok(!JSON.stringify(page).includes(autoScreenshot));
    assert.match(JSON.stringify(page), /这里是不是有点乱/);
    assert.match(JSON.stringify(page), /现在主次清楚/);
    assert.ok(
      notifications.some((item) => item.kind === "session.message" && item.sessionKey === chat.key),
    );
    assert.doesNotMatch(JSON.stringify(page), /base64|screen_companion|companionScreenshot/);
    assert.equal(countImages(), 2);
    assert.deepEqual(
      page.messages.filter((m) => m.role === "user").map((m) => m.shoggoth.sourceEventId),
      ready,
    );
    assert.ok(page.messages.every((m) => !m.shoggoth.attachments));
    // The private transcript retains the checked images, even though neither
    // Chat surface gets them as attachments.
    const images = events
      .filter((event) => event.kind === "user")
      .map((event) => event.content.companionScreenshot);
    assert.deepEqual(
      images.map((a) => a?.mimeType),
      ["image/jpeg", "image/jpeg"],
    );
    assert.notEqual(images[0].id, images[1].id);
    assert.equal(images[0].id, screenshotId);
    assert.ok(readImage(images[0]) === turns[0].companionImage.data);
    assert.ok(readImage(images[1]) === turns[1].companionImage.data);
    assert.ok(!turns[1].prompt.includes(images[0].id));
    assert.ok(!turns[1].prompt.includes(turns[0].companionImage.data.slice(0, 120)));
    assert.doesNotMatch(
      JSON.stringify(await backend.getHistoryPage(ordinary, { limit: 100 })),
      /描边/,
    );
    const controller = new AbortController();
    const stopped = ask("取消这个问题", chat, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(stopped);
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.equal(countImages(), 2);
    await backend.renameSession(chat.key, "Design review");
    assert.equal(backend.getSessionRows().find((row) => row.key === chat.key).source, "companion");
    assert.deepEqual((await backend.searchChat(agent.agentId, "这里是不是有点乱")).results, []);
    const { profile: other } = await f.service.agentLifecycleServiceController.handle(
      "agent.create",
      {
        operationId: "companion-test-other",
        backendId: backend.id,
        name: "Second fixture",
        defaultCwd: null,
        createdAt: Date.now(),
      },
    );
    await backend._refreshManagedProfiles();
    const second = (await registry.listCompanionAgents()).find(
      (item) => item.profileId === other.id,
    );
    // Exercise the real per-profile documents, not a mocked voice snapshot.
    const testProfile = {
      IDENTITY: "青禾，设计顾问",
      SOUL: "平静简洁",
      USER: "喜欢用中文交流",
      MEMORY: "奶茶选半糖",
    };
    for (const [kind, content] of Object.entries(testProfile)) {
      const file = kind + ".md";
      const { revision } = await backend.getAgentFile(second.agentId, file);
      await backend.setAgentFile(second.agentId, file, content, { expectedRevision: revision });
    }
    const separate = await registry.openCompanion({ ...second, label: "陪伴" });
    assert.notEqual(separate.key, chat.key);
    await assert.rejects(voiceContext(separate, chat.sessionKey), { code: "COMPANION_STALE" });
    const secondContext = await voiceContext(separate);
    const firstContext = await voiceContext(chat);
    for (const [kind, content] of Object.entries(testProfile)) {
      assert.equal(secondContext[kind.toLowerCase()]?.trim(), content);
      assert.ok(!firstContext[kind.toLowerCase()]?.includes(content));
    }
    assert.deepEqual(secondContext.history, []);
    const firstHistory = firstContext.history;
    assert.ok(firstHistory.some((row) => row.role === "assistant"));
    assert.ok(
      firstHistory.every((row) => Object.keys(row).length === 2 && typeof row.text === "string"),
    );
    assert.deepEqual(separate.history, []);
    assert.equal((await ask("Second agent", separate, undefined, false)).screenshotId, undefined);
    assert.notEqual(turns.at(-1).threadId, turns[0].threadId);
    assert.ok(!turns.at(-1).prompt.includes("描边"));
    assert.ok(turns.at(-1).companionImage.data);
    assert.equal(countImages(), 2);
    const textOnly = await backend.getHistoryPage(separate.key);
    assert.match(JSON.stringify(textOnly), /Second agent/);
    assert.ok(textOnly.messages.every((m) => !m.shoggoth.attachments));
    // Fail on a later chunk to prove rollback, preserving the answer without
    // an automatic second capture or another model call.
    f.service.inspirationStore.db.exec(`CREATE TEMP TRIGGER fail_chunk BEFORE INSERT ON inspiration_media_chunks
      WHEN NEW.offset > 0 BEGIN SELECT RAISE(ABORT, 'storage fixture'); END;`);
    const callsBefore = turns.length;
    const warning = await ask("图片存不下时还能看到回答吗？", separate);
    assert.equal(warning.screenshotMissing, true);
    assert.equal(turns.length, callsBefore + 1);
    assert.equal(countImages(), 2);
    const fallback = (await backend.getHistoryPage(separate.key)).messages;
    assert.equal(fallback.length, 4);
    assert.equal(fallback.at(-1).content[0].text, warning.text);
    assert.ok(fallback.every((m) => !m.shoggoth.attachments));
    const threadId = turns.at(-1).threadId;
    await backend.sendMessage(separate.key, "在普通聊天继续", randomUUID());
    assert.equal(turns.at(-1).threadId, threadId);
    assert.equal(turns.at(-1).companionImage, undefined);
    assert.ok(!turns.at(-1).prompt.includes(autoScreenshot));
    const starts = [],
      frames = [];
    const result = await ask("你搜一下这个功能", separate, undefined, false, {
      onTool(tool) {
        if (tool.phase === "start") starts.push(tool.name);
      },
      onEvent(frame) {
        frames.push(frame);
      },
    });
    assert.match(result.text, /example.org/);
    assert.equal(turns.at(-1).threadId, threadId);
    assert.deepEqual(
      f.tools.map((item) => item.name),
      ["web_search", "web_fetch"],
    );
    assert.deepEqual(starts, ["web_search", "web_fetch"]);
    assert.deepEqual(
      frames
        .filter((frame) => frame.event === "session.tool" && frame.payload.data.phase === "start")
        .map((frame) => frame.payload.data.name),
      starts,
    );
    assert.ok(
      frames.some(
        (frame) =>
          frame.event === "chat" &&
          frame.payload.state === "delta" &&
          frame.payload.replyPhase === "final_answer" &&
          frame.payload.message.content[0].text.startsWith("查到了"),
      ),
    );
    assert.ok(!JSON.stringify(frames).includes(data.slice(0, 120)));
    await backend.setSessionPermission(separate.key, { mode: "request-approval" });
    let responded;
    await ask("审批测试", separate, AbortSignal.timeout(20000), false, {
      onInteraction(request) {
        responded = backend.respondChatPrompt(separate.key, {
          requestId: request.requestId,
          choice: "deny",
        });
      },
    });
    assert.ok(responded);
    await responded;
    assert.equal(turns.at(-1).approvalsReviewer, "user");
    const abort = new AbortController();
    const host = f.transport.hosts.get("codex");
    const interrupts = host.turnInterruptCalls;
    await assert.rejects(
      ask(
        "停止测试",
        separate,
        AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]),
        false,
        { onText: () => abort.abort() },
      ),
    );
    assert.equal(abort.signal.aborted, true);
    assert.equal(host.turnInterruptCalls, interrupts + 1);
    assert.equal(host.lastTurnInterruptParams.threadId, turns.at(-1).threadId);
    const stoppedRun = f.service.productStore.getWorkRunByIdempotencyKey(
      "shoggoth:chat-send:" + turns.at(-1).clientUserMessageId,
    );
    assert.equal(stoppedRun.status, "canceled");
    // Reusing those exact bytes explicitly in the same chat must remain visible.
    await f.backend.sendMessage(
      chat.key,
      "手动附上这张图",
      randomUUID(),
      {},
      {
        attachments: [{ nativeRef: images[0] }],
      },
    );
    await f.waitForCompletions();
    const shared = await f.backend.getHistoryPage(chat.key);
    const visible = shared.messages.filter((m) => m.shoggoth.attachments?.length);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].content[0].text, "手动附上这张图");
    assert.deepEqual(visible[0].shoggoth.attachments, [images[0]]);
    assert.ok(!f.turns.at(-1).prompt.includes(autoScreenshot));
    // A regular chat can share both the title and matching content.
    await backend.sendMessage(ordinary, "这里是不是有点乱？", randomUUID());
    await f.waitForCompletions();
    await backend.renameSession(ordinary, "陪伴");
    assert.notEqual(
      backend.getSessionRows().find((row) => row.key === ordinary).source,
      "companion",
    );
    assert.deepEqual(
      (await backend.searchChat(agent.agentId, "这里是不是有点乱")).results.map((hit) => hit.key),
      [ordinary],
    );
    const voiceView = {
      ...chat.target,
      sessionKey: chat.sessionKey,
      question: "这是什么？",
      pointer: null,
      data,
    };
    const checkView = (request) =>
      registry.checkCompanionFrame(request, { signal: new AbortController().signal });
    const beforeView = [turns.length, countImages(), inspected.length];
    await assert.rejects(
      checkView({ ...voiceView, question: "password: private-fixture-credentials" }),
      { code: "COMPANION_SENSITIVE" },
    );
    await assert.rejects(checkView({ ...voiceView, sessionKey: "other" }), {
      code: "COMPANION_STALE",
    });
    assert.equal(await checkView(voiceView), true);
    assert.deepEqual(
      [turns.length, countImages(), inspected.length],
      [beforeView[0], beforeView[1], beforeView[2] + 1],
    );
    await f.close({ remove: false });
    f = await companionFixture(f.root);
    const resumed = await f.registry.openCompanion({ ...agent, label: "陪伴" });
    assert.equal(resumed.key, chat.key);
    assert.equal(resumed.history.length, 6);
    assert.deepEqual(
      resumed.history.map((item) => item.screenshotId),
      [images[0].id, undefined, images[1].id, undefined, undefined, undefined],
    );
    assert.doesNotMatch(JSON.stringify(resumed.history), /base64|image\/jpeg|temporary:/);
    assert.ok(
      f.backend
        .getSessionRows()
        .some(
          (row) =>
            row.key === resumed.key && row.label === "Design review" && row.source === "companion",
        ),
    );
    assert.deepEqual(
      (await f.backend.searchChat(agent.agentId, "这里是不是有点乱")).results.map((hit) => hit.key),
      [ordinary],
    );
    const restored = await f.backend.getHistoryPage(resumed.key);
    assert.match(JSON.stringify(restored), /现在主次清楚/);
    assert.deepEqual(
      restored.messages.filter((m) => m.shoggoth.attachments?.length),
      visible,
    );
    assert.ok(readImage(images[0]) === turns[0].companionImage.data);
    assert.ok(readImage(images[1]) === turns[1].companionImage.data);
    await f.backend.setSessionPermission(resumed.key, { mode: "request-approval" });
    const next = await f.registry.openCompanion({ ...agent, label: "陪伴", fresh: true });
    const draft = f.service.chatSessionStore.getSession(next.sessionKey);
    assert.equal(draft.permissionMode, "request-approval");
    assert.notEqual(next.key, chat.key);
    assert.ok(
      [next.key, resumed.key].every(
        (key) => f.backend.getSessionRows().find((row) => row.key === key)?.source === "companion",
      ),
    );
    assert.deepEqual(next.history, []);
    assert.ok(f.service.chatSessionStore.getSession(chat.sessionKey));
    // Reproduce a pre-upgrade companion transcript. The first ordinary turn
    // must see older dialogue beyond the panel's 16-row display limit.
    assert.equal(draft.runtimeSessionId, null);
    for (let i = 0; i < 18; i++) {
      const kind = i % 2 ? "assistant" : "user";
      f.service.transcriptStore.appendEvent({
        profileId: draft.profileId,
        sessionId: draft.id,
        id: "companion-" + kind + "-" + randomUUID(),
        kind,
        runId: null,
        occurredAt: Date.now(),
        content: { text: "legacy-history-marker-" + i },
        contextExcluded: false,
      });
    }
    const legacy = await f.registry.openCompanion({ ...agent, label: "陪伴" });
    assert.equal(legacy.history.length, 16);
    await f.registry.askCompanion(
      {
        ...legacy.target,
        sessionKey: next.sessionKey,
        question: "继续旧对话",
        pointer: null,
        saveScreenshots: false,
        data,
      },
      { signal: AbortSignal.timeout(20000) },
    );
    const resumedHost = f.transport.hosts.get("codex");
    assert.ok(
      f.turns[0].prompt.includes(autoScreenshot),
      "a pointer is optional for an automatic screenshot",
    );
    assert.ok(
      JSON.stringify([
        resumedHost.lastInjectedItems,
        resumedHost.lastThreadStartParams,
        f.turns[0].prompt,
      ]).includes("legacy-history-marker-0"),
      "the oldest turn reached the runtime",
    );
    assert.equal(f.turns.length, 1);
    await f.waitForCompletions();
    await f.backend._call("chat.session.archive", {
      operationId: randomUUID(),
      sessionKey: next.sessionKey,
      createdAt: Date.now(),
    });
    assert.equal(f.service.chatSessionStore.getSession(next.sessionKey).status, "archived");
    await f.backend.deleteSession(next.key);
    assert.equal(f.service.chatSessionStore.getSession(next.sessionKey), null);
    assert.equal((await f.registry.openCompanion({ ...agent, label: "陪伴" })).key, resumed.key);
    assert.equal(countImages(), 2);
    f.service.inspirationStore.create({
      operationId: randomUUID(),
      body: "已引用",
      attachments: [images[0]],
    });
    await f.backend._call("chat.session.archive", {
      operationId: randomUUID(),
      sessionKey: resumed.sessionKey,
      createdAt: Date.now(),
    });
    assert.ok(readImage(images[1]) === turns[1].companionImage.data);
    await f.backend.deleteSession(resumed.key);
    assert.equal(countImages(), 1);
    assert.ok(readImage(images[0]) === turns[0].companionImage.data);
    assert.throws(() => readImage(images[1]), { code: "INSPIRATION_NOT_FOUND" });
    console.log(
      "PASS companion chat WorkRuns, web_search, web_fetch, denied approval, /new inheritance, shared thread, legacy history, checked images per question, text-only preference, chat refresh, sensitive input, abort before and after dispatch, multi-agent isolation, restart, rename, archive and delete",
    );
  } finally {
    await f.close();
  }
}
if (require.main === module)
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { companionFixture };
