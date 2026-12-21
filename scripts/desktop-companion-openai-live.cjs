"use strict";
// Billable, opt-in check. COMPANION_OPENAI_LIVE=both ./node_modules/.bin/electron scripts/desktop-companion-openai-live.cjs
// Set COMPANION_OPENAI_FOLLOWUP=1 to ask about a synthetic earlier conversation instead.
// Set COMPANION_OPENAI_CONTINUOUS=1 to change cards during speech on one connection.
// No microphone, user windows, saved style, real memory/history, tool execution or config writes.
const { app, BrowserWindow, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const WebSocket = require("ws");
const { createConfigStore } = require("../app/core/config-store");
const { createCompanionVoice } = require("../app/desktop-companion-voice");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { createOpenAISession } = require("../app/desktop-companion-openai");
const { previewRealtime } = require("../app/desktop-companion-preview");
const { openAILive } = require("../app/desktop-companion-providers");
const { spokenSample } = require("./fixtures/companion-speech.cjs");

const mode = process.env.COMPANION_OPENAI_LIVE;
if (!["both", "realtime", "live", "mandarin"].includes(mode))
  throw new Error("Select both, realtime, live or mandarin.");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-openai-check-"));
app.setPath("userData", root);
app.setPath("sessionData", root);
app.setName(require("../package.json").productName);
app.on("window-all-closed", () => {});
const screenText = "测试卡片　水果名称：蓝莓";
const continuous = process.env.COMPANION_OPENAI_CONTINUOUS === "1";
const followup = !continuous && process.env.COMPANION_OPENAI_FOLLOWUP === "1";
const sample = followup
  ? {
      text: "上轮我提到的城市是哪里？请只说城市名。",
      ask: /城市/,
      reply: /厦门/,
      context: {
        name: "小晴",
        identity: "A test travel assistant.",
        history: [
          { role: "user", text: "我计划周末去厦门。" },
          { role: "assistant", text: "听起来不错。" },
        ],
      },
    }
  : { text: "屏幕上的水果叫什么名字？请只说水果名。", ask: /水果/, reply: /蓝莓/ };
async function card(label = screenText) {
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 640,
    height: 240,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadURL(
      "data:text/html;charset=utf-8," +
        encodeURIComponent(
          '<meta charset="utf-8"><body style="background:white;font:bold 56px system-ui;text-align:center;line-height:220px">' +
            label,
        ),
    );
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw new Error();
    return { data: image.toJPEG(90).toString("base64") };
  } finally {
    win.destroy();
  }
}

