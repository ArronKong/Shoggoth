"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { transcriptHistoryItem } = require("../app/agent-service/chat-service-controller");
const { isPublishedNoticeEvent } = require("../app/agent-service/notice-delivery-controller");
const { body, draft, fixture, deliveryFixture } = require("./fixtures/follow-up-mail-service.cjs");
const { fixture: watchFixture, rule, source } = require("./fixtures/follow-up-watch.cjs");

const historyNotice = (event) =>
  transcriptHistoryItem(event).payload.message.shoggoth.proactiveNotice;
function card(event, kind) {
  assert.ok(isPublishedNoticeEvent(event));
  const notice = historyNotice(event);
  assert.equal(notice.cardKind, kind);
  assert.equal(notice.kind, "condition_watch");
  assert.deepEqual(Object.keys(notice).sort(), [
    "cardKind",
    "id",
    "items",
    "kind",
    "sources",
    "title",
    "watchId",
  ]);
  assert.deepEqual(notice.items, []);
  assert.ok(!JSON.stringify(notice).includes(body) && !JSON.stringify(notice).includes(draft));
  return notice;
}

test("local draft links to the published message across edits without a send review", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.advance(180_000);
  await h.tick();
  const event = h.notices()[0],
    notice = card(event, "mail_draft");
  const [summary] = (await h.invoke("followUp.list")).items;
  assert.match(event.content.text, /本地草稿/);
  assert.ok(!event.content.text.includes("正在跟进"));
  assert.equal(summary.noticeId, notice.id);
  assert.equal(summary.sessionKey, h.session.sessionKey);
  assert.ok(!summary.draft && !summary.sendReview);
  assert.equal((await h.turn("进度")("watch_get", { watchId: id })).followUp.noticeId, undefined);
  const item = await h.detail(id);
  assert.equal(item.noticeId, notice.id);
  assert.equal(item.draft.body, draft);
  assert.ok(!item.sendReview && !item.canReconcile);
  const edited = await h.command(item, "edit", { body: "edited locally" });
  assert.equal(edited.noticeId, notice.id);
  assert.ok(!edited.sendReview);
  h.reply();
  h.push();
  await h.tick();
  card(h.notices().at(-1), "mail_reply");
  assert.deepEqual((await h.invoke("followUp.list")).items, []);
  assert.equal((await h.detail(id)).noticeId, undefined);
});

test("only valid, visible Service publications can project a watch into chat history", async (t) => {
  const h = await fixture(t, { rule: { ifNoReply: "remind" } });
  await h.create();
  h.advance(180_000);
  await h.tick();
  const event = h.notices()[0],
    notice = card(event, "mail_reminder");
  const imported = {
    ...event,
    content: { importedFrom: "codex", historyItem: transcriptHistoryItem(event) },
  };
  for (const invalid of [
    imported,
    { ...event, runId: "model" },
    { ...event, id: "wrong-id" },
    { ...event, contextExcluded: true },
    { ...event, content: { ...event.content, redacted: true } },
  ])
    assert.equal(historyNotice(invalid), undefined);
  const legacy = structuredClone(event);
  delete legacy.content.proactiveNotice.cardKind;
  assert.equal(historyNotice(legacy).watchId, notice.watchId);
  assert.ok(!Object.hasOwn(historyNotice(legacy), "cardKind"));
});

test("an attention card can retry its own watch and cannot rebind to the next attempt", async (t) => {
  const h = await fixture(t, { rule: { ifNoReply: "remind" } });
  const id = await h.create();
  h.state.gap = true;
  await h.tick();
  const attention = card(h.notices()[0], "mail_attention");
  const [summary] = (await h.invoke("followUp.list")).items;
  assert.equal(summary.noticeId, attention.id);
  const item = await h.detail(id);
  assert.equal(item.noticeId, attention.id);
  assert.ok(!item.sendReview && !item.canReconcile);
  const retry = await h.command(item, "retry");
  assert.equal(retry.noticeId, undefined);
  await h.tick();
  assert.notEqual((await h.detail(id)).noticeId, attention.id);
  await assert.rejects(h.command(item, "retry"), { code: "REVISION_CONFLICT" });
});

test("an ambiguous receipt stays uncertain until the mailbox confirms the sent message", async (t) => {
  const h = await deliveryFixture(t);
  card(h.notices()[0], "mail_draft");
  assert.match(h.notices()[0].content.text, /修改.*确认发送/);
  h.transport.mode = "timeout";
  await h.approve(h.identity(h.item));
  await h.tick();
  const pending = await h.detail(h.id);
  assert.equal(pending.noticeId, card(h.notices().at(-1), "mail_uncertain").id);
  assert.ok(pending.canReconcile && !pending.sendReview);
  await assert.rejects(h.command(pending, "retry"), { code: "REVISION_CONFLICT" });
  h.transport.mode = "ok";
  await h.reconcile(pending);
  await h.tick();
  assert.equal((await h.detail(h.id)).noticeId, card(h.notices().at(-1), "mail_sent").id);
  assert.equal(h.calls.length, 1);
});

test("only comparison cards point to a price history, including after completion", async (t) => {
  for (const compareHistory of [false, true]) {
    const h = await watchFixture(t);
    await h.create({ ...rule, stopAfterDelivery: true, source: { ...source, compareHistory } });
    await h.tick("480", 0);
    const notice = card(h.events[0], compareHistory ? "product_offer" : "product");
    assert.equal(notice.watchId, h.id);
    assert.deepEqual(await h.list(), []);
    if (compareHistory) assert.equal((await h.detail()).offer.history.count, 1);
    else {
      const closed = await h.detail();
      assert.equal(closed.tracking.group, "history");
      assert.deepEqual(closed.tracking.actions, []);
      assert.equal(Object.hasOwn(closed, "offer"), false);
    }
  }
});

test("ordinary log alerts carry only the relative path as their source", async (t) => {
  const h = await watchFixture(t);
  const log = path.join(h.root, "build.log");
  fs.writeFileSync(log, "start\n");
  await h.create({
    name: "Build",
    source: { kind: "log_file", path: "build.log" },
    predicate: { op: "new_line", contains: "error" },
  });
  await h.tick(null, 0);
  fs.appendFileSync(log, "error in build\n");
  await h.tick();
  assert.deepEqual(card(h.events[0], "file").sources, [{ label: "build.log" }]);
});
