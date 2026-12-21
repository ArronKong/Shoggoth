"use strict";
// COMPANION_OPENAI_SCREEN_SMOKE=1 ./node_modules/.bin/electron scripts/desktop-companion-electron-smoke.cjs
// Both transports are simulated. The controller, UI and Service frame checks are real.
const assert = require("node:assert/strict");
const {
  safeStorage,
  microphone,
  socketFactory: mock,
} = require("./desktop-companion-realtime-fixture.cjs");
const key = "only-for-the-fake-socket";
const connections = [],
  checked = [];

function transport(url, rtc) {
  const socket = mock(url);
  const send = socket.send;
  const trace = { rtc, socket, images: [], audio: false, events: [] };
  connections.push(trace);
  socket.send = (raw) => {
    const event = JSON.parse(raw);
    trace.events.push(event.type);
    const data = rtc
      ? event.type === "local.video" && event.data
      : event.item?.content?.find((part) => part.type === "input_image")?.image_url?.split(",")[1];
    if (data) trace.images.push({ data, approved: checked.includes(data) });
    if (
      event.type === (rtc ? "session.input_audio.append" : "input_audio_buffer.append") &&
      Buffer.from(event.audio, "base64").some(Boolean)
    )
      trace.audio = true;
    send(raw);
  };
  return socket;
}
function socketFactory(url, options) {
  assert.equal(url, "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1");
  assert.equal(options.headers.Authorization, "Bearer " + key);
  return transport(url, false);
}
function rtcFactory({ apiKey }) {
  assert.equal(apiKey, key);
  return transport("mock://fixture/live/sessions", true);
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
  captures,
  visible,
  power,
  registry,
  configStore,
  setScreenPermission,
  currentPanel,
}) {
  const check = registry.checkCompanionFrame.bind(registry);
  registry.checkCompanionFrame = async (request, options) => {
    const approved = await check(request, options);
    if (approved) checked.push(request.data);
    return approved;
  };
  const waitFor = async (test, label) => {
    for (let i = 0; i < 120 && !test(); i++) await delay(80);
    assert.ok(test(), label);
  };
  const mockMic = () =>
    evalUI(
      view,
      `navigator.mediaDevices.getUserMedia = async () => {
    if (window.rejectMic) { window.rejectMic = false; throw new Error('Synthetic device unavailable'); }
    if (window.waitMic) await new Promise(resolve => { window.resumeMic = resolve; });
    const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination();
    window.testTrack = dest.stream.getAudioTracks()[0];
    window.testUtterance = () => {
      const tone = ctx.createOscillator();
      tone.connect(dest);
      tone.start();
      tone.stop(ctx.currentTime + .85);
    };
    return dest.stream;
  }; true`,
    );
  const companionSwitch = '#settings-companion [role=switch][aria-label="开启陪伴模式"]';
  const screenSwitch = '#companion-realtime [role=switch][aria-label="连续看屏"]';
  const controlSwitch = '#companion-direct [role=switch][aria-label="实时电脑操作"]';
  const model = (id) => '#companion-realtime [data-model="' + id + '"]';
  const panel = () => evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
  const checkSettings = async (id, screen, control) => {
    await until(
      main,
      "document.querySelector('" +
        model(id) +
        "')?.getAttribute('aria-pressed') === 'true' && " +
        "document.querySelector('" +
        screenSwitch +
        "')?.ariaChecked === '" +
        screen +
        "' && " +
        "document.querySelector('" +
        controlSwitch +
        "')?.ariaChecked === '" +
        control +
        "'",
    );
    const state = await evalUI(
      main,
      "window.openclawDesktop.desktopCompanion.request('get').then(r=>r.result)",
    );
    assert.equal(state.realtime.model, id);
    assert.equal(!!state.realtime.continuousScreen, screen);
    assert.deepEqual(state.direct, { agent: state.agent, model: id, enabled: control });
    const saved = configStore.read().companion.direct;
    if (control || saved?.model === id) assert.deepEqual(saved, state.direct);
    assert.ok(!(await panel()).sharingScreen);
  };
  await click(main, "#companion-realtime button");
  for (const rtc of [true, false]) {
    const id = rtc ? "gpt-live-1.2" : "gpt-realtime-2.1";
    const name = rtc ? "openai-live" : "openai-realtime";
    await click(main, model(id));
    if (rtc) {
      await evalUI(
        main,
        `(() => {
        const input = document.querySelector('[name=companion-realtime-key]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(key)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`,
      );
      await click(main, "#companion-realtime [type=submit]");
      await until(main, "!document.querySelector('#companion-realtime form')");
    }
    await checkSettings(id, false, false);
    if (rtc) {
      await click(main, controlSwitch);
      await checkSettings(id, false, true);
      assert.match(
        await evalUI(main, "document.querySelector('#companion-direct').innerText"),
        /转写和屏幕文字/,
      );
    }
    await click(main, screenSwitch);
    if (rtc) {
      await checkSettings(id, true, true);
      const hint = await evalUI(main, "document.querySelector('#companion-direct').innerText");
      for (const text of ["GPT-6 Luna", "转写和共享画面", "额外计费", "可随时停止"])
        assert.ok(hint.includes(text));
      await evalUI(
        main,
        "document.querySelector('#companion-realtime').scrollIntoView({block:'start',behavior:'instant'})",
      );
      await shot(main, "gpt-live-settings");
      await evalUI(
        main,
        "document.querySelector('#companion-direct').scrollIntoView({block:'center',behavior:'instant'})",
      );
      await shot(main, "gpt-live-actions", "#companion-direct");
      await click(main, model("gemini-4-live"));
      await until(
        main,
        "!!document.querySelector('#companion-realtime form') && !document.querySelector('#companion-direct')",
      );
      await evalUI(
        main,
        "Array.from(document.querySelectorAll('#companion-realtime form button')).find(b=>b.innerText==='取消').click()",
      );
      await checkSettings(id, true, true);
      await click(main, model("gpt-realtime-2.1"));
      await checkSettings("gpt-realtime-2.1", false, false);
      await click(main, model(id));
      await checkSettings(id, true, true);
      await click(main, controlSwitch);
      assert.equal(captures(), 0);
      assert.equal(connections.length, 0);
      console.log(
        "PASS GPT-Live desktop grant is independent of sharing, bound to the active model, and hidden for drafts",
      );
    }
    await checkSettings(id, true, false);
    await click(main, screenSwitch);
    await checkSettings(id, false, false);
    const beforeRestart = [captures(), connections.length];
    await click(main, companionSwitch);
    await until(main, "document.querySelector('" + companionSwitch + "').ariaChecked === 'false'");
    assert.ok(view.isDestroyed());
    if (rtc) {
      const previous = configStore.readCompanionVoice();
      setScreenPermission(false);
      await click(main, companionSwitch);
      await until(main, visible("请在系统设置中允许"));
      assert.deepEqual(configStore.readCompanionVoice(), previous);
      assert.equal(configStore.readCompanionAccess().direct.enabled, false);
      assert.ok(!currentPanel());
      setScreenPermission(true);
      const voiceSwitch = '#companion-realtime [role=switch][aria-label="实时语音"]';
      await click(main, voiceSwitch);
      await until(main, "!document.querySelector('#companion-direct')");
      await click(main, companionSwitch);
      await until(main, "document.querySelector('" + companionSwitch + "').ariaChecked === 'true'");
      assert.equal(configStore.readCompanionAccess().realtime, null);
      assert.equal(configStore.readCompanionAccess().direct.enabled, false);
      await click(main, companionSwitch);
      await click(main, voiceSwitch);
      await until(main, "document.querySelector('" + screenSwitch + "').ariaChecked === 'false'");
    } else {
      await click(main, "#companion-realtime button.btn-secondary");
      await until(main, "!!document.querySelector('#companion-realtime form')");
    }
    await click(main, companionSwitch);
    await until(main, "document.querySelector('" + companionSwitch + "').ariaChecked === 'true'");
    view = currentPanel();
    view.setBackgroundColor("#e9f0f4");
    await mockMic();
    await until(view, "!!document.querySelector('[data-voice=muted]')");
    if (!rtc) {
      await until(main, "document.querySelector('" + screenSwitch + "').ariaChecked === 'true'");
      await click(main, "#companion-realtime [type=submit]");
    }
    await checkSettings(id, true, true);
    assert.deepEqual([captures(), connections.length], beforeRestart);
    assert.equal(configStore.readCompanionAccess().realtime, id);
    await evalUI(
      main,
      "document.querySelector('#settings-companion').scrollIntoView({block:'start',behavior:'instant'})",
    );
    await shot(main, name + "-enabled", ".settings-workspace");
    await evalUI(
      main,
      "document.querySelector('#companion-direct').scrollIntoView({block:'end',behavior:'instant'})",
    );
    await shot(main, name + "-defaults", ".settings-workspace");
    await click(main, controlSwitch);
    await checkSettings(id, true, false);
    console.log("PASS", id, "enabling companion defaults both switches on without opening the mic");
    checked.length = 0;
    const prior = connections.length;
    await focusComposer(view);
    if (rtc) {
      const before = captures();
      await evalUI(view, "window.rejectMic = true");
      await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
      await until(view, "!window.rejectMic && !!document.querySelector('[data-voice=muted]')");
      await evalUI(view, "window.waitMic = true");
      await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
      await until(view, "!!window.resumeMic");
      const pending = await panel();
      assert.ok(pending.listenId && !pending.sharingScreen);
      await delay(500);
      await click(view, "button[aria-label=关闭语音对话][aria-pressed=true]");
      await until(view, "!!document.querySelector('[data-voice=muted]')");
      await evalUI(view, "window.waitMic = false; window.resumeMic(); true");
      await until(view, "window.testTrack?.readyState === 'ended'");
      const late = await evalUI(
        view,
        "window.companionPanel.request('voiceReady',{id:" + JSON.stringify(pending.listenId) + "})",
      );
      assert.equal(late.error, "VOICE_STOPPED");
      assert.equal(captures(), before);
      assert.equal(connections.length, prior);
      console.log(
        "PASS unavailable, pending and late microphone initialization never start sharing",
      );
    }
    await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
    await until(
      view,
      visible("屏幕共享中") + " && !!document.querySelector('[data-voice=listening]')",
    );
    assert.equal((await panel()).sharingScreen, true);
    assert.equal(
      await evalUI(view, "document.querySelector('[data-voice-control]').title.includes('OpenAI')"),
      true,
    );
    await waitFor(() => connections[prior]?.images.length >= 2, id + " changed frames");
    const trace = connections[prior];
    assert.equal(trace.rtc, rtc);
    assert.ok(trace.images.every((image) => image.approved && image.data.startsWith("/9j/")));
    assert.ok(trace.images[0].data !== trace.images[1].data);
    assert.ok(!trace.events.includes("response.create") && !trace.audio);
    await shot(view, name + "-sharing");
    await evalUI(view, "window.testUtterance()");
    await waitFor(() => trace.audio, id + " microphone audio");
    if (rtc) await click(view, "button[aria-label=关闭语音对话][aria-pressed=true]");
    else power.emit("lock-screen");
    await until(view, "window.testTrack.readyState === 'ended' && !" + visible("屏幕共享中"));
    const stopped = await panel();
    assert.ok(!stopped.sharingScreen && !stopped.listenId);
    if (!rtc) assert.equal(stopped.paused, true);
    assert.equal(trace.socket.readyState, 3);
    const before = [captures(), trace.images.length];
    await delay(3200); // Outlast the idle capture timer.
    assert.deepEqual([captures(), trace.images.length], before);
    assert.equal(connections.length, prior + 1);
    console.log(
      "PASS",
      id,
      "checked screen updates without control permission, mic audio and",
      rtc ? "mute" : "lock",
    );
  }
}
module.exports = { safeStorage, microphone, socketFactory, rtcFactory, run };
