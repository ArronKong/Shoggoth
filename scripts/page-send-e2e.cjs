"use strict";

// Real local Service, tool leases, transcript and live stream. Only the model
// transport and encryption are fixtures. No personal data or provider calls.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { SERVICE_PROTOCOL_VERSION } = require("../app/agent-service/service-protocol-version");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");

function call(f, run, name, args, callId = crypto.randomUUID()) {
  const { runtimeProfileId, runtimeAccountId } = run.runtimeSessionRef;
  return f.service.workRunCoordinator.invokeRuntimeCapability(
    {
      runId: run.id,
      runtimeProfileId,
      runtimeAccountId,
      kind: "mcp",
      toolName: name,
    },
    (scope) =>
      f.service.mcpProductToolController.handle(
        name,
        args,
        { profileId: run.profileId, callId },
        scope,
      ),
  );
}

function rpc(f, method, params) {
  return requestService(f.paths, {
    token: readClientToken(f.paths),
    version: SERVICE_PROTOCOL_VERSION,
    method,
    params,
  });
}

async function cards(f, session) {
  const history = await rpc(f, "chat.history", {
    sessionKey: session.sessionKey,
    cursor: null,
    limit: 50,
  });
  return history.messages
    .flatMap((item) => item.payload.message?.content ?? [])
    .filter((part) => part.type === "page_artifact");
}

function pageFiles(f) {
  const dir = path.join(f.paths.stateDir, "pages");
  return fs
    .readdirSync(dir, { recursive: true })
    .sort()
    .flatMap((name) => {
      const file = path.join(dir, name);
      return fs.statSync(file).isFile() ? [[name, fs.readFileSync(file)]] : [];
    });
}

