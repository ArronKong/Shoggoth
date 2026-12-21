"use strict";

const { types } = require("node:util");

// Conformance records are observations from an isolated Service test. They
// cannot grant a capability, resume a run or authorize a particular call.
// Record only digests of the final (post-Hook) call and its authority. Never
// inspect/serialize a pendingRequests entry, callback, credential or raw input.
const identity = [
  "runtime",
  "executable",
  "adapter",
  "binding",
  "workspace",
  "owner",
  "call",
  "tool",
  "toolVersion",
  "arguments",
  "writeTarget",
  "authorization",
  "credential",
  "policy",
];
const attempt = ["run", "instance", "attempt", "request"];
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const same = (a, b, keys) => keys.every((key) => a[key] === b[key]);

// A closed record of primitive own values only. Checking descriptors first
// prevents a getter, toJSON, symbol, proxy or inherited claim from running.
function record(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return false;
  return keys.every((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && Object.hasOwn(field, "value") && typeof field.value === "string";
  });
}

const steps = [
  ["suspended", ...attempt, ...identity, "dispatch"],
  ["terminated", ...attempt, "process", "callback", "dispatch"],
  ["released", "run", "workspace", "writers", "account"],
  ["otherCompleted", "run", "workspace", "writes"],
  ["readmitted", ...attempt, "workspace", "account", "dispatcher"],
  ["revalidated", ...attempt, ...identity, "access"],
  ["restored", ...attempt, ...identity, "claim", "dispatch"],
];

function validApprovalRecoveryTrace(trace) {
  if (
    types.isProxy(trace) ||
    !Array.isArray(trace) ||
    Object.getPrototypeOf(trace) !== Array.prototype ||
    trace.length !== steps.length ||
    Reflect.ownKeys(trace).length !== steps.length + 1
  )
    return false;
  for (const [index, [event, ...keys]] of steps.entries()) {
    const entry = Object.getOwnPropertyDescriptor(trace, index);
    if (
      !entry?.enumerable ||
      !Object.hasOwn(entry, "value") ||
      !record(entry.value, ["event", ...keys]) ||
      entry.value.event !== event
    )
      return false;
  }
  const [old, stopped, released, other, next, checked, restored] = trace;
  return (
    /^[a-z][a-z0-9-]{0,63}$/u.test(old.runtime) &&
    identity.every((key) => key === "runtime" || hex(old[key])) &&
    attempt.every((key) => hex(old[key]) && hex(next[key]) && old[key] !== next[key]) &&
    old.dispatch === "not_started" &&
    same(old, stopped, attempt) &&
    stopped.process === "exited" &&
    stopped.callback === "revoked" &&
    stopped.dispatch === "not_started" &&
    same(old, released, ["run", "workspace"]) &&
    released.writers === "drained" &&
    released.account === "released" &&
    hex(other.run) &&
    other.run !== old.run &&
    other.run !== next.run &&
    other.workspace === old.workspace &&
    other.writes === "completed" &&
    next.workspace === old.workspace &&
    next.account === "admitted" &&
    next.dispatcher === "admitted" &&
    same(checked, next, attempt) &&
    same(checked, old, identity) &&
    checked.access === "authorized" &&
    same(restored, next, attempt) &&
    same(restored, old, identity) &&
    restored.claim === "consumed" &&
    restored.dispatch === "once"
  );
}

// Only Service-reviewed, version-pinned native adapter tests may be added
// here, together with the corresponding execution implementation. Runtime
// declarations, handshake flags, serialized evidence and user configuration
// are deliberately not inputs to this list. No current adapter qualifies.
// Each future entry must import the local execution adapter's build digest
// and instance check (e.g. its private brand), independent of the recorded
// trace. Passing this check alone never approves an individual tool call.
const verifiedAdapters = Object.freeze([]);
function testedApprovalRecovery(scope, raw) {
  return verifiedAdapters.some(
    ({ runtime, adapterDigest, ownsInstance, trace }) =>
      runtime === scope.runtime &&
      validApprovalRecoveryTrace(trace) &&
      trace[0].runtime === runtime &&
      trace[0].adapter === adapterDigest &&
      trace[0].executable === scope.executableIdentity &&
      ownsInstance(raw) === true,
  );
}

module.exports = { validApprovalRecoveryTrace, testedApprovalRecovery };
