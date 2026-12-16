#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "../app/manage-ui/node_modules/typescript/lib/typescript.js";
const source = fs.readFileSync(
  new URL("../app/manage-ui/src/lib/chatSendRecovery.ts", import.meta.url),
  "utf8",
);
const storageSource = fs.readFileSync(
  new URL("../app/manage-ui/src/lib/chatTelemetryStorage.ts", import.meta.url),
  "utf8",
);
const module = { exports: {} };
const transpile = (code) =>
  ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
const storageExports = {};
vm.runInNewContext(transpile(storageSource), { exports: storageExports });
vm.runInNewContext(transpile(source), {
  module,
  exports: module.exports,
  require(id) {
    assert.equal(id, "./chatTelemetryStorage");
    return storageExports;
  },
});
const {
  createPendingChatSendStore,
  shouldTrackChatSend,
  classifyChatSendObservation,
  isExplicitChatSendRejection,
  isUncertainChatSendReceipt,
  PENDING_CHAT_SENDS_KEY,
  chatVerificationNoticeKey,
  createPendingNativeChatStopStore,
  nativeChatStopIsTerminal,
} = module.exports;
const { PENDING_CHAT_TELEMETRY_KEY } = storageExports;
assert.equal(chatVerificationNoticeKey({ accepted: true }), "chat.executionNeedsVerification");
assert.equal(chatVerificationNoticeKey({}), "chat.sendNeedsVerification");
assert.equal(chatVerificationNoticeKey(), "chat.observeNeedsVerification");
const values = new Map(),
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
const store = createPendingChatSendStore(
  () => storage,
  () => 10,
);
const key = "agent:openclaw-fixture:session",
  idem = "operation-original";
