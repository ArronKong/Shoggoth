"use strict";

// No default credentials, HTTP implementation, MCP tool or production wiring.
// A trusted transport must enforce its pinned account, tool version and grant
// at dispatch. The Service owns the durable, one-shot approval and claim.
const { randomBytes, createHmac, timingSafeEqual } = require("node:crypto");
const { fail, fields, validText, digest, accountAlias } = require("./condition-watch-protocol");
const { validBody } = require("./follow-up-protocol");
const { mailId } = require("./composio-gmail-watch");
const { verifyOriginal, header, mailbox } = require("./follow-up-gmail");

const denied = () => fail("WATCH_SOURCE_DENIED");
const invalid = () => fail("WATCH_MAIL_EVIDENCE");
const hex = (value) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const usable = (signal) => {
  if (signal?.aborted) fail("WATCH_CANCELED");
};
const localPart = /^[A-Za-z0-9_%+'=-]+(?:\.[A-Za-z0-9_%+'=-]+)*$/u;
const domainLabel = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u;
const MAX_RECENT_SUBMISSIONS = 2048;

function validAddress(value, isReference = false) {
  if (!validText(value, isReference ? 500 : 254)) return false;
  const [local, domain, extra] = value.split("@");
  return (
    extra === undefined &&
    domain &&
    domain.includes(".") &&
    domain.split(".").every((label) => domainLabel.test(label)) &&
    (isReference || local.length <= 64) &&
    localPart.test(local)
  );
}

function validReference(value) {
  return (
    typeof value === "string" &&
    value.startsWith("<") &&
    value.endsWith(">") &&
    validAddress(value.slice(1, -1), true)
  );
}

// Keep Gmail's search operand a single literal ID, even when Gmail replaced
// the one we generated. Never pass arbitrary header text to the search API.
function receiptReference(value) {
  return validReference(value) && /^<[A-Za-z0-9_+.=%-]+@[A-Za-z0-9.-]+>$/u.test(value);
}

function sameMessage(row, id, threadId) {
  return (
    row?.id === id &&
    row.threadId === threadId &&
    row.messageId == null &&
    row.message_id == null &&
    row.thread_id == null &&
    row.label_ids == null
  );
}

function sentLabels(labels) {
  return (
    Array.isArray(labels) &&
    labels.includes("SENT") &&
    labels.every(
      (label) => typeof label === "string" && !["DRAFT", "TRASH", "SPAM"].includes(label),
    )
  );
}

// A read-only watch can select one correspondent in a larger exchange. This
// adapter only accepts a single original To address and no routing ambiguity.
function verifyEnvelope(raw, mail) {
  verifyOriginal(raw, mail);
  if (
    raw.id !== mail.messageId ||
    raw.threadId !== mail.threadId ||
    !raw.labelIds?.includes("SENT") ||
    raw.labelIds.includes("TRASH") ||
    raw.labelIds.includes("SPAM") ||
    !raw.payload.headers.every(
      (row) => /^[A-Za-z0-9-]+$/u.test(row.name) && !/^resent-/iu.test(row.name),
    ) ||
    mailbox(header(raw, "to")) !== mail.recipient ||
    header(raw, "cc") ||
    header(raw, "bcc") ||
    ["sender", "reply-to"].some(
      (key) => header(raw, key) && mailbox(header(raw, key)) !== mail.email,
    )
  )
    denied();

  // Never send a truncated, whitespace-normalized or undecoded preview.
  const subject = raw.payload.headers.find((row) => row.name.toLowerCase() === "subject")?.value;
  if (subject !== mail.subject || /\p{Bidi_Control}|=\?[^?\s]+\?[bq]\?/iu.test(mail.subject))
    denied();
  const parent = header(raw, "in-reply-to"),
    refs = header(raw, "references");
  if (parent && !validReference(parent)) invalid();
  const chain = refs ? refs.split(/\s+/u) : parent ? [parent] : [];
  if (
    (parent && chain.at(-1) !== parent) ||
    chain.length > 50 ||
    chain.some((value) => !validReference(value))
  )
    invalid();
  chain.push(mail.reference);
  if (new Set(chain).size !== chain.length || chain.join(" ").length > 4096) invalid();
  return chain;
}

