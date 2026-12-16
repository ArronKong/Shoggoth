"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const { registerDesktopFollowUpIpc } = require("../app/desktop-follow-up-ipc");
const { approvalKey } = require("../app/agent-service/follow-up-protocol");

const confirm = "shoggoth:follow-up:confirm";
const reconcile = "shoggoth:follow-up:reconcile";
const backend = "shoggoth";
const agentId = "agent-one";
const id = "follow-" + "1".repeat(64);
const actionId = "action-" + "3".repeat(64);
const sessionKey = "agent:agent-one:00000000-0000-4000-8000-000000000001";
const otherSession = "agent:agent-one:00000000-0000-4000-8000-000000000002";
const draft = {
  version: 1,
  body: "Fixture private draft body",
  recipient: "recipient@example.test",
  from: "sender@example.test",
  subject: "Fixture subject",
  digest: "2".repeat(64),
};
const receipt = {
  agentId,
  id,
  sessionKey,
  revision: 3,
  name: "Supplier follow-up",
  state: "completed",
  deadlineAt: 100,
  timeZone: "Asia/Shanghai",
  onReply: "notify",
  ifNoReply: "draft_for_approval",
  createdAt: 10,
  updatedAt: 100,
  lastVerifiedAt: null,
  nextCheckAt: null,
  reason: "sent",
};
const current = {
  ...receipt,
  revision: 2,
  state: "awaiting_user",
  reason: null,
  draft,
  sendReview: { actionId, expiresAt: 8_000_000_000_000, threadId: "abc123", messageId: "abc456" },
};
const unresolved = {
  ...receipt,
  revision: 2,
  state: "needs_attention",
  reason: "SEND_UNCERTAIN",
  canReconcile: true,
};
const approvalRequest = () => ({
  backend,
  agentId,
  sessionKey,
  id,
  expectedRevision: 2,
  operationId: randomUUID(),
  actionId,
  draftVersion: draft.version,
  digest: draft.digest,
});
const reconcileRequest = () => ({
  backend,
  agentId,
  sessionKey,
  id,
  expectedRevision: 2,
  operationId: randomUUID(),
});
const scope = (action, changes = {}) => {
  const input = { ...reconcileRequest(), ...changes };
  return JSON.stringify([
    input.backend,
    input.sessionKey,
    input.id,
    input.expectedRevision,
    action,
  ]);
};

function fixture(t, detail = current) {
  const handlers = new Map();
  const origin = "http://127.0.0.1:19000";
  const frame = { url: origin + "/#/chat" };
  const contents = {
    mainFrame: frame,
    async executeJavaScriptInIsolatedWorld(world, [{ code }]) {
      assert.equal(world, 1001);
      const scopes = state.scopes ?? [
        scope(detail.canReconcile ? "reconcile" : "confirm", {
          sessionKey: state.session ?? sessionKey,
        }),
      ];
      const buttons = scopes.map((followUpScope, i) => ({
        dataset: { followUpScope },
        checkVisibility: () => true,
        getBoundingClientRect: () => ({ left: 0, right: 100, top: i * 30, bottom: i * 30 + 30 }),
        contains(node) {
          return node === this;
        },
      }));
      return runInNewContext(code, {
        innerWidth: 800,
        innerHeight: 600,
        document: {
          querySelectorAll: () => buttons,
          elementFromPoint: (_x, y) => buttons[Math.floor(y / 30)],
        },
      });
    },
  };
  const win = { webContents: contents };
  const event = { sender: contents, senderFrame: frame };
  const state = { win, detail, response: 0 };
  const calls = [];
  const approvals = [];
  state.registry = {
    async followUp(backendId, method, params) {
      assert.equal(backendId, backend);
      calls.push(method);
      if (method === "followUp.detail") {
        assert.deepEqual(params, { agentId, id });
        if (state.readError) throw state.readError;
        return { item: state.detail };
      }
      if (method === "followUp.approve") {
        approvals.push(params);
        state.detail = receipt;
        return state.approve ? await state.approve() : { item: receipt };
      }
      if (method === "followUp.reconcile") return { item: receipt };
      assert.fail(`Unexpected Service method: ${method}`);
    },
  };
  const owner = registerDesktopFollowUpIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    getMainWindow: () => state.win,
    getCompanionChat: () => state.panel,
    getUiOrigin: () => origin,
    getLocale: () => "zh-CN",
    getRegistry: () => state.registry,
    dialog: {
      async showMessageBox(window, options) {
        assert.equal(window, win);
        calls.push("dialog");
        assert.equal(options.cancelId, 0);
        return state.show ? await state.show(options) : { response: state.response };
      },
    },
  });
  t.after(() => owner?.dispose?.());
  return {
    calls,
    approvals,
    state,
    frame,
    event,
    check: owner.checkApproval,
    invoke: (channel, input, caller = event) => handlers.get(channel)(caller, input),
  };
}

