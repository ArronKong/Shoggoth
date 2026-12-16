"use strict";
// Opt-in macOS replay. Only the disposable fixture's individual window can be
// captured or controlled. The only external destinations are Gemini Live and
// the two explicitly requested public Google URLs in an empty browser session.
const { app, BrowserWindow, safeStorage, systemPreferences } = require("electron");
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { createInterface } = require("node:readline");
const { createConfigStore } = require("../app/core/config-store");
const { createCompanionVoice } = require("../app/desktop-companion-voice");
const { requestFrame } = require("../app/desktop-companion-controller");
const { createActions } = require("../app/desktop-companion-actions");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createGeminiSession, describeScreen } = require("../app/desktop-companion-gemini");
const { createCuaSdkLoader } = require("../app/cua-sdk-loader");
const { companionFixture } = require("./screen-companion-smoke.cjs");
const { sameWindow } = require("../app/core/companion-intent");
const { spokenSample } = require("./fixtures/companion-speech.cjs");
const mode = process.env.COMPANION_REPLAY;
if (!["offline", "live", "speech"].includes(mode))
  throw Error("Set COMPANION_REPLAY=offline,live or speech");
const repeat = Number(process.env.REPLAY_REPEAT || 1);
assert.ok(Number.isInteger(repeat) && repeat >= 1 && repeat <= (mode === "offline" ? 10 : 1));
const useCUA = process.env.REPLAY_DRIVER === "cua";
const requireNative = process.env.COMPANION_REQUIRE_NATIVE === "1";
assert.ok(!useCUA || (mode === "offline" && !requireNative));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-replay-"));
app.setPath("userData", root);
app.setPath("sessionData", root);
app.setName(require("../package.json").productName);
app.on("window-all-closed", () => {});
const fixture = { id: "com.shoggoth.companion.replay" + process.pid, name: "测试浏览器" };
const media = path.resolve(__dirname, "../.vendor/local-media/shoggoth-secret-media");
const manifest = require("../build/cua-driver-manifest.json");
const model = "gemini-4-live";
let child, windowId, remote, f, current, closed, sawPage;
const events = [],
  session = createGeminiSession();
