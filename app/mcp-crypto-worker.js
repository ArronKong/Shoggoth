"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { McpAuthSecretStore } = require("./agent-service/mcp-auth-secret-store");
const { mcpAuthStorageFailure } = require("./agent-service/mcp-helper-diagnostics");
const {
  MAX_MCP_CRYPTO_REQUEST_BYTES,
  cryptoError,
  decodeWorkerRequestFrame,
  encodeWorkerResponse,
  validateWorkerGate,
  validateWorkerRequest,
} = require("./agent-service/mcp-crypto-protocol");
const { assertStableAppPaths, inferAppPath } = require("./agent-service/bundle-paths");
const {
  CODEX_DESIGNATED_REQUIREMENT,
  CODEX_TEAM_IDENTIFIER,
  SHOGGOTH_APP_IDENTIFIER,
  assertCodeIdentity,
  isLocalFileCryptoAppIdentity,
  isStrictAdHocAppIdentity,
  isStrictLocalSignedAppIdentity,
} = require("./agent-service/code-identity");
const { assertPrivateDirectory, ensurePrivateDirectoryTree } = require("./agent-service/security");
const {
  createLocalFileSafeStorage,
  isLocalFileCiphertext,
} = require("./agent-service/local-file-safe-storage");
const {
  assertMcpAuthSourceUnchanged,
  clearSource,
  readMcpAuthMigrationSource,
} = require("./agent-service/mcp-auth-legacy-migration");

// 后台 Service/MCP 使用独立 profile，也必须使用独立的 Keychain service name。
// 若沿用 UI 的 `Shoggoth Safe Storage`，旧开发签名或旧 ACL 会让一次性 worker
// 卡在系统授权对话框，且会连带影响主界面已有的 Chromium 加密状态。
// Developer ID 正式包沿用固定命名空间。下方 ad-hoc 命名仅保留给旧调用方；
// 当前 packaged selector 会把经过严格身份校验的 ad-hoc 包直接切到本地文件
// crypto，不再启动 worker 或访问登录钥匙串。
const SHOGGOTH_AGENT_SERVICE_NAME = "Shoggoth Background Service v2";

function readSingleJsonLineSync(fd, maxBytes = MAX_MCP_CRYPTO_REQUEST_BYTES) {
  const bytes = fs.readFileSync(fd);
  try {
    if (bytes.length === 0 || bytes.length > maxBytes)
      throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
    const newline = bytes.indexOf(0x0a);
    if (newline < 0 || newline !== bytes.length - 1 || bytes.subarray(0, newline).includes(0x0a)) {
      throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
    }
    return JSON.parse(bytes.subarray(0, newline).toString("utf8"));
  } catch (error) {
    if (error?.code?.startsWith("MCP_CRYPTO_")) throw error;
    throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
  } finally {
    bytes.fill(0);
  }
}

async function readSingleJsonLine(input, maxBytes = MAX_MCP_CRYPTO_REQUEST_BYTES) {
  let buffered = Buffer.alloc(0);
  try {
    for await (const chunk of input) {
      const next = Buffer.concat([buffered, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      buffered.fill(0);
      buffered = next;
      if (buffered.length > maxBytes) throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
    }
    const newline = buffered.indexOf(0x0a);
    if (
      newline < 0 ||
      newline !== buffered.length - 1 ||
      buffered.subarray(0, newline).includes(0x0a)
    ) {
      throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
    }
    return JSON.parse(buffered.subarray(0, newline).toString("utf8"));
  } catch (error) {
    if (error?.code?.startsWith("MCP_CRYPTO_")) throw error;
    throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
  } finally {
    buffered.fill(0);
  }
}

async function readWorkerRequest(input, gate, maxBytes = MAX_MCP_CRYPTO_REQUEST_BYTES) {
  let buffered = Buffer.alloc(0);
  try {
    for await (const chunk of input) {
      const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const next = Buffer.concat([buffered, incoming]);
      buffered.fill(0);
      incoming.fill(0);
      buffered = next;
      if (buffered.length > maxBytes) throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
    }
    return decodeWorkerRequestFrame(buffered, gate);
  } catch (error) {
    if (error?.code?.startsWith("MCP_CRYPTO_")) throw error;
    throw cryptoError("MCP_CRYPTO_FRAME_INVALID");
  } finally {
    buffered.fill(0);
  }
}

function parentProcessFields(pid) {
  try {
    const parentPid = Number.parseInt(
      execFileSync("/bin/ps", ["-p", String(pid), "-o", "ppid="], {
        encoding: "utf8",
        timeout: 500,
        maxBuffer: 4096,
      }).trim(),
      10,
    );
    return {
      executable: execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], {
        encoding: "utf8",
        timeout: 500,
        maxBuffer: 4096,
      }).trim(),
      command: execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
        timeout: 500,
        maxBuffer: 16 * 1024,
      }).trim(),
      ppid: parentPid,
    };
  } catch {
    throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
  }
}

