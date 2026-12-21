"use strict";
// COMPANION_TASK_SMOKE=1 with desktop-companion-electron-smoke.cjs.
// Keep a real Service WorkRun pending while a second voice turn is answered.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { safeStorage } = require("./desktop-companion-voice-fixture.cjs");
let turns = 0,
  acknowledgements = 0;
const setups = [];
function socketFactory() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.close = socket.terminate = () => {
    socket.readyState = 3;
    socket.emit("close");
  };
  const emit = (e) => setImmediate(() => socket.emit("message", JSON.stringify(e)));
  const speak = (text) =>
    emit({
      serverContent: {
        outputTranscription: { text },
        turnComplete: true,
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.alloc(14000, 2).toString("base64"),
              },
            },
          ],
        },
      },
    });
  socket.send = (raw) => {
    const event = JSON.parse(raw);
    if (event.setup) {
      setups.push(event.setup);
      return emit({ setupComplete: {} });
    }
    if (event.realtimeInput?.activityEnd) {
      const text = ++turns === 1 ? "帮我看看这两个停止测试的按钮。" : "我现在还能继续聊吗？";
      emit({ serverContent: { inputTranscription: { text, finished: true } } });
      if (turns === 1)
        return emit({ toolCall: { functionCalls: [{ id: "task", name: "ask_agent", args: {} }] } });
      speak("当然可以，任务还在后台处理。");
    } else if (event.toolResponse) {
      assert.match(raw, /running in the background/);
      acknowledgements++;
      speak("交给我吧，你可以继续说。");
    }
  };
  setImmediate(() => socket.emit("open"));
  return socket;
}
async function run({ main, view, evalUI, focusComposer, click, until, visible, shot, history }) {
  view.setBackgroundColor("#e9f0f4");
  const saved = await evalUI(
    main,
    "window.openclawDesktop.desktopCompanion.request('realtimeSave',{model:'gemini-live-1',voice:'Puck',agentContext:true,apiKey:'fixture-only-google'})",
  );
  assert.ok(saved.result?.realtime?.enabled, saved.error);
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
  const state = () => evalUI(view, "window.companionPanel.request('get').then(r=>r.result)");
  const listening =
    "!!document.querySelector('[data-voice=listening]') && window.testTrack.enabled";
  const stop = "button[aria-label=停止后台任务]";
  await focusComposer(view);
  await click(view, "button[aria-label=开启语音对话][aria-pressed=false]");
  await until(view, listening);
  const micId = (await state()).listenId;
  await evalUI(view, "window.testUtterance();true");
  await until(view, "!!document.querySelector('" + stop + "')");
  await until(view, listening);
  const task = (await state()).backgroundTask;
  assert.ok(task);
  assert.equal(acknowledgements, 1);
  await evalUI(view, "window.testUtterance();true");
  await until(view, visible("当然可以"));
  await until(view, listening);
  await shot(view, "task-conversation");
  assert.equal((await state()).backgroundTask, task);
  assert.equal((await state()).listenId, micId);
  assert.equal((await state()).error, "");
  assert.match(JSON.stringify(setups[1]), /previously requested task/);
  await click(view, stop);
  await until(view, "!document.querySelector('" + stop + "')");
  await until(view, listening);
  assert.equal((await state()).listenId, micId);
  assert.equal((await state()).backgroundTask, undefined);
  assert.equal(turns, 2);
  await click(view, "button[aria-label=关闭语音对话][aria-pressed=true]");
  await until(view, "window.testTrack.readyState === 'ended'");
  const rows = await history();
  assert.equal(rows.filter((row) => row.text.includes("当然可以")).length, 1);
  console.log(
    "PASS independent background WorkRun, voice follow-up in the same session, dedicated cancellation and same mic",
  );
}
module.exports = { safeStorage, socketFactory, run, microphone: { status: "granted" } };
