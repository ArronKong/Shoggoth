"use strict";

// A single consented C04 exercise, not a production account enrolment.
// Normal builds contain no pin. Only a signed internal candidate can pin
// the hash of one operator-provided, private, expiring permit before signing.
// Neither settings, process environment, a chat nor IPC can set a pin.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { fields, digest, fail } = require("./condition-watch-protocol");
const { readPrivateFile, validateDirectoryStat, fsyncPrivateParent } = require("./private-file");
const { VERSION } = require("./follow-up-composio");
const { mailbox } = require("./follow-up-gmail");
const { mailId } = require("./composio-gmail-watch");

const PERMIT_FILE = "follow-up-c04.json";
const MAX_DURATION = 24 * 60 * 60_000;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const deny = () => fail("WATCH_SEND_UNAVAILABLE");
const routeDigest = (r) => digest([r.profileId, r.account, r.accountId, r.userId, r.scope]);
const envelopeDigest = (m) =>
  digest([m.email, m.recipient, m.threadId, m.messageId, m.reference, m.subject]);

function readPermit(stateDir, pin, now) {
  if (!hex(pin)) deny();
  validateDirectoryStat(fs.lstatSync(stateDir), stateDir);
  const bytes = readPrivateFile(path.join(stateDir, PERMIT_FILE), { maxBytes: 4096 });
  if (sha(bytes) !== pin) deny();
  const p = JSON.parse(bytes.toString("utf8"));
  if (
    !fields(p, [
      "purpose",
      "start",
      "expires",
      "secret",
      "route",
      "envelope",
      "email",
      "recipient",
      "original",
      "watch",
    ]) ||
    p.purpose !== "C04" ||
    !Number.isSafeInteger(p.start) ||
    !Number.isSafeInteger(p.expires) ||
    p.start > now ||
    now >= p.expires ||
    p.expires - p.start > MAX_DURATION ||
    ![p.secret, p.route, p.envelope, p.watch].every(hex) ||
    !mailId(p.original) ||
    !p.email ||
    mailbox(p.email) !== p.email ||
    !p.recipient ||
    mailbox(p.recipient) !== p.recipient ||
    p.email === p.recipient
  )
    deny();
  return p;
}

function loadAcceptance({ stateDir, pin, now = Date.now }) {
  if (!pin) return null;
  let permit;
  try {
    permit = readPermit(stateDir, pin, now());
  } catch {
    return null;
  }
  // Use the origin, not the expiring permit, as the spend key. Re-enrolling
  // the same mail cannot automatically send a second copy after a lost POST.
  const spent = path.join(stateDir, "follow-up-c04-" + permit.envelope + ".spent");
  function current(write) {
    try {
      readPermit(stateDir, pin, now());
      if (write) {
        try {
          fs.lstatSync(spent);
          deny();
        } catch (error) {
          if (error.code !== "ENOENT") deny();
        }
      }
    } catch {
      deny();
    }
  }
  return Object.freeze({
    bind(store) {
      function match(route, write) {
        current(write);
        if (routeDigest(route) !== permit.route) deny();
        if (!write) return;
        const active = store
          .eventWatches()
          .find(
            (w) =>
              w.state === "enabled" &&
              digest(w.id) === permit.watch &&
              w.target.profileId === route.profileId &&
              w.definition.source.kind === "composio_trigger" &&
              w.definition.source.slug === "GMAIL_NEW_GMAIL_MESSAGE" &&
              w.definition.source.account === route.account &&
              w.binding?.scope === route.scope &&
              w.binding.accountId === route.accountId &&
              w.binding.userId === route.userId &&
              w.mailSync?.email === permit.email,
          );
        if (!active?.binding?.triggerId) deny();
        return active;
      }
      const acceptance = Object.freeze({
        readTarget(route) {
          match(route, true);
          return { originalId: permit.original, recipient: permit.recipient };
        },
        existingSubscription(profileId, account, binding) {
          const active = match({ ...binding, profileId, account }, true);
          return { ...active.binding, mailbox: { email: permit.email } };
        },
        matchesRule(profileId, rule, binding) {
          try {
            match({ ...binding, profileId, account: rule.account }, true);
            return (
              rule.ifNoReply === "draft_for_approval" &&
              rule.onReply !== "analyze" &&
              rule.source !== "native_gmail" &&
              rule.messageId === permit.original &&
              rule.recipient === permit.recipient
            );
          } catch {
            return false;
          }
        },
        check(mail, write) {
          current(write);
          if (
            envelopeDigest(mail) !== permit.envelope ||
            mail.email !== permit.email ||
            mail.recipient !== permit.recipient ||
            mail.messageId !== permit.original
          )
            deny();
        },
        consume(mail) {
          this.check(mail, true);
          // A crash or fsync failure leaves a spent marker. No transport
          // request is made until the claim has reached durable storage.
          const fd = fs.openSync(spent, "wx", 0o600);
          try {
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
          fsyncPrivateParent(stateDir);
        },
      });
      return {
        proofKey: Buffer.from(permit.secret, "hex"),
        acceptance,
        verifiedGrant(route, write) {
          match(route, write);
          // These are requirements enforced by the one-shot client. This
          // grant never constitutes evidence of upstream delivery behavior.
          return {
            ...route,
            version: VERSION,
            grant: "C04-" + pin,
            email: permit.email,
            expiresAt: permit.expires,
            readRaw: true,
            sendRaw: write,
            noRetries: true,
            exactMessageId: true,
            approvalPolicy: "desktop-only",
          };
        },
      };
    },
  });
}

module.exports = { loadAcceptance, PERMIT_FILE, routeDigest, envelopeDigest, sha };
