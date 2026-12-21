"use strict";
// COMPANION_DIRECT_SMOKE=1 ./node_modules/.bin/electron scripts/desktop-companion-electron-smoke.cjs
// Real desktop, Service, permissions and ComputerUseController. No external
// provider, physical mouse, real microphone or user's installed application.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { safeStorage } = require("./desktop-companion-voice-fixture.cjs");
const apps = [
  { id: "com.apple.Notes", name: "备忘录" },
  { id: "com.apple.TextEdit", name: "文本编辑" },
];
const plan = {
  app: "@current",
  window: "旅行清单",
  steps: [
    { action: "click", target: "搜索" },
    { action: "type", target: "搜索", text: "杭州" },
  ],
};
const requests = [],
  decisions = [],
  inputs = [];
const afterAction = Promise.withResolvers();
const firstSnapshot = Promise.withResolvers(),
  secondSnapshot = Promise.withResolvers();
let workers = 0,
  snapshots = 0,
  turns = 0,
  videos = 0,
  open = 0;
const browser = { name: "ego lite", id: "com.citrolabs.ego.lite" };
function serviceOptions(browserConfigStore, inBrowser = false) {
  const target = inBrowser ? browser : apps[0];
  const factory = { new: (value) => value };
  const permission = () => ({ accessibility: true, screenRecording: true });
  const sdk = {
    currentMacOsPermissionStatus: permission,
    CuaDriver: {
      createPrivateWorker() {
        workers++;
        return {
          async metadata() {
            return { driverVersion: "0.22.0", contractVersion: "0.7.0", embedded: true, pid: 912 };
          },
          async startSession() {},
          async endSession() {},
          async shutdown() {
            workers--;
          },
          async callTool(name, payload) {
            const args = JSON.parse(payload);
            const result = (value) => ({
              isError: false,
              degraded: false,
              images: [],
              structuredJson: JSON.stringify(value),
            });
            if (name === "list_apps")
              return result({ apps: [{ bundle_id: target.id, pid: 42, running: true }] });
            if (name === "list_windows")
              return result({
                windows: [
                  {
                    window_id: 7,
                    title: inBrowser ? "浏览器" : plan.window,
                    pid: 42,
                    is_on_screen: true,
                  },
                  { window_id: 9, title: plan.window, pid: 20, is_on_screen: true },
                ],
              });
            if (name === "get_window_state") {
              assert.equal(args.include_screenshot, false);
              const id = "snapshot-" + ++snapshots;
              if (turns === 1) await firstSnapshot.promise;
              if (turns === 3) await secondSnapshot.promise;
              return result({
                snapshot_id: id,
                elements: [
                  {
                    label: inBrowser ? "主页" : "搜索",
                    role: inBrowser ? "AXLink" : "AXTextField",
                    element_token: id,
                  },
                ],
              });
            }
            inputs.push({ name, args });
            return { ...result({}), action: { effect: 0, route: 0 } };
          },
        };
      },
    },
    RuntimeAuthorizationOptions: factory,
    ConfiguredDriverOptions: factory,
    PrivateWorkerOptions: factory,
    EmbeddedEnvironmentVariable: factory,
    StartSessionInput: factory,
    EndSessionInput: factory,
    SessionPermissionMode: { Bounded: 1 },
  };
  const unexpected = () => assert.fail("unexpected external operation");
  return {
    browserConfigStore,
    systemHostController: {
      companionApplications: () => [...apps, browser],
      search: () => ({ applications: [] }),
      companionAlias: (key) => (key === "notes" ? apps[0].id : null),
      launch: inBrowser
        ? async (value) => {
            assert.deepEqual(value, { bundleId: browser.id });
          }
        : unexpected,
      openUrl: unexpected,
      openFolder: unexpected,
    },
    computerDriverPath: __filename,
    computerVerifyBinary: false,
    computerSdkLoader: async () => sdk,
    computerPermissionStatus: permission,
  };
}
let latest,
  pendingSetup,
  lostFollowups = 0;
