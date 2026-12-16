#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const helper = path.join(root, "app/manage-ui/src/lib/chatRuntime.ts");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-search-anchor-"));
const outfile = path.join(outDir, "chat-runtime.cjs");

try {
  execFileSync(
    path.join(root, "app/manage-ui/node_modules/.bin/esbuild"),
    [helper, "--bundle", "--platform=node", "--format=cjs", `--outfile=${outfile}`],
    { stdio: "pipe" },
  );
  const { findChatSearchMessage, keyedChatGroups, keyedChatMessages } = createRequire(
    import.meta.url,
  )(outfile);
  const chatPage = fs.readFileSync(path.join(root, "app/manage-ui/src/pages/ChatPage.tsx"), "utf8");
  assert.match(
    chatPage,
    /findChatSearchMessage\(keyedThreadGroups,\s*pendingSearchJump\)/,
    "搜索跳转必须把 messageId 或 Hermes 摘要解析为组内真实消息",
  );
  const slashPending = {
    localSlashId: "command-1",
    role: "system",
    ts: 100,
    parts: [{ type: "text", text: "Running" }],
  };
  const slashDone = { ...slashPending, ts: 200, parts: [{ type: "text", text: "Done" }] };
  assert.equal(
    keyedChatMessages([slashPending])[0].key,
    keyedChatMessages([slashDone])[0].key,
    "updating a command result retains its React key and hide/pin identity",
  );
  assert.equal(
    keyedChatGroups([{ msgs: [slashPending] }])[0].key,
    keyedChatGroups([{ msgs: [slashDone] }])[0].key,
    "command completion cannot remount its visual group",
  );
  assert.notEqual(
    keyedChatMessages([slashPending])[0].key,
    keyedChatMessages([{ ...slashPending, role: "user" }])[0].key,
  );
  const liveGroup = (parts) =>
    keyedChatGroups([{ role: "assistant", msgs: [{ role: "assistant", ts: 100, parts }] }])[0].key;
  assert.equal(
    liveGroup([{ type: "text", text: "progress" }]),
    liveGroup([
      { type: "timeline", steps: [{ kind: "error", text: "stopped" }] },
      { type: "text", text: "progress" },
    ]),
    "settling process details must not remount a live group or reset its expanded state",
  );

  const groups = keyedChatGroups([
    {
      msgs: [{ id: "message-user", role: "user", parts: [{ type: "text", text: "重复关键词" }] }],
    },
    {
      msgs: [
        {
          id: "message-assistant",
          role: "assistant",
          parts: [{ type: "text", text: "部署已经完成，服务运行正常。" }],
        },
        {
          id: "message-later",
          sourceEventIds: ["earlier-progress"],
          role: "assistant",
          parts: [{ type: "text", text: "另一个完全不同的回复" }],
        },
      ],
    },
  ]).map(({ key, item }) => ({ key, messages: keyedChatMessages(item.msgs) }));

  assert.deepEqual(
    findChatSearchMessage(groups, {
      query: "ignored",
      snippet: "ignored",
      messageId: "message-later",
    }),
    {
      groupKey: groups[1].key,
      messageKey: groups[1].messages[1].key,
      message: groups[1].messages[1].item,
    },
    "an exact ID selects the target bubble inside a shared visual group",
  );
  assert.equal(
    findChatSearchMessage(groups, { query: "", snippet: "", messageId: "earlier-progress" })
      ?.messageKey,
    groups[1].messages[1].key,
    "folded progress selects its rendered owner",
  );

  assert.equal(
    findChatSearchMessage(groups, {
      query: "部署",
      snippet: "...部署已经>>>完成<<<，服务运行正常。...",
      role: "assistant",
    })?.messageKey,
    groups[1].messages[0].key,
    "Hermes FTS markers and edge ellipses must resolve against full message text",
  );

  assert.equal(
    findChatSearchMessage(groups, {
      query: "重复关键词",
      snippet: "短",
      role: "assistant",
    }),
    undefined,
    "role must prevent a user hit from landing on an assistant group",
  );

  console.log("chat search anchor unit: PASS");
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
