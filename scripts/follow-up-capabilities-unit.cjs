"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createConfigStore, normalizeConfig } = require("../app/core/config-store");
const { FollowUpService } = require("../app/agent-service/follow-up-service");
const protocol = require("../app/agent-service/follow-up-protocol");

test("operator rollout survives ordinary saves and cannot enable outbound mail", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sg-follow-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = createConfigStore(path.join(root, "config.json"));
  assert.equal(config.read().followUpStage, undefined);
  for (const stage of ["A", "B", "off"]) {
    config.write({ followUpStage: stage });
    config.write({ theme: "dark" });
    assert.equal(config.read().followUpStage, stage);
  }
  for (const value of [null, "C", 1, true, { stage: "B" }])
    assert.equal(normalizeConfig({ followUpStage: value }).followUpStage, "off");
});

test("capability negotiation is local to an enabled profile, account, source, model route and current grant", async () => {
  const actor = { agentId: "a", id: "profile", enabled: true };
  const binding = { scope: "s".repeat(64) };
  let grant = true;
  const host = {
    running: true,
    store: { hasFollowUps: true, followUps: {} },
    products: { listAgentProfilesReadOnly: () => [actor] },
    composio: {
      followUpBinding: (profileId, alias) =>
        profileId === actor.id && alias === "mail" ? binding : null,
    },
    connectors: {
      nativeGmailRoute: (watch) =>
        watch.definition.source.account === "native" ? { binding } : null,
    },
    generateReview() {
      throw Error("no model calls in negotiation");
    },
    resolveReview: (profileId) => profileId === actor.id && { fingerprint: "route" },
  };
  const sender = {
    canApprove: (input) => grant && input.binding === binding && input.account === "mail",
    capability() {
      assert.fail("negotiation must not read a specific message");
    },
    prepare() {
      assert.fail("negotiation must not prepare a send");
    },
  };
  const get = async (stage, input) => {
    const service = new FollowUpService({ host, stage, draftCrypto: {}, sender });
    const params = { agentId: "a", ...input };
    const method = "followUp.capabilities";
    return protocol.validateResult(method, await service.handle(method, params), params);
  };
  const disabled = protocol.disabledCapabilities();
  assert.deepEqual(await get(null, {}), disabled);
  assert.deepEqual(await get("C", { account: "unknown" }), disabled);
  assert.deepEqual(await get("C", { agentId: "other", account: "mail" }), disabled);
  assert.deepEqual(await get("C", { source: "native_gmail", account: "mail" }), disabled);
  assert.deepEqual(await get("B", {}), {
    ...disabled,
    supported: true,
    sources: ["product_offer", "github_pr", "workspace_file"],
  });
  assert.deepEqual(await get("A", { account: "native", source: "native_gmail" }), {
    ...disabled,
    supported: true,
    deadline: true,
    sources: ["native_gmail"],
  });
  assert.deepEqual(await get("B", { account: "native", source: "native_gmail" }), {
    ...disabled,
    supported: true,
    deadline: true,
    sources: ["native_gmail"],
    analyze: true,
    draft: true,
  });
  const basic = { ...disabled, supported: true, sources: ["composio"], deadline: true };
  assert.deepEqual(await get("A", { account: "mail" }), basic);
  assert.deepEqual(await get("B", { account: "mail" }), { ...basic, draft: true, analyze: true });
  assert.deepEqual(await get("C", { account: "mail" }), {
    ...basic,
    draft: true,
    analyze: true,
    approve: true,
  });
  grant = false;
  assert.deepEqual(await get("C", { account: "mail" }), { ...basic, draft: true, analyze: true });
  host.resolveReview = () => {
    throw Error("no model route");
  };
  assert.deepEqual(await get("C", { account: "mail" }), basic);
  assert.deepEqual(await get("B", {}), disabled);
  actor.enabled = false;
  assert.deepEqual(await get("C", { account: "mail" }), disabled);
});
