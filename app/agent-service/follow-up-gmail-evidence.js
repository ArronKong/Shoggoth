"use strict";

const { fail, fields, validText } = require("./condition-watch-protocol");
const { mailId, normalizeMail, GmailReader } = require("./composio-gmail-watch");

const denied = () => fail("WATCH_SOURCE_DENIED");
const evidence = () => fail("WATCH_MAIL_EVIDENCE");
const MAX_TEXT_BYTES = 96_000,
  MAX_PARTS = 64,
  MAX_DEPTH = 8;

// Gmail returns base64url, optionally padded. Buffer.from alone also accepts
// invalid characters, truncated encodings and non-URL alphabets.
function decode(body, remaining) {
  const data = body?.data;
  if (
    typeof data !== "string" ||
    data.length > 4 * Math.ceil(remaining / 3) ||
    !/^[A-Za-z0-9_-]*={0,2}$/u.test(data) ||
    (data.endsWith("=") && data.length % 4)
  )
    evidence();
  const bytes = Buffer.from(data, "base64url");
  if (
    bytes.length > remaining ||
    (body.size !== undefined && body.size !== bytes.length) ||
    bytes.toString("base64url") !== data.replace(/=+$/u, "")
  )
    evidence();
  try {
    return { size: bytes.length, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    evidence();
  }
}

function originalText(payload) {
  let parts = 0,
    remaining = MAX_TEXT_BYTES,
    plain,
    html;
  function visit(part, depth) {
    if (++parts > MAX_PARTS || depth > MAX_DEPTH || typeof part?.mimeType !== "string") evidence();
    // Never traverse attached messages, even when their children look like
    // ordinary text. No operation is available to fetch external part data.
    if (part.filename || part.body?.attachmentId != null) return;
    const headers = part.headers ?? [];
    if (!Array.isArray(headers)) evidence();
    for (const row of headers) {
      if (typeof row?.name !== "string" || typeof row.value !== "string") evidence();
      const name = row.name.toLowerCase();
      if (
        (name === "content-disposition" && !/^\s*inline\s*(?:;|$)/iu.test(row.value)) ||
        (["content-disposition", "content-type"].includes(name) &&
          /;\s*(?:file)?name\*?\s*=/iu.test(row.value))
      )
        return;
    }
    const mime = part.mimeType.toLowerCase();
    if (mime.startsWith("multipart/")) {
      if (!Array.isArray(part.parts) || part.parts.length > MAX_PARTS - parts) evidence();
      for (const child of part.parts) visit(child, depth + 1);
    } else if (mime === "text/plain" || mime === "text/html") {
      const { size, text } = decode(part.body, remaining);
      remaining -= size;
      if (!text.trim()) return;
      if (mime === "text/plain") plain ??= text;
      else html ??= text;
    }
  }
  visit(payload, 0);
  if (!plain && !html) evidence();
  return plain ?? html;
}

function metadata(raw, threadId) {
  if (
    !mailId(raw?.id) ||
    !mailId(raw.threadId) ||
    !Array.isArray(raw.labelIds) ||
    !Array.isArray(raw.payload?.headers) ||
    !raw.payload.headers.every((row) => typeof row?.name === "string") ||
    !raw.internalDate ||
    raw.messageId != null ||
    raw.message_id != null ||
    raw.thread_id != null
  )
    evidence();
  if (raw.threadId !== threadId) denied();
  // Do not pass snippets, MIME data or provider-generated text downstream.
  const { id, threadId: thread, labelIds, historyId, internalDate, payload } = raw;
  return {
    id,
    threadId: thread,
    labelIds,
    historyId,
    internalDate,
    payload: { headers: payload.headers },
  };
}

function checkHistory(args) {
  if (
    !fields(
      args,
      ["user_id", "start_history_id", "history_types", "max_results"],
      ["page_token"],
    ) ||
    typeof args.start_history_id !== "string" ||
    !/^[1-9]\d{0,31}$/u.test(args.start_history_id) ||
    args.max_results !== 25 ||
    !Array.isArray(args.history_types) ||
    args.history_types.length !== 2 ||
    args.history_types[0] !== "messageAdded" ||
    args.history_types[1] !== "messageDeleted" ||
    (args.page_token !== undefined && !validText(args.page_token, 2048))
  )
    denied();
}

// An incomplete projection may omit headers. A contradictory projection
// must not lend text or a false sender to an otherwise valid Gmail record.
function consistent(raw, item) {
  if (
    raw.error != null ||
    (raw.internalDate != null && String(raw.internalDate) !== String(item.internalDate))
  )
    evidence();
  for (const labels of [raw.labelIds, raw.label_ids]) {
    if (
      labels != null &&
      (!Array.isArray(labels) ||
        ["SENT", "DRAFT", "SPAM"].some(
          (label) => labels.includes(label) !== item.labelIds.includes(label),
        ))
    )
      evidence();
  }
  const headers = raw.payload?.headers;
  if (headers == null) return;
  if (!Array.isArray(headers)) evidence();
  const { header } = require("./follow-up-gmail");
  for (const key of [
    "from",
    "to",
    "cc",
    "bcc",
    "reply-to",
    "message-id",
    "in-reply-to",
    "references",
  ]) {
    const prior = header(raw, key);
    if (prior && prior !== header(item, key)) denied();
  }
}

// An absent Gmail internalDate is the sole compatibility trigger. Never
// substitute the provider's display timestamp, retry a failed operation or
// redirect the read using identifiers returned by an untrusted tool.
function matchesId(expected, ...ids) {
  const present = ids.filter((id) => id != null);
  return mailId(expected) && present.length && present.every((id) => id === expected);
}

function createMetadataReader({ reader, get, originalId, mail }) {
  if (!mailId(originalId) || (mail && (mail.messageId !== originalId || !mailId(mail.threadId))))
    denied();
  const replyId = mail?.replyId;
  const inThread = new Set();
  let threadId = mail?.threadId;
  const messages = new GmailReader(async (operation, args) => {
    const id = args.message_id;
    const raw = await reader.execute(operation, args);
    if (raw?.error != null) evidence();
    if (raw?.internalDate != null) return raw;
    if (id !== originalId && id !== replyId) evidence();
    if (!matchesId(id, raw?.id, raw?.messageId, raw?.message_id)) evidence();
    const claimedThread = raw.threadId ?? raw.thread_id;
    if (claimedThread != null && !matchesId(threadId ?? claimedThread, raw.threadId, raw.thread_id))
      denied();
    const native = await get("messages", id);
    if (native?.id !== id) evidence();
    const item = metadata(native, threadId ?? claimedThread ?? native.threadId);
    consistent(raw, item);
    // Only the original authorized full read can provide body text. Require a
    // matching thread before combining it with the verified Gmail envelope.
    if (args.format === "full") {
      if (!threadId || claimedThread !== threadId) denied();
      item.messageText = raw.messageText ?? raw.message_text;
    }
    return item;
  });
  return Object.freeze({
    profile: () => reader.profile(),
    async message(id, full = false) {
      if (
        typeof full !== "boolean" ||
        (full && (!mail || (id !== originalId && id !== replyId))) ||
        (id !== originalId && id !== replyId && !inThread.has(id))
      )
        denied();
      const data = await messages.message(id, full);
      if (!threadId) threadId = data.threadId ?? data.thread_id;
      return data;
    },
    async execute(operation, args) {
      if (args?.user_id !== "me") denied();
      if (operation === "GMAIL_LIST_HISTORY") {
        if (!mail) denied();
        checkHistory(args);
        return reader.execute(operation, args);
      }
      if (
        operation !== "GMAIL_FETCH_MESSAGE_BY_THREAD_ID" ||
        !mailId(threadId) ||
        args.thread_id !== threadId ||
        !fields(args, ["user_id", "thread_id"], ["page_token"])
      )
        denied();
      const page = await reader.execute(operation, args);
      if (page?.error != null || !Array.isArray(page?.messages)) evidence();
      const named = (page.id ?? page.threadId ?? page.thread_id) != null;
      if (named && !matchesId(threadId, page.id, page.threadId, page.thread_id)) denied();
      const expected = new Map();
      for (const row of page.messages) {
        const id = row?.id ?? row?.messageId ?? row?.message_id;
        if (
          !matchesId(id, row?.id, row?.messageId, row?.message_id) ||
          expected.has(id) ||
          expected.size >= 256
        )
          evidence();
        if (
          (!named || (row.threadId ?? row.thread_id) != null) &&
          !matchesId(threadId, row.threadId, row.thread_id)
        )
          denied();
        expected.set(id, row);
        inThread.add(id);
      }
      // Never stitch an unpaged native thread into a provider paged scan.
      if (
        args.page_token != null ||
        page.nextPageToken != null ||
        page.next_page_token != null ||
        !page.messages.some((row) => row.internalDate == null)
      )
        return page;
      const native = await get("threads", threadId);
      if (native?.id !== threadId || native.threadId != null || native.thread_id != null) denied();
      if (
        !Array.isArray(native.messages) ||
        !native.messages.length ||
        native.messages.length > 256 ||
        native.nextPageToken != null ||
        native.next_page_token != null
      )
        evidence();
      const rows = native.messages.map((row) => metadata(row, threadId));
      for (const row of rows) {
        if (expected.has(row.id)) consistent(expected.get(row.id), row);
        expected.delete(row.id);
      }
      if (expected.size) evidence();
      return { id: threadId, messages: rows };
    },
  });
}

// Only the pinned C04 transport supplies get(). Preserve the scanner's
// original, envelope, reply and coverage checks in follow-up-gmail.js.
function createEvidenceReader({ get, reader, originalId, threadId }) {
  if (
    !mailId(originalId) ||
    !mailId(threadId) ||
    typeof get !== "function" ||
    typeof reader?.profile !== "function" ||
    typeof reader.execute !== "function"
  )
    denied();

  return Object.freeze({
    profile: () => reader.profile(),
    async message(id, full = false) {
      if (id !== originalId || typeof full !== "boolean") denied();
      const raw = await get("messages/" + originalId + "?format=" + (full ? "full" : "metadata"));
      if (raw?.id !== originalId) evidence();
      const item = metadata(raw, threadId);
      const data = normalizeMail(full ? { ...item, messageText: originalText(raw.payload) } : item);
      if (!data.receivedAt || data.inbox === null || (full && !data.mailBody)) evidence();
      delete data.messageText;
      return data;
    },
    async execute(operation, args) {
      if (args?.user_id !== "me") denied();
      if (operation === "GMAIL_LIST_HISTORY") {
        checkHistory(args);
        return reader.execute(operation, args);
      }
      if (
        operation !== "GMAIL_FETCH_MESSAGE_BY_THREAD_ID" ||
        !fields(args, ["user_id", "thread_id"]) ||
        args.thread_id !== threadId
      )
        denied();
      const page = await get("threads/" + threadId + "?format=metadata");
      if (page?.id !== threadId || page.threadId != null || page.thread_id != null) denied();
      if (
        !Array.isArray(page.messages) ||
        !page.messages.length ||
        page.messages.length > 256 ||
        page.nextPageToken != null ||
        page.next_page_token != null
      )
        evidence();
      return { id: threadId, messages: page.messages.map((raw) => metadata(raw, threadId)) };
    },
  });
}

module.exports = { createEvidenceReader, createMetadataReader };
