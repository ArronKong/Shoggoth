"use strict";
const { serviceError } = require("./security");
const { createHash } = require("node:crypto");
const { mediaId, validAttachment } = require("./inspiration-media");
const { CHAT_MAX_PROMPT_BYTES } = require("./chat-attachments");
const { truncateUtf8 } = require("./context-compiler");
const { SECRET_REFERENCE_PATTERN } = require("../core/chat-secret-contract");

// Only private host IPC can record a completed voice exchange or prepare a frame.
// Only the desktop host may select public text from this display projection
// for an opted-in realtime voice session. Image references stay on the host.
const direct = require("./companion-direct");
const METHODS = new Set([
  ...direct.methods,
  "companion.agents",
  "companion.session",
  "companion.voiceSession",
  "companion.recordVoice",
  "companion.frame",
  "companion.prepare",
  "companion.discard",
]);
const ERRORS = [
  "COMPANION_STALE",
  "COMPANION_SENSITIVE",
  "COMPANION_UNAVAILABLE",
  "COMPANION_BUSY",
  "COMPANION_INVALID",
  "WEB_RATE_LIMITED",
  "WEB_QUOTA_EXCEEDED",
  "COMPANION_AUTH",
  "COMPANION_TIMEOUT",
  "COMPANION_MEDIA",
  "COMPANION_MODEL",
  "COMPANION_VERIFY",
  "COMPANION_CANCELED",
];
const MAX_FRAME = 1024 * 1024; // base64
const PART = 48 * 1024;
const MAX_TEXT = 12 * 1024;
const fail = (code = "COMPANION_INVALID") => {
  throw serviceError(code, "Screen companion unavailable");
};
const fields = (obj, names) =>
  obj &&
  Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === names.length &&
  names.every((key) => Object.hasOwn(obj, key));
const text = (value, max) =>
  typeof value === "string" &&
  value.isWellFormed() &&
  !value.includes("\0") &&
  Buffer.byteLength(value) <= max;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const hash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const voiceId = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const validTarget = (row) =>
  fields(row, [
    "profileId",
    "agentId",
    "name",
    "runtime",
    "runtimeAccountId",
    "model",
    "fingerprint",
  ]) &&
  text(row.agentId, 256) &&
  text(row.runtimeAccountId, 256) &&
  text(row.profileId, 256) &&
  text(row.name, 512) &&
  text(row.runtime, 64) &&
  (row.model === null || text(row.model, 512)) &&
  hash(row.fingerprint);
function validateResult(method, value) {
  if (direct.validResponse(method, value)) return value;
  if (method === "companion.agents" && Array.isArray(value) && value.every(validTarget))
    return value;
  if (
    (method === "companion.session" || method === "companion.voiceSession") &&
    (value === null ||
      (fields(value, ["sessionKey", "target", "history"]) &&
        text(value.sessionKey, 128) &&
        validTarget(value.target) &&
        Array.isArray(value.history) &&
        value.history.length <= 16 &&
        value.history.every(
          (item) =>
            (fields(item, ["role", "text"]) ||
              (method === "companion.voiceSession" &&
                fields(item, ["role", "text", "voiceId"]) &&
                voiceId(item.voiceId)) ||
              (method === "companion.session" &&
                fields(item, ["role", "text", "screenshotId"]) &&
                item.role === "user" &&
                mediaId(item.screenshotId))) &&
            ["user", "assistant"].includes(item.role) &&
            text(item.text, MAX_TEXT),
        )))
  )
    return value;
  if (
    method === "companion.prepare" &&
    fields(value, ["attachment"]) &&
    validAttachment(value.attachment) &&
    !value.attachment.local &&
    ["image/jpeg", "image/png"].includes(value.attachment.mimeType)
  )
    return value;
  if (
    method === "companion.discard" &&
    fields(value, ["saved"]) &&
    typeof value.saved === "boolean"
  )
    return value;
  if ((method === "companion.frame" || method === "companion.recordVoice") && value === true)
    return true;
  fail();
}
function publicCode(error) {
  if (ERRORS.includes(error?.code)) return error.code;
  if (/AUTH_REQUIRED|UNAUTHENTICATED/.test(error?.code)) return "COMPANION_AUTH";
  if (/TIMEOUT/.test(error?.code)) return "COMPANION_TIMEOUT";
  if (/SECRET_MEDIA/.test(error?.code)) return "COMPANION_MEDIA";
  if (/STALE|PROFILE_UNAVAILABLE/.test(error?.code)) return "COMPANION_STALE";
  if (/BUSY/.test(error?.code)) return "COMPANION_BUSY";
  return "COMPANION_MODEL";
}