async function exercise(f) {
  const original = f.createSession();
  const author = await f.send(original.sessionKey, "page-author", "整理一份冬季新疆行程示例。");
  fs.writeFileSync(
    path.join(f.workspace, "mountains.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 80"><path fill="#c5e2eb" d="M0 80 180 24 260 52 410 3 570 64 646 32 800 80Z"/></svg>',
  );
  const source = (title) => `import { Page, Section, Text, Image } from "shoggoth/page";
    export default function Trip() {
      return <Page title="${title}" summary="乌鲁木齐出发，经喀纳斯、禾木，到喀什。" width="wide" lang="zh-CN">
        <Section heading="北疆雪景"><Text>第 1 至 6 天 · 乌鲁木齐、阿勒泰、喀纳斯与禾木</Text></Section>
        <Section heading="南疆人文"><Text>第 7 至 11 天 · 喀什古城与塔县</Text></Section>
        <Section heading="返程安排"><Text>第 12 至 15 天 · 预留天气调整时间</Text></Section>
        <Image src="asset:mountains.svg" alt="雪山示意图" />
      </Page>;
    }`;
  const first = await call(f, author, "page_write", {
    source: source("新疆冬季行程初稿"),
    assetFiles: { "mountains.svg": "mountains.svg" },
  });
  assert.deepEqual(first.missingAssets, []);
  const { pageId } = first;
  const latest = await call(f, author, "page_write", {
    pageId,
    source: source("新疆 15 天冬季行程计划（示例）"),
  });
  assert.equal(latest.revision, 2);
  assert.deepEqual(latest.referencedAssets, ["asset:mountains.svg"]);
  assert.deepEqual(latest.missingAssets, []);
  await f.complete(author, "行程已保存。");
  const before = pageFiles(f);
  assert.ok(before.some(([name]) => name.endsWith("revisions/2.json")));
  const originalCards = await cards(f, original);

  // Re-sending does not require authoring permission.
  f.service.permissionEngine.setProfileOverride(f.profile.id, "page_write", "deny");
  const chat = f.createSession();
  const run = await f.send(
    chat.sessionKey,
    "show-original",
    "把之前做的新疆冬季行程原 Page 发给我。",
  );
  const list = await call(f, run, "page_read", {});
  assert.equal(list.pages.find((p) => p.pageId === pageId).inCurrentSession, false);
  const callId = crypto.randomUUID();
  const direct = (extra) =>
    f.service.mcpProductToolController.handle(
      "page_send",
      { pageId },
      { profileId: f.profile.id, callId: crypto.randomUUID(), ...extra },
    );
  await assert.rejects(direct({}), { code: "PAGE_SCOPE_MISMATCH" });
  await assert.rejects(direct({ federationClient: "hermes" }), { code: "MCP_TOOL_FORBIDDEN" });
  const send = () => call(f, run, "page_send", { pageId }, callId);
  const sent = await send();
  assert.equal(sent.publishedInChat, true);
  assert.equal(sent.pageId, pageId);
  assert.equal(sent.revision, 2);
  assert.notEqual(sent.part.sourceEventId, latest.part.sourceEventId);
  assert.deepEqual(await send(), sent);
  const stream = await rpc(f, "run.subscribe", {
    runId: run.id,
    streamId: null,
    afterSeq: 0,
    limit: 50,
  });
  assert.deepEqual(
    stream.events.filter((e) => e.type === "page_artifact").map((e) => e.payload.part),
    [sent.part],
  );
  await f.complete(run, "这是之前的原页，保留了第 2 版的内容。");
  assert.deepEqual(await cards(f, chat), [sent.part]);

  const compare = await f.send(
    chat.sessionKey,
    "compare-versions",
    "把第 2 版和第 1 版都发来对比。",
  );
  await assert.rejects(call(f, compare, "page_send", { pageId }, callId), {
    code: "MCP_TOOL_STATE_CONFLICT",
  });
  await assert.rejects(call(f, compare, "page_send", { pageId: "missing" }), {
    code: "PAGE_NOT_FOUND",
  });
  await assert.rejects(call(f, compare, "page_send", { pageId, revision: 3 }), {
    code: "PAGE_REVISION_UNAVAILABLE",
  });
  const recent = await call(f, compare, "page_send", { pageId, revision: 2 });
  const old = await call(f, compare, "page_send", { pageId, revision: 1 });
  assert.equal(old.title, first.title);
  assert.equal(old.revision, 1);
  await f.complete(compare, "两版都在上方，可以分别打开查看。");
  const expected = [sent.part, recent.part, old.part];
  assert.deepEqual(await cards(f, chat), expected);
  assert.deepEqual(await cards(f, original), originalCards);
  assert.deepEqual(pageFiles(f), before, "unchanged index, revision files and assets");
  return { original, chat, expected, latest };
}

async function main() {
  const options = { serviceOptions: { memoryCore: false } };
  let f = await openHandoffFixture(options);
  try {
    const { original, chat, expected, latest } = await exercise(f);
    const revoked = f.createSession();
    const run = await f.send(revoked.sessionKey, "revoke-send", "测试撤销发送权限。");
    f.service.permissionEngine.setProfileOverride(f.profile.id, "page_send", "deny");
    assert.throws(
      () => f.service.permissionEngine.authorize({ name: "page_send", profileId: f.profile.id }),
      { code: "MCP_TOOL_FORBIDDEN" },
    );
    await assert.rejects(call(f, run, "page_send", { pageId: latest.pageId }), {
      code: "HOST_CAPABILITY_REVOKED",
    });
    assert.deepEqual(await cards(f, revoked), []);
    await f.close({ remove: false });
    f = await openHandoffFixture({ ...options, root: f.root, transport: f.transport });
    assert.deepEqual(await cards(f, revoked), []);
    assert.deepEqual(await cards(f, chat), expected);
    const page = await rpc(f, "page.get", {
      id: latest.pageId,
      offset: 0,
      maxBytes: 256,
      includeChat: true,
    });
    assert.equal(page.page.revision, 2);
    assert.deepEqual(page.chat, {
      sessionKey: original.sessionKey,
      eventId: latest.part.sourceEventId,
      part: 0,
    });
    console.log(
      "PASS page_send across chats, live stream, replay, saved versions, unchanged Page files and original chat after restart",
    );
  } finally {
    await f.close();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { exercise };
