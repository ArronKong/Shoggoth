"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { createCompanionVoice } = require("../app/desktop-companion-voice");
const { createOpenAISession } = require("../app/desktop-companion-openai");
const { createRealtimeTurn } = require("../app/desktop-companion-realtime");
const { openAILive } = require("../app/desktop-companion-providers");
const { safeStorage } = require("./desktop-companion-voice-fixture.cjs");

const realtime = "gpt-realtime-2.1";
const pcm = Buffer.alloc(12000, 3);
const picture = (text) => ({ data: Buffer.from(text).toString("base64") });
const secret = "fixture-openai-only";
function mock() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.bufferedAmount = 0;
  socket.messages = [];
  socket.send = (raw) => socket.messages.push(JSON.parse(raw));
  socket.close = socket.terminate = () => {
    if (socket.readyState === 3) return;
    socket.readyState = 3;
    socket.emit("close", 1000);
  };
  socket.event = (type, extra) => socket.emit("message", JSON.stringify({ type, ...extra }));
  return socket;
}

test("continuous screen is a per-model opt-in; a key replacement does not opt the other model in", async () => {
  let record;
  const voice = createCompanionVoice({
    safeStorage,
    configStore: {
      readCompanionVoice: () => record,
      writeCompanionVoice: (config) => {
        record = config;
      },
    },
  });
  const live = { model: openAILive, voice: "bailin", continuousScreen: true };
  const rt = { model: realtime, voice: "marin" };
  const saved = (model) => voice.realtimeModels().find((item) => item.model === model).saved;
  await voice.saveRealtime({ ...live, apiKey: secret });
  assert.equal((await voice.loadRealtime()).continuousScreen, true);
  assert.ok(!saved(realtime).continuousScreen);
  assert.ok(!(await voice.previewProfile(live)).continuousScreen);
  await voice.saveRealtime({ ...rt, continuousScreen: "true" });
  assert.ok(!voice.realtime().continuousScreen);
  assert.equal(saved(openAILive).continuousScreen, true);
  await voice.saveRealtime({ ...rt, apiKey: "fixture-replacement" });
  assert.ok(!saved(openAILive).continuousScreen);
  assert.equal(saved(openAILive).voice, "bailin");
  assert.ok(!JSON.stringify(voice.realtimeModels()).includes(secret));
});

test("companion defaults preserve the sealed key, delivery and sibling voice without enabling inactive profiles", () => {
  const voice = createCompanionVoice({ configStore: {} });
  const legacy = { model: realtime, voice: "cedar", enabled: true, sealed: "fixture" };
  const upgraded = voice.withContinuousScreen(legacy);
  assert.deepEqual(upgraded.providers.openai.presets, {
    [realtime]: { voice: "cedar", continuousScreen: true },
    [openAILive]: { voice: "cedar" },
  });
  assert.equal(upgraded.providers.openai.sealed, legacy.sealed);
  assert.equal(voice.withContinuousScreen(upgraded), upgraded);
  const old = "gpt-live-1.1";
  const saved = { voice: "bailin", expression: { style: "gentle" } };
  const openai = { model: old, sealed: "fixture", agentContext: false, presets: { [old]: saved } };
  const google = { model: "gemini-4-live", voice: "Puck", sealed: "other" };
  const record = { model: old, enabled: true, providers: { openai, google } };
  const next = voice.withContinuousScreen(record);
  assert.deepEqual(next.providers.openai.presets[openAILive], { ...saved, continuousScreen: true });
  assert.equal(next.providers.openai.agentContext, false);
  assert.equal(next.providers.google, google);
  assert.equal(openai.presets[openAILive], undefined);
  for (const inactive of [
    { ...record, enabled: false },
    { ...record, model: google.model },
  ]) {
    assert.equal(voice.withContinuousScreen(inactive), inactive);
  }
});

test("Realtime coalesces cold frames, prunes only our image IDs and never asks for a response on a screen change", async () => {
  const session = createOpenAISession(realtime);
  const { socket } = session.acquire("test", mock);
  const first = session.update(picture("stale"));
  const next = session.update(picture("fresh"));
  assert.equal(socket.messages.length, 0);
  session.ready(socket);
  assert.ok((await first) && (await next));
  await session.update(picture("fresh"));
  assert.equal(socket.messages.length, 1);
  assert.ok(socket.messages[0].item.content[0].image_url.endsWith(picture("fresh").data));
  socket.bufferedAmount = 512 * 1024;
  assert.equal(await session.update(picture("paused")), null);
  socket.bufferedAmount = 0;
  for (const name of ["b", "c", "d"]) await session.update(picture(name));
  const images = socket.messages.filter((m) => m.type === "conversation.item.create");
  assert.equal(images.length, 4);
  assert.ok(
    images.every((m) => m.item.id.length <= 32 && m.item.content[0].type === "input_image"),
  );
  assert.equal(new Set(images.map((m) => m.item.id)).size, 4);
  assert.deepEqual(socket.messages.slice(4), [
    { type: "conversation.item.delete", item_id: images[0].item.id },
  ]);
  session.release(socket, true);
  assert.equal(await session.update(picture("after")), false);
  assert.ok(session.acquire("test", mock).reused);
  session.release(socket, true);
  const other = session.acquire("other", mock);
  assert.notEqual(socket, other.socket);
  assert.equal(socket.readyState, 3);
  const pending = session.update(picture("cancelled"));
  session.close();
  assert.equal(await pending, false);
  session.ready(other.socket);
  assert.equal(other.socket.messages.length, 0);
});

