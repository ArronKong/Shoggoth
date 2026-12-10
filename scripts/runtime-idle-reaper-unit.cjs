"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { RuntimeAdapterRegistry } = require("../app/agent-service/runtime-adapter-registry");

const binding = (runtime = "codex", profile = "default") => ({
  runtime, runtimeProfileId: profile, runtimeAccountId: `account-${runtime}`,
});
const deferred = () => {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function harness(extra = {}) {
  let now = 0; let serial = 0;
  const timers = new Map(); const stops = []; const acquisitions = []; const errors = [];
  const registry = new RuntimeAdapterRegistry({
    // This fixture tests queue retirement with generation-only sentinel handles.
    validateHandles: false,
    idleTimeoutMs: 120,
    now: () => now,
    isIdle: () => true,
    setTimer(fn, delay) { const id = ++serial; timers.set(id, { at: now + delay, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    onIdleError(error) { errors.push(error); },
    ...extra,
  });
  for (const runtime of ["codex", "grok-build", "antigravity", "pi", "deepseek-harness"]) {
    registry.register(runtime, {
      async acquire(value, options) { acquisitions.push([value, options]); return { generation: acquisitions.length }; },
      async stop(value) { stops.push(value); },
      async stopAll() {},
    });
  }
  return {
    registry, timers, stops, acquisitions, errors,
    async advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) {
        timers.delete(id); timer.fn();
      }
      await flush();
    },
  };
}

test("all enabled runtime adapters retire only after the full idle window, then reacquire", async () => {
  const h = harness();
  for (const runtime of ["codex", "grok-build", "antigravity", "pi", "deepseek-harness"]) {
    await h.registry.acquire(binding(runtime), { workspace: "/fixture" });
  }
  await h.advance(119); assert.equal(h.stops.length, 0);
  await h.advance(1); assert.equal(h.stops.length, 5);
  assert.equal(h.timers.size, 0);
  const cold = await h.registry.acquire(binding());
  assert.equal(cold.generation, 6);
  await h.registry.stopAll();
});

test("only the two most recent Codex profiles keep their single reusable host warm", async () => {
  const h = harness({ warmTimeoutMs: 900 });
  for (const id of ["first", "second", "third"]) {
    await h.registry.acquire(binding("codex", id)); h.registry.keepWarm(binding("codex", id));
  }
  await h.registry.acquire(binding("pi", "per-run")); h.registry.keepWarm(binding("pi", "per-run"));
  await h.advance(120);
  assert.deepEqual(h.stops.map(row => row.runtimeProfileId).sort(), ["first", "per-run"]);
  await h.advance(779); assert.equal(h.stops.length, 2);
  await h.advance(1); assert.equal(h.stops.length, 4);
  await h.registry.stopAll();
});

test("actual host identity distinguishes creation from reuse even without elapsed idle time", async () => {
  let host = {}, states = [];
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  registry.register("codex", { acquire: async () => host, stop: async () => {}, stopAll: async () => {} });
  states.push((await registry.acquireObserved(binding())).hostState);
  states.push((await registry.acquireObserved(binding())).hostState);
  host = {};
  states.push((await registry.acquireObserved(binding())).hostState);
  assert.deepEqual(states, ["created", "reused", "created"]);
});

test("active work, approvals, login or unverified activity prevent retirement", async () => {
  for (const activity of [false, undefined, Promise.resolve(true), "unknown"]) {
    let idle = activity;
    const h = harness({ isIdle: () => idle });
    await h.registry.acquire(binding());
    await h.advance(120); await h.advance(120);
    assert.equal(h.stops.length, 0);
    idle = true;
    await h.advance(120); assert.equal(h.stops.length, 1);
  }
  const h = harness({ isIdle: () => { throw new Error("activity unavailable"); } });
  await h.registry.acquire(binding()); await h.advance(120);
  assert.equal(h.stops.length, 0);
  await h.registry.stopAll();
});

test("a new acquire resets idle time without keeping unrelated profiles alive", async () => {
  const h = harness();
  await h.registry.acquire(binding("codex", "first"));
  await h.registry.acquire(binding("codex", "second"));
  await h.advance(100);
  await h.registry.acquire(binding("codex", "first"));
  await h.advance(20);
  assert.deepEqual(h.stops.map((b) => b.runtimeProfileId), ["second"]);
  await h.advance(100);
  assert.deepEqual(h.stops.map((b) => b.runtimeProfileId), ["second", "first"]);
});

test("requests arriving during idle cleanup wait and acquire a fresh host", async () => {
  const h = harness(); const stopped = deferred(); let generation = 0;
  h.registry.register("test-runtime", {
    async acquire() { return ++generation; },
    stop() { return stopped.promise; },
    async stopAll() {},
  });
  const b = binding("test-runtime");
  assert.equal(await h.registry.acquire(b), 1);
  await h.advance(120);
  let returned = false;
  const next = h.registry.acquire(b).then((value) => { returned = true; return value; });
  await flush(); assert.equal(returned, false); assert.equal(generation, 1);
  stopped.resolve();
  assert.equal(await next, 2);
  await h.registry.stopAll();
});

test("pending startup is not timed out as an idle runtime", async () => {
  const h = harness(); const ready = deferred(); let stopped = false;
  h.registry.register("test-runtime", {
    acquire() { return ready.promise; }, stop() { stopped = true; }, stopAll() {},
  });
  const starting = h.registry.acquire(binding("test-runtime"));
  await h.advance(1000); assert.equal(stopped, false);
  ready.resolve({ ready: true }); await starting;
  await h.advance(119); assert.equal(stopped, false);
  await h.advance(1); assert.equal(stopped, true);
});

test("request leases cover the acquire/use gap and release on rejection without retaining other bindings", async () => {
  const h = harness(), acquired = deferred(), response = deferred();
  const first = binding("antigravity", "first"), second = binding("antigravity", "second");
  await h.registry.acquire(second);
  const request = h.registry.withActivity(async () => {
    await h.registry.acquire(first);
    await h.registry.acquire(first); // One request can acquire the same binding repeatedly.
    acquired.resolve();
    await response.promise;
  });
  await acquired.promise;
  assert.equal(h.registry.isBindingActive(first), true);
  await h.advance(120);
  assert.deepEqual(h.stops, [second]);
  const rejected = assert.rejects(request, /request failed/);
  response.reject(new Error("request failed")); await rejected;
  assert.equal(h.registry.isBindingActive(first), false);
  await h.advance(119); assert.deepEqual(h.stops, [second]);
  await h.advance(1); assert.deepEqual(h.stops, [second, first]);
});

test("concurrent request leases survive one caller finishing; detached work cannot leak a completed lease", async () => {
  const h = harness(), first = deferred(), second = deferred(), acquired = deferred();
  const b = binding("pi"), late = deferred();
  let background;
  const one = h.registry.withActivity(async () => {
    await h.registry.acquire(b);
    background = late.promise.then(() => h.registry.acquire(binding("pi", "late")));
    acquired.resolve();
    await first.promise;
  });
  await acquired.promise;
  const two = h.registry.withActivity(async () => { await h.registry.acquire(b); await second.promise; });
  await flush();
  first.resolve(); await one;
  await h.advance(120); assert.equal(h.stops.length, 0);
  second.resolve(); await two;
  late.resolve(); await background;
  assert.equal(h.registry.isBindingActive(binding("pi", "late")), false);
  await h.advance(120); assert.equal(h.stops.length, 2);
});

test("cleanup failures are reported and are never turned into successful reacquisition", async () => {
  const h = harness(); const stopped = deferred(); const error = new Error("cleanup incomplete");
  h.registry.register("test-runtime", {
    acquire() { return {}; }, stop() { return stopped.promise; }, stopAll() {},
  });
  await h.registry.acquire(binding("test-runtime")); await h.advance(120);
  const next = h.registry.acquire(binding("test-runtime"));
  stopped.reject(error);
  await assert.rejects(next, (failure) => failure === error);
  await flush(); assert.deepEqual(h.errors, [error]); assert.equal(h.timers.size, 0);
});

test("service shutdown clears idle timers and cannot resurrect an acquiring host", async () => {
  const h = harness();
  await h.registry.acquire(binding());
  await h.registry.stopAll();
  assert.equal(h.timers.size, 0);
  await h.advance(1000); assert.equal(h.stops.length, 0);
  await h.registry.acquire(binding());
  await h.advance(120); assert.equal(h.stops.length, 1);
});

test("keepWarm retains Codex, OpenCode, and DeepSeek fairly without starving Codex", async () => {
  const h = harness({ warmTimeoutMs: 900, maxWarmBindings: 4, maxWarmPerRuntime: 2 });
  h.registry.register("opencode", {
    async acquire(value, options) { h.acquisitions.push([value, options]); return { generation: h.acquisitions.length }; },
    async stop(value) { h.stops.push(value); },
    async stopAll() {},
  });
  for (const [runtime, id] of [
    ["codex", "codex-1"],
    ["opencode", "oc-1"],
    ["opencode", "oc-2"],
    ["deepseek-harness", "ds-1"],
    ["deepseek-harness", "ds-2"],
  ]) {
    await h.registry.acquire(binding(runtime, id));
    h.registry.keepWarm(binding(runtime, id));
  }
  await h.advance(120);
  // OpenCode held 2 slots while Codex held 1, so oc-1 is evicted fairly rather than starving codex-1.
  assert.deepEqual(h.stops.map(row => row.runtimeProfileId), ["oc-1"]);
  await h.advance(779);
  assert.equal(h.stops.length, 1);
  await h.advance(1);
  assert.deepEqual(h.stops.map(row => row.runtimeProfileId).sort(), ["codex-1", "ds-1", "ds-2", "oc-1", "oc-2"]);
  await h.registry.stopAll();
});

test("keepWarm evicts globally oldest entry when all runtimes hold equal share at budget", async () => {
  const h = harness({ warmTimeoutMs: 900, maxWarmBindings: 2 });
  h.registry.register("opencode", {
    async acquire(value, options) { h.acquisitions.push([value, options]); return { generation: h.acquisitions.length }; },
    async stop(value) { h.stops.push(value); },
    async stopAll() {},
  });
  for (const [runtime, id] of [["codex", "c1"], ["opencode", "o1"], ["deepseek-harness", "d1"]]) {
    await h.registry.acquire(binding(runtime, id));
    h.registry.keepWarm(binding(runtime, id));
  }
  await h.advance(120);
  assert.deepEqual(h.stops.map(row => row.runtimeProfileId), ["c1"]);
  await h.advance(780);
  assert.deepEqual(h.stops.map(row => row.runtimeProfileId).sort(), ["c1", "d1", "o1"]);
  await h.registry.stopAll();
  assert.throws(() => harness({ maxWarmBindings: 0 }), { code: "RUNTIME_IDLE_POLICY_INVALID" });
  assert.throws(() => harness({ maxWarmBindings: 2, maxWarmPerRuntime: 3 }), { code: "RUNTIME_IDLE_POLICY_INVALID" });
});
