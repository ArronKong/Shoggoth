"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { AgentBackend } = require("../app/core/agent-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { startStaticServer } = require("../app/static-server");
const protocol = require("../app/agent-service/follow-up-protocol");

const base = "/__api/follow-ups";
const agentId = "agent-one";
const id = "follow-" + "1".repeat(64);
const sessionKey = "00000000-0000-4000-8000-000000000001";
const backendId = "shoggoth";
const command = { agentId, id, expectedRevision: 2, operationId: "operation-one", action: "pause" };
const listQuery = new URLSearchParams({ backend: backendId, agentId });
const detailQuery = new URLSearchParams({ ...Object.fromEntries(listQuery), id });
const listPath = `${base}?${listQuery}`;
const detailPath = `${base}/detail?${detailQuery}`;
const capabilitiesPath = `${base}/capabilities?${listQuery}`;
const disabled = {
  supported: false,
  sources: [],
  deadline: false,
  analyze: false,
  draft: false,
  approve: false,
};
const composio = {
  supported: true,
  sources: ["composio"],
  deadline: true,
  analyze: true,
  draft: true,
  approve: true,
};
const native = { ...disabled, supported: true, sources: ["native_gmail"], deadline: true };
const item = {
  agentId,
  id,
  sessionKey,
  revision: 2,
  name: "Reply from the supplier",
  state: "awaiting_user",
  deadlineAt: 100,
  timeZone: "Asia/Shanghai",
  onReply: "notify",
  ifNoReply: "draft",
  createdAt: 10,
  updatedAt: 100,
  lastVerifiedAt: null,
  nextCheckAt: null,
  reason: null,
};
const draft = {
  version: 1,
  body: "Fixture private draft text",
  recipient: "supplier@example.test",
  from: "owner@example.test",
  subject: "Fixture private mail subject",
  digest: "2".repeat(64),
};
const emptyProgress = {
  checks: 0,
  analyses: 0,
  drafts: 0,
  notices: 0,
  lastNoticeAt: null,
  modelCallsToday: 0,
  modelLimit: 10,
};

class UnsupportedBackend extends AgentBackend {
  get id() {
    return "fixture-unsupported";
  }
  get name() {
    return "Fixture unsupported";
  }
  getBackendDescriptor() {
    return { surfaces: { followUps: false } };
  }
}

async function fixture(t, rpc) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "shoggoth-follow-up-rest-"));
  let server;
  t.after(async () => {
    try {
      await server?.close();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  const service = t.mock.fn(async (_paths, { method, params }) => rpc(method, params));
  const backend = new ShoggothBackend({
    paths: {},
    readToken: () => "fixture-token",
    requestService: service,
  });
  t.mock.method(backend, "_assertDomainReady", () => {});
  backend._profilesByAgent.set(agentId, { id: "fixture-profile" });
  const unsupported = new UnsupportedBackend();
  const unsupportedCall = t.mock.method(unsupported, "followUp");
  const registry = new BackendRegistry();
  registry.register(backend);
  registry.register(unsupported);
  server = await startStaticServer(0, {
    registry,
    homeDir: root,
    userDataRoot: path.join(root, "data"),
  });
  const request = async (url, options) => {
    const response = await fetch(server.url + url, options);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.match(response.headers.get("Content-Type"), /^application\/json\b/);
    return { status: response.status, body: await response.json() };
  };
  const post = (body, url = `${base}/command`) =>
    request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify(body),
    });
  return { request, post, calls: service.mock, unsupportedCalls: unsupportedCall.mock };
}

