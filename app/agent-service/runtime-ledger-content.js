"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { atomicWritePrivateFile, readPrivateFile, statIfExists } = require("./private-file");
const { ensurePrivateDirectoryTree, serviceError, validatePrivateFileStat } = require("./security");
const { MESSAGE_BYTES, LARGE_RESULT_BYTES } = require("./runtime-capacity");

const INLINE_BYTES = 64 * 1024;
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const corrupt = () =>
  serviceError("RUNTIME_LEDGER_CONTENT_INVALID", "Invalid runtime message body");

function validLedgerText(text) {
  if (typeof text === "string")
    return text.isWellFormed() && !text.includes("\0") && Buffer.byteLength(text) <= MESSAGE_BYTES;
  return (
    !!text &&
    Object.getPrototypeOf(text) === Object.prototype &&
    Object.keys(text).length === 2 &&
    typeof text.sha256 === "string" &&
    /^[a-f0-9]{64}$/u.test(text.sha256) &&
    Number.isSafeInteger(text.bytes) &&
    text.bytes > 0 &&
    text.bytes <= MESSAGE_BYTES
  );
}

function bodyPath(ledger, sessionId, ref) {
  const root = path.dirname(ledger.ledgerPath ?? ledger.file);
  const dir = path.join(root, "runtime-content", hash(sessionId));
  ensurePrivateDirectoryTree(dir, ledger.trustedRoot);
  return path.join(dir, ref.sha256 + ".txt");
}

function readBody(ledger, sessionId, ref) {
  if (!validLedgerText(ref) || typeof ref === "string") throw corrupt();
  const bytes = readPrivateFile(bodyPath(ledger, sessionId, ref), {
    fs: ledger.fs,
    maxBytes: ref.bytes,
  });
  if (bytes.length !== ref.bytes || hash(bytes) !== ref.sha256) throw corrupt();
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (!validLedgerText(text)) throw corrupt();
  return text;
}

function storeBody(ledger, sessionId, text, created) {
  if (typeof text !== "string" || !validLedgerText(text)) throw corrupt();
  const ref = { sha256: hash(text), bytes: Buffer.byteLength(text) };
  const file = bodyPath(ledger, sessionId, ref);
  if (statIfExists(ledger.fs, file)) readBody(ledger, sessionId, ref);
  else {
    atomicWritePrivateFile(file, text, { fs: ledger.fs, trustedRoot: ledger.trustedRoot });
    created.push([sessionId, ref]);
  }
  return ref;
}

// The ledger is a per-workspace index. Move large bodies out of its copy-on-write
// snapshot before committing it. Never mutate a host's live message objects.
// Old inline records remain readable and migrate on the next successful write.
function separateLedgerBodies(ledger, data, created) {
  let inline = 0;
  for (const session of data.sessions)
    for (const turn of session.turns) {
      const messages = turn.assistantMessages;
      for (let i = 0; i < messages.length; i++) {
        const message = messages[i];
        if (typeof message.text !== "string") continue;
        const bytes = Buffer.byteLength(message.text);
        if (bytes <= INLINE_BYTES && (bytes <= 1024 || inline + bytes <= MESSAGE_BYTES / 2)) {
          inline += bytes;
          continue;
        }
        const ref = storeBody(ledger, session.id, message.text, created);
        if (turn.assistantMessages === messages) turn.assistantMessages = messages.slice();
        turn.assistantMessages[i] = { ...message, text: ref };
      }
    }
}

// Use only validated, session-local hashes. Never recurse through directories
// or follow paths supplied by a host. Multiple turns can share the same body.
function references(data) {
  const result = new Map();
  for (const session of data?.sessions ?? [])
    for (const turn of session.turns) {
      for (const { text } of turn.assistantMessages) {
        if (typeof text !== "string")
          result.set(session.id + ":" + text.sha256, [session.id, text]);
      }
    }
  return result;
}

function removeBodies(ledger, entries) {
  for (const [id, ref] of entries) {
    if (!validLedgerText(ref) || typeof ref === "string") throw corrupt();
    const file = bodyPath(ledger, id, ref);
    const stat = statIfExists(ledger.fs, file);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw corrupt();
    validatePrivateFileStat(stat, file);
    ledger.fs.unlinkSync(file);
  }
}

// Persist deletion intent before replacing the index. Only remove unreferenced
// bodies after a successful commit. A crash or filesystem error can then be
// retried on open without disturbing an unrelated conversation's next turn.
function cleanupPath(ledger) {
  return (ledger.ledgerPath ?? ledger.file) + ".body-cleanup";
}