function keychainServiceNameForIdentity(identity) {
  if (!isStrictAdHocAppIdentity(identity)) return SHOGGOTH_AGENT_SERVICE_NAME;
  return `Shoggoth Background Service ad-hoc ${identity.cdHash}`;
}

function cryptoStorageForIdentity(identity, options = {}) {
  if (isLocalFileCryptoAppIdentity(identity)) {
    const createStorage = options.createLocalFileSafeStorage || createLocalFileSafeStorage;
    return createStorage({
      paths: options.paths,
      fs: options.fs,
      randomBytes: options.randomBytes,
      readOnly: options.readOnly === true,
    });
  }
  const systemStorage = options.safeStorage || options.electron?.safeStorage;
  let legacyStorage = null;
  return {
    isEncryptionAvailable: () => systemStorage?.isEncryptionAvailable() === true,
    encryptString: (value) => systemStorage.encryptString(value),
    decryptString(value) {
      if (!isLocalFileCiphertext(value)) return systemStorage.decryptString(value);
      // Internal builds used a private local key. Read that exact old format
      // during upgrade; new writes always use Keychain and never create a local key.
      if (systemStorage?.isEncryptionAvailable() !== true) throw cryptoError();
      if (!legacyStorage) {
        const createStorage = options.createLocalFileSafeStorage || createLocalFileSafeStorage;
        legacyStorage = createStorage({ paths: options.paths, fs: options.fs, readOnly: true });
      }
      return legacyStorage.decryptString(value);
    },
    close() {
      legacyStorage?.close();
      legacyStorage = null;
    },
  };
}

