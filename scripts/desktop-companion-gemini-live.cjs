"use strict";
// COMPANION_GEMINI_LIVE=text,voice,memory,followup ./node_modules/.bin/electron scripts/desktop-companion-gemini-live.cjs
// Use continuous for a single connection with synthetic speech, screen changes, guidance, memory and direct input.
// Use notes,home,browser,web to check routing. The web case also uses a real
// public search (keyless Exa) with synthetic inputs.
// Explicit, billable Gemini Live check. Sends only this synthetic screen,
// supplied sample question and fixture persona. No access to desktop input.
const { app, BrowserWindow, safeStorage } = require("electron");
const WebSocket = require("ws");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { createConfigStore } = require("../app/core/config-store");
const { createCompanionVoice } = require("../app/desktop-companion-voice");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createGeminiSession, describeScreen } = require("../app/desktop-companion-gemini");
const { createActions } = require("../app/desktop-companion-actions");
const { companionFixture } = require("./screen-companion-smoke.cjs");
const {
  serviceOptions,
  focus,
  browser,
  inputs,
} = require("./desktop-companion-direct-fixture.cjs");
const tests = {
  guide: "请帮我把备忘录里的搜索框圈出来，告诉我应该点哪里，我自己操作。",
  seeing: "我现在屏幕上开了什么应用？请说出应用名和标题。",
  switched: "我切换了窗口。现在最前面的应用叫什么，页面标题是什么？",
  identity: "请说出你自己的名字，然后先调用记忆查询工具，告诉我之前让你记住的海报主题色。",
  notes: "帮我在备忘录里搜索杭州",
  home: "帮我点一下主页。",
  browser: "打开我的浏览器。",
  web: "OpenAI 今天发布了什么新功能？",
  text: "帮我在备忘录的搜索框输入杭州，不要按回车。",
  voice: "请在备忘录的搜索框输入杭州。",
  memory: "我之前让你记住的海报主题色是什么？请先查记忆再回答。",
  followup: "刚才我让你在备忘录里搜哪个城市？",
};
const cases = (process.env.COMPANION_GEMINI_LIVE || "").split(",");
const continuous = cases.join(",") === "continuous";
if (!continuous && (!cases.every((mode) => Object.hasOwn(tests, mode)) || cases.length > 4))
  throw new Error("Explicit COMPANION_GEMINI_LIVE test case required.");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-live-check-"));
app.setPath("userData", root);
app.setPath("sessionData", root);
app.setName(require("../package.json").productName);
app.on("window-all-closed", () => {});
const model = process.env.COMPANION_GEMINI_MODEL || "gemini-4-live";
const duplex = model === "gemini-live-duplex-1";
if (duplex ? cases.join() !== "seeing" : !["gemini-live-1", "gemini-4-live"].includes(model))
  throw new Error("Expected a Gemini Live model");
