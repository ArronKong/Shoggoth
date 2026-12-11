"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  atomicWritePrivateFile,
  readPrivateFile,
  recoverInterruptedPrivateFile,
} = require("../app/agent-service/private-file");
const {
  acquirePrivateWriterLease,
} = require("../app/agent-service/private-writer-lease");
const { ChatSessionStore } = require("../app/agent-service/chat-session-store");
const { DesktopGroupSendJournalStore } = require("../app/desktop-group-send-journal-store");
const { ConversationCheckpointStore } = require("../app/agent-service/conversation-checkpoint-store");
const { TranscriptStore, transcriptEventId } = require("../app/agent-service/transcript-store");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { createAgentService } = require("../app/agent-service/server");

function makeRoot(prefix = "shoggoth-crash-recovery-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(root, 0o700);
  return {
    root,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makePaths(root) {
  return resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

test("recoverInterruptedPrivateFile reconciles post-rename backup deterministically and fsyncs parent twice", () => {
  const { root, cleanup } = makeRoot();
  try {
    const dir = path.join(root, "data");
    fs.mkdirSync(dir, { mode: 0o700 });
    const target = path.join(dir, "state.json");
    atomicWritePrivateFile(target, '{"v":1}\n', { trustedRoot: root });

    // Simulate crash between renameSync(tmp -> target) and unlinkSync(backup).
    const backup = `${target}.backup-${process.pid}-0123456789abcdef`;
    fs.linkSync(target, backup);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, '{"v":2}\n', { mode: 0o600 });
    fs.renameSync(tmp, target);

    assert.equal(fs.lstatSync(target).nlink, 1);
    assert.equal(fs.lstatSync(backup).nlink, 1);
    assert.notEqual(fs.lstatSync(target).ino, fs.lstatSync(backup).ino);

    const ops = [];
    const trackedFs = {
      ...fs,
      fsyncSync(fd) {
        if (fs.fstatSync(fd).isDirectory()) ops.push("fsyncParent");
        return fs.fsyncSync(fd);
      },
      unlinkSync(filePath) {
        if (filePath === backup) ops.push("unlinkBackup");
        return fs.unlinkSync(filePath);
      },
    };

    const result = recoverInterruptedPrivateFile(target, { fs: trackedFs, trustedRoot: root });
    assert.equal(result, "recovered");
    assert.deepEqual(ops, ["fsyncParent", "unlinkBackup", "fsyncParent"]);
    assert.equal(fs.existsSync(backup), false);
    assert.equal(readPrivateFile(target).toString("utf8"), '{"v":2}\n');
  } finally {
    cleanup();
  }
});

test("recoverInterruptedPrivateFile preserves uncertain and errors for genuine ambiguity", () => {
  const { root, cleanup } = makeRoot();
  try {
    const dir = path.join(root, "data");
    fs.mkdirSync(dir, { mode: 0o700 });
    const target = path.join(dir, "state.json");
    atomicWritePrivateFile(target, '{"v":2}\n', { trustedRoot: root });

    // 1. Leftover .tmp next to mismatched target & backup inodes -> "uncertain"
    const backup1 = `${target}.backup-${process.pid}-0123456789abcdef`;
    const tmp = `${target}.tmp`;
    fs.writeFileSync(backup1, '{"v":1}\n', { mode: 0o600 });
    fs.writeFileSync(tmp, '{"v":3}\n', { mode: 0o600 });
    assert.equal(recoverInterruptedPrivateFile(target, { trustedRoot: root }), "uncertain");
    assert.throws(
      () => atomicWritePrivateFile(target, '{"v":4}\n', { trustedRoot: root }),
      { code: "PRIVATE_FILE_COMMIT_UNCERTAIN" },
    );
    fs.unlinkSync(tmp);

    // 2. Multiple backup files -> PRIVATE_FILE_RECOVERY_AMBIGUOUS
    const backup2 = `${target}.backup-${process.pid}-fedcba9876543210`;
    fs.writeFileSync(backup2, '{"v":0}\n', { mode: 0o600 });
    assert.throws(
      () => recoverInterruptedPrivateFile(target, { trustedRoot: root }),
      { code: "PRIVATE_FILE_RECOVERY_AMBIGUOUS" },
    );
    fs.unlinkSync(backup2);

    // 2b. preservePostRenameBackup: true defers post-rename cleanup to callers with custom validation
    assert.equal(
      recoverInterruptedPrivateFile(target, { trustedRoot: root, preservePostRenameBackup: true }),
      "uncertain",
    );
    assert.equal(fs.existsSync(backup1), true);

    // 3. Unsafe permissions on backup -> PRIVATE_FILE_RECOVERY_UNSAFE
    fs.chmodSync(backup1, 0o644);
    assert.throws(
      () => recoverInterruptedPrivateFile(target, { trustedRoot: root }),
      { code: "PRIVATE_FILE_RECOVERY_UNSAFE" },
    );
  } finally {
    cleanup();
  }
});

test("atomicWritePrivateFile recovers cleanly after a post-commit backup cleanup failure", () => {
  const { root, cleanup } = makeRoot();
  try {
    const dir = path.join(root, "data");
    fs.mkdirSync(dir, { mode: 0o700 });
    const target = path.join(dir, "state.json");
    atomicWritePrivateFile(target, '{"v":1}\n', { trustedRoot: root });

    let failUnlink = true;
    const flakyFs = {
      ...fs,
      unlinkSync(filePath) {
        if (failUnlink && filePath.startsWith(`${target}.backup-`)) {
          failUnlink = false;
          throw Object.assign(new Error("injected backup unlink EIO"), { code: "EIO" });
        }
        return fs.unlinkSync(filePath);
      },
    };

    assert.throws(
      () => atomicWritePrivateFile(target, '{"v":2}\n', { fs: flakyFs, trustedRoot: root }),
      (error) => error.code === "PRIVATE_FILE_COMMITTED_WITH_CLEANUP_FAILURE" && error.committed === true,
    );
    assert.equal(readPrivateFile(target).toString("utf8"), '{"v":2}\n');
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith("state.json.backup-"));
    assert.equal(backups.length, 1);

    // Subsequent atomic write succeeds and cleans up the leftover backup.
    atomicWritePrivateFile(target, '{"v":3}\n', { trustedRoot: root });
    assert.equal(readPrivateFile(target).toString("utf8"), '{"v":3}\n');
    assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith("state.json.backup-")).length, 0);
  } finally {
    cleanup();
  }
});

