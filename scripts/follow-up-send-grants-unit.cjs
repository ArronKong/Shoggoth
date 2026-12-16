"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { ComposioWatch } = require("../app/agent-service/composio-watch");
const { FollowUpSendGrants } = require("../app/agent-service/follow-up-send-grants");
const {
  validateParams,
  validateResult,
  approvalKey,
} = require("../app/agent-service/follow-up-protocol");

const scope = (name) => "https://www.googleapis.com/auth/gmail." + name;
const account = "work",
  email = "owner@example.test",
  profileId = "p1",
  agentId = "agent1";
const project = {
  mode: "connect",
  userApiKey: "uak_synthetic_connection",
  orgId: "org",
  projectId: "proj",
  userId: "user",
};
const connection = {
  profileId,
  alias: account,
  userId: "user",
  toolkit: "gmail",
  connectedAccountId: "ca_1",
};
const watchAccounts = [
  connection,
  { ...connection, profileId: "p2" },
  { ...connection, alias: "other", connectedAccountId: "ca_2" },
];
const request = { agentId, operationId: randomUUID() };

async function fixture(t) {
  const state = { now: Date.now(), email, scopes: [scope("readonly"), scope("send")], reads: 0 };
  const encrypted = new Map();
  const watch = new ComposioWatch({
    secretStore: {
      get: (ref) => encrypted.get(ref),
      put: (ref, json) => encrypted.set(ref, json),
      delete: (ref) => encrypted.delete(ref),
    },
    now: () => state.now,
    allowed: () => true,
    openStream: () => ({ online: true, close: async () => {} }),
    async fetchImpl(url, init) {
      state.reads++;
      if (new URL(url).pathname.endsWith("/connected_accounts"))
        return Response.json({
          items: [
            {
              id: "ca_1",
              status: "ACTIVE",
              toolkit: { slug: "gmail" },
              user_id: "user",
              granted_scopes: state.scopes,
            },
          ],
        });
      assert.equal(url, "https://backend.composio.dev/api/v3.1/tools/execute/proxy");
      assert.deepEqual(JSON.parse(init.body), {
        user_id: "user",
        connected_account_id: "ca_1",
        method: "GET",
        endpoint: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      });
      return Response.json({ status: 200, data: { emailAddress: state.email } });
    },
  });
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  const manager = (watch.sendGrants = new FollowUpSendGrants(watch));
  await watch.open();
  const configure = (accounts) => watch.configure({ ...project, accounts }, true);
  await configure(watchAccounts);
  t.after(() => watch.close());
  const list = () => manager.handle("followUp.sendAccounts", request, profileId, () => {});
  const prepare = async () => {
    const [row] = (await list()).accounts;
    const params = { ...request, account, enable: !row.email, revision: row.revision };
    const preview = await manager.handle("followUp.prepareGrant", params, profileId, () => {});
    return { ...params, revision: preview.revision };
  };
  const confirm = (params) => manager.handle("followUp.setGrant", params, profileId, () => {});
  const change = async () => confirm(await prepare());
  const canApprove = (profile = profileId, alias = account) =>
    manager.sender.canApprove({
      account: alias,
      profileId: profile,
      binding: watch.followUpBinding(profile, alias),
    });
  return { watch, manager, list, prepare, confirm, change, state, canApprove, configure };
}

test("permissions persist by profile, account and exact connection, with no mailbox probe at startup", async (t) => {
  const f = await fixture(t);
  assert.equal(f.canApprove(), false);
  assert.equal(f.state.reads, 0);
  const [enabled] = (await f.change()).accounts;
  assert.equal(enabled.email, email);
  assert.equal(f.canApprove(), true);
  assert.equal(f.canApprove("p2"), false);
  assert.equal(f.canApprove(profileId, "other"), false);
  const before = f.state.reads;
  await f.watch.close();
  await f.watch.open();
  assert.equal(f.canApprove(), true);
  assert.equal(f.state.reads, before);
  f.state.now = enabled.expiresAt;
  assert.equal(f.canApprove(), false);
  assert.equal((await f.list()).accounts[0].email, null);
  await f.change();
  assert.notEqual((await f.list()).accounts[0].revision, enabled.revision);
  await f.configure([{ ...connection, connectedAccountId: "ca_3" }]);
  assert.equal(f.canApprove(), false);
  await f.configure(watchAccounts);
  assert.equal(f.canApprove(), false, "restoring the old connection must not restore a grant");
});

test("unknown or insufficient scopes, switched mailbox, stale preview and replay cannot grant", async (t) => {
  const f = await fixture(t);
  for (const value of [
    undefined,
    "*",
    [scope("readonly")],
    [scope("send")],
    [scope("modify") + ".other"],
  ]) {
    f.state.scopes = value;
    await assert.rejects(f.prepare(), { code: "WATCH_SOURCE_DENIED" });
    assert.equal(f.canApprove(), false);
  }
  f.state.scopes = scope("modify");
  const preview = await f.prepare();
  f.state.email = "switched@example.test";
  await assert.rejects(f.confirm(preview), { code: "WATCH_ACCESS_DENIED" });
  f.state.email = email;
  await assert.rejects(f.confirm(preview), { code: "WATCH_ACCESS_DENIED" });
  const expired = await f.prepare();
  f.state.now += 91_000;
  await assert.rejects(f.confirm(expired), { code: "WATCH_ACCESS_DENIED" });
  assert.equal(f.canApprove(), false);
  const valid = await f.prepare();
  await assert.rejects(f.confirm({ ...valid, operationId: randomUUID() }), {
    code: "WATCH_ACCESS_DENIED",
  });
  await f.confirm(valid);
  await assert.rejects(f.confirm(valid), { code: "WATCH_ACCESS_DENIED" });
  assert.equal(f.canApprove(), true);
  const before = f.state.reads;
  await f.change();
  assert.equal(f.state.reads, before, "revoke is available without contacting the mailbox");
  assert.equal(f.canApprove(), false);
});

test("one-time host keys are bound to the exact operation, agent, intent, connection and revision", () => {
  const params = { ...request, account, revision: "a".repeat(64), enable: true };
  const method = "followUp.setGrant";
  const key = approvalKey(params, method);
  assert.notEqual(key, approvalKey(params, "followUp.prepareGrant"));
  for (const altered of [
    { account: "other" },
    { enable: false },
    { operationId: randomUUID() },
    { agentId: "another" },
    { revision: "b".repeat(64) },
  ])
    assert.notEqual(key, approvalKey({ ...params, ...altered }, method));
  for (const invalid of [{ email }, { sid: "secret" }, { enable: "yes" }, { account: "work\n" }])
    assert.throws(() => validateParams(method, { ...params, ...invalid }), {
      code: "WATCH_INVALID",
    });
  const row = { account, revision: params.revision, email, expiresAt: Date.now() + 1000 };
  for (const accounts of [
    [row, row],
    [{ ...row, email: "a\nb" }],
    [{ ...row, credential: "secret" }],
  ])
    assert.throws(() => validateResult(method, { accounts, canGrant: true }, params), {
      code: "WATCH_UNAVAILABLE",
    });
});
