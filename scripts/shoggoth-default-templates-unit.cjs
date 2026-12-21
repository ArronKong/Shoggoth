"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");
const { BUILTIN_CLI_AGENT_PROFILES } = require("../app/agent-service/builtin-cli-profiles");
const { defaultAgentProfile } = require("../app/agent-service/product-store");
const { isRuntimeAvailable } = require("../app/runtime-availability");
const {
  DEFAULT_TEMPLATE_VERSION,
  DEFAULT_DOCUMENTS,
  V3_DEFAULT_AGENTS,
  VIEW_HEADERS,
  EMPTY_VIEW_MESSAGES,
  createDefaultDocuments,
} = require("../app/agent-service/agent-definition-defaults");
const { DEFAULT_TOOL_REGISTRY } = require("../app/agent-service/mcp-product-tool-controller");
const NATIVE_PROFILES = [defaultAgentProfile(500), ...BUILTIN_CLI_AGENT_PROFILES];
const {
  createLegacyV4Identity,
  createLegacyV6Identity,
  matchesCreationSoul,
  LEGACY_TEMPLATE_HASHES,
} = require("../app/agent-service/agent-definition-legacy-defaults");

const {
  HeartbeatDocumentStore,
  parseHeartbeat,
} = require("../app/agent-service/heartbeat-document");
const localized = require("../app/agent-service/data/agent-document-templates.json");
const v7Heartbeat = require("../app/agent-service/data/heartbeat-v7.json");
const { HEARTBEAT: v6Heartbeat, ...v6 } = require("./fixtures/shoggoth-defaults-v6.json");
const fs = require("node:fs"),
  path = require("node:path");

function fixture(t) {
  const value = contextFixture();
  t.after(() => value.cleanup());
  return value;
}
function v3Default(f, id) {
  return f.definitions._commit({
    profileId: id,
    expectedRevision: 0,
    documents: { ...createDefaultDocuments("Current"), AGENTS: V3_DEFAULT_AGENTS },
    actor: "bootstrap",
    reason: "default-profile:v3",
    createdAt: 500,
  });
}
function update(f, id, documents, actor = "user") {
  return f.definitions.update({
    profileId: id,
    expectedRevision: f.definitions.get(id).manifest.revision,
    actor,
    documents,
  });
}

function seedV6(f, profileId, name, changes) {
  return f.definitions._commit({
    profileId,
    expectedRevision: 0,
    actor: "bootstrap",
    reason: "default-profile:v6",
    documents: {
      ...v6,
      IDENTITY: createLegacyV6Identity(name),
      USER: "preserved view",
      ...changes,
    },
  });
}
function installation(f, locale) {
  const heartbeat = new HeartbeatDocumentStore({
    paths: f.paths,
    productStore: { getAgentProfile: () => ({}) },
  });
  return {
    selectLocale: () => locale,
    installHeartbeat: (id, lang) => heartbeat.installDefault(id, lang),
  };
}

test("upgrading v6 to v8 resets heartbeat independently of other document edits and pins the locale", (t) => {
  const f = fixture(t);
  const select = installation(f, "zh-CN");
  const never = {
    selectLocale: () => assert.fail("reselected language"),
    installHeartbeat: () => assert.fail("reinstalled heartbeat"),
  };
  for (const mode of [
    "stock",
    "edited",
    "external",
    "initial",
    "empty",
    "undo",
    "import",
    "restore",
  ]) {
    const input = { profileId: "old-" + mode, profileName: "My $& " + mode };
    const id = input.profileId;
    const dir = path.join(f.paths.agentsDir, id);
    const old = seedV6(
      f,
      id,
      input.profileName,
      mode === "initial" ? { SOUL: "Requested at creation" } : {},
    );
    if (mode === "edited" || mode === "undo") update(f, id, { SOUL: v6.SOUL + " " });
    if (mode === "undo") update(f, id, { SOUL: v6.SOUL });
    if (mode === "empty") update(f, id, { SOUL: "" });
    if (mode === "external")
      fs.writeFileSync(path.join(dir, "SOUL.md"), "\ufeff" + v6.SOUL.replaceAll("\n", "\r\n"));
    if (mode === "import" || mode === "restore") update(f, id, old.documents, mode);
    const previousSoul = fs.readFileSync(path.join(dir, "SOUL.md"), "utf8");
    const task =
      mode === "empty"
        ? ""
        : mode === "edited"
          ? v6Heartbeat + "Watch the release page.\n"
          : v6Heartbeat;
    const heartbeatFile = path.join(dir, "HEARTBEAT.md");
    fs.writeFileSync(heartbeatFile, task, { mode: 0o600 });
    const heartbeat = localized.HEARTBEAT["zh-CN"].join("\n");
    assert.equal(f.definitions.installProfile(input, select), "zh-CN");
    const next = f.definitions.get(id);
    assert.equal(
      next.documents.SOUL,
      mode === "stock" ? localized.SOUL["zh-CN"].join("\n") : previousSoul,
    );
    assert.equal(next.documents.USER, old.documents.USER);
    const retained = mode === "import" || mode === "restore";
    assert.equal(next.documents.AGENTS, retained ? v6.AGENTS : DEFAULT_DOCUMENTS.AGENTS);
    assert.equal(
      next.documents.IDENTITY,
      retained ? old.documents.IDENTITY : createDefaultDocuments(input.profileName).IDENTITY,
    );
    assert.equal(fs.readFileSync(heartbeatFile, "utf8"), heartbeat);
    assert.equal(parseHeartbeat(heartbeat).empty, true);
    assert.equal(parseHeartbeat(heartbeat).inspiration, false);
    assert.deepEqual(f.definitions.readRevision(id, 1).documents, old.documents);
    f.definitions.close();
    f.definitions.open();
    assert.equal(f.definitions.installProfile(input, never), "zh-CN");
    assert.deepEqual(f.definitions.get(id), next);
    assert.equal(fs.readFileSync(heartbeatFile, "utf8"), heartbeat);
  }
});

