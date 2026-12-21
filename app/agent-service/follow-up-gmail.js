"use strict";

const { digest, fail, literalText, validText } = require("./condition-watch-protocol");
const { SLUG, mailId } = require("./composio-gmail-watch");

// No mailbox search, INBOX filter, trigger mutation or model calls. Push is only
// a wake-up hint. Decisions use Gmail records fetched through the bound account.
const cursor = (value) => typeof value === "string" && /^[1-9]\d{0,31}$/u.test(value);
const evidence = () => fail("WATCH_MAIL_EVIDENCE");
const denied = () => fail("WATCH_SOURCE_DENIED");
const MAX_PAGES = 128,
  MAX_MESSAGES = 256;

function uniqueId(...ids) {
  const present = ids.filter((id) => id != null);
  if (!mailId(present[0]) || present.some((id) => id !== present[0])) evidence();
  return present[0];
}

function mailbox(value) {
  if (!validText(value, 512)) return null;
  // Conservative subset. Do not silently pick the last address of a list.
  const text = value.trim();
  const address = text.match(/^(?:"[^"<>]*"|[^<>,;@"]*)\s*<([^<>]+)>$/u)?.[1] ?? text;
  return address.length <= 254 && /^[a-z0-9._%+'-]+@[a-z0-9.-]+$/iu.test(address)
    ? address.toLowerCase()
    : null;
}

function header(raw, name) {
  const values = raw?.payload?.headers?.filter((row) => row?.name?.toLowerCase?.() === name);
  if (!values?.length) return "";
  if (values.length !== 1 || typeof values[0].value !== "string") evidence();
  return values[0].value.replace(/\r?\n[ \t]+/gu, " ").trim();
}

function metadata(raw, id) {
  if (uniqueId(raw?.messageId, raw?.message_id, raw?.id) !== id) evidence();
  const threadId = uniqueId(raw.threadId, raw.thread_id);
  const labels = raw.labelIds ?? raw.label_ids;
  const at = Number(raw.internalDate);
  // Composio messageTimestamp, RFC Date and delivery time have different
  // semantics. None can fill a missing Gmail internalDate.
  if (
    !Array.isArray(labels) ||
    !labels.every((s) => typeof s === "string") ||
    !Array.isArray(raw.payload?.headers) ||
    !raw.payload.headers.every((row) => typeof row?.name === "string") ||
    !["string", "number"].includes(typeof raw.internalDate) ||
    !/^\d{13}$/u.test(String(raw.internalDate)) ||
    !Number.isSafeInteger(at)
  )
    evidence();
  return {
    id,
    threadId,
    labels,
    at,
    from: mailbox(header(raw, "from")),
    subject: header(raw, "subject"),
    reference: header(raw, "message-id"),
  };
}

function original(raw, id, email, selected) {
  const msg = metadata(raw, id);
  if (msg.from !== email || !msg.labels.includes("SENT") || msg.labels.includes("DRAFT")) denied();
  const fields = ["to", "cc", "bcc"].map((name) => header(raw, name)).filter(Boolean);
  if (fields.some((field) => !validText(field, 4096))) evidence();
  const targets = fields
    .flatMap((value) => value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u))
    .map(mailbox);
  const recipient = selected == null && targets.length === 1 ? targets[0] : mailbox(selected);
  if (!recipient || recipient === email || targets.includes(null) || !targets.includes(recipient))
    denied();
  if (!validText(msg.subject, 1024) || !/^<[^<>\s]{1,500}>$/u.test(msg.reference)) evidence();
  // Keep a digest for subsequent reads, never a copy of the other recipients.
  return {
    email,
    messageId: id,
    threadId: msg.threadId,
    recipient,
    subject: literalText(msg.subject, 180),
    sentAt: msg.at,
    reference: msg.reference,
    envelope: digest([
      email,
      id,
      msg.threadId,
      msg.reference,
      msg.at,
      msg.subject,
      targets,
      header(raw, "reply-to"),
    ]),
  };
}

function verifyOriginal(raw, mail) {
  const current = original(raw, mail.messageId, mail.email, mail.recipient);
  if (Object.keys(current).some((key) => current[key] !== mail[key])) denied();
}