function assertWorkerParent(gate, runtime = {}) {
  const returnIdentity = runtime.returnIdentity === true;
  const actual = {
    pid: runtime.ppid ?? process.ppid,
    execPath: path.resolve(runtime.execPath || process.execPath),
    appRoot: path.resolve(runtime.appRoot || process.argv[1] || ""),
    defaultApp: runtime.defaultApp ?? process.defaultApp,
    resourcesPath: path.resolve(runtime.resourcesPath || process.resourcesPath || "/"),
  };
  const parent = runtime.parent || parentProcessFields(actual.pid);
  const rolePattern = new RegExp(`--shoggoth-internal-role=${gate.callerRole}(?:\\s|$)`, "u");
  if (
    gate.parentPid !== actual.pid ||
    path.resolve(parent.executable || "") !== gate.parentExecutable ||
    gate.parentExecutable !== actual.execPath ||
    gate.appRoot !== actual.appRoot ||
    typeof parent.command !== "string" ||
    !rolePattern.test(parent.command)
  ) {
    throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
  }
  if (actual.defaultApp !== true) {
    const applicationsRoot = path.resolve(runtime.applicationsRoot || "/Applications");
    const appPath = inferAppPath(actual.execPath, applicationsRoot);
    assertStableAppPaths(
      {
        appPath,
        executablePath: actual.execPath,
        resourcesPath: actual.resourcesPath,
        bootstrapPath: path.join(actual.resourcesPath, "app.asar", "app", "bootstrap.js"),
      },
      { applicationsRoot },
    );
    const verifyIdentity =
      runtime.verifyCodeIdentity ||
      ((executable, expected = {}, identityOptions = {}) =>
        assertCodeIdentity(executable, expected, identityOptions));
    const identity = verifyIdentity(
      actual.execPath,
      {},
      {
        allowAdHocIdentifier: SHOGGOTH_APP_IDENTIFIER,
        allowLocalSignedIdentifier: SHOGGOTH_APP_IDENTIFIER,
      },
    );
    const signedIdentity =
      identity &&
      typeof identity.teamIdentifier === "string" &&
      identity.teamIdentifier.length > 0 &&
      typeof identity.designatedRequirement === "string" &&
      identity.designatedRequirement.length > 0;
    if (signedIdentity) return returnIdentity ? identity : true;
    if (isStrictLocalSignedAppIdentity(identity)) return returnIdentity ? identity : true;
    if (!isStrictAdHocAppIdentity(identity)) {
      throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
    }

    if (gate.callerRole === "agent-service") {
      if (parent.ppid !== 1) throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
      return returnIdentity ? identity : true;
    }

    // ad-hoc 的 MCP helper 本身没有可验证 Team ID，因此重复验证它的直接
    // 父进程：必须是当前 App 内携带且仍保有 OpenAI 签名的官方 Codex。
    if (gate.callerRole !== "mcp" || !Number.isSafeInteger(parent.ppid) || parent.ppid <= 1) {
      throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
    }
    const codexExecutable = path.join(actual.resourcesPath, "codex", "package", "bin", "codex");
    const grandparent = runtime.grandparent || parentProcessFields(parent.ppid);
    if (
      path.resolve(grandparent.executable || "") !== codexExecutable ||
      typeof grandparent.command !== "string" ||
      grandparent.command.length === 0
    ) {
      throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
    }
    const codexIdentity = verifyIdentity(codexExecutable, {
      teamIdentifier: CODEX_TEAM_IDENTIFIER,
      designatedRequirement: CODEX_DESIGNATED_REQUIREMENT,
    });
    if (
      codexIdentity?.teamIdentifier !== CODEX_TEAM_IDENTIFIER ||
      codexIdentity?.designatedRequirement !== CODEX_DESIGNATED_REQUIREMENT
    ) {
      throw cryptoError("MCP_CRYPTO_PARENT_INVALID");
    }
  }
  return returnIdentity ? null : true;
}

function writeFrame(output, frame, timeoutMs = 2_000) {
  if (
    !output ||
    typeof output.write !== "function" ||
    typeof output.once !== "function" ||
    typeof output.off !== "function" ||
    !Buffer.isBuffer(frame) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 10 ||
    timeoutMs > 10_000
  ) {
    if (Buffer.isBuffer(frame)) frame.fill(0);
    return Promise.reject(cryptoError());
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let writeCompleted = false;
    let drainCompleted = false;
    let settleImmediate = null;
    let callbackFallback = null;
    const timer = setTimeout(() => settle(cryptoError()), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      if (settleImmediate) clearImmediate(settleImmediate);
      if (callbackFallback) clearImmediate(callbackFallback);
      output.off("drain", onDrain);
      output.off("error", onError);
      output.off("close", onClose);
    };
    const settle = (error = null) => {
      if (settled) return;
      settled = true;
      cleanup();
      frame.fill(0);
      if (error) reject(cryptoError());
      else resolve();
    };
    const maybeSettle = () => {
      if (!writeCompleted || !drainCompleted || settleImmediate) return;
      // 保留监听器跨过当前事件循环，收敛 write(true) 后紧随的异步 EPIPE。
      settleImmediate = setImmediate(() => settle());
    };
    const onDrain = () => {
      drainCompleted = true;
      maybeSettle();
    };
    const onError = () => settle(cryptoError());
    const onClose = () => settle(cryptoError());
    const onWrite = (error) => {
      if (error) {
        onError();
        return;
      }
      writeCompleted = true;
      maybeSettle();
    };
    output.once("drain", onDrain);
    output.once("error", onError);
    output.once("close", onClose);
    try {
      const accepted = output.write(frame, onWrite);
      drainCompleted = accepted === true;
      if (output.write.length < 2) callbackFallback = setImmediate(() => onWrite());
      if (output.destroyed || output.closed || output.writableEnded) onClose();
      else maybeSettle();
    } catch {
      onError();
    }
  });
}

