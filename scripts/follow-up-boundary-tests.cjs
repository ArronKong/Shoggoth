"use strict";

const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const deadline = Date.now() + 180_000;
const sentAt = deadline - 240_000;

function createFixture(t) {
  const root = fs.mkdtempSync("/private/tmp/sg-fb-");
  const workers = new Map();
  const close = async () => {
    await Promise.all(
      [...workers].map(([child, closed]) => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        return closed;
      }),
    );
    fs.rmSync(root, { recursive: true, force: true });
  };
  t.after(close);
  return { boot: (data) => boot(root, workers, data), close };
}

async function boot(root, workers, data) {
  const child = fork(
    path.join(__dirname, "follow-up-boundary-mailbox.cjs"),
    [root, JSON.stringify({ sentAt, ...data })],
    {
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, NO_PROXY: "localhost,127.0.0.1" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const closed = once(child, "exit");
  workers.set(child, closed);
  const pending = new Map();
  let sequence = 0;
  const ready = Promise.withResolvers();
  child.on("message", ({ ready: started, fatal, id, error, value }) => {
    if (started) return ready.resolve();
    if (fatal) return ready.reject(new Error(fatal));
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(Object.assign(new Error(error.message), error));
    else request.resolve(value);
  });
  void closed.then(([code, signal]) => {
    const error = new Error(`Service worker exited with ${code ?? signal}`);
    ready.reject(error);
    for (const request of pending.values()) request.reject(error);
  });
  await ready.promise;
  return {
    pid: child.pid,
    exited: closed,
    call(op, input) {
      const id = ++sequence;
      const request = Promise.withResolvers();
      pending.set(id, request);
      child.send({ id, op, input });
      return request.promise;
    },
    async stop() {
      const result = await this.call("stop");
      assert.deepEqual(await closed, [0, null]);
      assert.deepEqual(result.forbidden, []);
      return result;
    },
  };
}

function requireReply(row, reason = "replied") {
  assert.equal(row.item.state, "completed");
  assert.equal(row.item.reason, reason);
  assert.equal(row.eventIds.length, 1);
}

test("A07 recovers a missed reply across full Service exits before and after deadline", {
  timeout: 30_000,
}, async (t) => {
  for (const relativeRestart of [-30_000, 30_000]) {
    const fixture = createFixture(t);
    try {
      const indices = [1];
      const first = await fixture.boot({ indices, now: deadline - 90_000, replies: [] });
      const rows = await first.call("seed", { records: [{ index: 1, deadlineAt: deadline }] });
      const [waiting] = await first.call("drive", { rows, now: deadline - 90_000, replies: [] });
      assert.equal(waiting.item.state, "waiting");
      assert.ok(waiting.item.lastVerifiedAt);
      assert.deepEqual(waiting.eventIds, []);
      await first.stop();

      const replies = [{ index: 1, at: deadline - 60_000 }];
      const now = deadline + relativeRestart;
      const restarted = await fixture.boot({ indices, now, replies });
      assert.notEqual(restarted.pid, first.pid);
      await restarted.call("drive", { rows, now, replies });
      const [afterDeadline] = await restarted.call("drive", {
        rows,
        now: deadline + 90_000,
        replies,
      });
      requireReply(afterDeadline);
      const [repeated] = await restarted.call("drive", {
        rows,
        now: deadline + 90_000,
        replies,
        hints: [1, 1],
      });
      assert.deepEqual(repeated.eventIds, afterDeadline.eventIds);
      assert.ok((await restarted.stop()).reads > 0);
    } finally {
      await fixture.close();
    }
  }
});

test("A06/A07 deadline and wake batches measure durable decisions without mis-reminders or duplicate submissions", {
  timeout: 30_000,
}, async (t) => {
  for (const offlineMs of [0, 86_400_000]) {
    const fixture = createFixture(t);
    const indices = Array.from({ length: 20 }, (_, i) => i + 1);
    const seed = { indices, manualTimers: true, now: deadline - 90_000, replies: [] };
    let active = await fixture.boot(seed);
    const rows = await active.call("seed", {
      multiple: true,
      records: indices.map((index) => ({ index, owner: index % 2, deadlineAt: deadline })),
    });
    const waiting = await active.call("drive", { rows, now: seed.now, replies: [] });
    assert.ok(waiting.every((row) => row.item.state === "waiting" && !row.eventIds.length));
    if (offlineMs) {
      await active.stop();
      active = await fixture.boot(seed);
    }
    const replies = indices
      .filter((index) => index <= 10)
      .map((index) => ({ index, at: deadline - 60_000 }));
    const now = deadline + offlineMs;
    const { snapshot, samples, costs, reads, reviews, actions, outcomes } = await active.call(
      "deadlineBatch",
      { rows, now, replies },
    );
    assert.equal(samples.length, rows.length);
    assert.ok(samples.every((s) => s.checkedAt === now));
    assert.equal(samples.filter((s) => s.reason === "unanswered").length, 10);
    assert.equal(costs.length, rows.length);
    assert.ok(costs.every((cost) => cost.reads > 0 && cost.checks === 1));
    assert.equal(
      costs.reduce((sum, cost) => sum + cost.reads, 0),
      reads,
    );
    assert.deepEqual(outcomes, [{ state: "submitted", count: rows.length }]);
    assert.equal(reviews, rows.length, "one contextual notification per published result");
    assert.equal(actions, 0);
    for (const [i, item] of snapshot.entries()) {
      assert.equal(item.item.reason, i < 10 ? "replied" : "unanswered");
      assert.equal(item.eventIds.length, 1);
    }
    assert.equal(new Set(snapshot.flatMap((item) => item.eventIds)).size, rows.length);
    const repeated = await active.call("drive", {
      rows,
      now: now + 60_000,
      replies,
      hints: [...indices, ...indices],
    });
    assert.deepEqual(
      repeated.map((r) => r.eventIds),
      snapshot.map((r) => r.eventIds),
    );
    assert.equal((await active.stop()).desktop, rows.length);
    const ms = samples.map((s) => s.ms).sort((a, b) => a - b);
    const at = (p) => +ms[Math.ceil(p * ms.length) - 1].toFixed(2);
    t.diagnostic(
      JSON.stringify({
        phase: offlineMs ? "after_restart" : "online",
        simulatedOfflineMs: offlineMs,
        fromTickToCommittedDecisionMs: { p50: at(0.5), p95: at(0.95) },
        samples: samples.length,
        reads,
        readsPerFollowUp: costs.map((c) => c.reads),
        reviews,
        actions,
        duplicateNotices: 0,
        wrongReminders: 0,
      }),
    );
    await fixture.close();
  }
});

test("A08 treats the exact millisecond as on time, and a +1ms reply as late", {
  timeout: 15_000,
}, async (t) => {
  const active = await createFixture(t).boot({
    indices: [1, 2],
    now: deadline - 1_000,
    replies: [],
  });
  const rows = await active.call("seed", {
    records: [
      { index: 1, deadlineAt: deadline, timeZone: "Asia/Shanghai" },
      { index: 2, deadlineAt: deadline, timeZone: "America/Los_Angeles" },
    ],
  });
  for (const row of await active.call("drive", { rows, now: deadline - 1, replies: [] })) {
    assert.equal(row.item.state, "waiting");
    assert.deepEqual(row.eventIds, []);
  }
  const replies = [
    { index: 1, at: deadline },
    { index: 2, at: deadline + 1 },
  ];
  const [onTime, late] = await active.call("drive", {
    rows,
    now: deadline + 1,
    replies,
    hints: [1, 2],
  });
  requireReply(onTime);
  requireReply(late, "late");
  for (const now of [deadline - 24 * 3_600_000, deadline + 24 * 3_600_000]) {
    assert.deepEqual(
      (await active.call("drive", { rows, now, replies, hints: [1, 2] })).map(
        (row) => row.eventIds,
      ),
      [onTime.eventIds, late.eventIds],
    );
  }
  await active.stop();
});

test("A11 a lost delivery receipt cannot redirect publication to a replacement chat", {
  timeout: 20_000,
}, async (t) => {
  const fixture = createFixture(t);
  const initial = { indices: [1], now: deadline - 90_000, replies: [], manualTimers: true };
  const first = await fixture.boot(initial);
  const rows = await first.call("seed", { records: [{ index: 1, deadlineAt: deadline }] });
  const [original] = rows;
  const [waiting] = await first.call("drive", { rows, now: initial.now, replies: [] });
  assert.equal(waiting.item.state, "waiting");
  await first.call("interruptAfterPublication", original.sessionKey);
  await assert.rejects(
    first.call("drive", { rows, now: deadline, replies: [] }),
    /exited with SIGKILL/,
  );
  assert.deepEqual(await first.exited, [null, "SIGKILL"]);

  const restarted = await fixture.boot({ ...initial, now: deadline + 1 });
  assert.notEqual(restarted.pid, first.pid);
  const before = await restarted.call("deliveryState", original.id);
  assert.deepEqual(before, {
    recordState: "completed",
    state: "pending",
    reason: null,
    sessionKey: original.sessionKey,
  });
  assert.equal((await restarted.call("sessionNotices", original)).length, 1);
  const replacement = await restarted.call("replaceSession", original);
  assert.notEqual(replacement.sessionKey, original.sessionKey);
  assert.notEqual(replacement.sessionId, original.sessionId);
  await assert.rejects(restarted.call("detail", { agentId: original.agentId, id: original.id }), {
    code: "WATCH_TARGET_INVALID",
  });

  for (const now of [deadline + 1, deadline + 60_000, deadline + 120_000]) {
    await restarted.call("tickDeliveries", { now });
    assert.deepEqual(await restarted.call("sessionNotices", replacement), []);
  }
  assert.deepEqual(await restarted.call("deliveryState", original.id), {
    recordState: "completed",
    state: "blocked",
    reason: "WATCH_DELIVERY_UNAVAILABLE",
    sessionKey: original.sessionKey,
  });
  assert.deepEqual((await restarted.call("list", original.agentId)).items, []);
  assert.deepEqual((await restarted.call("metrics")).desktopDestinations, []);
  await restarted.stop();
});

test("A12 routes twenty batched replies, preserves the ordinary watch hit, and measures chat delivery", {
  timeout: 25_000,
}, async (t) => {
  const indices = Array.from({ length: 20 }, (_, index) => index + 1);
  const unansweredIndex = 21;
  const sinceMs = deadline - 120_000;
  const active = await createFixture(t).boot({
    indices: [...indices, unansweredIndex],
    now: sinceMs,
    replies: [],
  });
  const allRows = await active.call("seed", {
    multiple: true,
    records: [...indices, unansweredIndex].map((index) => ({
      index,
      owner: index < 11 ? 0 : 1,
      deadlineAt: deadline,
    })),
  });
  const rows = allRows.slice(0, indices.length);
  const unanswered = allRows.at(-1);
  const ordinary = await active.call("seedOrdinary");
  await active.call("drive", { rows, now: sinceMs, replies: [] });
  const initialMetrics = await active.call("metrics");
  const baseline = await active.call("dashboard", sinceMs);
  assert.deepEqual(baseline.items, []);
  assert.deepEqual(baseline.stats.byKind.condition_watch, { ok: 0, error: 0 });

  const owners = new Set(rows.map((row) => row.agentId));
  assert.equal(owners.size, 2);
  for (const agentId of owners) {
    const scope = allRows.filter((row) => row.agentId === agentId);
    const expected = new Set(scope.map((row) => row.id));
    assert.equal(expected.size, agentId === unanswered.agentId ? 11 : 10);
    // The unified list also contains this owner's public monitoring task.
    if (agentId === rows[0].agentId) expected.add(ordinary.id);
    const list = await active.call("list", agentId);
    assert.deepEqual(new Set(list.items.map((row) => row.id)), expected);
    await assert.rejects(
      active.call("detail", { agentId, id: rows.find((row) => row.agentId !== agentId).id }),
      { code: "WATCH_NOT_FOUND" },
    );
  }
  const replies = [],
    batchMs = [];
  const firstBatchAt = performance.now();
  for (const [offset, batch] of [indices.slice(0, 10), indices.slice(10)].entries()) {
    const now = deadline - 60_000 + offset;
    replies.push(...batch.map((index) => ({ index, at: now })));
    const startedAt = performance.now();
    const snapshot = await active.call("drive", {
      rows,
      now,
      replies,
      hints: [...batch, ...batch],
      ordinaryAvailable: true,
    });
    batchMs.push(performance.now() - startedAt);
    for (const [index, row] of snapshot.entries()) {
      if (index >= replies.length) assert.deepEqual(row.eventIds, []);
      else requireReply(row);
    }
  }
  const allChatsObservedMs = performance.now() - firstBatchAt;
  const finished = await active.call("drive", { rows, now: deadline + 1, replies, hints: indices });
  assert.equal(new Set(finished.flatMap((row) => row.eventIds)).size, 20);
  for (const row of finished) requireReply(row);
  const unansweredDetail = await active.call("detail", {
    agentId: unanswered.agentId,
    id: unanswered.id,
  });
  assert.equal(unansweredDetail.item.reason, "unanswered");
  assert.equal((await active.call("sessionNotices", unanswered)).length, 1);
  const dashboard = await active.call("dashboard", sinceMs);
  assert.equal(
    dashboard.items.length,
    21,
    JSON.stringify(await active.call("ordinary", ordinary.id)),
  );
  const expectedActivities = [...rows, { ...ordinary, agentId: rows[0].agentId }];
  const ownership = (activity) => [activity.conversation.sessionKey, activity.agentId].join("/");
  assert.deepEqual(
    dashboard.items.map(ownership).toSorted(),
    expectedActivities
      .map((row) =>
        ownership({
          conversation: { sessionKey: `agent:${row.agentId}:${row.sessionKey}` },
          agentId: row.agentId,
        }),
      )
      .toSorted(),
  );
  assert.equal(dashboard.items.filter((row) => row.title === "Ordinary fixture item").length, 1);
  assert.deepEqual(dashboard.stats.byKind.condition_watch, { ok: 21, error: 0 });
  const byAgent = dashboard.stats.byAgent.toSorted((a, b) => a.agentId.localeCompare(b.agentId));
  const expectedByAgent = [
    { backendId: "shoggoth", agentId: rows[0].agentId, ok: 11, error: 0 },
    { backendId: "shoggoth", agentId: rows[10].agentId, ok: 10, error: 0 },
  ].toSorted((a, b) => a.agentId.localeCompare(b.agentId));
  assert.deepEqual(byAgent, expectedByAgent);
  const pages = await active.call("dashboardPages", sinceMs);
  assert.deepEqual(
    pages.map((page) => page.length),
    [6, 6, 6, 3],
  );
  const paged = pages.flat();
  assert.equal(new Set(paged.map((row) => row.id)).size, 21);
  assert.deepEqual(
    paged.map((row) => row.conversation.sessionKey).toSorted(),
    expectedActivities.map((row) => row.sessionKey).toSorted(),
  );

  const metrics = await active.call("metrics");
  const missed = indices.filter((index) => !metrics.byIndex[index]?.length).length;
  const duplicates = Object.values(metrics.byIndex).reduce(
    (total, times) => total + Math.max(0, times.length - 1),
    0,
  );
  const samples = Object.values(metrics.byIndex)
    .map((times) => times[0])
    .sort((a, b) => a - b);
  assert.equal(samples.length, 20);
  assert.equal(missed, 0);
  assert.equal(duplicates, 0);
  assert.equal(metrics.workRuns, initialMetrics.workRuns);
  assert.equal(metrics.ordinaryReviews - initialMetrics.ordinaryReviews, 1);
  const noticeDestinations = metrics.desktopDestinations.slice(
    initialMetrics.desktopDestinations.length,
  );
  const expectedDestinations = [ordinary.sessionKey, ...allRows.map((row) => row.sessionKey)];
  assert.deepEqual(noticeDestinations.toSorted(), expectedDestinations.toSorted());
  const duration = (ms) => Math.round(ms * 100) / 100;
  const percentile = (fraction) => duration(samples[Math.ceil(samples.length * fraction) - 1]);
  t.diagnostic(
    JSON.stringify({
      fixture:
        "Local child Service with mocked Gmail, ordinary watch probe and review, and native notifications",
      chats: samples.length,
      batchRoundTripMs: batchMs.map(duration),
      allChatsObservedMs: duration(allChatsObservedMs),
      injectionToChatPublishedMs: {
        p50: percentile(0.5),
        p95: percentile(0.95),
        max: duration(samples.at(-1)),
      },
      missedChatNotices: missed,
      duplicateChatNotices: duplicates,
      nativeNotificationSubmissions: noticeDestinations.length,
      missedNativeSubmissions: 0,
      duplicateNativeSubmissions: 0,
      mailboxReads: metrics.reads - initialMetrics.reads,
      newWorkRuns: metrics.workRuns - initialMetrics.workRuns,
      dashboardHits: dashboard.stats.byKind.condition_watch.ok,
      dashboardOrdinaryHits: 1,
      dashboardFollowUpHits: 20,
      deadlineRemindersExcludedFromDashboard: 1,
      ordinaryFixtureReviews: metrics.ordinaryReviews,
    }),
  );
  await active.stop();
});

test("A09 an expired Gmail cursor cannot prove absence and a fresh reply can resolve the gap", {
  timeout: 20_000,
}, async (t) => {
  const initial = { indices: [1], now: deadline - 90_000, replies: [], manualTimers: true };
  const active = await createFixture(t).boot(initial);
  const rows = await active.call("seed", { records: [{ index: 1, deadlineAt: deadline }] });
  const [{ id }] = rows;
  await active.call("drive", { rows, now: initial.now, replies: [] });
  const original = await active.call("evidence", id);
  const expiredInput = { rows, now: deadline, replies: [], expireHistory: true, historyOffset: 1 };
  const [gap] = await active.call("drive", expiredInput);
  const gapEvidence = await active.call("evidence", id);
  assert.equal(gap.item.state, "needs_attention");
  assert.equal(gap.item.reason, "history_expired");
  assert.equal(gapEvidence.cursor, original.cursor);
  assert.equal(gapEvidence.fact, null);
  assert.equal(gapEvidence.outbox, "attention");
  assert.equal(gap.eventIds.length, 1);
  assert.deepEqual((await active.call("drive", expiredInput))[0].eventIds, gap.eventIds);

  const recovered = {
    ...expiredInput,
    now: deadline + 1,
    expireHistory: false,
    replies: [{ index: 1, at: deadline - 5_000 }],
    hints: [1, 1],
  };
  const [result] = await active.call("drive", recovered);
  assert.equal(result.item.reason, "replied");
  assert.equal(result.item.state, "completed");
  assert.equal(result.eventIds.length, 2);
  assert.deepEqual((await active.call("drive", recovered))[0].eventIds, result.eventIds);
  const evidence = await active.call("evidence", id);
  assert.equal(evidence.outbox, "reply");
  assert.ok(evidence.fact);
  t.diagnostic(
    JSON.stringify({
      staleCursorPreserved: true,
      coverageNotices: 1,
      recoveryReplyNotices: 1,
      unansweredReminders: 0,
      duplicateChatNotices: 0,
    }),
  );
  await active.stop();
});

test("A10 delayed mailbox proofs cannot advance a rescheduled, canceled or revoked follow-up", {
  timeout: 30_000,
}, async (t) => {
  const scenarios = ["reschedule", "cancel", "revoke"];
  for (const scenario of scenarios) {
    await t.test(scenario, async (step) => {
      const initial = { indices: [1], now: deadline - 90_000, replies: [], manualTimers: true };
      const active = await createFixture(step).boot(initial);
      const rows = await active.call("seed", { records: [{ index: 1, deadlineAt: deadline }] });
      const [row] = rows;
      await active.call("drive", { rows, now: initial.now, replies: [] });
      const original = await active.call("evidence", row.id);
      const began = performance.now();
      const launched = await active.call("enterHeldRead", {
        row,
        now: deadline,
        replies: [{ index: 1, at: deadline - 1 }],
      });
      assert.equal(launched.tool, "GMAIL_FETCH_MESSAGE_BY_THREAD_ID");
      assert.equal(launched.replyIds.length, 1);
      const checking = await active.call("evidence", row.id);
      assert.equal(checking.state, "checking");
      const command = (action, expectedRevision, extra = {}) =>
        active.call("change", {
          agentId: row.agentId,
          id: row.id,
          action,
          expectedRevision,
          ...extra,
        });

      if (scenario === "reschedule") {
        const newSchedule = { deadlineAt: deadline + 120_000, timeZone: "Asia/Shanghai" };
        // Busy checks reject direct reschedule even with the current revision.
        await assert.rejects(command("reschedule", checking.revision, newSchedule), {
          code: "REVISION_CONFLICT",
        });
        const { item: paused } = await command("pause", checking.revision);
        const { item: rescheduled } = await command("reschedule", paused.revision, newSchedule);
        assert.equal(rescheduled.state, "paused");
        assert.equal(rescheduled.deadlineAt, newSchedule.deadlineAt);
      } else if (scenario === "cancel") {
        await assert.rejects(command("cancel", original.revision), { code: "REVISION_CONFLICT" });
        assert.equal((await command("cancel", checking.revision)).item.state, "canceled");
      } else {
        await active.call("revokeMailbox");
      }
      const fenced = await active.call("evidence", row.id);
      await active.call("releaseHeldRead", row.id);
      assert.deepEqual(await active.call("evidence", row.id), fenced);
      assert.equal(fenced.cursor, original.cursor);
      assert.equal(fenced.fact, null);
      assert.equal(fenced.outbox, null);
      assert.ok(fenced.epoch > original.epoch);
      if (scenario === "revoke") assert.equal(fenced.reason, "WATCH_SOURCE_DENIED");
      assert.deepEqual(await active.call("sessionNotices", row), []);
      assert.deepEqual((await active.call("metrics")).desktopDestinations, []);
      step.diagnostic(
        JSON.stringify({
          scenario,
          blockedOldReplies: 1,
          cursorUnchanged: true,
          chatNotices: 0,
          desktopSubmissions: 0,
          roundTripMs: Math.round((performance.now() - began) * 100) / 100,
        }),
      );
      await active.stop();
    });
  }
});
