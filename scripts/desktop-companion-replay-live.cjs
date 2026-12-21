"use strict";
// Opt-in macOS replay. Only the disposable fixture's individual window can be
// captured or controlled. Gemini replay can visit two public Google URLs in an
// empty browser session. Timed replay modes gpt-live and gemini-4-live use
// the corresponding saved key (billable), the same synthetic utterances
// and only the disposable AppKit window. Never change the current provider.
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
const { openAILive } = require("../app/desktop-companion-providers");
const { createOpenAISession } = require("../app/desktop-companion-openai");
const { createCuaSdkLoader } = require("../app/cua-sdk-loader");
const { companionFixture } = require("./screen-companion-smoke.cjs");
const { sameWindow } = require("../app/core/companion-intent");
const { spokenSample } = require("./fixtures/companion-speech.cjs");
const mode = process.env.COMPANION_REPLAY;
const gpt = mode === "gpt-live";
const timed = gpt || mode === "gemini-4-live";
if (!timed && !["offline", "live", "speech"].includes(mode))
  throw Error("Set COMPANION_REPLAY=offline,live,speech,gpt-live or gemini-4-live");
const repeat = Number(process.env.REPLAY_REPEAT || 1);
assert.ok(
  Number.isInteger(repeat) && repeat >= 1 && repeat <= (mode === "offline" ? 10 : timed ? 3 : 1),
);
const cases = (
  process.env.REPLAY_CASES ||
  (timed ? "home,refresh" : mode === "offline" ? "close,undo,repeat,browser,home,refresh" : "")
)
  .split(",")
  .filter(Boolean);
if (timed)
  assert.ok(
    cases.length &&
      cases.every((id) => ["home", "refresh", "where", "visualHome", "labelHome"].includes(id)),
  );
const useCUA = process.env.REPLAY_DRIVER === "cua";
const requireNative = timed || process.env.COMPANION_REQUIRE_NATIVE === "1";
assert.ok(!useCUA || (mode === "offline" && !requireNative));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-replay-"));
app.setPath("userData", root);
app.setPath("sessionData", root);
app.setName(require("../package.json").productName);
app.on("window-all-closed", () => {});
const fixture = { id: "com.shoggoth.companion.replay" + process.pid, name: "测试浏览器" };
const media = path.resolve(__dirname, "../.vendor/local-media/shoggoth-secret-media");
const manifest = require("../build/cua-driver-manifest.json");
const model = gpt ? openAILive : "gemini-4-live";
let child, windowId, remote, f, current, closed, sawPage;
const events = [],
  session = gpt ? createOpenAISession(model) : createGeminiSession();