test("companion actions require the visible, host-bound session across native confirmation", async (t) => {
  const f = fixture(t);
  const panel = {
    window: f.state.win,
    backendId: backend,
    agentId,
    sessionKey,
    sessionId: sessionKey.split(":").at(-1),
  };
  f.frame.url = f.frame.url.replace("#/chat", "#/desktop-companion");
  f.state.win = null;
  f.state.panel = panel;
  assert.equal(
    (await f.invoke(confirm, { ...approvalRequest(), sessionKey: otherSession })).ok,
    false,
  );
  assert.equal(
    (await f.invoke(confirm, approvalRequest(), { ...f.event, senderFrame: { ...f.frame } })).ok,
    false,
  );
  assert.deepEqual(f.calls, []);
  f.state.show = async () => {
    f.state.panel = { ...panel, sessionKey: otherSession };
    return { response: 1 };
  };
  assert.equal((await f.invoke(confirm, approvalRequest())).ok, false);
  assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
  assert.equal(f.approvals.length, 0);
  f.state.panel = panel;
  f.state.show = async () => ({ response: 1 });
  assert.equal((await f.invoke(confirm, approvalRequest())).ok, true);
  assert.equal(f.approvals.length, 1);
});

test("untrusted callers and request-supplied mail fields cannot enter the approval flow", async (t) => {
  const f = fixture(t);
  for (const event of [
    { ...f.event, sender: {} },
    { ...f.event, senderFrame: { url: f.frame.url } },
    {},
  ]) {
    assert.equal((await f.invoke(confirm, approvalRequest(), event)).ok, false);
    assert.equal((await f.invoke(reconcile, reconcileRequest(), event)).ok, false);
  }
  const originalUrl = f.frame.url;
  for (const url of [
    "http://localhost:19000/",
    "http://127.0.0.1:19000/__plugin/app",
    "file:///fixture.html",
  ]) {
    f.frame.url = url;
    assert.equal((await f.invoke(confirm, approvalRequest())).ok, false);
  }
  f.frame.url = originalUrl;
  for (const extra of [
    { body: "Caller text" },
    { recipient: "other@example.test" },
    { confirmed: true },
  ]) {
    assert.equal((await f.invoke(confirm, { ...approvalRequest(), ...extra })).ok, false);
  }
  assert.equal(
    (await f.invoke(confirm, { ...approvalRequest(), operationId: "not-a-uuid" })).ok,
    false,
  );
  assert.deepEqual(f.calls, []);
});

test("native cancellation blocks approval and a positive confirmation uses the authority", async (t) => {
  const f = fixture(t);
  const canceled = await f.invoke(confirm, approvalRequest());
  assert.equal(canceled.ok, false);
  assert.equal(canceled.code, "USER_CANCELED");
  assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
  f.calls.length = 0;
  f.state.response = 1;
  const input = approvalRequest();
  assert.deepEqual(await f.invoke(confirm, input), { ok: true, item: receipt });
  assert.equal(f.calls[0], "followUp.detail");
  assert.equal(f.calls[1], "dialog");
  assert.equal(f.calls.at(-1), "followUp.approve");
  assert.equal(f.approvals.length, 1);
  assert.equal(f.approvals[0].operationId, input.operationId);
  assert.equal(f.approvals[0].actionId, actionId);
  assert.equal(f.approvals[0].id, id);
});

