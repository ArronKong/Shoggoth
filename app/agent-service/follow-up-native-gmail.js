"use strict";

const { fail, validText } = require("./condition-watch-protocol");
const { GmailReader, address, mailId } = require("./composio-gmail-watch");
const { FollowUpGmail } = require("./follow-up-gmail");
const { NATIVE_SLUG, nativeSource } = require("./follow-up-events");

const denied = () => fail("WATCH_SOURCE_DENIED");
const metadata = "id,threadId,historyId,internalDate,labelIds,payload(headers)";
const sameRoute = (binding, current) =>
  binding?.scope === current.scope &&
  ["triggerId", "accountId", "userId", "provider", "mode"].every(
    (key) => binding[key] === undefined || binding[key] === current[key],
  );

const contentKey = Symbol("verified content");
const partFields = "mimeType,filename,headers,body(size,data,attachmentId)";
const contentFields =
  "id,threadId,historyId,internalDate,labelIds,payload(" +
  partFields +
  ",parts(" +
  partFields +
  ",parts(" +
  partFields +
  ")))";

// Accept one unambiguous inline plaintext body. Never dereference attachments,
// descend into forwarded messages or use a snippet as a substitute.
function inlineText(payload) {
  const candidates = [];
  const visit = (part, depth) => {
    if (
      !part ||
      part.filename ||
      part.body?.attachmentId ||
      depth > 2 ||
      !Array.isArray(part.headers) ||
      part.headers.some(
        (h) => /^content-disposition$/iu.test(h?.name) && !/^inline(?:\s*;|$)/iu.test(h.value),
      )
    )
      return;
    if (/^multipart\/(?:alternative|mixed|related)$/iu.test(part.mimeType)) {
      if (Array.isArray(part.parts)) for (const child of part.parts) visit(child, depth + 1);
    } else if (part.mimeType === "text/plain") candidates.push(part.body);
  };
  visit(payload, 0);
  const invalid = () => fail("WATCH_MAIL_EVIDENCE");
  if (candidates.length !== 1) invalid();
  const { data, size } = candidates[0] ?? {};
  if (typeof data !== "string" || !/^[\w-]+={0,2}$/u.test(data) || size > 96000) invalid();
  const bytes = Buffer.from(data, "base64url");
  try {
    if (bytes.length !== size || bytes.toString("base64url") !== data.replace(/=+$/u, ""))
      invalid();
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    invalid();
  } finally {
    bytes.fill(0);
  }
}

// Scans and previews stay metadata-only. Only a readContent call may bind a
// single message ID to the full message operation, after live OAuth checks.
function createNativeGmailReader(get, contentId) {
  return new GmailReader(async (operation, args) => {
    if (args?.user_id !== "me") denied();
    switch (operation) {
      case "GMAIL_GET_PROFILE":
        return get("profile");
      case "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID":
        if (args.format === "full" && mailId(contentId) && args.message_id === contentId) {
          const raw = await get(
            "messages/" +
              contentId +
              "?" +
              new URLSearchParams({ format: "full", fields: contentFields }),
          );
          if (raw?.id !== contentId) denied();
          return { ...raw, messageText: inlineText(raw.payload) };
        }
        if (!mailId(args.message_id) || args.format !== "metadata") denied();
        return get(
          "messages/" +
            args.message_id +
            "?" +
            new URLSearchParams({ format: "metadata", fields: metadata }),
        );
      case "GMAIL_FETCH_MESSAGE_BY_THREAD_ID":
        if (!mailId(args.thread_id) || args.page_token !== undefined) denied();
        return get(
          "threads/" +
            args.thread_id +
            "?" +
            new URLSearchParams({ format: "metadata", fields: "id,messages(" + metadata + ")" }),
        );
      case "GMAIL_LIST_HISTORY": {
        if (
          typeof args.start_history_id !== "string" ||
          !/^[1-9]\d{0,29}$/u.test(args.start_history_id) ||
          (args.page_token !== undefined && !validText(args.page_token, 2048))
        )
          denied();
        // The connector's INBOX notifications are only wake-ups. This cursor
        // belongs to the follow-up and covers changes outside INBOX as well.
        const params = new URLSearchParams({
          startHistoryId: args.start_history_id,
          maxResults: "25",
          fields:
            "historyId,nextPageToken,history(id,messagesAdded(message(id,threadId)),messagesDeleted(message(id,threadId)))",
        });
        params.append("historyTypes", "messageAdded");
        params.append("historyTypes", "messageDeleted");
        if (args.page_token) params.set("pageToken", args.page_token);
        return get("history?" + params);
      }
      default:
        denied();
    }
  });
}

class FollowUpNativeGmail extends FollowUpGmail {
  constructor({ connector, now = Date.now }) {
    super({ now });
    this.connector = connector;
  }

  authorized(watch, binding = watch.binding) {
    try {
      if (!nativeSource(watch.definition.source)) return false;
      const route = this.connector.nativeGmailRoute(watch);
      return (
        sameRoute(binding, route.binding) &&
        (!watch.source ||
          (watch.source.scope === route.binding.scope &&
            watch.source.email === address(route.email)))
      );
    } catch {
      return false;
    }
  }

  async access(
    { profileId, account, binding, mail, requireContentScope, [contentKey]: contentId },
    signal,
  ) {
    if (signal?.aborted) fail("WATCH_CANCELED");
    const watch = {
      target: { profileId },
      definition: { source: { kind: "connector_event", slug: NATIVE_SLUG, account } },
    };
    const route = this.connector.nativeGmailRoute(watch);
    if (
      (binding && !sameRoute(binding, route.binding)) ||
      (mail &&
        (!binding || mail.scope !== route.binding.scope || mail.email !== address(route.email)))
    )
      denied();
    const verify = () => {
      if (signal?.aborted) fail("WATCH_CANCELED");
      route.verify();
    };
    const reader = await route.reader(signal, { requireContentScope, contentId });
    const box = await reader.profile();
    verify();
    if (box.email !== address(route.email) || BigInt(box.historyId) < BigInt(route.cursor))
      denied();
    return { binding: route.binding, reader, box, verify };
  }

  async preview(watch, signal) {
    if (!nativeSource(watch.definition.source)) denied();
    const { binding, box } = await this.access(
      {
        profileId: watch.target.profileId,
        account: watch.definition.source.account,
        binding: watch.binding,
      },
      signal,
    );
    return { ...binding, mailbox: { email: box.email } };
  }

  async subscribe(watch, signal, assertCurrent) {
    if (!watch.binding?.scope || typeof assertCurrent !== "function") denied();
    assertCurrent();
    const subscription = await this.preview(watch, signal);
    assertCurrent();
    if (!this.authorized(watch, subscription)) denied();
    return subscription;
  }

  async readContent(input, signal) {
    if (!input.profileId || !input.account || !input.mail || !input.binding?.scope) denied();
    return super.readContent({ ...input, [contentKey]: input.messageId }, signal);
  }
}

module.exports = { FollowUpNativeGmail, createNativeGmailReader };