function createScreenCompanion({
  products,
  getCoordinator,
  getMediaStore,
  media,
  secrets,
  sessions,
  transcripts,
  actions,
}) {
  const pending = new Map();
  function conversation(profileId, forVoice) {
    const session = sessions.getCompanionSession(profileId);
    if (!session) return null;
    const { sessionKey } = session;
    const target = getCoordinator().companionTarget(profileId, sessionKey);
    const events = transcripts.eventsView(profileId, session.id);
    const history = [];
    let remaining = 24 * 1024;
    for (let i = events.length - 1; i >= 0 && history.length < 16; i--) {
      if (events[i].contextExcluded || !["user", "assistant"].includes(events[i].kind)) continue;
      const event = transcripts.displayEvent(profileId, session.id, events[i]);
      if (
        !event ||
        event.content?.phase === "commentary" ||
        typeof event.content?.text !== "string" ||
        !event.content.text
      )
        continue;
      const projected = secrets.projectText(
        { profileId, sessionId: sessionKey },
        event.content.text,
      );
      const item = {
        role: event.kind,
        text: truncateUtf8(projected.replace(SECRET_REFERENCE_PATTERN, "[redacted]"), MAX_TEXT)
          .content,
      };
      const screenshotId = event.content.companionScreenshot?.id;
      if (forVoice && voiceId(event.content.companionVoice))
        item.voiceId = event.content.companionVoice;
      if (!forVoice && event.kind === "user" && mediaId(screenshotId))
        item.screenshotId = screenshotId;
      remaining -= Buffer.byteLength(JSON.stringify(item));
      if (remaining < 0) break;
      history.unshift(item);
    }
    return { sessionKey, target, history };
  }
  const forget = (id) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.controller.abort();
    if (entry.frame) getMediaStore().releaseScreen(entry.frame.attachment.id);
    entry.data = "";
  };
  function addPart(params) {
    const { operationId, data, offset } = params;
    if (
      !fields(params, ["operationId", "data", "offset"]) ||
      !text(data, PART) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset + data.length > MAX_FRAME
    )
      fail();
    if (!pending.has(operationId)) {
      if (offset !== 0) fail();
      if (pending.size >= 4) fail("COMPANION_BUSY");
      const timer = setTimeout(() => forget(operationId), 20_000);
      timer.unref?.();
      pending.set(operationId, {
        data: "",
        controller: new AbortController(),
        timer,
        running: false,
      });
    }
    const entry = pending.get(operationId);
    if (entry.running || entry.data.length !== offset) fail();
    entry.data += data;
    return true;
  }
  async function handle(method, params, { signal, assertCurrent } = {}) {
    if (direct.methods.has(method) && actions)
      return actions.handle(method, params, { signal, assertCurrent });
    if (method === "companion.session" || method === "companion.voiceSession") {
      if (!fields(params, ["profileId"]) || !text(params.profileId, 256)) fail();
      const voice = method === "companion.voiceSession";
      const current = conversation(params.profileId, voice);
      if (voice && current && !signal?.aborted) actions?.warm?.(params.profileId);
      return current;
    }
    if (method === "companion.recordVoice") {
      if (!fields(params, ["profileId", "agentId", "sessionKey", "turnId", "question", "answer"]))
        fail();
      const { profileId, agentId, sessionKey, turnId, question, answer } = params;
      if (
        !text(profileId, 256) ||
        !text(agentId, 256) ||
        !text(sessionKey, 128) ||
        !voiceId(turnId) ||
        ![question, answer].every(
          (value) => text(value, 24 * 1024) && value.length <= 8000 && value.trim(),
        )
      )
        fail();
      signal.throwIfAborted();
      assertCurrent();
      const session = sessions.getCompanionSession(profileId);
      if (
        session?.sessionKey !== sessionKey ||
        getCoordinator().companionTarget(profileId, sessionKey).agentId !== agentId
      )
        fail("COMPANION_STALE");
      for (const value of [question, answer]) {
        const detection = require("./secret-detector").detectSecrets(value);
        if (
          detection.matches.length ||
          detection.ambiguous.length ||
          value.match(SECRET_REFERENCE_PATTERN) ||
          secrets.projectText({ profileId, sessionId: sessionKey }, value) !== value
        )
          fail("COMPANION_SENSITIVE");
      }
      // This is history, never a request to start a run or execute the quoted speech.
      transcripts.appendDialogue({
        profileId,
        sessionId: session.id,
        user: {
          id: "companion-voice-user-" + turnId,
          content: { text: question, transcriptType: "text", companionVoice: turnId },
        },
        assistant: {
          id: "companion-voice-assistant-" + turnId,
          content: {
            text: answer,
            transcriptType: "text",
            phase: "final_answer",
            companionVoice: turnId,
          },
        },
      });
      return true;
    }
    if (method === "companion.agents") {
      if (!fields(params, [])) fail();
      const rows = [];
      for (const profile of products.listAgentProfiles()) {
        if (!profile.enabled) continue;
        try {
          const row = getCoordinator().companionTarget(profile.id);
          if (validTarget(row)) rows.push(row);
        } catch {
          /* A disabled or incompatible binding cannot be selected. */
        }
      }
      return rows;
    }
    const id = params?.operationId;
    if (typeof id !== "string" || !/^send-[a-f0-9]{64}$/.test(id)) fail();
    if (method === "companion.frame") return addPart(params);
    const entry = pending.get(id);
    if (method === "companion.discard" && fields(params, ["operationId"])) {
      forget(id);
      return { saved: entry?.frame?.saved === true };
    }
    if (method !== "companion.prepare" || !entry || entry.running) fail();
    entry.running = true;
    clearTimeout(entry.timer);
    const combined = AbortSignal.any([
      entry.controller.signal,
      signal,
      AbortSignal.timeout(120_000),
    ]);
    const check = () => {
      combined.throwIfAborted();
      assertCurrent();
    };
    try {
      const {
        profileId,
        fingerprint,
        question,
        sessionKey,
        pointer,
        saveScreenshots = false,
      } = params;
      const keys = [
        "operationId",
        "profileId",
        "fingerprint",
        "question",
        "sessionKey",
        "pointer",
        "digest",
      ];
      if (Object.hasOwn(params, "saveScreenshots")) keys.push("saveScreenshots");
      if (
        !fields(params, keys) ||
        typeof saveScreenshots !== "boolean" ||
        !text(profileId, 256) ||
        !hash(fingerprint) ||
        !text(question, CHAT_MAX_PROMPT_BYTES) ||
        !question.trim() ||
        !text(sessionKey, 128) ||
        (pointer !== null &&
          (!Array.isArray(pointer) ||
            pointer.length !== 2 ||
            !pointer.every((n) => Number.isFinite(n) && n >= 0 && n <= 1))) ||
        digest(entry.data) !== params.digest
      )
        fail();
      const coordinator = getCoordinator();
      const checkTarget = () => {
        if (
          sessions.getCompanionSession(profileId)?.sessionKey !== sessionKey ||
          coordinator.companionTarget(profileId, sessionKey).fingerprint !== fingerprint
        )
          fail("COMPANION_STALE");
      };
      check();
      checkTarget();
      const scope = { profileId, sessionId: "screen_companion:" + id };
      const detection = require("./secret-detector").detectSecrets(question);
      if (
        detection.matches.length ||
        detection.ambiguous.length ||
        secrets.projectText(scope, question) !== question ||
        question.match(SECRET_REFERENCE_PATTERN)
      )
        fail("COMPANION_SENSITIVE");
      const safe = await media.projectInline(
        scope,
        { data: entry.data, mimeType: "image/jpeg" },
        { signal: combined, maxImageBytes: 768 * 1024 },
      );
      entry.data = "";
      check();
      if (!["image/png", "image/jpeg"].includes(safe?.mimeType) || !safe.data?.length)
        fail("COMPANION_MEDIA");
      checkTarget();
      actions?.warm?.(profileId);
      entry.frame = getMediaStore().stageScreen(
        {
          sessionKey,
          operationId: id,
          pointer,
          saveScreenshots,
          check(prompt) {
            if (prompt !== question || pending.get(id) !== entry) fail("COMPANION_STALE");
            checkTarget();
          },
        },
        safe,
      );
      // The desktop releases the handle on completion, stop or shutdown.
      // Bound orphaned handles if the desktop disappears without closing IPC.
      entry.timer = setTimeout(() => forget(id), 60 * 60_000);
      entry.timer.unref?.();
      return { attachment: entry.frame.attachment };
    } catch (error) {
      forget(id);
      throw error;
    }
  }
  return {
    handle,
    close() {
      for (const id of pending.keys()) forget(id);
      actions?.close?.();
    },
  };
}
module.exports = {
  createScreenCompanion,
  METHODS,
  ERRORS,
  PART,
  MAX_FRAME,
  validateResult,
  publicCode,
  digest,
};