test("ChatSessionStore, DesktopGroupSendJournalStore, and ConversationCheckpointStore recover after post-rename crash", async () => {
  const { root, cleanup } = makeRoot();
  try {
    const paths = makePaths(root);

    // 1. ChatSessionStore
    const now = Date.now();
    const chatStore1 = new ChatSessionStore({ paths });
    chatStore1.open();
    const session = chatStore1.createSession({
      operationId: "op-crash-1",
      profileId: "profile-1",
      workspace: null,
      createdAt: now,
    });
    chatStore1.close();
    const chatFile = path.join(paths.stateDir, "chat-sessions.json");
    const chatBackup = `${chatFile}.backup-${process.pid}-1111222233334444`;
    fs.writeFileSync(chatBackup, fs.readFileSync(chatFile), { mode: 0o600 });
    const chatStore2 = new ChatSessionStore({ paths });
    chatStore2.open();
    assert.equal(chatStore2.commitUncertain, false);
    assert.equal(chatStore2.listSessions().length, 1);
    assert.equal(chatStore2.listSessions()[0].id, session.id);
    assert.equal(fs.existsSync(chatBackup), false);
    chatStore2.createSession({
      operationId: "op-crash-2",
      profileId: "profile-1",
      workspace: null,
      createdAt: now + 1,
    });
    chatStore2.close();

    // 2. DesktopGroupSendJournalStore
    const journal1 = new DesktopGroupSendJournalStore({ userDataRoot: root });
    await journal1.open();
    await journal1.close();
    const journalFile = path.join(root, "group-send-journal", "journal.json");
    const journalBackup = `${journalFile}.backup-${process.pid}-5555666677778888`;
    fs.writeFileSync(journalBackup, fs.readFileSync(journalFile), { mode: 0o600 });
    const journal2 = new DesktopGroupSendJournalStore({ userDataRoot: root });
    await journal2.open();
    assert.equal(fs.existsSync(journalBackup), false);
    await journal2.close();

    // 3. ConversationCheckpointStore native memory anchor
    const cpTranscript = new TranscriptStore({ paths });
    cpTranscript.open();
    const cpStore = new ConversationCheckpointStore({ paths, transcriptStore: cpTranscript });
    cpStore.open();
    const anchorDir = path.join(paths.agentsDir, "profile-1", "checkpoints");
    fs.mkdirSync(anchorDir, { recursive: true, mode: 0o700 });
    const anchorFile = path.join(anchorDir, `${sha256("session-1")}.native-memory-anchor.json`);
    const body = {
      version: 3,
      profileId: "profile-1",
      sessionId: "session-1",
      nativeSessionId: "native-1",
      bindingId: "binding-1",
      memoryRevision: 1,
      memoryInvalidationRevision: 0,
      memoryFreshUntil: null,
      policyRevision: 1,
    };
    const anchorPayload = `${stableJson({ ...body, checksum: sha256(stableJson(body)) })}\n`;
    atomicWritePrivateFile(anchorFile, anchorPayload, { trustedRoot: root });
    const anchorBackup = `${anchorFile}.backup-${process.pid}-9999aaaabbbbcccc`;
    fs.writeFileSync(anchorBackup, anchorPayload, { mode: 0o600 });
    assert.equal(recoverInterruptedPrivateFile(anchorFile, { trustedRoot: root }), "recovered");
    assert.equal(fs.existsSync(anchorBackup), false);
    cpStore.close();
    cpTranscript.close();
  } finally {
    cleanup();
  }
});

