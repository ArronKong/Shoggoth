"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const {
  createDefaultDocuments,
  VIEW_HEADERS,
  EMPTY_VIEW_MESSAGES,
  V3_DEFAULT_AGENTS,
} = require("../app/agent-service/agent-definition-defaults");
const { renderRoomPrompt, systemText } = require("../app/agent-service/group-room-prompt");
const { DEFAULT_HEARTBEAT, parseHeartbeat } = require("../app/agent-service/heartbeat-document");
const {
  SHOGGOTH_PRODUCT_DEVELOPER_INSTRUCTIONS,
  SHOGGOTH_EXTERNAL_PRODUCT_DEVELOPER_INSTRUCTIONS,
} = require("../app/agent-service/product-capability-manifest");
const { parseMemberReply } = require("../app/agent-service/group-reply-format");
const { createLegacyV4Identity } = require("../app/agent-service/agent-definition-legacy-defaults");
const { DEFAULT_TOOL_REGISTRY } = require("../app/agent-service/mcp-product-tool-controller");

const noFixedChinese = (value, label) =>
  assert.doesNotMatch(
    String(value),
    /\p{Script=Han}/u,
    `${label} has fixed Chinese text without an App locale branch`,
  );

test("Agent default documents and generated-view instructions use English", () => {
  for (const [kind, body] of Object.entries(createDefaultDocuments("Test Agent")))
    noFixedChinese(body, kind);
  for (const [kind, body] of Object.entries(VIEW_HEADERS)) noFixedChinese(body, `${kind} header`);
  for (const [kind, body] of Object.entries(EMPTY_VIEW_MESSAGES))
    noFixedChinese(body, `${kind} empty message`);
  assert.match(createDefaultDocuments().SOUL, /user.s current language/u);
});

test("English defaults preserve user names and exact legacy migration identity", () => {
  assert.ok(createDefaultDocuments("测试代理").IDENTITY.includes("- Name: 测试代理"));
  assert.ok(
    createDefaultDocuments("测试\n代理").IDENTITY.includes('Profile name (JSON): "测试\\n代理"'),
  );
  assert.equal(
    crypto.createHash("sha256").update(V3_DEFAULT_AGENTS).digest("hex"),
    "3f7eafac954ecfc0272fc7e8d7c42282099324864557353b9d92c8022a9746c2",
  );
  assert.equal(
    crypto.createHash("sha256").update(createLegacyV4Identity("Test Agent")).digest("hex"),
    "ebb8b07d619cb4e2dda7a2e7e4af5c3856816706e105007e6ebf17b3e2eb141f",
  );
  assert.ok(createLegacyV4Identity("旧\n名字").includes('Profile name (JSON): "旧\\n名字"'));
});

test("group rules and system metadata are English while user text stays unchanged", () => {
  const member = { id: "a", displayName: "Owner", state: "active" };
  const input = {
    group: { name: "Test" },
    member,
    members: [member],
    ownerId: "a",
    earlier: [],
    current: [],
    order: [{ memberId: "a", status: "speaking" }],
    position: 0,
    note: "New user message",
  };
  noFixedChinese(renderRoomPrompt(input), "group prompt");
  noFixedChinese(
    systemText({ system: { eventType: "turn_failed", memberId: "a" } }, () => "Owner"),
    "group system event",
  );
  const body = "请用中文回答，不改写这条原文。";
  const prompt = renderRoomPrompt({
    ...input,
    current: [{ id: "m", seq: 1, author: { kind: "user" }, body }],
  });
  assert.ok(prompt.includes(`user: ${body}`));
  assert.match(prompt, /Reply in the user.s language/u);
});

test("the English heartbeat checks Spark Notes without any web sources", () => {
  noFixedChinese(DEFAULT_HEARTBEAT, "heartbeat default");
  assert.deepEqual(parseHeartbeat(DEFAULT_HEARTBEAT), {
    body: DEFAULT_HEARTBEAT,
    empty: true,
    inspiration: false,
    web: [],
  });
});

test("shared native and external product instructions use English", () => {
  const localizedDownloadLabel = '"下载" in Simplified Chinese';
  const watch = require("../app/agent-service/product-help-catalog").PRODUCT_HELP_CATALOG.find(
    (item) => item.id === "condition-watch",
  );
  const watchNames = `Call the feature ${watch.content["zh-CN"].title} in Chinese and ${watch.content.en.title} in English.`;
  assert.ok(SHOGGOTH_PRODUCT_DEVELOPER_INSTRUCTIONS.includes(watchNames));
  assert.ok(!SHOGGOTH_EXTERNAL_PRODUCT_DEVELOPER_INSTRUCTIONS.includes(watchNames));
  for (const [label, instructions] of [
    [
      "native product instructions",
      SHOGGOTH_PRODUCT_DEVELOPER_INSTRUCTIONS.replace(watchNames, ""),
    ],
    ["external product instructions", SHOGGOTH_EXTERNAL_PRODUCT_DEVELOPER_INSTRUCTIONS],
  ]) {
    assert.match(instructions, /use the file name or a short description/u, label);
    assert.match(instructions, /keep the supplied link target/u, label);
    assert.match(instructions, /published file link reveals the file in Finder/u, label);
    assert.match(
      instructions,
      /Use "Download" only when the user needs to transfer the file/u,
      label,
    );
    assert.doesNotMatch(instructions, /Open in Finder|在 Finder 中打开/iu, label);
    assert.ok(instructions.includes(localizedDownloadLabel), label);
    noFixedChinese(
      instructions.replace(localizedDownloadLabel, "").replace("Feishu/Lark (飞书)", "Feishu/Lark"),
      label,
    );
  }
});

test("model-visible product tool descriptions and schema guidance use English", () => {
  const inspect = (value, label) => {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (["description", "title"].includes(key) && typeof item === "string")
        noFixedChinese(item, `${label}.${key}`);
      if (item && typeof item === "object") inspect(item, `${label}.${key}`);
    }
  };
  for (const tool of DEFAULT_TOOL_REGISTRY.mcpDefinitions()) inspect(tool, tool.name);
});

test("English group reply markers work alongside saved Chinese replies", () => {
  for (const [reply, attachment] of [
    ["Reply to", "Attachment"],
    ["回复", "附件"],
  ]) {
    const value = parseMemberReply(
      `${reply} #12\n结果保持中文。\n${attachment}: /tmp/测试 文件.txt`,
    );
    assert.equal(value.replyToSeq, 12);
    assert.equal(value.body, "结果保持中文。");
    assert.equal(value.attachmentLines[0]?.path, "/tmp/测试 文件.txt");
  }
  assert.equal(
    parseMemberReply("Attachment: is mentioned in this sentence.\nOrdinary ending.").attachmentLines
      .length,
    0,
  );
});