test("cards and details must have one exact scope for the requested action", async (t) => {
  for (const [item, channel, request, action] of [
    [current, confirm, approvalRequest, "confirm"],
    [unresolved, reconcile, reconcileRequest, "reconcile"],
  ]) {
    const f = fixture(t, item);
    const selected = scope(action);
    const others = [
      scope(action, { id: "follow-" + "5".repeat(64) }),
      scope(action, { sessionKey: otherSession }),
      scope(action, { expectedRevision: 1 }),
      scope(action, { backend: "elsewhere" }),
      scope(action === "confirm" ? "reconcile" : "confirm"),
    ];
    for (const scopes of [others, [selected, ...others, selected]]) {
      f.state.scopes = scopes;
      assert.equal((await f.invoke(channel, request())).code, "APPROVAL_STALE");
    }
    assert.deepEqual(f.calls, []);
    f.state.scopes = [...others, selected];
    f.state.response = 1;
    assert.deepEqual(await f.invoke(channel, request()), { ok: true, item: receipt });
    assert.deepEqual(
      f.calls,
      channel === confirm
        ? ["followUp.detail", "dialog", "followUp.approve"]
        : ["followUp.detail", "followUp.reconcile"],
    );
  }
});

test("a duplicated or replaced action during the native dialog cannot submit", async (t) => {
  const selected = scope("confirm");
  const other = scope("confirm", { id: "follow-" + "5".repeat(64) });
  for (const after of [
    [selected, other, selected],
    [other, scope("confirm", { expectedRevision: 3 })],
  ]) {
    const f = fixture(t);
    f.state.scopes = [other, selected];
    f.state.show = () => {
      f.state.scopes = after;
      return { response: 1 };
    };
    assert.equal((await f.invoke(confirm, approvalRequest())).code, "APPROVAL_STALE");
    assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
  }
});

test("a stale private view cannot confirm or reconcile after a route or in-place session change", async (t) => {
  for (const [item, channel, request] of [
    [current, confirm, approvalRequest],
    [unresolved, reconcile, reconcileRequest],
  ]) {
    const f = fixture(t, item);
    const chat = f.frame.url;
    for (const suffix of [
      "?session=" + otherSession,
      "?session=" + sessionKey + "&session=" + otherSession,
      "?session=" + sessionKey + "&backend=elsewhere",
      "?group=g&ownerScope=other",
      "",
    ]) {
      f.frame.url = chat + suffix;
      if (!suffix) f.state.session = otherSession;
      assert.equal((await f.invoke(channel, request())).code, "APPROVAL_STALE");
    }
    assert.deepEqual(f.calls, []);
  }
  const f = fixture(t);
  f.state.show = () => {
    f.state.session = otherSession;
    return { response: 1 };
  };
  assert.equal((await f.invoke(confirm, approvalRequest())).code, "APPROVAL_STALE");
  assert.equal(f.approvals.length, 0);
});

test("an expired review or a different source session cannot open a native confirmation", async (t) => {
  const f = fixture(t);
  for (const detail of [
    { ...current, sendReview: { ...current.sendReview, expiresAt: 1 } },
    { ...current, sessionKey: otherSession },
    { ...current, revision: 3 },
    { ...current, draft: { ...draft, digest: "4".repeat(64) } },
  ]) {
    f.state.detail = detail;
    const result = await f.invoke(confirm, approvalRequest());
    assert.equal(result.ok, false);
    assert.equal(result.code, "APPROVAL_STALE");
  }
  assert.deepEqual(f.calls, Array(4).fill("followUp.detail"));
});

