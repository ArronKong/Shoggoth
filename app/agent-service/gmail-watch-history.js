"use strict";

const { fail } = require("./condition-watch-protocol");

const base = "https://gmail.googleapis.com/gmail/v1/users/me/";
const historyId = (s) => typeof s === "string" && /^\d{1,30}$/u.test(s);
const later = (a, b) => BigInt(a) > BigInt(b);
const DAY = 86_400_000;
class GmailWatchHistory {
  constructor({ fetchImpl = fetch, now = Date.now }) {
    this.fetch = fetchImpl;
    this.now = now;
  }
  async #client(gmail, signal) {
    const options = {
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
        : AbortSignal.timeout(10_000),
    };
    const auth = await this.fetch("https://oauth2.googleapis.com/token", {
      ...options,
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: gmail.clientId,
        client_secret: gmail.clientSecret,
        refresh_token: gmail.refreshToken,
      }),
    });
    if (!auth.ok) fail("WATCH_CONNECTOR_SETUP");
    const { access_token: token } = await auth.json();
    if (typeof token !== "string" || !token.length) fail("WATCH_CONNECTOR_SETUP");
    return async (path, body, allowMissing = false) => {
      const response = await this.fetch(base + path, {
        ...options,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
        headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      });
      if (response.status === 404 && allowMissing) return null;
      if (response.status === 404 && path.startsWith("history?"))
        fail("WATCH_GMAIL_HISTORY_EXPIRED");
      if (!response.ok)
        fail(
          [401, 403].includes(response.status)
            ? "WATCH_CONNECTOR_SETUP"
            : "WATCH_SOURCE_UNAVAILABLE",
        );
      return response.json();
    };
  }
  async renew(row, signal) {
    const api = await this.#client(row.gmail, signal);
    const profile = await api("profile");
    if (profile.emailAddress !== row.gmail.email) fail("WATCH_CONNECTOR_SETUP");
    const sub = await api("watch", {
      topicName: row.gmail.topic,
      labelIds: ["INBOX"],
      labelFilterBehavior: "INCLUDE",
    });
    const expiry = Number(sub.expiration);
    if (!historyId(sub.historyId) || !Number.isSafeInteger(expiry) || expiry <= this.now())
      fail("WATCH_CONNECTOR_EVENT");
    return { cursor: row.cursor || sub.historyId, gmailExpiresAt: expiry };
  }
  nextRenewal(row) {
    return row.gmailExpiresAt - DAY;
  }
  async receive(row, notification, deliver, signal) {
    const { emailAddress, historyId: target } = notification;
    if (!historyId(target) || emailAddress !== row.gmail.email) fail("WATCH_SOURCE_DENIED");
    if (!later(target, row.cursor)) return row.cursor;
    const api = await this.#client(row.gmail, signal);
    const seen = new Set(),
      pages = new Set();
    let cursor = row.cursor,
      pageToken;
    do {
      const params = new URLSearchParams({
        startHistoryId: row.cursor,
        historyTypes: "messageAdded",
        labelId: "INBOX",
        maxResults: "100",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await api("history?" + params);
      if (!Array.isArray(page.history ?? []) || !historyId(page.historyId))
        fail("WATCH_SOURCE_INVALID");
      for (const h of page.history ?? [])
        for (const item of h.messagesAdded ?? []) {
          const id = item.message?.id;
          if (typeof id !== "string" || !/^[\w-]{1,128}$/u.test(id)) fail("WATCH_SOURCE_INVALID");
          if (seen.has(id)) continue;
          seen.add(id);
          const message = await api(
            "messages/" +
              id +
              "?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date",
            null,
            true,
          );
          if (!message) continue;
          if (message.id !== id) fail("WATCH_SOURCE_INVALID");
          const header = (name) =>
            message.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value;
          const data = {
            id,
            threadId: message.threadId,
            subject: header("subject"),
            sender: header("from"),
            date: header("date"),
            snippet: message.snippet,
          };
          const timestamp = Number(message.internalDate);
          await deliver({
            slug: "GMAIL_NEW_MESSAGE",
            id,
            data,
            ...(Number.isSafeInteger(timestamp) && timestamp > 0 ? { occurredAt: timestamp } : {}),
          });
        }
      if (later(page.historyId, cursor)) cursor = page.historyId;
      pageToken = page.nextPageToken;
      if (pageToken && (typeof pageToken !== "string" || pages.has(pageToken)))
        fail("WATCH_SOURCE_INVALID");
      pages.add(pageToken);
    } while (pageToken);
    return cursor;
  }
}
module.exports = { GmailWatchHistory };
