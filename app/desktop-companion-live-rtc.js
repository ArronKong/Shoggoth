"use strict";

const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const channel = "companion-live-media";
const origin = "https://companion-media.invalid";
let partition;

function mediaWindow() {
  const { BrowserWindow, session } = require("electron");
  if (!partition) {
    // AudioWorklet needs a secure context. This partition has no network-backed
    // pages; both the document and module resolve locally, including in ASAR.
    const isolated = session.fromPartition(channel, { cache: false });
    const processor = readFileSync(path.join(__dirname, "desktop-companion-live-rtc-processor.js"));
    isolated.protocol.handle("https", (request) => {
      if (request.url === origin + "/")
        return new Response("<!doctype html><title>Live media</title>", {
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          },
        });
      if (request.url === origin + "/processor.js")
        return new Response(processor, { headers: { "Content-Type": "text/javascript" } });
      return new Response(null, { status: 404 });
    });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    partition = isolated;
  }
  const win = new BrowserWindow({
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    width: 1,
    height: 1,
    webPreferences: {
      session: partition,
      preload: path.join(__dirname, "desktop-companion-live-rtc-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: false,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  return win;
}

// The turn owner uses the same session events as its audio-only WebSocket.
// Only SDP, prechecked media and data-channel messages cross this private IPC.
function createLiveRTC({ apiKey }) {
  const socket = new EventEmitter();
  const abort = new AbortController();
  let win,
    setup,
    started,
    offered,
    timer,
    frames = 0;
  socket.readyState = 0;
  socket.bufferedAmount = 0;
  function close(code = 1000, graceful = false) {
    if (socket.readyState === 3) return;
    socket.readyState = 3;
    socket.bufferedAmount = 0;
    clearTimeout(timer);
    abort.abort();
    setup = apiKey = undefined;
    const retiring = win;
    win = null;
    if (retiring && !retiring.isDestroyed()) {
      const contents = retiring.webContents;
      contents.ipc.removeListener(channel, receive);
      if (!graceful || !started) retiring.destroy();
      else {
        // Revoke the local call synchronously. The renderer stops both tracks
        // before sending session.close. Wait only for its final closed event.
        const destroy = () => {
          if (!retiring.isDestroyed()) retiring.destroy();
        };
        const guard = setTimeout(destroy, 500);
        retiring.once("closed", () => clearTimeout(guard));
        contents.ipc.on(channel, (_, kind) => {
          if (kind === "closed") destroy();
        });
        try {
          contents.send(channel, "stop");
        } catch {
          destroy();
        }
      }
    }
    socket.emit("close", code, Buffer.alloc(0));
  }
  function fail(code) {
    if (abort.signal.aborted) return;
    const known = [
      "ETIMEDOUT",
      "EAI_AGAIN",
      "ENOTFOUND",
      "ECONNRESET",
      "ECONNREFUSED",
      "ERR_TLS_CERT_ALTNAME_INVALID",
    ];
    const error = Object.assign(new Error("Live media unavailable"), {
      code: known.includes(code) ? code : "EIO",
    });
    try {
      socket.emit("error", error);
    } finally {
      close(1011);
    }
  }
  async function negotiate(sdp) {
    if (
      offered ||
      !setup ||
      typeof sdp !== "string" ||
      sdp.length > 128 * 1024 ||
      !sdp.includes("m=video") ||
      !sdp.includes("H264/90000")
    )
      return close(1002);
    offered = true;
    const response = await fetch("https://api.openai.com/v1/live/sessions", {
      method: "POST",
      redirect: "error",
      signal: abort.signal,
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ session: setup, transport: { type: "webrtc", sdp } }),
    });
    setup = apiKey = undefined;
    if (abort.signal.aborted) return;
    if (!response.ok) {
      await response.body?.cancel();
      if (abort.signal.aborted) return;
      socket.emit("unexpected-response", null, { statusCode: response.status, resume() {} });
      return close(1002);
    }
    const { transport } = await response.json();
    if (abort.signal.aborted) return;
    if (
      transport?.type !== "webrtc" ||
      typeof transport.sdp !== "string" ||
      transport.sdp.length > 128 * 1024
    )
      return close(1002);
    win.webContents.send(channel, "answer", transport.sdp);
  }
  function receive(event, kind, value) {
    if (
      abort.signal.aborted ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== origin + "/"
    )
      return;
    if (kind === "offer") return void negotiate(value).catch((error) => fail(error.cause?.code));
    if (kind === "unsupported") return close(1002);
    if (kind === "error") return fail();
    if (kind === "closed") return close();
    if (kind === "event") {
      let message;
      try {
        message = JSON.parse(value);
      } catch {
        return close(1002);
      }
      if (message.type === "session.started") {
        clearTimeout(timer);
        started = true;
      }
      socket.emit("message", value);
    } else if (kind === "ack") socket.bufferedAmount = Math.max(0, socket.bufferedAmount - value);
    else if (kind === "video") socket.emit("video-sent", ++frames);
    else if (
      kind === "stats" &&
      Number.isSafeInteger(value.framesEncoded) &&
      Number.isSafeInteger(value.bytesSent)
    )
      socket.emit("video-stats", {
        framesEncoded: value.framesEncoded,
        bytesSent: value.bytesSent,
      });
    else if (kind === "audio" && started && value instanceof Uint8Array && value.length === 1920)
      socket.emit(
        "message",
        JSON.stringify({
          type: "session.output_audio.delta",
          delta: Buffer.from(value).toString("base64"),
        }),
      );
  }
  function start(session) {
    if (win || session?.model !== "gpt-live-1.2") return close(1002);
    // WebRTC negotiates the wire format. The WebSocket audio.format field
    // must not be included in this HTTP request.
    setup = { ...session, audio: { output: session.audio.output } };
    timer = setTimeout(() => fail("ETIMEDOUT"), 14000);
    win = mediaWindow();
    win.once("closed", () => close(1011));
    win.webContents.once("render-process-gone", () => fail());
    win.webContents.once("preload-error", () => fail());
    win.webContents.ipc.on(channel, receive);
    win.loadURL(origin + "/").catch(() => fail());
  }
  socket.pauseVideo = () => {
    if (started && socket.readyState === 1 && !win.isDestroyed())
      win.webContents.send(channel, "pause-video");
  };
  socket.send = (raw) => {
    if (socket.readyState !== 1) return;
    try {
      const message = JSON.parse(raw);
      if (message.type === "session.start") return start(message.session);
      if (message.type === "session.close") return socket.close();
      if (!started) return close(1002);
      const kind =
        message.type === "session.input_audio.append"
          ? "audio"
          : message.type === "local.video"
            ? "video"
            : "event";
      const value =
        kind === "audio"
          ? Buffer.from(message.audio, "base64")
          : kind === "video"
            ? Buffer.from(message.data, "base64")
            : raw;
      socket.bufferedAmount += value.length;
      if (socket.bufferedAmount > 4 * 1024 * 1024) return fail();
      win.webContents.send(channel, kind, value);
    } catch {
      fail();
    }
  };
  socket.close = () => close(1000, true);
  socket.terminate = () => close();
  queueMicrotask(() => {
    if (abort.signal.aborted) return;
    socket.readyState = 1;
    socket.emit("open");
  });
  return socket;
}

module.exports = { createLiveRTC };