function classify(raw, msg, mail) {
  if (msg.threadId !== mail.threadId) denied();
  if (msg.id === mail.messageId) {
    verifyOriginal(raw, mail);
    return {};
  }
  if (msg.reference === mail.reference) return { reason: "duplicate_reference" };
  if (
    msg.at < mail.sentAt ||
    msg.labels.includes("DRAFT") ||
    msg.labels.includes("SENT") ||
    msg.from === mail.email
  )
    return {};
  if (!msg.from) return { reason: "sender_unknown" };
  if (
    /^(?:mailer-daemon|postmaster)@/iu.test(msg.from) ||
    header(raw, "return-path") === "<>" ||
    /multipart\/report|delivery-status/iu.test(header(raw, "content-type"))
  )
    return { reason: "bounce" };
  if (msg.from !== mail.recipient) return {};
  if (
    msg.labels.includes("SPAM") ||
    /^(?:auto(?:matic)?[ -]?reply|out of office|自动回复|已读回执)\s*[:：]/iu.test(msg.subject) ||
    /^(?!no(?:\s*;|$)).+/iu.test(header(raw, "auto-submitted")) ||
    /bulk|junk|list|auto_reply/iu.test(header(raw, "precedence")) ||
    ["x-autoreply", "x-autorespond", "x-auto-response"].some((key) => header(raw, key))
  )
    return { reason: "automated" };
  // Only direct replies. A reference somewhere in an ancestor list is not
  // enough to choose between branches of a conversation.
  const refs = header(raw, "references");
  if (
    header(raw, "in-reply-to") !== mail.reference ||
    (refs && refs.split(/\s+/u).at(-1) !== mail.reference)
  )
    return { reason: "branch" };
  return {
    reply: {
      messageId: msg.id,
      threadId: msg.threadId,
      sender: msg.from,
      receivedAt: msg.at,
      subject: literalText(msg.subject, 180),
    },
  };
}

function advance(progress, page) {
  const token = page.nextPageToken ?? page.next_page_token;
  if (token != null && token !== "") {
    if (!validText(token, 2048) || token === progress.token || ++progress.pages > MAX_PAGES)
      evidence();
    progress.token = token;
    return true;
  }
  delete progress.token;
  return false;
}

async function historyPage(reader, mail, progress) {
  const page = await reader.execute("GMAIL_LIST_HISTORY", {
    user_id: "me",
    start_history_id: mail.historyId,
    history_types: ["messageAdded", "messageDeleted"],
    max_results: 25,
    ...(progress.token && { page_token: progress.token }),
  });
  if (
    !cursor(page?.historyId) ||
    BigInt(page.historyId) < BigInt(progress.upper) ||
    (page.history != null && !Array.isArray(page.history))
  )
    evidence();
  for (const row of page.history ?? []) {
    if (
      !cursor(row?.id) ||
      BigInt(row.id) <= BigInt(progress.last ?? mail.historyId) ||
      BigInt(row.id) > BigInt(page.historyId)
    )
      evidence();
    progress.last = row.id;
    if (!row.messagesAdded && !row.messagesDeleted) evidence();
    for (const kind of ["messagesAdded", "messagesDeleted"]) {
      if (row[kind] != null && !Array.isArray(row[kind])) evidence();
      for (const event of row[kind] ?? []) {
        const message = event?.message;
        // Do not dereference mail outside the selected thread.
        if (!mailId(message?.threadId) || !mailId(message.id)) evidence();
        if (message.threadId !== mail.threadId) continue;
        if (message.id === mail.messageId && kind === "messagesAdded") progress.anchor = true;
        if (mail.needsAnchor && !progress.anchor) continue;
        if (!progress.ids.includes(message.id)) progress.ids.push(message.id);
        if (progress.ids.length > MAX_MESSAGES) evidence();
      }
    }
  }
  return advance(progress, page);
}