test("acquirePrivateWriterLease cleans 0-byte, truncated, and dead contender candidates next to stale lock while preserving live contenders", () => {
  const { root, cleanup } = makeRoot();
  try {
    const dir = path.join(root, "locks");
    fs.mkdirSync(dir, { mode: 0o700 });
    const lockPath = path.join(dir, "store.writer.lock");
    const lockBasename = path.basename(lockPath);
    const deadPid1 = 999901;
    const deadPid2 = 999902;
    const deadPid3 = 999903;
    const deadLockPid = 999904;
    const liveContenderPid = 888801;
    const alivePids = new Set([process.pid, liveContenderPid]);
    const identities = new Map([
      [process.pid, "self-start-id"],
      [liveContenderPid, "live-contender-start-id"],
    ]);

    const nonce1 = "a".repeat(64);
    const nonce2 = "b".repeat(64);
    const nonce3 = "c".repeat(64);
    const nonceLock = "d".repeat(64);
    const nonceLive = "e".repeat(64);

    // 1. 0-byte dead candidate
    const zeroCandidate = path.join(dir, `${lockBasename}.candidate-${deadPid1}-${nonce1}`);
    fs.writeFileSync(zeroCandidate, "", { mode: 0o600 });

    // 2. Truncated dead candidate
    const truncatedCandidate = path.join(dir, `${lockBasename}.candidate-${deadPid2}-${nonce2}`);
    fs.writeFileSync(truncatedCandidate, '{"version":1,"pid":999902', { mode: 0o600 });

    // 3. Valid dead contender candidate (different inode from stale lock)
    const deadContenderName = `${lockBasename}.candidate-${deadPid3}-${nonce3}`;
    const deadContenderPath = path.join(dir, deadContenderName);
    fs.writeFileSync(deadContenderPath, `${JSON.stringify({
      version: 1,
      pid: deadPid3,
      startIdentity: "dead-contender-id",
      nonce: nonce3,
      candidateBasename: deadContenderName,
      createdAt: 1000,
    })}\n`, { mode: 0o600 });

    // 4. Live contender candidate (must NOT be unlinked)
    const liveContenderName = `${lockBasename}.candidate-${liveContenderPid}-${nonceLive}`;
    const liveContenderPath = path.join(dir, liveContenderName);
    fs.writeFileSync(liveContenderPath, `${JSON.stringify({
      version: 1,
      pid: liveContenderPid,
      startIdentity: "live-contender-start-id",
      nonce: nonceLive,
      candidateBasename: liveContenderName,
      createdAt: 1000,
    })}\n`, { mode: 0o600 });

    // 5. Stale lockPath with its own hardlinked companion candidate
    const staleLockCandidateName = `${lockBasename}.candidate-${deadLockPid}-${nonceLock}`;
    const staleLockCandidatePath = path.join(dir, staleLockCandidateName);
    fs.writeFileSync(staleLockCandidatePath, `${JSON.stringify({
      version: 1,
      pid: deadLockPid,
      startIdentity: "dead-lock-owner-id",
      nonce: nonceLock,
      candidateBasename: staleLockCandidateName,
      createdAt: 900,
    })}\n`, { mode: 0o600 });
    fs.linkSync(staleLockCandidatePath, lockPath);

    const lease = acquirePrivateWriterLease({
      lockPath,
      trustedRoot: root,
      processIsAlive: (pid) => alivePids.has(pid),
      getProcessIdentity: (pid) => identities.get(pid) || "",
    });
    assert.equal(lease.record.pid, process.pid);
    assert.equal(fs.existsSync(zeroCandidate), false, "0-byte dead candidate removed");
    assert.equal(fs.existsSync(truncatedCandidate), false, "truncated dead candidate removed");
    assert.equal(fs.existsSync(deadContenderPath), false, "dead contender candidate removed");
    assert.equal(fs.existsSync(staleLockCandidatePath), false, "stale lock companion removed");
    assert.equal(fs.existsSync(liveContenderPath), true, "live contender candidate preserved");
    lease.release();
  } finally {
    cleanup();
  }
});

