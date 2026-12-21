"use strict";

const path = require("node:path");
const { AsyncLocalStorage } = require("node:async_hooks");
const { openDatabase, transaction } = require("../inspiration-database");
const { preparePrivateParent } = require("../private-file");
const { core } = require("./host.cjs");
const { memoryFactText } = require("./document-templates.cjs");
const { splitEntries } = require("./file-store.cjs");
const { MemorySourceFiles } = require("./source-files.cjs");
const { MemoryIndexEmbedding } = require("./index-embedding.cjs");
const { MemoryIndexRebuild } = require("./index-rebuild.cjs");
const { RecallTagIndex } = require("./recall-tag-index.cjs");
const { MemoryIndexSearch } = require("./index-search.cjs");
const { enrich, refresh: refreshFacts } = require("./fact-index.cjs");
const { planCjkQueryTerms, scoreCjkCandidate, cjkQueryVariants } = require("./cjk-query.cjs");

const MISSING_VECTOR = "(model='fts-only' OR length(embedding)=0)";
const REPAIR_LIMIT = 4;
const REPAIR_RETRY_MS = 60_000;

// Native Markdown chunks end at the next bullet, which would include the
// next record's opening marker. Keep storage delimiters out of the index,
// but pass each raw body (including annotations) to the native chunker.
function managedMarkdownParts(content) {
  const parts = [],
    lines = content.split("\n");
  let offset = 0;
  const handwritten = (end) => {
    const text = lines.slice(offset, end).join("\n");
    if (text.trim()) parts.push({ text, startLine: offset + 1 });
  };
  for (const entry of splitEntries(content)) {
    // Only whole-line delimiters can be removed without losing authored text.
    if (
      (entry.start && content[entry.start - 1] !== "\n") ||
      (entry.end < content.length && content[entry.end] !== "\n")
    )
      continue;
    handwritten(entry.startLine - 1);
    parts.push({ text: entry.raw, startLine: entry.startLine + 1 });
    offset = entry.endLine;
  }
  handwritten(lines.length);
  return parts;
}

// The SQL schema and all retrieval/ranking policies come from the pinned core.
// This owner supplies a derived local index and the Product embedding service.
class MemorySearchIndex {
  #triggerReads = new WeakMap();
  constructor({
    host,
    databasePath,
    sharedDatabase = false,
    embedding = null,
    embeddingRuntime,
    embeddingAdapterFactory,
    remoteEmbeddingResources,
    acquireLocalService,
    assertLocalEmbeddingConfig,
    runLocalEmbedding,
    getConfig = () => ({}),
    provenance = () => undefined,
    allow = () => true,
    withCandidateReadView = (read) => read(),
    withAsyncCandidateReadView,
    logger = console,
    recallSource,
    backgroundSync = typeof host.sessions?.subscribeChanges === "function",
  }) {
    this.host = host;
    this.agentId = host.profileId;
    this.workspaceDir = host.workspaceDir;
    this.databasePath = databasePath;
    this.sharedDatabase = sharedDatabase;
    this.embedding = embedding;
    this.embeddingRuntime = embeddingRuntime;
    this.embeddingAdapterFactory = embeddingAdapterFactory;
    this.remoteEmbeddingResources = remoteEmbeddingResources;
    this.acquireLocalService = acquireLocalService;
    this.assertLocalEmbeddingConfig = assertLocalEmbeddingConfig;
    this.runLocalEmbedding = runLocalEmbedding;
    this.embeddingExecutors = new Set();
    this.searchOwners = new Set();
    this.registry = new core.MemoryManagerRegistry();
    this.searches = new Set();
    this.mediaSnapshots = new Map();
    this.lifetime = new AbortController();
    this.closing = false;
    this.getConfig = getConfig;
    this.sourceFiles = new MemorySourceFiles(host, getConfig);
    this.provenanceFor = provenance;
    if (recallSource) this.autoRecall = new RecallTagIndex(this, recallSource);
    this.allow = allow;
    this.withCandidateReadView = withCandidateReadView;
    this.withAsyncCandidateReadView =
      withAsyncCandidateReadView ||
      ((signal, read) => {
        signal?.throwIfAborted();
        return withCandidateReadView(read);
      });
    this.candidateScope = new AsyncLocalStorage();
    this.logger = logger;
    this.backgroundSync = backgroundSync;
    this.db = null;
    this.model = embedding?.identity || "fts-only";
    this.fts = { enabled: true, available: true };
    this.settings = { store: { databasePath, fts: { tokenizer: "unicode61" } } };
    this.memoryFiles = null;
    this.memorySourceProvenanceRepairPending = false;
    this.tail = Promise.resolve();
    this.embeddingFailure = null;
    this.repairAfter = 0;
    this.repairOffset = 0;
    this.foregroundSyncs = 0;
    this.embeddingDimensions = undefined;
    this.activeEmbedding = null;
    this.providerIdentities = [];
    if (host.coordinationClosing && (host.searchIndex?.db || host.coordinationDatabases?.size))
      throw new Error("Previous memory index is still closing");
    host.coordinationClosing = false;
    host.searchIndex = this;
  }