function encodeSubject(subject) {
  if (/^[\x20-\x7e]{1,68}$/u.test(subject)) return subject;
  // Fold RFC 2047 words between Unicode code points, never inside UTF-8.
  const words = [];
  let chunk = "";
  const append = () => words.push("=?UTF-8?B?" + Buffer.from(chunk).toString("base64") + "?=");
  for (const char of subject) {
    if (Buffer.byteLength(chunk + char) > 42) {
      append();
      chunk = "";
    }
    chunk += char;
  }
  append();
  return words.join("\r\n ");
}

function compose(mail, chain, body, rfcMessageId) {
  const lines = Buffer.from(body, "utf8")
    .toString("base64")
    .match(/.{1,76}/gu);
  const mime = [
    "Date: " + new Date().toUTCString().replace(/ GMT$/u, " +0000"),
    "From: " + mail.email,
    "To: " + mail.recipient,
    "Subject: " + encodeSubject(mail.subject),
    "Message-ID: " + rfcMessageId,
    "In-Reply-To: " + mail.reference,
    "References: " + chain.join("\r\n "),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...lines,
    "",
  ].join("\r\n");
  return Buffer.from(mime, "ascii").toString("base64url");
}

// This is deliberately a reader for our one plain-text MIME format, not a
// general mail decoder. Accept transport headers, refolding, base64 line
// wrapping and a replacement Message-ID. No trimming the decoded body,
// accepting additional recipients/parts, or picking one of two headers.
function readReply(raw, mail, chain, clientId) {
  const bytes = Buffer.from(raw, "base64url");
  const canonical = bytes.toString("base64url");
  if (raw !== canonical && raw !== canonical.padEnd(Math.ceil(canonical.length / 4) * 4, "="))
    invalid();
  const mime = bytes.toString("utf8");
  const split = mime.indexOf("\r\n\r\n");
  if (split <= 0 || !Buffer.from(mime).equals(bytes)) invalid();
  const headers = new Map();
  for (const line of mime
    .slice(0, split)
    .replace(/\r\n[ \t]+/gu, " ")
    .split("\r\n")) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    const match = line.match(/^([A-Za-z0-9-]+):[ \t]*([^\u0000-\u001f\u007f]*)$/u);
    if (!match) invalid();
    const name = match[1].toLowerCase();
    if (
      /^(?:received|x-received|dkim-signature|x-google-dkim-signature|x-gm-[a-z0-9-]+|x-google-smtp-source)$/u.test(
        name,
      )
    )
      continue;
    if (
      headers.has(name) ||
      ![
        "date",
        "from",
        "to",
        "subject",
        "message-id",
        "in-reply-to",
        "references",
        "mime-version",
        "content-type",
        "content-transfer-encoding",
        "x-google-original-message-id",
      ].includes(name)
    )
      invalid();
    headers.set(name, match[2]);
  }
  const get = (name) => headers.get(name);
  const rfcMessageId = get("message-id");
  const subject = get("subject");
  if (
    !receiptReference(rfcMessageId) ||
    chain.includes(rfcMessageId) ||
    (headers.has("x-google-original-message-id") &&
      get("x-google-original-message-id") !== clientId) ||
    get("from") !== mail.email ||
    get("to") !== mail.recipient ||
    (subject !== mail.subject &&
      subject !== encodeSubject(mail.subject).replaceAll("\r\n ", " ")) ||
    get("in-reply-to") !== mail.reference ||
    get("references") !== chain.join(" ") ||
    get("mime-version") !== "1.0" ||
    !/^text\/plain; *charset=(?:"utf-8"|utf-8)$/iu.test(get("content-type")) ||
    get("content-transfer-encoding")?.toLowerCase() !== "base64"
  )
    invalid();
  const encoded = mime.slice(split + 4).replaceAll("\r\n", "");
  const body = Buffer.from(encoded, "base64");
  if (!body.length || body.length > 12_000 || body.toString("base64") !== encoded) invalid();
  return { rfcMessageId, encoded };
}