test("acquirePrivateWriterLease preserves security checks on unsafe candidates", () => {
  const { root, cleanup } = makeRoot();
  try {
    const dir = path.join(root, "locks");
    fs.mkdirSync(dir, { mode: 0o700 });
    const lockPath = path.join(dir, "store.writer.lock");
    const lockBasename = path.basename(lockPath);
    const deadPid = 999905;
    const nonce = "f".repeat(64);
    const candidatePath = path.join(dir, `${lockBasename}.candidate-${deadPid}-${nonce}`);

    // Wide permissions on 0-byte candidate -> UNSAFE_PERMISSIONS
    fs.writeFileSync(candidatePath, "", { mode: 0o644 });
    fs.chmodSync(candidatePath, 0o644);
    assert.throws(
      () => acquirePrivateWriterLease({
        lockPath,
        trustedRoot: root,
        processIsAlive: (pid) => pid === process.pid,
        getProcessIdentity: () => "self-id",
      }),
      { code: "UNSAFE_PERMISSIONS" },
    );
    fs.unlinkSync(candidatePath);

    // Symlink candidate -> UNSAFE_SYMLINK
    const victim = path.join(root, "victim.txt");
    fs.writeFileSync(victim, "keep", { mode: 0o600 });
    fs.symlinkSync(victim, candidatePath);
    assert.throws(
      () => acquirePrivateWriterLease({
        lockPath,
        trustedRoot: root,
        processIsAlive: (pid) => pid === process.pid,
        getProcessIdentity: () => "self-id",
      }),
      { code: "UNSAFE_SYMLINK" },
    );
    assert.equal(fs.readFileSync(victim, "utf8"), "keep");
  } finally {
    cleanup();
  }
});

