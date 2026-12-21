"use strict";

// Only the event receiver creates references. An Agent never supplies a
// mailbox, a URL, a path or a provider attachment ID to the reader.
const { digest, fail } = require("./condition-watch-protocol");
const { isGmail, mailId, normalizeMail } = require("./composio-gmail-watch");
const { agentlyByteCount } = require("./agently-mail-skill-runtime");
const files = require("./agent-file-protocol");
const MAIL_RESPONSE_BYTES = 4 * Math.ceil(files.MAX_FILE_BYTES / 3) + 2 * 1024 * 1024;
const invalid = () => fail("WATCH_MAIL_EVIDENCE");
const denied = () => fail("WATCH_SOURCE_DENIED");
const agentId = (id) => typeof id === "string" && /^msg_[A-Za-z0-9_-]{1,252}$/u.test(id);

function mailProvider(watch) {
  const source = watch.definition.source,
    provider = watch.binding?.provider;
  if (isGmail(source)) return "composio-gmail";
  if (source.kind !== "connector_event") return null;
  if (source.slug === "NEW_MAIL" && provider === "agently-mail") return provider;
  if (source.slug === "GMAIL_NEW_MESSAGE" && provider === "google-workspace") return provider;
  return null;
}
function mailResourceRef(watch, data) {
  const provider = mailProvider(watch),
    scope = watch.binding?.scope;
  if (!provider || !scope) return null;
  const id =
    provider === "agently-mail"
      ? data?.message?.message_id
      : provider === "composio-gmail"
        ? data?.gmailId
        : data?.id;
  if (!(provider === "agently-mail" ? agentId(id) : mailId(id))) return null;
  return { id, scope, provider };
}

async function readWatchMail(watch, evidence, { connectors, composio, signal, assertCurrent }) {
  const provider = mailProvider(watch);
  // Composio history reconciliation already persists a verified mail ID.
  const ref =
    evidence.resource ??
    (provider === "composio-gmail" ? mailResourceRef(watch, { gmailId: evidence.mail?.id }) : null);
  const service = provider === "composio-gmail" ? composio : connectors;
  if (
    watch.definition.action !== "agent_run" ||
    watch.target?.kind !== "chat" ||
    !provider ||
    !ref ||
    ref.provider !== provider ||
    !ref.scope ||
    ref.scope !== watch.binding?.scope ||
    !(provider === "agently-mail" ? agentId(ref.id) : mailId(ref.id)) ||
    typeof assertCurrent !== "function" ||
    !service
  )
    denied();
  const verify = () => {
    if (signal?.aborted) fail("WATCH_CANCELED");
    if (
      assertCurrent() === false ||
      ref.scope !== watch.binding?.scope ||
      !service.authorized(watch)
    )
      denied();
  };
  verify();
  const mail = await service.readWatchMail(watch, ref.id, signal, verify);
  verify();
  if (mail.id !== ref.id) denied();
  if (
    provider === "composio-gmail" &&
    evidence.mail &&
    (evidence.mail.id !== ref.id ||
      evidence.mail.sender !== mail.sender ||
      Math.abs(evidence.mail.receivedAt - mail.receivedAt) >= 1000)
  )
    invalid();
  // Some providers return the body inline with the attachment manifest.
  // Never expose that content beyond the reader on an attachments-only grant.
  const body = watch.definition.source.mail?.readBody === false ? "" : mail.body;
  return {
    ...mail,
    body,
    attachments: mail.attachments.map((part) => ({
      ...part,
      async read() {
        verify();
        if (watch.definition.delivery?.attachments !== true) denied();
        const bytes = await part.read();
        verify();
        if (watch.definition.delivery?.attachments !== true) denied();
        return bytes;
      },
    })),
  };
}

function attachment(key, filename, type, size, readBytes, verify) {
  // Keep the identity independent of display names and expiring download URLs.
  const id = digest(key);
  let name, mimeType;
  try {
    name = files.filename(filename);
  } catch {
    name = "attachment-" + id.slice(0, 12);
  }
  try {
    mimeType = files.fileMimeType(type);
  } catch {
    mimeType = "application/octet-stream";
  }
  return {
    id,
    name,
    mimeType,
    size,
    async read() {
      verify();
      if (!Number.isSafeInteger(size) || size < 0) invalid();
      if (size > files.MAX_FILE_BYTES) files.fail("AGENT_FILE_TOO_LARGE");
      const bytes = await readBytes();
      verify();
      if (!Buffer.isBuffer(bytes) || bytes.length !== size) invalid();
      return bytes;
    },
  };
}