function snapshot({ profileId, account, binding, mail }) {
  if (
    !validText(profileId, 256) ||
    !accountAlias(account) ||
    !validText(binding?.accountId, 200) ||
    !validText(binding.userId, 200) ||
    !hex(binding.scope) ||
    mail?.scope !== binding.scope ||
    !mailId(mail.messageId) ||
    !mailId(mail.threadId) ||
    !hex(mail.envelope) ||
    !validAddress(mail.email) ||
    !validAddress(mail.recipient) ||
    mail.email === mail.recipient ||
    !validText(mail.subject, 1024) ||
    !validReference(mail.reference)
  )
    denied();
  const { scope, accountId, userId } = binding;
  const context = Object.freeze({
    profileId,
    account,
    binding: Object.freeze({ scope, accountId, userId }),
  });
  return { context, mail: structuredClone(mail) };
}

class FollowUpGmailSender {
  #transport;
  #key;
  #submitted = new Set();

  constructor({ transport, proofKey }) {
    if (
      !Buffer.isBuffer(proofKey) ||
      proofKey.length !== 32 ||
      !["authorize", "get", "findSent", "send"].every(
        (method) => typeof transport?.[method] === "function",
      )
    )
      denied();
    this.#transport = transport;
    this.#key = Buffer.from(proofKey);
  }

  #mac(...parts) {
    return createHmac("sha256", this.#key).update(JSON.stringify(parts)).digest("hex");
  }

