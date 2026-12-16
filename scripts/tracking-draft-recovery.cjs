"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { deliveryFixture } = require("./fixtures/follow-up-mail-service.cjs");

for (const replied of [false, true]) {
  test(
    "U31/U44 edited draft survives offline restart, " +
      (replied ? "late reply invalidates it" : "requires a new approval"),
    async (t) => {
      const h = await deliveryFixture(t);
      const body = "Please confirm the revised quote.\n\n谢谢！";
      const original = h.identity(h.item);
      await h.command(h.item, "edit", { body });
      const edited = await h.detail(h.id);
      const old = h.identity(edited);
      assert.equal(edited.draft.version, 2);
      await assert.rejects(h.approve(original), { code: "APPROVAL_STALE" });

      const offline = "WATCH_SOURCE_UNAVAILABLE";
      h.state.fault = offline;
      h.advance(h.f.get(h.id).nextDueAt - h.f.now());
      await h.tick();
      const blocked = h.f.get(h.id);
      assert.equal(blocked.reason, offline);
      assert.equal(blocked.draft?.digest, edited.draft.digest);
      assert.ok(!blocked.action);
      await assert.rejects(h.approve(old), { code: "APPROVAL_STALE" });
      assert.deepEqual(h.calls, []);

      await h.restart();
      await h.tick();
      assert.equal(h.f.get(h.id).draft?.digest, edited.draft.digest);
      if (replied) h.reply();
      h.state.fault = null;
      assert.ok(blocked.nextDueAt > h.f.now());
      h.advance(blocked.nextDueAt - h.f.now());
      await h.tick();
      const fresh = await h.detail(h.id);
      await assert.rejects(h.approve(old));
      assert.deepEqual(h.calls, []);
      if (replied) {
        assert.equal(fresh.state, "completed");
        assert.equal(fresh.reason, "late");
        assert.equal(fresh.draft, undefined);
        assert.equal(fresh.sendReview, undefined);
        assert.deepEqual(h.observed, ["aa", "bb"]);
      } else {
        assert.equal(fresh.state, "awaiting_user");
        assert.deepEqual(fresh.draft, edited.draft);
        assert.equal(fresh.draft.body, body);
        assert.equal(fresh.noticeId, edited.noticeId);
        assert.notEqual(fresh.sendReview.actionId, old.actionId);
        await assert.rejects(h.approve({ ...old, expectedRevision: fresh.revision }), {
          code: "APPROVAL_STALE",
        });
        assert.deepEqual(h.observed, ["aa"]);
        assert.deepEqual(h.calls, []);
      }
    },
  );
}

async function offlineEdit(t) {
  const h = await deliveryFixture(t);
  await h.command(h.item, "edit", { body: "Keep this exact version across retries." });
  const edited = await h.detail(h.id);
  const old = h.identity(edited);
  const sealed = h.f.get(h.id).draft.sealed;
  h.state.fault = "WATCH_SOURCE_UNAVAILABLE";
  const next = async () => {
    const due = h.f.get(h.id).nextDueAt;
    assert.ok(due > h.f.now());
    h.advance(due - h.f.now());
    await h.tick();
  };
  await next();
  return { h, edited, old, sealed, next };
}

async function assertBlocked(h, old) {
  const item = await h.detail(h.id);
  assert.equal(item.draft, undefined);
  assert.equal(item.sendReview, undefined);
  await assert.rejects(h.approve({ ...old, expectedRevision: item.revision }));
  assert.deepEqual(h.calls, []);
  return item;
}

test("U44 manual retry after five failed checks keeps the sealed edit hidden until all pages are verified", async (t) => {
  const { h, edited, old, sealed, next } = await offlineEdit(t);
  for (let n = 1; n <= 5; n++) {
    if (n > 1) await next();
    assert.equal(h.f.get(h.id).failures, n);
    assert.equal(h.f.get(h.id).draft?.sealed, sealed);
  }
  assert.equal(h.f.get(h.id).nextDueAt, null);
  const blocked = await assertBlocked(h, old);
  h.state.fault = null;
  h.state.pages = 2;
  await h.command(blocked, "retry");
  for (const remaining of [1, 0]) {
    h.service.tick();
    await h.api.runner.jobs.get(h.id).promise;
    assert.equal(h.state.pages, remaining);
    assert.equal(h.f.get(h.id).draft?.sealed, sealed);
    await assertBlocked(h, old);
  }
  await h.tick();
  const fresh = await h.detail(h.id);
  assert.deepEqual(fresh.draft, edited.draft);
  assert.equal(h.f.get(h.id).draft.sealed, sealed);
  assert.notEqual(fresh.sendReview.actionId, old.actionId);
  await assert.rejects(h.approve({ ...old, expectedRevision: fresh.revision }), {
    code: "APPROVAL_STALE",
  });
  assert.deepEqual(h.observed, ["aa"]);
  assert.deepEqual(h.calls, []);
});

test("U33 revoking mailbox access during backoff drops the edit and prevents automatic recovery", async (t) => {
  const { h, old } = await offlineEdit(t);
  h.state.allowed = false;
  h.service.refreshEventAccess();
  assert.equal(h.f.get(h.id).draft, null);
  assert.equal(h.f.get(h.id).nextDueAt, null);
  h.state.fault = null;
  h.advance(600_000);
  await h.tick();
  await assertBlocked(h, old);
  assert.deepEqual(h.observed, ["aa"]);
});

test("U33 a replacement send grant cannot approve the offline edit", async (t) => {
  const { h, old, next } = await offlineEdit(t);
  h.transport.grant = "replacement";
  h.state.fault = null;
  await next();
  await assert.rejects(h.detail(h.id), { code: "WATCH_SOURCE_DENIED" });
  await assert.rejects(h.approve(old));
  assert.deepEqual(h.calls, []);
});
