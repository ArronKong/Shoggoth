"use strict";

const { randomBytes } = require("node:crypto");
const { FollowUpGmailSender } = require("../../app/agent-service/follow-up-gmail-send");

function rewrite(raw, id = "<server.42+tag=ok@mail.gmail.com>") {
  const [head, encoded] = Buffer.from(raw, "base64url").toString("ascii").split("\r\n\r\n");
  const originalId = head.match(/^Message-ID: ([^\r\n]+)/mu)[1];
  const changed = [
    "Received: by test.example.org with SMTP id 001;",
    " Fri, 11 Dec 2026 15:21:00 +0000",
    "X-Google-Original-Message-ID: " + originalId,
    head
      .replace("Message-ID: " + originalId, "Message-ID: " + id)
      .replace('charset="UTF-8"', "charset=utf-8"),
    "",
    ...encoded.replaceAll("\r\n", "").match(/.{1,48}/gu),
    "",
  ].join("\r\n");
  return Buffer.from(changed).toString("base64url");
}

// No real credentials or transport. The original metadata and the bytes
// received by the fake server, not the approval, are the evidence for verify.
function fakeDelivery(original, email) {
  const proofKey = randomBytes(32);
  const calls = [];
  const transport = {
    grant: "demo",
    mode: "ok",
    async authorize({ profileId, account, binding }) {
      return {
        profileId,
        account,
        ...binding,
        email,
        version: "v1",
        grant: this.grant,
        sendRaw: true,
        readRaw: true,
        exactMessageId: true,
        noRetries: true,
      };
    },
    async get({ id, format }) {
      if (format === "metadata" && id === original.id) return structuredClone(original);
      if (format !== "raw" || id !== "ff99" || !calls.length) throw Error("message not found");
      return {
        id,
        threadId: original.threadId,
        labelIds: ["SENT"],
        internalDate: this.internalDate,
        raw: this.rewritten ? rewrite(calls[0].raw) : calls[0].raw,
      };
    },
    async send({ threadId, raw, retries }) {
      calls.push({ threadId, raw, retries });
      if (this.duringSend) await this.duringSend();
      if (this.mode === "timeout") throw Error("connection lost after submission");
      return { id: "ff99", threadId };
    },
    async findSent({ rfcMessageId }) {
      const messages = calls
        .filter(
          (row) =>
            this.mode !== "missing" &&
            Buffer.from(this.rewritten ? rewrite(row.raw) : row.raw, "base64url")
              .toString("ascii")
              .includes("\r\nMessage-ID: " + rfcMessageId + "\r\n"),
        )
        .map((row) => ({ id: "ff99", threadId: row.threadId }));
      return { messages };
    },
  };
  const adapter = () => new FollowUpGmailSender({ transport, proofKey });
  return { adapter, calls, transport };
}

module.exports = { fakeDelivery, rewrite };
