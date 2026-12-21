"use strict";
// Sandboxed, private renderer with no app IPC bridge, API key or device access.
// Its document and worklet are served by an in-memory Electron protocol handler.
const { ipcRenderer } = require("electron");
const channel = "companion-live-media";
const post = (kind, value) => ipcRenderer.send(channel, kind, value);
const fail = () => post("error");
let peer,
  events,
  audio,
  processor,
  remote,
  video,
  track,
  canvas,
  started,
  decoding,
  pending,
  disconnected;
let current, repaint, report, expiry, stopped;
let generation = 0;

function releaseFrame() {
  clearTimeout(repaint);
  clearTimeout(report);
  current?.close();
  current = null;
}
function stopVideo() {
  generation++;
  pending = null;
  clearTimeout(expiry);
  releaseFrame();
  track?.stop();
  track = null;
}
function stopMedia() {
  if (stopped) return;
  stopped = true;
  pending = null;
  clearTimeout(disconnected);
  stopVideo();
  for (const sender of peer?.getSenders() || []) sender.track?.stop();
  processor?.port.close();
  remote?.pause();
  void audio?.close();
}
async function reportVideo() {
  const stats = await video.sender.getStats();
  stats.forEach((row) => {
    if (row.type === "outbound-rtp" && row.kind === "video")
      post("stats", { framesEncoded: row.framesEncoded, bytesSent: row.bytesSent });
  });
}
function paint() {
  if (!current) return;
  canvas.getContext("2d").drawImage(current, 0, 0, canvas.width, canvas.height);
  track.requestFrame();
  // Live samples the media stream. Keep a static image available while the
  // main process renews it, but never after the capture lease expires.
  report = setTimeout(() => reportVideo().catch(() => {}), 150);
  repaint = setTimeout(paint, 500);
}

async function draw(bytes) {
  // Avoid decoding a backlog when the GPU is busy. Only keep the latest frame.
  releaseFrame();
  pending = { bytes, expires: performance.now() + 4000, generation };
  if (decoding) return;
  decoding = true;
  while (pending) {
    const { bytes: frame, expires, generation: revision } = pending;
    pending = null;
    const bitmap = await createImageBitmap(new Blob([frame], { type: "image/jpeg" }));
    try {
      if (stopped || revision !== generation || pending || performance.now() >= expires) continue;
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(2, Math.round((bitmap.width * scale) / 2) * 2);
      const height = Math.max(2, Math.round((bitmap.height * scale) / 2) * 2);
      if (!canvas) canvas = document.createElement("canvas");
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      canvas.getContext("2d", { alpha: false });
      if (!track) {
        track = canvas.captureStream(0).getVideoTracks()[0];
        track.contentHint = "detail";
        await video.sender.replaceTrack(track);
      }
      if (stopped || revision !== generation || pending || performance.now() >= expires) continue;
      clearTimeout(expiry);
      expiry = setTimeout(stopVideo, expires - performance.now());
      current = bitmap;
      paint();
      post("video");
    } finally {
      if (bitmap !== current) bitmap.close();
    }
  }
  decoding = false;
}

async function start() {
  peer = new RTCPeerConnection();
  peer.onconnectionstatechange = () => {
    clearTimeout(disconnected);
    if (peer.connectionState === "disconnected") disconnected = setTimeout(fail, 4000);
    if (["closed", "failed"].includes(peer.connectionState)) fail();
  };
  audio = new AudioContext({ sampleRate: 24000, latencyHint: "interactive" });
  await audio.audioWorklet.addModule("/processor.js");
  processor = new AudioWorkletNode(audio, "live-audio", {
    outputChannelCount: [1],
    channelCount: 1,
    channelCountMode: "explicit",
  });
  processor.onprocessorerror = fail;
  processor.port.onmessage = ({ data }) =>
    data === "overflow" ? fail() : post("audio", new Uint8Array(data));
  const destination = audio.createMediaStreamDestination();
  processor.connect(destination);
  await audio.resume();
  peer.addTrack(destination.stream.getAudioTracks()[0], destination.stream);
  peer.ontrack = ({ track: incoming }) => {
    if (incoming.kind !== "audio") return;
    const source = new MediaStream([incoming]);
    remote = new Audio();
    remote.muted = true;
    remote.srcObject = source;
    remote.play().catch(fail);
    audio.createMediaStreamSource(source).connect(processor);
  };
  video = peer.addTransceiver("video", { direction: "sendonly" });
  const h264 = RTCRtpSender.getCapabilities("video").codecs.filter(
    (c) => c.mimeType === "video/H264",
  );
  if (!h264.length) return post("unsupported");
  video.setCodecPreferences(h264);
  events = peer.createDataChannel("oai-events");
  events.onclose = () => post("closed");
  events.onerror = fail;
  events.onmessage = ({ data }) => {
    if (typeof data !== "string" || data.length > 1024 * 1024) return fail();
    try {
      const event = JSON.parse(data);
      if (event.type === "session.started") {
        if (video.currentDirection !== "sendonly") return post("unsupported");
        started = true;
      }
      post("event", data);
      if (event.type === "session.closed") post("closed");
    } catch {
      fail();
    }
  };
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  // The HTTP exchange is one-shot. There is no subsequent trickle-ICE channel.
  if (peer.iceGatheringState !== "complete")
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(reject, 10000);
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState !== "complete") return;
        clearTimeout(timeout);
        peer.onicegatheringstatechange = null;
        resolve();
      };
      peer.onicegatheringstatechange();
    });
  post("offer", peer.localDescription.sdp);
}

ipcRenderer.on(channel, (_, kind, data) => {
  try {
    if (stopped) return;
    if (kind === "pause-video") return stopVideo();
    if (kind === "stop") {
      stopMedia();
      if (events.readyState === "open") events.send(JSON.stringify({ type: "session.close" }));
      else post("closed");
      return;
    }
    if (kind === "answer") {
      peer.setRemoteDescription({ type: "answer", sdp: data }).catch(fail);
      return;
    }
    if (!started) return fail();
    if (kind === "audio") {
      const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      processor.port.postMessage(buffer, [buffer]);
    } else if (kind === "video") draw(data).catch(fail);
    else if (kind === "event") events.send(data);
    post("ack", data.length);
  } catch {
    fail();
  }
});
window.addEventListener("DOMContentLoaded", () => start().catch(fail), { once: true });
window.addEventListener(
  "pagehide",
  () => {
    stopMedia();
    peer?.close();
  },
  { once: true },
);
