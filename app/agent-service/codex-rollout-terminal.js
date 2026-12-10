"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { UUID } = require("./codex-desktop-session-store");
const CONFLICT = Object.freeze({ conflict: true });

// Only structured events can bind the accepted operation and turn. Reading a
// final answer (or text that quotes a JSON event) never proves completion.
async function scanTerminal(lines, thread, turnId, operationId) {
  let header = false,
    started = false,
    user = false,
    terminal = null,
    finalMessage = null;
  for await (const line of lines) {
    const { type, payload } = JSON.parse(line);
    if (!header) {
      if (
        type !== "session_meta" ||
        payload?.id !== thread.id ||
        (payload.thread_source ?? null) !== (thread.threadSource ?? null)
      )
        return CONFLICT;
      header = true;
      continue;
    }
    if (type === "session_meta") return CONFLICT;
    if (
      type === "response_item" &&
      started &&
      !terminal &&
      payload?.type === "message" &&
      payload.role === "assistant" &&
      payload.phase === "final_answer" &&
      payload.status === "completed" &&
      payload.internal_chat_message_metadata_passthrough?.turn_id === turnId
    ) {
      finalMessage =
        typeof payload.id === "string" &&
        Array.isArray(payload.content) &&
        payload.content.every(
          (part) => part?.type === "output_text" && typeof part.text === "string",
        )
          ? {
              id: payload.id,
              type: "agentMessage",
              phase: "final_answer",
              text: payload.content.map((part) => part.text).join(""),
            }
          : null;
    }
    if (type !== "event_msg" || !payload) continue;
    if (started && payload.type === "thread_rolled_back") return CONFLICT;
    const target = payload.turn_id === turnId;
    if (target && payload.type === "task_started") {
      if (started) return CONFLICT;
      started = true;
    }
    if (payload.type === "item_completed" && payload.item?.type === "UserMessage") {
      if (payload.item.client_id === operationId) {
        if (!target || !started || user || terminal || payload.thread_id !== thread.id)
          return CONFLICT;
        user = true;
      } else if (target && !user) {
        // Subsequent steering messages have distinct client IDs.
        return CONFLICT;
      }
    }
    if (target && payload.root_turn_id != null && payload.root_turn_id !== turnId) return CONFLICT;
    if (target && (payload.type === "task_complete" || payload.type === "turn_aborted")) {
      if (terminal) return CONFLICT;
      if (!started || !user) return null;
      let status = "completed";
      if (payload.type === "turn_aborted") status = "interrupted";
      else if (payload.error != null) status = "failed";
      const items =
        status === "completed" &&
        finalMessage &&
        payload.last_agent_message === finalMessage.text &&
        Buffer.byteLength(finalMessage.text) <= 1024 * 1024
          ? [finalMessage]
          : [];
      terminal = { id: turnId, status, items };
    }
  }
  return terminal;
}

async function readCodexRolloutTerminal(home, thread, turnId, operationId, maxBytes) {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    typeof home !== "string" ||
    !path.isAbsolute(home) ||
    typeof operationId !== "string" ||
    !operationId ||
    !UUID.test(thread.id) ||
    !UUID.test(turnId) ||
    typeof thread.path !== "string" ||
    !path.isAbsolute(thread.path)
  )
    return null;
  const relative = path
    .relative(path.join(home, "sessions"), thread.path)
    .split(path.sep)
    .join("/");
  if (
    !/^\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/u.test(relative) ||
    !relative.endsWith("-" + thread.id + ".jsonl")
  )
    return null;
  let file;
  try {
    const expected = path.join(await fs.promises.realpath(home), "sessions", relative);
    if ((await fs.promises.realpath(thread.path)) !== expected) return null;
    file = await fs.promises.open(
      expected,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const before = await file.stat();
    if (
      !before.isFile() ||
      before.size === 0 ||
      before.size > maxBytes ||
      (process.getuid && (before.mode & 0o022 || before.uid !== process.getuid()))
    )
      return null;
    const tail = Buffer.alloc(1);
    if ((await file.read(tail, 0, 1, before.size - 1)).bytesRead !== 1 || tail[0] !== 10)
      return null;
    const stream = file.createReadStream({
      start: 0,
      end: before.size - 1,
      autoClose: false,
      encoding: "utf8",
    });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let proof;
    try {
      proof = await scanTerminal(lines, thread, turnId, operationId);
    } finally {
      lines.close();
      stream.destroy();
    }
    const after = await fs.promises.lstat(expected);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.ctimeMs !== before.ctimeMs ||
      (await fs.promises.realpath(thread.path)) !== expected
    )
      return null;
    return proof;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

module.exports = { readCodexRolloutTerminal };