  async #call(method, request, signal) {
    usable(signal);
    try {
      const result = await this.#transport[method](request, signal);
      usable(signal);
      return result;
    } catch {
      usable(signal);
      // Never propagate transport exceptions containing request bytes or tokens.
      fail(method === "authorize" ? "WATCH_SOURCE_DENIED" : "WATCH_SOURCE_UNAVAILABLE");
    }
  }

  #claim({ context, mail }, claim, readOnly) {
    const { scope, accountId, userId } = context.binding;
    if (
      claim?.profileId !== context.profileId ||
      claim.account !== context.account ||
      claim.scope !== scope ||
      claim.accountId !== accountId ||
      claim.userId !== userId ||
      claim.email !== mail.email ||
      !validText(claim.version, 128) ||
      !validText(claim.grant, 256) ||
      claim.readRaw !== true ||
      (!readOnly && claim.sendRaw !== true) ||
      claim.exactMessageId !== true ||
      claim.noRetries !== true
    )
      denied();
    return Object.freeze({
      ...context,
      email: mail.email,
      version: claim.version,
      grant: claim.grant,
    });
  }

  async #route(source, signal, readOnly = false) {
    const claim = await this.#call("authorize", { ...source.context, readOnly }, signal);
    return this.#claim(source, claim, readOnly);
  }

  async #validate(source, expected, signal, receipt = null) {
    this.#transport.acceptance?.check(source.mail, !receipt);
    const route = await this.#route(source, signal, !!receipt);
    if (receipt) this.#checkProof(receipt, route);
    const { mail } = source;
    const raw = await this.#call(
      "get",
      { ...route, id: mail.messageId, format: "metadata" },
      signal,
    );
    const chain = verifyEnvelope(raw, mail);
    const fingerprint = this.#mac("gmail-raw-v1", route, mail.envelope, chain);
    if (expected !== null && expected !== fingerprint) denied();
    const after = await this.#route(source, signal, !!receipt);
    if (after.version !== route.version || after.grant !== route.grant) denied();
    return { route, chain, fingerprint };
  }

  async capability(input, signal) {
    return (await this.#validate(snapshot(input), null, signal)).fingerprint;
  }

  #messageId(actionId, fingerprint, nonce, mail) {
    const unique = this.#mac("message-id", actionId, fingerprint, nonce).slice(0, 48);
    return "<follow." + unique + "@" + mail.email.split("@")[1] + ">";
  }

  async prepare(input, signal) {
    const source = snapshot(input),
      { mail } = source;
    const { actionId, fingerprint, body } = input;
    if (
      !validText(actionId, 256) ||
      !hex(fingerprint) ||
      !validBody(body) ||
      mail.replyId ||
      mail.pending ||
      mail.progress ||
      mail.gap ||
      mail.needsAnchor
    )
      denied();
    const { chain, route } = await this.#validate(source, fingerprint, signal);
    const nonce = randomBytes(32).toString("hex");
    const rfcMessageId = this.#messageId(actionId, fingerprint, nonce, mail);
    const raw = compose(mail, chain, body, rfcMessageId);
    const content = this.#mac("mime", raw);
    const proof = Object.freeze({
      nonce,
      content,
      tag: this.#mac("receipt-v2", route, fingerprint, actionId, nonce, content),
    });
    const key = digest([source.context.binding.scope, actionId]);

    // A closure is single use, even on timeout. The bounded cache suppresses
    // duplicate preparations in this process. The durable claim in
    // beforeDispatch is authoritative across all processes and restarts.
    let consumed = false;
    const submit = async (submitSignal, beforeDispatch, acknowledge) => {
      if (
        consumed ||
        typeof beforeDispatch !== "function" ||
        (acknowledge !== undefined && typeof acknowledge !== "function")
      )
        denied();
      consumed = true;
      const { route } = await this.#validate(source, fingerprint, submitSignal);
      usable(submitSignal);
      if (this.#submitted.has(key)) denied();
      if (this.#submitted.size >= MAX_RECENT_SUBMISSIONS)
        this.#submitted.delete(this.#submitted.values().next().value);
      this.#submitted.add(key);
      let submittedAt;
      try {
        submittedAt = await beforeDispatch();
        if (
          submittedAt === false ||
          (acknowledge && (!Number.isSafeInteger(submittedAt) || submittedAt < 0))
        )
          denied();
      } catch (error) {
        this.#submitted.delete(key);
        throw error;
      }
      const sent = await this.#call(
        "send",
        {
          ...route,
          threadId: mail.threadId,
          raw,
          retries: 0,
          ...(this.#transport.acceptance && { acceptanceMail: mail }),
        },
        submitSignal,
      );
      if (
        !mailId(sent?.id) ||
        sent.id.toLowerCase() === mail.messageId.toLowerCase() ||
        !sameMessage(sent, sent.id, mail.threadId) ||
        (sent.labelIds !== undefined && !sentLabels(sent.labelIds))
      )
        invalid();
      if (acknowledge) {
        // Only an authenticated POST response can issue this second proof.
        // Persist it synchronously before any read, even if the window closed.
        const bodyMac = this.#mac("reply-body", proof.tag, Buffer.from(body).toString("base64"));
        const tag = this.#mac(
          "gmail-ack-v1",
          proof.tag,
          submittedAt,
          sent.id,
          mail.threadId,
          bodyMac,
        );
        acknowledge(sent.id, { bodyMac, tag });
      }
      return sent.id;
    };
    return { proof, submit };
  }

  #checkProof({ actionId, fingerprint, proof, messageId, ack, submittedAt, mail }, route) {
    if (
      !validText(actionId, 256) ||
      !hex(fingerprint) ||
      (messageId !== null && !mailId(messageId)) ||
      !fields(proof, ["nonce", "content", "tag"]) ||
      !Object.values(proof).every(hex)
    )
      invalid();
    const parts = [fingerprint, actionId, proof.nonce, proof.content];
    const tag = Buffer.from(proof.tag);
    // New proofs pin the grant before reading any message. Legacy proofs
    // still require the full original fingerprint (including grant and chain)
    // to match before a SENT lookup.
    if (
      !timingSafeEqual(Buffer.from(this.#mac("receipt-v2", route, ...parts)), tag) &&
      !timingSafeEqual(Buffer.from(this.#mac("receipt", ...parts)), tag)
    )
      invalid();
    if (ack !== undefined) {
      if (
        !mailId(messageId) ||
        messageId === mail.messageId ||
        !Number.isSafeInteger(submittedAt) ||
        submittedAt < 0 ||
        !fields(ack, ["bodyMac", "tag"]) ||
        !Object.values(ack).every(hex) ||
        !timingSafeEqual(
          Buffer.from(ack.tag),
          Buffer.from(
            this.#mac(
              "gmail-ack-v1",
              proof.tag,
              submittedAt,
              messageId,
              mail.threadId,
              ack.bodyMac,
            ),
          ),
        )
      )
        invalid();
    }
  }

  // Local-only lookup. A restored snapshot has a scope digest but no trigger
  // or connection credentials. Never re-subscribe, persist the binding or
  // accept a different account as a replacement for the original.
  receiptBinding(input) {
    const binding = input.binding ?? this.#transport.resolve?.(input.profileId, input.account);
    const source = snapshot({ ...input, binding });
    if (this.#transport.receiptClaim) {
      const route = this.#claim(source, this.#transport.receiptClaim(source.context), true);
      this.#checkProof(input, route);
    }
    return source.context.binding;
  }

  async #uniqueSent(route, rfcMessageId, mail, messageId, signal, allowMissing = false) {
    const page = await this.#call("findSent", { ...route, rfcMessageId }, signal);
    if (
      !page ||
      [page.nextPageToken, page.next_page_token].some((token) => token != null && token !== "") ||
      (page.resultSizeEstimate != null && ![0, 1].includes(page.resultSizeEstimate))
    )
      invalid();
    if (
      allowMissing &&
      ((page.messages === undefined && page.resultSizeEstimate === 0) ||
        (Array.isArray(page.messages) && !page.messages.length && !page.resultSizeEstimate))
    )
      return null;
    if (
      !Array.isArray(page.messages) ||
      page.messages.length !== 1 ||
      page.resultSizeEstimate === 0
    )
      invalid();
    const hit = page.messages[0];
    if (
      !mailId(hit?.id) ||
      hit.id.toLowerCase() === mail.messageId.toLowerCase() ||
      !sameMessage(hit, hit.id, mail.threadId) ||
      (hit.labelIds !== undefined && !sentLabels(hit.labelIds)) ||
      (messageId !== null && messageId !== hit.id)
    )
      invalid();
    return hit.id;
  }

  async verify(input, signal) {
    const { actionId, fingerprint, messageId, submittedAt } = input;
    const proof = structuredClone(input.proof),
      ack = structuredClone(input.ack);
    const source = snapshot({ ...input, binding: this.receiptBinding({ ...input, proof, ack }) }),
      { mail } = source;
    const receipt = { actionId, fingerprint, messageId, proof, ack, submittedAt, mail };
    const { route, chain } = await this.#validate(source, fingerprint, signal, receipt);
    const clientId = this.#messageId(actionId, fingerprint, proof.nonce, mail);
    // With no signed POST acknowledgement (including old records), never
    // fetch a caller-supplied ID or infer delivery from similar message text.
    const id = ack ? messageId : await this.#uniqueSent(route, clientId, mail, messageId, signal);
    const sent = await this.#call("get", { ...route, id, format: "raw" }, signal);
    if (
      !sameMessage(sent, id, mail.threadId) ||
      !sentLabels(sent.labelIds) ||
      typeof sent.raw !== "string" ||
      sent.raw.length > 48_000
    )
      invalid();
    let rfcMessageId = clientId;
    if (!timingSafeEqual(Buffer.from(this.#mac("mime", sent.raw)), Buffer.from(proof.content))) {
      // Gmail can return the send time with second precision. Only tolerate
      // truncation within the authenticated POST's own second, and only for
      // an exact whole-second stamp on the acknowledged provider ID.
      const sentAt = Number(sent.internalDate);
      if (
        !ack ||
        !["string", "number"].includes(typeof sent.internalDate) ||
        !/^\d{13}$/u.test(String(sent.internalDate)) ||
        (sentAt < submittedAt && sentAt !== Math.floor(submittedAt / 1000) * 1000) ||
        sentAt <= mail.sentAt
      )
        invalid();
      const reply = readReply(sent.raw, mail, chain, clientId);
      if (
        !timingSafeEqual(
          Buffer.from(this.#mac("reply-body", proof.tag, reply.encoded)),
          Buffer.from(ack.bodyMac),
        )
      )
        invalid();
      rfcMessageId = reply.rfcMessageId;
    }
    if (ack) {
      // Reject a second copy indexed under the client ID as well.
      if (rfcMessageId !== clientId)
        await this.#uniqueSent(route, clientId, mail, id, signal, true);
      await this.#uniqueSent(route, rfcMessageId, mail, id, signal);
    }
    const after = await this.#route(source, signal, true);
    if (after.version !== route.version || after.grant !== route.grant) denied();
    return { messageId: id, threadId: mail.threadId };
  }
}

module.exports = { FollowUpGmailSender, receiptReference };
