"use strict";
// First build the hidden settings for this fixture: npm --prefix app/manage-ui run build -- --mode companion-voice-test
// Restore the normal renderer afterwards with npm run build:manage.
// COMPANION_VOICE_SMOKE=1 ./node_modules/.bin/electron scripts/desktop-companion-electron-smoke.cjs
// Uses synthetic samples in a muted renderer, an isolated config and a loopback-only HTTP service.
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { PassThrough } = require("node:stream");
const microphone = {
  status: "denied",
  asked: 0,
  async ask(type) {
    assert.equal(type, "microphone");
    this.status = "granted";
    this.asked++;
    return true;
  },
};

const recordings = [];
const questions = ["这里是不是有点乱？", "现在呢？", "取消后不发送", "你搜一下这个功能并播报进度"];
const dictation = require("../app/desktop-companion-voice").createCompanionDictation("fixture", {
  async permission() {
    return { authorized: true };
  },
  run(binary, args, options, done) {
    assert.deepEqual(args, ["--companion-dictate", "zh-CN"]);
    const stdin = new PassThrough();
    const chunks = [];
    stdin.on("data", (chunk) => chunks.push(chunk));
    stdin.once("end", () => {
      const samples = Buffer.concat(chunks);
      assert.ok(samples.length > 24000 && samples.length % 960 === 0);
      assert.ok(samples.some((byte) => byte !== 0));
      recordings.push(samples.length);
      const transcript = questions[recordings.length - 1] || "取消后不发送";
      setTimeout(
        () => done(null, JSON.stringify({ transcript })),
        recordings.length === 3 ? 900 : 0,
      );
    });
    return { stdin };
  },
});

const keys = new Map();
const safeStorage = {
  async encryptStringAsync(input) {
    const key = randomBytes(32);
    keys.set(key.toString("hex"), input);
    return key;
  },
  async decryptStringAsync(key) {
    return { result: keys.get(key.toString("hex")) };
  },
};

