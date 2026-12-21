"use strict";

const assert = require("node:assert/strict");
const { randomUUID, createHmac } = require("node:crypto");
const { createServer } = require("node:net");
const { verifyEndpoint } = require("../configure-connector-watch.cjs");

async function checkChat({
  service,
  profile,
  now,
  ipc,
  directRun,
  viaHelper,
  finish,
  tick,
  history,
  waitCheck,
  until,
  host,
}) {
  const socket = createServer();
  await new Promise((res, rej) => socket.once("error", rej).listen(0, "127.0.0.1", res));
  const { port } = socket.address();
  await new Promise((res) => socket.close(res));
  const serverId = "fixture-native-github",
    profileId = profile.id;
  service.nativeMcpStore.register({
    expectedRevision: service.nativeMcpStore.revision,
    server: {
      id: serverId,
      source: { kind: "custom" },
      name: "GitHub",
      enabled: true,
      status: "ready",
      lastCheck: null,
      disabledProfileIds: [],
      transport: {
        kind: "remote",
        protocol: "streamable-http",
        url: "https://api.githubcopilot.com/mcp/",
      },
      auth: { kind: "oauth-client" },
      secretRef: null,
      setup: { requiredFields: [], configuredFields: [] },
    },
  });
  const grant = {
    profileId,
    serverId,
    alias: "project",
    provider: "github",
    resource: "1234",
    events: ["PULL_REQUEST", "PUSH"],
  };
  const route = await ipc("watch.connector.configure", { port, grant });
  const url = "http://127.0.0.1:" + port + route.path;
  await verifyEndpoint(url, route.path.split("/").at(-1));
  assert(service.secretStore.matchesPlaintext(route.secret));
  assert(service.secretStore.matchesPlaintext(route.path));
  const session = (
    await ipc("chat.session.create", {
      operationId: randomUUID(),
      profileId,
      workspace: null,
      createdAt: now(),
    })
  ).session;
  const quote = "盯一下这个 GitHub 仓库，新 PR 提醒我";
  const run = await directRun(session, quote);
  assert.equal((await viaHelper(run, "watch_connector_events", {})).accounts[0].alias, grant.alias);
  const events = await viaHelper(run, "watch_connector_events", { account: grant.alias });
  assert.deepEqual(
    events.triggers.map((t) => t.slug),
    grant.events,
  );
  assert.equal(events.repositoryId, grant.resource);
  const rule = {
    name: "新 PR",
    source: {
      kind: "connector_event",
      account: grant.alias,
      slug: "PULL_REQUEST",
      select: ["pull_request.title"],
    },
    predicate: { op: "new_event", field: "action", equals: "opened" },
  };
  const w = (await viaHelper(run, "watch_create", { sourceQuote: quote, definition: rule })).watch;
  await finish(run);
  assert.equal(w.state, "enabled");
  assert.equal(w.eventDelivery.status, "waiting_for_first_event");
  assert.equal(w.nextDueAt, null);
  const post = async (repo = 1234, key = route.secret, action = "opened") => {
    const body = JSON.stringify({
      action,
      repository: { id: repo },
      pull_request: { title: "Native fixture PR" },
    });
    const response = await fetch(url, {
      method: "POST",
      body,
      headers: {
        connection: "close",
        "content-type": "application/json",
        "x-github-delivery": randomUUID(),
        "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex"),
      },
    });
    await response.arrayBuffer();
    return response.status;
  };
  tick();
  assert.deepEqual(await history(w.id), []);
  assert.equal(await post(1234, "incorrect"), 401);
  assert.equal(await post(9876), 401);
  assert.deepEqual(await history(w.id), []);
  assert.equal(await post(1234, route.secret, "reopened"), 200);
  assert.equal(await post(), 200);
  await service.conditionWatchService.close();
  service.conditionWatchStore.close();
  service.conditionWatchStore.open();
  await service.conditionWatchService.open();
  assert.equal(await post(), 200);
  const rows = await history(w.id);
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((r) => r.event).length, 1);
  tick();
  assert.equal(w.definition.action, "agent_run");
  const executing = await until(() => {
    const active = service.workDispatcher
      .listRuns()
      .find((r) => r.source === "watch" && r.sourceId === w.id);
    if (active?.errorCode) assert.fail(active.errorCode);
    return active?.status === "running" && active.runtimeTurnRef && active;
  }, "native GitHub watch run");
  assert.equal(executing.profileId, profileId);
  assert.match(host.lastWatchPrompt, /Native fixture PR/u);
  host.complete(executing, "Native fixture PR");
  await waitCheck(w.id, (check) => check.event?.state === "published");
  const notice = service.transcriptStore
    .listEvents(profileId, session.id)
    .filter((r) => r.content?.proactiveNotice);
  assert.equal(notice.length, 1);
  assert.match(JSON.stringify(notice), /Native fixture PR/u);
  const verified = (target, row) =>
    service.conditionWatchService.verifyHistoricalPublication(profileId, target, row);
  assert.equal(
    verified(session, notice[0]),
    true,
    "matching receipt and currently visible review inputs",
  );
  assert.equal(verified({ ...session, id: "other-session" }, notice[0]), false);
  assert.equal(
    verified(session, { ...notice[0], content: { ...notice[0].content, text: "changed" } }),
    false,
  );
  await ipc("connector.mcp.agents.set", {
    id: serverId,
    expectedRevision: service.nativeMcpStore.revision,
    disabledProfileIds: [profileId],
  });
  assert.equal(await post(), 404);
  assert.equal(
    verified(session, notice[0]),
    false,
    "revoked connector cannot authorize a legacy read",
  );
  assert.equal((await ipc("watch.get", { watchId: w.id })).watch.state, "blocked");
  await ipc("watch.connector.configure", { remove: { profileId, alias: grant.alias } });
}
module.exports = { checkChat };