let fixtureState;
// Record protocol phases only, never any message text, audio or image.
if (process.env.REPLAY_PHASES === "1") {
  const acquire = session.acquire;
  session.acquire = (...args) => {
    const conn = acquire(...args);
    console.log("gemini", conn.reused ? "reused" : "fresh");
    if (!conn.reused)
      conn.socket.on("message", (raw) => {
        const event = JSON.parse(raw.toString()),
          c = event.serverContent;
        const phase = event.error
          ? "error"
          : event.toolCall
            ? "tool-" + event.toolCall.functionCalls?.length
            : c?.interrupted
              ? "interrupted"
              : c?.turnComplete
                ? "complete"
                : c?.inputTranscription
                  ? "input"
                  : c?.modelTurn
                    ? "output"
                    : c?.outputTranscription
                      ? "caption"
                      : "other";
        if (phase !== current.phase)
          console.log("phase", phase, current.speechEnd ? "after" : "before");
        current.phase = phase;
      });
    return conn;
  };
}
function startWindow() {
  const dir = path.join(root, "Companion Replay.app", "Contents");
  const exe = path.join(dir, "MacOS", "Replay");
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Info.plist"),
    '<plist version="1.0"><dict><key>CFBundleName</key><string>测试浏览器</string><key>CFBundleExecutable</key><string>Replay</string><key>CFBundleIdentifier</key><string>' +
      fixture.id +
      "</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>",
  );
  const cache = path.join(root, "modules");
  try {
    execFileSync(
      "/usr/bin/xcrun",
      [
        "swiftc",
        "-module-cache-path",
        cache,
        path.join(__dirname, "fixtures/companion-replay.swift"),
        "-o",
        exe,
      ],
      { timeout: 60000, stdio: "inherit" },
    );
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
  child = spawn(exe, [], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.startsWith("window:")) {
      windowId = line;
      closed = false;
    } else if (line.startsWith("state:")) fixtureState = line.slice(6);
    else if (line.startsWith("sample:")) {
      const [, front, mouse, input] = line.split(":");
      current.background = {
        sameFrontApp: front === "true",
        sameCursor: mouse === "true",
        receivedInput: input === "true",
      };
      fixtureState = "compare";
    } else {
      if (current?.started && current.eventMs === undefined) {
        const at = performance.now();
        current.eventMs = Math.round(at - current.started);
        if (current.speechEnd) current.speechToEventMs = Math.round(at - current.speechEnd);
      }
      events.push(line);
    }
  });
}
async function setFixtureState(name) {
  child.stdin.write(name + "\n");
  await until(() => fixtureState === name);
}
async function checkNativeTargets(bridge) {
  const { focus } = await capture(undefined, { metadataOnly: true });
  const prepare = (extra = {}, hint) =>
    bridge.prepare(
      JSON.stringify({
        app: fixture.id,
        pid: child.pid,
        windowId: focus.windowId,
        label: "主页",
        ...extra,
      }),
      hint,
    );
  assert.equal(await prepare({ title: "不匹配" }), "changed");
  assert.equal(await prepare({ app: fixture.id + ".other" }), "changed");
  assert.equal(await prepare({ label: "不存在的控件" }), "unsupported");
  assert.equal(await prepare({ label: "@input" }), "changed");
  assert.equal(bridge.commit({}), "changed");
  const ticket = await prepare();
  assert.equal(typeof ticket, "object");
  await setFixtureState("disabled");
  assert.equal(bridge.commit(ticket), "changed");
  assert.equal(await prepare(), "ambiguous");
  await setFixtureState("normal");
  assert.equal(bridge.commit(ticket), "changed");
  const warm = await prepare();
  assert.equal(typeof warm, "object");
  await setFixtureState("duplicate");
  assert.equal(await prepare({}, warm), "ambiguous");
  await setFixtureState("normal");
  const renamed = await prepare();
  assert.equal(typeof renamed, "object");
  await setFixtureState("renamed");
  assert.equal(bridge.commit(renamed), "changed");
  await setFixtureState("normal");
  const expired = await prepare();
  assert.equal(typeof expired, "object");
  await delay(300);
  assert.equal(bridge.commit(expired), "changed");
  assert.deepEqual(events, []);
  console.log("PASS pinned target and single-use ticket checks");
}
async function until(fn) {
  for (let i = 0; i < 100 && !fn(); i++) await delay(40);
  assert.ok(fn());
}
async function capture(locate, evidence) {
  assert.ok(/^window:\d+:\d+$/.test(windowId) && windowId.endsWith(":" + child.pid));
  let frame;
  try {
    frame = await requestFrame(media, {
      action: "capture",
      id: windowId,
      resolveTarget: true,
      locate,
      ...evidence,
    });
  } catch (error) {
    if (error.code !== "SOURCE" || !evidence?.watch || events.at(-1) !== "close") throw error;
    const listing = await requestFrame(media, { action: "list" });
    assert.ok(!listing.windows.some((w) => w.id === windowId));
    closed = true;
    return { ...current.captured, windows: [], focus: undefined, windowVisible: false };
  }
  assert.equal(frame.focus?.pid, child.pid);
  assert.equal(frame.focus?.id, fixture.id);
  frame.browser = fixture.id;
  if (
    evidence?.expectURL &&
    sawPage === evidence.expectURL &&
    remote?.webContents.getURL() === sawPage
  )
    frame.urlMatched = true;
  frame.context = describeScreen(frame);
  return frame;
}
const urls = ["https://www.google.com/", "https://www.google.com/search?q=GPT"];
const host = {
  openFolder() {
    assert.fail("Unexpected folder action");
  },
  companionApplications: () => [fixture],
  search: () => ({ applications: [] }),
  async launch({ bundleId }) {
    assert.equal(bundleId, fixture.id);
    child.stdin.write("open\n");
    events.push("launch");
    await until(() => !closed);
    return { launched: true };
  },
  async openUrl({ url }) {
    assert.ok(mode !== "offline" && urls.some((u) => u.toLowerCase() === url.toLowerCase()));
    remote ??= new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        partition: "replay-" + randomUUID(),
      },
    });
    remote.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    remote.webContents.session.setPermissionRequestHandler((_wc, _p, done) => done(false));
    remote.webContents.session.setPermissionCheckHandler(() => false);
    const target = new URL(url);
    sawPage = undefined;
    try {
      await Promise.race([
        remote.loadURL(url),
        delay(12000).then(() => {
          throw Error("load timeout");
        }),
      ]);
    } catch (error) {
      console.log("navigation failed", error.code || "timeout");
      throw error;
    }
    const actual = new URL(remote.webContents.getURL());
    const matches =
      actual.origin === target.origin &&
      actual.pathname === target.pathname &&
      actual.searchParams.get("q") === target.searchParams.get("q");
    console.log("isolated Google address match", matches);
    if (matches) {
      sawPage = actual.href;
      child.stdin.write(target.pathname === "/" ? "google\n" : "search\n");
      events.push("navigate");
    }
    return { url, opened: true };
  },
};
const turns = [
  ["screenTranscript", "大概看到 people 上是什么吗？", null],
  ["screen", "我屏幕上开了什么", null],
  ["close", "帮我关掉这个窗口。", "close"],
  ["undo", "你再撤销一次。", "undo"],
  ["report", "没关。", null],
  ["repeat", "直接帮我点。", "close"],
  ["browser", "帮我打开浏览器。", "launch"],
  ["open", "打开。", null],
  ["home", "点一下主页。", "home"],
  ...(mode === "offline"
    ? [
        ["homeAlias", "点一下主页。", "home"],
        ["homeFallback", "点一下主页。", "home"],
      ]
    : []),
  ["homeTranscript", "加 Yemen 里面那个主页。", "home"],
  ["homeAgain", "页面里面那个主页。", "home"],
  ["google", "打开谷歌官网。", "navigate"],
  ["googleSearch", "打开谷歌搜索。", "navigate"],
  ["refresh", "刷新一下。", "refresh"],
  ["explain", "稍微说一下 GPT。", null],
  ["search", "搜索一下GPT", "navigate"],
  ["where", "我这个浏览器设置在哪里打开", "marker"],
  ["point", "你给我指出来", "marker"],
];
function validate(plan, expected) {
  assert.equal(plan.app, fixture.id);
  if (plan.steps.every((s) => s.action === "inspect")) return;
  const step = plan.steps[0];
  assert.equal(plan.steps.length, 1);
  if (expected === "close") assert.deepEqual(step, { action: "click", target: "@close" });
  else if (expected === "home")
    assert.ok(step.action === "click" && /^(主页|Home)$/iu.test(step.target));
  else if (expected === "refresh" || expected === "undo")
    assert.deepEqual(step, { action: "key", key: expected === "undo" ? "cmd+z" : "cmd+r" });
  else assert.ok(["launch", "navigate"].includes(expected) && step.action === expected);
}
async function main() {
  assert.equal(systemPreferences.getMediaAccessStatus("screen"), "granted");
  assert.ok(systemPreferences.isTrustedAccessibilityClient(false));
  startWindow();
  const store = createConfigStore(path.join(root, "fixture.json"));
  const profile =
    mode !== "offline" &&
    (await createCompanionVoice({
      configStore: createConfigStore(path.join(app.getPath("appData"), "Shoggoth", "config.json")),
      safeStorage,
    }).loadRealtime());
  if (profile) assert.equal(profile.model, model);
  await until(() => windowId);
  f = await companionFixture(undefined, true, {
    browserConfigStore: store,
    systemHostController: host,
    secretMediaBinary: media,
    computerDriverPath: path.resolve(__dirname, "..", manifest.destination),
    computerDriverManifest: manifest,
    computerSdkLoader: createCuaSdkLoader(),
    companionAXPath: useCUA
      ? undefined
      : path.resolve(__dirname, "../.vendor/companion-ax/companion-ax.node"),
  });
  if (f.service?.computerUseController) {
    const driver = f.service.computerUseController;
    if (mode === "offline" && requireNative && repeat === 1)
      await checkNativeTargets(driver.companionAX);
    for (const method of [
      "create",
      "snapshot",
      "windowList",
      "action",
      "companionPress",
      "closeSession",
    ]) {
      const run = driver[method].bind(driver);
      driver[method] = async (...args) => {
        const start = performance.now();
        const result = await run(...args);
        if (method === "companionPress") current.ax = result;
        if (method === "action") current.cua = true;
        if (mode === "offline") console.log(method, Math.round(performance.now() - start), "ms");
        return result;
      };
    }
  }
  const { registry } = f,
    [agent] = await registry.listCompanionAgents();
  const chat = await registry.openCompanion({ ...agent, label: "陪伴" });
  const direct = {
    model,
    enabled: true,
    agent: JSON.stringify([agent.backendId, agent.profileId]),
  };
  store.write({ companion: { enabled: true, agent: direct.agent, direct } });
  store.writeCompanionVoice({
    realtime: { model, enabled: true, providers: { google: { agentContext: true } } },
  });
  Object.assign(chat, { realtime: model, agentContext: true });
  const binding = { ...chat.target, sessionKey: chat.sessionKey };
  const cases = (
    process.env.REPLAY_CASES || (profile ? "" : "close,undo,repeat,browser,home,refresh")
  )
    .split(",")
    .filter(Boolean);
  let failed = 0,
    total = 0;
  for (const [id, prompt, expected] of Array(repeat).fill(turns).flat()) {
    if (!cases.length && id.endsWith("Transcript")) continue;
    if (cases.length && !cases.includes(id)) continue;
    total++;
    if (closed) {
      child.stdin.write("open\n");
      await until(() => !closed);
      await delay(250);
    }
    if (id === "homeAlias") await setFixtureState("alias");
    if (id === "homeFallback") await setFixtureState("caption");
    const point = expected === "marker";
    let marker = false;
    const eventsAtStart = events.length;
    const signal = AbortSignal.timeout(55000);
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const turn = (current = {
      id: randomUUID(),
      captured: await capture(),
      verifyFocus: async (focus) =>
        sameWindow(focus, (await capture(undefined, { metadataOnly: true })).focus),
    });
    const log = [];
    const actions = createActions({
      BrowserWindow,
      current: () => true,
      notify() {},
      configStore: store,
      zh: () => true,
      trace: (e) =>
        log.push(
          [e.stage, e.status, e.verification, Math.round(e.elapsedMs || 0)]
            .filter(Boolean)
            .join("/"),
        ),
      registry: {
        companionAction(b, cmd, signal) {
          if (cmd.request.plan) validate(cmd.request.plan, expected);
          return registry.companionAction(b, cmd, signal);
        },
      },
    });
    const perform = actions.bind(chat, turn, direct);
    const verify = async (image) => {
      if (
        !(await registry.checkCompanionFrame(
          { ...binding, data: image.data, pointer: null, question: prompt },
          { signal },
        ))
      )
        throw Error("frame");
    };
    turn.refreshScreen = async (label, evidence) => {
      const image = await capture(label, evidence);
      if (!closed) {
        await verify(image);
        if (profile && !(await session.update(image))) throw Error("upload");
      }
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      return (turn.captured = image);
    };
    const checkMarker = function checkMarker(name, result) {
      if (name === "point_on_screen" && result.status === "pointed") {
        const [left, top, , h] = turn.captured.frame;
        const markerWindow = BrowserWindow.getAllWindows().find(
          (w) => w !== remote && w.isVisible() && w.getBounds().width === 60,
        );
        assert.ok(markerWindow);
        const bounds = markerWindow.getBounds();
        const x = bounds.x + 30 - left,
          y = bounds.y + 30 - top;
        marker = result.status === "pointed" && x >= 558 && x < 708 && y >= h - 374 && y < h - 310;
        log.push("pointer " + Math.round(x) + "," + Math.round(y));
      }
    };
    let done;
    if (profile) {
      await verify(turn.captured);
      const end = Promise.withResolvers();
      const speech = mode === "speech";
      const live = createRealtimeTurn({
        profile: { model, apiKey: profile.apiKey, voice: profile.voice, agentContext: true },
        agentContext: { name: "小晴", identity: "你是助理小晴", history: [] },
        signal,
        direct,
        session,
        reference: chat.lastControl,
        typed: speech ? undefined : prompt,
        microphone: speech,
        onCaption() {},
        onPlayable() {
          log.push("audio");
        },
        onDiagnostic: (stage, status) => log.push(stage + "/" + status),
        async perform(name, args, question, signal) {
          log.push(name);
          if (!["desktop", "point_on_screen", "observe_screen"].includes(name)) return [];
          if (name === "desktop") turn.started = performance.now();
          const result = await perform(name, args, question, signal);
          if (name === "desktop") {
            const at = performance.now();
            turn.receiptMs = Math.round(at - turn.started);
            if (turn.speechEnd) turn.speechToReceiptMs = Math.round(at - turn.speechEnd);
          }
          checkMarker(name, result);
          return result;
        },
        delegate: async () => {
          log.push("delegate");
          return "No delegation.";
        },
        onFinish(error, question, answer) {
          end.resolve({ error, question, answer });
        },
      });
      signal.addEventListener("abort", () => end.resolve({ error: "timeout" }), { once: true });
      await live.screen(turn.captured);
      if (speech) {
        const audio = await spokenSample(root, prompt);
        for (let i = 0; i < audio.length; i += 3200) {
          await delay(100);
          if (i + 3200 >= audio.length) turn.speechEnd = performance.now();
          if (!live.push(audio.subarray(i, i + 3200), i + 3200 >= audio.length)) break;
        }
      }
      done = await end.promise;
    } else {
      const { preferredPlan } = require("../app/core/companion-intent");
      const plan = preferredPlan(prompt, turn.captured, chat.lastControl);
      const sample = repeat > 1 && ["home", "refresh"].includes(expected);
      if (sample) await setFixtureState("sample");
      turn.started = performance.now();
      done = point
        ? await perform("point_on_screen", { x: 15, y: 18 }, prompt, signal)
        : await perform("desktop", plan, prompt, signal);
      turn.receiptMs = Math.round(performance.now() - turn.started);
      if (sample) await setFixtureState("compare");
      if (point) checkMarker("point_on_screen", done);
    }
    await delay(120);
    const actual = events.slice(eventsAtStart);
    const { ax, cua, eventMs, receiptMs, speechToEventMs, speechToReceiptMs } = turn;
    const route =
      id === "homeFallback"
        ? ax === "unsupported" && cua === true
        : !requireNative ||
          !["home", "refresh", "undo", "close"].includes(expected) ||
          (ax === "dispatched" && !cua);
    const background =
      !requireNative ||
      !turn.background ||
      (turn.background.sameFrontApp && !turn.background.receivedInput);
    const ok =
      route &&
      background &&
      !done.error &&
      !log.includes("delegate") &&
      (point
        ? marker && !actual.length
        : expected
          ? actual.length === 1 && actual[0] === expected
          : !actual.length && !!done.answer);
    if (!ok) failed++;
    console.log(
      JSON.stringify({
        id,
        ok,
        actual,
        ax,
        cua,
        eventMs,
        receiptMs,
        speechToEventMs,
        speechToReceiptMs,
        background: turn.background,
        log,
        receipt: turn.receipt,
        ...done,
      }),
    );
    actions.clearMarker();
    if (id === "homeAlias" || id === "homeFallback") await setFixtureState("normal");
  }
  console.log({ total, failed });
  return failed || !total ? 1 : 0;
}
app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(
      error.code || "fixture",
      error.stack
        ?.split("\n")
        .filter((l) => l.includes("at ") && !l.includes("://"))
        .slice(0, 4),
    );
    return 1;
  })
  .then(async (code) => {
    session.close();
    if (child) child.stdin.end("exit\n");
    remote?.destroy();
    try {
      await f?.close();
    } finally {
      app.exit(code);
    }
  });