function assertEncryptionAvailable(safeStorage) {
  try {
    if (
      !safeStorage ||
      typeof safeStorage.isEncryptionAvailable !== "function" ||
      typeof safeStorage.encryptString !== "function" ||
      typeof safeStorage.decryptString !== "function" ||
      safeStorage.isEncryptionAvailable() !== true
    )
      throw new Error("locked");
  } catch {
    throw cryptoError();
  }
}

async function performWorkerOperation({
  gate,
  request,
  payload = Buffer.alloc(0),
  safeStorage,
  localSafeStorage,
  fs: fileSystem,
}) {
  if (request.operation === "service.rewrapLegacyMcpAuth") {
    let source, store, secret, encrypted, verified;
    try {
      if (
        gate.callerRole !== "agent-service" ||
        request.payloadBytes !== 0 ||
        payload.length !== 0
      ) {
        throw cryptoError();
      }
      assertEncryptionAvailable(safeStorage);
      assertEncryptionAvailable(localSafeStorage);
      source = readMcpAuthMigrationSource(request.paths, fileSystem);
      if (source.format !== "legacy-v10") throw cryptoError();
      store = new McpAuthSecretStore({
        paths: request.paths,
        access: "helper",
        safeStorage,
        fs: fileSystem,
      }).open();
      secret = store.readForHelper();
      encrypted = localSafeStorage.encryptString(secret.toString("base64url"));
      if (!isLocalFileCiphertext(encrypted)) throw cryptoError();
      const { decodeMcpAuthSecretPlaintext } = require("./agent-service/mcp-auth-secret-store");
      verified = decodeMcpAuthSecretPlaintext(localSafeStorage.decryptString(encrypted));
      if (!require("node:crypto").timingSafeEqual(secret, verified)) throw cryptoError();
      assertMcpAuthSourceUnchanged(request.paths, source, fileSystem);
      // Only ciphertext leaves the one-shot worker. Both the legacy secret and
      // the existing local master key stay inside this controlled process.
      return encodeWorkerResponse({ gate, payload: encrypted, ok: true });
    } catch {
      return encodeWorkerResponse({ gate, ok: false });
    } finally {
      payload.fill(0);
      clearSource(source);
      secret?.fill(0);
      verified?.fill(0);
      encrypted?.fill(0);
      store?.close();
    }
  }
  if (["safeStorage.encrypt", "safeStorage.decrypt"].includes(request.operation)) {
    let result = null;
    let plaintext = null;
    try {
      assertEncryptionAvailable(safeStorage);
      if (!Buffer.isBuffer(payload) || payload.length !== request.payloadBytes) throw cryptoError();
      if (request.operation === "safeStorage.encrypt") {
        plaintext = payload.toString("utf8");
        const canonical = Buffer.from(plaintext, "utf8");
        try {
          if (!canonical.equals(payload)) throw cryptoError();
        } finally {
          canonical.fill(0);
        }
        result = safeStorage.encryptString(plaintext);
        if (!Buffer.isBuffer(result) || result.length === 0) throw cryptoError();
      } else {
        plaintext = safeStorage.decryptString(payload);
        if (typeof plaintext !== "string" || plaintext.length === 0) throw cryptoError();
        result = Buffer.from(plaintext, "utf8");
      }
      return encodeWorkerResponse({ gate, payload: result, ok: true });
    } catch {
      return encodeWorkerResponse({ gate, ok: false });
    } finally {
      plaintext = null;
      if (result) result.fill(0);
      payload.fill(0);
    }
  }

  const access = request.operation === "service.loadOrCreate" ? "service" : "helper";
  const store = new McpAuthSecretStore({
    paths: request.paths,
    access,
    safeStorage,
    fs: fileSystem,
  });
  let secret = null;
  try {
    await store.open();
    secret = access === "service" ? store.loadOrCreateForService() : store.readForHelper();
    return encodeWorkerResponse({ gate, secret, ok: true });
  } catch (error) {
    return encodeWorkerResponse({
      gate,
      ok: false,
      storageFailure: mcpAuthStorageFailure(error, { missingIsStorage: true }),
    });
  } finally {
    payload.fill(0);
    if (secret) secret.fill(0);
    try {
      await store.close();
    } catch {
      /* one-shot process exits */
    }
  }
}