test("negotiates only the exact requested scope and never enumerates mail connections", async (t) => {
  const general = {
    ...disabled,
    supported: true,
    sources: ["product_offer", "github_pr", "workspace_file"],
  };
  const account = "work_1-us";
  const { request, calls } = await fixture(t, async (_method, params) => {
    if (!params.account) return general;
    if (params.account !== account) return disabled;
    return params.source === "native_gmail" ? native : composio;
  });
  const queries = [
    [{}, general],
    [{ account }, composio],
    [{ account, source: "composio" }, composio],
    [{ account, source: "native_gmail" }, native],
    [{ account: "denied" }, disabled],
  ];
  for (const [params, body] of queries) {
    assert.deepEqual(await request(capabilitiesPath + "&" + new URLSearchParams(params)), {
      status: 200,
      body,
    });
  }
  assert.deepEqual(
    calls.calls.map(({ arguments: [, { method, params }] }) => [method, params]),
    queries.map(([params]) => ["followUp.capabilities", { agentId, ...params }]),
  );
});

test("rejects malformed capability queries before dispatch", async (t) => {
  const { request, post, calls } = await fixture(t, () =>
    assert.fail("Malformed query reached Service"),
  );
  for (const query of [
    "account=",
    "account=Case",
    "account=abc%20",
    "account=" + "a".repeat(49),
    "account=mail@example.test",
    "source=native_gmail",
    "source=composio",
    "account=a&source=",
    "account=a&source=github_pr",
    "account=a&account=a",
    "account=a&source=composio&source=composio",
    "id=1",
    "limit=10",
    "profileId=x",
  ])
    assert.equal((await request(capabilitiesPath + "&" + query)).status, 400, query);
  for (const invalid of [
    { account: undefined },
    { account: ["a"] },
    { account: "a", source: undefined },
    { account: "a", source: ["composio"] },
    { account: "a", token: "private" },
  ]) {
    assert.throws(() => protocol.validateParams("followUp.capabilities", { agentId, ...invalid }), {
      code: "WATCH_INVALID",
    });
  }
  assert.equal((await post({}, capabilitiesPath)).status, 405);
  assert.equal((await request(capabilitiesPath.replace(agentId, "other-agent"))).status, 503);
  assert.equal(calls.callCount(), 0);
});

test("capabilities are all off for old Services and unsupported backends", async (t) => {
  protocol.disabledCapabilities().sources.push("fixture");
  assert.deepEqual(protocol.disabledCapabilities(), disabled);
  assert.deepEqual(
    await new UnsupportedBackend().followUp("followUp.capabilities", { agentId }),
    disabled,
  );
  const { request, calls, unsupportedCalls } = await fixture(t, (_method, params) => {
    const code = params.account ? "UNKNOWN_METHOD" : "PROTOCOL_VERSION_MISMATCH";
    throw Object.assign(new Error("Private Service error"), { code });
  });
  for (const url of [
    capabilitiesPath,
    capabilitiesPath + "&account=a",
    capabilitiesPath.replace(backendId, "missing-backend"),
    capabilitiesPath.replace(backendId, "fixture-unsupported") + "&account=a",
  ]) {
    assert.deepEqual(await request(url), { status: 200, body: disabled });
  }
  assert.equal(calls.callCount(), 2);
  assert.equal(unsupportedCalls.callCount(), 0);
});

test("rejects cross-source, inconsistent or private capability replies", async (t) => {
  let result;
  const { request } = await fixture(t, () => result);
  for (const [reply, suffix = ""] of [
    [composio],
    [{ ...disabled, supported: true, sources: ["github_pr", "github_pr"] }],
    [{ ...disabled, sources: ["github_pr"] }],
    [{ ...disabled, approve: true }],
    [{ ...disabled, supported: true, sources: ["product_offer"], draft: true }],
    [{ ...disabled, supported: true, sources: ["untrusted"] }],
    [{ ...disabled, account: "secret" }],
    [{ ...composio, profileId: "private" }, "&account=a"],
    [{ ...composio, analyze: 1 }, "&account=a"],
    [{ ...composio, draft: false }, "&account=a"],
    [native, "&account=a"],
    [composio, "&account=a&source=native_gmail"],
    [{ ...native, analyze: true, draft: true, approve: true }, "&account=a&source=native_gmail"],
  ]) {
    result = reply;
    assert.deepEqual(await request(capabilitiesPath + suffix), {
      status: 503,
      body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" },
    });
  }
});

