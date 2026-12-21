"use strict";
const { isUiActionSubmission } = require("../ui-input-provenance");

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { RecallPolicyStore } = require("../recall-policy-store");
const { validateMemoryItem } = require("../memory-store");
const { matchesWorkspace, workspaceMemoryRefs } = require("../memory-workspace");
const { hasSecret, hasPii, memoryTrust, contentHash } = require("../memory-content");
const { isAgentHomeWorkspace } = require("../chat-workspace");
const { findProfileSession } = require("../chat-session-lookup");
const { serviceError } = require("../security");
const { FileMemoryStore } = require("./file-store.cjs");
const { MemoryDatabase } = require("./database.cjs");
const { ShoggothMemoryMigration, sha256 } = require("./migration.cjs");
const { LegacyMemoryReader } = require("./legacy-reader.cjs");
const { ShoggothMemoryHost, core } = require("./host.cjs");
const { sessionTags, neutral } = require("./recall-tags.cjs");
const { natureLabel } = require("./profile-guidance.cjs");
const { rangeLabel } = require("./profile-evidence.cjs");
const { MemorySearchIndex } = require("./search-index.cjs");
const { calendarQuery, timeSignal } = require("./recall-calendar.cjs");
const { wantsRelations } = require("./fact-index.cjs");
const { ProductMemorySessions } = require("./session-source.cjs");
const { readPrivateFile } = require("../private-file");
const { MemoryMaintenance } = require("./maintenance.cjs");
const { SessionCapture } = require("./session-capture.cjs");
const { SharedReadService } = require("./shared-read-service.cjs");
const { RecallSignals } = require("./recall-signals.cjs");
const { OwnMemoryProvenance } = require("./own-memory-provenance.cjs");

// The own results a search actually delivered, carrying their original
// relevance and provenance. Sharing fuses ranks into `score`, which must
// never become promotion evidence.
function deliveredOwnResults(ownResults, delivered) {
  const key = (result) =>
    `${result.source}\0${result.path}\0${result.startLine}\0${result.endLine}`;
  const own = new Map(ownResults.map((result) => [key(result), result]));
  return delivered
    .filter((result) => result.borrowed !== true)
    .map((result) => own.get(key(result)))
    .filter(Boolean);
}
const {
  isBorrowedMemoryDerived,
  assertNoBorrowedMemoryWrite,
} = require("./borrowed-memory-provenance.cjs");
const { ActiveMemory } = require("./active-memory.cjs");
const { ActiveMemoryCommands } = require("./active-memory-commands.cjs");
const { recoverActiveMemorySessions } = require("./active-memory-state.cjs");
const { MemoryLocalEmbeddingHost } = require("./local-embedding-host.cjs");
const { MemoryRemoteProviderResources } = require("./remote-provider-resources.cjs");
const { diagnosticCode } = require("./active-memory-diagnostics.cjs");

const FIELDS = [
  "id",
  "profileId",
  "scope",
  "type",
  "content",
  "sourceRefs",
  "confidence",
  "sensitivity",
  "status",
  "validFrom",
  "validUntil",
  "supersedes",
  "createdAt",
  "updatedAt",
];
const validate = (item) =>
  validateMemoryItem(Object.fromEntries(FIELDS.map((key) => [key, item[key]])));
const fail = (code, message) => {
  throw serviceError(code, message);
};