function socketFactory() {
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  const socket = (latest = new EventEmitter());
  const emit = (event) => setImmediate(() => socket.emit("message", JSON.stringify(event)));
  socket.readyState = 1;
  open++;
  socket.terminate = socket.close = (code = 1000) => {
    if (socket.readyState === 1) open--;
    socket.readyState = 3;
    socket.emit("close", code);
  };
  setImmediate(() => socket.emit("open"));
  let question,
    speaking = false,
    voiceTurns = 0;
  const tool = (name, args) =>
    emit({
      toolCall: { functionCalls: [{ id: name + turns + (args.sequenceStep || ""), name, args }] },
    });
  socket.send = (raw) => {
    const event = JSON.parse(raw);
    if (event.setup) {
      requests.push(event.setup);
      if (pendingSetup) return pendingSetup.promise.then(() => emit({ setupComplete: {} }));
      return emit({ setupComplete: {} });
    }
    if (event.realtimeInput?.video) videos++;
    if (event.realtimeInput?.activityStart) speaking = true;
    if (event.realtimeInput?.activityEnd) {
      speaking = false;
      voiceTurns++;
      return emit({
        serverContent: {
          inputTranscription: { text: voiceTurns === 1 ? "我现在开着什么应用？" : "窗口叫什么？" },
          outputTranscription: { text: voiceTurns === 1 ? "你打开了备忘录。" : "标题是旅行清单。" },
          modelTurn: {
            parts: [
              {
                inlineData: {
                  mimeType: "audio/pcm;rate=24000",
                  data: Buffer.alloc(16000, 2).toString("base64"),
                },
              },
            ],
          },
          turnComplete: true,
        },
      });
    }
    if (speaking) return;
    if (event.realtimeInput?.text) {
      if (event.realtimeInput.text.includes("请读一下窗口名")) {
        lostFollowups++;
        return setImmediate(() => socket.close(1006));
      }
      turns++;
      question = event.realtimeInput.text;
      if (turns === 2) return tool("point_on_screen", { x: 720, y: 150, label: "搜索框", step: 1 });
      if (turns === 4) return tool("web_search", {});
      if (turns === 5)
        return tool("desktop", {
          app: "@current",
          sequenceStep: 1,
          steps: [{ action: "type", target: "搜索", text: "苏州" }],
        });
      return tool(turns === 3 ? "search_companion" : "desktop", turns === 3 ? {} : plan);
    }
    const result = event.toolResponse?.functionResponses[0];
    if (!result) return;
    decisions.push(result.response.result);
    if (turns === 5 && result.response.result.canContinue)
      return tool("desktop", {
        app: "@current",
        sequenceStep: 2,
        steps: [{ action: "click", target: "搜索" }],
      });
    if (result.name === "search_companion") return tool("desktop", plan);
    if (result.name === "web_search")
      return emit({
        serverContent: {
          outputTranscription: { text: "还没有足够证据确认今天发布了什么。" },
          turnComplete: true,
        },
      });
    const text =
      result.name === "point_on_screen"
        ? "已圈出右上方的搜索框，请自己点击。"
        : result.response.result.status === "dispatched"
          ? "已发出搜索请求，请查看备忘录。"
          : "这次没有继续操作。";
    const finish = () =>
      emit({ serverContent: { outputTranscription: { text }, turnComplete: true } });
    if (question && turns === 1) afterAction.promise.then(finish);
    else if (question) finish();
  };
  return socket;
}
async function run({
  main,
  view,
  evalUI,
  until,
  delay,
  click,
  shot,
  history,
  submit,
  captures,
  visible,
  configStore,
  focusComposer,
  power,
  pinWindow,
  loseSource,
  currentPanel,
}) {
  view.setBackgroundColor("#e9f0f4");
  const settings = "#companion-direct";
  const center = () =>
    evalUI(
      main,
      "document.querySelector('#companion-direct').scrollIntoView({block:'center',behavior:'instant'})",
    );
  const saved = await evalUI(
    main,
    "window.openclawDesktop.desktopCompanion.request('realtimeSave',{model:'gemini-4-live',voice:'Puck',agentContext:true,apiKey:'fixture-only-google'})",
  );
  assert.ok(saved.result?.realtime?.enabled, saved.error);
  assert.equal(saved.result.direct.enabled, false);
  main.webContents.send("shoggoth:companion:changed");
  await until(main, "!!document.querySelector('#companion-direct')");
  await center();
  await click(main, settings + " [role=switch]");
  await until(
    main,
    "document.querySelector('#companion-direct [role=switch]')?.ariaChecked === 'true'",
  );
  assert.equal(configStore.read().companion.direct.apps, undefined);
  assert.equal(
    await evalUI(
      main,
      "!!document.querySelector('#companion-direct label:has(small) input') || document.querySelector('#companion-direct').innerText.includes('管理应用')",
    ),
    false,
  );
  await center();
  await shot(main, "direct-settings", settings);
  await evalUI(
    main,
    "document.querySelector('#companion-realtime').scrollIntoView({block:'center',behavior:'instant'})",
  );
  assert.equal(
    await evalUI(main, "document.querySelectorAll('#companion-realtime [data-model]').length"),
    6,
  );
  await shot(main, "voice-models", "#companion-realtime");
  const stop = 'button[aria-label="停止操作"]';
  const working = "!!document.querySelector('" + stop + "')";
  const noDialog = () =>
    evalUI(
      view,
      "!document.querySelector('[data-approve], [data-desktop-approval]') && !document.body.innerText.includes('允许一次')",
    );
  await submit(view, "帮我在备忘录里搜索杭州");
  await until(view, working);
  assert.equal(await noDialog(), true);
  const tools = requests[0].tools[0].functionDeclarations;
  assert.equal(tools.find((t) => t.name === "desktop").parameters.properties.app.enum, undefined);
  assert.equal(JSON.stringify(tools).includes(apps[0].id), false);
  assert.ok(tools.some((t) => t.name === "web_search"));
  assert.ok(tools.some((t) => t.name === "recall_memory"));
  assert.match(JSON.stringify(requests[0]), /Agent profile/);
  assert.equal(inputs.length, 0);
  await shot(view, "direct-working");
  firstSnapshot.resolve();
  await until(view, visible("已发出操作"));
  assert.equal(await evalUI(view, visible("请查看备忘录")), false);
  afterAction.resolve();
  await until(view, visible("请查看备忘录"));
  assert.equal(workers, 0);
  assert.deepEqual(
    inputs.map((t) => [t.name, t.args.pid, t.args.window_id, t.args.element_token]),
    [
      ["click", 42, 7, "snapshot-1"],
      ["type_text", 42, 7, "snapshot-2"],
    ],
  );
  assert.equal(inputs[1].args.text, "杭州");
  assert.ok(inputs.every((row) => row.args.delivery_mode === "background"));
  assert.equal(decisions[0].observation.result, "text_visible");
  assert.equal(decisions[0].observation.frontmost, "备忘录");
  assert.equal(videos, 2);
  await shot(view, "direct-result");
  assert.equal((await history()).filter((row) => row.text.includes("已发出操作")).length, 1);
  await submit(view, "圈出搜索框，告诉我怎么点，我自己操作。");
  await until(view, visible("已圈出")).catch(async (error) => {
    console.error({
      turns,
      videos,
      decisions,
      state: await evalUI(view, "window.companionPanel.request('get').then(r => r.result?.error)"),
    });
    throw error;
  });
  assert.equal(decisions.at(-1).status, "pointed");
  assert.equal(inputs.length, 2);
  const marker = require("electron")
    .BrowserWindow.getAllWindows()
    .find((w) => w !== main && w !== view && w.isVisible());
  assert.ok(marker?.getBounds().width > 60);
  assert.equal(await evalUI(marker, "document.body.innerText"), "1 · 搜索框");
  await shot(view, "direct-guide");
  await shot(marker, "direct-marker");
  await evalUI(
    view,
    `navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination();
    window.testTrack = dest.stream.getAudioTracks()[0];
    window.testUtterance = () => {
      const osc = ctx.createOscillator();
      osc.connect(dest);
      osc.start(ctx.currentTime + .1);
      osc.stop(ctx.currentTime + .85);
    };
    return dest.stream;
  }; true`,
  );
  await focusComposer(view);
  const initial = captures(),
    first = videos;
  await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
  await until(view, "!!document.querySelector('[data-voice=listening]')");
  await until(view, visible("屏幕共享中"));
  await shot(view, "direct-listening");
  await delay(3250);
  assert.ok(captures() >= initial + 2);
  assert.equal(videos, first);
  const state = () => evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
  const micId = (await state()).listenId;
  for (const text of ["你打开了备忘录。", "标题是旅行清单。"]) {
    const previous = (await state()).speechTurnId;
    await evalUI(view, "window.testUtterance();true");
    await until(view, visible(text));
    await until(
      view,
      "!!document.querySelector('[data-voice=listening]') && window.testTrack.enabled",
    );
    const next = await state();
    assert.equal(next.listenId, micId);
    assert.notEqual(next.speechTurnId, previous);
    assert.equal(requests.length, 1);
  }
  await shot(view, "direct-screen");
  // A lost connection must keep the same mic lease and never repeat input.
  const beforeLoss = inputs.length;
  latest.emit(
    "message",
    JSON.stringify({
      sessionResumptionUpdate: { resumable: true, newHandle: "fixture-only-resume" },
    }),
  );
  pendingSetup = Promise.withResolvers();
  latest.close(1011);
  await until(
    view,
    "window.testTrack.enabled === false && document.querySelector('textarea').placeholder.includes('正在重连')",
  );
  assert.equal((await state()).listenId, micId);
  assert.equal((await state()).reconnecting, "VOICE_SERVICE");
  await shot(view, "voice-reconnecting");
  pendingSetup.resolve();
  pendingSetup = null;
  await until(
    view,
    "window.testTrack.enabled && document.querySelector('textarea').placeholder.includes('正在听')",
  );
  assert.equal((await state()).listenId, micId);
  assert.equal((await state()).error, "");
  assert.equal(requests.at(-1).sessionResumption.handle, "fixture-only-resume");
  assert.doesNotMatch(JSON.stringify(await state()), /fixture-only-resume/);
  assert.equal(inputs.length, beforeLoss);
  await shot(view, "voice-reconnected");
  const currentSocket = latest,
    currentSetup = requests.length;
  latest.emit(
    "message",
    JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: "test-rotation" } }),
  );
  latest.emit("message", JSON.stringify({ goAway: { timeLeft: "45s" } }));
  for (let i = 0; i < 80 && requests.length === currentSetup; i++) await delay(35);
  assert.equal(currentSocket.readyState, 3);
  assert.equal(requests.length, currentSetup + 1);
  assert.equal(requests.at(-1).sessionResumption.handle, "test-rotation");
  assert.equal((await state()).listenId, micId);
  assert.equal(open, 1);
  assert.equal(inputs.length, beforeLoss);
  console.log("PASS idle GoAway replaces transport before expiry and sends exactly one new setup");
  console.log(
    "PASS transient service disconnect resumes on same mic lease without repeated desktop operations",
  );
  await submit(view, "请读一下窗口名");
  await until(
    view,
    "window.testTrack.enabled === false && document.querySelector('textarea').placeholder.includes('正在重连')",
  );
  await until(
    view,
    "window.testTrack.enabled && document.querySelector('textarea').placeholder.includes('正在听')",
  );
  assert.equal((await state()).listenId, micId);
  assert.equal((await state()).error, "VOICE_INTERRUPTED");
  assert.equal(lostFollowups, 1);
  assert.equal(inputs.length, beforeLoss);
  console.log("PASS a lost typed follow-up keeps the mic armed without resubmitting the text");
  const preview = (flag) =>
    evalUI(main, "window.openclawDesktop.desktopCompanion.request('voicePreview'," + flag + ")");
  await preview(true);
  await until(view, "window.testTrack.enabled === false");
  assert.equal(open, 0);
  assert.equal(await evalUI(view, visible("屏幕共享中")), false);
  await preview(false);
  await until(view, "window.testTrack.enabled");
  await until(view, visible("屏幕共享中"));
  await delay(500);
  assert.equal(open, 1);
  latest.close(1006);
  await until(view, "window.testTrack.enabled === false");
  await click(view, "button[aria-label=关闭语音对话][aria-pressed=true]");
  await until(view, "window.testTrack.readyState === 'ended'");
  assert.equal(open, 0);
  assert.equal(await evalUI(view, visible("屏幕共享中")), false);
  await delay(500);
  assert.equal(open, 0, "muting cancels a pending reconnect");
  await focusComposer(view);
  await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
  for (let i = 0; i < 60 && !open; i++) await delay(50);
  assert.equal(open, 1);
  latest.emit("message", JSON.stringify({ error: { code: 429 } }));
  await until(view, visible("语音服务限流或额度不足"));
  await until(view, "window.testTrack.readyState === 'ended'");
  await shot(view, "voice-quota");
  assert.equal(open, 0, "a rate limit must not start a loop");
  assert.equal((await state()).listenId, undefined);
  const beforeCancel = captures();
  await submit(view, "再查一下刚才的杭州");
  try {
    await until(view, working);
  } catch (error) {
    const panel = await state();
    console.log("follow-up", {
      turns,
      requests: requests.length,
      workers,
      open,
      error: panel.error,
      typedPending: panel.typedPending,
      executing: panel.executing,
      draft: await evalUI(view, "document.querySelector('textarea').value.length"),
      captures: captures() - beforeCancel,
    });
    throw error;
  }
  assert.match(JSON.stringify(decisions.at(-1)), /搜索杭州/);
  assert.equal(await noDialog(), true);
  await click(view, stop);
  secondSnapshot.resolve();
  await until(view, "!(" + working + ")");
  await delay(220);
  assert.equal(inputs.length, 2);
  assert.equal(workers, 0);
  assert.equal(captures(), beforeCancel + 1);
  assert.equal(open, 0);
  await submit(view, "OpenAI 今天发布了什么新功能？");
  await until(view, visible("https://example.org"));
  assert.equal(decisions.at(-1).untrusted, true);
  assert.equal(inputs.length, 2);
  await shot(view, "direct-search");
  await pinWindow();
  assert.ok((await state()).windowOnly);
  const connections = requests.length;
  await submit(view, "向下滚一点");
  await until(view, visible("滚动"));
  await until(view, "!document.querySelector('textarea').readOnly");
  assert.equal(inputs.length, 3);
  assert.equal(inputs[2].args.window_id, 7);
  assert.equal(requests.length, connections);
  assert.match((await history()).at(-1).text, /待核实/);
  await shot(view, "one-window");
  console.log("PASS window pin, local scroll without voice model, unchanged screen is unverified");
  await submit(view, "先在搜索框输入苏州，再点搜索");
  await until(view, visible("2 · 备忘录"));
  await until(view, "!document.querySelector('textarea').readOnly");
  assert.deepEqual(
    decisions.slice(-2).map((v) => [v.sequenceStep, v.canContinue]),
    [
      [1, true],
      [2, false],
    ],
  );
  assert.deepEqual(
    inputs.slice(3).map((v) => v.name),
    ["type_text", "click"],
  );
  assert.ok(inputs.slice(3).every((v) => v.args.window_id === 7));
  await shot(view, "checked-steps");
  console.log("PASS two complete checked calls, re-bound to the same window, no reissue");
  await focusComposer(view);
  await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
  await until(view, "!!document.querySelector('[data-voice=listening]')");
  await delay(550);
  assert.equal(open, 1);
  power.emit("lock-screen");
  await until(view, "window.testTrack.readyState === 'ended'");
  const stopped = captures();
  await delay(3100);
  assert.equal(stopped, captures());
  assert.equal(open, 0);
  await click(view, "button[aria-label=继续陪伴]");
  await until(view, "!!document.querySelector('textarea')");
  loseSource();
  await submit(view, "向下滚一点");
  await until(view, visible("重新选择要共享的窗口"));
  assert.equal((await state()).paused, true);
  assert.equal(inputs.length, 5);
  assert.equal(captures(), stopped + 1);
  console.log("PASS a lost window pauses sharing without display fallback");
  console.log(
    "PASS shared Gemini connection across two mic turns, deduplication, checked action, background events, guide marker, mute and lock",
  );
  console.log(
    "PASS direct companion without app selection, automatic click/type, fresh controls, history recall, cancellation and sources",
  );
  const toggle = '#settings-companion [role=switch][aria-label="开启陪伴模式"]';
  await click(main, settings + " [role=switch]");
  await until(
    main,
    "document.querySelector('#companion-direct [role=switch]').ariaChecked === 'false'",
  );
  const priorVoice = configStore.readCompanionVoice();
  await click(main, toggle);
  assert.ok(view.isDestroyed());
  await click(main, toggle);
  await until(
    main,
    "document.querySelector('#companion-direct [role=switch]').ariaChecked === 'true'",
  );
  await until(
    currentPanel(),
    "!!document.querySelector('section[data-compact]:not([data-motion]) [data-voice=muted]')",
  );
  assert.deepEqual(configStore.readCompanionVoice(), priorVoice);
  assert.deepEqual(configStore.readCompanionAccess().direct, {
    ...saved.result.direct,
    enabled: true,
  });
  assert.equal(captures(), stopped + 1);
  await click(main, toggle);
  await until(
    main,
    "document.querySelector('#settings-companion [role=switch]').ariaChecked === 'false'",
  );
  console.log(
    "PASS reopening companion enables Gemini control without changing the voice profile or capturing a frame",
  );
}
module.exports = {
  browser,
  inputs,
  windows: [{ app: "备忘录", title: "旅行清单" }],
  locate: (label) =>
    ["杭州", "苏州"].includes(label) && inputs.at(-1)?.args.text === label ? [120, 45] : undefined,
  focus: { id: apps[0].id, windowId: 7, pid: 42 },
  safeStorage,
  serviceOptions,
  socketFactory,
  run,
  microphone: { status: "granted" },
};