test("v7 to v8 replaces every heartbeat once, preserves the locale and leaves other documents alone", (t) => {
  const f = fixture(t);
  for (const locale of ["zh-CN", "en"]) {
    for (const mode of ["stock", "edited", "empty", "missing"]) {
      const id = "v7-" + locale + "-" + mode,
        input = { profileId: id, profileName: "Reader" };
      const dir = path.join(f.paths.agentsDir, id),
        marker = path.join(dir, "definition", "templates.json");
      const file = path.join(dir, "HEARTBEAT.md"),
        daily = path.join(dir, "DAILY_REVIEW.md");
      const before = f.definitions.ensureProfile({
        ...input,
        locale,
        initialSoul: "Keep my style.",
      });
      const receipt = JSON.stringify({ version: 7, locale });
      fs.writeFileSync(marker, receipt, { mode: 0o600 });
      fs.writeFileSync(daily, "My daily review", { mode: 0o600 });
      if (mode !== "missing")
        fs.writeFileSync(
          file,
          mode === "stock"
            ? v7Heartbeat[locale].join("\n")
            : mode === "edited"
              ? "Check my custom task."
              : "",
          { mode: 0o600 },
        );
      const options = installation(f, locale === "en" ? "zh-CN" : "en");
      assert.equal(f.definitions.installProfile(input, options), locale);
      assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), { version: 8, locale });
      assert.equal(fs.readFileSync(file, "utf8"), localized.HEARTBEAT[locale].join("\n"));
      assert.equal(fs.readFileSync(daily, "utf8"), "My daily review");
      assert.deepEqual(f.definitions.get(id), before);
      // Simulate interruption after replacing the v7 marker, before backup cleanup.
      const backup = marker + ".backup-123-0123456789abcdef";
      fs.writeFileSync(backup, receipt, { mode: 0o600 });
      fs.writeFileSync(file, "My new rule");
      f.definitions.close();
      f.definitions.open();
      f.definitions.installProfile(input, options);
      assert.equal(fs.existsSync(backup), false);
      assert.equal(fs.readFileSync(file, "utf8"), "My new rule");
    }
  }
});

test("v8 retries a pending v6 creation without changing completed custom identity or SOUL", (t) => {
  const f = fixture(t),
    name = "Test\nAgent";
  const initial = { profileName: name, initialIdentity: "My role", initialSoul: "My style" };
  for (const complete of [true, false]) {
    const id = "v6-resume-" + complete;
    const old = seedV6(
      f,
      id,
      name,
      complete
        ? {
            IDENTITY:
              createLegacyV6Identity(name) +
              "\n## User-provided identity and responsibilities\n\nMy role\n",
            SOUL: initial.initialSoul,
          }
        : {},
    );
    f.definitions.installProfile({ profileId: id, profileName: name }, installation(f, "zh-CN"));
    const recovered = f.definitions.ensureProfile({ profileId: id, ...initial, locale: "zh-CN" });
    assert.equal(recovered.documents.SOUL, initial.initialSoul);
    assert.equal(
      recovered.documents.IDENTITY,
      complete
        ? old.documents.IDENTITY
        : createDefaultDocuments(name).IDENTITY +
            "\n## User-provided identity and responsibilities\n\nMy role\n",
    );
    assert.deepEqual(f.definitions.ensureProfile({ profileId: id, ...initial }), recovered);
  }
});