function sample() {
  const buffer = Buffer.alloc(44 + 24000 * 2 * 3);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(24000, 24);
  buffer.writeUInt32LE(48000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  return buffer;
}

async function run({
  view,
  main,
  configStore,
  history,
  power,
  captures,
  evalUI,
  shot,
  focusComposer,
  submit,
  until,
  visible,
  click,
  delay,
  controller,
  proxyUrl,
  attachment,
  finishSearch,
}) {
  const apiKey = "fixture-" + randomBytes(16).toString("hex");
  const spoken = [];
  const firstPlayback = Promise.withResolvers();
  let shortAudio = false;
  let interrupt;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      if (req.headers.authorization !== "Bearer " + apiKey)
        return res.writeHead(401).end("must not appear");
      const parts = [];
      for await (const data of req) parts.push(data);
      const body = Buffer.concat(parts);
      assert.equal(req.url, "/v1/chat/completions");
      const data = JSON.parse(body);
      const preview = data.messages[0].content === "你好，我是你的陪伴助理。现在可以和我说话了。";
      assert.deepEqual(
        Object.keys(data).sort(),
        preview ? ["audio", "messages", "model"] : ["audio", "messages", "model", "stream"],
      );
      assert.equal(data.model, "mimo-v2.5-tts");
      assert.deepEqual(data.audio, { format: preview ? "wav" : "pcm16", voice: "mimo_default" });
      assert.equal(data.messages.length, 1);
      assert.equal(data.messages[0].role, "assistant");
      assert.equal(typeof data.messages[0].content, "string");
      spoken.push(data.messages[0].content);
      if (!preview) {
        assert.equal(data.stream, true);
        res.setHeader("Content-Type", "text/event-stream");
        const send = (data) =>
          res.write(
            "data: " +
              JSON.stringify({
                choices: [{ delta: { audio: { data: data.toString("base64") } } }],
              }) +
              "\n\n",
          );
        const audio = sample().subarray(44, shortAudio ? 44 + 72000 : undefined);
        send(audio.subarray(0, 24000));
        // The first audio has to start playing while the server is still generating.
        if (spoken.length === 2) await firstPlayback.promise;
        if (spoken.at(-1) === interrupt) {
          interrupt = undefined;
          return res.end(); // lost the stream in the middle of a passage
        }
        send(audio.subarray(24000));
        return res.end("data: [DONE]\n\n");
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { audio: { data: sample().toString("base64") } } }],
        }),
      );
    } catch (e) {
      console.error(e);
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/v1";
  const phase = (value) => "!!document.querySelector('[data-voice=" + value + "]')";
  const mic = "button[aria-label=开启语音对话]";
  const mute = "button[aria-label=关闭语音对话]";
  const secondaryVoiceAction = async (label) => {
    await evalUI(
      view,
      `(() => {
      const control = document.querySelector('[data-voice-control]');
      const { left, top } = control.getBoundingClientRect();
      control.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
        button: 2, clientX: left + 8, clientY: top + 8 }));
    })()`,
    );
    await until(
      view,
      "document.querySelector('[role=menuitem]')?.innerText === " + JSON.stringify(label),
    );
    await click(view, "[role=menuitem]");
  };
  const toggle = "#companion-voice [role=switch]";
  const speechToggle = async (on) => {
    await click(main, toggle);
    await until(
      main,
      "document.querySelector('#companion-voice [role=switch]')?.ariaChecked === '" + on + "'",
    );
    assert.equal(configStore.readCompanionVoice().enabled, on);
  };
  const resaveProfile = async () => {
    await click(main, "#companion-voice button.btn-secondary");
    await click(main, "#companion-voice [type=submit]");
    await until(main, "!document.querySelector('#companion-voice form')");
    assert.equal(configStore.readCompanionVoice().enabled, true);
  };
  const fill = (name, value) =>
    evalUI(
      main,
      `(() => {
    const input = document.querySelector('[name=companion-${name}]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", {bubbles:true}));
  })()`,
    );
  const talk = () => evalUI(view, "window.testUtterance()");
  try {
    assert.equal(await evalUI(view, "!!document.querySelector('" + mic + "')"), false);
    await click(main, "#companion-voice button");
    await until(main, "!!document.querySelector('[name=companion-url]')");
    assert.equal(
      await evalUI(main, "document.querySelector('[name=companion-url]').value"),
      "https://api.xiaomimimo.com/v1",
    );
    assert.equal(
      await evalUI(main, "document.querySelector('[name=companion-speechModel]').value"),
      "mimo-v2.5-tts",
    );
    await shot(main, "voice-setup", ".settings-workspace-frame");
    await fill("url", url);
    await fill("apiKey", "rejected");
    await click(main, "#companion-voice form button.btn-secondary[title]");
    await until(main, visible("语音服务拒绝访问"));
    assert.equal(await evalUI(main, visible("must not appear")), false);
    assert.equal(configStore.readCompanionVoice(), undefined);
    await fill("apiKey", apiKey);
    await click(main, "#companion-voice form button.btn-secondary[title]");
    await until(main, "document.querySelector('#companion-voice audio')?.readyState >= 2");
    assert.equal(captures(), 0);
    assert.equal(recordings.length, 0);
    assert.equal(spoken.length, 1);
    assert.equal(microphone.asked, 0);
    await shot(main, "voice-preview", ".settings-workspace-frame");
    await click(main, "#companion-voice [type=submit]");
    await until(
      main,
      "document.querySelector('#companion-voice [role=switch]')?.ariaChecked === 'true' && !document.querySelector('#companion-voice form')",
    );
    await shot(main, "voice-saved", ".settings-workspace-frame");
    assert.ok(!fs.readFileSync(configStore.path, "utf8").includes(apiKey));
    assert.ok(!JSON.stringify(configStore.read()).includes("sealed"));
    const settings = await evalUI(main, "window.openclawDesktop.desktopCompanion.request('get')");
    assert.deepEqual(Object.keys(settings.result.voice).sort(), [
      "enabled",
      "speechModel",
      "url",
      "voice",
    ]);
    assert.equal(settings.result.voice.enabled, true);
    assert.equal(settings.result.voice.url, url);
    assert.equal(
      await evalUI(view, "window.companionPanel.request('voiceSave', {}).then(r => r.error)"),
      "DENIED",
    );
    // Feed a deterministic voiced segment and silence through Chromium's real
    // MediaStream, AudioWorklet, audio decoder and playback graph.
    await evalUI(
      view,
      `navigator.mediaDevices.getUserMedia = async ({video, audio}) => {
      if (video !== false || !audio) throw new Error("unexpected media");
      const ctx = new AudioContext();
      const dest = ctx.createMediaStreamDestination();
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
    // Saving and enabling arms a visible panel immediately, without a mic click.
    await until(view, visible("无法使用麦克风"));
    assert.equal(await evalUI(view, "!!window.testTrack"), false);
    assert.equal(captures(), 0);
    await shot(view, "voice-denied");
    assert.equal(view.getSize()[1], 158);
    assert.equal(
      await evalUI(
        view,
        `(() => {
      const mic = document.querySelector('[data-voice-control]'), send = document.querySelector('.chat-send');
      const row = mic.getBoundingClientRect(), alert = document.querySelector('[role=alert]').getBoundingClientRect();
      return row.y === send.getBoundingClientRect().y && alert.bottom < row.y && row.bottom < innerHeight;
    })()`,
      ),
      true,
    );
    microphone.status = "not-determined";
    await speechToggle(false);
    await until(view, "!document.querySelector('[data-voice]')");
    await click(view, "button[aria-label=收起]");
    await speechToggle(true);
    await until(view, phase("listening"));
    assert.equal(await evalUI(view, "document.querySelector('textarea')?.value"), "");
    assert.equal(await evalUI(view, "document.querySelector('textarea').readOnly"), false);
    assert.equal(microphone.asked, 1);
    await shot(view, "voice-listening");
    await delay(650);
    assert.equal(recordings.length, 0);
    assert.equal(captures(), 0);
    await talk();
    await until(view, phase("speaking"));
    await until(view, phase("playing"));
    firstPlayback.resolve();
    assert.equal(captures(), 1);
    assert.equal(spoken.length, 2);
    const records = await history();
    assert.equal(records.at(-2).text, questions[0]);
    assert.ok(records.at(-2).screenshotId);
    assert.equal(
      await evalUI(
        view,
        "document.querySelectorAll('[role=log] .is-user img, [aria-label=查看截图]').length",
      ),
      0,
    );
    assert.equal(records.at(-1).text, spoken[1]);
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    await shot(view, "voice-reply");
    const beforeCut = await evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
    assert.ok(beforeCut.playbackId);
    await focusComposer(view);
    await evalUI(view, "document.querySelector('textarea').focus()");
    await evalUI(
      view,
      `(() => {
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '还有什么可以调整的？');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
    );
    await until(view, "document.querySelector('textarea')?.value === '还有什么可以调整的？'");
    await talk();
    await until(view, phase("speaking"));
    const afterCut = await evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
    assert.equal(afterCut.listenId, beforeCut.listenId);
    assert.equal(afterCut.playbackId, undefined);
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    console.log("PASS MiMo barge-in stops the old stream and keeps the same mic");
    await until(view, phase("playing"));
    assert.equal(captures(), 2);
    assert.equal(spoken.length, 3);
    assert.equal((await history()).at(-2).text, questions[1]);
    assert.equal(
      await evalUI(
        view,
        "document.querySelectorAll('[role=log] .is-user img, [aria-label=查看截图]').length",
      ),
      0,
    );
    await shot(view, "voice-follow-up");
    await click(view, mute);
    await until(view, phase("muted"));
    await until(view, "document.querySelector('textarea')?.value === '还有什么可以调整的？'");
    assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
    await shot(view, "voice-ready");
    await resaveProfile();
    assert.equal(
      await evalUI(view, "window.companionPanel.request('get').then(v => !v.result.listenId)"),
      true,
    );
    await until(
      view,
      "window.companionPanel.request('get').then(reply => reply.result.voiceActive === false)",
    );
    await focusComposer(view);
    await click(view, mic);
    await until(view, phase("listening"));
    await talk();
    await until(view, phase("transcribing"));
    await delay(150);
    await click(view, mute);
    await until(view, "window.testTrack.readyState === 'ended'");
    await delay(1000);
    assert.equal(recordings.length, 3);
    assert.equal(captures(), 2);
    assert.equal(spoken.length, 3);
    assert.equal((await history()).length, 4);
    // Read-only playback works with no microphone permission, no new screenshot,
    // no new question and no extra use of speech recognition.
    microphone.status = "denied";
    await focusComposer(view);
    await secondaryVoiceAction("朗读最近回复");
    await until(view, phase("playing"));
    assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
    assert.equal(spoken[3], spoken[2]);
    assert.equal(captures(), 2);
    assert.equal(recordings.length, 3);
    await click(view, "[data-voice=playing] button");
    await until(view, phase("muted"));
    await evalUI(
      view,
      `(() => {
      const field = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    })()`,
    );
    await submit(view, "我打字问一个问题");
    await until(view, visible("我打字问一个问题"));
    await until(view, "!document.querySelector('textarea').readOnly");
    assert.equal((await history()).at(-2).text, "我打字问一个问题");
    assert.equal(spoken.length, 4);
    assert.equal(await evalUI(view, phase("muted")), true);
    await shot(view, "voice-typed");
    await secondaryVoiceAction("朗读最近回复");
    await until(view, phase("playing"));
    assert.equal((await history()).at(-1).text, spoken[4]);
    assert.equal(spoken.length, 5);
    assert.equal(recordings.length, 3);
    assert.equal(captures(), 3);
    assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
    await until(view, phase("muted"));
    microphone.status = "granted";
    await focusComposer(view);
    await click(view, mic);
    await until(view, phase("listening"));
    await submit(view, "还有哪些地方可以调整？");
    await until(view, phase("playing"));
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    assert.equal(spoken.length, 6);
    assert.equal(captures(), 4);
    // Silence on an armed microphone must not become a new question.
    await until(view, phase("listening"));
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    assert.equal(recordings.length, 3);
    await click(view, "button[aria-label=收起]");
    await until(view, "window.testTrack.readyState === 'ended'");
    await resaveProfile();
    assert.equal(
      await evalUI(
        view,
        "window.companionPanel.request('get').then(v => v.result.compact && !v.result.motion)",
      ),
      true,
    );
    await click(view, "button[aria-label=展开]");
    await until(view, phase("listening"));
    assert.equal(spoken.length, 6);
    await speechToggle(false);
    await until(
      view,
      "window.testTrack.readyState === 'ended' && !document.querySelector('[data-voice]')",
    );
    await submit(view, "关闭语音后只用文字");
    await until(view, visible("关闭语音后只用文字"));
    await until(
      view,
      "!document.querySelector('textarea').readOnly && window.testTrack.readyState === 'ended'",
    );
    assert.equal(spoken.length, 6);
    assert.equal(captures(), 5);
    await speechToggle(true);
    await until(view, phase("listening"));
    power.emit("lock-screen");
    await until(view, "window.testTrack.readyState === 'ended'");
    await until(view, "!!document.querySelector('button[aria-label=继续陪伴]')");
    await click(view, "button[aria-label=继续陪伴]");
    await until(view, phase("listening"));
    assert.equal(spoken.length, 6);
    // Manual images use the Chat socket. Only a live reply in this session is spoken.
    const panel = await evalUI(view, "window.companionPanel.request('get').then(v => v.result)");
    const idempotencyKey = require("node:crypto").randomUUID();
    assert.equal(
      controller.observeChatSend(panel.backendId, "different-session", idempotencyKey),
      undefined,
    );
    assert.equal(
      controller.observeChatSend("other-backend", panel.sessionKey, idempotencyKey),
      undefined,
    );
    const socket = new (require("ws").WebSocket)(proxyUrl);
    try {
      await once(socket, "open");
      const request = (id, method, params) =>
        socket.send(JSON.stringify({ type: "req", id, method, params }));
      socket.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === "res" && msg.id === "hello" && msg.ok) {
          request("send", "chat.send", {
            sessionKey: panel.sessionKey,
            idempotencyKey,
            message: "这张图现在呢？请播报进度",
            attachments: [{ nativeRef: attachment(records.at(-2).screenshotId) }],
          });
        }
      });
      shortAudio = true;
      request("hello", "connect", {});
      await until(view, phase("playing"));
      assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
      assert.equal(captures(), 5);
      assert.equal(
        controller.observeChatSend(panel.backendId, panel.sessionKey, idempotencyKey),
        undefined,
      );
      await until(view, phase("listening"));
      assert.deepEqual(spoken.slice(6), ["我看一下这张图。", (await history()).at(-1).text]);
      await shot(view, "voice-conversation");
    } finally {
      socket.close();
    }
    // Only preview text is played during a settings test. It cannot become
    // the next question, even when the panel is already listening.
    await click(main, "#companion-voice button.btn-secondary");
    await click(main, "#companion-voice form button.btn-secondary[title]");
    await until(view, visible("试听中") + " && window.testTrack.enabled === false");
    await talk();
    await until(view, "window.testTrack.enabled === true && !" + visible("试听中"));
    assert.equal(recordings.length, 3);
    assert.equal(captures(), 5);
    assert.equal(spoken.length, 9);
    await click(main, "#companion-voice form button.btn-secondary:not([title])");
    // Interrupt a second passage. Only that passage can be retried, without
    // going through a new Agent turn, screenshot or dictation.
    const first = "请先检查页面上的主按钮，然后把其他操作移到下方。";
    const tail = "次要的操作可以用描边，".repeat(6) + "这样便于区分。";
    interrupt = tail;
    controller.observeChatSend(panel.backendId, panel.sessionKey, "interrupted-reading").finish({
      role: "assistant",
      content: [{ type: "text", text: first + tail }],
    });
    await until(view, phase("playing"));
    await until(view, visible("继续朗读"));
    assert.deepEqual(spoken.slice(9), [first, tail]);
    await focusComposer(view);
    await shot(view, "voice-retry");
    await focusComposer(view);
    await click(view, "div[role=alert] button");
    await until(view, phase("playing"));
    await until(view, phase("listening"));
    assert.deepEqual(spoken.slice(9), [first, tail, tail]);
    assert.equal(await evalUI(view, visible("继续朗读")), false);
    assert.equal(recordings.length, 3);
    assert.equal(captures(), 5);
    // Require speech while the actual Service is still running. Do not
    // release the final reply until the first tool title has been requested.
    const expected = [
      "我查一下 OpenAI 公开的实现细节，重点看实时感知、电脑操作和安全控制。",
      "查找公开资料",
      "阅读接口说明",
    ];
    const before = spoken.length;
    await talk();
    await until(view, phase("playing"));
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    assert.equal(
      await evalUI(view, "window.companionPanel.request('get').then(v => !!v.result.question)"),
      true,
    );
    await shot(view, "voice-progress");
    for (let i = 0; i < 55 && spoken.length < before + 3; i++) await delay(100);
    assert.deepEqual(spoken.slice(before), expected);
    finishSearch();
    await until(view, visible("查到了"));
    await shot(view, "voice-progress-final");
    await until(view, phase("listening"));
    assert.deepEqual(spoken.slice(before), [...expected, "查到了示例页面。"]);
    assert.equal(recordings.length, 4);
    assert.equal(captures(), 6);
    console.log(
      "PASS live commentary, ordered tool titles before final, no duplicated audio, manual attachment and voice input",
    );
    // A manual stop silences the rest of this turn without cancelling the
    // task or causing the next visible Agent message to restart speech.
    const stopped = controller.observeChatSend(panel.backendId, panel.sessionKey, "stop-progress");
    const title = (id) => ({
      event: "session.tool",
      payload: {
        data: {
          toolCallId: id,
          phase: "start",
          args: { activityTitle: "查找操作说明" },
        },
      },
    });
    const count = spoken.length;
    stopped.progress(title("start"));
    await until(view, phase("playing"));
    await secondaryVoiceAction("停止朗读");
    await until(
      view,
      "window.companionPanel.request('get').then(v => !v.result.playbackId && v.result.awaitingReply)",
    );
    stopped.progress(title("later"));
    stopped.finish({ role: "assistant", content: [{ type: "text", text: "不再朗读" }] });
    await until(view, phase("listening"));
    await delay(200);
    assert.deepEqual(spoken.slice(count), ["查找操作说明"]);
    // A new companion with a saved opt-in expands and listens on its own.
    const enabled = "#settings-companion > div:first-child [role=switch]";
    const key = await evalUI(
      view,
      "window.companionPanel.request('get').then(v => v.result.sessionKey)",
    );
    await click(main, enabled);
    assert.ok(view.isDestroyed());
    await click(main, enabled);
    await until(
      main,
      "document.querySelector('#settings-companion [role=switch]')?.ariaChecked === 'true'",
    );
    view = require("electron")
      .BrowserWindow.getAllWindows()
      .find((win) => win !== main);
    await until(view, phase("listening"));
    assert.equal(
      await evalUI(view, "window.companionPanel.request('get').then(v => v.result.sessionKey)"),
      key,
    );
    await shot(view, "voice-start");
    assert.equal(spoken.length, count + 1, "opening an existing companion does not replay history");
    await click(main, "#companion-voice button.btn-secondary");
    await click(main, "#companion-voice form button:not([aria-haspopup])");
    await click(main, "#companion-voice form button:not([aria-haspopup])");
    await until(main, "!document.querySelector('#companion-voice form')");
    assert.equal(configStore.readCompanionVoice(), undefined);
    await until(
      view,
      "!document.querySelector('[data-voice]') && window.companionPanel.request('get').then(v => !v.result.voiceActive)",
    );
    assert.equal(captures(), 6);
    console.log(
      "PASS voice auto-start, settings toggle, MiMo TTS, local dictation, permission denial, silence, two hands-free turns, draft, mute, typed chat without auto-read when off, explicit replay, no feedback, collapse, lock and key removal",
    );
  } finally {
    finishSearch();
    firstPlayback.resolve();
    server.closeAllConnections();
    server.close();
  }
}

module.exports = { safeStorage, microphone, dictation, run };