// Report only status fields. Error strings and request data can contain credentials.
const code = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_.]{1,72}$/.test(value) ? value : undefined;
function check(profile, pcm, frame, stream, replacement) {
  const live = profile.model === openAILive;
  const stats = {
    model: profile.model,
    voice: profile.voice,
    scenario: replacement ? "changed" : stream ? "continuous" : followup ? "followup" : "screen",
  };
  const abort = new AbortController();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const silence = Buffer.alloc(1920); // 40 ms at 24 kHz mono PCM16
  let offset = 0,
    ticker,
    total = 0,
    firstSound,
    lastSpeech,
    startAudio,
    refresh;
  function audible(data) {
    for (let i = 0; i + 1 < data.length; i += 2)
      if (Math.abs(data.readInt16LE(i)) > 100) return true;
    return false;
  }
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => finish("TEST_TIMEOUT"), 30000);
    let drain;
    function finish(error, question = "", answer = "") {
      clearTimeout(deadline);
      clearTimeout(ticker);
      clearInterval(refresh);
      abort.abort();
      Promise.resolve(drain).then(() => {
        stats.error = code(error);
        stats.recognized = sample.ask.test(question);
        stats.correct = replacement
          ? /西瓜/.test(answer) && !/蓝莓/.test(answer)
          : sample.reply.test(answer);
        if (stream) {
          stats.connections = stream.count;
          stats.frames = stream.frames;
          stats.modelMatch = stream.modelMatch;
          stats.deleted = stream.deleted;
          if (stream.rtp) Object.assign(stats, stream.rtp);
          stats.matchedFruit = answer.match(/西瓜|蓝莓|香蕉|葡萄/g)?.slice(0, 3);
          if (stream.apiError) stats.apiError = stream.apiError;
        }
        stats.audioMs = Math.round(total / 48);
        if (firstSound != null && lastSpeech != null) stats.firstAudioMs = firstSound - lastSpeech;
        stats.passed =
          !error &&
          !stats.delegated &&
          stats.readyMs != null &&
          stats.recognized &&
          stats.correct &&
          firstSound != null &&
          stats.audioMs > 100 &&
          stats.modelMatch === true &&
          (!stream ||
            (stats.connections === 1 &&
              stats.frames >= (replacement ? 2 : 1) &&
              (!live || (stats.framesEncoded > 0 && stats.bytesSent > 0))));
        resolve(stats);
      }, reject);
    }
    function pump() {
      if (abort.signal.aborted) return;
      const chunk = offset < pcm.length ? pcm.subarray(offset, offset + silence.length) : silence;
      if (audible(chunk)) lastSpeech = elapsed();
      const last = offset < pcm.length && offset + chunk.length >= pcm.length;
      if (!turn.push(chunk, last)) return;
      if (!stream && !offset) turn.screen(frame);
      if (replacement && offset === silence.length * 16) {
        frame = replacement;
        void turn.screen(frame);
      }
      offset += chunk.length;
      if (live || !last)
        ticker = setTimeout(pump, Math.max(0, startAudio + offset / 48 - elapsed()));
    }
    function track(ws) {
      if (stream) {
        stream.count++;
        ws.on("video-sent", () => {
          stream.frames++;
        });
        ws.on("video-stats", ({ framesEncoded, bytesSent }) => {
          stream.rtp = { framesEncoded, bytesSent };
        });
        ws.on("message", (bytes) => {
          const event = JSON.parse(bytes.toString());
          if (event.type === "conversation.item.deleted") stream.deleted++;
          if (event.error) stream.apiError = code(event.error.code);
          if (event.session?.model)
            stream.modelMatch =
              event.session.model === profile.model ||
              event.session.model.startsWith(profile.model + "-");
        });
      }
      ws.on("error", (e) => {
        stats.network = code(e.code);
      });
      ws.on("message", (bytes) => {
        let event;
        try {
          event = JSON.parse(bytes.toString());
        } catch {
          return;
        }
        if (event.error) {
          stats.apiError = code(event.error.code);
          stats.param = code(event.error.param);
        }
        if (event.session?.model) {
          const id = event.session.model;
          stats.modelMatch = id === profile.model || id.startsWith(profile.model + "-");
        }
      });
      return ws;
    }
    const turn = createRealtimeTurn({
      profile: { ...profile, agentContext: followup, continuousScreen: !!stream },
      agentContext: sample.context,
      session: stream?.session,
      onFrame(view) {
        if (stream && !live && view && view.data !== stream.last) {
          stream.last = view.data;
          stream.frames++;
        }
      },
      microphone: true,
      signal: abort.signal,
      onCaption() {},
      onFinish: finish,
      delegate: async () => {
        stats.delegated = true;
        return "Unavailable";
      },
      socketFactory(url, options) {
        if (new URL(url).origin !== "wss://api.openai.com" || options.followRedirects !== false)
          throw new Error();
        if (stream && live) throw new Error();
        return track(new WebSocket(url, options));
      },
      rtcFactory: (options) =>
        track(require("../app/desktop-companion-live-rtc").createLiveRTC(options)),
      onDiagnostic(stage, status, info) {
        stats.stage = stage;
        stats.statusCode = info.protocolCode;
      },
      onReady() {
        stats.readyMs = elapsed();
        const start = () => {
          startAudio = elapsed();
          pump();
        };
        if (!stream) {
          ticker = setTimeout(start, 0);
          return;
        }
        ticker = setTimeout(async () => {
          for (const image of !replacement && !live ? [...stream.warmup, frame] : [frame]) {
            if (abort.signal.aborted) return;
            await turn.screen(image);
          }
          if (!abort.signal.aborted) {
            refresh = setInterval(() => {
              void turn.screen(frame);
            }, 1050);
            ticker = setTimeout(start, replacement ? 100 : 1300);
          }
        }, 0);
      },
      onPlayable() {
        drain = (async () => {
          for (;;) {
            const { audio, more } = await turn.next();
            total += audio.length;
            if (firstSound == null && audible(Buffer.from(audio))) firstSound = elapsed();
            if (!more) break;
          }
        })();
      },
    });
  });
}

