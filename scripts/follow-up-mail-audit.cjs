"use strict";

// Offline evidence check for a standalone test message. Pipe metadata only
// through stdin, never command-line arguments or logs. Does not send, read a
// mailbox, assert delivery, or issue a connected-account capability.
const {
  original,
  verifyOriginal,
  header,
  mailbox,
} = require("../app/agent-service/follow-up-gmail");

function expect(value) {
  if (!value) throw new Error("Inconsistent test message metadata");
}

function audit({ sender, recipient, subject, receipt, sent, thread }) {
  const from = mailbox(sender),
    to = mailbox(recipient);
  expect(from && to && from !== to && typeof subject === "string" && subject.length);
  expect(
    receipt.id === sent.id && receipt.threadId === sent.threadId && receipt.threadId === thread.id,
  );
  const matches = thread.messages.filter((row) => row.id === receipt.id);
  expect(matches.length === 1);
  for (const copy of [sent, matches[0]]) {
    expect(
      copy.threadId === receipt.threadId &&
        copy.labelIds.includes("SENT") &&
        !copy.labelIds.includes("TRASH"),
    );
    expect(header(copy, "subject") === subject && mailbox(header(copy, "to")) === to);
    expect(["cc", "bcc", "in-reply-to", "references"].every((name) => !header(copy, name)));
  }
  const mail = original(sent, receipt.id, from);
  expect(mail.recipient === to);
  verifyOriginal(matches[0], mail);
  return { sent: true, singleRecipient: true, sameThread: true, envelopeVerified: true };
}

if (require.main === module) {
  (async () => {
    let data = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      data += chunk;
      expect(data.length <= 128 * 1024);
    }
    process.stdout.write(JSON.stringify(audit(JSON.parse(data))) + "\n");
  })().catch(() => {
    process.stderr.write("Test message metadata could not be verified.\n");
    process.exitCode = 1;
  });
}

module.exports = { audit };