test("overlapping confirmations for one action cannot open a second dialog or send twice", {
  timeout: 2000,
}, async (t) => {
  const f = fixture(t);
  const opened = Promise.withResolvers();
  const selection = Promise.withResolvers();
  f.state.show = () => {
    opened.resolve();
    return selection.promise;
  };
  const first = f.invoke(confirm, approvalRequest());
  await opened.promise;
  const second = f.invoke(confirm, approvalRequest());
  selection.resolve({ response: 1 });
  const results = await Promise.all([first, second]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(f.calls.filter((call) => call === "dialog").length, 1);
  assert.equal(f.approvals.length, 1);
});

test("desktop host consumes one exact gesture only during the confirmed request", async (t) => {
  const f = fixture(t);
  const { backend: source, ...params } = approvalRequest();
  const key = approvalKey(params);
  const grant = (consume) => f.check({ key, consume });
  assert.equal(grant(false), false);
  f.state.show = () => {
    assert.equal(grant(true), false);
    return { response: 1 };
  };
  f.state.approve = () => {
    for (const patch of [
      { operationId: randomUUID() },
      { sessionKey: otherSession },
      { draftVersion: 2 },
      { digest: "4".repeat(64) },
      { expectedRevision: 3 },
    ]) {
      assert.equal(f.check({ key: approvalKey({ ...params, ...patch }), consume: true }), false);
    }
    assert.equal(grant(false), true);
    assert.equal(grant(true), true);
    assert.equal(grant(true), false);
    return { item: receipt };
  };
  const result = await f.invoke(confirm, { backend: source, ...params });
  assert.equal(result.ok, true);
  assert.equal(grant(false), false);
});

test("retiring the renderer while the native dialog is open blocks submission", async (t) => {
  const f = fixture(t);
  f.state.show = () => {
    f.state.win = null;
    return { response: 1 };
  };
  assert.equal((await f.invoke(confirm, approvalRequest())).ok, false);
  assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
});

test("a same-origin navigation during confirmation invalidates the pending approval", async (t) => {
  const f = fixture(t);
  f.state.show = () => {
    f.frame.url += "/another-session";
    return { response: 1 };
  };
  assert.equal((await f.invoke(confirm, approvalRequest())).ok, false);
  assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
});

test("replacing the active registry while awaiting confirmation revokes the pending approval", async (t) => {
  const f = fixture(t);
  f.state.show = () => {
    f.state.registry = {
      async followUp() {
        assert.fail("The replacement registry received an old approval");
      },
    };
    return { response: 1 };
  };
  assert.equal((await f.invoke(confirm, approvalRequest())).ok, false);
  assert.deepEqual(f.calls, ["followUp.detail", "dialog"]);
});

test("a retired renderer cannot receive a successful approval receipt", async (t) => {
  const f = fixture(t);
  f.state.response = 1;
  f.state.approve = () => {
    f.state.win = null;
    return { item: receipt };
  };
  const result = await f.invoke(confirm, approvalRequest());
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "item"), false);
  assert.equal(f.approvals.length, 1);
});

test("reconciliation reads the current receipt without approval or a confirmation dialog", async (t) => {
  const f = fixture(t, unresolved);
  assert.deepEqual(await f.invoke(reconcile, reconcileRequest()), { ok: true, item: receipt });
  assert.deepEqual(f.calls, ["followUp.detail", "followUp.reconcile"]);
  assert.equal(f.approvals.length, 0);
});

test("private detail failures are sanitized and prevent approval", async (t) => {
  const f = fixture(t);
  const message = "Fixture private draft at /fixture/private/path";
  f.state.readError = Object.assign(new Error(message), { code: "PRIVATE_ERROR_CODE" });
  const result = await f.invoke(confirm, approvalRequest());
  assert.equal(result.ok, false);
  assert.equal(typeof result.code, "string");
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.ok(!JSON.stringify(result).includes("PRIVATE_ERROR_CODE"));
  assert.deepEqual(f.calls, ["followUp.detail"]);
});
