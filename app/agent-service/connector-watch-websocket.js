"use strict";

const WebSocket = require("ws");
const { randomUUID } = require("node:crypto");
const { fail } = require("./condition-watch-protocol");

// Home Assistant authenticates after connecting. Tessie authenticates the upgrade.
// Both streams are passive and share the owner's immutable resource selection.
function openWatchSocket(
  row,
  record,
  { signal, ready, deliver, probe = false, WebSocketImpl = WebSocket },
) {
  const tessie = row.provider === "tessie";
  const url = tessie
    ? new URL("wss://streaming.tessie.com/" + encodeURIComponent(row.resource))
    : new URL(record.transport.url);
  if (!tessie) {
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/api/websocket";
    url.search = "";
  }
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const ws = new WebSocketImpl(url, {
      maxPayload: 1024 * 1024,
      followRedirects: false,
      handshakeTimeout: 10_000,
      headers: tessie ? { authorization: "Bearer " + row.secret } : {},
    });
    let authenticated = false,
      failure;
    const disconnect = () => ws.terminate();
    const timer = setTimeout(() => {
      failure = new Error("Connector handshake timed out");
      disconnect();
    }, 15_000);
    timer.unref();
    signal?.addEventListener("abort", disconnect, { once: true });
    const accepted = () => {
      authenticated = true;
      clearTimeout(timer);
      if (probe) ws.close();
      else ready?.();
    };
    if (tessie) ws.once("open", accepted);
    ws.on("message", (bytes, binary) => {
      try {
        if (binary || signal?.aborted) return;
        const body = JSON.parse(bytes);
        if (!body || typeof body !== "object") fail("WATCH_SOURCE_INVALID");
        if (tessie) {
          if (authenticated && !probe) deliver({ id: randomUUID(), data: body });
        } else if (!authenticated) {
          if (body.type === "auth_required")
            ws.send(JSON.stringify({ type: "auth", access_token: row.secret }));
          else if (body.type === "auth_ok") {
            if (probe) accepted();
            else
              ws.send(
                JSON.stringify({ id: 1, type: "subscribe_events", event_type: "state_changed" }),
              );
          } else if (body.type === "result" && body.id === 1 && body.success === true) accepted();
          else if (body.type === "auth_invalid" || body.type === "result")
            fail("WATCH_CONNECTOR_SETUP");
        } else if (
          body.type === "event" &&
          body.id === 1 &&
          body.event?.event_type === "state_changed" &&
          body.event.data?.entity_id === row.resource
        ) {
          const event = body.event,
            data = event.data;
          deliver({ id: [event.context?.id, event.time_fired, data.entity_id].join("|"), data });
        }
      } catch (e) {
        failure = e;
        disconnect();
      }
    });
    ws.on("error", (e) => {
      failure = e;
    });
    ws.once("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", disconnect);
      if (signal?.aborted || (authenticated && probe && !failure)) resolve();
      else reject(failure ?? new Error("Connector stream disconnected"));
    });
  });
}
module.exports = { openWatchSocket };
