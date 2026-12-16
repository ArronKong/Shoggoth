"use strict";
const { createHash } = require("node:crypto");
const { checkedVoiceText } = require("./desktop-companion-context");

// All state belongs to one open Companion panel. Each utterance still has a
// separate transcript, abort controller, tool IDs, grants and playback queue.
const digest = (s) => createHash("sha256").update(s).digest("hex");
function sessionKey(profile, direct, context) {
  // History grows as the socket answers. Re-seed it only after a reconnect.
  const { history, ...settings } = context ?? {};
  return digest(JSON.stringify([profile, direct, settings, new Date().toDateString()]));
}
function describeScreen(frame, key) {
  if (!Array.isArray(frame.windows)) return;
  const clean = (s, limit) => {
    if (
      typeof s !== "string" ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
      /[\\/\u0000-\u001f\u202a-\u202e\u2066-\u2069]|[\w.+-]+@[\w.-]+\./u.test(s)
    )
      return "";
    return Array.from(checkedVoiceText(s, key)).slice(0, limit).join("");
  };
  const windows = [];
  const frontmost = clean(frame.windows[0]?.app, 64);
  for (const entry of frame.windows.slice(0, 20)) {
    const app = clean(entry?.app, 64),
      title = clean(entry?.title, 96);
    if (!app) continue;
    windows.push({ app, ...(title && title !== app && { title }) });
  }
  if (windows.length) return { ...(frontmost && { frontmost }), visible: windows };
}
function frameKey(frame) {
  return createHash("sha256")
    .update(frame.data)
    .update(JSON.stringify([frame.context, frame.frame]))
    .digest("hex");
}

// Keep only the newest checked image while the provider's video slot is busy.
// A close cancels pending sends. Frames are never copied to a new connection.
function createGeminiSession({ interval = 1050, idleMs = 60000 } = {}) {
  let connection, idleTimer;
  function close() {
    clearTimeout(idleTimer);
    const old = connection;
    connection = null;
    if (!old) return;
    clearTimeout(old.timer);
    old.pending = null;
    old.resolve?.(false);
    if (old.socket.readyState === 1) old.socket.close();
    else if (old.socket.readyState === 0) old.socket.terminate();
  }
  function acquire(key, open) {
    const old = connection;
    clearTimeout(idleTimer);
    if (
      old?.ready &&
      !old.busy &&
      old.key === key &&
      old.socket.readyState === 1 &&
      !old.expiring
    ) {
      old.busy = true;
      return { socket: old.socket, reused: true };
    }
    close();
    const socket = open();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const conn = (connection = { key, socket, busy: true, sentAt: -Infinity });
    const retire = () => {
      if (connection === conn) close();
    };
    socket.on("error", retire);
    socket.once("close", retire);
    // Between utterances no handler may start a tool or a reply.
    socket.on("message", (raw) => {
      if (connection !== conn || (conn.busy && !raw.includes('"goAway"'))) return;
      try {
        const e = JSON.parse(raw.toString());
        if (e.goAway) conn.expiring = true;
        if (!conn.busy && (e.error || e.toolCall || e.serverContent?.modelTurn)) retire();
      } catch {
        retire();
      }
    });
    return { socket, reused: false };
  }
  function release(socket, keep) {
    const c = connection;
    if (!c || c.socket !== socket) return;
    if (!keep || !c.ready || c.expiring) return close();
    clearTimeout(c.timer);
    c.pending = null;
    c.resolve?.(false);
    c.waiting = c.resolve = null;
    c.busy = false;
    idleTimer = setTimeout(close, idleMs);
    idleTimer.unref?.();
  }
  function flush(c) {
    if (connection !== c || !c.ready || !c.pending) return;
    const delay = c.sentAt + interval - performance.now();
    clearTimeout(c.timer);
    if (delay > 0) {
      c.timer = setTimeout(() => flush(c), Math.ceil(delay));
      return;
    }
    const frame = c.pending;
    c.pending = null;
    try {
      if (c.socket.readyState !== 1 || c.socket.bufferedAmount > 3 * 1024 * 1024) return close();
      if (c.last !== frame.key) {
        c.socket.send(
          JSON.stringify({
            realtimeInput: { video: { mimeType: "image/jpeg", data: frame.data } },
          }),
        );
        c.sentAt = performance.now();
        c.last = frame.key;
      }
      c.resolve?.(true);
      c.waiting = c.resolve = null;
    } catch {
      close();
    }
  }
  function update(frame) {
    const c = connection;
    if (!c?.busy || !frame?.data) return Promise.resolve(false);
    const key = frameKey(frame);
    if (c.last === key && !c.pending) return Promise.resolve(true);
    c.pending = { key, data: frame.data };
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const waiting = (c.waiting ??= new Promise((resolve) => {
      c.resolve = resolve;
    }));
    flush(c);
    return waiting;
  }
  function ready(socket) {
    if (connection?.socket !== socket) return;
    connection.ready = true;
    flush(connection);
  }
  return {
    acquire,
    ready,
    release,
    update,
    close,
    get connected() {
      return !!connection;
    },
  };
}

module.exports = { createGeminiSession, describeScreen, sessionKey };
