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
    .update(JSON.stringify([frame.context, frame.frame, frame.focus]))
    .digest("hex");
}

// Handles are in-memory checkpoints for this one scope. A pending utterance,
// function call or interrupted reply must never be resumed as a new request.
function createGeminiSession({ interval = 1050, idleMs = 60000 } = {}) {
  let connection, idleTimer, checkpoint, spare;
  function disconnect(socket) {
    if (socket.readyState === 1) socket.close();
    else if (socket.readyState === 0) socket.terminate();
  }
  function dropSpare() {
    const next = spare;
    spare = null;
    if (!next) return;
    clearTimeout(next.timer);
    disconnect(next.socket);
  }
  function retire(c) {
    if (!c || c !== connection) return;
    connection = null;
    clearTimeout(idleTimer);
    clearTimeout(c.timer);
    c.pending = null;
    c.resolve?.(false);
    disconnect(c.socket);
  }
  function close() {
    checkpoint = null;
    dropSpare();
    retire(connection);
  }
  function preconnect(key, open) {
    // Only overlap the transport handshake. Sending setup or a handle before
    // the active turn is settled could attach two sockets to a live tool.
    if (spare) return;
    let socket;
    try {
      socket = open();
    } catch {
      return;
    }
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const next = (spare = { key, socket });
    const cancel = () => {
      if (spare === next) dropSpare();
    };
    socket.on("error", cancel);
    socket.once("close", cancel);
    next.timer = setTimeout(cancel, 8000);
    next.timer.unref?.();
  }
  function acquire(key, open, { prewarm = false } = {}) {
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
      old.prewarm = prewarm;
      return { socket: old.socket, reused: true };
    }
    retire(old);
    if (spare && (spare.key !== key || spare.socket.readyState > 1)) dropSpare();
    const socket = spare?.socket ?? open();
    const opened = !!spare && socket.readyState === 1;
    clearTimeout(spare?.timer);
    spare = null;
    const handle =
      checkpoint?.key === key && checkpoint.until > Date.now() ? checkpoint.handle : undefined;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    checkpoint = null;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const c = (connection = { key, socket, prewarm, busy: true, sentAt: -Infinity, interval });
    // Let the turn classify the error before disposing of the socket.
    socket.on("error", () => queueMicrotask(() => retire(c)));
    socket.once("close", () => retire(c));
    socket.on("message", (raw) => {
      if (
        connection !== c ||
        (c.busy && !raw.includes('"goAway"') && !raw.includes('"sessionResumptionUpdate"'))
      )
        return;
      try {
        const e = JSON.parse(raw.toString());
        if (e.goAway && !c.expiring) {
          c.expiring = true;
          if (c.prewarm) preconnect(key, open);
        }
        const u = e.sessionResumptionUpdate;
        if (u) {
          checkpoint = null;
          c.candidate =
            u.resumable === true &&
            typeof u.newHandle === "string" &&
            u.newHandle.length > 0 &&
            u.newHandle.length <= 16384
              ? { key, handle: u.newHandle, until: Date.now() + 55 * 60000 }
              : null;
          if (!c.dirty) checkpoint = c.candidate;
        }
        if (!c.busy && (e.error || e.toolCall || e.serverContent?.modelTurn)) close();
      } catch {
        close();
      }
    });
    return { socket, reused: false, opened, handle };
  }
  function begin(socket) {
    if (connection?.socket !== socket) return;
    checkpoint = connection.candidate = null;
    connection.dirty = true;
  }
  function release(socket, keep, recover = false) {
    const c = connection;
    if (!c || c.socket !== socket) return;
    if (!keep || !c.ready) {
      if (!recover || c.dirty) return close();
      return retire(c);
    }
    c.dirty = false;
    checkpoint = c.candidate;
    if (c.expiring) return retire(c);
    clearTimeout(c.timer);
    c.pending = null;
    c.resolve?.(false);
    c.waiting = c.resolve = null;
    c.busy = false;
    idleTimer = setTimeout(close, idleMs);
    idleTimer.unref?.();
  }
  function settle(c, result) {
    c.pending = null;
    c.resolve?.(result);
    c.waiting = c.resolve = null;
  }
  function flush(c) {
    if (connection !== c || !c.ready || !c.pending) return;
    clearTimeout(c.timer);
    const frame = c.pending;
    if (c.socket.readyState !== 1) return retire(c);
    // Never queue a screenful in front of the next burst of audio. "null"
    // explicitly means the image was skipped, not acknowledged by the socket.
    if (c.socket.bufferedAmount >= 256 * 1024) {
      c.interval = Math.min(interval * 4, c.interval * 2);
      if (!frame.optional && c.socket.bufferedAmount > 3 * 1024 * 1024) return retire(c);
      return settle(c, null);
    }
    const delay = c.sentAt + interval - performance.now();
    if (delay > 0) {
      c.timer = setTimeout(() => flush(c), Math.ceil(delay));
      return;
    }
    try {
      if (c.last !== frame.key) {
        c.socket.send(
          JSON.stringify({
            realtimeInput: { video: { mimeType: "image/jpeg", data: frame.data } },
          }),
        );
        c.sentAt = performance.now();
        c.last = frame.key;
      }
      c.interval = Math.max(interval, c.interval / 2);
      settle(c, true);
    } catch {
      retire(c);
    }
  }
  function update(frame, optional = false) {
    const c = connection;
    if (!c?.busy || !frame?.data) return Promise.resolve(false);
    const key = frameKey(frame);
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    if (c.last === key && !c.pending) return Promise.resolve(true);
    c.pending = { key, data: frame.data, optional };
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
    begin,
    release,
    update,
    close,
    get interval() {
      return connection?.interval ?? interval;
    },
    get connected() {
      return !!connection;
    },
  };
}

module.exports = { createGeminiSession, describeScreen, sessionKey };
