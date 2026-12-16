"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  atomicWritePrivateFile,
  readPrivateFile,
  recoverInterruptedPrivateFile,
} = require("./private-file");
const {
  ensurePrivateDirectoryTree,
  assertPrivateDirectory,
  assertPrivateRegularFile,
  lstatIfExists,
  serviceError,
} = require("./security");
const { digest, object, safeJson, HOOK_LIMITS } = require("./hook-contract");
const {
  validateManifest,
  validateParams,
  validateResult,
  validateArgs,
} = require("./native-extension-protocol");
const contextDigest = digest(require("../core/extensions/context-meter.shoggoth.json"));

// A grant has an identity and nonce on disk, but only the profile ID crosses
// the wire. Allow for compact IDs and a second version in the private file.
const MAX_STORE_BYTES = 3 * 1024 * 1024;
const MAX_LIST_BYTES = 60 * 1024;
const fail = (code) => {
  throw serviceError(code, "插件操作未完成");
};
const storageFailure = (error) =>
  fail(
    ["ENOSPC", "EDQUOT"].includes(error?.code)
      ? "EXTENSION_STORAGE_FULL"
      : "EXTENSION_STORE_UNAVAILABLE",
  );
const exact = (v, keys) =>
  object(v) && Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const versionAfter = (next, current) => {
  const prior = current.split(".");
  for (const [i, part] of next.split(".").entries()) {
    if (part !== prior[i]) return Number(part) > Number(prior[i]);
  }
  return false;
};

const packageOf = (manifest) => ({ manifest, digest: digest(manifest) });
const validPackage = (value) =>
  exact(value, ["manifest", "digest"]) && value.digest === digest(validateManifest(value.manifest));

function decodeStore(data) {
  const ids = new Set();
  if (
    !exact(data, ["revision", "items"]) ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    !Array.isArray(data.items) ||
    data.items.length > 64
  )
    fail("EXTENSION_STORE_UNAVAILABLE");
  for (const entry of data.items) {
    if (
      !exact(entry, ["current", "previous", "grants"]) ||
      !validPackage(entry.current) ||
      ids.has(entry.current.manifest.id) ||
      (entry.previous !== null &&
        (!validPackage(entry.previous) ||
          entry.previous.manifest.id !== entry.current.manifest.id ||
          !versionAfter(entry.current.manifest.version, entry.previous.manifest.version))) ||
      !Array.isArray(entry.grants) ||
      entry.grants.length > 1024 ||
      entry.grants.some(
        (g) =>
          !exact(g, ["id", "identity", "token"]) ||
          typeof g.id !== "string" ||
          typeof g.identity !== "string" ||
          !/^[a-f0-9]{64}$/u.test(g.identity) ||
          typeof g.token !== "string" ||
          !/^[a-f0-9-]{36}$/u.test(g.token),
      ) ||
      new Set(entry.grants.map((g) => g.id)).size !== entry.grants.length
    )
      fail("EXTENSION_STORE_UNAVAILABLE");
    ids.add(entry.current.manifest.id);
  }
  return data;
}

// Bind grants to the original profile even if an agent ID is reused.
const grantIdentity = (entry, profile) =>
  digest([entry.current.digest, profile.id, profile.agentId ?? null, profile.createdAt ?? null]);
const grantFor = (entry, profile) =>
  profile &&
  entry?.grants.find((g) => g.id === profile.id && g.identity === grantIdentity(entry, profile));
const serverIdOf = (entry) => "ext." + entry.current.manifest.id;
const serverInfo = (entry) => ({
  id: serverIdOf(entry),
  name: entry.current.manifest.name,
  enabled: true,
  status: "ready",
  lastCheck: { toolCount: entry.current.manifest.tools.length },
});

class NativeExtensionService {
  #catalog = null;

  constructor({ paths, processHost, profiles, assertSecretSafe, readContext }) {
    this.root = path.join(paths.stateDir, "native-extensions-v1");
    this.cache = path.join(paths.cacheDir, "native-extensions-v1");
    this.file = path.join(this.root, "registry.json");
    this.trustedRoot = paths.trustedRoot;
    this.processHost = processHost;
    this.profiles = profiles;
    this.assertSecretSafe = assertSecretSafe;
    this.readContext = readContext;
    this.active = new Set();
    this.runs = new Map();
  }

  sandboxReady() {
    return this.processHost?.available("javascript") === true;
  }

  agents() {
    return this.profiles().filter((p) => p.enabled === true && p.backendId === "shoggoth");
  }

  checkSecrets(value) {
    try {
      if (this.assertSecretSafe(JSON.stringify(value)) === false)
        fail("EXTENSION_SECRET_FORBIDDEN");
    } catch {
      fail("EXTENSION_SECRET_FORBIDDEN");
    }
  }

