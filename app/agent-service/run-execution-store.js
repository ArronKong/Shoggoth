"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  atomicWritePrivateFile,
  preparePrivateParent,
  readPrivateFile,
  recoverInterruptedPrivateFile,
  statIfExists,
} = require("./private-file");
const { serviceError } = require("./security");
const { runtimeBinding, runtimeAttemptRef } = require("./runtime-adapter");
const { validateFrozenExecutionProviderRoute } = require("./execution-provider-route");

// Recovery includes the encoded context plus the command and encryption
// envelope. It must not impose a smaller limit than the native request path.
const MAX_BYTES = 32 * 1024 * 1024;
const IDENTITY_FIELDS = ["id", "profileId", "source", "sourceId", "idempotencyKey", "workspace"];
function identity(run) {
  return Object.fromEntries(IDENTITY_FIELDS.map((key) => [key, run[key] ?? null]));
}
function fingerprint(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function invalid() {
  return serviceError("EXECUTION_BINDING_INVALID", "Execution binding is invalid");
}
function validPolicy(policy) {
  return (
    policy &&
    Object.keys(policy).sort().join(",") === "approvalPolicy,sandbox" &&
    ["untrusted", "on-failure", "on-request", "never"].includes(policy.approvalPolicy) &&
    ["read-only", "workspace-write", "danger-full-access"].includes(policy.sandbox)
  );
}

// Private, encrypted recovery descriptors. Product WorkRun remains the authority
// for status; these records never authorize replay by themselves. The Service
// writer lease owns this store, just as it owns the Product/Transcript stores.
class RunExecutionStore {
  constructor({ paths, cryptoBroker, fs: fileSystem = fs, atomicWrite = atomicWritePrivateFile }) {
    if (
      !paths?.stateDir ||
      !paths.trustedRoot ||
      !cryptoBroker?.encrypt ||
      !cryptoBroker?.decrypt
    ) {
      throw invalid();
    }
    this.paths = paths;
    this.cryptoBroker = cryptoBroker;
    this.fs = fileSystem;
    this.atomicWrite = atomicWrite;
  }

  #path(run) {
    if (typeof run?.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(run.id)) {
      throw invalid();
    }
    return path.join(this.paths.stateDir, "run-executions", `${fingerprint(run.id)}.json`);
  }

  #validate(value, run) {
    if (
      !value ||
      ![1, 2, 3].includes(value.version) ||
      Object.keys(value).sort().join(",") !==
        (value.version === 3
          ? "attempt,command,contract,identity,version"
          : "command,contract,identity,version") ||
      fingerprint(value.identity) !== fingerprint(identity(run))
    ) {
      throw invalid();
    }
    const c = value.contract;
    const command = value.command;
    const request = c?.contextRequest;
    if (
      request?.restorePolicy &&
      !require("./context-transfer").validRestorePolicy(request.restorePolicy)
    )
      throw invalid();
    if (
      request?.cronCheckpointRecovery !== undefined &&
      (request.cronCheckpointRecovery !== true ||
        run.source !== "cron" ||
        c.runtime !== "antigravity" ||
        c.contextFresh !== true ||
        typeof c.transcriptSessionId !== "string" ||
        !Number.isSafeInteger(c.contextRevisions?.transcript))
    )
      throw invalid();
    if (
      request?.recentHistoryOnly !== undefined &&
      (request.recentHistoryOnly !== true ||
        request.restorePolicy ||
        !["chat", "proactive", "cron", "kanban", "inspiration"].includes(run.source) ||
        c.contextFresh !== true ||
        request.historyTruncated !== true ||
        request.completeness !== "partial" ||
        request.exceedsBudget ||
        request.transportExceeded ||
        !/^[a-f0-9]{64}$/u.test(request.recentHistorySourceIdentity || "") ||
        typeof c.transcriptSessionId !== "string" ||
        !Number.isSafeInteger(c.contextRevisions?.transcript))
    )
      throw invalid();
    if (request?.partialContinuation !== undefined) {
      const review = request.partialContinuation;
      const actionable = review?.version === 1;
      if (
        run.source !== "chat" ||
        typeof c.transcriptSessionId !== "string" ||
        !Number.isSafeInteger(c.contextRevisions?.transcript)
      )
        throw invalid();
      if (actionable) {
        const {
          validContinuationProof,
          parseActionableContinuation,
          MAX_EVIDENCE_BYTES,
          sha256,
        } = require("./actionable-continuation");
        const evidence = c.continuationEvidence;
        if (
          !validContinuationProof(review) ||
          c.contextFresh !== true ||
          request.completeness !== "partial" ||
          request.historyTruncated ||
          request.exceedsBudget ||
          request.transportExceeded ||
          typeof evidence !== "string" ||
          Buffer.byteLength(evidence) > MAX_EVIDENCE_BYTES ||
          sha256(evidence) !== review.digest ||
          !parseActionableContinuation(command?.prompt)
        )
          throw invalid();
      } else if (
        !review ||
        Object.keys(review).sort().join(",") !== "eventIds,sourceIdentity" ||
        !/^[a-f0-9]{64}$/u.test(review.sourceIdentity || "") ||
        (request.recentHistoryOnly &&
          review.sourceIdentity !== request.recentHistorySourceIdentity) ||
        !Array.isArray(review.eventIds) ||
        review.eventIds.length > 8 ||
        new Set(review.eventIds).size !== review.eventIds.length ||
        review.eventIds.some(
          (id) => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(id),
        )
      )
        throw invalid();
    }
    if (c?.continuationEvidence !== undefined && request?.partialContinuation?.version !== 1)
      throw invalid();
    if (
      (request?.restorePolicy ||
        request?.cronCheckpointRecovery ||
        request?.recentHistoryOnly ||
        request?.partialContinuation?.version === 1) &&
      (!Number.isSafeInteger(request.nativeSeed?.usedTokens) ||
        request.nativeSeed.usedTokens < 0 ||
        !Number.isSafeInteger(request.nativeSeed?.throughSeq) ||
        request.nativeSeed.throughSeq < 0 ||
        request.nativeSeed.operationId !== command?.operationId)
    )
      throw invalid();
    if (
      !c ||
      c.runId !== run.id ||
      c.profileId !== run.profileId ||
      c.source !== run.source ||
      c.sourceId !== run.sourceId ||
      c.workspace !== run.workspace ||
      typeof c.runtime !== "string" ||
      typeof c.runtimeProfileId !== "string" ||
      typeof c.runtimeAccountId !== "string" ||
      !validPolicy(c.permissionPolicy) ||
      (c.agentWorkspace !== undefined &&
        (!run.workspace ||
          c.permissionPolicy.sandbox === "read-only" ||
          !["chat", "inspiration", "kanban", "cron"].includes(run.source) ||
          c.agentWorkspace !==
            require("./chat-workspace").agentWorkspaceRoot(this.paths, run.profileId))) ||
      !validPolicy(c.runtimeHostPermissionPolicy) ||
      typeof c.developerInstructions !== "string" ||
      (run.source === "watch" &&
        (command?.threadId !== null ||
          c.contextFresh !== true ||
          c.permissionPolicy.sandbox !== "read-only" ||
          c.transcriptSessionId !== require("./watch-work-run").watchTranscriptId(run) ||
          !require("./native-cron-model").validCronModelSelection(command?.modelSelection))) ||
      (c.cronAuthorization != null &&
        (run.source !== "cron" ||
          !require("./cron-authorization-store").validCronAuthorizationScope(c.cronAuthorization) ||
          c.cronAuthorization.jobId !== run.sourceId ||
          c.cronAuthorization.profileId !== run.profileId)) ||
      (c.workspaceExecutionVersion !== undefined &&
        (c.workspaceExecutionVersion !== 1 ||
          !require("./workspace-execution-tools").workspaceAutoExecution(c))) ||
      (c.turnDeveloperInstructions != null &&
        (typeof c.turnDeveloperInstructions !== "string" ||
          !c.turnDeveloperInstructions.isWellFormed() ||
          c.turnDeveloperInstructions.includes("\0") ||
          Buffer.byteLength(c.turnDeveloperInstructions) > 1024 * 1024)) ||
      !command ||
      command.runId !== run.id ||
      typeof command.operationId !== "string" ||
      typeof command.prompt !== "string" ||
      (run.source === "chat" ? command.kind !== "chat" : command.kind !== "domain")
    )
      throw invalid();
    try {
      runtimeBinding({
        runtime: c.runtime,
        runtimeProfileId: c.runtimeProfileId,
        runtimeAccountId: c.runtimeAccountId,
      });
    } catch {
      throw invalid();
    }
    if (value.version >= 2) {
      try {
        validateFrozenExecutionProviderRoute(c);
      } catch {
        throw invalid();
      }
      if (
        !(
          c.bindingId === null ||
          (typeof c.bindingId === "string" &&
            c.bindingId.length > 0 &&
            c.bindingId.length <= 128 &&
            !c.bindingId.includes("\0"))
        )
      )
        throw invalid();
    }
    if (value.version === 3) {
      try {
        const { runtime, runtimeProfileId, runtimeAccountId, ...details } = value.attempt || {};
        const attempt = runtimeAttemptRef({ runtime, runtimeProfileId, runtimeAccountId }, details);
        if (
          ["runtime", "runtimeProfileId", "runtimeAccountId"].some(
            (key) => attempt[key] !== c[key],
          ) ||
          attempt.operationId !== command.operationId ||
          attempt.dispatchState !== "prepared"
        )
          throw invalid();
      } catch {
        throw invalid();
      }
    }
    return value;
  }

  async put(run, contract, command, fence = () => {}, cryptoOptions = {}) {
    // Account generations belong to one Service lifetime and must be reacquired.
    const { runtimeAccountGeneration: ignored, ...frozenContract } = contract;
    const record = this.#validate(
      {
        version: 2,
        identity: identity(run),
        contract: frozenContract,
        command: structuredClone(command),
      },
      run,
    );
    return this.#persist(record, run, fence, cryptoOptions);
  }

  async putAttempt(run, attempt, fence = () => {}, cryptoOptions = {}) {
    const previous = await this.get(run);
    fence();
    if (
      !previous ||
      (previous.version === 3 && fingerprint(previous.attempt) !== fingerprint(attempt))
    )
      throw invalid();
    const record = this.#validate(
      { ...previous, version: 3, attempt: structuredClone(attempt) },
      run,
    );
    return this.#persist(record, run, fence, cryptoOptions);
  }

  async #persist(record, run, fence, cryptoOptions) {
    let plaintext = Buffer.from(JSON.stringify(record));
    let ciphertext;
    try {
      if (plaintext.length > MAX_BYTES / 2) throw invalid();
      ciphertext = await this.cryptoBroker.encrypt(plaintext, cryptoOptions);
      if (!Buffer.isBuffer(ciphertext) || !ciphertext.length) throw invalid();
      fence();
      const serialized = JSON.stringify({ version: 1, ciphertext: ciphertext.toString("base64") });
      if (Buffer.byteLength(serialized) > MAX_BYTES) throw invalid();
      this.atomicWrite(this.#path(run), serialized, {
        fs: this.fs,
        trustedRoot: this.paths.trustedRoot,
      });
    } finally {
      plaintext.fill(0);
      ciphertext?.fill?.(0);
    }
  }

  async get(run) {
    const target = this.#path(run);
    preparePrivateParent(target, this.paths.trustedRoot, this.fs);
    recoverInterruptedPrivateFile(target, { fs: this.fs, trustedRoot: this.paths.trustedRoot });
    if (!statIfExists(this.fs, target)) return null;
    let plaintext;
    let ciphertext;
    try {
      const envelope = JSON.parse(readPrivateFile(target, { fs: this.fs, maxBytes: MAX_BYTES }));
      if (
        !envelope ||
        Object.keys(envelope).sort().join(",") !== "ciphertext,version" ||
        envelope.version !== 1 ||
        typeof envelope.ciphertext !== "string"
      )
        throw invalid();
      ciphertext = Buffer.from(envelope.ciphertext, "base64");
      if (!ciphertext.length || ciphertext.toString("base64") !== envelope.ciphertext)
        throw invalid();
      plaintext = await this.cryptoBroker.decrypt(ciphertext);
      if (!Buffer.isBuffer(plaintext) || plaintext.length > MAX_BYTES / 2) throw invalid();
      return this.#validate(JSON.parse(plaintext.toString("utf8")), run);
    } catch {
      // Never expose decrypted content, crypto diagnostics or local paths.
      throw invalid();
    } finally {
      plaintext?.fill?.(0);
      ciphertext?.fill?.(0);
    }
  }

  has(run) {
    const target = this.#path(run);
    preparePrivateParent(target, this.paths.trustedRoot, this.fs);
    recoverInterruptedPrivateFile(target, { fs: this.fs, trustedRoot: this.paths.trustedRoot });
    if (!statIfExists(this.fs, target)) return false;
    readPrivateFile(target, { fs: this.fs, maxBytes: MAX_BYTES }).fill(0);
    return true;
  }

  // Use only for the synchronous startup sweep under the Service writer lease.
  // Any entry, including a backup or temporary file, requires normal recovery.
  createStartupRemover() {
    let empty;
    return (run) => {
      const target = this.#path(run);
      if (empty === undefined) {
        const parent = preparePrivateParent(target, this.paths.trustedRoot, this.fs);
        empty = this.fs.readdirSync(parent).length === 0;
      }
      if (!empty) this.#removeTarget(target);
    };
  }

  remove(run) {
    this.#removeTarget(this.#path(run));
  }

  #removeTarget(target) {
    preparePrivateParent(target, this.paths.trustedRoot, this.fs);
    recoverInterruptedPrivateFile(target, { fs: this.fs, trustedRoot: this.paths.trustedRoot });
    if (!statIfExists(this.fs, target)) return;
    // Validate file kind/owner/mode before removing only the hashed run path.
    readPrivateFile(target, { fs: this.fs, maxBytes: MAX_BYTES }).fill(0);
    this.fs.unlinkSync(target);
  }
}

module.exports = { RunExecutionStore };