test("delegates each REST operation to the explicit backend and converts session keys", async (t) => {
  const paused = { ...item, revision: 3, state: "paused" };
  const { request, post, calls } = await fixture(t, async (method) => {
    switch (method) {
      case "followUp.list":
        return { supported: true, items: [item] };
      case "followUp.detail":
        return { item: { ...item, draft } };
      case "followUp.command":
        return { item: paused };
      default:
        assert.fail(`Unexpected service call: ${method}`);
    }
  });
  const publicSessionKey = `agent:${agentId}:${sessionKey}`;
  assert.deepEqual(await request(listPath), {
    status: 200,
    body: { supported: true, items: [{ ...item, sessionKey: publicSessionKey }] },
  });
  assert.deepEqual(await request(detailPath), {
    status: 200,
    body: { item: { ...item, sessionKey: publicSessionKey, draft } },
  });
  assert.deepEqual(await post({ backend: backendId, ...command }), {
    status: 200,
    body: { item: { ...paused, sessionKey: publicSessionKey } },
  });
  assert.deepEqual(
    calls.calls.map(({ arguments: [, { method, params }] }) => [method, params]),
    [
      ["followUp.list", { agentId }],
      ["followUp.detail", { agentId, id }],
      ["followUp.command", command],
    ],
  );
  assert.equal(item.sessionKey, sessionKey);
});

test("scopes a result-card detail read to its chat before exposing the result", async (t) => {
  const watchId = "watch-" + "d".repeat(64);
  const watch = {
    kind: "watch",
    sourceKind: "public_html",
    id: watchId,
    agentId,
    sessionKey,
    revision: 1,
    name: "Fixture website",
    state: "waiting",
    deadlineAt: null,
    createdAt: 10,
    updatedAt: 20,
    lastVerifiedAt: 15,
    nextCheckAt: 30,
    reason: null,
    intervalMs: 60_000,
    stopAfterDelivery: false,
    canResume: false,
  };
  const { request, calls } = await fixture(t, (method, params) => {
    assert.equal(method, "followUp.detail");
    if (params.sessionKey && params.sessionKey !== sessionKey) {
      throw Object.assign(new Error("Hidden task"), { code: "WATCH_NOT_FOUND" });
    }
    return { item: watch };
  });
  const publicKey = `agent:${agentId}:${sessionKey}`;
  const detail = `${base}/detail?${listQuery}&id=${watchId}`;
  const scoped = (key) => request(detail + "&" + new URLSearchParams({ sessionKey: key }));
  assert.deepEqual(await scoped(publicKey), {
    status: 200,
    body: { item: { ...watch, sessionKey: publicKey } },
  });
  assert.equal((await scoped(`agent:${agentId}:other-chat`)).status, 404);
  assert.equal((await scoped(`agent:other-agent:${sessionKey}`)).status, 404);
  assert.equal((await request(detail)).status, 200);
  assert.deepEqual(
    calls.calls.map(({ arguments: [, { params }] }) => params.sessionKey),
    [sessionKey, "other-chat", undefined],
  );
});