let fixtureState;
// Record protocol phases only, never any message text, audio or image.
if (timed) {
  const acquire = session.acquire;
  const verified = new WeakSet(),
    lastImage = new WeakMap();
  session.acquire = (...args) => {
    const conn = acquire(...args);
    current.reused = conn.reused;
    current.socket = conn.socket;
    if (!gpt && !conn.reused) {
      // Gemini acknowledges setup without echoing its model ID. Match the
      // transmitted setup name and require a setupComplete on the same socket.
      let matched = false;
      const send = conn.socket.send.bind(conn.socket);
      conn.socket.send = (raw, ...rest) => {
        const data = JSON.parse(raw);
        if (data.setup) matched = data.setup.model === "models/" + model;
        if (current.socket === conn.socket && data.realtimeInput?.video?.data)
          lastImage.set(conn.socket, data.realtimeInput.video.data);
        return send(raw, ...rest);
      };
      conn.socket.on("message", (raw) => {
        if (matched && raw.includes('"setupComplete"') && JSON.parse(raw.toString()).setupComplete)
          verified.add(conn.socket);
      });
    }
    if (gpt && !conn.reused) {
      conn.socket.on("message", (raw) => {
        if (!raw.includes('"session.started"')) return;
        const event = JSON.parse(raw);
        const id = event.session?.model;
        if (event.type === "session.started" && (id === model || id?.startsWith(model + "-")))
          verified.add(conn.socket);
      });
      conn.socket.on("video-stats", (stats) => {
        if (current.socket === conn.socket && stats.framesEncoded > 0 && stats.bytesSent > 0)
          current.encoded = true;
      });
    }
    current.modelConfirmed = () => verified.has(conn.socket);
    if (!gpt) current.matchesScreen = () => lastImage.get(conn.socket) === current.captured.data;
    return conn;
  };
} else if (process.env.REPLAY_PHASES === "1") {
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
  const capturedAt = performance.now();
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
    if (error.code === "CAPTURE")
      console.warn(
        "CAPTURE",
        evidence?.metadataOnly
          ? "metadata"
          : locate
            ? "label"
            : evidence?.watch
              ? "watch"
              : "screen",
      );
    if (error.code !== "SOURCE" || !evidence?.watch || events.at(-1) !== "close") throw error;
    const listing = await requestFrame(media, { action: "list" });
    assert.ok(!listing.windows.some((w) => w.id === windowId));
    closed = true;
    return { ...current.captured, windows: [], focus: undefined, windowVisible: false };
  }
  assert.equal(frame.focus?.pid, child.pid);
  assert.equal(frame.focus?.id, fixture.id);
  if (timed) {
    assert.equal("window:" + frame.focus.windowId + ":" + frame.focus.pid, windowId);
    frame.capturedAt = capturedAt;
  }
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
    assert.ok(!timed);
    assert.equal(bundleId, fixture.id);
    child.stdin.write("open\n");
    events.push("launch");
    await until(() => !closed);
    return { launched: true };
  },
  async openUrl({ url }) {
    assert.ok(
      !timed && mode !== "offline" && urls.some((u) => u.toLowerCase() === url.toLowerCase()),
    );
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
  ...(timed ? [["visualHome", "请点击左边写着主页的那个按钮。", "home"]] : []),
  ...(timed || mode === "offline" ? [["labelHome", "请点击左边写着主页的那个按钮。", "home"]] : []),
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
function audible(block) {
  for (let i = 0; i + 1 < block.length; i += 2)
    if (Math.abs(block.readInt16LE(i)) > 100) return true;
  return false;
}

// Feed the same 40 ms PCM batches as the duplex worklet, with a 520 ms
// end-of-speech pause. Keep sending silence while the model replies. Record
// playout-ready samples separately from the AppKit event and host receipt.
async function runLive(turn, options, prompt, verify, end) {
  const rate = gpt ? 24000 : 16000;
  const pcm = await spokenSample(root, prompt, rate);
  const silence = Buffer.alloc(rate * 2 * 0.04);
  let last = Math.floor((pcm.length - 1) / silence.length) * silence.length;
  while (last >= 0 && !audible(pcm.subarray(last))) last -= silence.length;
  assert.ok(last >= 0);
  const ready = Promise.withResolvers();
  const begin = performance.now();
  let drained,
    offset = 0,
    active = true,
    ticker,
    refresh,
    firstAudio,
    postReceiptAudio;
  let inputText = "",
    firstInput,
    lastInput;
  let audioBytes = 0;
  const live = createRealtimeTurn({
    ...options,
    onReady() {
      turn.readyMs = Math.round(performance.now() - begin);
      ready.resolve(true);
    },
    onCaption(question) {
      if (!question || question === inputText) return;
      inputText = question;
      lastInput = performance.now();
      firstInput ??= lastInput;
    },
    onPlayable() {
      drained = (async () => {
        for (;;) {
          const { audio, more } = await live.next();
          audioBytes += audio.length;
          if (audible(Buffer.from(audio))) {
            firstAudio ??= performance.now();
            if (turn.receivedAt) postReceiptAudio ??= performance.now();
          }
          if (!more) break;
        }
      })();
    },
    onFinish(error, question, answer) {
      active = false;
      end.resolve({
        error,
        inputTranscript: !!question?.trim(),
        outputTranscript: !!answer?.trim(),
      });
    },
  });
  function pump() {
    if (!active || options.signal.aborted) return;
    const chunk = offset <= last ? pcm.subarray(offset, offset + silence.length) : silence;
    if (offset === last) turn.speechEnd = performance.now();
    const final = offset === last + 13 * silence.length;
    if (!live.push(chunk, final) || (!gpt && final)) return;
    offset += silence.length;
    ticker = setTimeout(
      pump,
      Math.max(0, turn.beganSpeaking + offset / (rate / 500) - performance.now()),
    );
  }
  try {
    if (await Promise.race([ready.promise, end.promise.then(() => false)])) {
      // Prepare a fresh, inspected image after handshake. The window is static
      // until an action. refreshScreen checks and replaces it after that action.
      turn.captured = await capture();
      await verify(turn.captured);
      await live.screen(turn.captured);
      // Identical frames can have been sent during the last action check.
      if (!gpt) turn.imageSent = turn.matchesScreen();
      if (gpt)
        refresh = setInterval(() => {
          if (active && !turn.executing && !turn.delegated) void live.screen(turn.captured);
        }, 1050);
      await delay(400);
      turn.beganSpeaking = performance.now();
      pump();
    }
    const done = await end.promise;
    await drained;
    const elapsed = (at) =>
      at != null && turn.speechEnd != null ? Math.round(at - turn.speechEnd) : null;
    return {
      ...done,
      model,
      modelMatch: turn.modelConfirmed(),
      reused: turn.reused,
      ...(gpt ? { encoded: !!turn.encoded } : { imageSent: !!turn.imageSent }),
      readyMs: turn.readyMs,
      route: turn.route,
      verification: turn.verification,
      status: turn.status,
      speechToFirstInputMs: elapsed(firstInput),
      speechToLastInputMs: elapsed(lastInput),
      speechToDelegationMs: elapsed(turn.delegationAt),
      speechToPerformMs: elapsed(turn.started),
      speechToAudioMs: elapsed(firstAudio),
      speechToAudioAfterReceiptMs: elapsed(postReceiptAudio),
      audioMs: Math.round(audioBytes / 48),
      audible: firstAudio != null,
    };
  } finally {
    active = false;
    clearTimeout(ticker);
    clearInterval(refresh);
  }
}
async function main() {
  assert.equal(systemPreferences.getMediaAccessStatus("screen"), "granted");
  assert.ok(systemPreferences.isTrustedAccessibilityClient(false));
  startWindow();
  const store = createConfigStore(path.join(root, "fixture.json"));
  const saved =
    mode !== "offline" &&
    createCompanionVoice({
      configStore: createConfigStore(path.join(app.getPath("appData"), "Shoggoth", "config.json")),
      safeStorage,
    });
  const profile = timed
    ? await saved.previewProfile({
        model,
        voice: saved.realtimeModels().find((item) => item.model === model)?.saved?.voice,
      })
    : saved && (await saved.loadRealtime());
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
        if (timed && method === "action") assert.fail("Only native fixture actions are allowed");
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
    realtime: {
      model,
      enabled: true,
      providers: { [gpt ? "openai" : "google"]: { agentContext: true } },
    },
  });
  Object.assign(chat, { realtime: model, agentContext: true });
  if (timed)
    Object.assign(chat, { windowSource: windowId, ...(gpt && { continuousScreen: true }) });
  const binding = { ...chat.target, sessionKey: chat.sessionKey };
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
      current: () => !timed || (current === turn && !signal.aborted),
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
    const locateLabel = (label) => capture(label, { metadataOnly: true, guide: true });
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
          (w) =>
            w !== remote &&
            w.isVisible() &&
            (timed ? w.getBounds().height === 60 : w.getBounds().width === 60),
        );
        assert.ok(markerWindow);
        const bounds = markerWindow.getBounds();
        const x = bounds.x + (timed ? bounds.width - 30 : 30) - left,
          y = bounds.y + 30 - top;
        marker = result.status === "pointed" && x >= 558 && x < 708 && y >= h - 374 && y < h - 310;
        log.push("pointer " + Math.round(x) + "," + Math.round(y));
      }
    };
    let done;
    if (profile) {
      await verify(turn.captured);
      const end = Promise.withResolvers();
      const speech = timed || mode === "speech";
      const options = {
        profile: {
          model,
          apiKey: profile.apiKey,
          voice: profile.voice,
          agentContext: true,
          ...(gpt && { continuousScreen: true }),
        },
        agentContext: { name: "小晴", identity: "你是助理小晴", history: [] },
        signal,
        direct,
        session,
        reference: chat.lastControl,
        typed: speech ? undefined : prompt,
        microphone: speech,
        // visualHome deliberately exercises the vision-model fallback with
        // no local match. labelHome must find the same control on the Mac.
        locateLive:
          id === "visualHome"
            ? undefined
            : async (label) => {
                try {
                  const fresh = await locateLabel(label);
                  log.push(fresh.labelPoint ? "label/found" : "label/absent");
                  return fresh;
                } catch (error) {
                  log.push(
                    "label/" +
                      (["CAPTURE", "SOURCE", "ERR_ASSERTION"].includes(error.code)
                        ? error.code
                        : "unavailable"),
                  );
                  throw error;
                }
              },
        onCaption() {},
        onPlayable() {
          log.push("audio");
        },
        onDiagnostic(stage, status) {
          log.push(stage + "/" + status);
          if (stage === "live_delegation") turn.delegationAt ??= performance.now();
          if (stage === "live_route") turn.route = status;
        },
        async perform(name, args, question, signal, step) {
          log.push(name);
          if (!["desktop", "point_on_screen", "observe_screen"].includes(name)) return [];
          const measured = name === "desktop" || (timed && name === "point_on_screen");
          if (timed && measured) assert.ok(!turn.started && point === (name === "point_on_screen"));
          if (measured) turn.started = performance.now();
          const result = await perform(name, args, question, signal, timed ? step : undefined);
          if (measured) {
            const at = performance.now();
            turn.receivedAt = at;
            turn.status = result.status;
            turn.verification = result.observation?.result;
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
      };
      signal.addEventListener("abort", () => end.resolve({ error: "timeout" }), { once: true });
      if (timed) {
        await setFixtureState("sample");
        done = await runLive(turn, options, prompt, verify, end);
        await setFixtureState("compare");
      } else {
        const live = createRealtimeTurn(options);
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
      }
    } else {
      const { preferredPlan } = require("../app/core/companion-intent");
      let plan = preferredPlan(prompt, turn.captured, chat.lastControl);
      if (id === "labelHome") {
        const { resolveLiveRequest } = require("../app/desktop-companion-live-actions");
        const result = await resolveLiveRequest({
          question: prompt,
          direct: { ...direct, model: openAILive },
          frame: turn.captured,
          signal,
          locate: locateLabel,
          request: async () => {
            throw Error("offline");
          },
        });
        assert.equal(result.route, "local_label");
        plan = result.args;
      }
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
    // Refresh deliberately has no visible change. Require the real NSMenuItem
    // event, but don't substitute it for the application's visual observation.
    const checked =
      !timed ||
      (done.modelMatch &&
        (gpt ? done.encoded : done.imageSent) &&
        done.inputTranscript &&
        done.speechToPerformMs != null &&
        speechToReceiptMs != null &&
        (point
          ? done.status === "pointed"
          : done.status === "dispatched" &&
            speechToEventMs != null &&
            done.verification === (expected === "refresh" ? "unverified" : "title_changed")) &&
        (!gpt || id !== "visualHome" || done.route === "vision") &&
        (!gpt || id !== "labelHome" || done.route === "local_label"));
    const ok =
      checked &&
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
        ...(!timed && { receipt: turn.receipt }),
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
      if (timed) fs.rmSync(root, { recursive: true, force: true });
      app.exit(code);
    }
  });
