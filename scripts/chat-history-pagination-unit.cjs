"use strict";
// Disposable adapters and transport pages; never starts a real Agent/Provider.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const { OpenClawBackend } = require("../app/core/openclaw-backend");
const { HermesBackend } = require("../app/core/hermes-backend");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { createChatServiceController } = require("../app/agent-service/chat-service-controller");
const {
  MAX_FRAME_BYTES,
  mapChatServiceError,
} = require("../app/agent-service/chat-service-protocol");
const uiRequire = createRequire(path.resolve(__dirname, "../app/manage-ui/package.json"));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "chat-history-pagination-"));
uiRequire("esbuild").buildSync({
  entryPoints: [path.resolve(__dirname, "../app/manage-ui/src/lib/chatHistoryPager.ts")],
  outfile: path.join(temp, "pager.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
});
const { createChatHistoryPager } = require(path.join(temp, "pager.cjs"));
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));
const key = "agent:fixture:thread";
const body = (id, role = "user") => ({
  id: String(id),
  role,
  content: [{ type: "text", text: `message-${id}` }],
});
const rows = (count, prefix = "") =>
  Array.from({ length: count }, (_, index) => body(`${prefix}${index}`));
const code = (value) => ({ code: value });
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const windowOf = (messages, size) => {
  const visible = messages
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => !message.noise);
  let start = visible[Math.max(0, visible.length - size)]?.index ?? 0;
  while (start > 0 && messages[start - 1].noise) start--;
  return { start, count: visible.length, needsEarlier: false };
};
function pagerFixture(initial = rows(260)) {
  const state = {
    rows: initial,
    source: "fixture",
    version: 1,
    fail: false,
    requests: [],
    gate: null,
  };
  const pager = createChatHistoryPager({
    id: (row) => row.id,
    window: windowOf,
    request: async (sessionKey, cursor) => {
      state.requests.push({ sessionKey, cursor });
      if (state.gate) await state.gate.promise;
      if (state.fail) throw Error("offline");
      const position = cursor ? JSON.parse(cursor) : null;
      if (position && position.version !== state.version)
        throw Object.assign(Error("changed"), code("CHAT_HISTORY_CURSOR_INVALID"));
      const end = position ? position.end : state.rows.length,
        start = Math.max(0, end - 100);
      return {
        messages: state.rows.slice(start, end),
        hasMore: start > 0,
        nextCursor: start ? JSON.stringify({ end: start, version: state.version }) : null,
        sourceId: state.source,
      };
    },
  });
  pager.reset(key);
  const refresh = async () => {
    const result = await pager.refresh(key);
    assert.equal(pager.commit(result), true);
    return result;
  };
  const earlier = async () => {
    const result = await pager.earlier(key);
    assert.equal(pager.commit(result), true);
    return result;
  };
  return { state, pager, refresh, earlier };
}

test("product windows: 50 -> 100 -> 150, then final partial page; no hidden quota", async () => {
  const f = pagerFixture(
    rows(157).flatMap((message) => [message, { id: `noise-${message.id}`, noise: true }]),
  );
  for (const expected of [50, 100, 150, 157]) {
    const result = expected === 50 ? await f.refresh() : await f.earlier();
    assert.equal(result.filter((row) => !row.noise).length, expected);
    assert.equal(new Set(result.map((row) => row.id)).size, result.length);
  }
  assert.equal(f.pager.hasMore, false);
  f.pager.reset(key);
  assert.equal(
    (await f.refresh()).filter((row) => !row.noise).length,
    50,
    "reopen resets the display window",
  );
});
test("expanded history survives refresh/new arrivals; replaced transcript returns to 50", async () => {
  const f = pagerFixture();
  await f.refresh();
  const expanded = await f.earlier();
  f.state.rows.push(...rows(7, "new-"));
  f.state.version++;
  const refreshed = await f.refresh();
  assert.equal(refreshed.length, 107);
  assert.deepEqual(refreshed.slice(0, 100), expanded);
  assert.equal(
    f.pager.latestWindow(refreshed).length,
    50,
    "reopening must not restore the expanded prefix",
  );
  assert.equal(f.pager.latestWindow(refreshed).at(-1).id, "new-6");
  f.state.rows = rows(220, "replacement-");
  f.state.version++;
  const replacement = await f.refresh();
  assert.equal(replacement.length, 50);
  assert.equal(replacement[0].id, "replacement-170");
});
test("append invalidates a cursor: rebase at loaded oldest message, then add exactly 50", async () => {
  const f = pagerFixture();
  await f.refresh();
  await f.earlier();
  f.state.rows.push(body("new"));
  f.state.version++;
  const rebased = await f.earlier();
  assert.equal(rebased.length, 151);
  assert.equal(rebased[0].id, "110");
  assert.equal(rebased.at(-1).id, "new");
  assert.equal(new Set(rebased.map((row) => row.id)).size, rebased.length);
});
test("error actions can read an exact original several pages earlier without changing the visible history", async () => {
  const f = pagerFixture();
  await f.refresh();
  const visible = f.pager.current;
  assert.equal((await f.pager.findEarlier(key, (row) => row.id === "3"))?.id, "3");
  assert.equal(f.pager.current, visible);
  assert.equal(await f.pager.findEarlier("agent:other:main", () => true), undefined);
  assert.equal(await f.pager.findEarlier(key, (row) => row.id === "missing"), undefined);
  assert.equal(f.pager.current, visible);
});