test("a workspace preview is available only on an explicit session and version read, never returned as a plain detail", async (t) => {
  const fileId = "watch-" + "a".repeat(64);
  const version = "c".repeat(64);
  const file = {
    kind: "workspace_file",
    id: fileId,
    agentId,
    sessionKey,
    revision: 1,
    name: "Fixture report",
    state: "waiting",
    deadlineAt: null,
    createdAt: 10,
    updatedAt: 20,
    lastVerifiedAt: 15,
    nextCheckAt: 30,
    reason: null,
    intervalMs: 60000,
    canResume: false,
    investigation: {
      resource: "report.md",
      mode: "extract",
      requiredChecks: [],
      version,
      calls: 4,
      maxCalls: 512,
      wakes: 2,
      maxWakes: 192,
      reviews: 1,
      maxReviews: 32,
    },
    tracking: {
      actions: ["view_file"],
      group: "active",
      access: "bound",
      timeline: [],
      usage: { checks: 2, modelCalls: 1, tokens: null },
      filePreview: "Approved version\n",
    },
  };
  const { request } = await fixture(t, (method, params) => {
    assert.equal(method, "followUp.detail");
    assert.equal(params.sessionKey, sessionKey);
    return { item: file };
  });
  const detail = `${base}/detail?${listQuery}&id=${fileId}`;
  const scoped =
    detail + "&" + new URLSearchParams({ sessionKey: `agent:${agentId}:${sessionKey}` });
  const read = await request(scoped + "&readVersion=" + version);
  assert.equal(read.status, 200);
  assert.equal(read.body.item.tracking.filePreview, "Approved version\n");
  const timing = { onlineMs: 200, recoveryMs: 0, userWaitMs: null };
  file.tracking.usage.timing = timing;
  assert.deepEqual(
    (await request(scoped + "&readVersion=" + version)).body.item.tracking.usage.timing,
    timing,
  );
  for (const invalid of [
    { ...timing, onlineMs: -1 },
    { ...timing, recoveryMs: 0.2 },
    { ...timing, unrelated: true },
  ]) {
    file.tracking.usage.timing = invalid;
    assert.equal((await request(scoped + "&readVersion=" + version)).status, 503);
  }
  delete file.tracking.usage.timing;
  for (const path of [
    detail + "&readVersion=" + version,
    scoped + "&readVersion=invalid",
    scoped + "&path=other.md",
    scoped + "&readVersion=" + version + "&readVersion=" + version,
  ])
    assert.equal((await request(path)).status, 400);
  for (const path of [scoped, scoped + "&readVersion=" + "b".repeat(64)]) {
    const denied = await request(path);
    assert.equal(denied.status, 503);
    assert.doesNotMatch(JSON.stringify(denied), /Approved version/);
  }
});

test("rejects malformed scopes, unexpected fields, and method mismatches before Service dispatch", async (t) => {
  const { request, post, calls } = await fixture(t, async () =>
    assert.fail("Malformed request reached Service"),
  );
  for (const url of [
    `${base}?backend=${backendId}`,
    `${listPath}&backend=${backendId}`,
    `${listPath}&agentId=${agentId}`,
    `${detailPath}&id=${id}`,
    `${listPath}&__proto__=override`,
    `${base}?backend=${backendId}&agentId=../other`,
  ]) {
    assert.deepEqual(
      await request(url),
      { status: 400, body: { code: "WATCH_INVALID", error: "跟进请求无效" } },
      url,
    );
  }
  const valid = { backend: backendId, ...command };
  for (const input of [
    { ...valid, profileId: "foreign-profile" },
    { ...valid, sessionKey: "foreign-session" },
    { ...valid, ["__proto__"]: { agentId: "foreign-agent" } },
    ...["send", "approve", "confirm", "reconcile"].map((action) => ({ ...valid, action })),
    { ...valid, actionId: "action-" + "3".repeat(64), draftVersion: 1, digest: draft.digest },
    { ...valid, action: "edit", body: " " },
    { ...valid, expectedRevision: "2" },
  ]) {
    assert.equal((await post(input)).status, 400);
  }
  assert.equal((await post(valid, `${base}/command?${listQuery}`)).status, 400);
  assert.equal((await request(`${base}/command`)).status, 405);
  assert.equal((await post(valid, detailPath)).status, 405);
  for (const action of ["archive", "approve", "reconcile", "confirm"]) {
    assert.equal((await request(`${base}/${action}?${detailQuery}`)).status, 404);
    assert.equal((await post(valid, `${base}/${action}`)).status, 404);
  }
  assert.equal(calls.callCount(), 0);
});