async function checkChanges(profile, input) {
  const stream = { session: createOpenAISession(profile.model), count: 0, frames: 0, deleted: 0 };
  try {
    const first = await card("水果：蓝莓"),
      second = await card("水果：西瓜");
    // Exercise evicting old image items on Realtime without additional speech.
    if (profile.model !== openAILive)
      stream.warmup = [await card("水果：香蕉"), await card("水果：葡萄")];
    const result = await check(profile, input, first, stream);
    console.log(JSON.stringify(result));
    if (!result.passed) return false;
    const changed = await check(profile, input, first, stream, second);
    console.log(JSON.stringify(changed));
    return changed.passed && (profile.model === openAILive || stream.deleted > 0);
  } finally {
    stream.session.close();
  }
}

async function auditions(saved) {
  let failed = false;
  for (const voice of ["bailin", "tanyang"]) {
    try {
      const profile = await saved.previewProfile({ model: openAILive, voice });
      const data = await previewRealtime({ profile, signal: AbortSignal.timeout(30000) });
      if (data.length < 48044 || !data.subarray(44).some((byte) => byte !== 0)) throw new Error();
      const dir = process.env.COMPANION_PREVIEW_DIR;
      if (dir) fs.writeFileSync(path.join(dir, voice + ".wav"), data, { flag: "wx", mode: 0o600 });
      console.log(
        JSON.stringify({
          model: profile.model,
          voice,
          audioMs: Math.round((data.length - 44) / 48),
          passed: true,
        }),
      );
    } catch (e) {
      console.log(JSON.stringify({ model: openAILive, voice, error: code(e.code) || "fixture" }));
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

async function main() {
  const configStore = createConfigStore(
    path.join(app.getPath("appData"), "Shoggoth", "config.json"),
  );
  const saved = createCompanionVoice({ configStore, safeStorage });
  if (mode === "mandarin") return auditions(saved);
  const pcm = await spokenSample(root, sample.text, 24000);
  const input = Buffer.concat([pcm, Buffer.alloc(24000)]);
  let failed = false;
  for (const [choice, model] of [
    ["realtime", "gpt-realtime-2.1"],
    ["live", openAILive],
  ]) {
    if (mode !== "both" && choice !== mode) continue;
    try {
      const preset = saved.realtimeModels().find((item) => item.model === model)?.saved;
      if (!preset) throw Object.assign(new Error(), { code: "VOICE_KEY" });
      const profile = await saved.previewProfile({ model, voice: preset.voice });
      if (continuous) {
        if (!(await checkChanges(profile, input))) failed = true;
        continue;
      }
      const result = await check(profile, input, choice === "live" ? { screenText } : await card());
      console.log(JSON.stringify(result));
      if (!result.passed) failed = true;
    } catch (e) {
      console.log(JSON.stringify({ model, error: code(e.code) || "fixture" }));
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
app
  .whenReady()
  .then(main)
  .catch(() => {
    console.error("OpenAI test fixture failed");
    return 1;
  })
  .then((status) => {
    fs.rmSync(root, { recursive: true, force: true });
    app.exit(status);
  });
