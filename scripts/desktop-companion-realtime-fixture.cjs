"use strict";
// COMPANION_REALTIME_SMOKE=1 ./node_modules/.bin/electron scripts/desktop-companion-electron-smoke.cjs
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { safeStorage } = require("./desktop-companion-voice-fixture.cjs");
const microphone = { status: "granted" };
const sessions = [],
  auditions = [],
  reports = [],
  sockets = [];
const heading = "夏日放映会";
let sensitive = false;
let holdReply = false,
  sendHeldReply;
let interruption;
const screenText = () =>
  sensitive ? "api_key=sk-proj-" + "x".repeat(120) : heading + "\n本周六 19:30";
const sample = Buffer.alloc(48000, 2).toString("base64");

function socketFactory(url) {
  const socket = new EventEmitter();
  const live = url.endsWith("/live/sessions");
  const google = url.includes("generativelanguage.googleapis.com");
  const qwen = url.includes(".maas.aliyuncs.com");
  const events = [];
  sockets.push({ socket, events });
  let preview = false;
  const emit = (type, event = {}) => socket.emit("message", JSON.stringify({ type, ...event }));
  const answer = (text) => {
    emit(live ? "session.output_transcript.delta" : "response.output_audio_transcript.delta", {
      delta: text,
    });
    emit(live ? "session.output_audio.delta" : "response.output_audio.delta", { delta: sample });
    if (!live) emit("response.done", { response: { status: "completed", output: [] } });
  };
  socket.readyState = 1;
  socket.terminate = socket.close = () => {
    socket.readyState = 3;
    socket.emit("close");
  };
  // Exercise both possible orderings between the OCR result and handshake.
  const open = sensitive === "after-open" ? queueMicrotask : setImmediate;
  open(() => {
    socket.emit("open");
    if (!live && !google) emit("session.created");
  });
  socket.send = (raw) => {
    const event = JSON.parse(raw);
    if (!events.length) {
      preview = JSON.stringify(event).includes("voice audition");
      const report = JSON.stringify(event).includes("completed background task");
      if (report) preview = true;
      (report ? reports : preview ? auditions : sessions).push(events);
    }
    events.push(event);
    if (event.setup) emit(undefined, { setupComplete: {} });
    if (event.realtimeInput?.activityEnd) {
      emit(undefined, {
        serverContent: {
          inputTranscription: { text: "你是谁？" },
          outputTranscription: { text: "我是 Shoggoth，你的桌面助理。" },
          modelTurn: {
            parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: sample } }],
          },
          turnComplete: true,
        },
      });
    }
    if (event.type === "session.start") emit("session.started");
    if (event.type === "session.update") emit("session.updated");
    if (
      preview &&
      live &&
      event.type === "session.input_audio.append" &&
      !events.some((e) => e !== event && e.audio)
    ) {
      answer(
        events[0].session.instructions.includes("English line")
          ? "I'm here. What would you like to do first today? We can take it one step at a time."
          : "我在呢。今天想先做什么？我们可以一件一件来。",
      );
    }
    if (event.type === "session.thinking.append") {
      if (events[0].session.instructions.includes("购票按钮就用深色吧")) {
        emit("session.input_transcript.delta", { delta: "刚才我们定了什么颜色？" });
        return answer("你选的是深色购票按钮。");
      }
      emit("session.input_transcript.delta", { delta: "这个活动什么时候开始？" });
      answer("夏日放映会本周六晚上七点半开始。");
    }
    const boundary =
      event.type === "input_audio_buffer.append" &&
      !preview &&
      Buffer.from(event.audio, "base64").length === (qwen ? 19200 : 14400) &&
      !Buffer.from(event.audio, "base64").some(Boolean);
    if (boundary && !qwen) return emit("input_audio_buffer.committed");
    if (event.type === "response.create" || (qwen && boundary)) {
      if (interruption && !preview) {
        const count = ++interruption.turn,
          output = qwen ? "response.audio" : "response.output_audio";
        emit("conversation.item.input_audio_transcription.completed", {
          transcript: count === 1 ? "慢慢数到十。" : "改说蓝莓。",
        });
        const reply = (text) => {
          emit(output + "_transcript.delta", { delta: text });
          emit(output + ".delta", { delta: sample });
        };
        if (count === 1) {
          interruption.late = () => reply("过期语音不得播放。");
          return reply("一，二，三，");
        }
        reply("蓝莓。");
        return emit("response.done", { response: { status: "completed", output: [] } });
      }
      if (qwen) {
        if (holdReply) {
          sendHeldReply = () => {
            emit("response.audio_transcript.delta", { delta: "已关闭语音，不应播放。" });
            emit("response.audio.delta", { delta: sample });
          };
          return;
        }
        emit("conversation.item.input_audio_transcription.completed", {
          transcript: "我们刚才在聊什么？",
        });
        emit("response.audio_transcript.delta", {
          delta:
            sessions.length === 6
              ? "你刚问的是放映会海报上的按钮。"
              : "刚刚在聊放映会海报的按钮设计。",
        });
        emit("response.audio.delta", { delta: sample });
        emit("response.done", { response: { status: "completed", output: [] } });
      } else if (preview) {
        answer("我在呢。今天想先做什么？我们可以一件一件来。");
      } else if (sessions.length === 2) {
        emit("conversation.item.input_audio_transcription.completed", {
          transcript: "这张海报用了什么颜色？",
        });
        answer("背景是深蓝色，标题和插画用了暖黄色。");
      } else if (!event.response) {
        emit("conversation.item.input_audio_transcription.completed", {
          transcript: "帮我分析一下这张海报。",
        });
        emit("response.done", {
          response: {
            status: "completed",
            output: [
              {
                type: "function_call",
                name: "ask_agent",
                call_id: "task1",
                arguments: '{"text":"never submit this"}',
              },
            ],
          },
        });
      } else answer("我在后台分析，你可以继续说。");
    }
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
  focusComposer,
  history,
  captures,
  visible,
  power,
  submit,
  backend,
}) {
  // capturePage has no AppKit material. Use the panel's opaque fallback
  // behind the renderer rather than capturing the user's actual desktop.
  view.setBackgroundColor("#e9f0f4");
  const phase = (name) => "!!document.querySelector('[data-voice=" + name + "]')";
  const activeModel = (name) =>
    "document.querySelector('[data-voice-control]')?.title.includes(" + JSON.stringify(name) + ")";
  const icon = async (mode) => {
    await until(view, "!!document.querySelector('[data-voice-control=" + mode + "]')");
    const layout = await evalUI(
      view,
      `(() => {
      const mic = document.querySelector('[data-voice-control]'), input = mic.closest('[data-voice]');
      const send = input.querySelector('.chat-send'), a = mic.getBoundingClientRect(), b = send.getBoundingClientRect();
      const hit = (x, element) => element.contains(document.elementFromPoint(x, a.top + a.height / 2));
      return [input.querySelectorAll('button').length, mic.nextElementSibling === send,
        Math.round(input.getBoundingClientRect().height), Math.round(a.y - b.y), Math.round(b.x - a.x),
        hit(a.right + 5, mic), hit(b.left - 5, send), input.scrollWidth <= input.clientWidth];
    })()`,
    );
    assert.deepEqual(layout, [2, true, 44, 0, 40, true, true, true]);
  };
  const model = (name) => '#companion-realtime [data-model="' + name + '"]';
  const screenSwitch = '#companion-realtime [role=switch][aria-label="连续看屏"]';
  const screenState = (enabled) =>
    "document.querySelector(" +
    JSON.stringify(screenSwitch) +
    ")?.ariaChecked === '" +
    enabled +
    "'";
  const savedScreen = async (id, enabled) => {
    await until(
      main,
      "!document.querySelector('#companion-realtime form') && document.querySelector(" +
        JSON.stringify(model(id)) +
        ")?.getAttribute('aria-pressed') === 'true' && " +
        screenState(enabled),
    );
    const state = await evalUI(
      main,
      "window.openclawDesktop.desktopCompanion.request('get').then(r=>r.result)",
    );
    assert.equal(state.realtime.model, id);
    assert.equal(!!state.realtime.continuousScreen, enabled);
    assert.ok(!state.direct?.enabled);
    assert.ok(!(await stateOfVoice()).sharingScreen);
  };
  const center = () =>
    evalUI(
      main,
      "document.querySelector('#companion-realtime').scrollIntoView({block:'center',behavior:'instant'})",
    );
  const voiceRows = () =>
    evalUI(
      view,
      "Array.from(document.querySelectorAll('[role=log] .chat-bubble'), e => e.innerText.trim())",
    );
  const select = async (label, value) => {
    await click(main, '#companion-realtime button[aria-label="' + label + '"]');
    await until(main, "!!document.querySelector('[role=option]')");
    if (value === "Tanyang · 普通话男声") await shot(main, "openai-voices", "#companion-realtime");
    await evalUI(
      main,
      "Array.from(document.querySelectorAll('[role=option]')).find(o=>o.innerText.trim()===" +
        JSON.stringify(value) +
        ").click()",
    );
    await until(
      main,
      "document.querySelector('#companion-realtime button[aria-label=" +
        label +
        "]').innerText.includes(" +
        JSON.stringify(value) +
        ")",
    );
  };
  const audition = async () => {
    const count = captures(),
      turns = sessions.length,
      before = (await history()).length;
    const get = () =>
      evalUI(
        main,
        "window.openclawDesktop.desktopCompanion.request('get').then(r=>r.result.realtime)",
      );
    const original = await get();
    await click(main, "#companion-realtime [data-audition]");
    // A cold macOS speech service can take up to ten seconds to produce the
    // input. Give it its own deadline before checking provider playback.
    for (
      let i = 0;
      i < 100 &&
      (await evalUI(
        main,
        "/取消试听|Cancel preview/.test(document.querySelector('[data-audition]')?.innerText)",
      ));
      i++
    )
      await delay(120);
    await until(main, "document.querySelector('#companion-realtime audio')?.currentTime > 0");
    assert.equal(captures(), count);
    assert.equal(sessions.length, turns);
    assert.equal((await history()).length, before);
    assert.deepEqual(await get(), original);
    assert.doesNotMatch(
      JSON.stringify(auditions.at(-1)),
      /ask_agent|thinking.append|input_image|image\/jpeg|Agent profile|放映会/,
    );
  };
  const openMic = "button[aria-label=开启语音对话][aria-pressed=false]";
  const closeMic = "button[aria-label=关闭语音对话][aria-pressed=true]";
  const talk = async () => {
    await until(view, phase("listening"));
    assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
    await evalUI(view, "window.testUtterance()");
    if (!sensitive) await until(view, phase("speaking") + " || " + phase("playing"));
  };
  const launch = async () => {
    await focusComposer(view);
    await click(view, openMic);
    await talk();
  };
  const stateOfVoice = () => evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
  const installMic = (win) =>
    evalUI(
      win,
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
  await installMic(view);
  await click(main, "#companion-realtime button");
  await click(main, model("gpt-live-1.2"));
  await until(main, screenState(false));
  await click(main, screenSwitch);
  await until(main, screenState(true));
  await center();
  await shot(main, "realtime-setup", "#companion-realtime");
  await evalUI(
    main,
    `(() => {
    const input = document.querySelector('[name=companion-realtime-key]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'only-for-the-fake-socket');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`,
  );
  const changeLanguage = async (label, locale) => {
    await click(main, ".settings-directory [data-section=general]");
    await click(main, "#settings-appearance [role=combobox]");
    await until(main, "!!document.querySelector('[role=option]')");
    await evalUI(
      main,
      `[...document.querySelectorAll('[role=option]')].find(o => o.innerText.trim() === '${label}').click()`,
    );
    await until(
      main,
      `document.documentElement.lang === '${locale}' && !document.querySelector('#companion-realtime audio')`,
    );
    await click(main, ".settings-directory [data-section=companion]");
    await until(main, "document.querySelector('[data-audition]:enabled')?.offsetWidth");
  };
  await changeLanguage("英文", "en");
  assert.match(
    await evalUI(main, "document.querySelector('[data-voice-expression]').innerText"),
    /short English phrase/,
  );
  await audition();
  assert.match(
    auditions[0][0].session.instructions,
    /English line.*What would you like to do first today/,
  );
  assert.doesNotMatch(auditions[0][0].session.instructions, /我在呢/);
  await evalUI(
    main,
    "document.querySelector('[data-voice-expression]').scrollIntoView({block:'center',behavior:'instant'})",
  );
  await shot(main, "voice-preview-en", ".settings-workspace");
  await changeLanguage("简体中文", "zh-CN");
  await select("音色", "Tanyang · 普通话男声");
  await select("音色", "Bailin · 普通话女声");
  await select("说话风格", "温柔");
  await select("语速", "稍慢");
  await select("情绪表现", "丰富");
  await select("回复长度", "适中");
  await evalUI(
    main,
    `(() => {
    const input = document.querySelector('[name=companion-speaking]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'聊到重点时，稍微停顿一下。');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`,
  );
  await audition();
  assert.equal(auditions[1][0].session.audio.output.voice, "bailin");
  assert.match(auditions[1][0].session.instructions, /聊到重点.*Mandarin line.*我在呢/);
  const cue = (events) =>
    events
      .filter((e) => e.audio && Buffer.from(e.audio, "base64").some(Boolean))
      .map((e) => e.audio)
      .join("");
  assert.ok(
    cue(auditions[0]) !== cue(auditions[1]),
    "the same sample rate must not reuse the other language's audio",
  );
  assert.equal(
    await evalUI(
      main,
      "window.openclawDesktop.desktopCompanion.request('get').then(r=>r.result.realtime)",
    ),
    null,
  );
  await evalUI(
    main,
    "document.querySelector('[data-voice-expression]').scrollIntoView({block:'center',behavior:'instant'})",
  );
  await shot(main, "voice-expression", "[data-voice-expression]");
  await click(main, "#companion-realtime [type=submit]");
  await until(view, phase("muted"));
  // Screen sharing is per model, even though OpenAI credentials are shared.
  // A settings change or preview must not implicitly start a camera, mic or screen capture.
  await savedScreen("gpt-live-1.2", true);
  await center();
  await shot(main, "openai-live-screen", "#companion-realtime");
  await click(main, model("gpt-realtime-2.1"));
  await savedScreen("gpt-realtime-2.1", false);
  await click(main, screenSwitch);
  await savedScreen("gpt-realtime-2.1", true);
  await center();
  await shot(main, "openai-realtime-screen", "#companion-realtime");
  await click(main, screenSwitch);
  await savedScreen("gpt-realtime-2.1", false);
  await click(main, model("gpt-live-1.2"));
  await savedScreen("gpt-live-1.2", true);
  await click(main, screenSwitch);
  await savedScreen("gpt-live-1.2", false);
  await until(view, activeModel("GPT-Live 1.2"));
  assert.equal(sockets.length, auditions.length);
  console.log(
    "PASS OpenAI screen choices persist per model without granting desktop control or streaming while muted",
  );
  await icon("idle");
  assert.equal(view.getSize()[1], 108);
  await shot(view, "voice-icon-idle");
  assert.equal(sessions.length, 0);
  assert.equal(captures(), 0);
  assert.equal(await evalUI(view, "!!window.testTrack"), false);
  await focusComposer(view);
  await click(view, openMic);
  await until(view, phase("listening"));
  await icon("recording");
  // Let the compositor replace the starting spinner before capturing the meter.
  view.webContents.invalidate();
  await evalUI(
    view,
    "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
  );
  assert.equal(
    await evalUI(view, "document.querySelector('textarea').placeholder"),
    "正在听，直接说话",
  );
  await shot(view, "voice-icon-listening");
  await click(view, closeMic);
  await until(view, phase("muted"));
  assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
  assert.equal(captures(), 0);
  assert.deepEqual(await voiceRows(), []);
  assert.equal(sessions.length, 0);
  const before = (await history()).length;
  await click(view, openMic);
  await until(view, phase("listening"));
  // Outlast both the old 18s idle deadline and the 15s context warm read.
  await delay(18500);
  assert.equal(sockets.length, auditions.length);
  assert.equal(captures(), 0);
  await talk();
  await until(view, phase("playing"));
  assert.equal(await evalUI(view, "window.testTrack.enabled"), true);
  await delay(1350);
  const overlapStart = sessions[0].length;
  await evalUI(view, "window.testUtterance()");
  await delay(440);
  assert.ok(
    sessions[0]
      .slice(overlapStart)
      .some((e) => e.audio && Buffer.from(e.audio, "base64").some(Boolean)),
  );
  assert.ok(!sessions[0].some((e) => e.type === "session.close"));
  console.log("PASS Live receives overlapping non-silent input on the original connection");
  await icon("stop");
  assert.deepEqual(await voiceRows(), [
    "这个活动什么时候开始？",
    "夏日放映会本周六晚上七点半开始。",
  ]);
  assert.match(sessions[0][0].session.instructions, /聊到重点/);
  await shot(view, "live-caption");
  await until(view, phase("listening"));
  await icon("recording");
  await delay(350);
  assert.equal(sessions.length, 1);
  assert.ok(
    sessions[0].some(
      (event) => event.type === "session.thinking.append" && event.content.includes(heading),
    ),
  );
  assert.ok(!JSON.stringify(sessions[0]).includes("data:image"));
  assert.equal(captures(), 1);
  await click(main, model("gpt-realtime-2.1"));
  await until(view, activeModel("GPT-Realtime 2.1"));
  await until(view, phase("muted"));
  assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
  await click(main, "#companion-realtime button.btn-secondary");
  await select("语速", "稍快");
  await audition();
  assert.equal(auditions.at(-1)[0].session.audio.output.speed, 1.14);
  await click(main, "#companion-realtime [type=submit]");
  await until(view, activeModel("GPT-Realtime 2.1"));
  await center();
  await shot(main, "realtime-switch", "#settings-companion");
  await shot(view, "realtime-ready");
  // Hold persistence beyond the first audible output. This would deadlock
  // if the player or caption stream waited for the journal acknowledgement.
  const gate = Promise.withResolvers(),
    originalCall = backend._call;
  let blocked = false;
  backend._call = async function (method, ...args) {
    if (method === "companion.recordVoice") {
      blocked = true;
      await gate.promise;
    }
    return originalCall.call(this, method, ...args);
  };
  try {
    await launch();
    await until(view, phase("playing"));
    await until(view, activeModel("首音"));
    assert.ok(blocked);
    assert.equal((await history()).length, before + 2);
  } finally {
    backend._call = originalCall;
    gate.resolve();
  }
  await shot(view, "realtime-caption");
  await until(
    view,
    `(() => {
    const log = document.querySelector('[role=log]').getBoundingClientRect();
    const rows = document.querySelectorAll('[role=log] .chat-bubble');
    return rows.length === 4 && rows[0].getBoundingClientRect().top >= log.top - 1 &&
      rows[3].getBoundingClientRect().bottom <= log.bottom + 1;
  })()`,
  );
  const first = await stateOfVoice();
  await until(view, phase("listening"));
  const next = await stateOfVoice();
  assert.equal(next.listenId, first.listenId);
  assert.notEqual(next.speechTurnId, first.speechTurnId);
  assert.equal(
    await evalUI(
      view,
      "window.companionPanel.request('voiceChunk',{id:" +
        JSON.stringify(first.speechTurnId) +
        ",pcm:new Uint8Array(960)}).then(r=>r.error)",
    ),
    "VOICE_STOPPED",
  );
  assert.deepEqual((await voiceRows()).slice(-2), [
    "这张海报用了什么颜色？",
    "背景是深蓝色，标题和插画用了暖黄色。",
  ]);
  assert.doesNotMatch(sessions[1][0].session.instructions, /聊到重点/);
  assert.match(sessions[1][0].session.instructions, /这个活动什么时候开始[\s\S]*周六晚上七点半/);
  assert.equal(sessions[1][0].session.audio.output.speed, 1.14);
  await shot(view, "voice-continue");
  assert.equal(
    sessions[1].filter((event) => event.item?.content?.[0]?.type === "input_image").length,
    1,
  );
  assert.equal((await history()).length, before + 4);
  assert.equal(captures(), 2);
  await talk();
  await until(view, visible("我在后台分析，你可以继续说。"));
  await until(view, "!!document.querySelector('button[aria-label=停止后台任务]')");
  await shot(view, "background-task");
  await until(view, visible("两个按钮都很醒目"));
  await until(view, "!document.querySelector('button[aria-label=停止后台任务]')");
  for (let i = 0; i < 100 && !reports.length; i++) await delay(100);
  assert.equal(reports.length, 1);
  assert.match(JSON.stringify(reports[0]), /两个按钮都很醒目/);
  assert.doesNotMatch(
    JSON.stringify(reports[0]),
    /ask_agent|input_image|Agent profile|never submit this/,
  );
  await until(view, phase("listening"));
  assert.equal((await stateOfVoice()).listenId, first.listenId);
  const rows = await history();
  assert.equal(rows.at(-2).text, "帮我分析一下这张海报。");
  assert.ok(rows.at(-2).screenshotId);
  assert.equal(captures(), 3);
  assert.equal(rows.length, before + 6);
  assert.equal(JSON.stringify(sessions[2]).split("这张海报用了什么颜色？").length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /我在后台分析，你可以继续说/);
  assert.equal(
    sessions[2].filter((event) => event.item?.type === "function_call_output").length,
    1,
  );
  const log = await evalUI(view, "document.querySelector('[role=log]').innerText");
  assert.equal(log.split("帮我分析一下这张海报。").length, 2, log);
  assert.ok(log.indexOf("这张海报用了什么颜色") < log.indexOf("帮我分析一下这张海报"), log);
  assert.ok(log.includes("两个按钮都很醒目") && log.includes("我在后台分析，你可以继续说"), log);
  assert.equal((await voiceRows()).at(-1), "我在后台分析，你可以继续说。");
  await shot(view, "realtime-agent");
  await click(view, "button[aria-label=收起]");
  await until(view, "window.testTrack.readyState === 'ended'");
  await click(view, "button[aria-label=展开]");
  await until(view, phase("muted"));
  await until(view, visible("这张海报用了什么颜色"));
  const restoredLog = await evalUI(view, "document.querySelector('[role=log]').innerText");
  for (const row of rows) assert.equal(restoredLog.split(row.text).length, 2, restoredLog);
  await shot(view, "voice-icon-thread");
  const fill = (name, value) =>
    evalUI(
      main,
      `(() => {
    const input = document.querySelector('[name=companion-' + ${JSON.stringify(name)} + ']');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`,
    );
  await click(main, model("gemini-4-live"));
  await fill("realtime-key", "google-only");
  await click(main, model("qwen3.8-omni-flash-realtime"));
  assert.equal(
    await evalUI(main, "document.querySelector('[name=companion-realtime-key]').value"),
    "",
  );
  await center();
  await shot(main, "qwen-settings", "#companion-realtime");
  await click(main, model("gemini-4-live"));
  await center();
  await shot(main, "gemini-settings", "#companion-realtime");
  await fill("realtime-key", "google-only");
  await audition();
  assert.ok(auditions.at(-1).some((e) => e.realtimeInput?.audio));
  assert.ok(!auditions.at(-1).some((e) => e.realtimeInput?.video));
  await click(main, "#companion-realtime [type=submit]");
  await until(view, activeModel("Gemini 4 Live"));
  await launch();
  await until(view, phase("playing"));
  await shot(view, "gemini-caption");
  assert.deepEqual((await voiceRows()).slice(-2), ["你是谁？", "我是 Shoggoth，你的桌面助理。"]);
  await until(view, phase("listening"));
  const setup = sessions[3][0].setup;
  assert.equal(setup.model, "models/gemini-4-live");
  assert.match(setup.systemInstruction.parts[0].text, /Shoggoth/);
  assert.match(setup.systemInstruction.parts[0].text, /帮我分析一下这张海报/);
  assert.equal(sessions[3].filter((e) => e.realtimeInput?.video).length, 1);
  assert.equal(
    sessions[3].filter((e) => e.realtimeInput?.audio).at(1).realtimeInput.audio.mimeType,
    "audio/pcm;rate=16000",
  );
  await click(main, model("qwen3.8-omni-flash-realtime"));
  await fill("realtime-key", "qwen-only");
  await until(main, "document.querySelector('#companion-realtime [type=submit]').disabled");
  await fill("workspace", "ws-test");
  await audition();
  assert.equal(auditions.length, 5);
  assert.equal(auditions.at(-1)[0].session.audio.output.voice, "Tina");
  await click(main, "#companion-realtime [type=submit]");
  await until(view, activeModel("Qwen3.8"));
  await launch();
  await until(view, phase("playing"));
  await shot(view, "qwen-caption");
  await click(view, closeMic);
  assert.deepEqual((await voiceRows()).slice(-2), [
    "我们刚才在聊什么？",
    "刚刚在聊放映会海报的按钮设计。",
  ]);
  await until(view, phase("muted"));
  await delay(1250);
  assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
  assert.equal((await stateOfVoice()).listenId, undefined);
  assert.equal(sessions[4].filter((e) => e.type === "input_image_buffer.append").length, 1);
  assert.equal(sessions[4][0].session.audio.input.format.sample_rate, 16000);
  assert.match(sessions[4][0].session.instructions, /帮我分析一下这张海报/);
  assert.match(sessions[4][0].session.instructions, /你是谁[\s\S]*你的桌面助理/);
  assert.equal((await history()).length, rows.length + 4);
  assert.equal(captures(), 5);
  await center();
  await shot(main, "provider-choice", "#companion-realtime");
  const state = await evalUI(main, "window.openclawDesktop.desktopCompanion.request('get')");
  assert.doesNotMatch(
    JSON.stringify(state),
    /google-only|qwen-only|only-for-the-fake-socket|sealed/,
  );
  assert.ok(state.result.realtimeModels.every((m) => m.saved.agentContext));
  await click(main, "#companion-realtime button.btn-secondary");
  await click(main, "#companion-realtime form [role=switch]");
  await click(main, "#companion-realtime [type=submit]");
  await until(main, visible("未同步助理设定和记忆"));
  await launch();
  await until(view, phase("playing"));
  await until(view, phase("listening"));
  assert.doesNotMatch(
    sessions[5][0].session.instructions,
    /帮我分析一下这张海报|Agent profile|放映会/,
  );
  assert.deepEqual(
    sessions[5][0].session.tools.map((tool) => tool.function.name),
    ["ask_agent"],
  );
  holdReply = true;
  const conversation = (await stateOfVoice()).listenId;
  await talk();
  await until(view, phase("transcribing"));
  await until(view, "window.testTrack.enabled === true");
  assert.equal(sessions.length, 7);
  sockets.at(-1).socket.close();
  await until(view, phase("listening"));
  assert.equal((await stateOfVoice()).listenId, conversation);
  assert.equal((await stateOfVoice()).error, "VOICE_NETWORK");
  await delay(350);
  assert.equal(sessions.length, 7);
  await talk();
  await until(view, phase("transcribing"));
  await shot(view, "voice-waiting");
  assert.equal((await stateOfVoice()).error, "");
  assert.equal(typeof sendHeldReply, "function");
  await click(view, closeMic);
  await until(view, phase("muted"));
  sendHeldReply();
  holdReply = false;
  assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
  assert.equal(captures(), 8);
  await submit(view, "我们接着用文字聊吧");
  await until(view, visible("我们接着用文字聊吧"));
  await until(view, "!document.querySelector('textarea').readOnly");
  const typed = await history();
  assert.equal(typed.at(-2).text, "我们接着用文字聊吧");
  assert.equal(typed.length, rows.length + 8);
  assert.equal(typed.filter((row) => row.text === "我们刚才在聊什么？").length, 2);
  assert.doesNotMatch(JSON.stringify(typed), /不应播放/);
  assert.equal(backend._pendingCompanionVoice.size, 0);
  assert.equal((await stateOfVoice()).listenId, undefined);
  assert.equal(sessions.length, 8);
  assert.equal(captures(), 9);
  assert.equal(await evalUI(view, visible("不应播放")), false);
  await shot(view, "voice-off-text");
  await click(main, model("gpt-live-1.2"));
  await until(view, activeModel("GPT-Live 1.2"));
  for (sensitive of ["before-open", "after-open"]) {
    const count = sockets.length;
    await launch();
    await until(view, visible("请遮挡画面中的敏感信息"));
    assert.equal((await stateOfVoice()).error, "COMPANION_SENSITIVE");
    assert.equal(sockets.length, count + 1);
    const { socket, events } = sockets.at(-1);
    assert.equal(socket.readyState, 3);
    if (sensitive === "after-open") {
      assert.match(
        events[0].session.instructions,
        /我们刚才在聊什么[\s\S]*我们接着用文字聊吧[\s\S]*主次清楚/,
      );
      assert.doesNotMatch(events[0].session.instructions, /帮我分析一下这张海报|你是谁|不应播放/);
    } else assert.equal(events.length, 0);
    assert.ok(!events.some((event) => event.type === "session.thinking.append"));
    assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
    if (sensitive === "before-open") {
      await click(view, "[role=alert] + button");
      await until(view, phase("muted"));
    }
  }
  assert.equal(captures(), 11);
  // A lock during the sensitive-screen notice must not strand the panel on
  // Retry. Only an explicit resume can leave the paused state.
  power.emit("lock-screen");
  await until(view, "!!document.querySelector('button[aria-label=继续陪伴]')");
  await click(view, "button[aria-label=继续陪伴]");
  await until(view, phase("muted"));
  await focusComposer(view);
  await click(view, openMic);
  await until(view, phase("listening"));
  power.emit("lock-screen");
  await until(view, "!!document.querySelector('button[aria-label=继续陪伴]')");
  assert.equal(await evalUI(view, "window.testTrack.readyState"), "ended");
  assert.equal(captures(), 11);
  // Let the settings refresh triggered by lock-screen settle before switching.
  const toggle = "#settings-companion [role=switch]:not([aria-disabled=true]):not([data-disabled])";
  await until(main, "document.querySelector('" + toggle + "')?.ariaChecked === 'true'");
  await click(main, toggle);
  await until(
    main,
    "document.querySelector('#settings-companion [role=switch]').ariaChecked === 'false'",
  );
  await click(main, toggle);
  await until(
    main,
    "document.querySelector('#settings-companion [role=switch]').ariaChecked === 'true'",
  );
  const resumed = require("electron")
    .BrowserWindow.getAllWindows()
    .find((win) => win !== main);
  assert.ok(view.isDestroyed() && resumed !== view);
  resumed.setBackgroundColor("#e9f0f4");
  await until(resumed, phase("muted"));
  await until(resumed, visible("我们接着用文字聊吧"));
  const reopened = await evalUI(resumed, "document.querySelector('[role=log]').innerText");
  assert.equal(reopened.split("我们刚才在聊什么？").length, 3, reopened);
  assert.equal(reopened.split("这张海报用了什么颜色？").length, 2, reopened);
  assert.equal(reopened.split("帮我分析一下这张海报。").length, 2, reopened);
  assert.match(reopened, /你是谁？[\s\S]*我们刚才在聊什么？[\s\S]*我们接着用文字聊吧/);
  assert.doesNotMatch(reopened, /我在后台分析，你可以继续说|不应播放/);
  await until(
    resumed,
    `(() => {
    const log = document.querySelector('[role=log]').getBoundingClientRect();
    const rows = document.querySelectorAll('[role=log] .chat-bubble');
    return rows[rows.length - 4].getBoundingClientRect().top >= log.top - 1 &&
      rows[rows.length - 1].getBoundingClientRect().bottom <= log.bottom + 1;
  })()`,
  );
  await shot(resumed, "voice-session-reopened");
  assert.equal(captures(), 11);
  // Keep voice on, type, and speak again. The old warm read must be gone
  // and the new one must already have started before any audio arrives.
  sensitive = false;
  view = resumed;
  await installMic(view);
  await focusComposer(view);
  await click(view, openMic);
  await until(view, phase("listening"));
  let reads = 0;
  backend._call = function (method, ...args) {
    if (method === "companion.voiceSession") reads++;
    return originalCall.call(this, method, ...args);
  };
  try {
    await submit(view, "购票按钮就用深色吧");
    await until(view, visible("购票按钮就用深色吧"));
    await until(view, "!document.querySelector('textarea').readOnly");
    assert.equal(reads, 1);
    await talk();
    await until(view, phase("playing"));
    assert.equal(reads, 1, "speech consumed the warm read");
    assert.match(
      sessions.at(-1)[0].session.instructions,
      /我们接着用文字聊吧[\s\S]*购票按钮就用深色吧[\s\S]*主次清楚/,
    );
    await until(view, visible("你选的是深色购票按钮"));
    await shot(view, "voice-after-text");
    await until(view, phase("listening"));
    await click(view, closeMic);
    await until(view, phase("muted"));
    assert.deepEqual(
      (await history()).slice(-2).map((row) => row.text),
      ["刚才我们定了什么颜色？", "你选的是深色购票按钮。"],
    );
  } finally {
    backend._call = originalCall;
  }
  console.log(
    "PASS typed reply warms shared context before speech and the next voice turn consumes it without another read",
  );
  for (const [key, title] of [
    ["gpt-realtime-2.1", "GPT-Realtime"],
    ["qwen3.8-omni-flash-realtime", "Qwen3.8"],
  ]) {
    await click(main, model(key));
    await until(view, activeModel(title));
    const prior = (await history()).map((row) => row.text);
    interruption = { turn: 0 };
    await launch();
    await until(view, phase("playing"));
    const first = await stateOfVoice(),
      old = sessions.at(-1);
    await evalUI(view, "window.testUtterance()");
    await until(view, phase("speaking"));
    const replacement = await stateOfVoice();
    assert.equal(replacement.listenId, first.listenId);
    assert.notEqual(replacement.speechTurnId, first.speechTurnId);
    assert.equal(old.filter((e) => e.type === "response.cancel").length, 1);
    interruption.late();
    await until(view, visible("蓝莓。"));
    await until(view, phase("listening"));
    assert.equal(interruption.turn, 2);
    assert.equal(await evalUI(view, visible("过期语音")), false);
    // companion.session returns the last 16 entries, including earlier scenarios.
    assert.deepEqual(
      (await history()).map((row) => row.text),
      [...prior, "改说蓝莓。", "蓝莓。"].slice(-16),
    );
    await click(view, closeMic);
    await until(view, phase("muted"));
    console.log(
      "PASS",
      title,
      "barge-in cancels once, ignores late audio and records only the replacement",
    );
  }
  interruption = null;
  // A network loss after onset but before the final worklet frame must not
  // leave the text composer read-only or submit the rest as a new command.
  for (const key of ["qwen3.8-omni-flash-realtime", "gpt-live-1.2"]) {
    if (key === "gpt-live-1.2") {
      await click(main, model(key));
      await until(view, activeModel("GPT-Live 1.2"));
    }
    const oldCount = sockets.length;
    await launch();
    const current = await stateOfVoice();
    for (let i = 0; sockets.length === oldCount && i < 40; i++) await delay(10);
    assert.equal(sockets.length, oldCount + 1);
    sockets.at(-1).socket.close();
    await until(view, phase("listening"));
    await delay(1100);
    assert.equal((await stateOfVoice()).listenId, current.listenId);
    assert.equal((await stateOfVoice()).error, "VOICE_NETWORK");
    assert.equal(
      await evalUI(
        view,
        "!!document.querySelector('textarea:not([readonly])') && window.testTrack.enabled",
      ),
      true,
    );
    assert.equal(sockets.length, oldCount + 1, "no new session for trailing audio");
    await click(view, closeMic);
    await until(view, phase("muted"));
  }
  console.log(
    "PASS mid-sentence loss releases input and drops the remainder on Qwen and full-duplex GPT-Live",
  );
  console.log(
    "PASS immediate playback with storage blocked, shared voice and text history, provider switch, reopen and no duplicated delegation",
  );
  console.log(
    "PASS idle beyond 18s without network or screen, automatic next turn and delegation, no playback feedback, stale ID rejection, switch off during listening, playback or wait, typed chat after close",
  );
  await delay(150);
  console.log(
    "PASS four realtime models and isolated auditions, per-model delivery, independent keys, selected Agent, session recall, visible voice turns, mic release, single-frame handoff, sensitive text blocked",
  );
}
module.exports = { safeStorage, microphone, socketFactory, screenText, run };
