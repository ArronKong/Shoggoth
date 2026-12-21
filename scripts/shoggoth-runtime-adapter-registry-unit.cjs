#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const { RuntimeAdapterRegistry } = require(
  path.join(ROOT, "app", "agent-service", "runtime-adapter-registry.js"),
);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function adapter(overrides = {}) {
  return {
    acquire() {},
    stop() {},
    stopAll() {},
    ...overrides,
  };
}

test("acquire 与 stop 按 RuntimeBinding 路由到唯一 Adapter", async () => {
  const calls = [];
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  registry.register(
    "codex",
    adapter({
      acquire(binding, options) {
        calls.push(["acquire", binding, options]);
        return Promise.resolve("codex-handle");
      },
      stop(binding) {
        calls.push(["stop", binding]);
        return Promise.resolve();
      },
    }),
  );
  registry.register(
    "grok",
    adapter({
      acquire() {
        throw new Error("wrong adapter");
      },
      stop() {
        throw new Error("wrong adapter");
      },
    }),
  );

  const options = { spawnEnv: { RUNTIME_TEST: "1" } };
  const binding = {
    runtime: "codex",
    runtimeProfileId: "profile-codex",
    runtimeAccountId: "account-codex",
  };
  assert.equal(await registry.acquire(binding, options), "codex-handle");
  await registry.stop(binding);
  assert.deepEqual(
    calls.map(([method]) => method),
    ["acquire", "stop"],
  );
  assert.deepEqual(calls[0][1], binding);
  assert.equal(Object.isFrozen(calls[0][1]), true);
  assert.equal(calls[0][2], options);
});

test("重复注册、非法注册与未知 Runtime 都严格拒绝", async () => {
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  registry.register("codex", adapter());
  assert.throws(
    () => registry.register("codex", adapter()),
    (error) => error.code === "RUNTIME_ADAPTER_ALREADY_REGISTERED",
  );
  assert.throws(
    () => registry.register("Bad Runtime", adapter()),
    (error) => error.code === "RUNTIME_REGISTRY_INVALID",
  );
  assert.throws(
    () => registry.register("grok", {}),
    (error) => error.code === "RUNTIME_ADAPTER_INVALID",
  );
  const unknown = {
    runtime: "grok",
    runtimeProfileId: "profile-grok",
    runtimeAccountId: "account-grok",
  };
  await assert.rejects(
    () => registry.acquire(unknown),
    (error) => error.code === "RUNTIME_UNSUPPORTED",
  );
  assert.throws(
    () => registry.stop(unknown),
    (error) => error.code === "RUNTIME_UNSUPPORTED",
  );
});

test("发布策略暂停 Claude Code 时，已注册的 Adapter 也不能启动", async () => {
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  let called = false;
  registry.register(
    "claude-code",
    adapter({
      acquire() {
        called = true;
        return {};
      },
    }),
  );
  await assert.rejects(
    registry.acquire({
      runtime: "claude-code",
      runtimeProfileId: "saved-profile",
      runtimeAccountId: "saved-account",
    }),
    { code: "RUNTIME_UNSUPPORTED" },
  );
  assert.equal(called, false);
});

test("暂停接入的历史绑定可重复停止，已注册的清理失败仍须上报", async () => {
  const registry = new RuntimeAdapterRegistry();
  const binding = {
    runtime: "claude-code",
    runtimeProfileId: "saved-profile",
    runtimeAccountId: "saved-account",
  };
  assert.throws(() => registry.stop({ ...binding, runtimeAccountId: "" }), {
    code: "RUNTIME_BINDING_INVALID",
  });
  await registry.stop(binding);
  await registry.stop(binding);
  await assert.rejects(registry.acquire(binding), { code: "RUNTIME_UNSUPPORTED" });
  const failure = new Error("cleanup failed");
  registry.register(
    binding.runtime,
    adapter({
      async stop(target) {
        assert.deepEqual(target, binding);
        throw failure;
      },
    }),
  );
  await assert.rejects(registry.stop(binding), (error) => error === failure);
});