async function threadPage(reader, mail, progress) {
  const page = await reader.execute("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", {
    user_id: "me",
    thread_id: mail.threadId,
    ...(progress.token && { page_token: progress.token }),
  });
  if (!Array.isArray(page?.messages) || !page.messages.length) evidence();
  if (
    (page.id || page.threadId || page.thread_id) &&
    uniqueId(page.id, page.threadId, page.thread_id) !== mail.threadId
  )
    denied();
  for (let raw of page.messages) {
    const id = uniqueId(raw?.messageId, raw?.message_id, raw?.id);
    if (raw.threadId || raw.thread_id) {
      if (uniqueId(raw.threadId, raw.thread_id) !== mail.threadId) denied();
    } else if (!page.id && !page.threadId && !page.thread_id) evidence();
    if (progress.seen.includes(id) || progress.seen.length >= MAX_MESSAGES) evidence();
    progress.seen.push(id);
    if (
      !raw.internalDate ||
      (!raw.threadId && !raw.thread_id) ||
      !Array.isArray(raw.payload?.headers) ||
      !header(raw, "from") ||
      !(raw.labelIds ?? raw.label_ids)
    )
      raw = await reader.message(id);
    const msg = metadata(raw, id);
    const { reply, reason } = classify(raw, msg, mail);
    if (reply && (!progress.reply || reply.receivedAt < progress.reply.receivedAt))
      progress.reply = reply;
    if (reason) {
      if (reason === "duplicate_reference" || !progress.reason) progress.reason = reason;
      progress.unresolved ??= [];
      progress.unresolved.push(id);
    }
    if (
      progress.initial &&
      msg.at < mail.sentAt &&
      cursor(raw.historyId) &&
      BigInt(raw.historyId) < BigInt(progress.lower)
    )
      progress.lower = raw.historyId;
  }
  return advance(progress, page);
}

function scan(upper, startedAt, phase) {
  return { upper, startedAt, phase, pages: 0, ids: [], seen: [] };
}

class FollowUpGmail {
  constructor({ composio, now = Date.now, evidenceReader, supplementMetadata = false }) {
    this.composio = composio;
    this.now = now;
    this.evidenceReader = evidenceReader;
    this.supplementMetadata = supplementMetadata;
  }

  async access({ profileId, account, binding, mail, messageId }, signal) {
    if (signal?.aborted) fail("WATCH_CANCELED");
    const watch = {
      target: { profileId },
      definition: { source: { kind: "composio_trigger", slug: SLUG, account, config: {} } },
      binding,
      mailSync: mail,
    };
    if (!mail) watch.binding = await this.composio.preview(watch, signal);
    else if (!binding || mail.scope !== binding.scope || !this.composio.authorized(watch)) denied();
    const standard = this.composio.gmail(watch, signal);
    const profile = mail ? await this.composio.verifyGmailAccess(watch, signal) : null;
    const box = profile ?? (await standard.profile());
    if (
      !cursor(box.historyId) ||
      (mail && mail.email !== box.email) ||
      !this.composio.authorized(watch)
    )
      denied();
    const reader = this.evidenceReader
      ? await this.evidenceReader({
          profileId,
          account,
          binding: watch.binding,
          reader: standard,
          signal,
        })
      : this.supplementMetadata && this.composio.followUpMetadataReader
        ? this.composio.followUpMetadataReader(
            watch,
            signal,
            standard,
            mail?.messageId ?? messageId,
          )
        : standard;
    return {
      reader,
      box,
      binding: watch.binding,
      verify: () => {
        if (signal?.aborted) fail("WATCH_CANCELED");
        if (!this.composio.authorized(watch)) denied();
      },
    };
  }

  async bind(
    { profileId, account, messageId, recipient, fromNow = false, onReply, ifNoReply },
    signal,
  ) {
    if (!mailId(messageId) || typeof fromNow !== "boolean") fail();
    const startedAt = this.now();
    const { reader, box, binding, verify } = await this.access(
      {
        profileId,
        account,
        messageId,
        requireContentScope: onReply === "analyze" || ifNoReply === "draft",
      },
      signal,
    );
    const raw = await reader.message(messageId);
    const mail = {
      ...original(raw, messageId, box.email, recipient),
      scope: binding.scope,
      historyId: box.historyId,
      fromNow,
    };
    if (mail.sentAt > this.now()) evidence();
    const progress = {
      ...scan(box.historyId, startedAt, "thread"),
      initial: true,
      lower: box.historyId,
    };
    if (await threadPage(reader, mail, progress)) mail.progress = progress;
    else this.initial(mail, progress);
    if ((await reader.profile()).email !== mail.email) denied();
    verify();
    const reply =
      mail.progress || progress.reason === "duplicate_reference" ? null : (progress.reply ?? null);
    if (reply) mail.replyId = reply.messageId;
    if (progress.reason) mail.pending = progress.unresolved;
    return { binding, mail, reply, reason: reply ? null : (progress.reason ?? mail.gap ?? null) };
  }

