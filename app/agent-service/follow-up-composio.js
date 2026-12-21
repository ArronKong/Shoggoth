"use strict";

const { fail, validText } = require("./condition-watch-protocol");
const { mailId } = require("./composio-gmail-watch");
const { FollowUpGmailSender, receiptReference } = require("./follow-up-gmail-send");

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me/";
const VERSION = "composio-v3.1/gmail-v1";
const denied = () => fail("WATCH_SEND_UNAVAILABLE");

// The connection owner must supply a verified, expiring grant for this
// profile and connection. Read authorization alone can never mint one.
// Only these fixed operations can reach the proxy. No caller URL, headers,
// generic tool execution, reconnect, account fallback or write retry.
function createComposioSender({
  proofKey,
  verifiedGrant,
  now,
  request,
  resolve,
  readOnly = false,
  acceptance,
}) {
  if (typeof verifiedGrant !== "function") denied();
  function authority({ profileId, account, binding, version, grant, email }, write = false) {
    if (write && readOnly) denied();
    const actual = resolve(profileId, account);
    if (
      actual.scope !== binding.scope ||
      actual.accountId !== binding.accountId ||
      actual.userId !== binding.userId
    )
      denied();
    const current = verifiedGrant({ profileId, account, ...actual }, write);
    if (
      !current ||
      current.version !== VERSION ||
      current.profileId !== profileId ||
      current.account !== account ||
      current.scope !== actual.scope ||
      current.accountId !== actual.accountId ||
      current.userId !== actual.userId ||
      !validText(current.grant, 256) ||
      !validText(current.email, 254) ||
      !Number.isSafeInteger(current.expiresAt) ||
      current.expiresAt <= now() ||
      current.readRaw !== true ||
      (write && current.sendRaw !== true) ||
      current.exactMessageId !== true ||
      current.noRetries !== true ||
      current.approvalPolicy !== "desktop-only" ||
      (version !== undefined &&
        (current.version !== version || current.grant !== grant || current.email !== email))
    )
      denied();
    return current;
  }
  async function gmail(route, path, signal, content) {
    const current = authority(route, !!content);
    const body = {
      connected_account_id: current.accountId,
      user_id: current.userId,
      method: content ? "POST" : "GET",
      endpoint: BASE + path,
      ...(content && { body: content }),
    };
    if (content && acceptance) acceptance.consume(route.acceptanceMail);
    const result = await request({ signal, body });
    const after = authority(route, !!content && !acceptance);
    if (
      after.email !== current.email ||
      after.grant !== current.grant ||
      result?.status !== 200 ||
      !result.data ||
      Object.getPrototypeOf(result.data) !== Object.prototype ||
      result.data.error != null
    )
      denied();
    return result.data;
  }
  const transport = {
    acceptance,
    resolve,
    receiptClaim: (route) => authority(route),
    async authorize(route, signal) {
      const current = authority(route, !route.readOnly);
      const box = await gmail(route, "profile", signal);
      if (box.emailAddress?.toLowerCase() !== current.email) denied();
      return current;
    },
    get(route, signal) {
      if (!mailId(route.id) || !["metadata", "raw"].includes(route.format)) denied();
      return gmail(route, "messages/" + route.id + "?format=" + route.format, signal);
    },
    findSent(route, signal) {
      if (!receiptReference(route.rfcMessageId)) denied();
      const query = new URLSearchParams({
        labelIds: "SENT",
        maxResults: "2",
        q: "rfc822msgid:" + route.rfcMessageId,
      });
      return gmail(route, "messages?" + query, signal);
    },
    send(route, signal) {
      if (
        !mailId(route.threadId) ||
        route.retries !== 0 ||
        typeof route.raw !== "string" ||
        route.raw.length > 48_000 ||
        !/^[A-Za-z0-9_-]+$/u.test(route.raw)
      )
        denied();
      return gmail(route, "messages/send", signal, { threadId: route.threadId, raw: route.raw });
    },
  };
  const sender = new FollowUpGmailSender({ transport, proofKey });
  if (acceptance) {
    Object.defineProperty(sender, "acceptance", { value: acceptance });
    // Only the pinned pilot can use this reader. Derive the thread from the
    // verified original before making any thread or body request.
    Object.defineProperty(sender, "evidenceReader", {
      value: async ({ profileId, account, binding, reader, signal }) => {
        const route = { profileId, account, binding };
        const claim = authority(route, true);
        const { originalId, recipient } = acceptance.readTarget(claim);
        const originalPath = "messages/" + originalId + "?format=metadata";
        const raw = await gmail(route, originalPath, signal);
        const mail = require("./follow-up-gmail").original(raw, originalId, claim.email, recipient);
        acceptance.check(mail, true);
        const { threadId } = mail;
        const get = async (path) => {
          authority(route, true);
          if (path === originalPath) return raw;
          if (
            path !== "messages/" + originalId + "?format=full" &&
            path !== "threads/" + threadId + "?format=metadata"
          )
            denied();
          const result = await gmail(route, path, signal);
          authority(route, true);
          return result;
        };
        return require("./follow-up-gmail-evidence").createEvidenceReader({
          get,
          reader,
          originalId,
          threadId,
        });
      },
    });
  }
  if (!readOnly)
    sender.canApprove = (input) => {
      try {
        authority(input, true);
        return true;
      } catch {
        return false;
      }
    };
  // A downgraded process can verify earlier receipts without exposing an
  // approval capability, a MIME builder or a transport write to the caller.
  return readOnly
    ? Object.freeze({
        receiptBinding: (input) => sender.receiptBinding(input),
        verify: (input, signal) => sender.verify(input, signal),
      })
    : sender;
}

module.exports = { createComposioSender, VERSION };