const nativeOperation = "c1edaedd-1ec1-4a7d-987f-c04d315fe161";
const telemetryId = "b320a148-af96-4ca7-bd61-849780aea4e4";
assert.equal(store.remember(key, nativeOperation, undefined, "shoggoth", telemetryId), true);
assert.deepEqual(JSON.parse(storage.getItem(PENDING_CHAT_SENDS_KEY)), [
  { key, idem: nativeOperation, at: 10, backendId: "shoggoth" },
]);
assert.equal(
  createPendingChatSendStore(
    () => storage,
    () => 11,
  ).telemetryId(nativeOperation),
  telemetryId,
);
assert.equal(store.observeTerminal(key, nativeOperation, "shoggoth"), true);
assert.equal(store.telemetryId(nativeOperation), telemetryId);
assert.equal(store.forget(key, nativeOperation), true);
assert.equal(store.telemetryId(nativeOperation), undefined);
assert.deepEqual(JSON.parse(storage.getItem(PENDING_CHAT_TELEMETRY_KEY)), {});
assert.equal(store.remember(key, nativeOperation, undefined, "shoggoth", telemetryId), true);
const expired = createPendingChatSendStore(
  () => storage,
  () => 10 + 7 * 86_400_000,
);
assert.equal(expired.telemetryId(nativeOperation), undefined);
assert.equal(expired.has(key), true, "statistics retention cannot remove the chat recovery fence");
assert.equal(store.forget(key, nativeOperation), true);
const stopStore = createPendingNativeChatStopStore(() => storage);
const nativeStop = { key, backendId: "native-test", runId: "run-original" };
assert.equal(stopStore.remember(nativeStop), true);
assert.equal(createPendingNativeChatStopStore(() => storage).read()[0].runId, nativeStop.runId);
assert.equal(stopStore.read()[0].backendId, "native-test");
assert.equal(stopStore.remember({ ...nativeStop, idempotencyKey: idem }), false);
assert.equal(nativeChatStopIsTerminal({}, nativeStop), false);
assert.equal(
  nativeChatStopIsTerminal(
    { stateAuthority: "native-service", status: "verification", runId: nativeStop.runId },
    nativeStop,
  ),
  false,
);
const canceled = {
  stateAuthority: "native-service",
  status: "terminal",
  runId: nativeStop.runId,
  runStatus: "canceled",
};
assert.equal(nativeChatStopIsTerminal({ ...canceled, runId: "other-run" }, nativeStop), false);
assert.equal(nativeChatStopIsTerminal(canceled, nativeStop), true);
assert.equal(nativeChatStopIsTerminal({ ...canceled, runStatus: "completed" }, nativeStop), true);
assert.equal(stopStore.forget(key), true);
assert.equal(stopStore.read().length, 0);
values.set(
  "shoggoth.chat.pending-native-stops.v1",
  JSON.stringify([{ key, runId: "earlier-stop" }]),
);
assert.equal(
  stopStore.read()[0].backendId,
  "shoggoth",
  "the old format remains pinned to its original backend",
);
for (const backend of ["openclaw", "hermes"]) {
  assert.equal(shouldTrackChatSend(backend, ["connection-one"]), false);
  assert.equal(shouldTrackChatSend(backend, []), false);
}
assert.equal(shouldTrackChatSend("shoggoth", []), true);
values.set(PENDING_CHAT_SENDS_KEY, JSON.stringify([{ key, idem, at: 1 }]));
assert.equal(store.has(key), true, "update must retain pre-existing native v1 records");
assert.equal(
  store.remember(key, "new-operation"),
  false,
  "a new operation cannot replace an unresolved one",
);
assert.equal(store.remember(key, idem), true);
assert.equal(store.accepted(key, idem), true);
assert.equal(store.read()[0].accepted, true);
store.forget(key, idem);
const selected = ["connection-one"];
assert.equal(
  store.remember(key, idem, selected),
  false,
  "retired connector selection cannot enter a new send",
);
assert.equal(store.remember(key, idem), true);
assert.equal(store.read()[0].selection, undefined);
store.forget(key, idem);
assert.equal(
  store.remember(
    key,
    idem,
    [{ installationId: "plugin", revision: 1, secret: "never-store" }],
    "openclaw",
  ),
  false,
);
assert.equal(values.get(PENDING_CHAT_SENDS_KEY).includes("never-store"), false);
assert.equal(store.remember(key, idem, undefined, "openclaw"), true);
assert.equal(store.read()[0].backendId, "openclaw");
assert.equal(
  store.remember(key, idem, [], "hermes"),
  false,
  "same key cannot change the original operation owner",
);
assert.equal(store.read()[0].backendId, "openclaw");
assert.equal(store.observeTerminal(key, "foreign-run", "openclaw"), false);
assert.equal(store.observeTerminal(key, idem, "hermes"), false);
assert.equal(store.read()[0].terminalObserved, undefined);
assert.equal(store.observeTerminal(key, idem, "openclaw"), true);
assert.equal(
  createPendingChatSendStore(() => storage).read()[0].terminalObserved,
  true,
  "matching terminal hint survives full reload without replay payload",
);
for (const status of [
  "running",
  "queued",
  "accepted",
  "starting",
  "waiting_input",
  "waiting_approval",
]) {
  assert.equal(
    classifyChatSendObservation(
      { status: "found", admissionAccepted: true, run: { status } },
      true,
      true,
    ).state,
    "verification",
  );
}
for (const status of [
  "running",
  "queued",
  "accepted",
  "starting",
  "waiting_input",
  "waiting_approval",
]) {
  assert.equal(
    classifyChatSendObservation({ status: "found", run: { status } }, true, true, false, true)
      .state,
    "active",
    "a fresh native Service receipt supersedes a historical terminal hint",
  );
}
for (const result of [
  { status: "unresolved" },
  { status: "found", run: { status: "needs_verification" } },
  { status: "found", run: { status: "unknown" } },
]) {
  assert.equal(classifyChatSendObservation(result, true, true, false, true).state, "verification");
}
assert.equal(store.clearTerminalObservation(key, "foreign-run", "openclaw"), false);
assert.equal(store.clearTerminalObservation(key, idem, "hermes"), false);
assert.equal(store.read()[0].terminalObserved, true);
assert.equal(store.clearTerminalObservation(key, idem, "openclaw"), true);
assert.equal(createPendingChatSendStore(() => storage).read()[0].terminalObserved, undefined);
assert.equal(
  store.read()[0].idem,
  idem,
  "active recovery retains the original operation and send fence",
);
assert.equal(store.observeTerminal(key, idem, "openclaw"), true);
const unwritable = createPendingChatSendStore(() => ({
  getItem: storage.getItem,
  setItem: () => {
    throw new Error("quota exceeded");
  },
}));
assert.equal(unwritable.clearTerminalObservation(key, idem, "openclaw"), false);
assert.equal(
  store.read()[0].terminalObserved,
  true,
  "failed durable write preserves the original terminal hint",
);
assert.equal(
  classifyChatSendObservation(
    { status: "found", admissionAccepted: true, run: { status: "completed" } },
    true,
    true,
  ).state,
  "terminal",
);
for (const value of [
  { status: "not_found" },
  { status: "found", admissionAccepted: true, run: { status: "needs_verification" } },
  { status: "found", run: { status: "unexpected" } },
])
  assert.equal(classifyChatSendObservation(value).state, "verification");