test("unsupported backends return an empty capability result without invoking an adapter", async (t) => {
  const { request, post, calls, unsupportedCalls } = await fixture(t, async () =>
    assert.fail("Wrong backend reached Service"),
  );
  const backend = "fixture-unsupported";
  const disabled = new UnsupportedBackend();
  assert.equal(await disabled.watchNoticeTarget("a".repeat(64)), null);
  await assert.rejects(disabled.claimDesktopCron("b".repeat(64)), {
    code: "PROACTIVE_UNAVAILABLE",
  });
  assert.deepEqual(await disabled.followUp("followUp.list", { agentId, limit: 3 }), {
    supported: false,
    items: [],
    nextCursor: null,
  });
  assert.deepEqual(await request(`${base}?backend=${backend}&agentId=${agentId}&limit=3`), {
    status: 200,
    body: { supported: false, items: [], nextCursor: null },
  });
  assert.deepEqual(await request(`${base}?backend=${backend}&agentId=${agentId}`), {
    status: 200,
    body: { supported: false, items: [] },
  });
  for (const result of [
    await request(`${base}/detail?backend=${backend}&agentId=${agentId}&id=${id}`),
    await post({ backend, ...command }),
    await request(`${base}?backend=missing-backend&agentId=${agentId}`),
  ]) {
    assert.deepEqual(result, {
      status: 503,
      body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" },
    });
  }
  assert.equal(calls.callCount(), 0);
  assert.equal(unsupportedCalls.callCount(), 0);
});

test("sanitizes known and unexpected upstream errors", async (t) => {
  const { request, post } = await fixture(t, async (method) => {
    const error = new Error("Fixture private service path and draft");
    error.code =
      method === "followUp.command" ? "REVISION_CONFLICT" : "FIXTURE_PRIVATE_BACKEND_ERROR";
    throw error;
  });
  assert.deepEqual(await post({ backend: backendId, ...command }), {
    status: 409,
    body: { code: "REVISION_CONFLICT", error: "跟进状态已变化，请刷新" },
  });
  assert.deepEqual(await request(detailPath), {
    status: 503,
    body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" },
  });
});

test("blocks private drafts from lists and blocks records for another agent", async (t) => {
  const { request, calls } = await fixture(t, async (method) => {
    if (method === "followUp.list") return { supported: true, items: [{ ...item, draft }] };
    return { item: { ...item, agentId: "agent-two", draft } };
  });
  for (const url of [listPath, detailPath]) {
    const { status, body } = await request(url);
    assert.ok(status >= 400);
    assert.deepEqual(Object.keys(body).sort(), ["code", "error"]);
    const response = JSON.stringify(body);
    assert.ok(!response.includes(draft.body));
    assert.ok(!response.includes(draft.recipient));
    assert.ok(!response.includes(item.name));
  }
  const unmanaged = await request(`${base}?backend=${backendId}&agentId=agent-two`);
  assert.equal(unmanaged.status, 503);
  assert.equal(calls.callCount(), 2);
});

test("rejects a missing Service session key before converting it to a gateway key", async (t) => {
  const { sessionKey: _sessionKey, ...incompleteItem } = item;
  const { request } = await fixture(t, async () => ({ item: incompleteItem }));
  const response = await request(detailPath);
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" });
});

