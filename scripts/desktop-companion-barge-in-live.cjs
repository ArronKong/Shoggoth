"use strict";
// Opt-in only. COMPANION_BARGE_IN=gemini-live ./node_modules/.bin/electron scripts/desktop-companion-electron-smoke.cjs
// A real Gemini connection, an isolated account, three Mandarin samples and
// generated slides. Neither a physical mic nor the desktop is opened.
const assert = require("node:assert/strict");
const path = require("node:path");
const { app, safeStorage } = require("electron");
const WebSocket = require("ws");
const { createConfigStore } = require("../app/core/config-store");
const { createCompanionVoice } = require("../app/desktop-companion-voice");
const { connection } = require("../app/desktop-companion-providers");
const { readFile } = require("node:fs/promises");
const say = require("node:util").promisify(require("node:child_process").execFile);
const sandbox = require("./desktop-companion-direct-fixture.cjs");
if (process.env.COMPANION_BARGE_IN !== "gemini-live")
  throw new Error("Explicit test mode required");
const model = "gemini-4-live";
let profile;
const stats = { connections: 0, starts: 0, ends: 0, replies: 0, audio: 0, tools: 0 };
function socketFactory(url) {
  // The renderer only ever sees the synthetic fixture's settings. Use the
  // provider-bound saved credential here, inside the Electron main process.
  assert.ok(profile?.model === model && url === connection({ model, apiKey: "fixture" }).url);
  const target = connection(profile);
  const socket = new WebSocket(target.url, {
    headers: target.headers,
    followRedirects: false,
    perMessageDeflate: false,
    handshakeTimeout: 12000,
    maxPayload: 4 * 1024 * 1024,
  });
  stats.connections++;
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    const event = JSON.parse(data);
    if (event.setup) assert.equal(event.setup.model, "models/" + model);
    if (event.realtimeInput?.activityStart) stats.starts++;
    if (event.realtimeInput?.activityEnd) stats.ends++;
    send(data);
  };
  socket.on("message", (data) => {
    const event = JSON.parse(data);
    if (event.toolCall) stats.tools++;
    if (event.serverContent?.turnComplete) stats.replies++;
    if (event.serverContent?.modelTurn?.parts?.some((p) => p.inlineData)) stats.audio++;
  });
  return socket;
}
async function run({
  main,
  view,
  evalUI,
  until,
  click,
  delay,
  shot,
  focusComposer,
  power,
  history,
}) {
  profile = await createCompanionVoice({
    configStore: createConfigStore(path.join(app.getPath("appData"), "Shoggoth", "config.json")),
    safeStorage,
  }).loadRealtime();
  assert.equal(profile.model, model);
  const phrases = [
    "请从一数到五十，每个数字之间稍微停顿，不要省略。",
    "别数了，请重复我说的水果名称，蓝莓。只回答蓝莓。",
    "现在水果换成橘子，请只回答橘子。",
  ];
  const wav = [],
    file = path.join(app.getPath("userData"), "barge-in.wav");
  for (const text of phrases) {
    await say(
      "/usr/bin/say",
      ["-v", "Tingting", "--file-format=WAVE", "--data-format=LEI16@16000", "-o", file, text],
      { timeout: 15000 },
    );
    wav.push(await readFile(file, "base64"));
  }
  const saved = await evalUI(
    main,
    "window.openclawDesktop.desktopCompanion.request('realtimeSave'," +
      JSON.stringify({ model, voice: profile.voice, agentContext: false, apiKey: "fixture" }) +
      ")",
  );
  assert.ok(saved.result?.realtime?.enabled, saved.error);
  main.webContents.send("shoggoth:companion:changed");
  await until(main, "!!document.querySelector('#companion-direct')");
  await evalUI(
    main,
    "document.querySelector('#companion-direct').scrollIntoView({block:'center',behavior:'instant'})",
  );
  await click(main, "#companion-direct [role=switch]");
  await until(
    main,
    "document.querySelector('#companion-direct [role=switch]')?.ariaChecked === 'true'",
  );
  view.setBackgroundColor("#e9f0f4");
  await evalUI(
    view,
    `(async () => {
    const Native = AudioContext;
    const ctx = new Native({sampleRate:16000}), mic = ctx.createMediaStreamDestination();
    window.micTrack = mic.stream.getAudioTracks()[0];
    navigator.mediaDevices.getUserMedia = async () => mic.stream;
    const samples = await Promise.all(${JSON.stringify(wav)}.map(data =>
      ctx.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)));
    window.speak = async index => {
      await ctx.resume();
      const node = ctx.createBufferSource();
      node.buffer = samples[index];
      node.connect(mic);
      const onset = node.buffer.getChannelData(0).findIndex(v => Math.abs(v) > .025);
      node.start();
      return performance.now() + Math.max(0,onset) / 16;
    };
    window.played = [];
    window.AudioContext = class extends Native {
      constructor(options) {
        super(options);
        if (this.sampleRate === 24000) {
          const ticket = {chunks:0};
          window.played.push(ticket);
          const make = this.createBufferSource.bind(this);
          this.createBufferSource = () => {
            const node = make(), start = node.start.bind(node);
            node.start = at => {
              ticket.first ??= performance.now() + 1000 * (at - this.currentTime);
              ticket.chunks++;
              return start(at);
            };
            return node;
          };
          const close = this.close.bind(this);
          this.close = () => { ticket.closed = performance.now(); return close(); };
        }
      }
    };
    return true;
  })()`,
  );
  const state = () => evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
  const wait = async (step, pred, timeout = 22000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const s = await state();
      if (s.error) throw new Error(step + " failed " + s.error);
      if (pred(s)) return s;
      await delay(45);
    }
    throw new Error(
      step + " timed out " + JSON.stringify({ stats, caption: (await state()).caption }),
    );
  };
  await focusComposer(view);
  await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
  await until(
    view,
    "window.micTrack?.enabled && !!document.querySelector('[data-voice=listening]')",
  );
  await evalUI(view, "window.speak(0)");
  const first = await wait("first answer", (s) => s.playbackId && s.caption?.answer);
  await until(view, "window.played[0]?.first < performance.now()");
  await shot(view, "gemini-speaking");
  const completedBefore = stats.replies;
  const start = await evalUI(view, "window.speak(1)");
  const cut = await wait(
    "cut-in",
    (s) => s.speechTurnId !== first.speechTurnId && !s.playbackId,
    3000,
  );
  const ticket = await evalUI(view, "window.played[0]");
  const latency = Math.round(ticket.closed - start);
  assert.ok(
    ticket.first < start && latency > 0 && latency < 1500,
    JSON.stringify({ ticket, start }),
  );
  assert.equal(cut.listenId, first.listenId);
  assert.ok(cut.caption?.interrupted || !completedBefore);
  console.log(
    JSON.stringify({
      oldPlaybackClosedMs: latency,
      completedBefore,
      scheduledChunks: ticket.chunks,
    }),
  );
  await shot(view, "gemini-cut-in");
  const second = await wait(
    "replacement",
    (s) => s.caption?.id !== first.caption.id && s.playbackId && /蓝莓/.test(s.caption?.answer),
  );
  assert.equal(second.listenId, first.listenId);
  assert.doesNotMatch(second.caption.answer, /[四五六七八九十]|[4-9]/);
  await wait("ready again", (s) => s.speechTurnId !== second.speechTurnId && !s.playbackId);
  await shot(view, "gemini-replacement");
  await evalUI(view, "window.speak(2)");
  const third = await wait("follow-up", (s) => s.playbackId && /橘子|桔子/.test(s.caption?.answer));
  assert.equal(third.listenId, first.listenId);
  await wait("drained", (s) => !s.playbackId && s.speechTurnId !== third.speechTurnId);
  await shot(view, "gemini-continued");
  assert.equal(stats.tools, 0);
  assert.equal(stats.ends, 3);
  assert.equal(await evalUI(view, "window.played.length"), 3);
  assert.equal(await evalUI(view, "window.played[0].chunks"), ticket.chunks);
  const rows = await history();
  assert.equal(rows.filter((r) => r.role === "assistant" && /蓝莓/.test(r.text)).length, 1);
  assert.equal(rows.filter((r) => r.role === "assistant" && /橘子|桔子/.test(r.text)).length, 1);
  power.emit("lock-screen");
  await until(view, "window.micTrack.readyState === 'ended'");
  console.log(
    "PASS actual Gemini mic interruption, new speech, follow-up, no duplicate playback or history, lock",
    JSON.stringify(stats),
  );
  console.log(
    JSON.stringify(
      [first, second, third].map((s) => [s.caption.question, s.caption.answer.slice(0, 60)]),
    ),
  );
  profile = null;
}
module.exports = {
  safeStorage: sandbox.safeStorage,
  microphone: { status: "granted" },
  socketFactory,
  run,
  serviceOptions: sandbox.serviceOptions,
  focus: sandbox.focus,
  windows: sandbox.windows,
};