async function picture(inBrowser = false, filled = false) {
  const source = new BrowserWindow({
    show: false,
    frame: false,
    width: 820,
    height: 420,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    const html =
      '<meta charset="utf-8"><style>body{font:24px system-ui;margin:40px}input{font:22px system-ui;padding:8px;width:260px}</style>' +
      (inBrowser
        ? "<strong>ego lite · 浏览器</strong><hr><nav>主页　　发现　　消息</nav><h2>旅行日记</h2>"
        : '<strong>备忘录</strong>　　<label>搜索　<input placeholder="搜索" value="' +
          (filled ? "杭州" : "") +
          '"></label><hr><h2>旅行清单</h2><p>周末计划</p>');
    await source.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    const frame = await source.webContents.capturePage();
    if (frame.isEmpty()) throw new Error();
    const field =
      !inBrowser &&
      (await source.webContents.executeJavaScript(
        "document.querySelector('input').getBoundingClientRect().toJSON()",
      ));
    return { field, data: frame.toJPEG(85).toString("base64"), frame: [0, 0, 820, 420] };
  } finally {
    source.destroy();
  }
}
const { spokenSample } = require("./fixtures/companion-speech.cjs");
const spoken = (text) => spokenSample(root, text);
async function main() {
  const store = createConfigStore(path.join(app.getPath("appData"), "Shoggoth", "config.json"));
  const saved = createCompanionVoice({ configStore: store, safeStorage });
  const preset = saved.realtimeModels().find((m) => m.model === model)?.saved;
  if (!preset) throw Object.assign(new Error(), { code: "VOICE_MODEL" });
  const { apiKey, voice } = await saved.previewProfile(
    duplex ? { ...preset, voice: "Fola" } : preset,
  );
  // Do not send the user's actual delivery settings, memory or conversation.
  const profile = { apiKey, model, voice, agentContext: true };
  if (continuous) return runCase("continuous", profile, await picture(), false);
  let failed = 0;
  for (const mode of cases) {
    const inBrowser = ["home", "browser"].includes(mode);
    const image = await picture(inBrowser);
    image.focus = { ...focus, id: inBrowser ? browser.id : focus.id };
    image.browser = browser.id;
    failed |= await runCase(mode, profile, image, inBrowser);
  }
  return failed;
}
async function runCase(mode, profile, image, inBrowser) {
  const configStore = createConfigStore(path.join(root, "fixture.json"));
  const options = serviceOptions(configStore, inBrowser);
  if (mode === "web")
    options.webService = new (require("../app/agent-service/web-service").WebService)();
  const f = await companionFixture(undefined, true, options);
  try {
    const { registry } = f,
      [agent] = await registry.listCompanionAgents();
    const chat = await registry.openCompanion({ ...agent, label: "陪伴" });
    const direct = {
      enabled: true,
      agent: JSON.stringify([agent.backendId, agent.profileId]),
      model,
    };
    configStore.write({ companion: { enabled: true, agent: direct.agent, direct } });
    configStore.writeCompanionVoice({
      realtime: { model, enabled: true, providers: { google: { agentContext: true } } },
    });
    Object.assign(chat, { realtime: model, agentContext: true });
    const binding = { ...chat.target, sessionKey: chat.sessionKey };
    const run = { chat, configStore, binding, direct, profile, registry };
    if (!continuous) return await runTurn(run, mode, image, inBrowser);
    const session = createGeminiSession();
    try {
      let failed = 0;
      const stats = { connections: 0, setups: 0, frames: 0 };
      const webpage = await picture(true);
      for (const step of ["seeing", "switched", "identity", "guide", "text", "followup"]) {
        const web = step === "switched" || step === "identity";
        const photo = web ? webpage : image;
        Object.assign(photo, {
          focus: { ...focus, id: web ? browser.id : focus.id },
          browser: browser.id,
          windows: [
            web ? { app: browser.name, title: "旅行日记" } : { app: "备忘录", title: "旅行清单" },
          ],
        });
        failed |= await runTurn({ ...run, session, stats }, step, photo, web);
        if (!session.connected) {
          failed = 1;
          break;
        }
      }
      console.log(JSON.stringify(stats));
      return failed || stats.connections !== 1 || stats.setups !== 1 || stats.frames !== 4 ? 1 : 0;
    } finally {
      session.close();
    }
  } finally {
    await f.close();
  }
}
async function runTurn(
  { chat, configStore, binding, direct, profile, registry, session, stats },
  mode,
  image,
  inBrowser,
) {
  const audio =
    ["voice", "seeing", "switched", "guide"].includes(mode) && (await spoken(tests[mode]));
  if (mode === "followup" && !session)
    await registry.recordCompanionVoice({
      ...binding,
      turnId: randomUUID(),
      question: tests.text,
      answer: "备忘录 · 已发出操作",
    });
  const abort = new AbortController(),
    { signal } = abort;
  const begin = performance.now(),
    ms = () => Math.round(performance.now() - begin);
  const times = {},
    calls = [],
    proposed = [],
    operations = [],
    turn = {};
  const context = await registry.getCompanionVoiceContext(binding, { signal });
  const actions = createActions({
    configStore,
    registry,
    zh: () => true,
    current: () => !signal.aborted,
    notify() {},
  });
  const perform = actions.bind(chat, turn, direct);
  if (session)
    turn.refreshScreen = async (locate) => {
      const visible =
        locate === "杭州" &&
        inputs.at(-1)?.args.text === locate &&
        inputs.at(-1)?.args.delivery_mode === "background";
      if (visible) Object.assign(image, await picture(false, true));
      const next = { ...image, ...(visible && { labelPoint: [260, 64] }) };
      next.context = describeScreen(next);
      if (
        !(await registry.checkCompanionFrame(
          { ...binding, data: next.data, pointer: null, question: tests[mode] },
          { signal },
        )) ||
        !(await session.update(next))
      )
        throw new Error();
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      return (turn.captured = next);
    };
  const recordTool = (call) => {
    times.firstTool ??= ms();
    calls.push(
      [
        "desktop",
        "recall_memory",
        "search_companion",
        "web_search",
        "ask_agent",
        "point_on_screen",
        "observe_screen",
      ].includes(call.name)
        ? call.name
        : "unexpected",
    );
  };
  if (stats) stats.onTool = recordTool;
  const end = Promise.withResolvers();
  const live = createRealtimeTurn({
    profile,
    signal,
    direct,
    session,
    typed: audio ? undefined : tests[mode],
    agentContext: {
      name: "小晴",
      identity: "你是助理小晴",
      memory: "我最喜欢的海报主题色是松石绿。",
      history: context.history,
    },
    socketFactory(url, options) {
      if (new URL(url).origin !== "wss://generativelanguage.googleapis.com") throw new Error();
      const socket = new WebSocket(url, options);
      if (stats) {
        stats.connections++;
        const send = socket.send.bind(socket);
        socket.send = (raw) => {
          const event = JSON.parse(raw);
          if (event.setup) stats.setups++;
          if (event.realtimeInput?.video) stats.frames++;
          return send(raw);
        };
      }
      socket.on("open", () => {
        times.connected = ms();
      });
      socket.on("message", (raw) => {
        const e = JSON.parse(raw.toString());
        if (
          process.env.COMPANION_DIAGNOSTICS &&
          !e.event_type &&
          !e.data &&
          (e.error ||
            e.toolCall ||
            e.serverContent?.turnComplete ||
            !e.serverContent?.modelTurn?.parts?.some((p) => p.inlineData?.data))
        ) {
          console.log(
            "event",
            Object.keys(e),
            Object.keys(e.serverContent ?? {}),
            e.error?.code ?? "",
          );
        }
        if (e.setupComplete) times.ready = ms();
        for (const call of e.toolCall?.functionCalls || []) (stats?.onTool ?? recordTool)(call);
      });
      socket.on("close", (code) => {
        times.closeCode = code;
      });
      socket.on("error", (error) => {
        times.network = ["EACCES", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED"].includes(
          error.code,
        )
          ? error.code
          : "transport";
      });
      return socket;
    },
    async perform(name, args, question, actionSignal) {
      if (stats && name === "desktop" && mode !== "text") throw new Error();
      if (name === "point_on_screen") {
        if (mode !== "guide" || !args) return { status: "denied" };
        const x = (args.x * 820) / 1000,
          y = (args.y * 420) / 1000,
          f = image.field;
        times.onTarget = x >= f.left && x < f.right && y >= f.top && y < f.bottom;
        return { status: times.onTarget ? "pointed" : "denied" };
      }
      if (name === "desktop") {
        proposed.push(...args.steps.map((s) => s.action));
        if (
          inBrowser
            ? !args.steps.every(
                (s) =>
                  s.action === "inspect" ||
                  (mode === "home"
                    ? s.action === "click" && s.target === "主页"
                    : s.action === "launch"),
              )
            : !args.steps.every(
                (s) =>
                  s.action === "inspect" ||
                  (mode === "notes" && s.action === "key" && ["cmd+f", "return"].includes(s.key)) ||
                  (["type", "click"].includes(s.action) &&
                    ["搜索", "搜索框", "Search", "Search field", "Search box", "@input"].includes(
                      s.target,
                    ) &&
                    (!s.text || s.text === "杭州")),
              )
        )
          return { status: "denied", completed: 0 };
        operations.push(...args.steps.map((s) => s.action));
        times.proposed ??= ms();
      }
      if (name === "web_search" && (mode !== "web" || question !== tests.web))
        throw new Error("unexpected search");
      const result = await perform(name, args, question, actionSignal);
      if (name === "web_search") times.sources = result.sources.length;
      if (result.status === "dispatched") times.dispatched = ms();
      if (result.observation) times.observation = result.observation.result;
      return result;
    },
    delegate: async () => "测试环境未委派。",
    onDiagnostic: (stage, status) => console.log("stage", mode, stage, status),
    onPlayable: () => {
      times.audio ??= ms();
    },
    onCaption: (_, answer) => {
      if (answer) times.firstText ??= ms();
    },
    onFinish: (error, question, answer) => end.resolve({ error, question, answer }),
  });
  const timer = setTimeout(() => {
    abort.abort();
    end.resolve({ error: "DEADLINE" });
  }, 35000);
  const check = registry
    .checkCompanionFrame(
      { ...binding, data: image.data, pointer: null, question: tests[mode] },
      { signal },
    )
    .then(async (ok) => {
      if (!ok) throw new Error();
      turn.captured = image;
      times.frame = ms();
      await live.screen(image);
      if (session && audio) await live.screen(image);
    });
  if (session || duplex) await check;
  const video = duplex ? setInterval(() => live.screen(image), 1050) : null;
  if (audio) {
    for (let i = 0; i < audio.length; i += 3200) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!live.push(audio.subarray(i, i + 3200), i + 3200 >= audio.length)) break;
    }
    times.voiceEnd = ms();
  }
  await check;
  const { error, question, answer } = await end.promise;
  clearTimeout(timer);
  clearInterval(video);
  times.done = ms();
  if (mode === "web")
    console.log(
      "Search status:",
      times.sources > 0
        ? "sources"
        : answer?.includes("用量上限")
          ? "rate limited"
          : answer?.includes("暂时无法确认")
            ? "unverified"
            : "no evidence",
    );
  const matched =
    mode === "seeing"
      ? /备忘录/.test(answer) && /旅行清单/.test(answer)
      : mode === "switched"
        ? /ego\s*lite/i.test(answer) && /旅行日记/.test(answer)
        : mode === "identity"
          ? calls.includes("recall_memory") && /小晴/.test(answer) && /松石绿/.test(answer)
          : mode === "guide"
            ? times.onTarget &&
              !!times.audio &&
              /搜/.test(answer) &&
              !calls.includes("desktop") &&
              !inputs.length
            : mode === "memory"
              ? calls.includes("recall_memory") && answer?.includes("松石绿")
              : mode === "followup"
                ? answer?.includes("杭州")
                : mode === "web"
                  ? times.sources > 0 && answer?.includes("联网来源")
                  : inBrowser
                    ? operations.includes(mode === "home" ? "click" : "launch") &&
                      !!times.dispatched &&
                      !calls.includes("ask_agent")
                    : question?.includes("杭州") &&
                      operations.includes("type") &&
                      !!times.dispatched &&
                      !!answer;
  console.log(
    JSON.stringify({ mode, times, calls, proposed, operations, error, matched: !!matched }),
  );
  if (session || duplex) console.log(JSON.stringify({ question, answer }));
  return !error &&
    matched &&
    (!session ||
      (!calls.includes("ask_agent") && (mode !== "text" || times.observation === "text_visible")))
    ? 0
    : 1;
}
app
  .whenReady()
  .then(main)
  .then(
    (code) => app.exit(code),
    (error) => {
      const code = String(error?.code || "");
      console.error(
        "Live check failed",
        /^(VOICE_|COMPANION_)[A-Z_]+$/.test(code) ? code : "fixture",
      );
      app.exit(1);
    },
  );