  // Recheck the file on every authority check. Reuse validated contents only
  // while the private inode and its metadata are unchanged. A single tool call
  // can cross several approval, hook and execution boundaries.
  #read() {
    try {
      if (this.#catalog) {
        assertPrivateDirectory(this.root);
        const current = assertPrivateRegularFile(this.file);
        if (
          ["dev", "ino", "size", "mtimeMs", "ctimeMs"].every(
            (k) => current[k] === this.#catalog.stat[k],
          )
        ) {
          return this.#catalog.data;
        }
        this.#catalog = null;
      }
      if (!lstatIfExists(this.root)) return { revision: 0, items: [] };
      if (
        recoverInterruptedPrivateFile(this.file, { trustedRoot: this.trustedRoot }) === "uncertain"
      ) {
        fail("EXTENSION_STORE_UNAVAILABLE");
      }
      if (!lstatIfExists(this.file)) return { revision: 0, items: [] };
      const stat = assertPrivateRegularFile(this.file);
      const content = readPrivateFile(this.file, { maxBytes: MAX_STORE_BYTES });
      const data = decodeStore(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content)),
      );
      this.#catalog = { stat, data };
      return data;
    } catch (error) {
      storageFailure(error);
    }
  }

  #view(data, profiles) {
    const agents = profiles.map(({ id, name }) => ({ id, name }));
    const items = data.items.map((entry) => ({
      ...entry.current,
      profileIds: profiles.filter((p) => grantFor(entry, p)).map((p) => p.id),
      previousVersion: entry.previous?.manifest.version ?? null,
    }));
    return { revision: data.revision, available: this.sandboxReady(), agents, items };
  }

  // One service owns the profile. Changes and their revision check run in a
  // single synchronous turn. No user code runs before the commit.
  #commit(data) {
    if (bytes(data) > MAX_STORE_BYTES || !Number.isSafeInteger(data.revision))
      fail("EXTENSION_CAPACITY");
    try {
      atomicWritePrivateFile(this.file, JSON.stringify(data), {
        trustedRoot: this.trustedRoot,
        expectedIdentity: this.#catalog?.stat,
      });
      this.#catalog = null;
    } catch (error) {
      storageFailure(error);
    }
    for (const task of this.active) {
      const entry = data.items.find((e) => serverIdOf(e) === task.serverId);
      if (
        !entry ||
        entry.current.digest !== task.digest ||
        (task.token && !entry.grants.some((g) => g.token === task.token))
      )
        task.controller.abort();
    }
  }

  revokeProfile(profileId) {
    const data = structuredClone(this.#read());
    if (!data.items.some((e) => e.grants.some((g) => g.id === profileId))) return;
    for (const entry of data.items) entry.grants = entry.grants.filter((g) => g.id !== profileId);
    data.revision++;
    this.#commit(data);
  }

  // Only called on a private restore staging tree before it can be opened.
  // Keep both reviewed versions, but never reactivate restored code.
  revokeRestoredGrants() {
    const data = structuredClone(this.#read());
    if (!data.items.some((entry) => entry.grants.length)) return;
    for (const entry of data.items) entry.grants = [];
    data.revision++;
    this.#commit(data);
  }

  async handle(method, params) {
    validateParams(method, params);
    const data = structuredClone(this.#read());
    if (method !== "nativeExtension.list" && data.revision !== params.expectedRevision)
      fail("EXTENSION_REVISION_CONFLICT");
    const profiles = this.agents();
    const entry = data.items.find(
      (e) => e.current.manifest.id === (params.manifest?.id ?? params.id),
    );
    if (!entry && !["nativeExtension.install", "nativeExtension.list"].includes(method))
      fail("EXTENSION_NOT_FOUND");
    switch (method) {
      case "nativeExtension.list":
        return validateResult(method, this.#view(data, profiles), params);
      case "nativeExtension.context": {
        // This is a host view for one reviewed package. Installing another
        // version under the same ID never grants access to session metadata.
        if (entry.current.digest !== contextDigest || !this.readContext)
          fail("EXTENSION_UNAVAILABLE");
        const profile = profiles.find((p) => p.id === params.profileId);
        if (!profile) fail("EXTENSION_PROFILE_INVALID");
        const stats = this.readContext(params);
        if (!require("./native-extension-context").validContextStats(stats))
          fail("EXTENSION_UNAVAILABLE");
        if (params.sessionId === null)
          return validateResult(method, { stats, summary: null }, params);
        // Only anonymous numeric readings cross the sandbox boundary. No
        // identifiers, model names, titles, tool names, or transcript text.
        const readings = JSON.stringify(
          stats.turns.map((t) => [
            t.inputTokens,
            t.outputTokens,
            t.cachedInputTokens,
            t.cacheWriteInputTokens,
            t.totalTokens,
            t.context?.usedTokens ?? null,
            t.durationMs,
          ]),
        );
        const summary = await this.#execute(
          entry,
          "analyze_tokens",
          { readings },
          {
            assertCurrent: () => {
              if (
                this.#read().revision !== data.revision ||
                !this.agents().some(
                  (p) =>
                    p.id === profile.id &&
                    p.createdAt === profile.createdAt &&
                    p.agentId === profile.agentId,
                )
              ) {
                fail("EXTENSION_REVOKED");
              }
            },
          },
        );
        return validateResult(method, { stats, summary }, params);
      }
      case "nativeExtension.test": {
        const result = await this.#execute(entry, params.toolName, params.arguments, {
          assertCurrent: () => {
            if (this.#read().revision !== data.revision) fail("EXTENSION_REVOKED");
          },
        });
        return validateResult(method, { output: result }, params);
      }
      case "nativeExtension.install": {
        this.checkSecrets(params.manifest);
        const current = packageOf(params.manifest);
        if (entry) {
          if (!versionAfter(current.manifest.version, entry.current.manifest.version))
            fail("EXTENSION_VERSION_CONFLICT");
          entry.previous = entry.current;
          entry.current = current;
          entry.grants = [];
        } else {
          if (data.items.length >= 64) fail("EXTENSION_CAPACITY");
          data.items.push({ current, previous: null, grants: [] });
        }
        break;
      }
      case "nativeExtension.rollback":
        if (!entry.previous) fail("EXTENSION_ROLLBACK_UNAVAILABLE");
        this.checkSecrets(entry.previous.manifest);
        entry.current = entry.previous;
        entry.previous = null;
        entry.grants = [];
        break;
      case "nativeExtension.remove":
        data.items.splice(data.items.indexOf(entry), 1);
        break;
      case "nativeExtension.assign": {
        let checked = false;
        entry.grants = params.profileIds.map((id) => {
          const profile = profiles.find((p) => p.id === id);
          if (!profile) fail("EXTENSION_PROFILE_INVALID");
          const prior = grantFor(entry, profile);
          if (prior) return prior;
          if (!this.sandboxReady()) fail("EXTENSION_SANDBOX_UNAVAILABLE");
          if (!checked) this.checkSecrets(entry.current.manifest);
          checked = true;
          return { id, identity: grantIdentity(entry, profile), token: crypto.randomUUID() };
        });
        break;
      }
      default:
        fail("EXTENSION_INVALID");
    }
    data.revision++;
    const result = validateResult(method, this.#view(data, profiles), params);
    if (method === "nativeExtension.install") {
      // Reserve the larger of each package's two versions, including its
      // assignments, so rollback is never stranded by the RPC frame limit.
      const allIds = profiles.map((p) => p.id);
      let reserved = bytes({ ...result, revision: Number.MAX_SAFE_INTEGER, available: false });
      for (const [i, item] of result.items.entries()) {
        const previous = data.items[i].previous;
        const manifest =
          previous && bytes(previous.manifest) > bytes(item.manifest)
            ? previous.manifest
            : item.manifest;
        reserved += bytes({ ...item, manifest, profileIds: allIds }) - bytes(item);
      }
      if (reserved > MAX_LIST_BYTES) fail("EXTENSION_CAPACITY");
    }
    this.#commit(data);
    return result;
  }

  // Freeze identities, never code or arguments. Each new grant has a fresh
  // token, so an off/on cycle cannot revive a run's revoked capability.
  captureRun(run) {
    if (!run?.id || this.runs.has(run.id)) return;
    const grants = new Map();
    this.runs.set(run.id, { profileId: run.profileId, grants });
    try {
      if (!this.sandboxReady()) return;
      const entries = this.#read().items;
      if (!entries.length) return;
      const profile = this.agents().find((p) => p.id === run.profileId);
      for (const entry of entries) {
        const grant = grantFor(entry, profile);
        if (grant)
          grants.set(serverIdOf(entry), { token: grant.token, digest: entry.current.digest });
      }
    } catch {
      grants.clear(); /* A damaged extension catalog must not break a chat. */
    }
  }

  releaseRun(runId) {
    this.runs.delete(runId);
    for (const task of this.active) if (task.runId === runId) task.controller.abort();
  }

  #authorized(profileId, runId) {
    const snapshot = this.runs.get(runId);
    if (!snapshot?.grants.size || snapshot.profileId !== profileId || !this.sandboxReady())
      return [];
    const profile = this.agents().find((p) => p.id === profileId);
    return this.#read().items.filter((entry) => {
      const captured = snapshot.grants.get(serverIdOf(entry));
      return (
        captured &&
        captured.digest === entry.current.digest &&
        captured.token === grantFor(entry, profile)?.token
      );
    });
  }

  available(profileId, runId) {
    try {
      return this.#authorized(profileId, runId).map(serverInfo);
    } catch {
      return [];
    }
  }

  #requireEntry(serverId, profileId, runId) {
    const entry = this.#authorized(profileId, runId).find((e) => serverIdOf(e) === serverId);
    if (!entry) fail("EXTENSION_REVOKED");
    return entry;
  }

  assertAvailable(serverId, profileId, runId) {
    const entry = this.#requireEntry(serverId, profileId, runId);
    return { ...serverInfo(entry), digest: entry.current.digest };
  }

  listTools(serverId, profileId, runId) {
    const { manifest } = this.#requireEntry(serverId, profileId, runId).current;
    return manifest.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema: structuredClone(inputSchema),
    }));
  }

  async callTool(serverId, toolName, args, { profileId, runId, signal, assertCurrent }) {
    const entry = this.#requireEntry(serverId, profileId, runId);
    const { token } = this.runs.get(runId).grants.get(serverId);
    const check = () => {
      assertCurrent();
      this.assertAvailable(serverId, profileId, runId);
    };
    const output = await this.#execute(entry, toolName, args, {
      runId,
      token,
      signal,
      assertCurrent: check,
    });
    check();
    return {
      content: [
        { type: "text", text: typeof output === "string" ? output : JSON.stringify(output) },
      ],
    };
  }

  async #execute(entry, toolName, args, { runId, token, signal, assertCurrent }) {
    if (!this.sandboxReady()) fail("EXTENSION_SANDBOX_UNAVAILABLE");
    const tool = entry.current.manifest.tools.find((t) => t.name === toolName);
    if (!tool) fail("EXTENSION_NOT_FOUND");
    const event = validateArgs(tool, args);
    this.checkSecrets(event);
    this.checkSecrets(tool.source);
    assertCurrent();
    if (signal?.aborted) fail("EXTENSION_CANCELED");
    const controller = new AbortController();
    const task = {
      controller,
      runId,
      token,
      serverId: serverIdOf(entry),
      digest: entry.current.digest,
    };
    const sourceFile = path.join(this.cache, crypto.randomUUID() + ".cjs");
    const definition = {
      kind: "transform",
      timeoutMs: HOOK_LIMITS.testMs,
      handler: { type: "script", language: "javascript", source: tool.source },
    };
    // Only grant the worker this one script. HookProcessHost sends its
    // expected SHA-256 independently; hook-worker verifies before executing.
    let created = false;
    try {
      ensurePrivateDirectoryTree(this.cache, this.trustedRoot);
      const fd = fs.openSync(sourceFile, "wx", 0o600);
      created = true;
      try {
        fs.writeFileSync(fd, tool.source);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (created) fs.rmSync(sourceFile, { force: true });
      storageFailure(error);
    }
    this.active.add(task);
    try {
      const result = await this.processHost.run(definition, event, {
        workspace: null,
        sourceFile,
        assertCurrent,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });
      assertCurrent();
      if (controller.signal.aborted) fail("EXTENSION_REVOKED");
      if (signal?.aborted) fail("EXTENSION_CANCELED");
      const output = safeJson(result, HOOK_LIMITS.outputBytes);
      this.checkSecrets(output);
      return output;
    } catch (error) {
      if (controller.signal.aborted) fail("EXTENSION_REVOKED");
      if (error.code === "ENOSPC" || error.code === "EDQUOT") storageFailure(error);
      if (signal?.aborted || error.code === "HOOK_CANCELED") fail("EXTENSION_CANCELED");
      if (error.code === "HOOK_TIMEOUT") fail("EXTENSION_TIMEOUT");
      if (error.code === "HOOK_SANDBOX_UNAVAILABLE") fail("EXTENSION_SANDBOX_UNAVAILABLE");
      if (error.code === "HOOK_CAPACITY") fail("EXTENSION_CAPACITY");
      if (error.code?.startsWith("EXTENSION_")) throw error;
      fail("EXTENSION_EXECUTION_FAILED");
    } finally {
      this.active.delete(task);
      try {
        fs.rmSync(sourceFile, { force: true });
      } catch {
        fail("EXTENSION_STORE_UNAVAILABLE");
      }
    }
  }
}

module.exports = { NativeExtensionService };