test("interrupted document install keeps its locale and recovers linked files before completing", (t) => {
  const f = fixture(t),
    id = "retry-setup",
    input = { profileId: id, profileName: "Reader" };
  const dir = path.join(f.paths.agentsDir, id),
    heartbeat = path.join(dir, "HEARTBEAT.md");
  const first = installation(f, "zh-CN");
  assert.throws(
    () =>
      f.definitions.installProfile(input, {
        ...first,
        installHeartbeat: () => {
          throw new Error("power loss");
        },
      }),
    /power loss/,
  );
  const marker = path.join(dir, "definition", "templates.json");
  fs.linkSync(marker, marker + ".backup-123-0123456789abcdef");
  fs.writeFileSync(marker + ".tmp", "interrupted", { mode: 0o600 });
  const staged = path.join(dir, "definition", "initial-heartbeat");
  fs.writeFileSync(staged, v7Heartbeat["zh-CN"].join("\n"), { mode: 0o600 });
  fs.linkSync(staged, heartbeat);
  f.definitions.close();
  f.definitions.open();
  assert.equal(f.definitions.installProfile(input, installation(f, "en")), "zh-CN");
  assert.equal(fs.statSync(heartbeat).nlink, 1);
  assert.equal(fs.readFileSync(heartbeat, "utf8"), localized.HEARTBEAT["zh-CN"].join("\n"));
  assert.equal(fs.existsSync(staged), false);
  assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).version, DEFAULT_TEMPLATE_VERSION);
  assert.equal(f.definitions.get(id).manifest.revision, 1);
});