  initial(mail, progress) {
    if (!progress.seen.includes(mail.messageId)) evidence();
    if (mail.fromNow) return;
    // A message's own historyId is the *last modification*, not its send
    // event. A prior thread cursor is useful only if replay proves the add.
    if (progress.lower === mail.historyId) mail.gap = "history_gap";
    else {
      mail.historyId = progress.lower;
      mail.needsAnchor = true;
    }
  }

  async check(input, signal) {
    const { deadlineAt, force = false } = input;
    const startedAt = this.now();
    const mail = structuredClone(input.mail);
    if (!Number.isSafeInteger(deadlineAt) || deadlineAt <= mail?.sentAt || !cursor(mail?.historyId))
      fail();
    const { reader, box, verify } = await this.access(input, signal);
    const result = (status, reason = null, reply = null) => {
      verify();
      return {
        status,
        reason,
        reply,
        mail,
        checkedAt: ["more", "unverified"].includes(status) ? null : startedAt,
      };
    };
    const changed = box.historyId !== mail.historyId;
    if (BigInt(box.historyId) < BigInt(mail.progress?.upper ?? mail.historyId)) evidence();
    if (
      !force &&
      !changed &&
      !mail.progress &&
      !mail.gap &&
      !mail.pending &&
      !mail.replyId &&
      startedAt < deadlineAt
    )
      return result("waiting");
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const progress = (mail.progress ??= scan(
      box.historyId,
      startedAt,
      changed && !mail.gap ? "history" : "thread",
    ));
    try {
      if (progress.phase === "history") {
        if (await historyPage(reader, mail, progress)) return result("more");
        progress.phase = "thread";
      }
      if (await threadPage(reader, mail, progress)) return result("more");
    } catch (error) {
      if (error.code === "WATCH_MAIL_PAGE_EXPIRED") {
        delete mail.progress;
        if (progress.initial)
          mail.progress = {
            ...scan(mail.historyId, startedAt, "thread"),
            initial: true,
            lower: mail.historyId,
          };
        mail.pending ??= [];
        if (mail.pageExpired) return result("unverified", "page_expired");
        mail.pageExpired = true;
        return result("more");
      }
      if (error.code !== "WATCH_GMAIL_HISTORY_EXPIRED") throw error;
      mail.gap = "history_expired";
      delete mail.progress;
      return result("more");
    }
    delete mail.progress;
    delete mail.pageExpired;
    if (progress.initial) this.initial(mail, progress);
    if (!progress.seen.includes(mail.messageId)) evidence();
    // A page may have been persisted before the machine slept. Don't
    // declare absence until a post-deadline scan has caught up.
    const current = await reader.profile();
    if (current.email !== mail.email || BigInt(current.historyId) < BigInt(progress.upper))
      denied();
    if (progress.reply && progress.reason !== "duplicate_reference") {
      mail.replyId = progress.reply.messageId;
      return result(
        progress.reply.receivedAt <= deadlineAt ? "replied" : "late",
        null,
        progress.reply,
      );
    }
    const missing = new Set(
      [...(mail.pending ?? []), ...progress.ids].filter((id) => !progress.seen.includes(id)),
    );
    if (mail.replyId || missing.size) progress.reason ??= "message_missing";
    if (mail.needsAnchor && !progress.initial && !progress.anchor) mail.gap = "history_gap";
    if (mail.gap || progress.reason) {
      mail.pending = [...missing, ...(progress.unresolved ?? [])];
      if (mail.pending.length > MAX_MESSAGES) evidence();
      return result("unverified", progress.reason ?? mail.gap);
    }
    if (progress.initial) return result("more");
    delete mail.pending;
    delete mail.needsAnchor;
    mail.historyId = progress.upper;
    const now = this.now();
    if (
      current.historyId !== progress.upper ||
      (progress.startedAt < deadlineAt && now >= deadlineAt)
    )
      return result("more");
    return result(startedAt >= deadlineAt && now >= deadlineAt ? "unanswered" : "waiting");
  }

  async readContent(input, signal) {
    const { mail, messageId } = input;
    if (!mailId(messageId) || (messageId !== mail.messageId && messageId !== mail.replyId))
      denied();
    const { reader, verify } = await this.access(input, signal);
    const raw = await reader.message(messageId, true);
    if (messageId === mail.messageId) verifyOriginal(raw, mail);
    else if (!classify(raw, metadata(raw, messageId), mail).reply) denied();
    if ((await reader.profile()).email !== mail.email) denied();
    verify();
    return raw.mailBody;
  }
}

module.exports = { FollowUpGmail, original, verifyOriginal, header, mailbox };