test("主动检查专用能力不会自动启用摘要或记忆任务", async () => {
  const registry = new RuntimeAdapterRegistry();
  const pool = {
    get() {
      throw new Error("capability read must not spawn");
    },
    stop() {},
    stopAll() {},
  };
  registry.register(
    "grok-build",
    new (require("../app/agent-service/grok-build-runtime-adapter").GrokBuildRuntimeAdapter)({
      runtimePool: pool,
    }),
  );
  registry.register(
    "antigravity",
    new (require("../app/agent-service/antigravity-runtime-adapter").AntigravityRuntimeAdapter)({
      runtimePool: pool,
    }),
  );
  registry.register("pi", adapter({ modelOnly: true }));
  registry.register("claude-code", adapter({ modelOnly: true }));
  for (const runtime of ["grok-build", "antigravity"]) {
    assert.equal(registry.canGenerateModelOnly(runtime), false);
    assert.equal(registry.canGenerateModelOnly(runtime, { purpose: "memory_extraction" }), false);
    // Proactive checks are ordinary Main-session turns, not model-only tasks.
    assert.equal(registry.canGenerateModelOnly(runtime, { purpose: "proactive" }), false);
    // Nightly tasks have dedicated purposes. General memory text remains closed.
    assert.equal(registry.canGenerateModelOnly(runtime, { purpose: "memory_review" }), true);
    assert.equal(registry.canGenerateModelOnly(runtime, { purpose: "memory_dreaming" }), true);
    assert.equal(registry.canGenerateModelOnly(runtime, { purpose: "memory_text" }), false);
  }
  assert.equal(registry.canGenerateModelOnly("pi"), true);
  assert.equal(registry.canGenerateModelOnly("pi", { purpose: "proactive" }), true);
  assert.equal(registry.canGenerateModelOnly("claude-code", { purpose: "proactive" }), false);
});

test("stop 保留目标 Adapter 的清理失败", async () => {
  const expected = new Error("profile cleanup failed");
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  registry.register(
    "codex",
    adapter({
      async stop() {
        throw expected;
      },
    }),
  );
  await assert.rejects(
    registry.stop({
      runtime: "codex",
      runtimeProfileId: "profile-codex",
      runtimeAccountId: "account-codex",
    }),
    (error) => error === expected,
  );
});

test("stopAll 尝试全部 Adapter 后聚合所有清理失败", async () => {
  const calls = [];
  const firstFailure = new Error("codex cleanup failed");
  const secondFailure = new Error("future cleanup failed");
  const registry = new RuntimeAdapterRegistry({ validateHandles: false });
  registry.register(
    "codex",
    adapter({
      stopAll() {
        calls.push("codex");
        throw firstFailure;
      },
    }),
  );
  registry.register(
    "grok",
    adapter({
      async stopAll() {
        calls.push("grok");
      },
    }),
  );
  registry.register(
    "future",
    adapter({
      async stopAll() {
        calls.push("future");
        throw secondFailure;
      },
    }),
  );

  await assert.rejects(registry.stopAll(), (error) => {
    assert.equal(error instanceof AggregateError, true);
    assert.equal(error.code, "RUNTIME_ADAPTER_REGISTRY_STOP_FAILED");
    assert.deepEqual(error.errors, [firstFailure, secondFailure]);
    assert.deepEqual(
      error.failures.map(({ runtime, error: failure }) => [runtime, failure]),
      [
        ["codex", firstFailure],
        ["future", secondFailure],
      ],
    );
    return true;
  });
  assert.deepEqual(calls, ["codex", "grok", "future"]);
});

(async () => {
  for (const { name, fn } of tests) {
    await fn();
    console.log(`PASS ${name}`);
  }
  console.log(`PASS shoggoth runtime adapter registry (${tests.length})`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
