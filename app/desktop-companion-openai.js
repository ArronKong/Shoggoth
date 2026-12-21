"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { openAILive, canStreamScreen } = require("./desktop-companion-providers");

// A reused transport may still have input transcription or tool events in
// flight. Match the server's identifiers before a turn can act on them.
function turnEvents(connection, rtc) {
  if (rtc) {
    const boundary = connection.lastEnd ?? -1;
    let firstSpeech;
    return {
      accept(event) {
        if (event.type === "session.delegation.created") {
          return (
            Number.isFinite(event.offset_ms) &&
            event.offset_ms > boundary &&
            firstSpeech != null &&
            event.offset_ms >= firstSpeech
          );
        }
        if (
          event.type !== "session.input_transcript.delta" &&
          event.type !== "session.output_transcript.delta"
        )
          return true;
        if (
          !Number.isFinite(event.end_ms) ||
          !Number.isFinite(event.start_ms) ||
          event.start_ms < boundary
        )
          return false;
        if (event.type === "session.input_transcript.delta") firstSpeech ??= event.start_ms;
        connection.lastEnd = Math.max(connection.lastEnd ?? 0, event.end_ms);
        return true;
      },
    };
  }
  const tag = randomUUID();
  let speech, item, response;
  return {
    tag,
    accept(event) {
      if (event.type === "input_audio_buffer.speech_started") speech = event.item_id;
      if (event.type === "input_audio_buffer.committed") {
        if (!event.item_id || (speech && speech !== event.item_id)) return false;
        item = event.item_id;
      }
      if (event.type?.startsWith("conversation.item.input_audio_transcription.")) {
        const source = event.type.endsWith(".delta") ? item || speech : item;
        return !!source && source === event.item_id;
      }
      if (event.type === "response.created") {
        if (event.response?.metadata?.companion_turn !== tag) return false;
        response = event.response.id;
      } else if (event.type?.startsWith("response.")) {
        return !!response && (event.response_id ?? event.response?.id) === response;
      }
      return true;
    },
  };
}

// Only the transport and its bounded visual history survive a normal turn.
// Every caller owns a single microphone lease. Changed context, interruption,
// a pending tool or a transport failure must never carry over to the next turn.
function createOpenAISession(model) {
  if (!canStreamScreen(model)) throw new Error("Invalid screen model");
  const rtc = model === openAILive;
  let current, timer;
  function close() {
    const c = current;
    if (!c) return;
    current = null;
    clearTimeout(timer);
    c.pending?.resolve(false);
    c.pending = null;
    if (c.socket.readyState === 1) c.socket.close();
    else if (c.socket.readyState === 0) c.socket.terminate();
  }
  function acquire(key, open) {
    clearTimeout(timer);
    if (current?.ready && !current.busy && current.key === key && current.socket.readyState === 1) {
      current.busy = true;
      return { socket: current.socket, reused: true, events: turnEvents(current, rtc) };
    }
    close();
    const socket = open();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const c = (current = { key, socket, busy: true, recent: [], serial: 0, interval: 1050 });
    const retire = () => {
      if (current === c) close();
    };
    socket.on("error", () => queueMicrotask(retire));
    socket.once("close", retire);
    socket.on("message", (raw) => {
      if (c !== current || c.busy) return;
      // Never attach a new utterance to a response still producing tool or
      // transcript events. The RTC receiver can keep returning silent audio.
      if (rtc && raw.includes('"session.output_audio.delta"')) return;
      try {
        const event = JSON.parse(raw.toString());
        if (
          event.error ||
          /^(?:response\.|session\.(?:error|ended|delegation|input_transcript|output_transcript)|conversation\.item\.input_audio_transcription)/.test(
            event.type,
          )
        )
          retire();
      } catch {
        retire();
      }
    });
    return { socket, reused: false, events: turnEvents(c, rtc) };
  }
  function release(socket, keep) {
    const c = current;
    if (!c || c.socket !== socket) return;
    if (!keep || !c.ready || c.pending) return close();
    c.busy = false;
    // Bound the gap while the renderer drains a completed utterance.
    timer = setTimeout(close, 15000);
    timer.unref?.();
  }
  function flush(c) {
    if (!c.ready || !c.pending || current !== c) return;
    const { data, key, resolve } = c.pending;
    c.pending = null;
    if (!c.busy || c.socket.readyState !== 1) return resolve(false);
    if (c.socket.bufferedAmount >= 256 * 1024) {
      c.interval = Math.min(4200, c.interval * 2);
      return resolve(null);
    }
    try {
      const send = (event) => c.socket.send(JSON.stringify(event));
      if (rtc) {
        // This is a local instruction to the isolated media bridge only.
        send({ type: "local.video", data });
      } else {
        // These are context items, never response.create. Limit images without
        // deleting the user's speech, transcripts, or any tool responses.
        // Item IDs are scoped to this new Realtime conversation.
        const id = "sg_frame_" + ++c.serial;
        send({
          type: "conversation.item.create",
          item: {
            id,
            type: "message",
            role: "user",
            content: [{ type: "input_image", image_url: "data:image/jpeg;base64," + data }],
          },
        });
        c.recent.push(id);
        if (c.recent.length > 3)
          send({ type: "conversation.item.delete", item_id: c.recent.shift() });
      }
      c.last = key;
      c.interval = 1050;
      resolve(true);
    } catch {
      resolve(false);
      close();
    }
  }
  function update(frame) {
    const c = current;
    if (!c?.busy || !frame?.data) return Promise.resolve(false);
    // A static window still needs a live video track. The media bridge
    // stops redrawing if it stops receiving these checked samples.
    const key = rtc ? undefined : createHash("sha256").update(frame.data).digest("hex");
    if (!rtc && key === c.last && !c.pending) return Promise.resolve(true);
    if (!c.pending) c.pending = Promise.withResolvers();
    const { promise } = c.pending;
    c.pending.data = frame.data;
    c.pending.key = key;
    flush(c);
    return promise;
  }
  function ready(socket) {
    if (current?.socket !== socket) return;
    current.ready = true;
    flush(current);
  }
  function pauseVideo() {
    if (rtc && current?.busy) current.socket.pauseVideo?.();
  }
  return {
    acquire,
    release,
    ready,
    close,
    update,
    pauseVideo,
    get interval() {
      return current?.interval ?? 1050;
    },
  };
}

module.exports = { createOpenAISession };