function pendingCleanup(ledger) {
  const file = cleanupPath(ledger);
  if (!statIfExists(ledger.fs, file)) return [];
  const list = JSON.parse(readPrivateFile(file, { fs: ledger.fs, maxBytes: LARGE_RESULT_BYTES }));
  if (
    !Array.isArray(list) ||
    !list.every(
      (item) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === "string" &&
        item[0].length <= 512 &&
        typeof item[1] === "object" &&
        validLedgerText(item[1]),
    )
  )
    throw corrupt();
  return list;
}

function retryBodyCleanup(ledger, strict = false) {
  try {
    const pending = pendingCleanup(ledger);
    if (!pending.length) return;
    const retained = references(ledger.data);
    removeBodies(
      ledger,
      pending.filter(([id, ref]) => !retained.has(id + ":" + ref.sha256)),
    );
    ledger.fs.unlinkSync(cleanupPath(ledger));
  } catch (error) {
    if (strict)
      throw serviceError("RUNTIME_LEDGER_CLEANUP_FAILED", "Message body cleanup pending", {
        cause: error,
      });
  }
}

function writeLedger(ledger, next, tooLarge) {
  const created = [];
  const old = references(ledger.data);
  let committing = false,
    removing = false;
  try {
    separateLedgerBodies(ledger, next, created);
    const serialized = JSON.stringify(next) + "\n";
    if (Buffer.byteLength(serialized) > LARGE_RESULT_BYTES) throw tooLarge();
    const retained = references(next);
    const removed = [...old].filter(([key]) => !retained.has(key)).map(([, entry]) => entry);
    if (removed.length) {
      const intent = JSON.stringify([...pendingCleanup(ledger), ...removed]);
      if (Buffer.byteLength(intent) > LARGE_RESULT_BYTES) throw tooLarge();
      atomicWritePrivateFile(cleanupPath(ledger), intent, {
        fs: ledger.fs,
        trustedRoot: ledger.trustedRoot,
      });
      removing = true;
    }
    committing = true;
    atomicWritePrivateFile(ledger.ledgerPath ?? ledger.file, serialized, {
      fs: ledger.fs,
      trustedRoot: ledger.trustedRoot,
    });
  } catch (error) {
    // An uncertain index commit may refer to the newly written bodies.
    if (committing && error.committed === true) ledger.data = next;
    if (!committing || (!error.committed && !error.committedUncertain)) {
      removeBodies(
        ledger,
        created.filter(([id, ref]) => !old.has(id + ":" + ref.sha256)),
      );
    }
    throw error;
  }
  ledger.data = next;
  if (removing) retryBodyCleanup(ledger, true);
}

// Session and acceptance checks run in the native host first. Scan every turn
// for operation markers, but load assistant text only for the requested turn.
// An unscoped caller must still get complete history or a bounded failure.
function projectLedgerSession(ledger, session, input, project) {
  if (input.includeTurns !== true) return project(session, false);
  const { operationId, turnId = null } = input;
  const metadata = input.includeItems === false && !operationId;
  let bytes = 0;
  const turns = session.turns.map((turn) => {
    if (metadata || (operationId && turn.id !== turnId)) return { ...turn, assistantMessages: [] };
    const assistantMessages = turn.assistantMessages.map((message) => {
      const body = message.text;
      bytes += typeof body === "string" ? Buffer.byteLength(body) : body.bytes;
      if (bytes > LARGE_RESULT_BYTES)
        throw serviceError("RUNTIME_OUTPUT_LIMIT_EXCEEDED", "History projection exceeds limit");
      return typeof body === "string"
        ? message
        : { ...message, text: readBody(ledger, session.id, body) };
    });
    return { ...turn, assistantMessages };
  });
  const result = project({ ...session, turns }, true);
  if (operationId) result.historyScope = { operationId, complete: true, turnId };
  for (const turn of result.turns) {
    if (metadata || (operationId && turn.id !== turnId)) {
      turn.items = metadata
        ? []
        : turn.items.filter((item) => item.type === "userMessage" && item.clientId === operationId);
      turn.itemsView = turn.items.length ? "summary" : "notLoaded";
    }
  }
  return result;
}

module.exports = {
  validLedgerText,
  writeLedger,
  retryBodyCleanup,
  projectLedgerSession,
  readBody,
  storeBody,
  removeBodies,
};