test("REST detail projects only state-appropriate approval and reconciliation metadata", async (t) => {
  const sendReview = {
    actionId: "action-" + "3".repeat(64),
    expiresAt: Date.now() + 60_000,
    threadId: "bad0cafe",
    messageId: "faceb00c",
  };
  const reviewItem = { ...item, ifNoReply: "draft_for_approval", draft, sendReview };
  const unresolvedItem = {
    ...item,
    state: "needs_attention",
    ifNoReply: "draft_for_approval",
    reason: "SEND_UNCERTAIN",
    canReconcile: true,
  };
  let result;
  const { request } = await fixture(t, async () => result);
  for (const detail of [reviewItem, unresolvedItem]) {
    result = { item: detail };
    assert.deepEqual(await request(detailPath), {
      status: 200,
      body: { item: { ...detail, sessionKey: `agent:${agentId}:${sessionKey}` } },
    });
  }

  function assertBlocked(response) {
    assert.equal(response.status, 503);
    assert.deepEqual(response.body, { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" });
  }
  for (const listItem of [
    { ...item, ifNoReply: "draft_for_approval", sendReview },
    unresolvedItem,
  ]) {
    result = { supported: true, items: [listItem] };
    assertBlocked(await request(listPath));
  }
  for (const invalidDetail of [
    { ...reviewItem, draft: undefined },
    { ...reviewItem, state: "waiting" },
    { ...reviewItem, ifNoReply: "draft" },
    { ...reviewItem, sendReview: { ...sendReview, messageId: "not-hex" } },
    { ...unresolvedItem, reason: "NO_REPLY" },
    { ...unresolvedItem, ifNoReply: "draft" },
    { ...unresolvedItem, canReconcile: false },
  ]) {
    result = { item: invalidDetail };
    assertBlocked(await request(detailPath));
  }
});

test("product follow-ups share the list and detail routes with a read-only price summary", async (t) => {
  const product = {
    kind: "product_offer",
    agentId,
    sessionKey,
    id: "watch-" + "5".repeat(64),
    revision: 1,
    name: "Monitor fixture SKU",
    state: "waiting",
    deadlineAt: null,
    createdAt: 10,
    updatedAt: 100,
    lastVerifiedAt: null,
    nextCheckAt: null,
    reason: null,
  };
  const emptyHistory = {
    count: 0,
    firstAt: null,
    lastAt: null,
    minAmount: null,
    maxAmount: null,
    lastAmount: null,
  };
  const history = {
    count: 60,
    firstAt: 20,
    lastAt: 90,
    minAmount: 75,
    maxAmount: 125,
    lastAmount: 80,
  };
  const offer = {
    sku: "fixture-sku",
    seller: "Fixture Store",
    condition: "NewCondition",
    priceBasis: "regular",
    eligibility: null,
    currency: "USD",
    shippingCountry: "US",
    op: "lte",
    target: 100,
    history: emptyHistory,
  };
  const productDetailPath = `${base}/detail?${listQuery}&id=${product.id}`;
  const publicSessionKey = `agent:${agentId}:${sessionKey}`;
  let result;
  const { request, post, calls } = await fixture(t, async () => result);
  result = { supported: true, items: [item, product] };
  assert.deepEqual(await request(listPath), {
    status: 200,
    body: {
      supported: true,
      items: [item, product].map((row) => ({ ...row, sessionKey: publicSessionKey })),
    },
  });
  for (const detail of [
    { ...product, offer },
    { ...product, state: "completed", deadlineAt: 100, offer: { ...offer, history } },
  ]) {
    result = { item: detail };
    assert.deepEqual(await request(productDetailPath), {
      status: 200,
      body: { item: { ...detail, sessionKey: publicSessionKey } },
    });
  }

  const invalid = { status: 503, body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" } };
  const productDetail = { ...product, offer };
  result = { supported: true, items: [productDetail] };
  assert.deepEqual(await request(listPath), invalid);
  for (const malformed of [
    product,
    { ...productDetail, agentId: "agent-two" },
    { ...productDetail, kind: "gmail_reply" },
    { ...productDetail, draft },
    { ...productDetail, progress: emptyProgress },
    { ...productDetail, onReply: "notify" },
    { ...productDetail, sendReview: { body: "private approval metadata" } },
    { ...productDetail, offer: { ...offer, url: "https://example.test/offers/fixture-sku" } },
    { ...productDetail, offer: { ...offer, history: { ...history, samples: [{ amount: 75 }] } } },
    { ...productDetail, offer: { ...offer, history: { ...emptyHistory, lastAmount: 80 } } },
    { ...productDetail, offer: { ...offer, history: { ...history, count: 61 } } },
    { ...productDetail, offer: { ...offer, history: { ...history, lastAt: null } } },
    item,
  ]) {
    result = { item: malformed };
    assert.deepEqual(await request(productDetailPath), invalid);
  }
  result = { item: productDetail };
  assert.deepEqual(await request(detailPath), invalid);

  const beforeCommand = calls.callCount();
  for (const action of ["pause", "retry", "resume", "edit"]) {
    const input = { backend: backendId, ...command, id: product.id, action };
    if (action === "edit") input.body = "Fixture edit";
    assert.deepEqual(await post(input), {
      status: 400,
      body: { code: "WATCH_INVALID", error: "跟进请求无效" },
    });
  }
  assert.equal(calls.callCount(), beforeCommand);
});

test("only mail detail accepts the exact progress counters and their notice timestamp", async (t) => {
  const progress = {
    ...emptyProgress,
    checks: 3,
    analyses: 1,
    drafts: 1,
    notices: 1,
    lastNoticeAt: 80,
    modelCallsToday: 2,
  };
  let result;
  const { request, post } = await fixture(t, async () => result);
  for (const projected of [emptyProgress, progress]) {
    result = { item: { ...item, progress: projected } };
    assert.deepEqual(await request(detailPath), {
      status: 200,
      body: { item: { ...result.item, sessionKey: `agent:${agentId}:${sessionKey}` } },
    });
  }
  const invalid = { status: 503, body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" } };
  assert.deepEqual(await post({ backend: backendId, ...command }), invalid);
  result = { supported: true, items: [{ ...item, progress }] };
  assert.deepEqual(await request(listPath), invalid);
  for (const malformed of [
    { ...progress, evidence: "private fixture evidence" },
    { ...progress, modelCallsToday: Number.MAX_SAFE_INTEGER + 1 },
    { ...progress, modelLimit: 0 },
    { ...progress, checks: -1 },
    { ...progress, analyses: 0.5 },
    { ...progress, drafts: "1" },
    { ...progress, notices: 0 },
    { ...progress, lastNoticeAt: null },
  ]) {
    result = { item: { ...item, progress: malformed } };
    assert.deepEqual(await request(detailPath), invalid);
  }
});

test("mail defer and check-now commands forward only their own allowed fields", async (t) => {
  const modified = { ...item, revision: 3, state: "waiting" };
  const { post, calls } = await fixture(t, async () => ({ item: modified }));
  const defer = {
    ...command,
    action: "defer",
    checkAt: 1_800_000_000_000,
    timeZone: "Asia/Shanghai",
  };
  const checkNow = { ...command, action: "check_now" };
  const reschedule = {
    ...command,
    action: "reschedule",
    deadlineAt: 1_900_000_000_000,
    timeZone: "Asia/Shanghai",
  };
  for (const input of [defer, checkNow, reschedule]) {
    assert.deepEqual(await post({ backend: backendId, ...input }), {
      status: 200,
      body: { item: { ...modified, sessionKey: `agent:${agentId}:${sessionKey}` } },
    });
  }
  for (const input of [
    { ...defer, checkAt: undefined },
    { ...defer, checkAt: -1 },
    { ...defer, checkAt: "1800000000000" },
    { ...defer, timeZone: undefined },
    { ...defer, timeZone: "Not/AZone" },
    { ...defer, deadlineAt: reschedule.deadlineAt },
    { ...reschedule, checkAt: defer.checkAt },
    { ...checkNow, checkAt: defer.checkAt },
    { ...checkNow, timeZone: defer.timeZone },
  ]) {
    assert.deepEqual(await post({ backend: backendId, ...input }), {
      status: 400,
      body: { code: "WATCH_INVALID", error: "跟进请求无效" },
    });
  }
  assert.deepEqual(
    calls.calls.map(({ arguments: [, { method, params }] }) => [method, params]),
    [
      ["followUp.command", defer],
      ["followUp.command", checkNow],
      ["followUp.command", reschedule],
    ],
  );
});

test("list filters preserve the old response or forward an explicit page and its opaque cursor", async (t) => {
  const first = { ...item, state: "waiting" };
  const last = { ...first, id: "follow-" + "8".repeat(64) };
  const productCursor = "page-" + "a".repeat(64);
  let result;
  const { request, calls } = await fixture(t, async () => result);
  const publicItem = (row) => ({ ...row, sessionKey: `agent:${agentId}:${sessionKey}` });

  result = { supported: true, items: [first] };
  assert.deepEqual(await request(`${listPath}&state=waiting`), {
    status: 200,
    body: { supported: true, items: [publicItem(first)] },
  });
  result = { supported: true, items: [first], nextCursor: productCursor };
  assert.deepEqual(await request(`${listPath}&state=waiting&limit=1`), {
    status: 200,
    body: { supported: true, items: [publicItem(first)], nextCursor: productCursor },
  });
  result = { supported: true, items: [last], nextCursor: null };
  assert.deepEqual(await request(`${listPath}&cursor=${productCursor}`), {
    status: 200,
    body: { supported: true, items: [publicItem(last)], nextCursor: null },
  });
  assert.deepEqual(
    calls.calls.map(({ arguments: [, { method, params }] }) => [method, params]),
    [
      ["followUp.list", { agentId, state: "waiting" }],
      ["followUp.list", { agentId, state: "waiting", limit: 1 }],
      ["followUp.list", { agentId, cursor: productCursor }],
    ],
  );
  assert.deepEqual(
    await request(`${base}?backend=fixture-unsupported&agentId=${agentId}&limit=1`),
    {
      status: 200,
      body: { supported: false, items: [], nextCursor: null },
    },
  );
});

test("list rejects invalid, repeated or out-of-scope pagination parameters", async (t) => {
  const inaccessibleCursor = "page-" + "6".repeat(64);
  const { request, calls } = await fixture(t, async () => {
    throw Object.assign(new Error("Private scope mismatch"), { code: "WATCH_INVALID" });
  });
  const invalid = { status: 400, body: { code: "WATCH_INVALID", error: "跟进请求无效" } };
  for (const query of [
    "state=completed",
    "state=failed",
    "state=canceled",
    "state=",
    "state=unknown",
    "state=waiting&state=paused",
    "limit=0",
    "limit=51",
    "limit=01",
    "limit=1.0",
    "limit=1e1",
    "limit=%201",
    "limit=",
    "limit=1&limit=2",
    "cursor=",
    "cursor=example",
    `cursor=${id}`,
    `cursor=${inaccessibleCursor}&cursor=${inaccessibleCursor}`,
    "offset=1",
  ])
    assert.deepEqual(await request(`${listPath}&${query}`), invalid, query);
  assert.deepEqual(await request(`${detailPath}&limit=1`), invalid);
  assert.equal(calls.callCount(), 0);
  assert.deepEqual(await request(`${listPath}&cursor=${inaccessibleCursor}`), invalid);
  assert.equal(calls.callCount(), 1);
});

test("a paged adapter cannot leak private fields, mismatched states, or non-advancing cursors", async (t) => {
  const first = { ...item, state: "waiting" };
  const second = { ...first, id: "follow-" + "9".repeat(64) };
  let result;
  const { request } = await fixture(t, async () => result);
  const blocked = { status: 503, body: { code: "WATCH_UNAVAILABLE", error: "跟进暂不可用" } };
  for (const bad of [
    { supported: true, items: [first] },
    { supported: true, items: [first, second], nextCursor: null },
    { supported: true, items: [first], nextCursor: second.id },
    { supported: true, items: [{ ...first, draft }], nextCursor: null },
    { supported: true, items: [item], nextCursor: null },
    { supported: true, items: [{ ...first, agentId: "agent-two" }], nextCursor: null },
    { supported: false, items: [], nextCursor: first.id },
  ]) {
    result = bad;
    assert.deepEqual(await request(`${listPath}&state=waiting&limit=1`), blocked);
  }
  result = { supported: true, items: [first, first], nextCursor: null };
  assert.deepEqual(await request(`${listPath}&limit=2`), blocked);
  const cursor = "page-" + "a".repeat(64);
  result = { supported: true, items: [first], nextCursor: cursor };
  assert.deepEqual(await request(`${listPath}&limit=1&cursor=${cursor}`), blocked);
  assert.deepEqual(await request(listPath), blocked);
});