  open() {
    if (this.db) return;
    this.host.assertWorkspace(this.workspaceDir);
    preparePrivateParent(this.databasePath, this.host.paths.trustedRoot);
    const db = this.sharedDatabase ? this.host.database.db : openDatabase(this.databasePath);
    try {
      const ftsSql =
        db.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(core.MEMORY_INDEX_FTS_TABLE)
          ?.sql || "";
      this.admitSchema(
        db,
        /tokenize\s*=\s*['"]trigram case_sensitive 0['"]/iu.test(ftsSql) ? "trigram" : "unicode61",
      );
      this.autoRecall?.setup(db);
      this.db = db;
    } catch (error) {
      if (!this.sharedDatabase) db.close();
      throw error;
    }
  }
  admitSchema(db, tokenizer) {
    if (!["unicode61", "trigram"].includes(tokenizer)) throw new Error("Invalid memory tokenizer");
    db.exec(
      core.buildMemoryIndexStrictSchema({
        embeddingCacheTable: core.MEMORY_EMBEDDING_CACHE_TABLE,
        includeEmbeddingCache: true,
      }),
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_memory_index_chunks_path_source ON memory_index_chunks(path,source,start_line)",
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_memory_vector_gaps ON memory_index_chunks(source,path) WHERE ${MISSING_VECTOR}`,
    );
    const tokenizeClause =
      tokenizer === "trigram" ? ", tokenize='trigram case_sensitive 0'" : ", tokenize='unicode61'";
    core.ensureMemoryChunkFtsSchema({ db, ftsTable: core.MEMORY_INDEX_FTS_TABLE, tokenizeClause });
    core.ensureMemoryPathFtsSchema({ db, tokenizeClause });
    db.exec("INSERT OR IGNORE INTO memory_index_state VALUES (1,0)");
  }
  close() {
    if (this.closePromise) return this.closePromise;
    clearTimeout(this.repairTimer);
    this.closing = true;
    this.host.coordinationClosing = true;
    this.lifetime.abort(
      Object.assign(new Error("Memory index closed"), { code: "MEMORY_EMBEDDING_CANCELLED" }),
    );
    this.closePromise = (async () => {
      await this.tail.catch(() => {});
      await this.autoRecall?.close();
      await Promise.allSettled([...this.searches]);
      await this.registry.closeAll();
      await Promise.all([...this.searchOwners].map((owner) => owner.close()));
      await Promise.all([...this.embeddingExecutors].map((executor) => executor.close()));
      await require("./index-coordination.cjs").waitForMemoryCoordination(this.host);
      if (this.db) {
        if (!this.sharedDatabase) this.db.close();
        this.db = null;
      }
    })();
    const closing = this.closePromise;
    closing.catch(() => {
      if (this.closePromise === closing) this.closePromise = null;
    });
    return this.closePromise;
  }
  async retireProviderOwner() {
    clearTimeout(this.repairTimer);
    this.repairTimer = null;
    this.repairAfter = this.repairOffset = 0;
    // Catalog publication has already fenced old credential bindings. Join
    // the native scoped close without acquiring or probing a new provider.
    await this.registry.closeForAgent({ agentId: this.agentId, purpose: "default" });
    if (!this.searchOwner || this.searchOwner.closed) {
      this.searchOwner = null;
      this.embeddingExecutor = null;
      this.activeEmbedding = null;
      this.embeddingFailure = null;
      this.mediaSnapshots.clear();
    }
  }
  withManagerOperation(action) {
    return this.host.run(action);
  }
  continueFactRefresh() {
    if (this.factTimer || this.closing || this.lifetime.signal.aborted) return;
    const db = this.db;
    this.factTimer = setTimeout(() => {
      this.factTimer = null;
      if (this.closing || this.lifetime.signal.aborted || this.db !== db) return;
      try {
        if (this.foregroundSyncs || refreshFacts(db, this.lifetime.signal))
          this.continueFactRefresh();
      } catch {
        /* A later authorized search can resume rebuilding. */
      }
    }, 100);
    this.factTimer.unref?.();
  }
  syncAdmitted() {
    return this.sync();
  }
  buildSourceFilter(prefix, sources = this.settings.searchSources || ["memory"]) {
    if (sources.some((source) => !["memory", "sessions"].includes(source)))
      throw new Error("Invalid memory search source");
    const column = prefix ? `${prefix}.source` : "source";
    return sources.length
      ? { sql: ` AND ${column} IN (${sources.map(() => "?").join(",")})`, params: sources }
      : { sql: " AND 0", params: [] };
  }

  withCandidateFilter(filter, action) {
    if (typeof filter !== "function" || typeof action !== "function")
      throw new TypeError("Invalid memory candidate filter");
    return this.candidateScope.run({ filter, admittedIds: null, admittedPaths: null }, action);
  }
  async prepareCandidateAdmission(signal) {
    const scope = this.candidateScope.getStore();
    if (!scope) return;
    scope.admittedIds = new Set();
    scope.admittedPaths = new Set();
    const first = new Set();
    const chunks = this.db.prepare(
      "SELECT id,path,source,start_line AS startLine,end_line AS endLine,text AS snippet FROM memory_index_chunks ORDER BY path,source,start_line,end_line,id",
    );
    await this.withAsyncCandidateReadView(signal, () => {
      for (const row of chunks.iterate()) {
        const key = `${row.source}:${row.path}`,
          isFirst = !first.has(key);
        first.add(key);
        if (!this.isCurrent(row)) continue;
        scope.admittedIds.add(row.id);
        if (isFirst) scope.admittedPaths.add(key);
      }
    });
  }
  constrainSourceFilter(base, alias, kind = "chunk") {
    if (!this.candidateScope.getStore()) return base;
    const prefix = alias ? `${alias}.` : "";
    this.db.function("shoggoth_shared_chunk_allowed", (id) =>
      Number(this.candidateScope.getStore()?.admittedIds?.has(id) === true),
    );
    this.db.function("shoggoth_shared_path_allowed", (source, relative) =>
      Number(this.candidateScope.getStore()?.admittedPaths?.has(`${source}:${relative}`) === true),
    );
    return {
      sql:
        (base?.sql || "") +
        (kind === "path"
          ? ` AND shoggoth_shared_path_allowed(${prefix}source,${prefix}path)=1`
          : ` AND shoggoth_shared_chunk_allowed(${prefix}id)=1`),
      params: base?.params || [],
    };
  }

  readCuratedCandidates(read, limit, activeProjectKeys) {
    if (!this.candidateScope.getStore()) return read(this.db, limit, activeProjectKeys);
    this.constrainSourceFilter({ sql: "", params: [] }, "chunk");
    const database = this.db;
    const view = new Proxy(database, {
      get(target, key) {
        if (key === "prepare")
          return (sql) =>
            target.prepare(
              sql.replace(/ where /iu, ' where shoggoth_shared_chunk_allowed("chunk"."id")=1 and '),
            );
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return read(view, limit, activeProjectKeys);
  }

  readSource(relative) {
    return this.sourceFiles.read(relative);
  }

  sessionPath(sessionId) {
    if (typeof sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(sessionId))
      throw new Error("Invalid Product session identity");
    return `sessions/${this.agentId}/${sessionId}.jsonl`;
  }
  sessionIdForPath(relative) {
    if (typeof relative !== "string") throw new Error("Invalid session source");
    const prefix = `sessions/${this.agentId}/`,
      id = relative.slice(prefix.length, -6);
    if (
      !relative.startsWith(prefix) ||
      !relative.endsWith(".jsonl") ||
      this.sessionPath(id) !== relative
    )
      throw new Error("Foreign session source");
    return id;
  }
  readIndexedSource(relative, source) {
    if (source === "memory") {
      const media = this.mediaSnapshots.get(relative);
      if (media) {
        if (!this.sourceFiles.snapshotCurrent(media, this.settings))
          throw Object.assign(new Error("Memory source changed"), {
            code: "MEMORY_SOURCE_CHANGED",
          });
        return media;
      }
      const value = this.readSource(relative);
      return { ...value, hash: core.hashText(value.text) };
    }
    if (source !== "sessions") throw new Error("Invalid memory source kind");
    const value = this.host.sessions.read(this.agentId, this.sessionIdForPath(relative));
    return {
      ...value,
      hash:
        value.revisionMs === undefined ? value.hash : `sqlite:${value.revisionMs}:${value.hash}`,
      text: value.content,
      mtime: value.mtimeMs,
    };
  }
  prepareSourceChunks(relative, sourceKind, source, options = {}) {
    const prepare = (content) =>
      core.prepareMemoryIndexChunks({
        entry: {
          path: relative,
          mtimeMs: source.mtime,
          ...(sourceKind === "sessions"
            ? { lineMap: source.lineMap, lineProvenance: source.lineProvenance }
            : {}),
        },
        source: sourceKind,
        content,
        pathClassification: {
          curatedRoot: /^(MEMORY|USER|memory)\.md$/.test(relative),
          originClass: "agent",
        },
        chunking: this.settings.chunking || { tokens: 400, overlap: 80 },
        ...(options.provider ? { provider: options.provider } : {}),
        hardMaxInputTokens: options.hardMaxInputTokens ?? 8192,
      }).chunks;
    if (sourceKind !== "memory") return prepare(source.text);
    // Keep the original file hash, path and line coordinates for validation.
    const content = memoryFactText(relative, source.text);
    let parts;
    if (/^(DREAMS|dreams)\.md$/u.test(relative)) parts = core.splitCuratedMarkdownEntries(content);
    else if (
      /^(MEMORY|USER)\.md$/u.test(relative) &&
      content.includes("<!-- shoggoth-memory-entry:")
    )
      parts = managedMarkdownParts(content);
    else return prepare(content);
    return parts.flatMap((part) =>
      prepare(part.text).map((chunk) => {
        const offset = part.startLine - 1;
        return {
          ...chunk,
          startLine: chunk.startLine + offset,
          endLine: chunk.endLine + offset,
          ...(chunk.entryStartLine !== undefined
            ? { entryStartLine: chunk.entryStartLine + offset }
            : {}),
          ...(chunk.entryEndLine !== undefined
            ? { entryEndLine: chunk.entryEndLine + offset }
            : {}),
        };
      }),
    );
  }
  resolveSettings() {
    const cfg = this.getConfig();
    // E5 is a named Product adapter, not the upstream `local` GGUF plugin.
    // Keep the established offline default when no explicit provider is selected.
    // Chinese and mixed text has no spaces. Trigram lets a short word match
    // inside a sentence; an explicitly configured tokenizer still wins.
    const search = cfg.memory?.search || {};
    const hostConfig = {
      ...cfg,
      memory: {
        ...cfg.memory,
        search: {
          provider: this.embedding ? "shoggoth-e5" : "none",
          ...search,
          store: { ...search.store, fts: { tokenizer: "trigram", ...search.store?.fts } },
        },
      },
    };
    const resolved = this.host.run(() => core.resolveMemorySearchConfig(hostConfig, this.agentId));
    if (
      resolved &&
      (!Number.isSafeInteger(resolved.query.maxResults) ||
        resolved.query.maxResults < 1 ||
        resolved.query.maxResults > 200 ||
        !Number.isFinite(resolved.query.minScore))
    )
      throw new TypeError("Invalid configured memory search limits");
    if (
      resolved &&
      resolved.provider !== "none" &&
      !this.embeddingAdapter(resolved.provider, cfg)
    ) {
      throw Object.assign(new Error("Memory embedding provider is not available"), {
        code: "MEMORY_EMBEDDING_PROVIDER_UNAVAILABLE",
      });
    }
    return { resolved, stamp: this.configStamp(cfg) };
  }
  usesNativeProvider(settings = this.settings) {
    return Boolean(settings && !["none", "shoggoth-e5"].includes(settings.provider));
  }
  registeredEmbeddingAdapters() {
    return [
      "shoggoth-e5",
      "local",
      "openai",
      "gemini",
      "mistral",
      "voyage",
      "ollama",
      "openai-compatible",
    ]
      .map((id) => this.embeddingAdapter(id))
      .filter(Boolean);
  }
  embeddingAdapter(id, cfg = this.getConfig()) {
    if (id === "local") {
      if (
        typeof this.acquireLocalService !== "function" ||
        typeof this.assertLocalEmbeddingConfig !== "function" ||
        typeof this.runLocalEmbedding !== "function"
      )
        return undefined;
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      return (this.localAdapter ||= {
        ...core.llamaCppEmbeddingProviderAdapter,
        create: async (options) => {
          const stamp = this.embeddingExecutor.stamp;
          this.assertLocalConfig(stamp);
          const result = await this.runLocalEmbedding(
            {
              agentId: this.agentId,
              options,
              signal: core.memoryEmbeddingExecutionSignal(),
              prepare: false,
            },
            () => core.llamaCppEmbeddingProviderAdapter.create(options),
          );
          if (!result.provider) return result;
          const provider = result.provider;
          const admitted = Object.create(
            Object.getPrototypeOf(provider),
            Object.getOwnPropertyDescriptors(provider),
          );
          for (const method of ["embed", "embedBatch"])
            Object.defineProperty(admitted, method, {
              configurable: true,
              enumerable: true,
              writable: true,
              value: (input, request) => {
                this.assertLocalConfig(stamp);
                return this.runLocalEmbedding(
                  { agentId: this.agentId, options, signal: request?.signal, prepare: true },
                  () => provider[method](input, request),
                );
              },
            });
          return { ...result, provider: admitted };
        },
      });
    }
    if (id !== "shoggoth-e5") {
      const adapters = {
        openai: core.openAiMemoryEmbeddingProviderAdapter,
        gemini: core.geminiMemoryEmbeddingProviderAdapter,
        mistral: core.mistralMemoryEmbeddingProviderAdapter,
        voyage: core.voyageMemoryEmbeddingProviderAdapter,
        ollama: core.ollamaMemoryEmbeddingProviderAdapter,
        "openai-compatible": core.openAICompatibleEmbeddingProviderAdapter,
      };
      // The fixed pure alias resolver runs only after exact adapter lookup.
      // It reads admitted Product metadata and never discovers global plugins.
      const adapter =
        adapters[id] || adapters[core.resolveConfiguredGenericEmbeddingProviderId(id, cfg)];
      if (!adapter) return undefined;
      if (this.remoteEmbeddingResources)
        return this.remoteEmbeddingResources.resolveAdapter({
          agentId: this.agentId,
          providerId: id,
          adapter,
        });
      return {
        ...adapter,
        create: async () => {
          throw Object.assign(new Error("Memory provider owner resources are not available"), {
            code: "MEMORY_EMBEDDING_CREDENTIAL_REQUIRED",
          });
        },
      };
    }
    if (this.e5Adapter) return this.e5Adapter;
    const resource = {
      id,
      transport: "local",
      defaultModel: "intfloat/multilingual-e5-small",
      resolveIndexIdentity: () => ({
        model: this.embedding?.identity || "intfloat/multilingual-e5-small",
        cacheKeyData: this.embeddingRuntime?.cacheKeyData,
        aliases: this.embeddingRuntime?.indexIdentityAliases,
      }),
      create: async () => {
        const executor = this.embeddingExecutor;
        if (!executor?.provider)
          throw Object.assign(new Error("Product E5 embedding service is unavailable"), {
            code: "MEMORY_EMBEDDING_UNAVAILABLE",
          });
        executor.assertCurrent();
        let retired = false;
        const invoke = (action) => {
          if (retired)
            throw Object.assign(new Error("Memory provider handle is retired"), {
              code: "MEMORY_SCOPE_REVOKED",
            });
          executor.assertCurrent();
          return action();
        };
        return {
          provider: {
            id,
            model: executor.provider.model,
            embed: (text, options) => invoke(() => executor.provider.embed(text, options)),
            embedBatch: (inputs, options) =>
              invoke(() => executor.provider.embedBatch(inputs, options)),
            // E5 belongs to the Service. This handle owns only its admitted calls;
            // retirement drains actual work without stopping the shared worker.
            close: async () => {
              retired = true;
              await Promise.allSettled([...executor.pending]);
            },
          },
          runtime: executor.providerRuntime,
        };
      },
    };
    // This trusted Node resource seam is for isolated provider ownership
    // fixtures, while local GGUF requires its managed resources above.
    const adapter = this.embeddingAdapterFactory
      ? this.embeddingAdapterFactory(resource)
      : resource;
    if (
      !adapter ||
      adapter.id !== id ||
      adapter.transport !== "local" ||
      typeof adapter.create !== "function"
    ) {
      throw new TypeError("Invalid local memory embedding adapter resource");
    }
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    return (this.e5Adapter = adapter);
  }
  localIdentity(cfg = this.getConfig(), settings = this.settings) {
    return this.host.run(() =>
      core.llamaCppEmbeddingProviderAdapter.resolveIndexIdentity({
        config: cfg,
        provider: "local",
        model: settings.model,
        fallback: "none",
        local: settings.local,
        ...(typeof settings.outputDimensionality === "number"
          ? { dimensions: settings.outputDimensionality }
          : {}),
      }),
    );
  }
  assertLocalConfig(stamp) {
    this.assertConfig(stamp);
    if (
      typeof this.acquireLocalService !== "function" ||
      typeof this.assertLocalEmbeddingConfig !== "function" ||
      typeof this.runLocalEmbedding !== "function"
    ) {
      throw Object.assign(new Error("Managed local embedding resources are not available"), {
        code: "MEMORY_EMBEDDING_PROVIDER_UNAVAILABLE",
      });
    }
    this.assertLocalEmbeddingConfig({
      config: this.getConfig(),
      agentId: this.agentId,
      settings: this.settings,
      identity: this.localIdentity(),
    });
  }
  nativeIdentity(settings = this.settings, cfg = this.getConfig()) {
    return this.host.run(() =>
      core.resolveEmbeddingProviderIndexIdentity({
        config: cfg,
        ...core.resolveMemoryPrimaryProviderRequest({ settings }),
      }),
    );
  }
  configStamp(cfg = this.getConfig()) {
    return JSON.stringify([
      cfg,
      Boolean(this.embedding),
      this.embedding?.identity ?? null,
      this.embeddingRuntime?.cacheKeyData,
      this.embeddingRuntime?.indexIdentityAliases,
      this.remoteEmbeddingResources?.capture(this.agentId) ?? null,
    ]);
  }
  assertConfig(stamp) {
    this.lifetime.signal.throwIfAborted();
    this.host.assertCurrent();
    if (this.configStamp() !== stamp)
      throw Object.assign(new Error("Memory configuration changed during indexing"), {
        code: "MEMORY_CONFIG_CHANGED",
      });
  }

  sync({
    signal,
    force = false,
    nativeParams,
    owner,
    expectedConfigStamp,
    foreground = false,
  } = {}) {
    // Only optional backfill yields to a read. Ordinary source freshness and
    // mandatory schema/provider changes remain serialized ahead of it.
    if (foreground) {
      this.foregroundSyncs++;
      if (!signal?.aborted) this.backgroundRepair?.abort();
    }
    signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    const next = this.tail
      .catch(() => {})
      .then(() => {
        signal.throwIfAborted();
        if (expectedConfigStamp !== undefined) this.assertConfig(expectedConfigStamp);
        return this.host.run(() => this.syncFiles(signal, force, nativeParams, owner));
      })
      .then((result) => {
        this.autoRecall?.schedule();
        if (this.backgroundSync && !this.closing) {
          this.searchOwner?.startBackground();
          this.scheduleVectorRepair();
        }
        return result;
      })
      .finally(() => {
        if (foreground) this.foregroundSyncs--;
      });
    this.tail = next;
    // Abort the caller promptly while the admitted operation still owns its
    // shadow and published connections until physical provider work drains.
    let removeAbort;
    const cancelled = new Promise((_, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      removeAbort = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) onAbort();
    });
    return Promise.race([next, cancelled]).finally(removeAbort);
  }

  async syncFiles(signal, force = false, nativeParams, owner) {
    this.open();
    const { resolved, stamp } = this.resolveSettings();
    this.settings = {
      ...this.settings,
      ...(resolved || {
        provider: "none",
        cache: { enabled: false },
        chunking: { tokens: 400, overlap: 80 },
        multimodal: { enabled: false, modalities: [], maxFileBytes: 10 * 1024 * 1024 },
      }),
      enabled: Boolean(resolved),
      sources: resolved?.sources || [],
      searchSources: resolved?.searchSources || [],
    };
    // A retired background caller cannot acquire a replacement while its own
    // active manager operation is waiting for this sync; that would close and
    // then wait on itself. The Service's independent config notification owns
    // fresh acquisition and publication for the new configuration.
    owner?.assertCurrent();
    await this.configureIndex(resolved, stamp);
    this.assertConfig(stamp);
    if (!resolved) return;
    if (this.usesNativeProvider(resolved)) {
      await core.withMemoryEmbeddingExecution(
        {
          signal: AbortSignal.any([signal, this.embeddingExecutor.lifetime.signal]),
          assertCurrent: () => this.assertConfig(stamp),
        },
        () => this.searchOwner.prepareNativeProvider(),
      );
      this.configurePublication(resolved, stamp);
    }
    owner?.assertCurrent();
    if (nativeParams?.reason === "watch") this.embeddingExecutor.dirty = true;
    if (["product-session-reconcile", "session-startup-catchup"].includes(nativeParams?.reason)) {
      // A foreground freshness pass may have consumed flags while this
      // background request waited in the Product queue. Restore its admitted
      // withdrawal fact at physical execution, after that older pass finishes.
      this.embeddingExecutor.sessionsDirty =
        this.embeddingExecutor.sessionsFullRetryDirty =
        this.embeddingExecutor.sessionsReconcileDirty =
          true;
    }
    const targeted = core.hasTargetedSessionSyncParams(nativeParams);
    if (
      (force && !targeted) ||
      this.needsRebuild ||
      this.rebuildRetryState?.memoryFullRetryDirty ||
      this.rebuildRetryState?.sessionsFullRetryDirty
    ) {
      if (
        this.settings.provider !== "none" &&
        !this.activeEmbedding &&
        this.db.prepare("SELECT 1 FROM memory_index_chunks WHERE model<>'fts-only' LIMIT 1").get()
      ) {
        if (this.usesNativeProvider(resolved))
          this.searchOwner.resetProviderInitializationForRetry();
        throw Object.assign(
          new Error(
            "Configured memory embedding provider is unavailable; existing vectors are retained",
          ),
          { code: "MEMORY_EMBEDDING_UNAVAILABLE" },
        );
      }
      try {
        await new MemoryIndexRebuild(this, [], stamp, signal).run(nativeParams);
      } catch (error) {
        signal?.throwIfAborted();
        this.assertConfig(stamp);
        // Retain existing semantic generations. Fresh and already-keyword-only
        // indexes can remain available while the embedding provider recovers.
        if (
          this.db
            .prepare("SELECT 1 FROM memory_index_chunks WHERE model<>'fts-only' LIMIT 1")
            .get() ||
          (!/^E5_[A-Z0-9_]+$/.test(error.code || "") &&
            ![
              "MEMORY_EMBEDDING_INVALID",
              "MEMORY_EMBEDDING_UNAVAILABLE",
              "MEMORY_EMBEDDING_OPERATION_FAILED",
            ].includes(error.code))
        ) {
          if (error.code === "MEMORY_EMBEDDING_OPERATION_FAILED")
            throw Object.assign(new Error("Memory embedding provider is unavailable"), {
              code: "MEMORY_EMBEDDING_UNAVAILABLE",
            });
          throw error;
        }
        if (error.code === "MEMORY_EMBEDDING_OPERATION_FAILED")
          throw Object.assign(new Error("Memory embedding provider is unavailable"), {
            code: "MEMORY_EMBEDDING_UNAVAILABLE",
          });
        this.embeddingFailure = error.code;
        await new MemoryIndexRebuild(this, [], stamp, signal, { forceFtsOnly: true }).run(
          nativeParams,
        );
      }
      return;
    }
    if (this.usesNativeProvider(resolved)) {
      try {
        await new MemoryIndexRebuild(this, [], stamp, signal).run(nativeParams, {
          force: false,
          freshness: !owner,
        });
      } catch (error) {
        signal?.throwIfAborted();
        this.assertConfig(stamp);
        if (error.code === "MEMORY_EMBEDDING_OPERATION_FAILED")
          throw Object.assign(new Error("Memory embedding provider is unavailable"), {
            code: "MEMORY_EMBEDDING_UNAVAILABLE",
          });
        throw error;
      }
      return;
    }
    const sourceOptions = {
      params: nativeParams,
      freshness: !owner,
      progress: nativeParams?.progress
        ? this.embeddingExecutor.createSyncProgress(nativeParams.progress)
        : undefined,
      shouldSyncMemory: !owner || owner.dirty || nativeParams?.reason === "search-bootstrap",
      shouldSyncSessions: !owner || owner.shouldSyncSessions(nativeParams, false),
    };
    try {
      await this.embeddingExecutor.syncSources(signal, sourceOptions);
    } catch (error) {
      signal?.throwIfAborted();
      this.assertConfig(stamp);
      if (
        !/^E5_[A-Z0-9_]+$/.test(error.code || "") &&
        ![
          "MEMORY_EMBEDDING_INVALID",
          "MEMORY_EMBEDDING_UNAVAILABLE",
          "MEMORY_EMBEDDING_OPERATION_FAILED",
        ].includes(error.code)
      )
        throw error;
      if (error.code === "MEMORY_EMBEDDING_OPERATION_FAILED")
        error = Object.assign(new Error("Memory embedding provider is unavailable"), {
          code: "MEMORY_EMBEDDING_UNAVAILABLE",
        });
      this.embeddingFailure = error.code;
      // Native source state skips successes already published by this pass.
      await this.embeddingExecutor.syncSources(signal, { ...sourceOptions, forceFtsOnly: true });
      return;
    }
    if (
      targeted ||
      this.settings.provider !== "shoggoth-e5" ||
      !this.activeEmbedding ||
      (this.foregroundSyncs && this.backgroundSync) ||
      this.repairAfter > this.host.database.now() ||
      !this.hasMissingVectors()
    )
      return;
    const controller = new AbortController();
    this.backgroundRepair = controller;
    try {
      await this.repairVectors(AbortSignal.any([signal, controller.signal]), stamp);
    } catch (error) {
      signal.throwIfAborted();
      this.assertConfig(stamp);
      if (controller.signal.aborted) return;
      if (
        !/^E5_[A-Z0-9_]+$/.test(error.code || "") &&
        ![
          "MEMORY_EMBEDDING_INVALID",
          "MEMORY_EMBEDDING_UNAVAILABLE",
          "MEMORY_EMBEDDING_OPERATION_FAILED",
        ].includes(error.code)
      )
        throw error;
      // Existing rows remain readable. A failed repair must never republish
      // them as lexical-only or retry on every foreground search.
      this.repairAfter = this.host.database.now() + REPAIR_RETRY_MS;
      this.embeddingFailure = error.code;
    } finally {
      this.backgroundRepair = null;
    }
  }

  publishedDatabase() {
    if (this.db) return this.db;
    const db = this.sharedDatabase && this.host.database.db;
    return db &&
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='memory_index_chunks'")
        .get()
      ? db
      : null;
  }
  hasMissingVectors() {
    return Boolean(
      this.publishedDatabase()
        ?.prepare(`SELECT 1 FROM memory_index_chunks WHERE ${MISSING_VECTOR} LIMIT 1`)
        .get(),
    );
  }
  vectorCoverage() {
    return (
      this.publishedDatabase()
        ?.prepare(`SELECT count(*) AS total,count(*) FILTER (WHERE ${MISSING_VECTOR}) AS pending
      FROM memory_index_chunks`)
        .get() ?? { total: 0, pending: 0 }
    );
  }

  semanticStatus() {
    const partial = this.settings.provider !== "none" && this.hasMissingVectors();
    return { status: this.embeddingFailure || partial ? "fallback" : "ready", modelId: this.model };
  }

  scheduleVectorRepair() {
    if (
      this.repairTimer ||
      this.settings.provider !== "shoggoth-e5" ||
      !this.activeEmbedding ||
      !this.hasMissingVectors()
    )
      return;
    const stamp = this.embeddingExecutor.stamp;
    const delay =
      this.needsRebuild && this.embeddingFailure
        ? REPAIR_RETRY_MS
        : Math.max(1000, this.repairAfter - this.host.database.now());
    this.repairTimer = setTimeout(() => {
      this.repairTimer = null;
      if (this.closing) return;
      void core
        .runInMemoryBackgroundContext(() => this.sync({ expectedConfigStamp: stamp }))
        .catch(() => {
          if (!this.closing) this.logger.warn?.("memory: pending vector repair deferred");
        });
    }, delay);
    this.repairTimer.unref?.();
  }

  // Content hashes deliberately survive lexical fallback. Re-read only pending
  // sources using current authority and republish through the same per-source
  // transaction as normal indexing. Never seed new vectors from old chunk text.
  async repairVectors(signal, stamp) {
    const query = this.db.prepare(`SELECT c.source,c.path,s.hash FROM
      (SELECT DISTINCT source,path FROM memory_index_chunks WHERE ${MISSING_VECTOR}) c
      JOIN memory_index_sources s USING (source,path)
      ORDER BY CASE WHEN c.path IN ('USER.md','MEMORY.md') THEN 0
        WHEN c.source='memory' AND c.path NOT LIKE 'memory/dreaming/%' THEN 1
        WHEN c.source='sessions' THEN 2 ELSE 3 END, c.path,c.source LIMIT ? OFFSET ?`);
    // Repaired paths leave the result set. Advance only past deferred paths
    // so a single persistently bad input cannot starve later sources.
    let pending = query.all(REPAIR_LIMIT, this.repairOffset);
    if (!pending.length && this.repairOffset) {
      this.repairOffset = 0;
      pending = query.all(REPAIR_LIMIT, 0);
    }
    let repaired = 0;
    for (const { source: kind, path: relative, hash } of pending) {
      signal.throwIfAborted();
      this.assertConfig(stamp);
      if (!this.settings.sources.includes(kind)) {
        this.repairOffset++;
        continue;
      }
      const snapshot =
        kind === "memory"
          ? await this.sourceFiles.readForIndexing(relative, this.settings)
          : await this.withAsyncCandidateReadView(signal, () =>
              this.readIndexedSource(relative, kind),
            );
      if (!snapshot || snapshot.hash !== hash) {
        this.repairOffset++;
        continue;
      }
      try {
        await this.embeddingExecutor.indexSources([{ kind, relative, snapshot }], signal);
      } catch (error) {
        if (!signal.aborted) this.repairOffset++;
        throw error;
      }
      repaired++;
    }
    this.repairAfter = repaired ? 0 : this.host.database.now() + REPAIR_RETRY_MS;
    if (repaired) await this.embeddingExecutor.pruneEmbeddingCacheIfNeeded();
  }

  validEmbedding(value) {
    return (
      Array.isArray(value) &&
      value.length <= 16_384 &&
      core.isValidMemoryEmbedding(value, this.embeddingDimensions)
    );
  }

  async configureIndex(resolved, stamp) {
    this.assertConfig(stamp);
    if (!resolved) {
      // Upstream disables acquisition when the resolver returns null. Drain
      // the existing native scope and retain its derived data for re-enabling;
      // disabled policy does not construct even a providerless manager.
      await this.registry.closeForAgent({ agentId: this.agentId, purpose: "default" });
      this.assertConfig(stamp);
      this.searchOwner = null;
      this.embeddingExecutor = null;
      this.activeEmbedding = null;
      this.embeddingFailure = null;
      this.mediaSnapshots.clear();
      return;
    }
    const tokenizer = resolved?.store.fts.tokenizer || "unicode61";
    if (!["unicode61", "trigram"].includes(tokenizer)) throw new Error("Invalid memory tokenizer");
    this.settings.store = {
      ...this.settings.store,
      databasePath: this.databasePath,
      fts: { tokenizer },
    };
    const providerRequirement = core.resolveMemoryEmbeddingProviderRequirement({
      cfg: this.getConfig(),
      agentId: this.agentId,
      settings: this.settings,
    });
    const cacheKey = core.resolveMemoryIndexManagerCacheKey({
      agentId: this.agentId,
      workspaceDir: this.workspaceDir,
      settings: this.settings,
      providerRequirement,
      purpose: "default",
      acquireLocalService: this.acquireLocalService,
    });
    const searchOwner = await this.registry.acquire(
      { agentId: this.agentId, purpose: "default" },
      {
        prepare: () => {
          this.assertConfig(stamp);
          return {
            key: cacheKey,
            reuse: (current) =>
              current.stamp === stamp &&
              !current.closing &&
              !current.closed &&
              !current.executor.closed,
            create: async () => {
              // Native acquisition joins the old scope's physical retirement
              // before this callback can install any replacement resource.
              this.assertConfig(stamp);
              this.configurePublication(resolved, stamp);
              this.mediaSnapshots.clear();
              const embedding = resolved.provider === "shoggoth-e5" ? this.activeEmbedding : null;
              const executor = new MemoryIndexEmbedding(this, {
                stamp,
                runtime: embedding ? this.embeddingRuntime : undefined,
                provider: embedding
                  ? {
                      id: "shoggoth-e5",
                      model: this.model,
                      embed: (text, options) => embedding.encode(text, "query", options),
                      embedBatch: async (inputs, options) => {
                        const vectors = [];
                        for (const input of inputs) {
                          options?.signal?.throwIfAborted();
                          this.assertConfig(stamp);
                          core.assertMemoryEmbeddingRequestCurrent();
                          vectors.push(await embedding.encode(input, "passage", options));
                        }
                        return vectors;
                      },
                    }
                  : null,
              });
              this.embeddingExecutor = executor;
              this.embeddingExecutors.add(executor);
              try {
                const current = new MemoryIndexSearch(this, stamp, {
                  registry: this.registry,
                  cacheKey,
                });
                this.searchOwners.add(current);
                return current;
              } catch (error) {
                await executor.close();
                this.embeddingExecutors.delete(executor);
                if (this.embeddingExecutor === executor) this.embeddingExecutor = null;
                throw error;
              }
            },
          };
        },
      },
    );
    this.assertConfig(stamp);
    this.searchOwner = searchOwner;
    this.embeddingExecutor = searchOwner.executor;
    // Publication identity must be inspected on every pass, including native
    // manager reuse after a rebuild changed the published metadata.
    this.configurePublication(resolved, stamp);
  }

  configurePublication(resolved, stamp) {
    this.assertConfig(stamp);
    const native = this.usesNativeProvider(resolved),
      configuredIdentity = native ? this.nativeIdentity(resolved) : null;
    const nativeExecutor =
      native && this.embeddingExecutor?.stamp === stamp && !this.embeddingExecutor.closed
        ? this.embeddingExecutor
        : null;
    this.activeEmbedding = native
      ? nativeExecutor?.provider || null
      : resolved?.provider === "shoggoth-e5"
        ? this.embedding
        : null;
    const provider = native
      ? nativeExecutor?.provider ||
        configuredIdentity?.provider || { id: resolved.provider, model: resolved.model }
      : this.activeEmbedding
        ? { id: resolved.provider, model: this.activeEmbedding.identity }
        : null;
    this.model = provider?.model || "fts-only";
    if (!native)
      this.embeddingFailure =
        resolved?.provider === "shoggoth-e5" && !this.activeEmbedding
          ? "MEMORY_EMBEDDING_UNAVAILABLE"
          : null;
    const runtime = native
      ? nativeExecutor?.providerRuntime
      : this.activeEmbedding
        ? this.embeddingRuntime
        : null;
    this.providerIdentities = core.resolveMemoryIndexProviderIdentities({
      provider,
      cacheKeyData: runtime?.cacheKeyData || configuredIdentity?.cacheKeyData,
      aliases: runtime?.indexIdentityAliases || configuredIdentity?.aliases,
    });
    const identity = JSON.stringify(this.providerIdentities);
    const tokenizer = resolved?.store.fts.tokenizer || "unicode61";
    if (!["unicode61", "trigram"].includes(tokenizer)) throw new Error("Invalid memory tokenizer");
    const previous = this.db
      .prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-provider-identity'")
      .get()?.value;
    this.publicationIdentity = identity;
    this.publicationPolicy = JSON.stringify([
      this.settings.sources,
      this.settings.chunking,
      resolved?.extraPaths || [],
      this.settings.multimodal,
      tokenizer,
    ]);
    const indexIdentity = core.resolveMemoryIndexIdentityState({
      meta: core.readMemoryIndexMetadata(this.db).meta,
      provider: provider ? { id: provider.id, model: provider.model } : null,
      providerKey: this.providerIdentities[0].providerKey,
      providerAliases: this.providerIdentities.slice(1),
      configuredSources: core.resolveConfiguredSourcesForMeta(this.settings.sources),
      configuredScopeHash: core.resolveConfiguredScopeHash({
        workspaceDir: this.workspaceDir,
        extraPaths: resolved?.extraPaths,
        multimodal: this.settings.multimodal,
      }),
      chunkTokens: this.settings.chunking.tokens,
      chunkOverlap: this.settings.chunking.overlap,
      vectorReady: false,
      hasIndexedChunks: Boolean(this.db.prepare("SELECT 1 FROM memory_index_chunks LIMIT 1").get()),
      ftsTokenizer: tokenizer,
    });
    this.needsRebuild =
      this.db.prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-index-format'").get()
        ?.value !== "5" ||
      indexIdentity.status !== "valid" ||
      (this.db
        .prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-managed-entry-policy'")
        .get()?.value !== "1" &&
        Boolean(
          this.db
            .prepare(
              "SELECT 1 FROM memory_index_chunks WHERE source='memory' AND path IN ('MEMORY.md','USER.md') AND instr(text,'shoggoth-memory-entry') LIMIT 1",
            )
            .get(),
        )) ||
      (Boolean(
        this.db
          .prepare(
            "SELECT 1 FROM memory_index_sources WHERE path IN ('DREAMS.md','dreams.md') LIMIT 1",
          )
          .get(),
      ) &&
        this.db
          .prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-root-report-policy'")
          .get()?.value !== "1");
    const dimensions = Number(
      this.db
        .prepare("SELECT value FROM memory_index_meta WHERE key='shoggoth-vector-dimensions'")
        .get()?.value,
    );
    this.embeddingDimensions =
      previous === identity &&
      Number.isSafeInteger(dimensions) &&
      dimensions > 0 &&
      dimensions <= 16_384
        ? dimensions
        : undefined;
    this.settings.store = {
      ...this.settings.store,
      databasePath: this.databasePath,
      fts: { tokenizer },
    };
  }

  writePublicationMetadata(dimensions) {
    const write = this.db.prepare("INSERT OR REPLACE INTO memory_index_meta VALUES (?,?)");
    write.run("shoggoth-index-format", "5");
    write.run("shoggoth-managed-entry-policy", "1");
    write.run("shoggoth-root-report-policy", "1");
    write.run("shoggoth-provider-identity", this.publicationIdentity);
    write.run("shoggoth-index-policy", this.publicationPolicy);
    if (dimensions) write.run("shoggoth-vector-dimensions", String(dimensions));
    else
      this.db.prepare("DELETE FROM memory_index_meta WHERE key='shoggoth-vector-dimensions'").run();
  }

  async keywordWorker(query, signal, includeIndexState = false) {
    signal?.throwIfAborted();
    const body = await this.keywordBody(query.body, signal);
    const paths = await core.searchPathKeyword({
      ...query.path,
      sourceFilter: this.constrainSourceFilter(
        query.path.sourceFilter,
        query.path.pathFtsTable,
        "path",
      ),
      db: this.db,
    });
    signal?.throwIfAborted();
    this.host.assertCurrent();
    const admitted = new Set(
      (await this.admitCandidates([...body, ...paths], signal)).map((result) => result.id),
    );
    return {
      kind: "keyword",
      body: { rows: body.filter((result) => admitted.has(result.id)) },
      path: { rows: paths.filter((result) => admitted.has(result.id)) },
      ...(includeIndexState ? { indexState: core.readMemoryRetrievalIndexState(this.db) } : {}),
      ...(query.includeRecallMetadata
        ? { recallData: this.recallMetadata({ candidates: [...body, ...paths] }) }
        : {}),
    };
  }

  // Records own recall signals that a completed user turn proved (see
  // RecallSignals); the search itself never records. Stale results drop out.
  async recordRecallSignals({ questionKey, results, nowMs, isCurrent, normalizeSnippet }) {
    if (!questionKey || !results.length) return;
    await this.host.run(async () => {
      await this.host.pruneUnavailableLibraryCandidates();
      const current = (
        await this.withAsyncCandidateReadView(this.lifetime.signal, () => results.filter(isCurrent))
      ).map((result) => ({ ...result, snippet: normalizeSnippet(result.snippet) }));
      if (current.length)
        await core.recordShortTermRecalls({
          workspaceDir: this.workspaceDir,
          query: questionKey,
          results: current,
          nowMs,
        });
    });
  }

  // A short CJK word sits inside a long unsegmented token. The trigram index
  // finds it as a substring, but the upstream score cannot see it. Search each
  // planned term as well and score candidates by coverage; limits, sources,
  // permissions and final ranking stay with the pinned core and the host.
  async keywordBody(params, signal) {
    const search = (request) =>
      core.searchKeyword({
        ...request,
        sourceFilter: this.constrainSourceFilter(request.sourceFilter, undefined),
        db: this.db,
      });
    const rows = await search(params);
    const terms = params.ftsTokenizer === "trigram" ? planCjkQueryTerms(params.query) : [];
    if (!terms.length) return rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const term of new Set(terms.flatMap(cjkQueryVariants))) {
      signal?.throwIfAborted();
      for (const row of await search({ ...params, query: term, rankingQuery: term }))
        if (!byId.has(row.id)) byId.set(row.id, row);
    }
    const text = this.db.prepare("SELECT text FROM memory_index_chunks WHERE id=?");
    return [...byId.values()]
      .map((row) => {
        const score = scoreCjkCandidate(text.get(row.id)?.text, terms);
        return score > row.score ? { ...row, score } : row;
      })
      .sort((left, right) => right.score - left.score)
      .slice(0, params.limit);
  }

  async admitCandidates(candidates, signal = this.lifetime.signal) {
    if (!candidates.length) return candidates;
    const metadata = this.recallMetadata({ candidates }, true).rows;
    return this.withAsyncCandidateReadView(signal, () => {
      const admitted = candidates.filter((result) => {
        const projectKey = metadata.get(result.id)?.project_key;
        return this.isCurrent({
          ...result,
          ...(typeof projectKey === "string" ? { projectKey } : {}),
        });
      });
      this.autoRecall?.admit(admitted, metadata);
      return admitted;
    });
  }

  recallMetadata({ candidates }, declaredOnly = false) {
    const hints = this.autoRecall;
    const rows = new Map(),
      sourceMtimes = { memory: new Map(), sessions: new Map() };
    const get =
      this.db.prepare(`SELECT ${hints?.columns ?? "c.id"},m.importance,m.triggers,m.project_key,p.origin_class,p.session_kind,p.observed_at,p.supersedes_key,s.mtime
        FROM memory_index_chunks c LEFT JOIN memory_index_chunk_recall_metadata m ON m.chunk_id=c.id
        LEFT JOIN memory_index_chunk_provenance p ON p.chunk_id=c.id
        LEFT JOIN memory_index_sources s ON s.path=c.path AND s.source=c.source ${hints?.join ?? ""} WHERE c.id=?`);
    for (const candidate of candidates) {
      const row = get.get(candidate.id);
      if (!row) continue;
      if (!declaredOnly) hints?.apply(row);
      rows.set(candidate.id, {
        ...row,
        provenance: {
          originClass: row.origin_class,
          sessionKind: row.session_kind,
          observedAt: row.observed_at,
          ...(row.supersedes_key ? { supersedesKey: row.supersedes_key } : {}),
        },
      });
      sourceMtimes[candidate.source].set(candidate.path, row.mtime);
    }
    return { rows, sourceMtimes };
  }

  isCurrent(result, expectedHash) {
    this.host.assertCurrent();
    if (
      !["memory", "sessions"].includes(result.source) ||
      this.candidateScope.getStore()?.filter(result) === false ||
      !this.allow(result)
    )
      return false;
    const indexed = this.db
      .prepare("SELECT hash FROM memory_index_sources WHERE path=? AND source=?")
      .get(result.path, result.source);
    if (!indexed || (expectedHash !== undefined && expectedHash !== indexed.hash)) return false;
    try {
      return indexed?.hash === this.readIndexedSource(result.path, result.source).hash;
    } catch (error) {
      if (
        [
          "ENOENT",
          "ENOTDIR",
          "MEMORY_PATH_NOT_ALLOWED",
          "MEMORY_SOURCE_CHANGED",
          "MEMORY_SESSION_REVOKED",
          "CONVERSATION_EVENT_NOT_FOUND",
        ].includes(error.code)
      )
        return false;
      throw error;
    }
  }

  currentCandidates(results, identities = null) {
    if (!results.length) return results;
    return this.withCandidateReadView(() =>
      results.filter(
        (result) =>
          (!identities || identities.has(result)) &&
          this.isCurrent(result, identities?.get(result)),
      ),
    );
  }

  verifyCandidates(results, signal, read) {
    signal?.throwIfAborted();
    if (!results.length) return read(results);
    return this.withAsyncCandidateReadView(signal, () => read(this.currentCandidates(results)));
  }

  // The fast lane immediately reads the same index twice (curated triggers
  // and lexical hits). Only these two reads can use this preflight receipt.
  // A file proof cannot certify external libraries or conversation history.
  async prepareTriggerRead(signal, proof) {
    const stamp = this.configStamp();
    const ready = this.sync({ signal, foreground: true });
    const tail = this.tail;
    await ready;
    const { sources, extraPaths, multimodal, provider } = this.settings;
    if (
      tail !== this.tail ||
      !this.searchOwner ||
      !proof ||
      !sources?.includes("memory") ||
      extraPaths?.length ||
      multimodal?.enabled ||
      !["none", "shoggoth-e5"].includes(provider)
    )
      return;
    const receipt = Object.freeze({});
    this.#triggerReads.set(receipt, {
      tail,
      owner: this.searchOwner,
      db: this.db,
      stamp,
      proof,
      signal,
      used: new Set(),
    });
    return receipt;
  }
  #triggerReady(receipt, lane) {
    const entry = this.#triggerReads.get(receipt);
    if (!entry || entry.used.has(lane)) return false;
    entry.used.add(lane);
    return (
      !entry.signal?.aborted &&
      !this.lifetime.signal.aborted &&
      !this.closing &&
      this.tail === entry.tail &&
      this.searchOwner === entry.owner &&
      this.db === entry.db &&
      !this.needsRebuild &&
      !this.candidateScope.getStore() &&
      this.configStamp() === entry.stamp &&
      entry.proof.current()
    );
  }
  async listTriggerCandidates({ triggerRead, ...options } = {}) {
    options.signal?.throwIfAborted();
    if (!this.#triggerReady(triggerRead, "curated"))
      await this.sync({ signal: options.signal, foreground: true });
    options.signal?.throwIfAborted();
    if (!this.settings.enabled || !this.searchOwner) return [];
    await this.prepareCandidateAdmission(options.signal);
    return this.host.run(async () => {
      const results = await this.searchOwner.listTriggerCandidates(options);
      options.signal?.throwIfAborted();
      return this.verifyCandidates(results, options.signal, (current) => current);
    });
  }

  async search(
    query,
    {
      maxResults,
      minScore,
      activeProjectKeys,
      signal,
      record = true,
      sources,
      lexicalOnly = false,
      sessionKey,
      onDebug,
      onPartialResults,
      captureIdentities = false,
      recallPlan,
      triggerRead,
      assertRefreshAllowed,
    } = {},
  ) {
    const empty = () => (captureIdentities ? { results: [], identities: new Map() } : []);
    if (!query?.trim()) return empty();
    signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    const { resolved, stamp } = this.resolveSettings();
    if (!resolved) {
      await this.sync({ signal });
      return empty();
    }
    maxResults ??= resolved.query.maxResults;
    minScore ??= resolved.query.minScore;
    if (
      !Number.isSafeInteger(maxResults) ||
      maxResults < 1 ||
      maxResults > 200 ||
      !Number.isFinite(minScore) ||
      minScore < 0 ||
      minScore > 1
    )
      throw new TypeError("Invalid memory search limits");
    // Product source discovery remains a foreground freshness barrier even
    // with native background change events. Native search owns retrieval
    // generations, provider recovery, identity repair and ranking.
    if (
      !lexicalOnly ||
      record ||
      sources?.length !== 1 ||
      sources[0] !== "memory" ||
      !this.#triggerReady(triggerRead, "lexical")
    ) {
      try {
        await this.sync({ signal, foreground: true });
      } catch (error) {
        // A concurrent append can invalidate a pending session proof. The
        // index retains dirty sources. Refresh once before starting ranking,
        // without replaying the tool, a result callback or a recall receipt.
        // Provider-managed indexes own their recovery and may incur remote costs.
        signal.throwIfAborted();
        if (
          error?.code !== "MEMORY_SESSION_CHANGED" ||
          record ||
          !assertRefreshAllowed ||
          this.usesNativeProvider(resolved)
        )
          throw error;
        this.assertConfig(stamp);
        await assertRefreshAllowed();
        signal.throwIfAborted();
        await this.sync({ signal, foreground: true, expectedConfigStamp: stamp });
      }
    }
    this.assertConfig(stamp);
    const owner = this.searchOwner;
    await this.prepareCandidateAdmission(signal);
    const operation = this.host.run(async () => {
      let results;
      try {
        results = await owner.search(query, {
          maxResults,
          minScore,
          activeProjectKeys,
          signal,
          sources,
          lexicalOnly,
          sessionKey,
          onDebug,
          onPartialResults:
            onPartialResults &&
            ((partial) =>
              onPartialResults(
                partial
                  ? this.currentCandidates(this.autoRecall?.restoreDeclared(partial) ?? partial)
                  : null,
              )),
        });
      } catch (error) {
        // Native embedding errors wrap transport failures. Product cancellation
        // keeps the original caller/lifetime reason at its public boundary.
        signal.throwIfAborted();
        this.assertConfig(stamp);
        throw error;
      }
      this.assertConfig(stamp);
      if (this.autoRecall) results = this.autoRecall.restoreDeclared(results);
      if (
        recallPlan &&
        (recallPlan.calendar || recallPlan.related) &&
        (sources ?? resolved.searchSources ?? resolved.sources)?.includes("memory")
      ) {
        results = await this.withAsyncCandidateReadView(signal, () =>
          enrich(
            this,
            query,
            {
              plan: recallPlan.calendar,
              related: recallPlan.related && !this.candidateScope.getStore(),
              maxResults,
              minScore,
              signal,
            },
            this.currentCandidates(results),
          ),
        );
        signal.throwIfAborted();
        this.assertConfig(stamp);
      }
      results = results.map((result) => ({
        ...result,
        citation: `${result.path}#L${result.startLine}-L${result.endLine}`,
      }));
      // Native search has released its read lease before receipt mutations.
      if (record) {
        await this.host.pruneUnavailableLibraryCandidates();
        const current = await this.verifyCandidates(results, signal, (filtered) => filtered);
        await core.recordShortTermRecalls({
          workspaceDir: this.workspaceDir,
          query,
          results: current,
          nowMs: this.host.database.now(),
        });
      }
      return this.verifyCandidates(results, signal, (current) => {
        this.assertConfig(stamp);
        if (!captureIdentities) return current;
        const hash = this.db.prepare(
          "SELECT hash FROM memory_index_sources WHERE path=? AND source=?",
        );
        const identities = new Map();
        for (const result of current) {
          const row = hash.get(result.path, result.source);
          if (row) identities.set(result, row.hash);
        }
        return { results: current, identities };
      });
    });
    this.searches.add(operation);
    try {
      return await operation;
    } finally {
      this.searches.delete(operation);
    }
  }
}

module.exports = { MemorySearchIndex };