function fixture(t, model) {
  const live = model === openAILive;
  const session = createOpenAISession(model);
  const sockets = [],
    captions = [],
    finished = [],
    tasks = [],
    aborts = [];
  const make = () => {
    const socket = mock();
    sockets.push(socket);
    return socket;
  };
  function begin() {
    const abort = new AbortController();
    aborts.push(abort);
    const turn = createRealtimeTurn({
      profile: { model, voice: "marin", apiKey: secret, continuousScreen: true },
      session,
      microphone: true,
      signal: abort.signal,
      socketFactory() {
        assert.ok(!live);
        return make();
      },
      rtcFactory({ apiKey }) {
        assert.equal(apiKey, secret);
        assert.ok(live);
        return make();
      },
      onFinish: (...args) => finished.push(args),
      onCaption: (...args) => captions.push(args),
      onPlayable() {},
      delegate: async (question) => {
        tasks.push(question);
        return "ok";
      },
    });
    return { turn, abort, socket: sockets.at(-1) };
  }
  t.after(() => {
    for (const abort of aborts) abort.abort();
    session.close();
  });
  return { session, begin, sockets, captions, finished, tasks };
}

test("Realtime one connection handles two turns and rejects stale transcripts, audio and tool calls", async (t) => {
  const f = fixture(t, realtime);
  let firstId;
  for (const id of ["first", "second"]) {
    const { socket, turn } = f.begin();
    if (!firstId) {
      socket.event("session.created");
      socket.event("session.updated");
    }
    await turn.screen(picture(id));
    turn.push(pcm, true);
    socket.event("input_audio_buffer.committed", { item_id: id });
    const tag = socket.messages.at(-1).response.metadata;
    if (firstId) {
      socket.event("conversation.item.input_audio_transcription.completed", {
        item_id: "first",
        transcript: "刷新",
      });
      socket.event("response.created", { response: { id: "bad", metadata: firstId } });
      socket.event("response.function_call_arguments.done", {
        response_id: "bad",
        name: "ask_agent",
        call_id: "bad",
      });
      socket.event("response.output_audio_transcript.delta", {
        response_id: "bad",
        delta: "stale",
      });
      socket.event("response.done", { response: { id: "bad", status: "completed" } });
      assert.equal(f.finished.length, 1);
      assert.ok(!JSON.stringify(f.captions).match(/刷新|stale/));
    } else firstId = tag;
    socket.event("conversation.item.input_audio_transcription.completed", {
      item_id: id,
      transcript: "看画面",
    });
    socket.event("response.created", { response: { id, metadata: tag } });
    socket.event("response.output_audio_transcript.done", { response_id: id, transcript: id });
    socket.event("response.output_audio.delta", { response_id: id, delta: pcm.toString("base64") });
    socket.event("response.done", { response: { id, status: "completed" } });
    assert.deepEqual(f.finished.at(-1), [undefined, "看画面", id]);
  }
  assert.equal(f.sockets.length, 1);
  assert.deepEqual(f.tasks, []);
  assert.equal(f.sockets[0].messages.filter((m) => m.type === "response.create").length, 2);
});

test("a missing Realtime transcript retires the socket even when the audio is complete", async (t) => {
  const f = fixture(t, realtime);
  const { turn, socket } = f.begin();
  socket.event("session.updated");
  await turn.screen(picture("test"));
  turn.push(pcm, true);
  socket.event("input_audio_buffer.committed", { item_id: "x" });
  const response = {
    id: "r",
    metadata: socket.messages.at(-1).response.metadata,
    status: "completed",
  };
  socket.event("response.created", { response });
  socket.event("response.output_audio.delta", { response_id: "r", delta: pcm.toString("base64") });
  socket.event("response.output_audio_transcript.done", { response_id: "r", transcript: "好" });
  socket.event("response.done", { response });
  await new Promise((resolve) => setTimeout(resolve, 2080));
  assert.equal(socket.readyState, 3);
  assert.notEqual(f.begin().socket, socket);
});

test("Live receives checked JPEGs on RTC even if unchanged and never sends local OCR as session text", async (t) => {
  const f = fixture(t, openAILive);
  const { turn, socket, abort } = f.begin();
  socket.emit("open");
  const frame = { ...picture("sample"), screenText: "should not leave" };
  const pending = turn.screen(frame);
  socket.event("session.started");
  await pending;
  await turn.screen(frame);
  assert.deepEqual(
    socket.messages.map((m) => m.type),
    ["session.start", "local.video", "local.video"],
  );
  assert.ok(!JSON.stringify(socket.messages).includes(frame.screenText));
  abort.abort();
  await turn.screen(picture("after"));
  assert.equal(socket.readyState, 3);
  assert.equal(socket.messages.length, 3);
});

test("Live correlates late transcription and delegation to the session timeline", () => {
  const session = createOpenAISession(openAILive);
  const first = session.acquire("k", mock);
  session.ready(first.socket);
  assert.ok(
    first.events.accept({ type: "session.output_transcript.delta", start_ms: 2100, end_ms: 3000 }),
  );
  session.release(first.socket, true);
  const { events } = session.acquire("k", mock);
  const delegate = (offset_ms) => events.accept({ type: "session.delegation.created", offset_ms });
  assert.ok(!delegate(3500));
  assert.ok(
    !events.accept({ type: "session.input_transcript.delta", start_ms: 1800, end_ms: 2500 }),
  );
  assert.ok(
    events.accept({ type: "session.input_transcript.delta", start_ms: 5000, end_ms: 5100 }),
  );
  assert.ok(!delegate(2400) && !delegate(4900) && delegate(5200));
  session.close();
});