class ShoggothMemoryService {
  constructor({
    paths,
    profiles,
    definitionStore,
    transcriptStore,
    chatSessionStore,
    candidateStore,
    productStore,
    now = Date.now,
    randomUUID = crypto.randomUUID,
    getConfig = () => ({}),
    logger = console,
    remoteProviderResources,
    projectEmbeddingInput,
    projectProviderMetadata,
    sharingConfig,
    resolveRun,
    sharedUserProfile = false,
    initialization = "fresh",
    getDocumentLocale = () => "en",
  }) {
    this.paths = paths;
    this.profiles = profiles;
    this.definitionStore = definitionStore;
    this.transcriptStore = transcriptStore;
    this.chatSessionStore = chatSessionStore;
    this.now = now;
    this.randomUUID = randomUUID;
    this.getConfig = getConfig;
    this.logger = logger;
    this.projectProviderMetadata = projectProviderMetadata;
    this.resolveRun = resolveRun;
    this.projectEmbeddingInput = projectEmbeddingInput;
    this.owner = "shoggoth-memory-core";
    this.opened = false;
    this.hosts = new Map();
    this.blockedProfiles = new Set();
    this.searchScope = new AsyncLocalStorage();
    this.sourceAuthority = new AsyncLocalStorage();
    this.jobs = new Map();
    this.profileControllers = new Map();
    this.indexWarmTimers = new Map();
    this.indexWarmFlights = new Map();
    this.remoteProviderResourcesInput = remoteProviderResources;
    this.remoteEmbeddingResources = this.createRemoteProviderResources();
    this.database = new MemoryDatabase({ paths, now });
    this.sharedUserProfile = sharedUserProfile;
    this.getDocumentLocale = getDocumentLocale;
    this.recallPolicy = new RecallPolicyStore({
      paths,
      memoryStore: {},
      transcriptStore,
      chatSessionStore,
      now,
      randomUUID,
      strictSourceResolution: true,
      requireOwnMemoryProvenance: true,
    });
    if (!["fresh", "migration"].includes(initialization))
      fail("MEMORY_INITIALIZATION_INVALID", "记忆初始化方式无效");
    this.legacy =
      initialization === "migration"
        ? new LegacyMemoryReader({
            paths,
            recallPolicy: this.recallPolicy,
            candidateStore,
            now,
            getRecall: () => this.conversationRecall,
          })
        : null;
    this.migration = this.legacy
      ? new ShoggothMemoryMigration({
          paths,
          now,
          readLegacy: (id) => this.legacy.read(id),
          assertLegacyCurrent: (...args) => this.legacy.assertCurrent(...args),
        })
      : null;
    this.initialization = this.legacy
      ? null
      : new (require("./fresh-initialization.cjs").FreshMemoryInitialization)({
          paths,
          database: this.database,
          now,
          randomUUID,
          getDocumentLocale,
        });
    this.store = new FileMemoryStore({
      paths,
      database: this.database,
      migration: this.migration,
      initialization: this.initialization,
      getHost: (id) => this.host(id),
      now,
      onChanged: (id) => this.scheduleIndexWarm(id),
    });
    this.recallPolicy.memoryStore = this.legacy?.store || this.store;
    this.sharing = new SharedReadService(this, { config: sharingConfig });
    this.sessionCapture = new SessionCapture(this);
    this.maintenance = new MemoryMaintenance(this);
    this.activeMemory = new ActiveMemory(this);
    this.recallSignals = new RecallSignals(this);
    this.signalCommits = new Set();
    this.ownMemory = new OwnMemoryProvenance(this);
    this.definitionLinks = new (require("./definition-links.cjs").MemoryDefinitionLinks)(
      this,
      productStore,
    );
    this.activeMemoryCommands = new ActiveMemoryCommands(this);
    this.localEmbeddingHost = new MemoryLocalEmbeddingHost({
      getConfig: (id) => this.config(id),
      assertCurrent: (id) => this.assertProfile(id),
    });
  }
  createRemoteProviderResources() {
    const input = this.remoteProviderResourcesInput || {};
    return new MemoryRemoteProviderResources({
      getConfig: (id) => this.config(id),
      assertCurrent: (id) => {
        this.assertProfile(id);
        if (this.profileControllers.get(id)?.signal.aborted)
          fail("MEMORY_SCOPE_REVOKED", "助理记忆已停止");
      },
      resolveOwner: input.resolveOwner,
      secretStore: input.secretStore,
      projectInput: this.projectEmbeddingInput
        ? (profileId, value, options) => {
            const query = this.searchScope.getStore();
            return this.projectEmbeddingInput(profileId, value, {
              ...options,
              sessionId: query?.profileId === profileId ? query.sessionId : undefined,
            });
          }
        : input.projectInput,
    });
  }
  setSharingConfig(config) {
    this.sharing.setConfig(config);
  }
  borrowedMemoryDependenciesCurrent(profileId, sessionId, refs) {
    return this.sharing.dependenciesCurrent(profileId, sessionId, refs);
  }
  sharedTriggers(input, options, own, revision = this.store.getRevision(input.profileId)) {
    return this.sharing.search(
      {
        ...input,
        query: options.query || input.query,
        lexicalOnly: true,
        candidateMode: "trigger",
        triggerOptions: options,
      },
      { items: [], results: own || [], revision, truncated: false },
    );
  }
  setReviewReceiptStore() {} // Only the immutable migration reader consumes old receipts.
  setProvenanceService(service) {
    this.provenance = service;
  }
  setSemanticSearchService(service) {
    this.semanticService = service;
    const { e5Identity } = require("../e5-model-contract"),
      { E5_RUNTIME } = require("../e5-encoder");
    this.embedding = {
      identity: `intfloat/multilingual-e5-small:${e5Identity(E5_RUNTIME.onnx, E5_RUNTIME.tokenizer)}`,
      encode: async (text, mode, options) => {
        await service.embedding.start();
        const vector = await service.embedding.request(
          mode === "query" ? "encode-query" : "encode-passage",
          { text },
          {
            timeoutMs: mode === "query" ? 30_000 : 120_000,
            beforeSend: () => {
              options?.signal?.throwIfAborted();
              core.assertMemoryEmbeddingRequestCurrent();
            },
          },
        );
        // Worker IPC preserves Float32Array; the native memory provider contract
        // requires number[]. Leave dimension/finite-coordinate checks to the core.
        return vector instanceof Float32Array ? Array.from(vector) : vector;
      },
    };
  }
  attach({
    conversationRecall,
    complete,
    checkpointStore,
    resolveModelContext,
    prepareModelContext,
    getConfigProjection,
  }) {
    this.conversationRecall = conversationRecall;
    this.checkpointStore = checkpointStore;
    this.resolveModelContext = resolveModelContext;
    const { memoryModelAliases, hasMemoryModelAliases } = require("./model-aliases.cjs");
    const selections = new WeakMap();
    const aliasesFor = (profileId) => memoryModelAliases(this.config(profileId), profileId);
    const authority = (profileId, aliases) => {
      const fingerprint = JSON.stringify([aliases, this.config(profileId)._shoggothConfigRevision]);
      return () => {
        this.assertProfile(profileId);
        if (
          JSON.stringify([
            aliasesFor(profileId),
            this.config(profileId)._shoggothConfigRevision,
          ]) !== fingerprint
        ) {
          fail("MEMORY_IMPORT_BINDING_STALE", "记忆模型别名配置已经变化");
        }
      };
    };
    this.prepareModelContext =
      prepareModelContext &&
      (async (input) => {
        const aliases = aliasesFor(input.profileId),
          assertAliasesCurrent = authority(input.profileId, aliases);
        assertAliasesCurrent();
        input.assertCurrent?.();
        const selected = await prepareModelContext({
          ...input,
          ...(hasMemoryModelAliases(aliases) ? { modelAliases: aliases } : {}),
          assertCurrent: () => {
            assertAliasesCurrent();
            input.assertCurrent?.();
          },
        });
        assertAliasesCurrent();
        input.assertCurrent?.();
        if (selected?.selectedModel)
          selections.set(selected, { profileId: input.profileId, assertAliasesCurrent });
        return selected;
      });
    this.complete =
      complete &&
      (async (input, purpose) => {
        const aliases = aliasesFor(input.profileId),
          assertAliasesCurrent = authority(input.profileId, aliases);
        const check = () => {
          assertAliasesCurrent();
          input.assertCurrent?.();
        };
        check();
        let selection = input.modelSelection;
        if (selection && input.model !== selection.selectedModel)
          fail("MEMORY_MODEL_SELECTION_INVALID", "记忆模型与选择凭证不一致");
        if (!selection && hasMemoryModelAliases(aliases)) {
          if (!this.prepareModelContext)
            fail("MODEL_ONLY_UNSUPPORTED", "当前 Runtime 无法确认配置的记忆模型别名");
          selection = await this.prepareModelContext({
            profileId: input.profileId,
            ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
            assertCurrent: check,
          });
          if (!selection?.selectedModel)
            fail("MODEL_ONLY_UNSUPPORTED", "当前 Runtime 无法确认配置的记忆模型别名");
        }
        if (selection) {
          const receipt = selections.get(selection);
          if (!receipt || receipt.profileId !== input.profileId)
            fail("MEMORY_MODEL_SELECTION_INVALID", "记忆模型别名选择凭证无效");
          receipt.assertAliasesCurrent();
        }
        check();
        const result = await complete(
          {
            ...input,
            ...(selection ? { model: selection.selectedModel, modelSelection: selection } : {}),
            assertCurrent: () => {
              check();
              if (selection) selections.get(selection).assertAliasesCurrent();
            },
          },
          purpose,
        );
        check();
        return result;
      });
    this.getConfigProjection =
      getConfigProjection || (() => ({ revision: 0, config: this.getConfig() }));
  }
  assertProfile(id) {
    if (!this.opened || !this.profiles().some((profile) => profile.id === id))
      fail("MEMORY_SCOPE_REVOKED", "助理记忆已关闭或归属已变化");
    if (this.blockedProfiles.has(id))
      fail("RECALL_POLICY_UNAVAILABLE", "此助理的撤回记录不可验证，记忆仍保留但暂不可读取");
    const authority = this.sourceAuthority.getStore();
    if (authority?.profileId === id && authority.stamp !== this.sourceAuthorityStamp(id))
      fail("MEMORY_SOURCE_REVOKED", "整理期间原始会话或撤回策略已经变化");
  }
  prewarmVolumeIdentity() {
    return this.initialization?.resolveVolumeIdentity.prewarm?.(this.paths.stateDir);
  }
  async open(profileIds = []) {
    if (this.remoteEmbeddingResources.closed)
      this.remoteEmbeddingResources = this.createRemoteProviderResources();
    if (this.localEmbeddingHost.closed)
      this.localEmbeddingHost = new MemoryLocalEmbeddingHost({
        getConfig: (id) => this.config(id),
        assertCurrent: (id) => this.assertProfile(id),
      });
    this.store.cognition = this.cognition = null;
    this.store.open();
    this.legacy?.open();
    this.opened = true;
    this.recallPolicy.memoryStore = this.legacy?.store || this.store;
    this.recallPolicy.open([]);
    try {
      this.blockedProfiles.clear();
      const mapTwo = async (items, fn) => {
        let next = 0;
        const worker = async () => {
          while (next < items.length) {
            const item = items[next++];
            await fn(item);
          }
        };
        const width = Math.min(2, items.length);
        await Promise.all(Array.from({ length: width }, worker));
      };
      await mapTwo(profileIds, async (id) => {
        try {
          await this.ensureProfile(id);
        } catch (error) {
          if (error.code !== "RECALL_POLICY_UNAVAILABLE") throw error;
          this.blockedProfiles.add(id);
        }
      });
      this.recallPolicy.memoryStore = this.store;
      const unblocked = profileIds.filter((id) => !this.blockedProfiles.has(id));
      await mapTwo(unblocked, (id) =>
        this.withAsyncMemoryReadView(id, undefined, () => this.recallPolicy.assertReady(id)),
      );
      // Storage selection is sticky. Disabling experiments never returns a
      // converted user to the archived per-Agent files.
      const converted = this.database.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='profile_owner'")
        .get();
      const protectedUser = fs.existsSync(require("./profile-ledger.cjs").watermarkPath(this));
      if (this.sharedUserProfile === true || converted || protectedUser) {
        const { UserCognition } = require("./user-cognition.cjs");
        const cognition = new UserCognition(this);
        cognition.open(unblocked);
        this.store.cognition = this.cognition = cognition;
      }
      await mapTwo(unblocked, (id) =>
        this.store.upgradeDocumentTemplates(id, this.getDocumentLocale),
      );
      this.maintenance.open();
      // Existing installations can have unchanged keyword-only rows. Do not
      // start a new remote provider or open a disabled profile for recovery.
      const enabled = new Set(
        this.profiles()
          .filter((profile) => profile.enabled !== false)
          .map((profile) => profile.id),
      );
      for (const id of unblocked) {
        if (
          !enabled.has(id) ||
          !fs.existsSync(path.join(this.paths.agentsDir, id, "memory-core.sqlite"))
        )
          continue;
        try {
          const host = this.host(id);
          if (
            host.searchIndex.hasMissingVectors() &&
            host.searchIndex.resolveSettings().resolved?.provider === "shoggoth-e5"
          ) {
            this.scheduleIndexWarm(id);
          }
        } catch {
          this.logger.warn?.("memory: index warmup deferred until configuration is available");
        }
      }
    } catch (error) {
      this.opened = false;
      throw error;
    }
  }
  ensureProfile(profileId) {
    this.store.prepareProfile(profileId);
    const signal = this.profileSignal(profileId);
    return this.store.withAsyncReadView(profileId, signal, (view) => view.getRevisions().revision);
  }
  async close() {
    this.cognition?.externalTurns.pending.clear();
    await this.insights?.close();
    for (const timer of this.indexWarmTimers.values()) clearTimeout(timer);
    this.indexWarmTimers.clear();
    const sharingClosing = this.sharing.close();
    this.ownMemory.close();
    this.opened = false;
    for (const controller of this.profileControllers.values()) controller.abort();
    const remoteClosing = Promise.resolve().then(() => this.remoteEmbeddingResources.close());
    remoteClosing.catch(() => {});
    // Each existing owner must physically join even if another cleanup fails.
    // Keep storage until all producer and provider cleanup succeeds so a
    // failed retirement can still be retried with its original evidence.
    const outcomes = await Promise.allSettled([
      ...[...this.hosts.values()].map(async (host) => host.searchIndex.close()),
      this.store.stopScans(),
      sharingClosing,
      Promise.resolve().then(() => this.maintenance.close()),
      Promise.resolve().then(() => this.activeMemory.close()),
      Promise.allSettled([...this.jobs.values()]),
      Promise.allSettled([...this.signalCommits]),
      Promise.allSettled([...this.indexWarmFlights.values()]),
    ]);
    const resources = await Promise.allSettled([
      remoteClosing,
      Promise.resolve().then(() => this.localEmbeddingHost.close()),
    ]);
    const failures = [...outcomes, ...resources]
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Memory resources did not retire");
    for (const host of this.hosts.values()) host.database.close();
    this.hosts.clear();
    this.legacy?.close();
    this.recallPolicy.close();
    this.store.close();
    this.database.close();
    this.profileControllers.clear();
  }
  scheduleIndexWarm(profileId) {
    if (
      !this.opened ||
      this.profileControllers.get(profileId)?.signal.aborted ||
      this.indexWarmTimers.has(profileId) ||
      this.indexWarmTimers.size >= 32
    )
      return;
    const timer = setTimeout(() => {
      this.indexWarmTimers.delete(profileId);
      if (!this.opened || this.profileControllers.get(profileId)?.signal.aborted) return;
      if (this.indexWarmFlights.size >= 2 || this.indexWarmFlights.has(profileId)) {
        this.scheduleIndexWarm(profileId);
        return;
      }
      const work = Promise.resolve()
        .then(() =>
          core.runInMemoryBackgroundContext(() => {
            this.assertProfile(profileId);
            return this.host(profileId).searchIndex.sync({ signal: this.profileSignal(profileId) });
          }),
        )
        .catch(() => {})
        .finally(() => this.indexWarmFlights.delete(profileId));
      this.indexWarmFlights.set(profileId, work);
    }, 500);
    timer.unref?.();
    this.indexWarmTimers.set(profileId, timer);
  }
  profileSignal(profileId) {
    if (!this.profileControllers.has(profileId))
      this.profileControllers.set(profileId, new AbortController());
    return this.profileControllers.get(profileId).signal;
  }
  async stopProfile(profileId) {
    clearTimeout(this.indexWarmTimers.get(profileId));
    this.indexWarmTimers.delete(profileId);
    this.profileSignal(profileId);
    this.profileControllers.get(profileId).abort();
    this.recallSignals.discardProfile(profileId);
    this.ownMemory.stopProfile(profileId);
    await this.sharing.reconcileConfig();
    await Promise.allSettled(
      [
        this.jobs.get(profileId),
        this.indexWarmFlights.get(profileId),
        this.insights?.stopProfile(profileId),
        this.store.stopScans(profileId),
        this.activeMemory.stopProfile(profileId),
        ...[...this.maintenance.pending]
          .filter(([key]) => key === `dream:${profileId}` || key.startsWith(`flush:${profileId}:`))
          .map(([, task]) => task),
        ...[...this.activeMemory.pending]
          .filter(([key]) => JSON.parse(key)[0] === profileId)
          .map(([, task]) => task),
      ].filter(Boolean),
    );
    const host = this.hosts.get(profileId);
    if (host) {
      // Retention must physically retire observers, sync/provider work and
      // SQLite leases before it removes this Profile's persistent directory.
      await host.searchIndex.close();
      host.database.close();
      this.hosts.delete(profileId);
    }
  }
  resumeProfile(profileId) {
    this.profileControllers.delete(profileId);
  }
  async retireProviderOwners({ agentIds }) {
    const selected = new Set(agentIds);
    // This private cleanup callback follows catalog admission withdrawal.
    // Its management signal can already be aborted; that cannot cancel the
    // mandatory physical join. A stopping Profile still owns its host until
    // stopProfile finishes, and must also retire before key cleanup proceeds.
    // No host is created for unused or fully stopped Profiles.
    const indexes = [...this.hosts].filter(([id]) => selected.has(id));
    const outcomes = await Promise.allSettled(
      indexes.map(async ([, host]) => host.searchIndex.retireProviderOwner()),
    );
    const failures = outcomes
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Memory provider owners did not retire");
  }
  async reconcileConfig() {
    if (!this.opened) fail("MEMORY_SCOPE_REVOKED", "助理记忆已关闭");
    // Revoke and physically join only recall work using the old policy. An
    // idempotent projection read and runs using the new policy stay active.
    await this.activeMemory.reconcileConfig();
    // Applying policy updates only already-owned indexes. A stopped or unused
    // Profile does not acquire storage, a provider, or a model from this path.
    const indexes = [...this.hosts].filter(
      ([profileId]) => !this.profileControllers.get(profileId)?.signal.aborted,
    );
    const outcomes = await Promise.allSettled(
      indexes.map(async ([profileId, host]) => {
        try {
          await core.runInMemoryBackgroundContext(() =>
            host.searchIndex.sync({ nativeParams: { reason: "config" } }),
          );
        } catch (error) {
          // Profile retirement is authoritative and resumes with the latest
          // saved policy. It need not reopen a generation just to acknowledge it.
          if (this.opened && this.profileControllers.get(profileId)?.signal.aborted) return;
          throw error;
        }
      }),
    );
    if (!this.opened) fail("MEMORY_SCOPE_REVOKED", "助理记忆已关闭");
    const failed = outcomes.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
  host(profileId) {
    this.assertProfile(profileId);
    if (this.hosts.has(profileId)) return this.hosts.get(profileId);
    // A stopped Profile may retain ordinary reads for cleanup, but it cannot
    // acquire a new index/observer owner until explicit lifecycle resumption.
    if (this.profileControllers.get(profileId)?.signal.aborted) {
      fail("MEMORY_SCOPE_REVOKED", "助理记忆已停止，无法重新打开索引");
    }
    const workspaceDir = this.store.workspace(profileId);
    const database = new MemoryDatabase({
      paths: this.paths,
      now: this.now,
      databasePath: path.join(this.paths.agentsDir, profileId, "memory-core.sqlite"),
    });
    database.open();
    let activeMemoryRecovery;
    try {
      activeMemoryRecovery = recoverActiveMemorySessions(database, profileId);
    } catch (error) {
      database.close();
      throw error;
    }
    const sessions = new ProductMemorySessions({
      sessions: this.chatSessionStore,
      transcripts: this.transcriptStore,
      recall: this.conversationRecall,
      database,
      assertProfile: (id) => this.assertProfile(id),
    });
    const host = new ShoggothMemoryHost({
      database,
      paths: this.paths,
      profileId,
      workspaceDir,
      roster: () => this.rosterView(),
      sessions,
      sourceSessionsVisible: (text, workspace) =>
        this.sourceSessionsVisible(profileId, text, workspace),
      withSessionReadView: (signal, read) =>
        this.withMemoryWritePreparation(profileId, signal, read),
      assertCurrent: () => this.assertProfile(profileId),
    });
    host.activeMemoryRecovery = activeMemoryRecovery;
    if (activeMemoryRecovery.unresolved)
      this.logger.warn?.(
        `active-memory: Profile ${profileId} has ${activeMemoryRecovery.unresolved} unverified scratch records; recall paused`,
      );
    new MemorySearchIndex({
      host,
      databasePath: database.path,
      sharedDatabase: true,
      embedding: this.embedding,
      getConfig: () => this.config(profileId),
      acquireLocalService: this.localEmbeddingHost.acquireLocalService,
      assertLocalEmbeddingConfig: this.localEmbeddingHost.assertLocalEmbeddingConfig,
      runLocalEmbedding: this.localEmbeddingHost.runLocalEmbedding,
      remoteEmbeddingResources: this.remoteEmbeddingResources,
      recallSource: {
        entries: (relative) => this.activeFileEntries(profileId, relative),
        confirmed: (item) => {
          try {
            if (!this.recallPolicy.isMemoryVisible(profileId, item)) return null;
            const source = this.provenance?.explain({
              profileId,
              id: item.id,
              viewer: "user",
            })?.evidence;
            if (source?.status !== "verified_quote" || source.quote !== item.content) return null;
            const { workspace } = sessions.current(profileId, source.sessionId);
            const event = this.transcriptStore.getEvent(
              profileId,
              source.sessionId,
              source.eventId,
            );
            if (
              !event ||
              isBorrowedMemoryDerived(event) ||
              !this.recallPolicy.isMemorySourceEventVisible(profileId, event)
            )
              return null;
            const projectKey =
              !workspace || isAgentHomeWorkspace(this.paths, profileId, workspace)
                ? null
                : workspaceMemoryRefs(workspace, "project").at(-1);
            return { exact: true, projectKey };
          } catch {
            return null;
          }
        },
        session: (relative) => {
          try {
            const { workspace } = sessions.current(
              profileId,
              host.searchIndex.sessionIdForPath(relative),
            );
            return !workspace || isAgentHomeWorkspace(this.paths, profileId, workspace)
              ? neutral
              : sessionTags(workspace);
          } catch {
            return neutral;
          }
        },
      },
      allow: (result) => this.allowResult(profileId, result, this.searchScope.getStore()),
      withCandidateReadView: (read) => this.withMemoryReadView(profileId, read),
      withAsyncCandidateReadView: (signal, read) =>
        this.withAsyncMemoryReadView(profileId, signal, read),
      logger: this.logger,
    });
    host.searchIndex.originalDay = (hit) => {
      const workspace = this.searchScope.getStore()?.workspace;
      const items = this.activeFileEntries(profileId, hit.path).filter(
        (item) => item.startLine <= hit.endLine && item.endLine >= hit.startLine,
      );
      if (items.length !== 1) return null;
      const [item] = items;
      if (item.sourceRefs.some((ref) => ref.startsWith("user-edit:"))) return null;
      try {
        const evidence = this.provenance?.explain({
          profileId,
          id: item.id,
          viewer: "agent",
          workspace,
        })?.evidence;
        if (!evidence?.sessionId || !evidence.eventId) return null;
        const event = this.transcriptStore.getEvent(
          profileId,
          evidence.sessionId,
          evidence.eventId,
        );
        if (
          !event ||
          isBorrowedMemoryDerived(event) ||
          !this.recallPolicy.isMemorySourceEventVisible(profileId, event)
        )
          return null;
        return this.sessionCapture.day(profileId, event.occurredAt).day;
      } catch {
        return null;
      }
    };
    this.hosts.set(profileId, host);
    return host;
  }
  forgetProfile(profileId) {
    const host = this.hosts.get(profileId);
    this.hosts.delete(profileId);
    if (host) {
      host.searchIndex.db = null;
      host.database.close();
    }
  }
  viewStatus(profileId, knownRevision) {
    if (this.blockedProfiles.has(profileId))
      return { stale: true, revision: null, code: "RECALL_POLICY_UNAVAILABLE" };
    const revision =
      knownRevision ??
      this.memoryViewFor(profileId)?.getRevisions().revision ??
      this.store.getRevision(profileId);
    return {
      stale: false,
      revision,
      owner: this.owner,
      workspace: this.store.workspace(profileId),
      upstreamRevision: "c10679395819ede78bb073f979f95c157e165bfa",
    };
  }
  rebuildViews(profileId) {
    this.assertProfile(profileId);
    return this.viewStatus(profileId);
  }
  async viewStatusAsync(profileId) {
    if (this.blockedProfiles.has(profileId)) return this.viewStatus(profileId);
    return this.withAsyncMemoryReadView(profileId, undefined, () => this.viewStatus(profileId));
  }
  // USER.md and MEMORY.md are the file authority. Their editable revision is
  // the file's content hash, so unrelated memory writes do not conflict.
  readCanonical(profileId, kind) {
    this.assertProfile(profileId);
    if (!["MEMORY", "USER"].includes(kind)) fail("MEMORY_PATH_NOT_ALLOWED", "不是核心记忆文件");
    if (this.cognition && kind === "USER") {
      if (!this.cognition.enabled(profileId)) fail("MEMORY_RESTRICTED", "用户记忆不可用");
      return this.cognition.document();
    }
    const content = this.store.readFile(profileId, `${kind}.md`);
    return {
      kind,
      content,
      revision: sha256(content),
      readOnly: false,
      localDirectory: this.store.workspace(profileId),
    };
  }
  async writeDocument({ profileId, kind, content, expectedRevision, assertCurrent }) {
    this.assertProfile(profileId);
    this.recallPolicy.assertReady(profileId);
    if (!["MEMORY", "USER"].includes(kind)) fail("MEMORY_PATH_NOT_ALLOWED", "不是核心记忆文件");
    if (hasSecret(content)) fail("MEMORY_SECRET_REJECTED", "记忆文件不能包含凭据");
    if (this.cognition && kind === "USER") {
      assertCurrent?.();
      if (!this.cognition.enabled(profileId)) fail("MEMORY_RESTRICTED", "用户记忆不可用");
      return this.cognition.edit(profileId, content, expectedRevision);
    }
    const written = await this.store.writeDocument(
      profileId,
      `${kind}.md`,
      content,
      expectedRevision,
      assertCurrent,
    );
    // Borrowed reads of the old text in other Agents' running turns are stale now.
    this.sharing.withdraw(profileId, written.previous);
    await this.sharing.reconcileConfig();
    this.onLearningSourcesChanged?.(profileId);
    return this.withCommittedMemoryReadView(profileId, (view) => ({
      kind,
      name: `${kind}.md`,
      revision: written.revision,
      memoryRevision: view.getRevisions().revision,
    }));
  }
  isReviewCommitted(profileId, item) {
    return item?.profileId === profileId && this.isRecallCommitted(profileId, item);
  }
  isReviewReceipted(profileId, item) {
    return (
      this.isReviewCommitted(profileId, item) ||
      Boolean(this.legacy?.verifier.isReviewReceipted(profileId, item))
    );
  }
  isRecallCommitted(profileId, item) {
    if (!item || item.profileId !== profileId || memoryTrust(item) === "untrusted") return false;
    const current = this.store.get(profileId, item.id);
    return Boolean(
      current &&
        current.status === "active" &&
        current.content === item.content &&
        this.recallPolicy.isMemoryVisible(profileId, current),
    );
  }
  visible(item, input = {}) {
    if (
      !item ||
      item.status !== "active" ||
      item.validFrom > this.now() ||
      (item.validUntil !== null && item.validUntil <= this.now()) ||
      item.sensitivity === "restricted" ||
      (item.sensitivity === "private" && input.maxSensitivity !== "private") ||
      hasSecret(item.content) ||
      memoryTrust(item) === "untrusted" ||
      (["project", "workspace"].includes(item.scope) &&
        !this.matchesMemoryWorkspace(item, input.workspace)) ||
      !this.recallPolicy.isMemoryVisible(item.profileId, item)
    )
      return false;
    if (input.scopes && !input.scopes.includes(item.scope)) return false;
    if (item.sharedUser) {
      const record = this.cognition?.byId.get(item.id);
      return (
        !!record &&
        this.cognition.enabled(item.profileId) &&
        this.cognition.inScope(record, input.workspace)
      );
    }
    const authorityText = item.authorityText || item.content;
    const annotation = core.extractCuratedEntryRecallMetadata({
      sourceLines: authorityText.split("\n"),
      curatedRoot: true,
      projectScopeEligible: true,
    });
    if (
      annotation.projectKey &&
      !annotation.projectKey
        .split("; ")
        .every((key) => workspaceMemoryRefs(input.workspace, "project").includes(key))
    )
      return false;
    if (
      item.sourceEvidence &&
      !this.sourceEvidenceVisible(item.profileId, item.sourceEvidence, input.workspace)
    )
      return false;
    return this.sourceSessionsVisible(item.profileId, authorityText, input.workspace, {
      memoryItem: item,
    });
  }
  // Conversation-backed notes stay within their working directory, except
  // that an Agent's own generated directories count as one home.
  sameEvidenceWorkspace(profileId, left, right) {
    return (
      left === right ||
      (isAgentHomeWorkspace(this.paths, profileId, left) &&
        isAgentHomeWorkspace(this.paths, profileId, right))
    );
  }
  matchesMemoryWorkspace(item, workspace) {
    if (matchesWorkspace(item, workspace)) return true;
    if (!isAgentHomeWorkspace(this.paths, item.profileId, workspace)) return false;
    const home = path.join(this.paths.defaultWorkspaceDir, item.profileId);
    return (
      matchesWorkspace(item, home) ||
      this.chatSessionStore
        .listSessions()
        .some(
          (session) =>
            session.profileId === item.profileId &&
            isAgentHomeWorkspace(this.paths, item.profileId, session.workspace) &&
            matchesWorkspace(item, session.workspace),
        )
    );
  }
  conversationMemoryScope(profileId, scope, workspace) {
    return ["workspace", "project"].includes(scope) &&
      isAgentHomeWorkspace(this.paths, profileId, workspace)
      ? "agent"
      : scope;
  }
  sourceEvidenceVisible(profileId, evidence, workspace) {
    const host = this.host(profileId);
    const digests =
      this.memoryReadView?.profileId === profileId
        ? // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
          // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
          (this.memoryReadView.digests ??= new WeakMap())
        : undefined;
    try {
      for (const [sessionId, sources] of Map.groupBy(evidence, (source) => source.sessionId)) {
        const session = host.sessions.current(profileId, sessionId);
        if (!this.sameEvidenceWorkspace(profileId, session.workspace, workspace)) return false;
        if (
          !this.conversationRecall.verifyCompletedMemorySources(
            profileId,
            sessionId,
            sources,
            digests,
          )
        )
          return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  sourceSessionsVisible(
    profileId,
    text,
    workspace,
    { visited = new Set(), memoryItem = null } = {},
  ) {
    // Raw projections and recursive sources cannot inherit a saved item's authorization.
    if (
      visited.size > 32 ||
      this.recallPolicy.hasRevokedContent(profileId, text, {
        memoryItem: memoryItem?.projection ? null : memoryItem,
      })
    )
      return false;
    const keys = core.extractPromotionKeys(text),
      host = this.host(profileId);
    const references = [
      ...text.matchAll(/\[[^\]\s]+\/sessions\/(?:[^/\s]+\/)?([^#\s\]]+)#L(\d+)\]\s*([^\n]*)/gu),
    ];
    const ids = new Set(references.map((match) => match[1]));
    for (const match of references) {
      try {
        const page = this.conversationRecall.scanEligibleSession({
          profileId,
          sessionId: match[1],
          afterSeq: Number(match[2]) - 1,
          limit: 1,
          completedOnly: true,
        });
        const event = page.events.find((item) => item.seq === Number(match[2]));
        if (!event || isBorrowedMemoryDerived(event)) return false;
        const current = `${event.kind === "user" ? "User" : "Assistant"}: ${event.text.replace(/\s+/gu, " ").trim()}`;
        if (match[3] && !current.startsWith(match[3].replace(/…$/, "").trimEnd())) return false;
      } catch {
        return false;
      }
    }
    // Keyed promotions have exact persisted paths, including ../library/ paths.
    // Parsing their rendered citation again would mistake an external suffix
    // for the Profile's canonical memory/<basename>.
    const evidence = keys.length
      ? []
      : [
          ...text.matchAll(/\b(memory\/[^\n`<>]*?\.(?:txt|md))(?::(\d+)-(\d+)|#L(\d+)-L(\d+))/gu),
        ].map((match) => ({
          path: match[1],
          startLine: Number(match[2] || match[4]),
          endLine: Number(match[3] || match[5]),
        }));
    for (const key of keys) {
      if (visited.has(key)) return false;
      visited.add(key);
      const stateKey = `${core.memoryCoreWorkspaceStateKey(host.workspaceDir)}:${sha256(key)}`;
      const row = host.database.db
        .prepare("SELECT value FROM memory_state WHERE namespace=? AND key=? AND value IS NOT NULL")
        .get(core.SHORT_TERM_RECALL_NAMESPACE, stateKey);
      const retained = host.database.db
        .prepare(
          "SELECT path,start_line AS startLine,end_line AS endLine,source_hash AS sourceHash FROM memory_promotion_sources WHERE state_key=?",
        )
        .get(stateKey);
      const candidate = retained || (row && JSON.parse(row.value).value);
      if (!candidate) return false;
      evidence.push(candidate);
    }
    for (const source of evidence) {
      const identity = `${source.path}:${source.startLine}:${source.endLine}`;
      if (visited.has(identity)) return false;
      const nextVisited = new Set(visited);
      nextVisited.add(identity);
      try {
        const relative = path.posix.normalize(source.path),
          absolute = path.resolve(host.workspaceDir, relative);
        if (
          relative !== source.path ||
          relative.includes("\\") ||
          relative.includes("\0") ||
          path.isAbsolute(relative) ||
          !Number.isSafeInteger(source.startLine) ||
          source.startLine < 1 ||
          !Number.isSafeInteger(source.endLine) ||
          source.endLine < source.startLine ||
          source.endLine - source.startLine > 1000
        )
          return false;
        const external = host.searchIndex.sourceFiles.isExtra(relative);
        let content;
        if (external) {
          // A file published before its promotion receipt failed must stay
          // invisible; an uncommitted short-term candidate is not proof.
          if (!source.sourceHash) return false;
          const file = host.searchIndex.sourceFiles.read(relative, this.memoryViewFor(profileId));
          const projectKeys = host.searchIndex
            .prepareSourceChunks(relative, "memory", file)
            .filter(
              (chunk) => chunk.startLine <= source.endLine && chunk.endLine >= source.startLine,
            )
            .flatMap((chunk) => chunk.projectKey?.split("; ") || []);
          if (projectKeys.some((key) => !workspaceMemoryRefs(workspace, "project").includes(key)))
            return false;
          content = file.text;
        } else {
          const internalCorpus = /^memory\/\.dreams\/session-corpus\/\d{4}-\d{2}-\d{2}\.txt$/u.test(
            relative,
          );
          if (
            (!internalCorpus && !host.searchIndex.sourceFiles.isManaged(relative)) ||
            fs.realpathSync.native(absolute) !== absolute
          )
            return false;
          content = readPrivateFile(absolute, { maxBytes: 16 * 1024 * 1024 }).toString("utf8");
          if (internalCorpus) {
            // Corpus files are indirect provenance only. Every cited line must
            // still bind to this owner's eligible Product event; neither this
            // check nor SharedReadPolicy grants direct corpus read access.
            const lines = content.split("\n").slice(source.startLine - 1, source.endLine);
            if (
              lines.length !== source.endLine - source.startLine + 1 ||
              lines.some((line) => {
                const match =
                  /^\[([^/\s\]]+)\/sessions\/(?:[^/\s]+\/)?([^#\s\]]+)#L(\d+)\]\s+(.+)$/u.exec(
                    line,
                  );
                if (!match || match[1] !== profileId) return true;
                const session = host.sessions.current(profileId, match[2]);
                if (session.workspace !== workspace) return true;
                const page = this.conversationRecall.scanEligibleSession({
                  profileId,
                  sessionId: match[2],
                  afterSeq: Number(match[3]) - 1,
                  limit: 1,
                  completedOnly: true,
                });
                const event = page.events.find((item) => item.seq === Number(match[3]));
                if (!event || isBorrowedMemoryDerived(event)) return true;
                const current = `${event.kind === "user" ? "User" : "Assistant"}: ${event.text.replace(/\s+/gu, " ").trim()}`;
                return !current.startsWith(match[4].replace(/…$/, "").trimEnd());
              })
            )
              return false;
          }
        }
        const fragment = content
          .split("\n")
          .slice(source.startLine - 1, source.endLine)
          .join("\n");
        if (source.sourceHash && sha256(fragment) !== source.sourceHash) return false;
        const bound = this.activeFileEntries(profileId, relative).filter(
          (item) => item.startLine <= source.endLine && item.endLine >= source.startLine,
        );
        if (
          bound.some(
            (item) =>
              item.sourceEvidence &&
              !this.sourceEvidenceVisible(profileId, item.sourceEvidence, workspace),
          )
        )
          return false;
        if (
          !fragment.trim() ||
          !this.sourceSessionsVisible(profileId, fragment, workspace, { visited: nextVisited })
        )
          return false;
      } catch {
        return false;
      }
    }
    if (keys.length)
      for (const row of host.database.origins(profileId, { entryKeys: keys }))
        ids.add(row.sessionId);
    for (const id of ids) {
      const session = findProfileSession(this.chatSessionStore, profileId, id);
      if (
        !session ||
        session.workspace !== workspace ||
        host?.database.tombstones(profileId, [id]).length
      )
        return false;
    }
    return true;
  }
  allowResult(profileId, result, input) {
    if (this.cognition && (result.path === "USER.md" || this.cognition.shadows(result.snippet)))
      return false;
    if (!input || input.profileId !== profileId || hasSecret(result.snippet || "")) return false;
    this.assertProfile(profileId);
    this.recallPolicy.assertReady(profileId);
    if (result.source === "sessions") {
      try {
        const host = this.host(profileId),
          id = host.searchIndex.sessionIdForPath(result.path);
        const session = host.sessions.current(profileId, id);
        if (
          session.workspace !== input.workspace ||
          !Number.isSafeInteger(result.startLine) ||
          result.startLine < 1 ||
          !Number.isSafeInteger(result.endLine) ||
          result.endLine < result.startLine
        )
          return false;
        return !this.recallPolicy.hasRevokedContent(profileId, result.snippet || "");
      } catch {
        return false;
      }
    }
    if (this.host(profileId).searchIndex.sourceFiles.isExtra(result.path)) {
      if (!this.sourceSessionsVisible(profileId, result.snippet || "", input.workspace))
        return false;
      const metadata = core.extractCuratedEntryRecallMetadata({
        sourceLines: (result.snippet || "").split("\n"),
        curatedRoot: false,
        projectScopeEligible: true,
      });
      const projectKey = result.projectKey || metadata.projectKey;
      return (
        !projectKey ||
        projectKey
          .split("; ")
          .every((key) => workspaceMemoryRefs(input.workspace, "project").includes(key))
      );
    }
    const overlaps = this.activeFileEntries(profileId, result.path).filter(
      (item) => item.startLine <= result.endLine && item.endLine >= result.startLine,
    );
    // Internal corpus lines carry original session identity; they are checked
    // above, and never become bootstrap memory merely by being indexed.
    if (!overlaps.length)
      return (
        result.path.startsWith("memory/.dreams/session-corpus/") &&
        /\/sessions\//u.test(result.snippet || "") &&
        this.sourceSessionsVisible(profileId, result.snippet || "", input.workspace)
      );
    // Search chunks may omit their promotion marker. The overlapping complete
    // file entries retain its authority; a truncated display snippet does not.
    return overlaps.every((item) => this.visible(item, input));
  }
  search(input) {
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    if (input.query?.trim()) fail("MEMORY_SEARCH_ASYNC_REQUIRED", "文件记忆检索需要异步索引入口");
    let bytes = 0;
    const limit = input.limit ?? 100,
      maxBytes = input.maxBytes ?? 128 * 1024;
    const all = this.store
      .list(input.profileId, { status: "active" })
      .filter((item) => this.visible(item, input));
    const items = all
      .filter((item) => {
        const size = Buffer.byteLength(item.content);
        if (bytes + size > maxBytes) return false;
        bytes += size;
        return true;
      })
      .slice(0, limit);
    return {
      items,
      revision: this.store.getRevision(input.profileId),
      truncated: items.length < all.length,
    };
  }
  withMemoryReadView(profileId, read) {
    // This owner-only stack is synchronous. An async index/embedding step
    // obtains a fresh view when it resumes rather than keeping an old view.
    if (this.memoryViewFor(profileId)) return read();
    return this.store.withReadView(profileId, (view) =>
      this.withSuppliedReadView(profileId, view, read),
    );
  }
  memoryViewFor(profileId) {
    for (let scope = this.memoryReadView; scope; scope = scope.previous) {
      if (scope.profileId === profileId) return scope.view;
    }
    return null;
  }
  withSuppliedReadView(profileId, view, read) {
    const existing = this.memoryReadView;
    this.memoryReadView = { profileId, view, previous: existing };
    try {
      return read();
    } finally {
      this.memoryReadView = existing;
    }
  }
  withAsyncMemoryReadView(profileId, signal, read, scanSignal) {
    const lifecycle = this.profileSignal(profileId);
    return this.store.withAsyncReadView(
      profileId,
      signal ? AbortSignal.any([signal, lifecycle]) : lifecycle,
      (view) => this.withSuppliedReadView(profileId, view, () => read(view)),
      scanSignal,
    );
  }
  async withMemoryWritePreparation(profileId, signal, read) {
    let started = false;
    try {
      return await this.withAsyncMemoryReadView(profileId, signal, (view) => {
        started = true;
        const result = read();
        view.assertFilesCurrent();
        return result;
      });
    } catch (error) {
      if (started || error.code !== "MEMORY_SCAN_TOO_LARGE") throw error;
      signal?.throwIfAborted();
      this.profileSignal(profileId).throwIfAborted();
      return this.withMemoryReadView(profileId, read);
    }
  }
  withCommittedMemoryReadView(profileId, read, signal) {
    return this.store.withCommittedReadView(
      profileId,
      (view) => this.withSuppliedReadView(profileId, view, () => read(view)),
      signal,
    );
  }
  async withMemoryOwnerReadViews(profileId, owners, signal, read) {
    const proofs = [];
    for (const owner of new Set(owners)) {
      if (owner === profileId) continue;
      const proof = await this.withAsyncMemoryReadView(owner, signal, (view) => view.retainProof());
      proofs.push({ owner, proof });
    }
    return this.withAsyncMemoryReadView(profileId, signal, (ownView) => {
      const enter = (index) => {
        if (index === proofs.length) {
          return read({
            assertFilesCurrent: () => {
              ownView.assertFilesCurrent();
              for (const { owner } of proofs) this.memoryViewFor(owner).assertFilesCurrent();
            },
          });
        }
        const { owner, proof } = proofs[index];
        return proof.read((view) => this.withSuppliedReadView(owner, view, () => enter(index + 1)));
      };
      return enter(0);
    });
  }
  activeFileEntries(profileId, relative) {
    const view = this.memoryViewFor(profileId);
    return view ? view.listActiveFile(relative) : this.store.listActiveFile(profileId, relative);
  }
  memoryOptions(profileId) {
    const cfg = this.getConfig();
    return { ...cfg.memory, ...cfg.agents?.entries?.[profileId]?.memory };
  }
  recallPlan(profileId, query, at) {
    const options = this.memoryOptions(profileId);
    const related = options.relations !== false && wantsRelations(query);
    if (options.temporal === false || !timeSignal.test(query)) return { related };
    const day = this.sessionCapture.day(profileId, at ?? this.now()).day;
    return { related, calendar: calendarQuery(query, day) };
  }
  searchMemory(input, onDeliveredOwnResults) {
    if (!input.recallPlan && input.query)
      input = {
        ...input,
        recallPlan: this.recallPlan(input.profileId, input.query, input.run?.createdAt),
      };
    const deadlineAt = performance.now() + 30_000;
    return this.sharing.withRequest(input, async (scoped) => {
      // Searches never count recalls themselves. The completed user turn
      // commits the own results it actually delivered (RecallSignals).
      let sourceIdentities;
      const own = await this.searchOwnMemory(
        { ...scoped, record: false },
        scoped.run || onDeliveredOwnResults
          ? (proof) => {
              sourceIdentities = proof;
            }
          : undefined,
      );
      return this.sharing.search({ ...scoped, deadlineAt }, own, {
        ...(scoped.run && own.results.length
          ? {
              withPublicationView: (publish) =>
                this.withAsyncMemoryReadView(scoped.profileId, scoped.signal, publish),
            }
          : {}),
        publish: (result) => {
          const delivered = deliveredOwnResults(own.results, result.results);
          if (delivered.length && scoped.run) {
            this.assertOwnToolReadCurrent(
              scoped,
              { results: delivered },
              "memory_search",
              undefined,
              sourceIdentities,
            );
            this.memoryViewFor(scoped.profileId).assertFilesCurrent();
            this.ownMemory.read(scoped, { results: delivered });
          }
          if (scoped.record !== false) this.recallSignals.stage(scoped, delivered);
          onDeliveredOwnResults?.(delivered, sourceIdentities);
          return result;
        },
      });
    });
  }
  async searchOwnMemory(input, onSourceIdentities) {
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    const host = this.host(input.profileId);
    const signal = input.signal
      ? AbortSignal.any([input.signal, host.searchIndex.lifetime.signal])
      : host.searchIndex.lifetime.signal;
    const sourceAuthority = this.sourceAuthorityStamp(input.profileId);
    const readAuthority = () =>
      this.withAsyncMemoryReadView(input.profileId, signal, (view) => {
        view.assertFilesCurrent();
        return this.authorityStamp(input.profileId, view.getRevisions().invalidationRevision);
      });
    let stamp;
    for (let attempt = 0; ; attempt++) {
      try {
        stamp = await readAuthority();
        break;
      } catch (error) {
        // A shared scan may have started before a file or owner change. No
        // source has been published, so reacquire authority once before ranking.
        signal.throwIfAborted();
        if (attempt !== 0 || error?.code !== "MEMORY_REVISION_CONFLICT") throw error;
      }
    }
    if (sourceAuthority !== this.sourceAuthorityStamp(input.profileId)) {
      fail("MEMORY_REVISION_CONFLICT", "检索期间记忆或权限已变化");
    }
    // Only the caller-bound tool read may refresh a session snapshot.
    // Keep the original authority across the refresh and final publication.
    const assertRefreshAllowed =
      input.assertSearchCaller &&
      (async () => {
        if (stamp !== (await readAuthority()))
          fail("MEMORY_REVISION_CONFLICT", "检索期间记忆或权限已变化");
        signal.throwIfAborted();
        input.assertSearchCaller();
      });
    let results, identities;
    try {
      ({ results, identities } = await this.searchScope.run(input, () =>
        host.searchIndex.search(input.query, {
          maxResults: input.maxResults ?? input.limit,
          minScore: input.minScore,
          sources: input.sources,
          lexicalOnly: input.lexicalOnly === true,
          recallPlan: input.recallPlan,
          activeProjectKeys: workspaceMemoryRefs(input.workspace, "project"),
          signal: input.signal,
          captureIdentities: true,
          triggerRead: input.triggerRead,
          assertRefreshAllowed,
          record: input.record !== false && !this.sharing.borrowedRefsForRun(input.run?.id).length,
        }),
      ));
    } catch (error) {
      input.signal?.throwIfAborted();
      // Native cache admission now notices source withdrawal before publication.
      // Preserve the public conflict contract for that earlier rejection.
      if (
        ["MEMORY_SESSION_CHANGED", "MEMORY_SESSION_REVOKED"].includes(error.code) &&
        stamp !== this.authorityStamp(input.profileId)
      )
        fail("MEMORY_REVISION_CONFLICT", "检索期间记忆或权限已变化");
      throw error;
    }
    const publish = (view) => {
      const { revision, invalidationRevision } = view.getRevisions();
      if (stamp !== this.authorityStamp(input.profileId, invalidationRevision))
        fail("MEMORY_REVISION_CONFLICT", "检索期间记忆或权限已变化");
      // The scan runs asynchronously after native ranking. Validate the final
      // source files/settings again at the owning Service before disclosure.
      results = this.searchScope.run(input, () =>
        host.searchIndex.currentCandidates(results, identities),
      );
      if (
        this.cognition &&
        (!input.sources || input.sources.includes("memory")) &&
        !input.triggerRead
      ) {
        const userHits = this.cognition.choose(input).map((r) => ({
          path: "USER.md",
          source: "memory",
          score: 1,
          startLine: r.startLine,
          endLine: r.endLine,
          snippet: r.content,
          memoryNature: natureLabel(r) || undefined,
          memoryPeriod: rangeLabel(r) || undefined,
          citation: `USER.md#L${r.startLine}-L${r.endLine}`,
        }));
        for (const hit of userHits) identities.set(hit, this.cognition.digest);
        results = [...userHits, ...results.filter((r) => r.path !== "USER.md")].slice(
          0,
          input.maxResults ?? input.limit ?? 10,
        );
      }
      const byPath = new Map(),
        items = [],
        seen = new Set();
      let bytes = 0;
      for (const result of results) {
        if (!byPath.has(result.path)) byPath.set(result.path, view.listActiveFile(result.path));
        for (const item of byPath.get(result.path)) {
          if (
            seen.has(item.id) ||
            item.startLine > result.endLine ||
            item.endLine < result.startLine ||
            !this.visible(item, input)
          )
            continue;
          bytes += Buffer.byteLength(item.content);
          if (bytes > (input.maxBytes ?? 24 * 1024)) break;
          seen.add(item.id);
          items.push({ ...item, score: result.score, citation: result.citation });
        }
      }
      if (stamp !== this.authorityStamp(input.profileId, invalidationRevision))
        fail("MEMORY_REVISION_CONFLICT", "检索期间记忆或权限已变化");
      if (onSourceIdentities) {
        const proofs = new Map();
        for (const result of results) {
          const key = `${result.source}\0${result.path}`;
          if (proofs.has(key)) continue;
          const hash = identities.get(result);
          if (this.cognition && result.path === "USER.md") {
            proofs.set(key, {
              hash,
              length: this.cognition.text.length,
              userRevision: this.cognition.revision,
            });
            continue;
          }
          const source =
            result.source === "memory" && !host.searchIndex.sourceFiles.isExtra(result.path)
              ? host.searchIndex.readIndexedSource(result.path, result.source)
              : null;
          const length =
            source?.kind === "memory" &&
            source.hash === hash &&
            view.matchesFile(result.path, source.text)
              ? source.text.length
              : null;
          proofs.set(key, { hash, length });
        }
        view.assertFilesCurrent();
        onSourceIdentities(proofs);
      }
      return {
        items,
        results,
        revision,
        truncated: false,
        semantic: host.searchIndex.semanticStatus(),
      };
    };
    return this.withAsyncMemoryReadView(input.profileId, signal, publish);
  }
  getFile(input) {
    if (this.sharing.recognizes(input.path)) return this.sharing.get(input);
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    return this.withMemoryReadView(input.profileId, () => this.readOwnFile(input));
  }
  assertOwnToolReadCurrent(input, result, name, args, sourceIdentities) {
    if (result?.borrowed === true) return;
    const changed = () => fail("MEMORY_REVISION_CONFLICT", "记忆来源在返回前已变化");
    if (name === "memory_get" && args?.path) {
      const latest = this.readOwnFile(
        { ...input, path: args.path, from: args.from, lines: args.lines },
        false,
      );
      if (
        latest.text !== result.text ||
        latest.from !== result.from ||
        latest.lines !== result.lines ||
        latest.totalLines !== result.totalLines
      )
        changed();
    }
    if (name === "memory_search") {
      const own = result.results.filter((row) => !row.borrowed);
      const host = this.host(input.profileId);
      const identities = new Map(
        own.flatMap((row) => {
          const proof = sourceIdentities?.get(`${row.source}\0${row.path}`);
          return proof?.hash === undefined ? [] : [[row, proof.hash]];
        }),
      );
      const indexed = this.cognition ? own.filter((row) => row.path !== "USER.md") : own;
      const current = new Set(
        this.searchScope.run(input, () => host.searchIndex.currentCandidates(indexed, identities)),
      );
      const view = this.memoryViewFor(input.profileId);
      const checkedAppends = new Map();
      for (const row of own) {
        if (current.has(row)) continue;
        const proof = sourceIdentities?.get(`${row.source}\0${row.path}`);
        if (this.cognition && row.path === "USER.md") {
          this.cognition.assertCurrent(proof?.userRevision);
          if (
            proof?.hash !== this.cognition.digest ||
            !this.cognition
              .choose({ ...input, query: args?.query ?? input.query })
              .some((r) => r.startLine === row.startLine && r.content === row.snippet)
          )
            changed();
          continue;
        }
        if (
          !view ||
          !Number.isSafeInteger(proof?.length) ||
          !this.allowResult(input.profileId, row, input)
        )
          changed();
        if (!checkedAppends.has(row.path)) {
          const source = host.searchIndex.readIndexedSource(row.path, row.source);
          const prefix = source.text.slice(0, proof.length);
          checkedAppends.set(
            row.path,
            source.kind === "memory" &&
              source.text.length > proof.length &&
              (prefix.endsWith("\n") || source.text[proof.length] === "\n") &&
              core.hashText(prefix) === proof.hash &&
              view.matchesFile(row.path, source.text),
          );
        }
        if (!checkedAppends.get(row.path)) changed();
      }
    }
  }
  readOwnFile(input, record = true) {
    const relative = input.path;
    const shared = this.cognition && relative === "USER.md";
    const host = this.host(input.profileId),
      source = shared
        ? { kind: "memory", text: this.cognition.document().content }
        : host.searchIndex.readSource(relative),
      content = source.text;
    const view = this.memoryViewFor(input.profileId);
    if (source.kind === "memory" && view && !view.matchesFile(relative, content)) {
      fail("MEMORY_REVISION_CONFLICT", "读取期间记忆文件已变化");
    }
    const from = input.from ?? 1,
      count = input.lines ?? 200,
      lines = content.split("\n");
    if (
      !Number.isSafeInteger(from) ||
      from < 1 ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 200
    )
      fail("MEMORY_INVALID", "行范围无效");
    const endLine = Math.min(from + count - 1, lines.length),
      text = lines.slice(from - 1, endLine).join("\n");
    const result = { path: relative, startLine: from, endLine, snippet: text };
    if (text && source.kind === "extra") {
      // A caller cannot remove a project annotation by requesting only the
      // continuation lines. Reuse the same full-source chunks as search.
      const keys = host.searchIndex
        .prepareSourceChunks(relative, "memory", source)
        .filter((chunk) => chunk.startLine <= endLine && chunk.endLine >= from)
        .map((chunk) => chunk.projectKey)
        .filter(Boolean);
      if (keys.length) result.projectKey = [...new Set(keys)].join("; ");
    }
    if (shared) {
      if (
        this.cognition.records.some(
          (r) =>
            r.status === "active" &&
            r.startLine <= endLine &&
            r.endLine >= from &&
            (!this.cognition.readable(input, r.id) ||
              from > r.startLine + 1 ||
              endLine < r.endLine - 1),
        )
      )
        fail("MEMORY_NOT_FOUND", "请通过搜索读取可用的完整条目");
    }
    if (text && !shared && !this.allowResult(input.profileId, result, input))
      fail("MEMORY_NOT_FOUND", "记忆文件的内容不再可见");
    if (Buffer.byteLength(text) > 24 * 1024) fail("MEMORY_RANGE_TOO_LARGE", "请缩小记忆读取行数");
    const items = this.activeFileEntries(input.profileId, relative).filter(
      (item) => item.startLine <= endLine && item.endLine >= from && this.visible(item, input),
    );
    if (record) this.ownMemory.read(input, { items, results: [{ ...result, source: "memory" }] });
    const viewStatus = this.viewStatus(input.profileId);
    return {
      path: relative,
      text,
      from,
      lines: Math.max(0, endLine - from + 1),
      totalLines: lines.length,
      items,
      revision: viewStatus.revision,
      viewStatus,
    };
  }
  bootstrap(input) {
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    // Core memory belongs to the private main conversation. Background runs
    // still receive their permitted user profile and current daily notes.
    const config = core.resolveMemoryDeepDreamingConfig({
      cfg: this.config(input.profileId),
      pluginConfig: core.resolveMemoryDreamingPluginConfig(this.config(input.profileId)),
    });
    const days = [this.now(), this.now() - 86400_000].map((time) =>
      core.formatMemoryDreamingDay(time, config.timezone),
    );
    const files = [
      "USER.md",
      ...(input.mainSession ? ["MEMORY.md"] : []),
      ...[...new Set(days)].map((day) => `memory/${day}.md`),
    ];
    return this.withMemoryReadView(input.profileId, () => {
      const view = this.memoryViewFor(input.profileId);
      const source = [];
      for (const relative of files) {
        if (this.cognition && relative === "USER.md") {
          const selected = this.cognition.bootstrap(input);
          if (selected.items.length) source.push(selected);
          continue;
        }
        const contents = this.store.readFile(input.profileId, relative);
        if (!view.matchesFile(relative, contents)) {
          fail("MEMORY_REVISION_CONFLICT", "读取期间核心记忆文件已变化");
        }
        const entries = this.activeFileEntries(input.profileId, relative),
          allowed = entries.filter((item) => this.visible(item, input));
        if (!this.cognition && this.sharedUserProfile === "shadow" && relative === "USER.md") {
          const { compareSelection } = require("./profile-evidence.cjs");
          this.profileComparison = compareSelection(allowed, input.query, days[0]);
        }
        const allowedIds = new Set(
          allowed.filter((item) => !this.cognition?.shadows(item.content)).map((item) => item.id),
        );
        const text = contents
          .split("\n")
          .filter((_line, index) =>
            entries
              .filter((item) => item.startLine <= index + 1 && item.endLine >= index + 1)
              .every((item) => allowedIds.has(item.id)),
          )
          .join("\n");
        if (hasSecret(text))
          fail("MEMORY_SECRET_REJECTED", "核心记忆文件含有凭据，无法进入模型上下文");
        if (text.trim())
          source.push({
            path: relative,
            text,
            items: allowed.filter((item) => allowedIds.has(item.id)),
          });
      }
      return {
        user: source.filter((file) => file.path === "USER.md"),
        memory: source.filter((file) => file.path !== "USER.md"),
        ...(this.cognition
          ? {
              hasProfile:
                this.cognition.enabled(input.profileId) &&
                this.cognition.records.some(
                  (r) => this.cognition.inScope(r, input.workspace) && this.cognition.visible(r),
                ),
            }
          : {}),
        revision: view.getRevisions().revision,
      };
    });
  }
  // Every host and source check reads the roster. A workspace is fixed per
  // Profile id, so reuse the view while the shared read-only roster is unchanged.
  rosterView() {
    const profiles = this.profiles();
    if (this.roster?.profiles !== profiles) {
      this.roster = {
        profiles,
        value: Object.freeze(
          profiles.map((profile) =>
            Object.freeze({ id: profile.id, workspace: this.store.workspace(profile.id) }),
          ),
        ),
      };
    }
    return this.roster.value;
  }
  sessionScopeStamp(profileId) {
    // Session authority is per Profile. A foreign chat's ordinary timestamp
    // update cannot revoke this Profile's in-flight reads or recall evidence.
    // The store caches the same digest per write; recall checks read it often.
    if (typeof this.chatSessionStore?.profileSessionsDigest === "function")
      return this.chatSessionStore.profileSessionsDigest(profileId);
    const sessions = this.chatSessionStore
      ?.listSessions?.()
      .filter((session) => session.profileId === profileId)
      .sort((left, right) => left.id.localeCompare(right.id));
    return sha256(JSON.stringify(sessions || []));
  }
  semanticStamp(profileId) {
    return JSON.stringify([
      this.store.getRevision(profileId),
      this.recallPolicy.getRevision(profileId),
      this.transcriptStore?.getChangeRevision?.(profileId),
      this.sessionScopeStamp(profileId),
      this.config(profileId),
    ]);
  }
  sourcePolicyStamp(profileId) {
    return JSON.stringify([
      this.recallPolicy.getRevision(profileId),
      this.transcriptStore?.getChangeRevision?.(profileId),
      this.sessionScopeStamp(profileId),
      this.profiles().find((profile) => profile.id === profileId),
      this.config(profileId),
    ]);
  }
  // In-flight reads and same-turn recall reuse are revoked only by changes that
  // can withdraw content already returned: rewriting or deleting a committed
  // memory, recall policy, context exclusion or forgetting, session ownership
  // or workspace, Profile settings and configuration. Additive writes (new
  // memories, ordinary transcript appends, session timestamps) keep them
  // valid. Caches keyed by semanticStamp still refresh on every change.
  authorityStamp(
    profileId,
    invalidationRevision = this.store.getRevisions(profileId).invalidationRevision,
  ) {
    return JSON.stringify([
      invalidationRevision,
      this.sourceAuthorityStamp(profileId),
      ...(this.cognition ? [this.cognition.revision, this.cognition.nextBoundary(this.now())] : []),
    ]);
  }
  // The source part alone. Dreaming checks this one, because its own report
  // and promotion writes must not revoke the run that produces them.
  sourceAuthorityStamp(profileId) {
    const transcripts = this.transcriptStore;
    return JSON.stringify([
      this.recallPolicy.getRevision(profileId),
      typeof transcripts?.getInvalidationRevision === "function"
        ? transcripts.getInvalidationRevision(profileId)
        : transcripts?.getChangeRevision?.(profileId),
      typeof this.chatSessionStore?.profileSessionsAuthorityRevision === "function"
        ? this.chatSessionStore.profileSessionsAuthorityRevision(profileId)
        : this.sessionScopeStamp(profileId),
      // The whole Profile, as in sourcePolicyStamp: its fields are settings
      // (Runtime Binding, account, model, permissions), never per-turn state.
      this.profiles().find((profile) => profile.id === profileId) ?? null,
      this.config(profileId),
    ]);
  }
  semanticDocuments() {
    return [];
  } // The upstream index owns memory embeddings.
  listShared() {
    return { items: [], truncated: false };
  }
  findSharedItem() {
    return null;
  }
  findSharedDuplicate() {
    return null;
  }
  findPeerItem() {
    return null;
  }
  hasRevokedContentAnywhere(profileId, content) {
    return this.recallPolicy.hasRevokedContent(profileId, content);
  }

  assertOwnedMemorySources(input) {
    assertNoBorrowedMemoryWrite(input);
    const refs = new Set(input.sourceRefs || []);
    if (
      [...refs].some((ref) => this.sharing.recognizes(ref)) ||
      this.sharing.recognizes(input.supersedes)
    )
      fail("MEMORY_BORROWED_READ_ONLY", "借阅引用不能写入当前助理记忆");
    const referenced = [],
      runDerived = [],
      uiRuns = [],
      ownDerived = [];
    const hasRevocations = this.recallPolicy.hasRevocations(input.profileId);
    for (const session of this.chatSessionStore
      .listSessions()
      .filter((session) => session.profileId === input.profileId)) {
      for (const event of this.transcriptStore.listEvents(input.profileId, session.id)) {
        if (refs.has(event.id)) referenced.push(event);
        if (refs.has(event.runId) && isUiActionSubmission(event)) uiRuns.push(event);
        if (refs.has(event.runId) && isBorrowedMemoryDerived(event)) runDerived.push(event);
        if (
          hasRevocations &&
          (refs.has(event.id) || refs.has(event.runId)) &&
          event.kind === "assistant" &&
          !this.recallPolicy.isMemorySourceEventVisible(
            input.profileId,
            this.transcriptStore.contextEvent?.(input.profileId, session.id, event) || event,
          )
        )
          ownDerived.push(event);
      }
    }
    if (referenced.some(isBorrowedMemoryDerived) || (!referenced.length && runDerived.length))
      fail("MEMORY_BORROWED_READ_ONLY", "借阅派生内容不能保存为当前助理记忆");
    if (referenced.some(isUiActionSubmission) || (!referenced.length && uiRuns.length))
      fail("MEMORY_SOURCE_REVOKED", "交互界面的自动提交不能作为用户独立事实保存");
    // A continuing task can still discuss a removed entry. Its next short
    // answer (e.g. "B") is not independent evidence to save that topic again.
    // Check the live compiler proof too: memory_save can precede the first
    // assistant transcript event of this Run.
    const revokedContext =
      hasRevocations &&
      (ownDerived.length > 0 ||
        [...refs].some((id) => {
          const proof = this.ownMemory.projection({ id, profileId: input.profileId });
          return (
            proof &&
            !this.recallPolicy.isMemorySourceEventVisible(input.profileId, {
              id: `memory-source-${id}`,
              runId: id,
              kind: "assistant",
              content: { ownMemoryProvenance: proof },
            })
          );
        }));
    if (revokedContext) {
      const normalize = (text) =>
        typeof text === "string"
          ? text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase()
          : "";
      const content = normalize(input.content);
      if (
        input.classification !== "explicit" ||
        !content ||
        !referenced.some(
          (event) =>
            event.kind === "user" &&
            this.recallPolicy.isMemorySourceEventVisible(input.profileId, event) &&
            normalize(event.content?.text).includes(content),
        )
      ) {
        fail(
          "MEMORY_SOURCE_REVOKED",
          "本轮上下文包含已移除的记忆；只有用户新消息中明确要求记住的原文事实可以重新保存",
        );
      }
    }
    const borrowedRun =
      runDerived.length > 0 ||
      [...refs].some((ref) => this.sharing.borrowedRefsForRun(ref).length > 0);
    if (borrowedRun) {
      // A query mentioning the same topic is not evidence for a borrowed fact.
      // In a tainted run only the user's independently supplied complete words
      // authorize a write; a paraphrase cannot safely shed the source taint.
      const normalized = (text) =>
        typeof text === "string"
          ? text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase()
          : "";
      const content = normalized(input.content);
      if (
        !content ||
        !referenced.some(
          (event) =>
            event.kind === "user" &&
            !isBorrowedMemoryDerived(event) &&
            normalized(event.content?.text).includes(content),
        )
      ) {
        fail("MEMORY_BORROWED_READ_ONLY", "本轮只能保存用户新消息中的原文事实，不能回存借阅内容");
      }
    }
  }
  async propose(input) {
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    const now = this.now();
    if (
      !["explicit", "imported", "inferred"].includes(input.classification) ||
      typeof input.content !== "string" ||
      !input.content.trim()
    )
      fail("MEMORY_INVALID", "记忆内容无效");
    if (hasSecret(input.content)) fail("MEMORY_SECRET_REJECTED", "记忆不能保存凭据");
    let priorToReplace;
    const check = () => {
      input.assertCurrent?.();
      this.assertProfile(input.profileId);
      this.assertOwnedMemorySources(input);
      if (
        !this.recallPolicy.isSourceVisible(input.profileId, input.sourceRefs || []) ||
        (input.classification !== "explicit" &&
          this.recallPolicy.hasRevokedContent(input.profileId, input.content))
      )
        fail("MEMORY_SOURCE_REVOKED", "来源已撤回");
      if (priorToReplace && !this.recallPolicy.isMemoryVisible(input.profileId, priorToReplace)) {
        fail("MEMORY_CONFLICT_INVALID", "替代的记忆已变化");
      }
    };
    const item = validate({
      id: input.id || this.randomUUID(),
      profileId: input.profileId,
      scope: input.scope,
      type: input.type || "semantic",
      content: input.content.trim(),
      sourceRefs: [...new Set(input.sourceRefs || [])],
      confidence: input.confidence ?? (input.classification === "explicit" ? 1 : 0.5),
      sensitivity: input.sensitivity || (hasPii(input.content) ? "private" : "normal"),
      status: (input.sourceRefs || []).some((ref) => ref.startsWith("untrusted:"))
        ? "candidate"
        : "active",
      validFrom: input.validFrom ?? now,
      validUntil: input.validUntil ?? null,
      supersedes: input.supersedes ?? null,
      createdAt: now,
      updatedAt: now,
    });
    if (item.sensitivity === "restricted") fail("MEMORY_RESTRICTED", "不可保存受限记忆");
    const { revision, duplicate, prior } = await this.withMemoryWritePreparation(
      input.profileId,
      input.signal,
      () => {
        check();
        const revision = input.expectedRevision ?? this.store.getRevision(input.profileId);
        const hash = contentHash(item.content);
        const duplicate = item.supersedes
          ? null
          : this.store
              .list(input.profileId, { status: "active", scope: item.scope, type: item.type })
              .find(
                (old) =>
                  old.sensitivity === item.sensitivity &&
                  old.validUntil === item.validUntil &&
                  contentHash(old.content) === hash &&
                  JSON.stringify(old.sourceRefs.filter((ref) => ref.startsWith("workspace:"))) ===
                    JSON.stringify(item.sourceRefs.filter((ref) => ref.startsWith("workspace:"))) &&
                  this.recallPolicy.isMemoryVisible(input.profileId, old),
              );
        const previous = item.supersedes ? this.store.get(input.profileId, item.supersedes) : null;
        const prior =
          previous && this.recallPolicy.isMemoryVisible(input.profileId, previous)
            ? previous
            : null;
        return { revision, duplicate, prior };
      },
    );
    input.signal?.throwIfAborted();
    input.assertCurrent?.();
    if (duplicate && !item.supersedes && !(this.cognition && item.scope === "user"))
      return duplicate;
    if (item.supersedes) {
      const homeCorrection =
        prior &&
        ["workspace", "project"].includes(prior.scope) &&
        item.scope === "agent" &&
        isAgentHomeWorkspace(this.paths, input.profileId, input.workspace) &&
        this.matchesMemoryWorkspace(prior, input.workspace);
      if (!prior || prior.status !== "active" || (prior.scope !== item.scope && !homeCorrection)) {
        fail("MEMORY_CONFLICT_INVALID", "替代的记忆已变化");
      }
      // An unconfirmed replacement must never withdraw the confirmed fact.
      if (item.status !== "active")
        fail("MEMORY_CONFLICT_INVALID", "更正内容尚未得到当前原话支持，原记忆保持有效");
    }
    if (this.cognition && item.scope === "user") {
      check();
      if (input.dailyNotePath !== undefined) fail("MEMORY_INVALID", "用户记忆不写入每日工作笔记");
      return this.cognition.save(item, input, revision);
    }
    const daily = (relative) =>
      typeof relative === "string" && /^memory\/\d{4}-\d{2}-\d{2}\.md$/u.test(relative);
    if (
      input.dailyNotePath !== undefined &&
      (item.scope !== "agent" || !daily(input.dailyNotePath) || (prior && !daily(prior.memoryPath)))
    )
      fail("MEMORY_INVALID", "每日笔记只能新增或替换当前助理的每日笔记");
    // Keep a corrected daily note in its original file even when placement is
    // omitted or the correction arrives on a later day. Both records use the
    // same durable transaction; no forget/source revocation precedes the save.
    const memoryPath = daily(prior?.memoryPath) ? prior.memoryPath : input.dailyNotePath;
    const records = [memoryPath === undefined ? item : { ...item, type: "episodic", memoryPath }];
    if (prior) {
      priorToReplace = prior;
      records.push({ ...prior, status: "superseded", updatedAt: now });
    }
    return (
      await this.store.upsertMany(records, {
        expectedRevision: revision,
        assertCurrent: check,
        signal: input.signal,
      })
    )[0];
  }
  async update(input) {
    const item = await this.withMemoryWritePreparation(input.profileId, input.signal, () =>
      this.store.get(input.profileId, input.id),
    );
    if (!item || item.status !== "active") fail("MEMORY_NOT_FOUND", "记忆不存在");
    return this.propose({
      ...item,
      ...input,
      id: this.randomUUID(),
      classification: "explicit",
      supersedes: item.id,
      sourceRefs: input.sourceRef
        ? [input.sourceRef, ...item.sourceRefs.filter((ref) => ref.startsWith("workspace:"))]
        : item.sourceRefs,
    });
  }
  async importBatch({ profileId, items, expectedRevision, signal }) {
    this.assertProfile(profileId);
    if (!Array.isArray(items) || items.length > 128) fail("MEMORY_INVALID", "导入批次无效");
    const now = this.now(),
      records = items.map((item) =>
        validate({
          ...item,
          profileId,
          content: item.content.trim(),
          confidence: 0.5,
          sensitivity: hasPii(item.content) ? "private" : "normal",
          status: "active",
          validFrom: now,
          validUntil: null,
          supersedes: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    const check = () => {
      for (const item of records) {
        this.assertOwnedMemorySources(item);
        if (
          hasSecret(item.content) ||
          this.recallPolicy.hasRevokedContent(profileId, item.content) ||
          !this.recallPolicy.isSourceVisible(profileId, item.sourceRefs)
        )
          fail("MEMORY_SOURCE_REVOKED", "导入内容不再可用");
      }
    };
    return this.store.upsertMany(records, { expectedRevision, assertCurrent: check, signal });
  }
  async delete(input) {
    this.assertProfile(input.profileId);
    this.recallPolicy.assertReady(input.profileId);
    const prepared = await this.withMemoryWritePreparation(input.profileId, input.signal, () => {
      input.assertCurrent?.();
      const item = this.store.get(input.profileId, input.id);
      if (!item) return null;
      const revision = this.store.getRevision(input.profileId);
      if (input.expectedRevision != null && input.expectedRevision !== revision) {
        fail("MEMORY_REVISION_CONFLICT", "记忆已经变化，请重新读取");
      }
      const all = this.store.list(input.profileId),
        ids = new Set([item.id]);
      for (let changed = true; changed; ) {
        changed = false;
        for (const record of all)
          if (
            (ids.has(record.id) && record.supersedes && !ids.has(record.supersedes)) ||
            (record.supersedes && ids.has(record.supersedes) && !ids.has(record.id))
          ) {
            ids.add(record.id);
            if (record.supersedes) ids.add(record.supersedes);
            changed = true;
          }
      }
      const lineage = all.filter((record) => ids.has(record.id));
      return { item, lineage, revision };
    });
    if (!prepared) return null;
    const { item, lineage, revision } = prepared;
    // The recall block is durable before the file intent. Both are issued
    // on the same stack after the writer has acquired and verified the CAS.
    const recordReason = () =>
      this.recallPolicy.recordReason({
        profileId: input.profileId,
        item,
        relatedItems: lineage.filter((record) => record.id !== item.id),
        reason: input.reason || "user_deleted",
        revocationSourceRefs: input.revocationSourceRefs || [],
        ...(input.operationId ? { operationId: input.operationId } : {}),
      });
    const deleted =
      this.cognition && item.sharedUser
        ? this.cognition.remove(
            input.profileId,
            new Set(lineage.map((r) => r.id)),
            revision,
            input,
            recordReason,
          )
        : await this.store.upsertMany(
            lineage.map((record) => ({
              ...record,
              status: "deleted",
              updatedAt: Math.max(record.updatedAt, this.now()),
            })),
            {
              assertCurrent: input.assertCurrent,
              expectedRevision: revision,
              beforeIntent: recordReason,
              signal: input.signal,
            },
          );
    this.sharing.withdraw(input.profileId, lineage);
    await this.sharing.reconcileConfig();
    await this.definitionLinks.retract(input.profileId, lineage, input);
    return deleted.find((record) => record?.id === item.id) ?? null;
  }
  forgetEverywhere(input) {
    return this.delete(input);
  }
  async forgetSources({ profileId, sourceRefs, reason, operationId }) {
    const refs = new Set(sourceRefs);
    const shared = this.cognition?.detach(profileId, refs) ?? 0;
    const matches = await this.withMemoryWritePreparation(profileId, undefined, () =>
      this.store.list(profileId).filter((item) => item.sourceRefs.some((ref) => refs.has(ref))),
    );
    for (const item of matches)
      await this.delete({
        profileId,
        id: item.id,
        reason,
        operationId: `${operationId}-${sha256(item.id).slice(0, 12)}`,
      });
    return matches.length + shared;
  }
  async forgetSession(profileId, sessionId) {
    const host = this.host(profileId);
    host.searchIndex.open();
    const report = await host.run(() =>
      core.forgetMemoryEntries({
        cfg: this.config(profileId),
        agentId: profileId,
        sessionIds: [sessionId],
      }),
    );
    const refs = new Set(
      this.transcriptStore
        .listEvents(profileId, sessionId)
        .flatMap((event) => [event.id, event.runId]),
    );
    this.cognition?.detach(profileId, refs);
    const related = await this.withMemoryWritePreparation(profileId, undefined, () =>
      this.store
        .list(profileId, { status: "active" })
        .filter(
          (item) =>
            item.sourceRefs.some((ref) => refs.has(ref)) ||
            item.sourceEvidence?.some((source) => source.sessionId === sessionId),
        ),
    );
    for (const item of related)
      await this.delete({
        profileId,
        id: item.id,
        reason: "forgotten",
        operationId: `session-forget-${sha256(`${sessionId}:${item.id}`)}`,
      });
    await this.sharing.reconcileConfig();
    this.onLearningSourcesChanged?.(profileId);
    return report;
  }
  async undoConsolidation({ profileId, id, operationId }) {
    // A user-authored edit creates a new source; never resurrect the revoked source.
    const prior = await this.withMemoryWritePreparation(profileId, undefined, () => {
      const current = this.store.get(profileId, id);
      return current?.supersedes && this.store.get(profileId, current.supersedes);
    });
    const item = await this.delete({ profileId, id, operationId });
    const restored = prior
      ? await this.propose({
          ...prior,
          id: this.randomUUID(),
          supersedes: null,
          classification: "explicit",
          sourceRefs: [`user-edit:${this.randomUUID()}`],
        })
      : null;
    return { item, restored };
  }
  consolidate() {
    return { owner: this.owner };
  }
  flushBeforeCompaction(input) {
    return this.maintenance.flush(input);
  }
  observeBeforeSend(input) {
    return this.maintenance.flush({ ...input, preflight: true });
  }
  prepareActiveMemory(input) {
    return this.activeMemory.prepare(input);
  }
  preparedBorrowedMemoryRefs(input) {
    return this.activeMemory.preparedBorrowedMemoryRefs(input);
  }
  takeActiveMemory(input) {
    const result = this.activeMemory.take(input);
    if (result?.content)
      this.ownMemory.read(
        { profileId: input.profile.id, run: input.run },
        { results: result.evidence || [] },
      );
    return result;
  }
  bindFastRecallDelivery(input, snapshotId, content, activeMemory) {
    this.activeMemory.bindDelivery(input, snapshotId, content, activeMemory);
  }
  stageFastRecallDelivery(run, snapshotId, context) {
    this.activeMemory.stageDelivery(run, snapshotId, context);
  }
  stageConversationRecall(run, name, result) {
    const input = {
      profileId: run.profileId,
      workspace: run.workspace,
      run,
      maxSensitivity: "private",
    };
    const rows =
      name === "conversation_search"
        ? result?.results
        : // An exact event read proves which source was selected; adjacent window
          // events are context only and carry no recall signal of their own.
          result?.events
            ?.filter((event) => event.eventId === result.eventId && !event.truncated)
            .map((event) => ({ ...event, snippet: event.text, score: 1 }));
    try {
      this.recallSignals.stage(input, this.recallSignals.historyCandidates(input, rows || []));
    } catch {
      /* An optional Dreaming signal cannot block a verified read. */
    }
  }
  async finishActiveMemoryRun(run, status = run?.status) {
    let captured;
    try {
      captured = this.insights?.completed(run, status)?.catch(() => {
        this.logger.warn?.("memory: dated confirmation unavailable");
      });
    } catch {
      this.logger.warn?.("memory: insight queue unavailable");
    }
    this.insights?.delivered.delete(run.id);
    this.cognition?.omittedRuns?.delete(run.id);
    this.cognition?.inspectionRuns?.delete(run.id);
    this.cognition?.runSelections?.delete(run.id);
    // The commit must see the run's borrowing before the broker forgets it.
    // A failed commit only loses that turn's signals and never blocks cleanup.
    const signals = this.recallSignals.commit(run, status).catch(() => {
      this.logger.warn?.("memory: recall signal commit failed");
    });
    const commit = captured ? Promise.all([signals, captured]) : signals;
    this.signalCommits.add(commit);
    void commit.finally(() => this.signalCommits.delete(commit));
    try {
      await commit;
    } finally {
      this.ownMemory.end(run);
      this.sharing.endRun(run);
      await this.activeMemory.endRun(run);
    }
  }
  config(profileId) {
    const raw = this.getConfig();
    const providerConfig = this.projectProviderMetadata
      ? this.projectProviderMetadata(profileId, raw)
      : raw;
    const cfg = require("../active-memory-defaults").projectActiveMemoryDefaults(
      providerConfig,
      this.profiles().map((profile) => profile.id),
    );
    const selected =
      cfg.agents?.entries?.[profileId] ??
      cfg.agents?.list?.find((profile) => profile.id === profileId) ??
      {};
    return {
      ...cfg,
      agents: {
        ...cfg.agents,
        list: undefined,
        entries: {
          [profileId]: { ...selected, id: profileId, workspace: this.store.workspace(profileId) },
        },
      },
    };
  }
  dream(profileId, { signal, beforeWrite } = {}) {
    if (this.jobs.has(profileId)) return this.jobs.get(profileId);
    signal = AbortSignal.any([
      this.maintenance.controller.signal,
      this.profileSignal(profileId),
      ...(signal ? [signal] : []),
    ]);
    const host = this.host(profileId);
    const job = this.sourceAuthority.run(
      { profileId, stamp: this.sourceAuthorityStamp(profileId) },
      () =>
        host.runWithSourceEvidence(async () => {
          signal?.throwIfAborted();
          await host.pruneUnavailableLibraryCandidates();
          const cfg = this.config(profileId),
            config = core.resolveMemoryDeepDreamingConfig({
              cfg,
              pluginConfig: core.resolveMemoryDreamingPluginConfig(cfg),
            });
          let completionError;
          const result = await core.runShortTermDreamingPromotion({
            trigger: "heartbeat",
            agentId: profileId,
            workspaceDir: host.workspaceDir,
            cfg,
            config,
            logger: this.logger,
            subagent: this.complete
              ? {
                  complete: (request) =>
                    host.runWithDreamingCompletionSourceEvidence(request, async () => {
                      signal?.throwIfAborted();
                      host.rememberPromotionSources(request.message);
                      host.assertFileSources();
                      try {
                        const result = await this.complete(
                          {
                            profileId,
                            prompt: `${request.extraSystemPrompt || ""}\n\n${request.message}`,
                            model: request.model,
                            timeoutMs: request.timeoutMs,
                            signal,
                            assertCurrent: () => {
                              signal.throwIfAborted();
                              host.assertFileSources();
                            },
                          },
                          "memory_dreaming",
                        );
                        signal.throwIfAborted();
                        host.assertFileSources();
                        return result;
                      } catch (error) {
                        completionError ??= diagnosticCode(error);
                        throw error;
                      }
                    }),
                }
              : undefined,
          });
          signal?.throwIfAborted();
          host.assertFileSources();
          // Proof belongs to the exact output of one phase, never every file
          // touched by a sweep. Unknown inputs and prior diary paragraphs remain
          // unshared even when another phase has valid promotion candidates.
          for (const proof of host.phaseEvidenceSnapshot()) {
            if (proof.unresolved || !proof.sources.length) continue;
            try {
              this.store.registerReportEvidence(profileId, {
                path: proof.path,
                startLine: proof.startLine,
                endLine: proof.endLine,
                rangeHash: proof.rangeHash,
                sources: proof.sources,
              });
            } catch (error) {
              if (!["MEMORY_REPORT_EVIDENCE_INVALID", "MEMORY_SOURCE_CHANGED"].includes(error.code))
                throw error;
              // Sharing receipts are an additional publication boundary. An
              // oversized or already edited output gets no new sharing authority;
              // it does not undo a successful owner-only native sweep.
              this.logger.warn?.(
                `shoggoth-memory: shared report proof withheld [code=${error.code},phase=${proof.phase}]`,
              );
            }
          }
          if (result?.outcome?.degraded && !result.outcome.failed && completionError) {
            return { ...result, outcome: { ...result.outcome, errorCode: completionError } };
          }
          return result;
        }, beforeWrite),
    );
    this.jobs.set(profileId, job);
    void job
      .finally(() => {
        if (this.jobs.get(profileId) === job) this.jobs.delete(profileId);
      })
      .catch(() => {});
    return job;
  }
}

module.exports = { ShoggothMemoryService };
