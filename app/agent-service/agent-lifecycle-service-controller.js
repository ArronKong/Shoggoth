"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  createBuiltinCliAgentProfile,
  planBuiltinCliAgentProfiles,
} = require("./builtin-cli-profiles");
const { MAX_FRAME_BYTES } = require("./chat-service-protocol");
const {
  atomicWritePrivateFile,
  fsyncPrivateParent,
  preparePrivateParent,
  readPrivateFile,
} = require("./private-file");
const { DEFAULT_AGENT_PROFILE_ID, assertNoSensitiveFields } = require("./product-store");
const { SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { runtimeBinding } = require("./runtime-adapter");
const { ensurePrivateDirectoryTree, lstatIfExists, serviceError } = require("./security");
const {
  PUBLIC_MESSAGES,
  initialDefinitionPayload,
  mapAgentLifecycleError,
  validateAgentLifecycleParams,
  validateAgentLifecycleResult,
  validInitialModel,
} = require("./agent-lifecycle-service-protocol");

const MAX_OPERATION_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const CREATED_PROFILE_ID = /^[a-f0-9-]{36}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const INITIAL_DEFINITION_FILE = /^[a-f0-9-]{36}-[a-f0-9]{64}\.json(?:\.tmp)?$/u;
const NON_TERMINAL_RUN_STATUSES = new Set([
  "queued",
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const BACKEND_BINDINGS = Object.freeze({ shoggoth: Object.freeze({ runtime: "codex" }) });
// Built-in CLI Agents can be archived like user-created ones.
const PROTECTED_PROFILE_IDS = new Set([DEFAULT_AGENT_PROFILE_ID]);
const RETRYABLE_CODES = new Set([
  "AGENT_RETENTION_FAILED",
  "AGENT_INITIALIZATION_FAILED",
  "AGENT_RUNTIME_CLEANUP_FAILED",
  "AGENT_COMMIT_UNCERTAIN",
  "AGENT_CONNECTOR_REVOKE_FAILED",
  "AGENT_SERVICE_CLOSED",
]);

function lifecycleError(code, message = PUBLIC_MESSAGES[code]) {
  return serviceError(code, message || PUBLIC_MESSAGES.INTERNAL_ERROR);
}

function dataErrorCode(error) {
  try {
    const descriptor =
      error && (typeof error === "object" || typeof error === "function")
        ? Object.getOwnPropertyDescriptor(error, "code")
        : null;
    return descriptor && Object.hasOwn(descriptor, "value") && typeof descriptor.value === "string"
      ? descriptor.value
      : null;
  } catch {
    return null;
  }
}

function requireMethods(value, methods, label) {
  if (!value || methods.some((method) => typeof value[method] !== "function")) {
    throw lifecycleError("AGENT_SERVICE_CLOSED", `${label} dependency is invalid`);
  }
}

function stableUuid(namespace, value) {
  const bytes = crypto
    .createHash("sha256")
    .update(namespace, "utf8")
    .update("\0", "utf8")
    .update(value, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameSnapshot(left, right) {
  return stableJson(left) === stableJson(right);
}

function normalizedName(value) {
  const name = value.normalize("NFKC").trim();
  if (!name || Buffer.byteLength(name, "utf8") > 128) throw lifecycleError("INVALID_PARAMS");
  return name;
}

function nameKey(value) {
  return value.normalize("NFKC").trim().toLocaleLowerCase("und");
}

function normalizedWorkspace(value) {
  if (value === null) return null;
  if (!path.isAbsolute(value) || path.resolve(value) !== value)
    throw lifecycleError("INVALID_PARAMS");
  return value;
}

function createIdentity(params) {
  const binding = BACKEND_BINDINGS[params.backendId];
  if (!binding || !require("../runtime-availability").isRuntimeAvailable(binding.runtime)) {
    throw lifecycleError("AGENT_BACKEND_NOT_SUPPORTED");
  }
  const id = stableUuid("shoggoth-agent-profile-v2", params.operationId);
  const agentId = `shoggoth-agent-${id}`;
  return Object.freeze({
    id,
    agentId,
    runtime: binding.runtime,
    runtimeProfileId: `${agentId}-runtime-v1`,
  });
}

function canonicalParams(method, rawParams) {
  const params = validateAgentLifecycleParams(method, rawParams);
  if (method === "agent.lifecycle.list") return params;
  if (method === "agent.create") {
    return {
      ...params,
      name: normalizedName(params.name),
      defaultCwd: normalizedWorkspace(params.defaultCwd),
    };
  }
  if (method === "agent.update") {
    return {
      ...params,
      name: normalizedName(params.name),
      defaultCwd: normalizedWorkspace(params.defaultCwd),
    };
  }
  return params;
}

function operationIdentity(method, params) {
  const fingerprint = crypto
    .createHash("sha256")
    .update(stableJson({ method, ...params }), "utf8")
    .digest("hex");
  return {
    callId: stableUuid("shoggoth-agent-lifecycle-call-v1", params.operationId),
    fingerprint,
  };
}

function durableBinding(method, params) {
  if (method === "agent.create") {
    const identity = createIdentity(params);
    const binding = {
      method,
      operationId: params.operationId,
      targetProfileId: identity.id,
      backendId: params.backendId,
      name: params.name,
      defaultCwd: params.defaultCwd,
      expectedUpdatedAt: null,
      createdAt: params.createdAt,
      identity,
      ...(params.initialModel ? { initialModel: params.initialModel } : {}),
    };
    if (params.initialSoul !== undefined) {
      binding.initialDefinitionHash = crypto
        .createHash("sha256")
        .update(initialDefinitionPayload(params))
        .digest("hex");
    } else if (params.initialIdentity !== undefined) {
      binding.initialIdentity = params.initialIdentity;
    }
    return binding;
  }
  return {
    method,
    operationId: params.operationId,
    targetProfileId: params.profileId,
    backendId: null,
    name: method === "agent.update" ? params.name : null,
    defaultCwd: method === "agent.update" ? params.defaultCwd : null,
    expectedUpdatedAt: params.expectedUpdatedAt,
    createdAt: params.createdAt,
    identity: null,
  };
}

function validateDurableBinding(method, value) {
  const fields = [
    "method",
    "operationId",
    "targetProfileId",
    "backendId",
    "name",
    "defaultCwd",
    "expectedUpdatedAt",
    "createdAt",
    "identity",
  ];
  if (method === "agent.create" && value && Object.hasOwn(value, "initialIdentity"))
    fields.push("initialIdentity");
  if (method === "agent.create" && value && Object.hasOwn(value, "initialModel")) {
    if (!validInitialModel(value.initialModel)) throw lifecycleError("AGENT_COMMIT_UNCERTAIN");
    fields.push("initialModel");
  }
  if (method === "agent.create" && value && Object.hasOwn(value, "initialDefinitionHash")) {
    if (
      Object.hasOwn(value, "initialIdentity") ||
      typeof value.targetProfileId !== "string" ||
      !CREATED_PROFILE_ID.test(value.targetProfileId) ||
      typeof value.initialDefinitionHash !== "string" ||
      !SHA256.test(value.initialDefinitionHash)
    ) {
      throw lifecycleError("AGENT_COMMIT_UNCERTAIN");
    }
    fields.push("initialDefinitionHash");
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(value, field)) ||
    value.method !== method
  )
    throw lifecycleError("AGENT_COMMIT_UNCERTAIN");
  return structuredClone(value);
}

function createAgentLifecycleServiceController(options = {}) {
  requireMethods(
    options.productStore,
    [
      "listAgentProfiles",
      "getAgentProfile",
      "putAgentProfile",
      "listWorkRuns",
      "listMcpToolCalls",
      "lookupMcpToolCall",
      "beginMcpToolCall",
      "completeMcpToolCall",
    ],
    "ProductStore",
  );
  requireMethods(options.runtimeManager, ["stop"], "RuntimeManager");
  if (
    typeof options.initializeProfile !== "function" ||
    typeof options.activateProfile !== "function" ||
    (options.onProfileChanged !== undefined && typeof options.onProfileChanged !== "function") ||
    (options.revokeSharedProfileAccess !== undefined &&
      typeof options.revokeSharedProfileAccess !== "function") ||
    (options.hasPendingChatWork !== undefined &&
      typeof options.hasPendingChatWork !== "function") ||
    (options.hasActiveExternalRuns !== undefined &&
      typeof options.hasActiveExternalRuns !== "function")
  ) {
    throw lifecycleError("AGENT_SERVICE_CLOSED", "Profile lifecycle callbacks are invalid");
  }
  // Optional: { state, installedAccountIds(), beforeCreate(profile), afterEnsure({createdProfileIds, locale}) }.
  const builtinAgents = options.builtinAgents || null;
  const productStore = options.productStore;
  const definitionDirectory =
    options.paths && path.join(options.paths.stateDir, "agent-create-definitions");
  const privateFileOptions = { trustedRoot: options.paths?.trustedRoot };
  const now = options.now || Date.now;
  let state = "closed";
  let generation = 0;
  let tail = Promise.resolve();
  let poisonError = null;
  const inFlight = new Map();

  function assertOpen(expectedGeneration = generation) {
    if (poisonError) throw poisonError;
    if (state !== "open" || expectedGeneration !== generation) {
      throw lifecycleError("AGENT_SERVICE_CLOSED");
    }
  }

  function poison(error) {
    if (!poisonError) {
      poisonError = lifecycleError("AGENT_COMMIT_UNCERTAIN");
      poisonError.cause = error;
    }
    return poisonError;
  }

  function assertTimestamp(createdAt) {
    const timestamp = now();
    if (
      !Number.isSafeInteger(timestamp) ||
      timestamp < 0 ||
      createdAt < timestamp - MAX_OPERATION_AGE_MS ||
      createdAt > timestamp + MAX_FUTURE_SKEW_MS
    ) {
      throw lifecycleError("AGENT_OPERATION_EXPIRED");
    }
  }

  function assertNameAvailable(name, exceptProfileId) {
    const key = nameKey(name);
    if (
      productStore
        .listAgentProfiles()
        .some((profile) => profile.id !== exceptProfileId && nameKey(profile.name) === key)
    ) {
      throw lifecycleError("AGENT_NAME_CONFLICT");
    }
  }

  function loadProfile(profileId) {
    const profile = productStore.getAgentProfile(profileId);
    if (!profile) throw lifecycleError("AGENT_NOT_FOUND");
    if (!BACKEND_BINDINGS[profile.backendId]) throw lifecycleError("AGENT_BACKEND_NOT_SUPPORTED");
    try {
      runtimeBinding({
        runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
      });
    } catch {
      throw lifecycleError("AGENT_PROFILE_CONFLICT");
    }
    return profile;
  }

  function assertCas(profile, expectedUpdatedAt) {
    if (profile.updatedAt !== expectedUpdatedAt) throw lifecycleError("AGENT_PROFILE_CONFLICT");
  }

  function assertNoOtherPending(profileId, callId) {
    const conflict = productStore
      .listMcpToolCalls()
      .find(
        (call) =>
          call.status === "pending" &&
          typeof call.name === "string" &&
          call.name.startsWith("agent.") &&
          call.callId !== callId &&
          call.binding?.targetProfileId === profileId,
      );
    if (conflict) throw lifecycleError("AGENT_OPERATION_BUSY");
  }

  function putProfile(input, options) {
    try {
      return productStore.putAgentProfile(input, options);
    } catch (error) {
      const code = dataErrorCode(error);
      if (code === "STORE_COMMIT_UNCERTAIN" || code?.endsWith("COMMIT_UNCERTAIN"))
        throw poison(error);
      if (code === "AGENT_PROFILE_IDENTITY_CONFLICT")
        throw lifecycleError("AGENT_PROFILE_CONFLICT");
      throw error;
    }
  }

  function revokeSharedProfileAccess(profileId) {
    if (!options.revokeSharedProfileAccess) return;
    try {
      const result = options.revokeSharedProfileAccess(profileId);
      if (result && typeof result.then === "function") {
        throw new TypeError("shared account revocation must complete synchronously");
      }
    } catch {
      throw lifecycleError("AGENT_CONNECTOR_REVOKE_FAILED");
    }
  }

  function initialDefinitionPath(binding) {
    if (!definitionDirectory) throw lifecycleError("AGENT_SERVICE_CLOSED");
    return path.join(
      definitionDirectory,
      `${binding.targetProfileId}-${binding.initialDefinitionHash}.json`,
    );
  }

  function readInitialDefinition(binding) {
    if (binding.initialDefinitionHash === undefined)
      return { initialIdentity: binding.initialIdentity };
    try {
      const file = initialDefinitionPath(binding);
      preparePrivateParent(file, privateFileOptions.trustedRoot);
      const payload = readPrivateFile(file, { maxBytes: MAX_FRAME_BYTES });
      if (
        crypto.createHash("sha256").update(payload).digest("hex") !== binding.initialDefinitionHash
      ) {
        throw lifecycleError("AGENT_INITIALIZATION_FAILED");
      }
      return JSON.parse(payload.toString("utf8"));
    } catch {
      throw lifecycleError("AGENT_INITIALIZATION_FAILED");
    }
  }

  function stageInitialDefinition(binding, params) {
    if (binding.initialDefinitionHash === undefined) return;
    assertNoSensitiveFields(
      { initialIdentity: params.initialIdentity, initialSoul: params.initialSoul },
      "agent.create",
      new Set(),
      options.isSensitiveValue,
    );
    const file = initialDefinitionPath(binding);
    try {
      preparePrivateParent(file, privateFileOptions.trustedRoot);
      if (lstatIfExists(file)) readInitialDefinition(binding);
      else atomicWritePrivateFile(file, initialDefinitionPayload(params), privateFileOptions);
      fsyncPrivateParent(path.dirname(definitionDirectory));
    } catch {
      throw lifecycleError("AGENT_INITIALIZATION_FAILED");
    }
  }

  function discardInitialDefinition(binding) {
    if (binding?.initialDefinitionHash === undefined) return;
    try {
      const file = initialDefinitionPath(binding);
      preparePrivateParent(file, privateFileOptions.trustedRoot);
      fs.unlinkSync(file);
    } catch {
      /* The next Service start can remove an unreferenced payload. */
    }
  }

  function pruneInitialDefinitions(pending) {
    if (!definitionDirectory || !lstatIfExists(definitionDirectory)) return;
    const retained = new Set(
      pending
        .filter((call) => call.binding?.initialDefinitionHash)
        .map((call) => path.basename(initialDefinitionPath(call.binding))),
    );
    ensurePrivateDirectoryTree(definitionDirectory, privateFileOptions.trustedRoot);
    for (const entry of fs.readdirSync(definitionDirectory, { withFileTypes: true })) {
      if (entry.isFile() && INITIAL_DEFINITION_FILE.test(entry.name) && !retained.has(entry.name)) {
        fs.unlinkSync(path.join(definitionDirectory, entry.name));
      }
    }
  }

  async function initialize(profile, expectedGeneration, definitions = {}) {
    assertOpen(expectedGeneration);
    try {
      await options.initializeProfile(structuredClone(profile), definitions);
    } catch (error) {
      throw lifecycleError("AGENT_INITIALIZATION_FAILED", error?.message);
    }
    assertOpen(expectedGeneration);
  }

  async function activate(profile, expectedGeneration) {
    assertOpen(expectedGeneration);
    try {
      await options.activateProfile(structuredClone(profile));
    } catch (error) {
      throw lifecycleError("AGENT_INITIALIZATION_FAILED", error?.message);
    }
    assertOpen(expectedGeneration);
  }

  async function create(binding, expectedGeneration) {
    const { identity } = binding;
    const definitions = readInitialDefinition(binding);
    let profile = productStore.getAgentProfile(identity.id);
    if (!profile) {
      assertNameAvailable(binding.name);
      const model = binding.initialModel;
      const selected = model ? await options.resolveCreationModel(model) : null;
      assertOpen(expectedGeneration);
      const harness =
        !selected || selected.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID;
      profile = putProfile(
        {
          id: identity.id,
          backendId: binding.backendId,
          agentId: identity.agentId,
          name: binding.name,
          runtime: selected?.runtime ?? identity.runtime,
          runtimeProfileId: identity.runtimeProfileId,
          runtimeAccountId:
            selected?.runtimeAccountId ?? SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
          providerRef: selected?.providerRef ?? null,
          defaultModel: harness ? (model?.model ?? null) : null,
          defaultCwd: binding.defaultCwd,
          permissionPolicy: {
            approvalPolicy: "on-request",
            sandbox: "danger-full-access",
          },
          concurrency: { maxActive: null, maxWorkspaceWrites: null },
          isDefault: false,
          enabled: false,
          createdAt: binding.createdAt,
          updatedAt: binding.createdAt,
        },
        !harness ? { initialBindingModel: model.model } : undefined,
      );
    } else if (
      profile.backendId !== binding.backendId ||
      profile.agentId !== identity.agentId ||
      (binding.initialModel
        ? profile.runtimeAccountId !== binding.initialModel.runtimeAccountId
        : profile.runtime !== identity.runtime) ||
      profile.runtimeProfileId !== identity.runtimeProfileId ||
      profile.name !== binding.name ||
      profile.defaultCwd !== binding.defaultCwd ||
      profile.isDefault !== false
    ) {
      throw lifecycleError("AGENT_OPERATION_CONFLICT");
    }
    await initialize(profile, expectedGeneration, definitions);
    await activate(profile, expectedGeneration);
    profile = loadProfile(identity.id);
    if (!profile.enabled) profile = putProfile({ ...profile, enabled: true });
    return validateAgentLifecycleResult("agent.create", { profile });
  }

  async function update(binding) {
    const profile = loadProfile(binding.targetProfileId);
    if (
      profile.name === binding.name &&
      profile.defaultCwd === binding.defaultCwd &&
      profile.updatedAt !== binding.expectedUpdatedAt
    ) {
      return validateAgentLifecycleResult("agent.update", { profile });
    }
    assertCas(profile, binding.expectedUpdatedAt);
    if (profile.name !== binding.name) assertNameAvailable(binding.name, profile.id);
    const saved = putProfile({ ...profile, name: binding.name, defaultCwd: binding.defaultCwd });
    return validateAgentLifecycleResult("agent.update", { profile: saved });
  }

  async function archive(binding, expectedGeneration) {
    let profile = loadProfile(binding.targetProfileId);
    if (PROTECTED_PROFILE_IDS.has(profile.id) || profile.isDefault)
      throw lifecycleError("AGENT_PROTECTED");
    if (profile.enabled) {
      assertCas(profile, binding.expectedUpdatedAt);
      const pendingChat = options.hasPendingChatWork?.(profile.id);
      if (pendingChat === null) throw lifecycleError("AGENT_CHAT_STATE_UNAVAILABLE");
      if (
        pendingChat === true ||
        productStore
          .listWorkRuns({ profileId: profile.id })
          .some((run) => NON_TERMINAL_RUN_STATUSES.has(run.status)) ||
        options.hasActiveExternalRuns?.(profile.id) === true
      ) {
        throw lifecycleError("AGENT_ACTIVE_RUNS");
      }
      // Revoke shared account access before publishing disabled Product state.
      // A failed account transaction must not leave a frozen dispatch ticket
      // authorized while the UI reports this Profile as archived.
      revokeSharedProfileAccess(profile.id);
      // No await between the final run check and disabled commit. ProductStore
      // independently rejects new WorkRuns for disabled Profiles.
      profile = putProfile({ ...profile, enabled: false });
    } else {
      // Repair a disabled Profile left by an older interrupted archive.
      revokeSharedProfileAccess(profile.id);
    }
    options.archiveRetention?.recordArchive(profile);
    assertOpen(expectedGeneration);
    try {
      for (const view of require("./agent-runtime-profile-views").agentRuntimeProfileViews(
        productStore,
        profile.id,
      )) {
        await options.runtimeManager.stop(
          runtimeBinding({
            runtime: view.runtime,
            runtimeProfileId: view.runtimeProfileId,
            runtimeAccountId: view.runtimeAccountId,
          }),
        );
      }
    } catch (error) {
      throw lifecycleError("AGENT_RUNTIME_CLEANUP_FAILED", error?.message);
    }
    assertOpen(expectedGeneration);
    return validateAgentLifecycleResult("agent.archive", { profile });
  }

  async function restore(binding, expectedGeneration) {
    let profile = loadProfile(binding.targetProfileId);
    options.archiveRetention?.assertRestorable(profile.id);
    if (!require("../runtime-availability").isRuntimeAvailable(profile.runtime)) {
      throw lifecycleError("AGENT_BACKEND_NOT_SUPPORTED");
    }
    if (profile.enabled) {
      await activate(profile, expectedGeneration);
      options.archiveRetention?.cancel(profile.id);
      return validateAgentLifecycleResult("agent.restore", { profile });
    }
    assertCas(profile, binding.expectedUpdatedAt);
    // An interrupted archive may have disabled ProductStore before revoking
    // shared account authority. Never restore the Profile before fencing those Grants.
    revokeSharedProfileAccess(profile.id);
    await initialize(profile, expectedGeneration);
    await activate(profile, expectedGeneration);
    profile = loadProfile(profile.id);
    if (!profile.enabled) profile = putProfile({ ...profile, enabled: true });
    options.archiveRetention?.cancel(profile.id);
    return validateAgentLifecycleResult("agent.restore", { profile });
  }

  // Creates each connected, installed built-in CLI Agent once, through the same
  // initialization as agent.create, then lets the Service add default sessions
  // and first greetings.
  async function ensureBuiltins(params, expectedGeneration) {
    if (!builtinAgents) throw lifecycleError("AGENT_SERVICE_CLOSED");
    const { state } = builtinAgents;
    const installed = builtinAgents.installedAccountIds();
    let plan;
    try {
      plan = planBuiltinCliAgentProfiles(
        productStore,
        new Set(params.runtimeAccountIds.filter((id) => installed.has(id))),
        state,
      );
    } catch (error) {
      if (dataErrorCode(error) === "BUILTIN_AGENT_PROFILE_CONFLICT")
        throw lifecycleError("AGENT_PROFILE_CONFLICT");
      throw error;
    }
    const record = [...plan.record];
    const createdProfileIds = [];
    for (const spec of [...plan.pending, ...plan.build]) {
      let profile = productStore.getAgentProfile(spec.id);
      // A disabled Agent with a retention entry was deleted by the user.
      if (profile && (!options.archiveRetention || options.archiveRetention.has(profile.id))) {
        record.push(spec.id);
        continue;
      }
      if (!profile) {
        const time = now();
        profile = {
          ...createBuiltinCliAgentProfile(spec),
          enabled: false,
          createdAt: time,
          updatedAt: time,
        };
        builtinAgents.beforeCreate?.(profile);
        profile = putProfile(profile);
      }
      await initialize(profile, expectedGeneration);
      await activate(profile, expectedGeneration);
      profile = productStore.getAgentProfile(spec.id);
      if (!profile.enabled) profile = putProfile({ ...profile, enabled: true });
      state.markSeeded([spec.id]);
      createdProfileIds.push(profile.id);
      try {
        options.onProfileChanged?.({ profileId: profile.id, backendId: profile.backendId });
      } catch {}
    }
    state.markSeeded(record);
    assertOpen(expectedGeneration);
    const greetedProfileIds = await builtinAgents.afterEnsure({
      createdProfileIds,
      locale: params.locale,
    });
    return validateAgentLifecycleResult("agent.builtin.ensure", {
      createdProfileIds,
      greetedProfileIds,
    });
  }

  function replayOutcome(method, outcome) {
    if (
      outcome &&
      Object.getPrototypeOf(outcome) === Object.prototype &&
      Object.keys(outcome).length === 2 &&
      outcome.ok === true &&
      Object.hasOwn(outcome, "result")
    ) {
      return validateAgentLifecycleResult(method, outcome.result);
    }
    if (
      outcome &&
      Object.getPrototypeOf(outcome) === Object.prototype &&
      Object.keys(outcome).length === 2 &&
      outcome.ok === false &&
      Object.hasOwn(PUBLIC_MESSAGES, outcome.publicCode)
    ) {
      throw lifecycleError(outcome.publicCode);
    }
    throw poison(lifecycleError("AGENT_RESPONSE_INVALID"));
  }

  function route(method, binding, expectedGeneration) {
    if (method === "agent.create") return create(binding, expectedGeneration);
    if (method === "agent.update") return update(binding, expectedGeneration);
    if (method === "agent.archive") return archive(binding, expectedGeneration);
    if (method === "agent.restore") return restore(binding, expectedGeneration);
    throw lifecycleError("INVALID_PARAMS");
  }

  function complete(durable, outcome) {
    let completed;
    try {
      completed = productStore.completeMcpToolCall({ id: durable.id, outcome });
    } catch (error) {
      throw poison(error);
    }
    discardInitialDefinition(durable.binding);
    return completed;
  }

  function executeDurable(durable) {
    const active = inFlight.get(durable.callId);
    if (active) return active.then(structuredClone);
    const expectedGeneration = generation;
    let operation;
    operation = tail
      .then(async () => {
        assertOpen(expectedGeneration);
        let binding;
        try {
          binding = validateDurableBinding(durable.name, durable.binding);
        } catch (error) {
          throw poison(error);
        }
        assertNoOtherPending(binding.targetProfileId, durable.callId);
        try {
          const result = await route(durable.name, binding, expectedGeneration);
          const saved = complete(durable, { ok: true, result });
          return replayOutcome(durable.name, saved.result);
        } catch (error) {
          const code = dataErrorCode(error);
          if (poisonError || RETRYABLE_CODES.has(code) || code === "STORE_COMMIT_UNCERTAIN") {
            throw poisonError || error;
          }
          const mapped = mapAgentLifecycleError(error);
          const saved = complete(durable, { ok: false, publicCode: mapped.code });
          return replayOutcome(durable.name, saved.result);
        } finally {
          // Publish after the durable outcome, including a partially completed
          // archive. Observers cannot invalidate a committed lifecycle operation.
          try {
            const profile = productStore.getAgentProfile(binding.targetProfileId);
            if (profile)
              options.onProfileChanged?.({ profileId: profile.id, backendId: profile.backendId });
          } catch {}
        }
      })
      .finally(() => {
        inFlight.delete(durable.callId);
      });
    inFlight.set(durable.callId, operation);
    tail = operation.catch(() => {});
    return operation.then(structuredClone);
  }

  function lifecycleList(params) {
    assertOpen();
    const pending = new Map();
    for (const call of productStore.listMcpToolCalls()) {
      if (
        call.status !== "pending" ||
        typeof call.name !== "string" ||
        !call.name.startsWith("agent.") ||
        typeof call.binding?.targetProfileId !== "string"
      )
        continue;
      pending.set(call.binding.targetProfileId, call);
    }
    const agents = productStore
      .listAgentProfiles()
      .filter((profile) => profile.backendId === params.backendId)
      .map((profile) => {
        const call = pending.get(profile.id) || null;
        let lifecycleState = profile.enabled ? "active" : "archived";
        if (call?.name === "agent.create") lifecycleState = "provisioning";
        else if (call?.name === "agent.update") lifecycleState = "updating";
        else if (call?.name === "agent.restore") lifecycleState = "restoring";
        else if (call?.name === "agent.archive") {
          lifecycleState = profile.enabled ? "archiving" : "archive-repair";
        }
        return {
          profile,
          state: lifecycleState,
          pendingOperationId: call?.binding?.operationId || null,
        };
      });
    return validateAgentLifecycleResult("agent.lifecycle.list", { agents });
  }

  function prepareDurable(method, params) {
    assertTimestamp(params.createdAt);
    const identity = operationIdentity(method, params);
    const binding = durableBinding(method, params);
    if (method !== "agent.create") loadProfile(binding.targetProfileId);
    // Every lifecycle operation uses the same durable owner so operationId is
    // globally single-use across create/update/archive/restore.
    const ownerProfileId = DEFAULT_AGENT_PROFILE_ID;
    const lookup = {
      profileId: ownerProfileId,
      callId: identity.callId,
      name: method,
      fingerprint: identity.fingerprint,
    };
    let durable;
    try {
      durable = productStore.lookupMcpToolCall(lookup);
    } catch (error) {
      if (dataErrorCode(error) === "MCP_TOOL_CALL_CONFLICT") {
        throw lifecycleError("AGENT_OPERATION_CONFLICT");
      }
      throw error;
    }
    if (durable) return durable;
    assertNoOtherPending(binding.targetProfileId, identity.callId);
    // A durable create may be recovered without its caller. Save the bounded
    // payload before recording its digest in the lifecycle ledger.
    stageInitialDefinition(binding, params);
    try {
      return productStore.beginMcpToolCall({
        ...lookup,
        binding,
        createdAt: params.createdAt,
      });
    } catch (error) {
      const code = dataErrorCode(error);
      if (code === "STORE_COMMIT_UNCERTAIN" || code?.endsWith("COMMIT_UNCERTAIN"))
        throw poison(error);
      discardInitialDefinition(binding);
      if (code === "MCP_TOOL_CALL_CONFLICT") throw lifecycleError("AGENT_OPERATION_CONFLICT");
      throw error;
    }
  }

  const controller = {
    runMaintenance(action) {
      const expectedGeneration = generation;
      const operation = tail.then(() => {
        assertOpen(expectedGeneration);
        return action();
      });
      tail = operation.catch(() => {});
      return operation;
    },
    open() {
      if (state === "open") return controller;
      if (poisonError) throw poisonError;
      const pending = productStore
        .listMcpToolCalls()
        .filter(
          (call) =>
            call.status === "pending" &&
            typeof call.name === "string" &&
            call.name.startsWith("agent."),
        );
      try {
        pruneInitialDefinitions(pending);
      } catch {
        /* Only pending creates depend on their verified payload. */
      }
      generation += 1;
      state = "open";
      for (const durable of pending) void executeDurable(durable).catch(() => {});
      return controller;
    },

    close() {
      if (state === "closed") return tail;
      generation += 1;
      state = "closed";
      return tail;
    },

    handle(method, rawParams) {
      let params;
      try {
        params = canonicalParams(method, rawParams);
        assertOpen();
        if (method === "agent.lifecycle.list") return Promise.resolve(lifecycleList(params));
        if (method === "agent.builtin.ensure") {
          const expectedGeneration = generation;
          return controller.runMaintenance(() => ensureBuiltins(params, expectedGeneration));
        }
        const durable = prepareDurable(method, params);
        if (durable.status === "completed") {
          return Promise.resolve(structuredClone(replayOutcome(method, durable.result)));
        }
        if (!sameSnapshot(durable.binding, durableBinding(method, params))) {
          throw lifecycleError("AGENT_OPERATION_CONFLICT");
        }
        return executeDurable(durable);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
  return controller;
}

module.exports = {
  BACKEND_BINDINGS,
  MAX_OPERATION_AGE_MS,
  createAgentLifecycleServiceController,
  stableUuid,
};
