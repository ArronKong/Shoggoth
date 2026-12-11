"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { TranscriptStore, transcriptEventId } = require("../app/agent-service/transcript-store");
const { resolveServicePaths } = require("../app/agent-service/paths");

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
const drain = () => new Promise((resolve) => setImmediate(resolve));

function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-transcript-async-"));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
    trustedRoot: root,
  });
  const stores = [];
  return {
    root,
    paths,
    create(extra = {}) {
      const store = new TranscriptStore({ paths, now: () => 1700000000000, ...options, ...extra });
      stores.push(store);
      store.open();
      return store;
    },
    async cleanup() {
      for (const store of stores) {
        if (store.opened) await store.close();
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeToolEvent(i, overrides = {}) {
  return {
    profileId: "profile-1",
    sessionId: "session-1",
    id: overrides.id || transcriptEventId("async-tool", i),
    runId: "run-1",
    kind: i % 2 === 0 ? "tool_call" : "tool_result",
    content: {
      transcriptType: i % 2 === 0 ? "tool.start" : "tool.result",
      toolCallId: `call-${i}`,
      tool: { name: "bash", kind: "execute", status: i % 2 === 0 ? "in_progress" : "completed" },
    },
    contextContent: {
      transcriptType: i % 2 === 0 ? "tool.start" : "tool.result",
      toolCallId: `call-${i}`,
      contextComplete: true,
      tool: {
        name: "bash",
        kind: "execute",
        arguments: { command: `echo step-${i}` },
        output: `result-${i}-${"x".repeat(128)}`,
      },
    },
    runtimeRef: null,
    contextExcluded: false,
    occurredAt: 1700000000000 + i,
    ...overrides,
  };
}

test("20-event appendEventAsync tool burst keeps 1ms timer unblocked with 0 main-thread fsyncSync and >=70% fewer worker fsyncs", async () => {
  const f = fixture();
  const origFsyncSync = fs.fsyncSync;
  let mainFsyncCount = 0;
  try {
    const store = f.create();
    // Warm up session directory and worker thread
    await store.appendEventAsync(makeToolEvent(0));
    await store.flush("profile-1", "session-1");
    const statsBefore = store.writer.getStats();

    fs.fsyncSync = function (...args) {
      mainFsyncCount += 1;
      return origFsyncSync.apply(this, args);
    };

    const timerStart = performance.now();
    let timerDelayMs = 0;
    const timerPromise = new Promise((resolve) => {
      setTimeout(() => {
        timerDelayMs = performance.now() - timerStart;
        resolve();
      }, 1);
    });

    const promises = [];
    for (let i = 1; i <= 20; i += 1) {
      promises.push(store.appendEventAsync(makeToolEvent(i)));
    }
    const enqueueMainFsyncs = mainFsyncCount;
    await timerPromise;
    await store.flush("profile-1", "session-1");
    const results = await Promise.all(promises);
    const statsAfter = store.writer.getStats();

    assert.equal(enqueueMainFsyncs, 0, "appendEventAsync must not execute fsyncSync on the main thread");
    assert.equal(mainFsyncCount, 0, "async worker commit path must not execute fsyncSync on the main thread");
    assert.ok(timerDelayMs < 25, `expected 1ms timer delay < 25ms during 20-event burst, got ${timerDelayMs.toFixed(2)}ms`);

    const burstBatches = statsAfter.batches - statsBefore.batches;
    const burstJournalFsyncs = statsAfter.journalFsyncs - statsBefore.journalFsyncs;
    const burstTotalFsyncs = statsAfter.totalFsyncs - statsBefore.totalFsyncs;
    assert.equal(burstBatches, 1, "synchronous 20-event burst should coalesce into 1 worker batch");
    assert.equal(burstJournalFsyncs, 1, "coalesced batch should execute exactly 1 journal fsync");
    // Baseline 20 tool events = 120 fsyncSync (6 per event); >=70% reduction means <= 36 fsyncs.
    assert.ok(burstTotalFsyncs <= 36, `expected <= 36 worker fsyncs (>=70% reduction vs 120), got ${burstTotalFsyncs}`);

    assert.equal(results.length, 20);
    assert.deepEqual(results.map((e) => e.seq), Array.from({ length: 20 }, (_, idx) => idx + 2));
    // Verify context-content bodies are readable and verified from disk after flush
    for (const event of results) {
      const resolved = store.contextEvent("profile-1", "session-1", event);
      assert.equal(resolved.content.tool.name, "bash");
    }
  } finally {
    fs.fsyncSync = origFsyncSync;
    await f.cleanup();
  }
});

test("synchronous validation, seq order, idempotency and conflict detection run before enqueueing", async () => {
  const f = fixture();
  try {
    const store = f.create();
    const p1 = store.appendEventAsync(makeToolEvent(1, { id: "ev-1" }));
    const p1Dup = store.appendEventAsync(makeToolEvent(1, { id: "ev-1" }));
    assert.throws(
      () => store.appendEventAsync(makeToolEvent(2, { id: "ev-1" })),
      (error) => error.code === "TRANSCRIPT_EVENT_CONFLICT",
    );
    const p2 = store.appendEventAsync(makeToolEvent(2, { id: "ev-2" }));
    const [e1, e1Dup, e2] = await Promise.all([p1, p1Dup, p2]);
    assert.equal(e1.seq, 1);
    assert.equal(e1Dup.seq, 1);
    assert.equal(e2.seq, 2);
    assert.equal(store.getRevision("profile-1", "session-1"), 2);
  } finally {
    await f.cleanup();
  }
});

test("subscribeChanges fires only after both events.jsonl and manifest.json commit to disk in FIFO order", async () => {
  const f = fixture();
  try {
    const store = f.create();
    const changes = [];
    store.subscribeChanges((change) => {
      const manifestPath = path.join(
        f.paths.agentsDir, change.profileId, "transcripts", change.sessionId, "manifest.json",
      );
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.ok(manifest.revision >= change.revision, "manifest.json must be committed before listener runs");
      const snapshot = store.getIndexSnapshot(change.profileId, change.sessionId);
      assert.ok(snapshot.revision >= change.revision);
      changes.push(change);
    });

    const p1 = store.appendEventAsync(makeToolEvent(1, { id: "sub-1" }));
    const p2 = store.appendEventAsync(makeToolEvent(2, { id: "sub-2" }));
    const p3 = store.appendEventAsync(makeToolEvent(3, { id: "sub-3" }));
    assert.equal(changes.length, 0, "no change notifications before disk commit");
    await Promise.all([p1, p2, p3]);
    await drain();

    assert.deepEqual(
      changes.map((c) => [c.eventId, c.revision, c.lastEventSeq]),
      [["sub-1", 1, 1], ["sub-2", 2, 2], ["sub-3", 3, 3]],
    );
  } finally {
    await f.cleanup();
  }
});

test("flush() before close() persists all acknowledged events and survives cold replay + _repairPartialTail", async () => {
  const f = fixture();
  try {
    const store = f.create();
    for (let i = 1; i <= 5; i += 1) {
      store.appendEventAsync(makeToolEvent(i, { id: `durable-${i}` }));
    }
    // close() must await flushAll() so all 5 events are durable on disk
    await store.close();

    // Append a simulated partial crash tail to events.jsonl
    const logPath = path.join(f.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    fs.appendFileSync(logPath, '{"schemaVersion":1,"seq":6,"partial":', { mode: 0o600 });

    const reopened = f.create();
    const events = reopened.listEvents("profile-1", "session-1");
    assert.equal(events.length, 5);
    assert.deepEqual(events.map((e) => e.id), ["durable-1", "durable-2", "durable-3", "durable-4", "durable-5"]);
    for (const event of events) {
      const ctx = reopened.contextEvent("profile-1", "session-1", event);
      assert.equal(ctx.content.tool.name, "bash");
    }
    // Tamper detection remains active after async flush + cold replay
    fs.unlinkSync(logPath);
    assert.throws(
      () => reopened.listEvents("profile-1", "session-1"),
      (error) => error.code === "TRANSCRIPT_SOURCE_CHANGED",
    );
  } finally {
    await f.cleanup();
  }
});

test("worker error and unexpected worker exit poison TranscriptStore with TRANSCRIPT_COMMIT_UNCERTAIN and emit no changes", async () => {
  // Case 1: Worker returns an error
  const f1 = fixture();
  try {
    const failingWriter = {
      writeBatch() {
        const err = new Error("synthetic worker write/fsync failure");
        err.code = "EIO";
        return Promise.reject(err);
      },
      async close() {},
    };
    const store = f1.create({ writer: failingWriter });
    const changes = [];
    store.subscribeChanges((c) => changes.push(c));

    await assert.rejects(
      store.appendEventAsync(makeToolEvent(1, { id: "poison-1" })),
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN" && error.committedUncertain === true,
    );
    assert.ok(store.poisonError?.code === "TRANSCRIPT_COMMIT_UNCERTAIN");
    assert.throws(
      () => store.appendEventAsync(makeToolEvent(2, { id: "poison-2" })),
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN",
    );
    await drain();
    assert.deepEqual(changes, [], "poisoned batch must not emit subscribeChanges");
  } finally {
    await f1.cleanup();
  }

  // Case 2: Real worker unexpectedly exits mid-flight
  const f2 = fixture();
  try {
    const store = f2.create();
    // Warm up worker
    await store.appendEventAsync(makeToolEvent(0, { id: "before-crash" }));
    await store.flush("profile-1", "session-1");
    assert.ok(store.writer?.worker, "real worker should be running");

    const changes = [];
    store.subscribeChanges((c) => changes.push(c));
    const inflight = store.appendEventAsync(makeToolEvent(1, { id: "during-crash" }));
    // Dispatch immediately and terminate the worker before it can reply
    const flushPromise = store.flush("profile-1", "session-1");
    await store.writer.worker.terminate();

    await assert.rejects(
      inflight,
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN" && error.committedUncertain === true,
    );
    await assert.rejects(
      flushPromise,
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN" && error.committedUncertain === true,
    );
    assert.equal(store.poisonError?.code, "TRANSCRIPT_COMMIT_UNCERTAIN");
    await drain();
    assert.deepEqual(changes, [], "aborted worker exit must not emit subscribeChanges");
  } finally {
    await f2.cleanup();
  }
});

test("getCachedEvent stays readable while async batch writes are in-flight and still rejects tampering after flush", async () => {
  const f = fixture();
  try {
    let releaseBatch;
    let onWriteStarted;
    const writeStarted = new Promise((resolve) => { onWriteStarted = resolve; });
    const delayedWriter = {
      writeBatch(batch) {
        // Simulate worker already mutating events.jsonl before replying with new identity.
        fs.appendFileSync(batch.logPath, batch.lines);
        onWriteStarted();
        return new Promise((resolve) => {
          releaseBatch = () => resolve({
            journalIdentity: f.store._fileIdentity(batch.logPath),
            manifestIdentity: f.store._fileIdentity(batch.manifestPath),
          });
        });
      },
      async close() {},
    };
    const store = f.create({ writer: delayedWriter });
    f.store = store;

    store.appendEvent({
      profileId: "profile-1",
      sessionId: "session-1",
      id: "committed-baseline",
      runId: "run-1",
      kind: "assistant",
      content: { text: "baseline answer", transcriptType: "text", phase: "final_answer" },
      occurredAt: 1000,
    });

    const inflight = store.appendEventAsync({
      profileId: "profile-1",
      sessionId: "session-1",
      id: "inflight-event",
      runId: "run-2",
      kind: "assistant",
      content: { text: "in-flight answer", transcriptType: "text", phase: "final_answer" },
      occurredAt: 2000,
    });
    await writeStarted;

    // On-disk events.jsonl identity has changed while the worker batch is still in-flight,
    // so cachedJournalIdentity is null, yet getCachedEvent must still serve the live cache.
    assert.equal(store.hasPendingWrites("profile-1", "session-1"), true);
    assert.equal(store.cachedJournalIdentity("profile-1", "session-1"), null);
    assert.equal(store.getCachedEvent("profile-1", "session-1", "committed-baseline")?.id, "committed-baseline");
    assert.equal(store.getCachedEvent("profile-1", "session-1", "inflight-event")?.id, "inflight-event");

    releaseBatch();
    await inflight;
    assert.equal(store.hasPendingWrites("profile-1", "session-1"), false);
    assert.equal(store.getCachedEvent("profile-1", "session-1", "committed-baseline")?.id, "committed-baseline");

    // After flush, external tampering on disk must still invalidate getCachedEvent.
    const logPath = path.join(f.paths.agentsDir, "profile-1", "transcripts", "session-1", "events.jsonl");
    fs.appendFileSync(logPath, "\n");
    assert.equal(store.getCachedEvent("profile-1", "session-1", "committed-baseline"), undefined);
  } finally {
    await f.cleanup();
  }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`ok - ${name}`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`not ok - ${name}`);
      console.error(error);
    }
  }
  if (passed === tests.length) {
    console.log(`${passed}/${tests.length} transcript async queue tests passed`);
  }
})();
