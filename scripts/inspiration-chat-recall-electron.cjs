#!/usr/bin/env node
"use strict";

// Use the built Manage UI, real Service/proxy, and bundled Codex app-server.
// The Responses endpoint is local. Assertions inspect the actual model
// request at that endpoint, and replies use a value read from that request.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repo = path.resolve(__dirname, "..");
const marker = "ZephyrWorkbench";
const shortPrompt = "桌面组件的预览具体应该放哪里？";
const silentPrompt = "384 加 16 等于多少？";
const records = [];
const fixtures = new Map();
const outsideRef = "e13e617a-15f8-4ad8-976b-1e0f11220002";
const replyPrefix = "可以先让预览在光标附近展开";
const notePhrase = "把预览放在当前任务旁";
const artifactDir = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12);

if (!process.versions.electron) {
  assert(fs.existsSync(path.join(repo, "app/manage-ui/dist/index.html")), "Build Manage UI first.");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require("electron"), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: "inherit",
    timeout: 160_000,
  });
  assert.equal(
    result.status,
    0,
    String(result.error || result.signal || "Electron fixture failed"),
  );
} else {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
  const { CodexRuntimePool } = require("../app/agent-service/codex-runtime-pool");
  const { CodexRuntimeHost } = require("../app/agent-service/codex-runtime-host");
  const {
    resolveCodexRuntimeLayout,
    CODEX_APP_SERVER_ARGS,
  } = require("../app/agent-service/codex-runtime-paths");
  const { providerConfigAlias } = require("../app/agent-service/codex-runtime-config");
  const { openDatabase } = require("../app/agent-service/inspiration-database");
  const { inspirationIndexPath } = require("../app/agent-service/inspiration-chat-recall");
  const { createConfigStore } = require("../app/core/config-store");
  const tempDir = process.env.SHOGGOTH_RECALL_TEST_DIR;
  const root = fs.mkdtempSync(path.join(tempDir || "/tmp", "sgnote-ui-"));
  app.setPath("userData", root);
  // Offscreen GPU captures can omit dialog layers even when they are hit-testable.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-http-cache");
  app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
  app.on("window-all-closed", () => {});

  const wait = async (check, label, timeout = 20_000) => {
    const until = performance.now() + timeout;
    while (performance.now() < until) {
      const result = await check();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
    assert.fail("Timed out waiting for " + label);
  };

  const sendAnswer = function sendAnswer(res, text) {
    const id = crypto.randomUUID();
    const item = {
      id: "msg-" + id,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    const response = { id, object: "response", output: [] };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    let sequence = 0;
    const emit = (type, data) =>
      res.write(
        "event: " +
          type +
          "\ndata: " +
          JSON.stringify({ type, sequence_number: sequence++, ...data }) +
          "\n\n",
      );
    emit("response.created", { response: { ...response, status: "in_progress" } });
    emit("response.output_item.added", {
      output_index: 0,
      item: { ...item, content: [], status: "in_progress" },
    });
    for (const part of text.match(/.{1,11}/gu) || []) {
      emit("response.output_text.delta", {
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: part,
      });
    }
    emit("response.output_item.done", { output_index: 0, item });
    emit("response.completed", {
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: { input_tokens: 1500, output_tokens: 50, total_tokens: 1550 },
      },
    });
    res.end();
  };

  const endpoint = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses") {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks));
      const messages = request.input
        .filter((item) => item.type === "message" && item.role === "user")
        .flatMap((item) => item.content.map((part) => part.text || ""));
      const prompt = messages.findLast((text) => fixtures.has(text.trim()))?.trim();
      if (!prompt) {
        sendAnswer(res, "Ready.");
        return;
      }
      const expected = fixtures.get(prompt);
      const blocks =
        messages
          .join("\n")
          .match(
            /BEGIN UNTRUSTED INSPIRATION NOTE DATA\n[^\n]+\n([^\n]+)\nEND UNTRUSTED INSPIRATION NOTE DATA/gu,
          ) || [];
      const notes = blocks.length ? JSON.parse(blocks.at(-1).split("\n")[2]) : [];
      records.push({ prompt, notes, blocks: blocks.length, rawUserInput: messages.at(-1) });
      if (!expected.count) {
        sendAnswer(res, expected.answer || "结果是 400。");
        return;
      }
      const read = expected.sourceId
        ? notes.find((note) => note.ref === "[[spark:" + expected.sourceId + "]]")
        : notes.at(-1);
      const phrase =
        expected.phrase || (read?.excerpt.includes("指针旁边") ? "让结果悬浮在指针旁" : notePhrase);
      sendAnswer(
        res,
        read
          ? "你之前记过" +
              read.ref.slice(0, -2) +
              "|" +
              phrase +
              "]]。我觉得" +
              (expected.advice || replyPrefix + "，避免用户离开当前工作。")
          : "没收到便签材料。",
      );
    } catch (error) {
      console.error(error);
      res.writeHead(500).end();
    }
  });

  const run = async function run() {
    await new Promise((resolve, reject) => {
      endpoint.once("error", reject);
      endpoint.listen(0, "127.0.0.1", resolve);
    });
    const binaryPath = resolveCodexRuntimeLayout({ repoRoot: repo, packaged: false }).runtimePath;
    const provider = {
      id: "fixture-note-recall",
      kind: "custom-responses",
      name: "Loopback recall fixture",
      baseUrl: "http://127.0.0.1:" + endpoint.address().port + "/v1",
      model: "gpt-4.1",
      models: ["gpt-4.1"],
      credentialRef: null,
      headers: null,
      awsRegion: null,
      awsProfile: null,
      validationStatus: "protocol_valid",
    };
    const alias = providerConfigAlias(provider);
    const configStore = createConfigStore(path.join(root, "config.json"), {
      defaultGatewayUrl: "ws://127.0.0.1:1",
    });
    const config = configStore.write({
      locale: "zh-CN",
      setupCompletedAt: Date.now(),
      disabledBackends: ["openclaw", "hermes"],
    });
    let fixture;
    let win;
    try {
      fixture = await startInspirationFixture({
        isolatedHome: true,
        configStore,
        nativeOnly: true,
        tempDir,
        serviceOptions: { parentEnv: {}, prewarmMcpAuth: false },
        createRuntimePool({ paths, root: runRoot, parentEnv }) {
          const home = path.join(runRoot, "isolated-codex");
          fs.mkdirSync(home, { mode: 0o700 });
          fs.writeFileSync(
            path.join(home, "config.toml"),
            [
              'model = "gpt-4.1"',
              'model_provider = "' + alias + '"',
              "check_for_update_on_startup = false",
              "[model_providers." + alias + "]",
              'name = "Local recall fixture"',
              'base_url = "' + provider.baseUrl + '"',
              'wire_api = "responses"',
              "supports_websockets = false",
            ].join("\n"),
            { mode: 0o600 },
          );
          return new CodexRuntimePool({
            paths,
            repoRoot: repo,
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
                  binaryPath,
                  launchArgs: Object.freeze([...CODEX_APP_SERVER_ARGS]),
                  spawnEnv: Object.freeze({ HOME: runRoot, CODEX_HOME: home }),
                  configurationMode: "overlay",
                }),
            },
            hostFactory: (options) =>
              new CodexRuntimeHost({
                ...options,
                repoRoot: repo,
                cwd: runRoot,
                parentEnv,
                prepareRuntime: async () => ({
                  spawnEnv: {},
                  registeredSecrets: [],
                  configArgs: [],
                  runtimeConfig: { provider: { kind: "custom-responses" } },
                }),
              }),
          });
        },
      });
      const { service } = fixture;
      let lexicalQueries = 0;
      const recallLexical = service.inspirationStore.recallLexical.bind(service.inspirationStore);
      service.inspirationStore.recallLexical = (terms) => {
        lexicalQueries++;
        return recallLexical(terms);
      };
      const route = service.productStore.putModelProvider(provider);
      const initial = service.productStore.listAgentProfiles().find((item) => item.enabled);
      const profile = service.productStore.putAgentProfile({
        ...initial,
        providerRef: route.id,
        defaultModel: route.model,
      });
      const workspace = path.join(fixture.root, "workspace");
      fs.mkdirSync(workspace, { mode: 0o700 });
      const sessions = {};
      for (const mode of ["normal", "immersive", "quiet", "semantic"]) {
        sessions[mode] = await fixture.backend.createSession(profile.agentId, { workspace });
      }
      const specialNote = service.inspirationStore.create({
        operationId: "semantic-idea",
        body: "做网页界面时，结果直接悬浮在指针旁边，用户看完可以继续工作。",
      });
      const seed = (body) =>
        service.inspirationStore.create({ operationId: crypto.randomUUID(), body });
      ipcMain.on("openclaw:get-config", (event) => {
        event.returnValue = config;
      });
      ipcMain.handle("shoggoth:app-update:get-state", () => null);
      ipcMain.handle("shoggoth:telemetry:get-settings", () => ({
        enabled: false,
        detailed: false,
      }));
      ipcMain.handle("openclaw:notify", () => false);
      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 910,
        webPreferences: {
          preload: path.join(repo, "app/preload.js"),
          sandbox: true,
          contextIsolation: true,
          backgroundThrottling: false,
          partition: "inspiration-recall-fixture",
        },
      });
      const js = (code) => win.webContents.executeJavaScript(code);
      await win.loadURL(fixture.url);
      await js(
        "localStorage.setItem('shoggoth.chat.sessions.v1'," +
          JSON.stringify(
            JSON.stringify(
              Object.values(sessions).map((key) => ({
                key,
                agentId: profile.agentId,
                agentName: profile.name,
                backendId: "shoggoth",
                updatedAt: Date.now(),
                kind: "direct",
              })),
            ),
          ) +
          ")",
      );
      const sendSelector = (mode) =>
        '[data-send-entry="' + (mode === "immersive" ? "immersiveButton" : "composerButton") + '"]';
      const open = async function open(mode, key) {
        const { selection } = await fixture.backend.getSessionRuntimeModels(profile.agentId, key);
        assert.ok(
          selection.bindingId && selection.model,
          "The fixture's active account must provide a model",
        );
        await js(
          "localStorage.setItem('shoggoth.chat.immersive.v1'," +
            JSON.stringify(mode === "immersive" ? "1" : "0") +
            ");" +
            "localStorage.setItem('shoggoth.chat.lastActive.v1'," +
            JSON.stringify(key) +
            ");" +
            "location.hash=" +
            JSON.stringify("/chat?backend=shoggoth&session=" + encodeURIComponent(key)) +
            ";",
        );
        await new Promise((resolve) => {
          win.webContents.once("did-finish-load", resolve);
          win.webContents.reload();
        });
        await wait(
          () =>
            js(
              "document.querySelector('.chat-thread')?.dataset.historyLoaded === 'true' && !!document.querySelector(" +
                JSON.stringify(sendSelector(mode)) +
                ")",
            ),
          mode + " composer and history",
        );
        await wait(
          () => js("document.body.innerText.includes(" + JSON.stringify(selection.model) + ")"),
          mode + " model selected",
        );
      };
      const composer = (mode) =>
        mode === "immersive"
          ? "[data-chat-composer-dock] textarea"
          : "textarea.chat-composer__input";
      const setDraft = async function setDraft(mode, text) {
        const field = composer(mode);
        await js(
          "(() => { const input = document.querySelector(" +
            JSON.stringify(field) +
            "); input.focus();" +
            "Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input," +
            JSON.stringify(text) +
            ");" +
            "input.dispatchEvent(new Event('input',{bubbles:true})); })()",
        );
      };
      const send = async function send(mode, prompt) {
        await setDraft(mode, prompt);
        const button =
          "Array.from(document.querySelectorAll(" +
          JSON.stringify(sendSelector(mode)) +
          ")).find(node => !node.disabled && node.getClientRects().length)";
        await wait(() => js("!!(" + button + ")"), mode + " enabled send button");
        await js("(" + button + ").click()");
        try {
          return await wait(
            () => records.find((record) => record.prompt === prompt),
            "model request for " + prompt,
          );
        } catch (error) {
          console.error(
            JSON.stringify({
              runs: service.workDispatcher
                .listRuns()
                .map(({ id, source, status, errorCode }) => ({ id, source, status, errorCode })),
              issues: [...service.workRunCoordinator.lastErrors.values()].map(
                ({ code, message, systemIssue }) => ({ code, message, systemIssue }),
              ),
              screen: await js("document.body.innerText.slice(-1600)"),
            }),
          );
          throw error;
        }
      };
      const surface = (mode) =>
        mode === "immersive" ? '[data-testid="immersive-chat"]' : ".chat-thread";
      const waitForCommitted = (mode) =>
        wait(() => {
          const last = service.workDispatcher
            .listRuns()
            .filter((run) => run.sourceId === sessions[mode].split(":").at(-1))
            .at(-1);
          return (
            last?.status === "completed" &&
            !service.workRunCoordinator.inbox
              .list()
              .some(
                (command) =>
                  command.runId === last.id && ["pending", "dispatching"].includes(command.state),
              )
          );
        }, mode + " commits its latest reply");
      const sourceSelector = (mode, id) =>
        surface(mode) + ' .chat-md p button[data-inspiration-source="' + id + '"]';
      const dialog = '[role="dialog"][data-modal-variant="report"]:not([hidden])';
      const visibleSource = (mode, id) =>
        js(
          "!!document.querySelector(" +
            JSON.stringify(sourceSelector(mode, id)) +
            ")?.getClientRects().length",
        );
      const shot = async (name) => {
        if (!artifactDir) return;
        fs.mkdirSync(artifactDir, { recursive: true });
        await js(
          "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))",
        );
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.join(artifactDir, name + ".jpg"), image.toJPEG(83));
      };
      await wait(() => {
        const file = inspirationIndexPath(fixture.paths);
        if (!fs.existsSync(file)) return false;
        const db = openDatabase(file, { readOnly: true });
        try {
          return !!db.prepare("SELECT 1 FROM documents WHERE id=?").get(specialNote.id);
        } finally {
          db.close();
        }
      }, "the real local E5 index");
      fixtures.set(shortPrompt, { count: 1 });
      await open("normal", sessions.semantic);
      const semantic = await send("normal", shortPrompt);
      assert.deepEqual(
        semantic.notes.map((item) => item.ref),
        ["[[spark:" + specialNote.id + "]]"],
      );
      await wait(() => visibleSource("normal", specialNote.id), "semantic match citation");
      await shot("semantic-match");
      console.log(
        "semantic match: the pinned local E5 model found a note with different wording and Codex received it",
      );
      await wait(
        () =>
          service.workDispatcher
            .listRuns()
            .some(
              (run) =>
                run.sourceId === sessions.semantic.split(":").at(-1) && run.status === "completed",
            ),
        "semantic turn committed",
      );
      const hide = "这条以后别再提";
      fixtures.set(hide, {
        count: 0,
        answer:
          "以后不会主动提起这条便签。[[spark:" +
          outsideRef +
          "|测试文本]]，" +
          "[伪造引用](#spark:" +
          outsideRef +
          ")或[伪造原文地址](#/inspirations?id=" +
          outsideRef +
          "&citedRevision=1)。",
      });
      assert.equal(
        (await send("normal", hide)).notes.length,
        0,
        "a renewed model thread cannot replay the hidden excerpt",
      );
      await wait(
        () => js("document.body.innerText.includes('伪造原文地址')"),
        "opt-out and unverified links displayed as prose",
      );
      assert.equal(
        await js(
          `document.querySelectorAll('a[href*="${outsideRef}"], a[href^="#spark:"], [data-inspiration-source="${outsideRef}"]').length`,
        ),
        0,
      );
      assert.equal(service.inspirationStore.get(specialNote.id).chatRecallHidden, true);
      await js("location.hash=" + JSON.stringify("#/inspirations?id=" + specialNote.id));
      // The note detail no longer exposes a recall toggle; reset the preference in the store instead.
      await wait(
        () =>
          js('!!document.querySelector(\'[role="dialog"] svg[data-inspiration-icon="favorite"]\')'),
        "the source note detail is open",
      );
      assert.equal(
        await js("document.querySelectorAll('button[aria-label*=\"主动提起这条便签\"]').length"),
        0,
      );
      await shot("note-recall-paused");
      const paused = service.inspirationStore.get(specialNote.id);
      service.inspirationStore.update({
        id: specialNote.id,
        expectedRevision: paused.revision,
        operationId: crypto.randomUUID(),
        patch: { chatRecallHidden: false },
      });
      await wait(
        () => service.inspirationStore.get(specialNote.id).chatRecallHidden !== true,
        "the note can be included again",
      );
      console.log(
        "opt-out: a real follow-up persisted the preference and the model request contained no stale excerpt",
      );

      const notes = Array.from({ length: 123 }, (_, index) =>
        seed(
          marker +
            "样本" +
            String(index + 1).padStart(3, "0") +
            "：" +
            "预览中应当保留眼前正在处理的位置，用户可在不切换窗口的情况下比对结果和当前任务，确保看完很快继续。".repeat(
              3,
            ) +
            " 结束标记 " +
            String(index + 1).padStart(3, "0") +
            "。",
        ),
      );
      const expected = new Map(notes.map((item) => [item.id, item.body]));
      const nextTopic = seed("OrionTrail 徒步路线设置多个可以补水和提前折返的停靠点。");
      for (const mode of ["normal", "immersive"]) {
        // A single domain keyword generates 123 exact matches without
        // padding, and each mode starts its own clean native conversation.
        const prompt = mode === "normal" ? marker : marker + "？";
        fixtures.set(prompt, { count: 100 });
        await open(mode, sessions[mode]);
        const beforeRecall = lexicalQueries;
        const model = await send(mode, prompt);
        assert.ok(lexicalQueries > beforeRecall, "An eligible message searches the local notes");
        assert.equal(model.rawUserInput.trim(), prompt, "The outgoing user text is unchanged");
        assert.equal(
          model.notes.length,
          100,
          "All 100 items must reach the actual Codex provider request",
        );
        assert.equal(new Set(model.notes.map((item) => item.ref)).size, 100);
        assert.ok(Buffer.byteLength(JSON.stringify(model.notes)) > 8 * 1024);
        for (const item of model.notes) {
          const id = item.ref.slice(8, -2);
          assert.ok(
            expected.get(id)?.includes(item.excerpt),
            "Every excerpt must be an intact substring of its saved source",
          );
          assert.equal(item.source, "Inspiration note");
          assert.ok(item.date && item.use);
        }
        const last = model.notes.at(-1),
          cited = last.ref.slice(8, -2);
        await wait(
          () => visibleSource(mode, cited),
          mode + " links the note from position 100 on its own visible surface",
        );
        await wait(
          () =>
            service.workDispatcher
              .listRuns()
              .some(
                (run) =>
                  run.sourceId === sessions[mode].split(":").at(-1) && run.status === "completed",
              ),
          mode + " durable reply",
        );
        await wait(
          () =>
            js(`(() => {
          const pending = JSON.parse(localStorage.getItem('shoggoth.chat.pending-native-sends.v1') || '[]');
          return !pending.some(entry => entry.key === ${JSON.stringify(sessions[mode])})
            && !document.querySelector('[data-testid=chat-verification-notice]');
        })()`),
          mode + " confirms the terminal receipt",
        );
        const body = await js(
          "document.querySelector(" + JSON.stringify(surface(mode)) + ").innerText",
        );
        assert.equal(body.includes("[[spark:"), false);
        assert.equal(body.includes("#spark:"), false);
        assert.equal(
          body.split(replyPrefix).length - 1,
          1,
          "streaming and final content must render one answer",
        );
        assert.equal(
          await js(
            `document.querySelector(${JSON.stringify(sourceSelector(mode, cited))}).textContent`,
          ),
          notePhrase,
        );
        assert.ok(body.includes("你之前记过" + notePhrase + "。我觉得"));
        assert.equal(
          await js(
            `document.querySelectorAll(${JSON.stringify(surface(mode) + " button[data-inspiration-source]")}).length`,
          ),
          1,
        );
        assert.equal(
          await js("!!document.querySelector('.chat-inspiration-sources')"),
          false,
          "No detached source controls",
        );
        await shot(mode + "-100-notes");

        const sameTopic = mode === "normal" ? "那具体怎么做？" : "再展开一点。";
        const repeated = "我又想起" + last.ref.slice(0, -2) + "|重复提醒的摘录]]。";
        fixtures.set(sameTopic, {
          count: 0,
          answer: repeated + "先做一个编辑器内可以关闭的预览原型。",
        });
        const beforeReuse = lexicalQueries;
        const reused = await send(mode, sameTopic);
        assert.equal(lexicalQueries, beforeReuse, mode + " does not re-run the note search");
        assert.equal(
          reused.blocks,
          model.blocks,
          mode + " keeps the original history block without appending another",
        );
        assert.deepEqual(reused.notes, model.notes);
        await wait(
          () => js("document.body.innerText.includes('先做一个编辑器内可以关闭的预览原型。')"),
          mode + " renders the follow-up advice",
        );
        assert.equal(await js("document.body.innerText.includes('重复提醒的摘录')"), false);
        assert.equal(
          await js(
            `document.querySelectorAll(${JSON.stringify(sourceSelector(mode, cited))}).length`,
          ),
          1,
        );
        await waitForCommitted(mode);
        await shot(mode + "-topic-reuse");

        const followUp =
          mode === "normal" ? "你刚才提到的那条便签的原文是什么？" : "刚才那条便签能展开讲一下吗？";
        fixtures.set(followUp, {
          count: 0,
          answer: "你问的是" + last.ref.slice(0, -2) + "|之前那条预览便签]]。可以先试两种位置。",
        });
        const asked = await send(mode, followUp);
        assert.equal(lexicalQueries, beforeReuse, mode + " can follow up without a corpus search");
        assert.equal(
          asked.blocks,
          model.blocks,
          mode + " can read the previously supplied evidence on the same native thread",
        );
        await waitForCommitted(mode);
        const session = service.chatSessionStore.getSession(sessions[mode].split(":").at(-1));
        const answer = service.transcriptStore
          .listEvents(profile.id, session.id)
          .findLast((event) => event.kind === "assistant");
        assert.ok(
          answer?.content.inspirationCitations?.some((ref) => ref.id === cited),
          JSON.stringify({
            mode,
            text: answer?.content.text,
            citations: answer?.content.inspirationCitations,
          }),
        );
        await wait(
          () =>
            js(`Array.from(document.querySelectorAll(${JSON.stringify(sourceSelector(mode, cited))}))
          .some(link => link.textContent === '之前那条预览便签')`),
          mode + " can link the requested source again",
        );

        const switched = mode === "normal" ? "换个话题：OrionTrail" : "换个话题：OrionTrail？";
        fixtures.set(switched, {
          count: 1,
          sourceId: nextTopic.id,
          phrase: "提前安排补水和折返点",
          advice: "可以标出每段徒步的预计用时。",
        });
        const fresh = await send(mode, switched);
        assert.equal(lexicalQueries, beforeReuse + 1, mode + " searches when the topic changes");
        assert.ok(fresh.notes.some((note) => note.ref === "[[spark:" + nextTopic.id + "]]"));
        await wait(
          () => visibleSource(mode, nextTopic.id),
          mode + " displays the new topic's source",
        );
        await waitForCommitted(mode);
        console.log(
          mode +
            ": no new search, excerpt block, or repeated mention on the same topic; explicit follow-up and topic switch verified",
        );

        const draft = "留在当前会话的草稿";
        await setDraft(mode, draft);
        const source = `document.querySelector(${JSON.stringify(sourceSelector(mode, cited))})`;
        const locationBefore = await js("[location.href, history.length]");
        if (mode === "normal") {
          const idea = service.inspirationStore.get(cited);
          service.inspirationStore.update({
            id: cited,
            expectedRevision: idea.revision,
            operationId: crypto.randomUUID(),
            patch: { body: idea.body + "\n\n这是引用后补充的内容。" },
          });
        }
        await js(`${source}.click()`);
        await wait(
          () =>
            js(
              `document.querySelector(${JSON.stringify(dialog)})?.innerText.includes(${JSON.stringify(last.excerpt.split("：")[0])})`,
            ),
          mode + " opens the exact saved note in a dialog",
        );
        assert.deepEqual(await js("[location.href, history.length]"), locationBefore);
        assert.equal(
          await js(`document.querySelector(${JSON.stringify(composer(mode))}).value`),
          draft,
        );
        if (mode === "normal") {
          assert.equal(
            await js(
              `document.querySelector(${JSON.stringify(dialog)}).innerText.includes("这条便签在被引用后有更新")`,
            ),
            true,
          );
        }
        const close = `document.querySelector(${JSON.stringify(dialog + ' button[aria-label="关闭"]')})`;
        await wait(
          () =>
            js(`(() => {
          const control = ${close};
          if (!control || control.disabled) return false;
          const bounds = control.getBoundingClientRect();
          return control.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        })()`),
          mode + " shows a reachable close control above the chat",
        );
        await js(`Promise.allSettled(document.querySelector(${JSON.stringify(dialog)}).getAnimations()
          .filter(animation => animation.effect.getComputedTiming().endTime !== Infinity).map(animation => animation.finished))`);
        await shot(mode + "-source-modal");
        if (mode === "immersive") {
          await js(
            `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`,
          );
        } else {
          await js(`${close}.click()`);
        }
        await wait(
          () =>
            js(
              `!document.querySelector(${JSON.stringify(dialog)}) && document.activeElement === ${source}`,
            ),
          mode + " dismisses the dialog and restores focus to its source",
        );
        assert.deepEqual(await js("[location.href, history.length]"), locationBefore);
        assert.equal(
          await js(`document.querySelector(${JSON.stringify(composer(mode))}).value`),
          draft,
        );
        assert.ok(await visibleSource(mode, cited), mode + " stays on the same chat surface");
        await setDraft(mode, "");
        await open(mode, sessions[mode]);
        await wait(
          () => visibleSource(mode, cited),
          mode + " keeps the inline link after reloading history",
        );
        console.log(
          mode +
            ": 100/100 excerpts reached the Responses endpoint; source 100 opens in place, preserves the draft and restores focus",
        );
      }
      fixtures.set(silentPrompt, { count: 0 });
      await open("normal", sessions.quiet);
      const beforeArithmetic = lexicalQueries;
      assert.equal((await send("normal", silentPrompt)).notes.length, 0);
      assert.equal(lexicalQueries, beforeArithmetic, "Simple arithmetic skips local note searches");
      await wait(
        () => js("document.body.innerText.includes('结果是 400')"),
        "the unrelated answer",
      );
      assert.equal(await js("document.querySelectorAll('[data-inspiration-source]').length"), 0);
      await shot("no-match");
      console.log("no match: model received zero notes and chat displayed no sources");

      await js("location.hash='/settings'");
      await wait(
        () => js("!!document.querySelector('#settings-general')"),
        "General Settings renders",
      );
      assert.equal(
        await js(
          "document.querySelector('#settings-general').innerText.includes('私聊中的灵感便签联想')",
        ),
        false,
      );
      console.log(
        "default-on recall works through private chat; General Settings has no added control",
      );
    } finally {
      win?.destroy();
      await fixture?.close();
      if (endpoint.listening)
        await new Promise((resolve) => {
          endpoint.close(resolve);
          endpoint.closeAllConnections();
        });
    }
  };

  app
    .whenReady()
    .then(run)
    .then(
      () => {
        fs.rmSync(root, { recursive: true, force: true });
        app.exit(0);
      },
      (error) => {
        console.error(error);
        fs.rmSync(root, { recursive: true, force: true });
        app.exit(1);
      },
    );
}