test("TranscriptStore recovers hardlinked/post-rename/ambiguous manifests in registerExistingSession and _load, while readOnly never mutates disk", () => {
  const { root, cleanup } = makeRoot();
  try {
    const paths = makePaths(root);
    const store = new TranscriptStore({ paths });
    store.open();
    store.appendEvent({
      profileId: "profile-1",
      sessionId: "session-1",
      id: transcriptEventId("t", "1"),
      runId: "run-1",
      kind: "user",
      content: { text: "hello crash recovery" },
      runtimeRef: null,
    });
    store.close();

    const sessionDir = path.join(paths.agentsDir, "profile-1", "transcripts", "session-1");
    const manifestPath = path.join(sessionDir, "manifest.json");

    // 1. Crash between linkSync and renameSync (nlink === 2 on manifest.json)
    const backupLink = `${manifestPath}.backup-${process.pid}-1122334455667788`;
    fs.linkSync(manifestPath, backupLink);
    assert.equal(fs.lstatSync(manifestPath).nlink, 2);

    // readOnly must not mutate disk
    const roStore = new TranscriptStore({ paths, readOnly: true });
    roStore.openReadOnly();
    assert.throws(() => roStore.listEvents("profile-1", "session-1"), { code: "UNSAFE_HARDLINK" });
    assert.equal(fs.existsSync(backupLink), true, "readOnly must not delete backup");
    roStore.close();

    // Writable registerExistingSession recovers automatically without UNSAFE_HARDLINK
    const rwStore = new TranscriptStore({ paths });
    rwStore.open();
    rwStore.registerExistingSession({ profileId: "profile-1", sessionId: "session-1" });
    assert.equal(fs.existsSync(backupLink), false);
    assert.equal(fs.lstatSync(manifestPath).nlink, 1);
    assert.equal(rwStore.listEvents("profile-1", "session-1").length, 1);
    rwStore.close();

    // 2. Ambiguous manifest state (multiple backups + .tmp) regenerates manifest.json from events.jsonl
    fs.writeFileSync(`${manifestPath}.backup-${process.pid}-aaaaaaaaaaaaaaaa`, "{}", { mode: 0o600 });
    fs.writeFileSync(`${manifestPath}.backup-${process.pid}-bbbbbbbbbbbbbbbb`, "{}", { mode: 0o600 });
    fs.writeFileSync(`${manifestPath}.tmp`, "{", { mode: 0o600 });
    const regenStore = new TranscriptStore({ paths });
    regenStore.open();
    regenStore.registerExistingSession({ profileId: "profile-1", sessionId: "session-1" });
    assert.equal(regenStore.getRevision("profile-1", "session-1"), 1);
    assert.equal(
      fs.readdirSync(sessionDir).filter((n) => n.startsWith("manifest.json.")).length,
      0,
    );
    regenStore.close();

    // 3. External hardlink (not a backup) still throws UNSAFE_HARDLINK
    const externalLink = path.join(root, "external-hardlink.json");
    fs.linkSync(manifestPath, externalLink);
    const strictStore = new TranscriptStore({ paths });
    strictStore.open();
    assert.throws(
      () => strictStore.registerExistingSession({ profileId: "profile-1", sessionId: "session-1" }),
      { code: "UNSAFE_HARDLINK" },
    );
    strictStore.close();
  } finally {
    cleanup();
  }
});

test("TranscriptStore._appendRecord ignores committed cleanup failure and isolates uncommitted manifest errors per session", () => {
  const { root, cleanup } = makeRoot();
  try {
    const paths = makePaths(root);

    // 1. cause.committed === true (post-commit backup unlink failure) does not poison store or session
    let failBackupUnlink = false;
    const cleanupFlakyFs = {
      ...fs,
      unlinkSync(target) {
        if (failBackupUnlink && String(target).includes("manifest.json.backup-")) {
          failBackupUnlink = false;
          throw Object.assign(new Error("injected manifest backup unlink EIO"), { code: "EIO" });
        }
        return fs.unlinkSync(target);
      },
    };
    const store1 = new TranscriptStore({ paths, fs: cleanupFlakyFs });
    store1.open();
    store1.appendEvent({
      profileId: "profile-1",
      sessionId: "session-a",
      id: "ev-1",
      runId: "run-1",
      kind: "user",
      content: { text: "first" },
      runtimeRef: null,
    });
    failBackupUnlink = true;
    const second = store1.appendEvent({
      profileId: "profile-1",
      sessionId: "session-a",
      id: "ev-2",
      runId: "run-1",
      kind: "assistant",
      content: { text: "second" },
      runtimeRef: null,
    });
    assert.equal(second.seq, 2);
    assert.equal(store1.poisonError, null);
    assert.equal(store1.sessionPoisonErrors.size, 0);
    // Next write to same session cleans up leftover backup and succeeds
    const third = store1.appendEvent({
      profileId: "profile-1",
      sessionId: "session-a",
      id: "ev-3",
      runId: "run-1",
      kind: "user",
      content: { text: "third" },
      runtimeRef: null,
    });
    assert.equal(third.seq, 3);
    store1.close();

    // 2. Uncommitted manifest error poisons ONLY the failing session, not other sessions
    let failRenameForSessionA = false;
    const renameFlakyFs = {
      ...fs,
      renameSync(from, to) {
        if (failRenameForSessionA && String(to).includes(`${path.sep}session-a${path.sep}manifest.json`)) {
          failRenameForSessionA = false;
          throw Object.assign(new Error("injected manifest rename EIO"), { code: "EIO" });
        }
        return fs.renameSync(from, to);
      },
    };
    const store2 = new TranscriptStore({ paths, fs: renameFlakyFs });
    store2.open();
    failRenameForSessionA = true;
    assert.throws(
      () => store2.appendEvent({
        profileId: "profile-1",
        sessionId: "session-a",
        id: "ev-4",
        runId: "run-1",
        kind: "assistant",
        content: { text: "fourth" },
        runtimeRef: null,
      }),
      (error) => error.code === "TRANSCRIPT_COMMIT_UNCERTAIN" && error.committedUncertain === true,
    );
    assert.equal(store2.poisonError, null, "global poisonError must remain null");
    assert.throws(
      () => store2.appendEvent({
        profileId: "profile-1",
        sessionId: "session-a",
        id: "ev-5",
        runId: "run-1",
        kind: "user",
        content: { text: "blocked on poisoned session" },
        runtimeRef: null,
      }),
      { code: "TRANSCRIPT_COMMIT_UNCERTAIN" },
    );
    // Healthy session-b is completely unaffected
    const healthy = store2.appendEvent({
      profileId: "profile-1",
      sessionId: "session-b",
      id: "ev-b1",
      runId: "run-b1",
      kind: "user",
      content: { text: "healthy session write" },
      runtimeRef: null,
    });
    assert.equal(healthy.seq, 1);
    store2.close();
  } finally {
    cleanup();
  }
});

