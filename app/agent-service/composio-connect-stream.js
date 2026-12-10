"use strict";

const { setTimeout: delay } = require("node:timers/promises");
const { fail } = require("./condition-watch-protocol");

// Composio's consumer CLI uses this authenticated private Pusher channel. Only
// the channel signature is given to Pusher; the user's key stays with Composio.
function connectStream({
  projectId,
  request,
  receive,
  onOnline,
  createClient = (key, options) => {
    const Pusher = require("pusher-js");
    return new Pusher(key, options);
  },
}) {
  const stop = new AbortController();
  const { signal } = stop;
  let online = false,
    resolveReady,
    rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A restored configuration can come online after startup, including after sleep.
  ready.catch(() => {});
  const done = (async () => {
    let retryMs = 1000;
    while (!signal.aborted) {
      let client, channel;
      try {
        const creds = await request("cli/realtime/credentials", { signal });
        signal.throwIfAborted();
        if (
          creds?.project_id !== projectId ||
          !/^[a-zA-Z0-9]{4,128}$/u.test(creds.pusher_key ?? "") ||
          !/^[a-z0-9-]{1,24}$/u.test(creds.pusher_cluster ?? "")
        )
          fail("WATCH_COMPOSIO_SETUP");
        const name = "private-cli-" + projectId;
        client = createClient(creds.pusher_key, {
          cluster: creds.pusher_cluster,
          forceTLS: true,
          disableStats: true,
          enabledTransports: ["ws", "wss"],
          channelAuthorization: {
            customHandler: ({ channelName, socketId }, callback) => {
              if (channelName !== name || signal.aborted) {
                callback(new Error("Channel unavailable"), null);
                return;
              }
              request("cli/realtime/auth", {
                signal,
                body: { channel_name: name, socket_id: socketId },
              })
                .then((result) => {
                  if (!result?.auth || signal.aborted) throw new Error("Channel unavailable");
                  callback(null, { auth: result.auth });
                })
                .catch(() => callback(new Error("Channel unavailable"), null));
            },
          },
        });
        channel = client.subscribe(name);
        await new Promise((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, 15_000);
          const chunks = new Map();
          channel.bind("pusher:subscription_succeeded", () => {
            if (signal.aborted) return;
            clearTimeout(timer);
            online = true;
            retryMs = 1000;
            resolveReady();
            onOnline?.();
          });
          channel.bind("pusher:subscription_error", finish);
          client.connection.bind("state_change", ({ current }) => {
            if (
              ["unavailable", "disconnected", "failed"].includes(current) ||
              (online && current !== "connected")
            )
              finish();
          });
          const deliver = (value) => {
            if (online && !signal.aborted) receive(value);
          };
          channel.bind("trigger_to_client", deliver);
          channel.bind("chunked-trigger_to_client", (piece) => {
            const { id, index, chunk, final } = piece ?? {};
            if (
              !online ||
              signal.aborted ||
              typeof id !== "string" ||
              id.length > 200 ||
              !Number.isInteger(index) ||
              index < 0 ||
              index > 1000 ||
              typeof chunk !== "string" ||
              chunk.length > 16_384
            )
              return;
            const now = Date.now();
            for (const [key, item] of chunks) if (now - item.at > 60_000) chunks.delete(key);
            if (!chunks.has(id) && chunks.size >= 16) chunks.delete(chunks.keys().next().value);
            const item = chunks.get(id) ?? { at: now, parts: new Map(), size: 0, last: null };
            if (!item.parts.has(index)) {
              item.parts.set(index, chunk);
              item.size += Buffer.byteLength(chunk);
            }
            if (item.size > 8 * 1024 * 1024) {
              chunks.delete(id);
              return;
            }
            if (final === true) item.last = index;
            chunks.set(id, item);
            if (item.last === null || item.parts.size !== item.last + 1) return;
            const ordered = [];
            for (let i = 0; i <= item.last; i++) {
              if (!item.parts.has(i)) return;
              ordered.push(item.parts.get(i));
            }
            chunks.delete(id);
            let event;
            try {
              event = JSON.parse(ordered.join(""));
            } catch {
              return;
            }
            deliver(event);
          });
          signal.addEventListener("abort", finish, { once: true });
          if (signal.aborted) finish();
        });
      } catch {
        /* Retry the transport with bounded backoff. */
      } finally {
        online = false;
        channel?.unbind_all();
        client?.connection.unbind("state_change");
        client?.disconnect();
      }
      rejectReady(new Error("Composio realtime connection unavailable"));
      if (!signal.aborted) await delay(retryMs, undefined, { signal, ref: false }).catch(() => {});
      retryMs = Math.min(retryMs * 2, 120_000);
    }
  })();
  return {
    ready,
    get online() {
      return online;
    },
    async close() {
      stop.abort();
      await done;
    },
  };
}

module.exports = { connectStream };