async function startMcpCryptoWorker(options = {}) {
  const gateFd = options.gateFd ?? Number.parseInt(process.env.SHOGGOTH_CRYPTO_GATE_FD || "", 10);
  const electron = options.electron || require("electron");
  const electronApp = options.electronApp || electron.app;
  const gate = validateWorkerGate(options.gate || readSingleJsonLineSync(gateFd));
  const identity = assertWorkerParent(gate, {
    ...options.runtime,
    returnIdentity: true,
    appRoot:
      options.runtime?.appRoot ||
      (typeof electronApp.getAppPath === "function" ? electronApp.getAppPath() : undefined),
  });
  const usesLocalFileCrypto = isLocalFileCryptoAppIdentity(identity);
  // Electron fixes the macOS Keychain service/account during main-loop setup,
  // before ready and independently of the first safeStorage getter. Name this
  // controlled worker before awaiting stdin. Naming alone never accesses the
  // Keychain; ordinary local operations still use only the private file key.
  if (typeof electronApp.setName === "function") {
    electronApp.setName(
      usesLocalFileCrypto ? SHOGGOTH_AGENT_SERVICE_NAME : keychainServiceNameForIdentity(identity),
    );
  }
  if (options.persistent === true || process.env.SHOGGOTH_CRYPTO_PERSISTENT === "1") {
    return require("./agent-service/persistent-crypto-session").runPersistentCryptoSession({
      gate,
      electronApp,
      input: options.input || process.stdin,
      output: options.output || process.stdout,
      ...(options.getParentPid ? { getParentPid: options.getParentPid } : {}),
      testStallMs:
        options.testCryptoStallMs ??
        (process.env.NODE_ENV === "test"
          ? Number.parseInt(process.env.SHOGGOTH_TEST_CRYPTO_STALL_MS || "", 10)
          : 0),
      createStorage: (paths) =>
        cryptoStorageForIdentity(identity, {
          paths,
          electron,
          safeStorage: options.safeStorage,
          createLocalFileSafeStorage: options.createLocalFileSafeStorage,
          fs: options.mcpAuthFs,
          randomBytes: options.localCryptoRandomBytes,
          readOnly: false,
        }),
      perform: (input) => performWorkerOperation({ ...input, fs: options.mcpAuthFs }),
      writeFrame,
    });
  }
  const decodedRequest = options.request
    ? {
        request: validateWorkerRequest(options.request, gate),
        payload: options.payload || Buffer.alloc(0),
      }
    : await readWorkerRequest(options.input || process.stdin, gate);
  const { request, payload } = decodedRequest;
  const authStoreOperation =
    request.operation === "helper.read" || request.operation === "service.loadOrCreate";
  const rewrapLegacy = request.operation === "service.rewrapLegacyMcpAuth";
  if (rewrapLegacy && (!usesLocalFileCrypto || gate.callerRole !== "agent-service")) {
    payload.fill(0);
    throw cryptoError();
  }
  const cryptoProfileDir = path.join(request.paths.profileDir, "mcp-crypto-worker");
  const cryptoSessionDir = path.join(cryptoProfileDir, "session");
  const cryptoCacheDir = path.join(request.paths.cacheDir, "mcp-crypto-worker");
  const prepareDirectory =
    request.operation === "helper.read" ? assertPrivateDirectory : ensurePrivateDirectoryTree;
  // Runtime sandbox 只允许写受管 HOME。Helper 已创建这些目录，worker 只验证。
  let preparingCache = false;
  try {
    prepareDirectory(cryptoProfileDir, request.paths.trustedRoot);
    prepareDirectory(cryptoSessionDir, request.paths.trustedRoot);
    electronApp.setPath("userData", cryptoProfileDir);
    electronApp.setPath("sessionData", cryptoSessionDir);
    preparingCache = true;
    prepareDirectory(cryptoCacheDir, request.paths.trustedRoot);
    electronApp.setPath("cache", cryptoCacheDir);
  } catch (error) {
    if (!authStoreOperation) throw error;
    const storageFailure = mcpAuthStorageFailure(error, { missingIsStorage: true });
    const code =
      storageFailure === "MCP_HELPER_STORAGE_FULL"
        ? storageFailure
        : preparingCache
          ? "MCP_HELPER_CACHE_UNAVAILABLE"
          : "MCP_HELPER_STORAGE_UNAVAILABLE";
    payload.fill(0);
    await writeFrame(
      options.output || process.stdout,
      encodeWorkerResponse({ gate, ok: false, storageFailure: code }),
    );
    if (typeof electronApp.exit === "function") electronApp.exit(1);
    else electronApp.quit();
    return;
  }
  await electronApp.whenReady();
  // 普通本地 crypto 永不接触 Keychain。只有 Developer ID 包与显式、仅一次
  // 的旧凭据迁移可以触发系统授权；迁移完成后本地启动仍只读私有文件主密钥。
  if (!usesLocalFileCrypto || rewrapLegacy) {
    if (typeof electronApp.setActivationPolicy === "function") {
      // Accessory permits a genuine Keychain authorization dialog without
      // adding a one-shot worker to the Dock or stealing focus on every read.
      electronApp.setActivationPolicy("accessory");
    }
  }
  const testStallMs =
    options.testCryptoStallMs ??
    (process.env.NODE_ENV === "test"
      ? Number.parseInt(process.env.SHOGGOTH_TEST_CRYPTO_STALL_MS || "", 10)
      : 0);
  if (Number.isSafeInteger(testStallMs) && testStallMs >= 10 && testStallMs <= 10_000) {
    await new Promise((resolve) => setTimeout(resolve, testStallMs));
  }
  let safeStorage = null;
  let localSafeStorage = null;
  try {
    let frame;
    try {
      if (rewrapLegacy) {
        // This explicit service-only recovery is the sole local-build exception:
        // never create a replacement key and never choose Keychain at startup.
        localSafeStorage = (options.createLocalFileSafeStorage || createLocalFileSafeStorage)({
          paths: request.paths,
          fs: options.mcpAuthFs,
          readOnly: true,
        });
        const source = readMcpAuthMigrationSource(request.paths, options.mcpAuthFs);
        try {
          if (source.format !== "legacy-v10") throw cryptoError();
        } finally {
          clearSource(source);
        }
        safeStorage = options.safeStorage || electron.safeStorage;
      } else {
        safeStorage = cryptoStorageForIdentity(identity, {
          paths: request.paths,
          electron,
          safeStorage: options.safeStorage,
          createLocalFileSafeStorage: options.createLocalFileSafeStorage,
          fs: options.mcpAuthFs,
          randomBytes: options.localCryptoRandomBytes,
          readOnly: request.operation === "helper.read",
        });
      }
      frame = await performWorkerOperation({
        gate,
        request,
        payload,
        safeStorage,
        localSafeStorage,
        fs: options.mcpAuthFs,
      });
    } catch (error) {
      if (!authStoreOperation) throw error;
      frame = encodeWorkerResponse({
        gate,
        ok: false,
        storageFailure: mcpAuthStorageFailure(error, { missingIsStorage: true }),
      });
    }
    const exitCode = frame[0] === 0 ? 0 : 1;
    await writeFrame(options.output || process.stdout, frame);
    if (typeof electronApp.exit === "function") electronApp.exit(exitCode);
    else electronApp.quit();
  } finally {
    payload.fill(0);
    localSafeStorage?.close();
    if (typeof safeStorage?.close === "function") safeStorage.close();
  }
}

module.exports = {
  SHOGGOTH_AGENT_SERVICE_NAME,
  assertWorkerParent,
  cryptoStorageForIdentity,
  keychainServiceNameForIdentity,
  parentProcessFields,
  performWorkerOperation,
  readSingleJsonLine,
  readSingleJsonLineSync,
  readWorkerRequest,
  startMcpCryptoWorker,
  writeFrame,
};
