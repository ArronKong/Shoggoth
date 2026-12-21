"use strict";

const { createHash } = require("node:crypto");
const { FILE_PAGE_SIZE } = require("./agent-file-protocol");
const { readBoundedFile, sha256 } = require("./agent-file-store");
const { TERMINAL_WORK_RUN_STATUSES } = require("./work-run");

function invalid() {
  throw Object.assign(new Error("「帮你盯」执行与当前委托或原会话不匹配"), {
    code: "WATCH_TARGET_INVALID",
  });
}

// The same event may be claimed again after either store has committed. Neither
// the text of the prompt nor a Runtime's ephemeral ID belongs in this key.
function watchRunId(watchId, operationId) {
  return (
    "watch-run-" +
    createHash("sha256")
      .update(JSON.stringify([watchId, operationId]))
      .digest("hex")
  );
}

// This private journal is deliberately not a ChatSession. Native activity,
// approval records and the complete result can be reconciled without claiming
// the foreground thread, adding a user turn or seeding future memory.
function watchTranscriptId(run) {
  if (run.source !== "watch" || run.id !== watchRunId(run.sourceId, run.idempotencyKey)) invalid();
  return run.id;
}

class WatchWorkRuns {
  constructor({
    dispatcher,
    getCoordinator,
    executor,
    chatSessionStore,
    agentFileStore,
    assertCurrent,
  }) {
    this.dispatcher = dispatcher;
    this.getCoordinator = getCoordinator;
    this.executor = executor;
    this.sessions = chatSessionStore;
    this.files = agentFileStore;
    this.assertCurrent = assertCurrent;
    this.pending = new Map();
  }

  cancel(runId) {
    return this.getCoordinator().stopWatchRun(runId);
  }

  async execute({ watch, operationId, prompt, onRun, signal }) {
    signal?.throwIfAborted();
    const target = watch?.target;
    if (
      target?.kind !== "chat" ||
      !target.sessionKey ||
      !target.sessionId ||
      !target.messageId ||
      !/^watch-[a-f0-9]{64}$/u.test(watch.id) ||
      typeof operationId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(operationId)
    )
      invalid();
    const session = this.sessions.getSession(target.sessionKey);
    if (
      !session ||
      session.id !== target.sessionId ||
      session.profileId !== target.profileId ||
      !["draft", "ready"].includes(session.status)
    )
      invalid();
    const id = watchRunId(watch.id, operationId);
    const prior = this.dispatcher.getRun(id);
    let run =
      prior ||
      this.dispatcher.enqueue({
        id,
        source: "watch",
        sourceId: watch.id,
        idempotencyKey: operationId,
        profileId: target.profileId,
        workspace: session.workspace,
        retryOf: null,
      });
    if (
      run.id !== id ||
      run.source !== "watch" ||
      run.sourceId !== watch.id ||
      run.idempotencyKey !== operationId ||
      run.profileId !== session.profileId ||
      run.workspace !== session.workspace
    )
      invalid();

    const coordinator = this.getCoordinator();
    const check = () => {
      signal?.throwIfAborted();
      this.assertCurrent(run);
    };
    const abort = () => {
      void this.cancel(id).catch(() => {});
    };
    let subscription, lastStatus, observationError;
    const report = (current) => {
      if (!onRun || lastStatus === current.status) return;
      onRun(current);
      lastStatus = current.status;
    };
    try {
      report(run);
      check();
      if (!TERMINAL_WORK_RUN_STATUSES.has(run.status)) {
        signal?.addEventListener("abort", abort, { once: true });
        if (onRun)
          subscription = coordinator.subscribeRun(id, { streamId: null, afterSeq: 0 }, (event) => {
            if (
              !observationError &&
              ["status", "approval", "prompt", "terminal"].includes(event.type)
            ) {
              try {
                report(this.dispatcher.getRun(id));
              } catch (error) {
                observationError = error;
                abort();
              }
            }
          });
        let task = this.pending.get(id);
        if (!task) {
          // Reattach to a recovered native operation. Rebuilding today's prompt
          // would conflict with its frozen command and could replay a tool.
          const payload = { run, watch, prompt, operationId, recovered: !!prior };
          task =
            run.status !== "queued"
              ? coordinator.waitForTerminal(id)
              : prior
                ? this.executor.recover(payload)
                : this.executor.schedule(payload);
          this.pending.set(id, task);
        }
        try {
          await task;
        } finally {
          if (this.pending.get(id) === task) this.pending.delete(id);
        }
        if (observationError) throw observationError;
        run = this.dispatcher.getRun(id);
        if (!run || !TERMINAL_WORK_RUN_STATUSES.has(run.status)) invalid();
        report(run);
      }
      const usage = coordinator.getRunMessageMetadata(id, { profileId: run.profileId });
      if (run.status !== "completed") return { run, text: null, attachments: [], usage };
      check();
      const text = coordinator.getWatchFinalReply(id);
      const attachments = [],
        missingFiles = [];
      // AgentFile receipts alone identify published outputs. Never interpret
      // model text as a grant to open a path or an unrelated managed file.
      if (this.files) {
        let cursor = 0;
        do {
          const page = this.files.list({
            profileId: run.profileId,
            runId: id,
            sessionKey: null,
            cursor,
            limit: FILE_PAGE_SIZE,
            includeMissing: true,
          });
          for (const file of page.items) {
            if (
              file.profileId !== run.profileId ||
              file.source.kind !== "watch" ||
              file.source.runId !== id ||
              file.source.sourceId !== watch.id
            )
              invalid();
            try {
              const current = this.files.get({ profileId: run.profileId, fileId: file.fileId });
              if (
                current.path &&
                current.file.revision === file.revision &&
                sha256(await readBoundedFile(current.path, { privateFile: true })) === file.sha256
              ) {
                attachments.push(structuredClone(file));
              } else missingFiles.push(file.fileId);
            } catch {
              missingFiles.push(file.fileId);
            }
            check();
          }
          cursor = page.nextCursor;
        } while (cursor !== null);
      }
      return { run, text, attachments, missingFiles, usage };
    } catch (error) {
      if (this.dispatcher.getRun(id)?.status === "queued") await this.cancel(id);
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      subscription?.unsubscribe();
    }
  }
}

module.exports = { WatchWorkRuns, watchRunId, watchTranscriptId };
