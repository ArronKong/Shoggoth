"use strict";

const assert = require("node:assert/strict");

function noticeModel(input, calls, model = "fixture") {
  assert.ok(!input.tools);
  input.assertCurrent();
  input.recordModel(model);
  const last = input.prompt.split("\n").at(-1);
  assert.ok(last.startsWith("Verified notification (JSON): "));
  const facts = JSON.parse(last.slice("Verified notification (JSON): ".length));
  const conversation = JSON.parse(
    input.prompt.split("\n").at(-2).slice("Conversation (JSON): ".length),
  );
  calls?.push({ ...facts, conversation, profileId: input.profileId, model, prompt: input.prompt });
  const text = "我刚帮你核对了，" + facts.fact.replace(/\\([\\\[\]()*_\x60<>@~|#!])/gu, "$1");
  return {
    model,
    text: JSON.stringify({ id: facts.id, text, preview: "有新进展，请查看" }),
    usage: { inputTokens: 11, outputTokens: 7 },
  };
}

const isNotice = (input) => input.operationId.startsWith("watch-notice-");
module.exports = { noticeModel, isNotice };