assert.equal(
  classifyChatSendObservation({
    status: "found",
    admissionAccepted: true,
    run: { status: "failed" },
  }).accepted,
  true,
);
assert.equal(
  classifyChatSendObservation({ status: "found", run: { status: "running" } }).state,
  "active",
);
assert.equal(
  classifyChatSendObservation({ status: "not_admitted", run: null }).state,
  "verification",
);
assert.equal(
  classifyChatSendObservation({ status: "not_admitted", run: null }, false, true, true).state,
  "terminal",
);
assert.equal(
  classifyChatSendObservation({ status: "not_admitted", run: null }, true, true, true).state,
  "verification",
);
assert.equal(
  classifyChatSendObservation(
    { status: "not_admitted", run: { status: "running" } },
    false,
    false,
    true,
  ).state,
  "verification",
);
assert.equal(
  classifyChatSendObservation({ status: "found", run: { status: "completed" } }).state,
  "terminal",
);
assert.equal(isExplicitChatSendRejection({ code: "PLUGIN_SELECTION_NEEDS_VERIFICATION" }), false);
assert.equal(
  isExplicitChatSendRejection({
    code: "PLUGIN_SELECTION_NEEDS_VERIFICATION",
    admissionAccepted: false,
  }),
  false,
);
assert.equal(isExplicitChatSendRejection({ receiptUncertain: true, requestNotSent: true }), false);
assert.equal(isExplicitChatSendRejection(new Error("unknown")), false);
assert.equal(
  isUncertainChatSendReceipt({ code: "UPSTREAM_NEEDS_VERIFICATION", admissionAccepted: false }),
  true,
);
assert.equal(
  isExplicitChatSendRejection({ code: "UPSTREAM_NEEDS_VERIFICATION", admissionAccepted: false }),
  false,
);
assert.equal(isUncertainChatSendReceipt({ receiptUncertain: "true" }), false);
assert.equal(
  isUncertainChatSendReceipt({ code: "UPSTREAM_CHANGED", admissionAccepted: false }),
  false,
);
assert.equal(
  isExplicitChatSendRejection({ code: "UPSTREAM_CHANGED", admissionAccepted: false }),
  true,
);
assert.equal(
  isExplicitChatSendRejection({ code: "PLUGIN_SELECTION_UNAVAILABLE", receiptUncertain: true }),
  false,
);
assert.equal(isExplicitChatSendRejection({ code: "PLUGIN_SELECTION_UNAVAILABLE" }), true);
assert.equal(isExplicitChatSendRejection({ code: "CONNECTOR_SELECTION_UNAVAILABLE" }), true);
assert.equal(
  isExplicitChatSendRejection({ code: "CONNECTOR_SELECTION_NEEDS_VERIFICATION" }),
  false,
);
assert.equal(isExplicitChatSendRejection({ requestNotSent: true }), true);
values.set(PENDING_CHAT_SENDS_KEY, "broken-json");
assert.equal(store.remember(key, idem), false);
assert.equal(values.get(PENDING_CHAT_SENDS_KEY), "broken-json");
values.set(
  PENDING_CHAT_SENDS_KEY,
  JSON.stringify(
    Array.from({ length: 256 }, (_, index) => ({
      key: `key-${index}`,
      idem: `op-${index}`,
      at: 1,
    })),
  ),
);
assert.equal(store.remember(key, idem), false);
values.set(
  PENDING_CHAT_SENDS_KEY,
  JSON.stringify([
    {
      key,
      idem,
      at: 1,
      backendId: "openclaw",
      selection: [{ installationId: "old-plugin", revision: 2 }],
    },
  ]),
);
assert.equal(store.has(key), true);
assert.equal(store.read()[0].selection, undefined);
assert.equal(store.read()[0].legacySelection[0].installationId, "old-plugin");
assert.equal(
  store.remember(key, "new-operation", ["connection-one"], "openclaw"),
  false,
  "an uncertain legacy operation remains a send barrier after the cutover",
);
assert.equal(store.accepted(key, idem), true);
assert.equal(values.get(PENDING_CHAT_SENDS_KEY).includes("legacySelection"), true);
console.log(
  JSON.stringify({
    outcome: "PASS",
    checks: 12,
    ordinaryDispatchedUncertaintyNotRetryable: true,
    terminalObservationSurvivesReload: true,
    terminalReceiptLagRetained: true,
    originalBackendPinned: true,
    legacyRecordsRetained: true,
    newOperationOverwrite: false,
    replayPayloadStored: false,
    unresolvedNeverRetryable: true,
    ordinaryExternalUnchanged: true,
  }),
);