test("failed older read retains the exact committed window and can retry", async () => {
  const f = pagerFixture();
  await f.refresh();
  await f.earlier();
  const before = f.pager.current;
  f.state.fail = true;
  await assert.rejects(f.earlier(), /offline/);
  assert.equal(f.pager.current, before);
  assert.equal(f.pager.hasMore, true);
  f.state.fail = false;
  assert.equal((await f.earlier()).length, 150);
});
test("replacement source with reused message IDs cannot retain the previous source prefix", async () => {
  const f = pagerFixture();
  await f.refresh();
  await f.earlier();
  f.state.source = "replacement-source";
  f.state.version++;
  const replacement = await f.pager.earlier(key);
  assert.equal(f.pager.sourceOf(replacement), "replacement-source");
  assert.equal(replacement.length, 50);
  assert.equal(f.pager.commit(replacement), true);
  assert.equal(f.pager.current.sourceId, "replacement-source");
});
test("late reads cannot commit after A -> B -> A, or after a newer operation", async () => {
  const f = pagerFixture();
  await f.refresh();
  await f.earlier();
  f.state.gate = deferred();
  const old = f.pager.earlier(key);
  f.pager.reset("agent:fixture:other");
  f.pager.reset(key);
  f.state.gate.resolve();
  await assert.rejects(old);
  f.state.gate = null;
  const older = await f.pager.refresh(key);
  f.pager.release(older); // the controller discarded this candidate before commit
  const newer = await f.pager.refresh(key);
  assert.equal(f.pager.commit(older), false);
  assert.equal(f.pager.commit(newer), true);
});
test("background refresh and older paging wait for each other's authoritative commit", async () => {
  const f = pagerFixture();
  await f.refresh();
  await f.earlier();
  const refreshing = await f.pager.refresh(key);
  let olderFinished = false;
  const olderRead = f.pager.earlier(key).then((raw) => {
    olderFinished = true;
    return raw;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    olderFinished,
    false,
    "older read must wait through preparation and authority checks",
  );
  assert.equal(f.pager.commit(refreshing), true);
  const older = await olderRead;
  assert.equal(f.pager.commit(older), true);
  assert.equal(older.length, 150);

  const expanding = await f.pager.earlier(key);
  f.state.rows.push(body("new"));
  f.state.version++;
  let refreshFinished = false;
  const refreshRead = f.pager.refresh(key).then((raw) => {
    refreshFinished = true;
    return raw;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    refreshFinished,
    false,
    "refresh cannot discard a completed click while it is prepared",
  );
  assert.equal(f.pager.commit(expanding), true);
  const refreshed = await refreshRead;
  assert.equal(f.pager.commit(refreshed), true);
  assert.equal(refreshed.length, 201);
});
test("discarded authority candidates release the reader without becoming visible", async () => {
  const f = pagerFixture();
  await f.refresh();
  const before = f.pager.current;
  const discarded = await f.pager.refresh(key);
  const next = f.pager.earlier(key);
  f.pager.release(discarded);
  assert.equal(f.pager.current, before);
  const older = await next;
  assert.equal(older.length, 100);
  assert.equal(f.pager.commit(older), true);
});
test("malformed pagination, non-advancing cursors and oversized pages fail explicitly", async () => {
  for (const response of [
    { messages: rows(3) },
    { messages: [], hasMore: true, nextCursor: "same", sourceId: "fixture" },
    {
      messages: [body("x".repeat(32 * 1024 * 1024))],
      hasMore: false,
      nextCursor: null,
      sourceId: "fixture",
    },
  ]) {
    const pager = createChatHistoryPager({
      request: async () => response,
      window: windowOf,
      id: (row) => row.id,
    });
    pager.reset(key);
    await assert.rejects(pager.refresh(key));
    assert.equal(pager.current, null);
  }
});

function openclawFixture() {
  const state = {
    rows: rows(620),
    binding: { digest: "endpoint-a" },
    requests: [],
    sessionId: "physical-a",
  };
  const backend = Object.create(OpenClawBackend.prototype);
  backend._endpointGuard = {
    capture: () => state.binding,
    isCurrent: (binding) => state.binding === binding,
  };
  backend.request = async (method, params) => {
    state.requests.push({ method, params });
    assert.equal(method, "chat.history");
    assert.equal(params.page, undefined);
    assert.equal(params.cursor, undefined);
    const end = state.rows.length - (params.offset || 0),
      start = Math.max(0, end - params.limit);
    return {
      messages: state.rows.slice(start, end),
      sessionId: state.sessionId,
      totalMessages: state.rows.length,
      hasMore: start > 0,
      ...(start ? { nextOffset: state.rows.length - start } : {}),
    };
  };
  return { backend, state };
}
test("OpenClaw adapter pages past 500, binds owner/session/total, never uses sessions.get", async () => {
  const f = openclawFixture(),
    all = [];
  let cursor = null;
  do {
    const page = await f.backend.getHistoryPage(key, { cursor, limit: 100 });
    all.unshift(...page.messages);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(all, f.state.rows);
  const first = await f.backend.getHistoryPage(key);
  await assert.rejects(
    f.backend.getHistoryPage("agent:fixture:other", { cursor: first.nextCursor }),
    code("CHAT_HISTORY_CURSOR_INVALID"),
  );
  f.state.rows.push(body("new"));
  await assert.rejects(
    f.backend.getHistoryPage(key, { cursor: first.nextCursor }),
    code("CHAT_HISTORY_CURSOR_INVALID"),
  );
  f.state.rows.pop();
  f.state.binding = { digest: "endpoint-b" };
  await assert.rejects(
    f.backend.getHistoryPage(key, { cursor: first.nextCursor }),
    code("CHAT_HISTORY_CURSOR_INVALID"),
  );
});
test("OpenClaw follows raw nextOffset with hidden records and split boundary replay", async () => {
  const f = openclawFixture();
  let count = 0;
  const part = { ...body("shared"), __openclaw: { id: "shared", seq: 40 } };
  f.backend.request = async (_method, params) => {
    if (count++ === 0)
      return {
        messages: [part, body("newer")],
        totalMessages: 200,
        sessionId: "physical",
        nextOffset: 161,
        hasMore: true,
      };
    assert.equal(
      params.offset,
      161,
      "never subtract a displayed-message overlap from a raw offset",
    );
    return {
      messages: [
        body("old"),
        { ...part, content: [{ type: "text", text: "other sibling" }] },
        part,
      ],
      totalMessages: 200,
      sessionId: "physical",
      hasMore: false,
    };
  };
  const first = await f.backend.getHistoryPage(key);
  const second = await f.backend.getHistoryPage(key, { cursor: first.nextCursor });
  assert.equal(second.messages.length, 2);
  assert.equal(second.messages[1].content[0].text, "other sibling");
  f.backend.request = async () => ({ messages: rows(10) });
  await assert.rejects(f.backend.getHistoryPage(key), code("CHAT_HISTORY_UNSUPPORTED"));
});
for (const transport of ["gateway", "acp"])
  test(`Hermes ${transport} /new has local history until its first accepted prompt`, async () => {
    const backend = new HermesBackend({});
    backend.profileById.set("hermes-fixture", "isolated");
    backend.dashboards.set("isolated", { baseUrl: "http://127.0.0.1:1", token: "fixture" });
    backend.getChatCacheScope = () => "isolated-source";
    backend._gatewayChatEnabled = () => transport === "gateway";
    backend._gwSocket = () => ({
      generation: 1,
      request: async () => ({ session_id: "runtime", stored_session_id: "fresh" }),
    });
    backend._clientForProfile = () => ({
      newSession: async () => "fresh",
      setSessionModel: async () => {},
    });
    let reads = 0;
    backend._httpGet = async () => {
      reads++;
      return { status: 404, body: "{}" };
    };
    const session = await backend.createSession("hermes-fixture", { model: "fixture-model" });
    const page = await backend.getHistoryPage(session);
    assert.deepEqual(page.messages, []);
    assert.equal(page.hasMore, false);
    assert.equal(page.nextCursor, null);
    assert.ok(page.sourceId);
    assert.equal(reads, 0, "an unpersisted new session must not query the messages endpoint");
    assert.deepEqual(
      await backend.getHistoryPage(session),
      page,
      "reopening a fresh session stays empty",
    );
    backend.transcripts.get(session).push(body("local-first-prompt"));
    assert.equal(
      (await backend.getHistoryPage(session)).messages[0].id,
      "local-first-prompt",
      "a first prompt waiting for acceptance must not disappear",
    );
    backend.freshSessionKeys.delete(session);
    backend.freshSessionTransports.delete(session);
    await assert.rejects(
      backend.getHistoryPage(session),
      /HTTP 404/,
      "persisted history errors remain visible",
    );
    backend._httpGet = async (url) => {
      const query = new URL(url).searchParams;
      return {
        status: 200,
        body: JSON.stringify({
          session_id: "fresh",
          messages: [{ id: 1, role: "user", content: "persisted first prompt" }],
          pagination: {
            limit: Number(query.get("limit")),
            offset: 0,
            order: "latest",
            returned: 1,
          },
        }),
      };
    };
    assert.equal(
      (await backend.getHistoryPage(session)).messages[0].id,
      "hermes-msg-1",
      "after acceptance the persisted transcript becomes authoritative",
    );
  });
test("Hermes explicit latest/offset pages exceed 500 and invalidate append/source changes", async () => {
  const backend = new HermesBackend({});
  backend.profileById.set("hermes-fixture", "isolated");
  backend.dashboards.set("isolated", { baseUrl: "http://127.0.0.1:1", token: "fixture" });
  backend.getChatCacheScope = () => "isolated-source";
  const messages = rows(627).map((message, index) => ({
    id: index + 1,
    role: message.role,
    content: `body-${index}`,
  }));
  const seen = [];
  backend._httpGet = async (url) => {
    const query = new URL(url).searchParams,
      limit = Number(query.get("limit")),
      offset = Number(query.get("offset"));
    assert.equal(query.get("order"), "latest");
    assert.ok(limit <= 102);
    seen.push({ limit, offset });
    const end = messages.length - offset,
      start = Math.max(0, end - limit),
      result = messages.slice(start, end);
    return {
      status: 200,
      body: JSON.stringify({
        session_id: "durable",
        messages: result,
        pagination: { limit, offset, order: "latest", returned: result.length },
      }),
    };
  };
  const session = "agent:hermes-fixture:durable",
    all = [];
  let cursor = null;
  do {
    const page = await backend.getHistoryPage(session, { cursor });
    all.unshift(...page.messages);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(all.length, 627);
  assert.equal(all[0].id, "hermes-msg-1");
  assert.equal(new Set(all.map((row) => row.id)).size, 627);
  assert.ok(seen.some((page) => page.offset > 500));
  const first = await backend.getHistoryPage(session);
  messages.push({ id: 628, role: "user", content: "new" });
  await assert.rejects(
    backend.getHistoryPage(session, { cursor: first.nextCursor }),
    code("CHAT_HISTORY_CURSOR_INVALID"),
  );
  backend._httpGet = async () => ({ status: 200, body: JSON.stringify({ messages: [] }) });
  await assert.rejects(backend.getHistoryPage(session), code("CHAT_HISTORY_UNSUPPORTED"));
});
function nativeFixture(messages) {
  const backend = Object.create(ShoggothBackend.prototype),
    session = { runtimeBindingId: "binding", status: "idle" };
  backend._generation = 1;
  backend.maxPages = 1000;
  backend._nativeUiAvailable = true;
  backend._codexDesktopEntries = new Map();
  backend._sessionTarget = () => ({
    profile: { id: "fixture" },
    sessionKey: "native-key",
    session,
  });
  const items = messages.flatMap((message) => {
    const serialized = JSON.stringify(message);
    if (serialized.length <= 16000) return [{ fragment: null, payload: { message } }];
    const parts = serialized.match(/[\s\S]{1,16000}/g);
    return parts.map((data, index) => ({
      fragment: { messageId: message.id, index, count: parts.length },
      payload: {
        encoding: "gateway-message-json-utf8",
        sha256: crypto.createHash("sha256").update(serialized).digest("hex"),
        data,
      },
    }));
  });
  const calls = [];
  backend._call = async (method, params) => {
    calls.push({ method, params });
    const end = params.cursor ? Number(params.cursor) : items.length,
      start = Math.max(0, end - params.limit);
    return {
      messages: items.slice(start, end),
      hasMore: start > 0,
      nextCursor: start ? String(start) : null,
    };
  };
  return { backend, calls, session };
}
test("native ordinary/Desktop reader completes long-message fragments across transport pages", async () => {
  const messages = rows(221);
  messages[112] = { ...body("112"), content: [{ type: "text", text: "long ".repeat(60000) }] };
  for (const desktop of [false, true]) {
    const f = nativeFixture(messages);
    if (desktop)
      f.backend._codexDesktopEntries.set("native-key", {
        threadId: "desktop-thread",
        homeIdentity: "isolated-home",
      });
    const all = [];
    let cursor = null;
    do {
      const page = await f.backend.getHistoryPage(key, { cursor });
      all.unshift(...page.messages);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(all, messages);
    assert.ok(
      f.calls.every((call) => call.method === (desktop ? "codex.desktop.history" : "chat.history")),
    );
    if (desktop) assert.ok(f.calls.every((call) => call.params.limit <= 20));
    else
      assert.ok(
        f.calls.every((call) => call.params.limit === 100),
        "the Service cursor keeps the requested limit",
      );
  }
});

test("native history resolves a bounded page from the verified journal view", async () => {
  const f = nativeFixture([]);
  const profileId = "fixture-profile",
    sessionKey = "22222222-2222-4222-8222-222222222222";
  const session = {
    id: "fixture-session",
    profileId,
    sessionKey,
    status: "draft",
    runtimeBindingId: "fixture-binding",
  };
  const profile = { id: profileId };
  const events = Object.freeze(
    Array.from({ length: 2_613 }, (_, index) =>
      Object.freeze({
        id: `history-${index}`,
        seq: index + 1,
        occurredAt: index + 1,
        kind: "user",
        runId: null,
        contextExcluded: false,
        content: Object.freeze(
          index === 2_590 ? { displayRef: true } : { text: `History ${index}` },
        ),
      }),
    ),
  );
  const longText = "跨页长消息🙂\n".repeat(16_000);
  const resolved = [];
  const unexpected = () =>
    assert.fail("history must stay read-only and use the verified event view");
  const controller = createChatServiceController({
    paths: { trustedRoot: temp, defaultWorkspaceDir: temp },
    cursorSecret: Buffer.alloc(32, 1),
    productStore: { listAgentProfiles: () => [], getAgentProfile: () => profile },
    chatSessionStore: {
      listSessions: () => [session],
      listPendingRemoteOperations: () => [],
      getSession: () => session,
      createSession: unexpected,
    },
    coordinator: {
      listRuns: () => [],
      getRun: () => null,
      send: unexpected,
      subscribeRun: unexpected,
    },
    transcriptStore: {
      ensureSession() {},
      listEvents: unexpected,
      eventsView: () => events,
      importHistoryItems: unexpected,
      getSessionDerivedTitle: unexpected,
      displayEvent(_profile, _session, event) {
        resolved.push(event.seq);
        return event.content.displayRef ? { ...event, content: { text: longText } } : event;
      },
    },
  });
  await controller.open();
  const calls = [];
  f.backend._sessionTarget = () => ({ profile, sessionKey, session });
  f.backend._call = async (method, params) => {
    calls.push(params);
    const result = await controller.handle(method, params, "test-history");
    assert.ok(
      Buffer.byteLength(`${JSON.stringify({ id: "test-history", ok: true, result })}\n`) <=
        MAX_FRAME_BYTES,
    );
    return result;
  };
  try {
    const tail = await f.backend.getHistoryPage(key, { limit: 20 });
    assert.deepEqual(
      tail.messages.map((row) => row.id),
      events.slice(-20).map((row) => row.id),
    );
    assert.equal(calls.length, 1);
    assert.ok(
      resolved.length <= 21,
      `short tail resolved ${resolved.length} bodies from the whole journal`,
    );
    assert.ok(tail.hasMore);

    resolved.length = 0;
    const older = await f.backend.getHistoryPage(key, { limit: 20, cursor: tail.nextCursor });
    assert.equal(
      older.messages.find((row) => row.id === "history-2590")?.content[0].text,
      longText,
    );
    assert.equal(older.messages.at(-1).id, "history-2592");
    assert.ok(older.hasMore);
    assert.ok(calls.length > 2, "the long message really crossed Service frames");
    assert.ok(calls.every((call) => call.limit === 20));
    assert.ok(
      resolved.every((seq) => seq <= events.at(-21).seq && seq > 2_500),
      "no full-body reads outside the requested window",
    );
    const next = await f.backend.getHistoryPage(key, { limit: 20, cursor: older.nextCursor });
    assert.deepEqual(
      [...next.messages, ...older.messages, ...tail.messages].map((row) => row.id),
      events
        .slice(-(next.messages.length + older.messages.length + tail.messages.length))
        .map((row) => row.id),
    );
  } finally {
    await controller.close();
  }
});

test("unbound text reads only its page while an unbound response checks older approval requests", async () => {
  const session = {
    id: "legacy",
    profileId: "fixture",
    status: "draft",
    sessionKey: "22222222-2222-4222-8222-222222222222",
  };
  let oldestReads = 0;
  const events = Array.from({ length: 120 }, (_, i) => ({
    id: `e${i}`,
    seq: i + 1,
    occurredAt: i + 1,
    kind: i % 2 ? "assistant" : "user",
    runId: null,
    contextExcluded: false,
    content: { text: `message ${i}` },
  }));
  events[0] = {
    ...events[0],
    kind: "approval",
    get content() {
      oldestReads++;
      return { requestId: "legacy-request" };
    },
  };
  const store = {
    ensureSession() {},
    eventsView: () => events,
    listEvents: () => events,
    importHistoryItems: assert.fail,
    getSessionDerivedTitle: assert.fail,
    displayEvent: (_profile, _session, event) => event,
    historyWindow(_profile, _session, before, count) {
      const end = Math.min(before, events.length);
      return { start: Math.max(0, end - count), end };
    },
  };
  const controller = createChatServiceController({
    paths: { trustedRoot: temp, defaultWorkspaceDir: temp },
    cursorSecret: Buffer.alloc(32, 1),
    productStore: {
      listAgentProfiles: () => [],
      getAgentProfile: () => ({ id: session.profileId }),
    },
    chatSessionStore: {
      listSessions: () => [session],
      listPendingRemoteOperations: () => [],
      getSession: () => session,
      createSession: assert.fail,
    },
    coordinator: {
      listRuns: () => [],
      getRun: () => null,
      send: assert.fail,
      subscribeRun: assert.fail,
    },
    transcriptStore: store,
  });
  await controller.open();
  const page = (cursor = null) =>
    controller.handle(
      "chat.history",
      { sessionKey: session.sessionKey, cursor, limit: 10 },
      "legacy-page",
    );
  try {
    const first = await page();
    const older = await page(first.nextCursor);
    assert.deepEqual(
      [...older.messages, ...first.messages].map((item) => item.id),
      events.slice(-20).map((event) => event.id),
    );
    assert.equal(oldestReads, 0);
    events.push({
      ...events.at(-1),
      id: "approval-reply",
      seq: 121,
      kind: "user",
      content: {
        transcriptType: "interaction.response",
        requestId: "legacy-request",
        text: "decision",
      },
    });
    assert.deepEqual(await page(), first);
    assert.ok(oldestReads > 0);
  } finally {
    await controller.close();
  }
});

test("completed Ark DeepSeek Flash tool preambles use chat activity across history pages", async () => {
  const { backend } = nativeFixture([]);
  const profile = { id: "fixture-profile" };
  const sessionKey = "22222222-2222-4222-8222-222222222222";
  const session = { id: "fixture-session", profileId: profile.id, sessionKey, status: "draft" };
  const events = [],
    usage = new Map();
  const scenarios = [
    { id: "ark-flash" },
    { id: "another-model", model: "deepseek-v4-pro" },
    { id: "another-provider", provider: "other" },
    { id: "explicit-phase", phase: "commentary" },
    { id: "unverified", missingUsage: true },
    { id: "wrong-turn", wrongTurn: true },
    { id: "stopped", status: "canceled" },
    { id: "steered", steered: true },
    { id: "no-final", noFinal: true },
    { id: "short", notes: 2 },
  ];
  for (const scenario of scenarios) {
    const { id, model = "deepseek-v4.1-flash", provider = "volcengine", notes = 4 } = scenario;
    const runtimeRef = {
      runtime: "codex",
      sessionId: "native-session",
      turnId: `native-${id}`,
      runtimeAccountId: "native-account",
    };
    const add = (kind, suffix, content) => {
      const seq = events.length + 1;
      events.push(
        Object.freeze({
          id: `${id}-${suffix}`,
          seq,
          occurredAt: seq,
          kind,
          runId: id,
          contextExcluded: false,
          runtimeRef,
          content: Object.freeze(content),
        }),
      );
    };
    add("user", "input", { text: "Find the sources and write a report." });
    for (let index = 1; index <= notes; index++) {
      const item = {
        transcriptType: "text",
        itemId: `message-${index}`,
        segmentId: `${id}-segment-${index}`,
      };
      add("assistant", `start-${index}`, { ...item, method: "item/started", text: "" });
      add("assistant", `note-${index}`, {
        ...item,
        method: "item/completed",
        text: `Searching source ${index}…`,
        ...(index === 1 && scenario.phase ? { phase: scenario.phase } : {}),
      });
      add("tool_call", `call-${index}`, {
        transcriptType: "tool.start",
        toolCallId: `call-${index}`,
        tool: { name: "web_search" },
      });
      add("tool_result", `result-${index}`, {
        transcriptType: "tool.result",
        toolCallId: `call-${index}`,
        tool: { name: "web_search", status: "completed", resultSummary: "Found a source" },
      });
    }
    if (scenario.steered) add("user", "steer", { text: "Check the date, too." });
    const sourceEventId = `${id}-page`;
    add("artifact", "page", {
      pageArtifact: {
        type: "page_artifact",
        schemaVersion: 1,
        pageId: `report-${id}`,
        revision: 1,
        sourceEventId,
        segmentId: sourceEventId,
        title: "Report",
        summary: "",
        width: "column",
        lang: "en",
      },
    });
    if (!scenario.noFinal)
      add("assistant", "final", {
        transcriptType: "text",
        method: "item/completed",
        itemId: "message-final",
        segmentId: `${id}-segment-final`,
        text: "The complete report is ready.",
      });
    add("status", "terminal", {
      transcriptType: "terminal",
      status: scenario.status ?? "completed",
      responseMetadata: { models: [model], modelSource: "reported" },
    });
    if (!scenario.missingUsage)
      usage.set(id, [
        {
          runtime: runtimeRef.runtime,
          runtimeAccountId: runtimeRef.runtimeAccountId,
          source: "chat",
          threadId: runtimeRef.sessionId,
          turnId: scenario.wrongTurn ? "another-turn" : runtimeRef.turnId,
          model,
          provider,
        },
      ]);
  }
  const controller = createChatServiceController({
    paths: { trustedRoot: temp, defaultWorkspaceDir: temp },
    cursorSecret: Buffer.alloc(32, 1),
    productStore: { listAgentProfiles: () => [], getAgentProfile: () => profile },
    chatSessionStore: {
      listSessions: () => [session],
      listPendingRemoteOperations: () => [],
      getSession: () => session,
      createSession: () => assert.fail("history must stay read-only"),
    },
    coordinator: { listRuns: () => [], getRun: () => null, send() {}, subscribeRun() {} },
    transcriptStore: {
      ensureSession() {},
      listEvents: () => events,
      importHistoryItems() {},
      getSessionDerivedTitle() {},
      displayEvent: (_profileId, _sessionId, event) => event,
    },
    getRunUsage: (profileId, runId) => {
      assert.equal(profileId, profile.id);
      return usage.get(runId) ?? [];
    },
  });
  await controller.open();
  backend._sessionTarget = () => ({ profile, sessionKey, session });
  backend._call = (method, params) => controller.handle(method, params, "test-history");
  try {
    const history = [];
    let cursor;
    do {
      const page = await backend.getHistoryPage(key, { limit: 10, cursor });
      history.unshift(...page.messages);
      cursor = page.nextCursor;
    } while (cursor);
    const byId = new Map(history.map((item) => [item.id, item]));
    for (const { id, phase, notes = 4, noFinal } of scenarios) {
      for (let index = 1; index <= notes; index++) {
        const row = byId.get(`${id}-note-${index}`);
        assert.equal(row.content[0].text, `Searching source ${index}…`);
        assert.equal(
          row.content[0].activity === true,
          id === "ark-flash" || (index === 1 && phase === "commentary"),
          row.id,
        );
        assert.equal(row.content[0].sourceEventId, row.id);
      }
      assert.equal(byId.get(`${id}-page`).content[0].type, "page_artifact");
      if (!noFinal) {
        const final = byId.get(`${id}-final`);
        assert.equal(final.content[0].text, "The complete report is ready.");
        assert.equal(final.content[0].activity, undefined);
      }
    }
    assert.equal(events.find((event) => event.id === "ark-flash-note-1").content.phase, undefined);
  } finally {
    await controller.close();
  }
});

test("a changed journal is visible to the cache reader as a safe fixed error", () => {
  const error = mapChatServiceError(
    Object.assign(new Error("private path in underlying error"), {
      code: "TRANSCRIPT_SOURCE_CHANGED",
    }),
  );
  assert.equal(error.code, "TRANSCRIPT_SOURCE_CHANGED");
  assert.doesNotMatch(error.message, /private path/);
});
test("native rejects source changes, malformed pages and fragment corruption", async () => {
  const f = nativeFixture(rows(240));
  const first = await f.backend.getHistoryPage(key);
  f.session.runtimeBindingId = "different";
  await assert.rejects(
    f.backend.getHistoryPage(key, { cursor: first.nextCursor }),
    code("CHAT_HISTORY_CURSOR_INVALID"),
  );
  f.backend._call = async () => ({ messages: [], hasMore: true, nextCursor: null });
  await assert.rejects(f.backend.getHistoryPage(key), code("CHAT_HISTORY_INVALID"));
  f.backend._call = async () => ({
    messages: [
      {
        fragment: { index: 1, count: 2, messageId: "broken" },
        payload: { encoding: "gateway-message-json-utf8", sha256: "0".repeat(64), data: "{}" },
      },
    ],
    hasMore: false,
  });
  await assert.rejects(f.backend.getHistoryPage(key), code("CHAT_HISTORY_FRAGMENT_INVALID"));
});

test("a 16 MiB answer crosses live, history and renderer frames intact and leaves an older cursor", async (t) => {
  const { MESSAGE_BYTES } = require("../app/agent-service/runtime-capacity");
  const {
    appendChatText,
    consumeChatTextFragment,
  } = require("../app/agent-service/chat-text-fragments");
  const { encodeNativeChatFrames } = require("../app/core/native-chat-ui-frames");
  const { createClientFrameSender } = require("../app/core/proxy-gateway");
  const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
  const text = "abc🙂文\n".repeat(Math.floor(MESSAGE_BYTES / 11)) + "x".repeat(MESSAGE_BYTES % 11);
  assert.equal(Buffer.byteLength(text), 16 * 1024 * 1024);
  const expected = digest(text);
  let eventCount = 0,
    live;
  const state = {};
  const stream = {
    append(type, payload) {
      assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= MAX_FRAME_BYTES);
      live = consumeChatTextFragment(state, { type, payload, seq: ++eventCount });
    },
  };
  appendChatText(stream, "text", { text });
  assert.equal(digest(live.payload.text), expected);
  assert.throws(() => appendChatText(stream, "text", { text: text + "x" }), {
    code: "RUN_EVENT_TOO_LARGE",
  });

  const session = {
    id: "native",
    profileId: "fixture",
    status: "draft",
    sessionKey: "22222222-2222-4222-8222-222222222222",
  };
  const events = ["user", "assistant"].map((kind, i) => ({
    id: kind,
    kind,
    runId: "native-host",
    seq: i + 1,
    occurredAt: i,
    contextExcluded: false,
    content: Object.freeze({ text: i ? text : "prompt" }),
  }));
  const unexpected = () => assert.fail("read-only fixture");
  const controller = createChatServiceController({
    paths: { trustedRoot: temp, defaultWorkspaceDir: temp },
    cursorSecret: Buffer.alloc(32, 1),
    productStore: {
      listAgentProfiles: () => [],
      getAgentProfile: () => ({ id: session.profileId }),
    },
    chatSessionStore: {
      listSessions: () => [session],
      listPendingRemoteOperations: () => [],
      getSession: () => session,
      createSession: unexpected,
    },
    coordinator: {
      listRuns: () => [],
      getRun: () => null,
      send: unexpected,
      subscribeRun: unexpected,
    },
    transcriptStore: {
      ensureSession() {},
      listEvents: unexpected,
      eventsView: () => events,
      importHistoryItems: unexpected,
      getSessionDerivedTitle: unexpected,
      displayEvent: (_, __, event) => event,
    },
  });
  await controller.open();
  t.after(() => controller.close());
  const backend = new ShoggothBackend({ requestService: unexpected });
  backend._sessionTarget = () => ({
    profile: { id: session.profileId },
    sessionKey: session.sessionKey,
    session,
  });
  let calls = 0;
  backend._call = async (method, params) => {
    calls++;
    const result = await controller.handle(method, params, "large-history");
    assert.ok(
      Buffer.byteLength(JSON.stringify({ id: "large-history", ok: true, result }) + "\n") <=
        MAX_FRAME_BYTES,
    );
    return result;
  };
  const pager = createChatHistoryPager({
    request: (name, cursor) => backend.getHistoryPage(name, { limit: 1, cursor }),
    id: (row) => row.id,
    window: (messages, size) => ({
      ...windowOf(messages, size),
      needsEarlier: messages[0]?.role !== "user",
    }),
  });
  pager.reset(key);
  const current = await pager.refresh(key);
  assert.ok(calls > 800);
  assert.equal(digest(current[0].content[0].text), expected);
  assert.ok(pager.commit(current) && pager.hasMore);
  const older = await pager.earlier(key);
  assert.deepEqual(
    older.map((row) => row.id),
    ["user", "assistant"],
  );
  assert.ok(pager.commit(older));

  uiRequire("esbuild").buildSync({
    entryPoints: [path.resolve(__dirname, "../app/manage-ui/src/lib/nativeChatUiFrames.ts")],
    outfile: path.join(temp, "frames.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
  });
  const assembler = require(path.join(temp, "frames.cjs")).createNativeChatFrameAssembler();
  const frames = encodeNativeChatFrames({ type: "res", payload: { messages: current } });
  assert.ok(frames.length > 256);
  const send = createClientFrameSender(),
    sent = [],
    flush = [];
  const socket = {
    readyState: 1,
    send(raw, done) {
      sent.push(raw);
      if (done) flush.push(done);
    },
    close(code) {
      this.closed = code;
    },
  };
  send(socket, frames);
  send(socket, "control");
  assert.equal(socket.closed, undefined);
  assert.equal(sent.pop(), "control");
  let restored;
  for (const frame of sent) {
    assert.ok(Buffer.byteLength(frame) <= MAX_FRAME_BYTES);
    restored = await assembler.accept(JSON.parse(frame));
  }
  assert.equal(digest(restored.payload.messages[0].content[0].text), expected);
  send(socket, frames);
  assert.equal(socket.closed, 1013, "a stalled socket cannot queue a second oversized transfer");
  for (const done of flush) done();
});

test("terminal recovery stops at its own complete user marker, including a fragmented prompt", async () => {
  const { transcriptEventId } = require("../app/agent-service/transcript-store");
  const { fragmentHistoryItem } = require("../app/agent-service/chat-history-adapter");
  const f = nativeFixture([]);
  const operation = "observed",
    original = transcriptEventId("chat-user", operation);
  const run = {
    id: "r",
    source: "chat",
    sourceId: "native-key",
    idempotencyKey: "shoggoth:chat-send:" + operation,
  };
  const item = (id, role, text = id, runId = run.id) => ({
    id,
    runId,
    role,
    type: "text",
    createdAt: 0,
    fragment: null,
    payload: { message: { id, role, content: [{ type: "text", text }] } },
  });
  const prompt = fragmentHistoryItem(item(original, "user", "x".repeat(100000)));
  const first = item("before-steer", "assistant");
  const steer = item(transcriptEventId("chat-steer", "steer"), "user");
  const answer = item(transcriptEventId("interactive-response", "response"), "user");
  const last = item("after-steer", "assistant");
  const pages = [
    [last],
    [answer],
    [item(original, "user", "other", "other")],
    [steer],
    [first],
    ...prompt
      .slice()
      .reverse()
      .map((fragment) => [fragment]),
  ];
  let calls = 0;
  f.backend._call = async (_method, { cursor }) => {
    assert.equal(cursor, calls ? String(calls) : null);
    assert.ok(calls < pages.length, "must not load the old run after reaching the exact original");
    return { messages: pages[calls++], nextCursor: String(calls), hasMore: true };
  };
  assert.deepEqual(await f.backend._readObservedRunHistory({ key, run }), [
    ...prompt,
    first,
    steer,
    answer,
    last,
  ]);
  assert.equal(calls, pages.length);
  // A hidden retry prompt has no visible marker. Preserve all matches through
  // the whole scan, including those before the first user-looking response.
  calls = 0;
  pages.splice(5, prompt.length);
  f.backend._call = async () => ({
    messages: pages[calls++],
    nextCursor: calls < pages.length ? String(calls) : null,
    hasMore: calls < pages.length,
  });
  assert.deepEqual(await f.backend._readObservedRunHistory({ key, run }), [
    first,
    steer,
    answer,
    last,
  ]);
  assert.equal(calls, pages.length);
});