test("server.js startup loop isolates one corrupt transcript session and finishes starting", async () => {
  const { root, cleanup } = makeRoot();
  try {
    const paths = makePaths(root);
    const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v),
      decryptString: (v) => Buffer.from(v).toString(),
    };

    // Seed two sessions in ChatSessionStore
    const now = Date.now();
    const chatStore = new ChatSessionStore({ paths });
    chatStore.open();
    const corruptSession = chatStore.createSession({
      operationId: "seed-corrupt",
      profileId: "profile-1",
      workspace: null,
      createdAt: now,
    });
    const healthySession = chatStore.createSession({
      operationId: "seed-healthy",
      profileId: "profile-1",
      workspace: null,
      createdAt: now + 1,
    });
    chatStore.close();

    // Seed healthy transcript and corrupt transcript
    const tStore = new TranscriptStore({ paths });
    tStore.open();
    tStore.appendEvent({
      profileId: "profile-1",
      sessionId: healthySession.id,
      id: "healthy-1",
      runId: "run-1",
      kind: "user",
      content: { text: "healthy session" },
      runtimeRef: null,
    });
    tStore.appendEvent({
      profileId: "profile-1",
      sessionId: corruptSession.id,
      id: "corrupt-1",
      runId: "run-1",
      kind: "user",
      content: { text: "will be corrupted" },
      runtimeRef: null,
    });
    tStore.close();

    // Corrupt events.jsonl of corruptSession (unrecoverable mid-log corruption) and remove manifest
    // so registerExistingSession falls back to _load and throws TRANSCRIPT_LOG_CORRUPT.
    const corruptDir = path.join(paths.agentsDir, "profile-1", "transcripts", corruptSession.id);
    fs.writeFileSync(path.join(corruptDir, "events.jsonl"), "{not-valid-json\n", { mode: 0o600 });
    fs.unlinkSync(path.join(corruptDir, "manifest.json"));

    const errorsLogged = [];
    const originalConsoleError = console.error;
    console.error = (...args) => {
      errorsLogged.push(args.join(" "));
    };
    const service = createAgentService({
      paths,
      safeStorage,
      prewarmMcpAuth: false,
      parentEnv: {},
      runtimeStorageHomedir: root,
      runtimeMcpGateIssuer: {
        open() {},
        createMcpServer() { return null; },
        close() {},
      },
      memoryCoreConfig: { memory: { search: { provider: "none", rememberAcrossConversations: false } } },
    });
    try {
      await service.start();
    } finally {
      console.error = originalConsoleError;
      await service.stop();
    }

    assert.ok(
      errorsLogged.some((line) => line.includes(corruptSession.id) && line.includes("TRANSCRIPT_LOG_CORRUPT")),
      `Expected logged error for corrupt session, got: ${JSON.stringify(errorsLogged)}`,
    );
  } finally {
    cleanup();
  }
});