function agentlyMailResource(id, raw, download, verify) {
  if (!agentId(id) || raw.message_id !== id) denied();
  if (
    typeof raw.body !== "string" ||
    !Array.isArray(raw.attachments) ||
    (raw.attachment_count != null && raw.attachment_count !== raw.attachments.length) ||
    (raw.has_attachments === true && !raw.attachments.length)
  )
    invalid();
  const receivedAt = Date.parse(raw.created_at);
  if (!Number.isFinite(receivedAt) || typeof raw.from?.email !== "string") invalid();
  const attachments = raw.attachments.map((part, index) => {
    const att = part?.attachment_id;
    const valid = typeof att === "string" && /^att_[A-Za-z0-9_-]{1,252}$/u.test(att);
    return attachment(
      [id, valid ? att : index],
      part?.filename,
      part?.content_type,
      agentlyByteCount(part?.size),
      () => {
        // A large attachment may only have a signed URL. Never forward or
        // dereference it as if it were a verified portable file.
        if (!valid) files.fail("AGENT_FILE_UNSUPPORTED");
        return download(att);
      },
      verify,
    );
  });
  return {
    id,
    sender: raw.from.email,
    subject: raw.subject ?? "",
    receivedAt,
    body: raw.body,
    bodyFormat: raw.body_format === "HTML" ? "html" : "text",
    attachments,
  };
}

// Both Gmail transports expose the same authenticated messages.get and
// messages.attachments.get responses. Only paths derived here reach them.
async function gmailResource(id, get, verify, readBody = true) {
  if (!mailId(id)) denied();
  const path = "messages/" + id;
  verify();
  const message = await get(path + "?format=full");
  verify();
  if (message?.id !== id) denied();
  const { sender, subject, receivedAt } = normalizeMail(message);
  if (!message.payload || !receivedAt) invalid();
  const attachments = [];
  const header = (part, name) => part.headers?.find((h) => h?.name?.toLowerCase() === name)?.value;
  const readBytes = async (part) => {
    verify();
    const { size, attachmentId } = part.body ?? {};
    if (!Number.isSafeInteger(size) || size < 0 || size > files.MAX_FILE_BYTES) invalid();
    let source = part.body;
    if (attachmentId != null) {
      if (typeof attachmentId !== "string" || !/^[a-zA-Z0-9_-]{1,4096}$/u.test(attachmentId))
        invalid();
      source = await get(path + "/attachments/" + attachmentId);
      verify();
      if (source?.size !== size) invalid();
    }
    const data = source.data ?? (size === 0 ? "" : null);
    if (typeof data !== "string" || !/^[\w-]*={0,2}$/u.test(data)) invalid();
    const bytes = Buffer.from(data, "base64url");
    if (bytes.length !== size || bytes.toString("base64url") !== data.replace(/=+$/u, ""))
      invalid();
    return bytes;
  };
  let count = 0;
  function visit(part, key, depth) {
    if (!part || typeof part.mimeType !== "string" || depth > 32 || ++count > 4096) invalid();
    const type = part.mimeType.toLowerCase();
    const isFile =
      part.filename || /^attachment\b/iu.test(header(part, "content-disposition") ?? "");
    if (!isFile && type.startsWith("multipart/")) {
      if (!Array.isArray(part.parts) || !part.parts.length) invalid();
      const children = part.parts.map((child, index) => visit(child, key + "." + index, depth + 1));
      if (type === "multipart/alternative") {
        // Choose one complete representation, never append a duplicate HTML copy.
        return (
          children.find(
            (text) =>
              text.length &&
              text.some((p) => p.body?.size > 0) &&
              text.every((p) => p.mimeType.toLowerCase() === "text/plain"),
          ) ??
          children.find((text) => text.some((p) => p.body?.size > 0)) ??
          children.find((text) => text.length) ??
          []
        );
      }
      return children.flat();
    }
    if (!isFile && ["text/plain", "text/html"].includes(type)) return [part];
    attachments.push(
      attachment([id, key], part.filename, type, part.body?.size, () => readBytes(part), verify),
    );
    return [];
  }
  const parts = visit(message.payload, "0", 0);
  const text = [];
  for (const part of readBody ? parts : []) {
    const bytes = await readBytes(part);
    const charset =
      header(part, "content-type")?.match(/\bcharset\s*=\s*["']?([\w.-]+)/iu)?.[1] || "utf-8";
    try {
      text.push(new TextDecoder(charset, { fatal: true }).decode(bytes));
    } catch {
      invalid();
    } finally {
      bytes.fill(0);
    }
  }
  verify();
  return {
    id,
    sender,
    subject,
    receivedAt,
    body: text.join("\n"),
    bodyFormat: parts.some((p) => p.mimeType.toLowerCase() === "text/html") ? "html" : "text",
    attachments,
  };
}

module.exports = {
  mailProvider,
  mailResourceRef,
  readWatchMail,
  agentlyMailResource,
  gmailResource,
  MAIL_RESPONSE_BYTES,
};