test("English defaults keep completed v4 identities and recover only untouched bootstrap documents", (t) => {
  const f = fixture(t),
    name = "Reader",
    initialIdentity = "用户明确指定的身份，保持原文。";
  const legacy = createLegacyV4Identity(name);
  for (const complete of [false, true]) {
    const id = `v4-create-${complete}`;
    const old = f.definitions._commit({
      profileId: id,
      expectedRevision: 0,
      actor: "bootstrap",
      reason: "default-profile:v4",
      documents: {
        ...createDefaultDocuments(name),
        IDENTITY: legacy + (complete ? `\n## 用户指定的身份与职责\n\n${initialIdentity}\n` : ""),
        AGENTS: "用户已保存的旧工作约定。",
      },
    });
    const current = f.definitions.ensureProfile({
      profileId: id,
      profileName: name,
      initialIdentity,
    });
    assert.equal(current.documents.AGENTS, old.documents.AGENTS);
    assert.equal(current.documents.IDENTITY.includes(initialIdentity), true);
    if (complete)
      assert.deepEqual(
        current,
        old,
        "an already-completed v4 operation replays without rewriting its saved identity",
      );
    else {
      assert.equal(current.manifest.revision, old.manifest.revision + 1);
      assert.match(current.documents.IDENTITY, /## User-provided identity and responsibilities/u);
      assert.equal(
        f.definitions.readRevision(id, old.manifest.revision).documents.IDENTITY,
        legacy,
      );
    }
    assert.deepEqual(
      f.definitions.ensureProfile({ profileId: id, profileName: name, initialIdentity }),
      current,
    );
  }
  const id = "v4-user-edited";
  f.definitions._commit({
    profileId: id,
    expectedRevision: 0,
    actor: "bootstrap",
    reason: "default-profile:v4",
    documents: { ...createDefaultDocuments(name), IDENTITY: legacy },
  });
  update(f, id, { IDENTITY: legacy + "\n用户编辑。" });
  update(f, id, { IDENTITY: legacy });
  assert.throws(
    () => f.definitions.ensureProfile({ profileId: id, profileName: name, initialIdentity }),
    { code: "DEFINITION_REVISION_CONFLICT" },
  );
});

test("untouched v3 AGENTS upgrades once while preserving its saved revision", (t) => {
  const f = fixture(t);
  const id = "v3-memory-default";
  const old = v3Default(f, id);
  assert.match(old.documents.AGENTS, /尚未实现的后台整理/u);
  const upgraded = f.definitions.ensureProfile({ profileId: id, profileName: "Current" });
  assert.equal(upgraded.manifest.revision, old.manifest.revision + 1);
  assert.equal(upgraded.manifest.reason, `default-template:v${DEFAULT_TEMPLATE_VERSION}`);
  assert.equal(upgraded.documents.AGENTS, DEFAULT_DOCUMENTS.AGENTS);
  assert.deepEqual(f.definitions.readRevision(id, old.manifest.revision).documents, old.documents);
  assert.deepEqual(
    f.definitions.ensureProfile({ profileId: id, profileName: "Current" }),
    upgraded,
  );
});

test("edited, imported or restored v3 AGENTS keeps the user's exact text", (t) => {
  const f = fixture(t);
  for (const id of ["v3-user-edit", "v3-edited-back", "v3-empty", "v3-imported", "v3-restored"]) {
    v3Default(f, id);
    if (id === "v3-user-edit") update(f, id, { AGENTS: "# AGENTS.md\n\n用户自定义记忆规则。\n" });
    if (id === "v3-edited-back") {
      update(f, id, { AGENTS: "# AGENTS.md\n\n临时自定义规则。\n" });
      update(f, id, { AGENTS: V3_DEFAULT_AGENTS });
    }
    if (id === "v3-empty") update(f, id, { AGENTS: "" });
    if (id === "v3-imported") update(f, id, { AGENTS: V3_DEFAULT_AGENTS }, "import");
    if (id === "v3-restored") update(f, id, { AGENTS: V3_DEFAULT_AGENTS }, "restore");
    const current = f.definitions.get(id);
    assert.deepEqual(
      f.definitions.ensureProfile({ profileId: id, profileName: "Current" }),
      current,
    );
  }
});

test("generated MEMORY view distinguishes immediate saves from review candidates", (t) => {
  const f = fixture(t);
  f.memoryEngine.rebuildViews("profile-1");
  const view = f.definitions.readGeneratedView("profile-1", "MEMORY").content;
  assert.match(view, /successful foreground memory_save takes effect immediately/u);
  assert.match(
    view,
    /Background candidates enter this file only after the user reviews and accepts them/u,
  );
  assert.doesNotMatch(view, /没有待确认队列/u);
});

test("all native identities use their Profile name and inject complete defaults", (t) => {
  const f = fixture(t);
  assert.deepEqual(
    NATIVE_PROFILES.filter((profile) => isRuntimeAvailable(profile.runtime)).map(
      ({ name }) => name,
    ),
    ["Shoggoth", "Codex", "Grok", "Antigravity", "Pi", "OpenCode", "DeepSeek"],
  );
  for (const profile of NATIVE_PROFILES) {
    const value = f.definitions.ensureProfile({ profileId: profile.id, profileName: profile.name });
    assert.equal(value.manifest.revision, 1);
    assert.equal(value.manifest.reason, `default-profile:v${DEFAULT_TEMPLATE_VERSION}`);
    assert.deepEqual(
      [...value.documents.IDENTITY.matchAll(/^- Name: (.+)$/gmu)].map((m) => m[1]),
      [profile.name],
    );
    assert.doesNotMatch(value.documents.IDENTITY, /You are the Shoggoth agent/u);
    f.memoryStore.ensureProfile(profile.id);
    f.memoryEngine.rebuildViews(profile.id);
    assert.equal(
      f.memoryStore.getRevision(profile.id),
      0,
      "template prose must not become user memory",
    );
    assert.equal(
      f.definitions.get(profile.id).manifest.revision,
      1,
      "empty USER projection equals bootstrap USER",
    );
    const snapshot = f.compiler.compile({
      profile: { ...f.profile, ...profile },
      run: { ...f.run, profileId: profile.id },
      transcriptSessionId: f.transcriptSessionId,
      query: "你好",
    });
    assert.deepEqual(snapshot.report.truncatedBlocks, []);
    for (const kind of ["IDENTITY", "SOUL", "AGENTS"]) {
      assert.ok(snapshot.developerInstructions.includes(value.documents[kind]));
    }
    assert.equal(
      snapshot.blocks.some((block) => block.id === "user"),
      false,
    );
    assert.equal(
      snapshot.blocks.some((block) => block.id === "memory"),
      false,
    );
    const identity = JSON.parse(
      snapshot.developerInstructions.match(/^Active Agent Profile identity .*?: (.+)$/mu)[1],
    );
    assert.deepEqual(identity, {
      name: profile.name,
      backendId: profile.backendId,
      runtime: profile.runtime,
    });
    assert.equal(
      snapshot.developerInstructions.includes("unnamespaced Codex request_user_input"),
      profile.runtime === "codex",
      "Codex-only tool guidance must not leak into other runtimes",
    );
    assert.doesNotMatch(snapshot.developerInstructions, /You are the Shoggoth App's native Agent/u);
  }
});

test("builtin DeepSeek identity follows the renamed default Profile without changing other documents", (t) => {
  const f = fixture(t);
  const spec = BUILTIN_CLI_AGENT_PROFILES.find((profile) => profile.runtime === "deepseek-harness");
  const original = f.definitions.ensureProfile({
    profileId: spec.id,
    profileName: "DeepSeek Harness",
  });
  const edited = f.definitions.update({
    profileId: spec.id,
    expectedRevision: original.manifest.revision,
    documents: { SOUL: "自定义相处方式" },
    actor: "user",
  });
  const migrated = f.definitions.ensureProfile({ profileId: spec.id, profileName: spec.name });
  assert.equal(migrated.manifest.revision, edited.manifest.revision + 1);
  assert.equal(migrated.manifest.reason, "builtin-deepseek-name");
  assert.match(migrated.documents.IDENTITY, /^- Name: DeepSeek$/mu);
  assert.equal(migrated.documents.SOUL, "自定义相处方式");
  assert.equal(
    f.definitions.readRevision(spec.id, original.manifest.revision).documents.IDENTITY,
    original.documents.IDENTITY,
  );
  assert.deepEqual(
    f.definitions.ensureProfile({ profileId: spec.id, profileName: spec.name }),
    migrated,
  );
});

test("older untouched DeepSeek identity keeps its original body when renamed", (t) => {
  const f = fixture(t);
  const spec = BUILTIN_CLI_AGENT_PROFILES.find((profile) => profile.runtime === "deepseek-harness");
  const documents = createDefaultDocuments("DeepSeek Harness");
  documents.IDENTITY += "\n旧版默认说明。\n";
  const original = f.definitions._commit({
    profileId: spec.id,
    expectedRevision: 0,
    documents,
    actor: "bootstrap",
    reason: "old-default",
    createdAt: 500,
  });
  const migrated = f.definitions.ensureProfile({ profileId: spec.id, profileName: spec.name });
  assert.equal(
    migrated.documents.IDENTITY,
    original.documents.IDENTITY.replace("- Name: DeepSeek Harness", "- Name: DeepSeek"),
  );
  assert.equal(migrated.manifest.revision, original.manifest.revision + 1);
});

test("customized DeepSeek identity keeps the saved name on default Profile migration", (t) => {
  const f = fixture(t);
  const spec = BUILTIN_CLI_AGENT_PROFILES.find((profile) => profile.runtime === "deepseek-harness");
  const original = f.definitions.ensureProfile({
    profileId: spec.id,
    profileName: "DeepSeek Harness",
  });
  const customized = f.definitions.update({
    profileId: spec.id,
    expectedRevision: original.manifest.revision,
    documents: {
      IDENTITY: original.documents.IDENTITY.replace("- Name: DeepSeek Harness", "- Name: 我的助手"),
    },
    actor: "user",
  });
  assert.deepEqual(
    f.definitions.ensureProfile({ profileId: spec.id, profileName: spec.name }),
    customized,
  );
});

test("restored DeepSeek identity is not silently rewritten", (t) => {
  const f = fixture(t);
  const spec = BUILTIN_CLI_AGENT_PROFILES.find((profile) => profile.runtime === "deepseek-harness");
  const original = f.definitions.ensureProfile({
    profileId: spec.id,
    profileName: "DeepSeek Harness",
  });
  const customized = f.definitions.update({
    profileId: spec.id,
    expectedRevision: original.manifest.revision,
    documents: {
      IDENTITY: original.documents.IDENTITY.replace("- Name: DeepSeek Harness", "- Name: 我的助手"),
    },
    actor: "user",
  });
  const restored = f.definitions.restore({
    profileId: spec.id,
    expectedRevision: customized.manifest.revision,
    revision: original.manifest.revision,
  });
  assert.deepEqual(
    f.definitions.ensureProfile({ profileId: spec.id, profileName: spec.name }),
    restored,
  );
});

test("six backends keep customized names, definitions and user memories separate", (t) => {
  const f = fixture(t);
  const profiles = NATIVE_PROFILES.filter((profile) => isRuntimeAvailable(profile.runtime));
  for (const profile of profiles) {
    f.definitions.ensureProfile({ profileId: profile.id, profileName: profile.name });
    f.memoryStore.ensureProfile(profile.id);
    f.memoryEngine.propose({
      profileId: profile.id,
      scope: "user",
      type: "semantic",
      classification: "explicit",
      content: `用户希望 ${profile.name} 的回答使用专属称呼。`,
      sourceRefs: ["user-message"],
    });
    f.memoryEngine.propose({
      profileId: profile.id,
      scope: "agent",
      type: "semantic",
      classification: "explicit",
      content: `这是 ${profile.name} 的长期记忆标记。`,
      sourceRefs: ["user-message"],
    });
    update(f, profile.id, {
      SOUL: `${profile.name} 的专属相处方式。`,
      AGENTS: `${profile.name} 的专属工作规则。`,
    });
  }
  for (const profile of profiles) {
    const definition = f.definitions.get(profile.id);
    const memory = f.definitions.readGeneratedView(profile.id, "MEMORY").content;
    const snapshot = f.compiler.compile({
      profile: { ...f.profile, ...profile },
      run: { ...f.run, profileId: profile.id },
      transcriptSessionId: f.transcriptSessionId,
      query: "长期记忆",
    });
    for (const other of profiles) {
      const belongs = other.id === profile.id;
      assert.equal(
        definition.documents.USER.includes(`用户希望 ${other.name} 的回答使用专属称呼。`),
        belongs,
      );
      assert.equal(memory.includes(`这是 ${other.name} 的长期记忆标记。`), belongs);
      assert.equal(
        snapshot.dynamicContext.includes(`这是 ${other.name} 的长期记忆标记。`),
        belongs,
      );
      assert.equal(
        snapshot.developerInstructions.includes(`${other.name} 的专属相处方式。`),
        belongs,
      );
      assert.equal(
        snapshot.developerInstructions.includes(`${other.name} 的专属工作规则。`),
        belongs,
      );
    }
    assert.deepEqual(
      f.definitions.ensureProfile({ profileId: profile.id, profileName: profile.name }),
      definition,
    );
  }
  const named = { ...profiles[1], id: "custom-codex", name: "小码" };
  const definition = f.definitions.ensureProfile({ profileId: named.id, profileName: named.name });
  f.memoryStore.ensureProfile(named.id);
  assert.match(definition.documents.IDENTITY, /^- Name: 小码$/mu);
  const snapshot = f.compiler.compile({
    profile: { ...f.profile, ...named },
    run: { ...f.run, profileId: named.id },
    transcriptSessionId: f.transcriptSessionId,
    query: "你叫什么",
  });
  const identity = JSON.parse(
    snapshot.developerInstructions.match(/^Active Agent Profile identity .*?: (.+)$/mu)[1],
  );
  assert.deepEqual(identity, {
    name: named.name,
    backendId: named.backendId,
    runtime: named.runtime,
  });
});

test("v3 AGENTS upgrade preserves customized definitions and recorded profile facts", (t) => {
  const f = fixture(t);
  const id = "v3-custom";
  const old = v3Default(f, id);
  update(f, id, { SOUL: "用户定制的人设，请逐字保留。" });
  update(f, id, { USER: "# USER.md\n\n- 现有用户资料。\n" }, "memory-engine");
  const upgraded = f.definitions.ensureProfile({ profileId: id, profileName: "Current" });
  assert.equal(upgraded.manifest.revision, 4);
  assert.equal(upgraded.documents.SOUL, "用户定制的人设，请逐字保留。");
  assert.equal(upgraded.documents.USER, "# USER.md\n\n- 现有用户资料。\n");
  assert.equal(upgraded.documents.AGENTS, DEFAULT_DOCUMENTS.AGENTS);
  assert.deepEqual(f.definitions.readRevision(id, old.manifest.revision).documents, old.documents);
  assert.deepEqual(
    f.definitions.ensureProfile({ profileId: id, profileName: "Current" }),
    upgraded,
  );
});

for (const checkpoint of ["revision-ready", "revision-installed", "manifest-committed"]) {
  test(`v3 AGENTS upgrade recovers atomically after ${checkpoint}`, (t) => {
    const f = fixture(t);
    const id = `v3-crash-${checkpoint}`;
    const old = v3Default(f, id);
    f.definitions.faultInjector = (point) => {
      if (point === checkpoint) throw new Error("simulated crash");
    };
    assert.throws(
      () => f.definitions.ensureProfile({ profileId: id, profileName: "恢复后的名字" }),
      /simulated crash/u,
    );
    f.definitions.close();
    f.definitions.faultInjector = null;
    f.definitions.open();
    const recovered = f.definitions.ensureProfile({ profileId: id, profileName: "恢复后的名字" });
    assert.equal(recovered.manifest.revision, 2);
    assert.equal(recovered.manifest.reason, `default-template:v${DEFAULT_TEMPLATE_VERSION}`);
    assert.deepEqual(recovered.documents, { ...old.documents, AGENTS: DEFAULT_DOCUMENTS.AGENTS });
    assert.deepEqual(f.definitions.readRevision(id, 1).documents, old.documents);
    assert.deepEqual(
      f.definitions.ensureProfile({ profileId: id, profileName: "恢复后的名字" }),
      recovered,
    );
  });
}

test("generated USER/MEMORY distinguish empty state from real facts without rewriting memory records", (t) => {
  const f = fixture(t);
  assert.equal(
    f.definitions.get("profile-1").documents.USER,
    VIEW_HEADERS.USER + EMPTY_VIEW_MESSAGES.USER,
  );
  assert.equal(
    f.definitions.readGeneratedView("profile-1", "MEMORY").content,
    VIEW_HEADERS.MEMORY + EMPTY_VIEW_MESSAGES.MEMORY,
  );
  f.memoryEngine.propose({
    profileId: "profile-1",
    scope: "user",
    type: "semantic",
    classification: "explicit",
    content: "用户要求使用繁体中文。",
    sourceRefs: ["actual-user-message"],
  });
  assert.throws(
    () =>
      f.memoryEngine.propose({
        profileId: "profile-1",
        scope: "agent",
        type: "semantic",
        classification: "inferred",
        content: "用户可能喜欢某种设计风格。",
        sourceRefs: ["unconfirmed-inference"],
      }),
    (error) => error.code === "MEMORY_INVALID",
  );
  const records = f.memoryStore.exportProfile("profile-1");
  f.memoryEngine.rebuildViews("profile-1");
  assert.deepEqual(f.memoryStore.exportProfile("profile-1"), records);
  for (const content of [
    f.definitions.get("profile-1").documents.USER,
    f.definitions.readGeneratedView("profile-1", "MEMORY").content,
  ]) {
    assert.match(content, /用户要求使用繁体中文/u);
    assert.doesNotMatch(content, /尚未保存|用户可能喜欢/u);
  }
});

test("tool guide is generated from the live registry and template names cannot introduce extra fields", () => {
  const markdown = DEFAULT_TOOL_REGISTRY.toolsMarkdown();
  assert.ok(markdown.startsWith(VIEW_HEADERS.TOOLS));
  assert.ok(Buffer.byteLength(markdown) <= 32 * 1024);
  assert.deepEqual(
    [...markdown.matchAll(/^\| `([^`]+)` \|/gmu)].map((match) => match[1]),
    DEFAULT_TOOL_REGISTRY.mcpDefinitions().map((tool) => tool.name),
  );
  const referenced = [
    "memory_search",
    "memory_save",
    "memory_forget",
    "agent_definition_read",
    "agent_definition_update",
  ];
  for (const name of referenced) assert.ok(DEFAULT_TOOL_REGISTRY.get(name));
  const name = "用户名字\n- Name: injected\n# Injected header";
  const identity = createDefaultDocuments(name).IDENTITY;
  assert.equal([...identity.matchAll(/^- Name: /gmu)].length, 0);
  const encoded = identity.match(/^- Profile name \(JSON\): (.+)$/mu)[1];
  assert.equal(JSON.parse(encoded), name);
  assert.doesNotMatch(identity, /^# Injected header$/mu);
});

test("explicit SOUL choices stay protected even when identical to factory text", (t) => {
  const f = fixture(t),
    input = { profileName: "Reader", profileId: "selected-soul" };
  seedV6(f, input.profileId, input.profileName);
  const migrated = f.definitions.ensureProfile({
    ...input,
    locale: "zh-CN",
    hasInitialSoul: (id) => id === input.profileId,
  });
  assert.equal(migrated.documents.SOUL, v6.SOUL);
  assert.equal(migrated.documents.AGENTS, DEFAULT_DOCUMENTS.AGENTS);
  const created = { profileId: "new-choice", profileName: "My Agent" };
  f.definitions.ensureProfile({ ...created, initialSoul: v6.SOUL });
  assert.equal(f.definitions.ensureProfile(created).documents.SOUL, v6.SOUL);
  const original = f.definitions._loadState(input.profileId).provenance.templates;
  const previousSoul = {
    ...original,
    SOUL: { hash: LEGACY_TEMPLATE_HASHES.SOUL[1], unchanged: true },
  };
  assert.equal(matchesCreationSoul(previousSoul, "default-profile:v6"), false);
  assert.equal(matchesCreationSoul(previousSoul, "default-profile:v5"), true);
  assert.equal(
    matchesCreationSoul(
      { ...previousSoul, AGENTS: { hash: LEGACY_TEMPLATE_HASHES.AGENTS.at(-1), unchanged: false } },
      undefined,
    ),
    false,
    "v6 creation evidence still protects an older SOUL after the operation and early revisions expire",
  );
});

test("a verified v3 to v6 automatic change is distinct from a subsequent import", (t) => {
  const f = fixture(t);
  for (const imported of [false, true]) {
    const id = "from-v3-" + imported,
      old = v3Default(f, id);
    const saved = f.definitions._commit({
      profileId: id,
      expectedRevision: 1,
      documents: { AGENTS: v6.AGENTS },
      actor: "bootstrap",
      reason: "default-template:v6",
    });
    // Reproduce the v6 provenance writer which flagged its own upgrade.
    const state = f.definitions._loadState(id);
    state.provenance.templates.AGENTS = {
      hash: old.manifest.documents.AGENTS.contentHash,
      unchanged: false,
    };
    f.definitions._write(
      f.definitions._rootManifestPath(id),
      JSON.stringify(f.definitions._seal(state)),
    );
    if (imported) update(f, id, saved.documents, "import");
    const next = f.definitions.ensureProfile({ profileId: id, profileName: "Current" });
    assert.equal(next.documents.AGENTS, imported ? v6.AGENTS : DEFAULT_DOCUMENTS.AGENTS);
    assert.equal(f.definitions._loadState(id).provenance.templates.AGENTS.unchanged, !imported);
  }
});

test("a crash in the backup or rename step of a stock upgrade is recoverable", (t) => {
  const f = fixture(t),
    store = f.definitions;
  for (const mode of [
    "partial",
    "linked",
    "renamed",
    "rollback",
    "manifest",
    "receipt",
    "heartbeat",
    "heartbeat-v7",
    "unreadable",
  ]) {
    const id = "phase-" + mode,
      input = { profileId: id, profileName: "Agent" };
    const dir = path.join(f.paths.agentsDir, id),
      marker = path.join(dir, "definition", "templates.json");
    const soul = path.join(dir, "SOUL.md"),
      heartbeat = path.join(dir, "HEARTBEAT.md");
    const target =
      {
        manifest: store._rootManifestPath(id),
        receipt: marker,
        heartbeat,
        "heartbeat-v7": heartbeat,
      }[mode] || soul;
    const backup = target + ".backup-112-0123456789abcdef";
    const select = installation(f, "zh-CN");
    seedV6(f, id, input.profileName);
    if (mode === "unreadable") {
      fs.writeFileSync(heartbeat, v6Heartbeat, { mode: 0o200 });
    } else if (mode === "heartbeat" || mode === "heartbeat-v7") {
      fs.writeFileSync(backup, v6Heartbeat, { mode: 0o600 });
      const template = mode === "heartbeat-v7" ? v7Heartbeat : localized.HEARTBEAT;
      fs.writeFileSync(target, template["zh-CN"].join("\n"), { mode: 0o600 });
    } else if (mode === "receipt") {
      store.installProfile(input, select);
      fs.writeFileSync(backup, JSON.stringify({ version: 0, locale: "zh-CN" }), { mode: 0o600 });
    } else {
      const before = fs.readFileSync(target);
      const phase =
        { manifest: "manifest-committed", linked: "revision-ready", partial: "revision-ready" }[
          mode
        ] ?? "document-written:SOUL";
      store.faultInjector = (point) => {
        if (point === phase) throw new Error("power loss");
      };
      assert.throws(() => store.installProfile(input, select), /power loss/);
      store.faultInjector = null;
      if (mode === "partial") {
        fs.writeFileSync(
          target + ".tmp",
          Buffer.from(localized.SOUL["zh-CN"].join("\n")).subarray(0, 16),
          { mode: 0o600 },
        );
      } else if (mode === "rollback") {
        fs.renameSync(target, backup);
        fs.writeFileSync(target, before, { mode: 0o600 });
      } else if (mode === "linked") {
        fs.linkSync(target, backup);
        fs.writeFileSync(target + ".tmp", localized.SOUL["zh-CN"].join("\n"), { mode: 0o600 });
      } else fs.writeFileSync(backup, before, { mode: 0o600 });
    }
    store.close();
    store.open();
    store.installProfile(input, select);
    assert.equal(fs.existsSync(backup), false, mode);
    assert.equal(fs.existsSync(target + ".tmp"), false, mode);
    assert.equal(fs.readFileSync(soul, "utf8"), localized.SOUL["zh-CN"].join("\n"), mode);
    assert.equal(store.get(id).manifest.revision, 2);
    if (mode === "unreadable") fs.chmodSync(heartbeat, 0o600);
    assert.equal(
      fs.readFileSync(heartbeat, "utf8"),
      mode === "unreadable" ? v6Heartbeat : localized.HEARTBEAT["zh-CN"].join("\n"),
      mode,
    );
  }
});

test("an edit arriving between capture and rollback keeps its exact SOUL", (t) => {
  const f = fixture(t),
    store = f.definitions,
    id = "edit-at-rollback";
  seedV6(f, id, "Reader");
  const soul = path.join(f.paths.agentsDir, id, "SOUL.md");
  const changed = "My new style, saved during recovery.\n";
  store.faultInjector = (point) => {
    if (point === "document-written:SOUL") throw new Error("power loss");
  };
  assert.throws(
    () => store.installProfile({ profileId: id, profileName: "Reader" }, installation(f, "zh-CN")),
    /power loss/,
  );
  store.close();
  store.faultInjector = null;
  const capture = store._captureFiles.bind(store);
  store._captureFiles = (...args) => {
    const result = capture(...args);
    fs.writeFileSync(soul, changed);
    return result;
  };
  assert.throws(() => store.open(), { code: "PRIVATE_FILE_COMPARE_FAILED" });
  assert.equal(fs.readFileSync(soul, "utf8"), changed);
});
