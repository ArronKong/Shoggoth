"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { JsonlProductStore } = require("../agent-service/product-store");
const { ChatSessionStore } = require("../agent-service/chat-session-store");
const { TranscriptStore } = require("../agent-service/transcript-store");
const { GroupChatStore } = require("../agent-service/group-chat-store");
const { publicGroupView, publicMessage } = require("../agent-service/group-chat-service");
const {
  validateResult: validateGroupChatServiceResult,
} = require("../agent-service/group-chat-protocol");
const { createQueryCursorCodec } = require("../agent-service/chat-service-protocol");
const {
  paginateTranscriptEvents,
  withoutLegacyCompactionDuplicates,
  transcriptHistoryPosition,
} = require("../agent-service/chat-service-controller");
const { publicCronEventFilter } = require("../agent-service/cron-output-policy");
const {
  createLegacyBorrowedToolProjector,
} = require("../agent-service/codex-thread-history-reader");
const { lstatIfExists } = require("../agent-service/security");
const { readPrivateFile } = require("../agent-service/private-file");
const {
  historySource,
  historyPageOptions,
  encodeHistoryCursor,
  decodeHistoryCursor,
  historyPage,
} = require("./chat-history-page");

const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_HISTORY_ITEMS = 8_192;
const MAX_PREVIEW_PAGES = 256;
const GROUP_HISTORY_MAX_BYTES = 48 * 1024;

function isSettledTranscriptFiles(paths, profileId, sessionId) {
  const dir = path.join(paths.agentsDir, profileId, "transcripts", sessionId);
  const logPath = path.join(dir, "events.jsonl");
  const manifestPath = path.join(dir, "manifest.json");
  const logStat = lstatIfExists(logPath);
  const manifestStat = lstatIfExists(manifestPath);
  if (
    !logStat?.isFile?.() ||
    logStat.isSymbolicLink?.() ||
    !manifestStat?.isFile?.() ||
    manifestStat.isSymbolicLink?.()
  ) {
    return false;
  }
  if (logStat.size === 0) return false;
  const fd = fs.openSync(logPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const tail = Buffer.alloc(1);
    const read = fs.readSync(fd, tail, 0, 1, logStat.size - 1);
    return read === 1 && tail[0] === 0x0a;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Strictly read-only, zero-write, fail-closed cold startup preview for native
 * Shoggoth conversations while the background Agent Service is still booting.
 *
 * Uses each authoritative store's explicit `openReadOnly()` path (never acquires
 * writer locks, never runs migrations or repairs, never touches secrets/keychain,
 * and never persists to browser storage). Every mutation and send stays gated on
 * the live Agent Service; once the Service starts, the preview is closed and
 * discarded and the UI silently revalidates against the live Service.
 */
function createShoggothColdPreview({
  paths,
  backendId = "shoggoth",
  compareProfiles,
  runtimeAccountReferenceCounts,
  profileToAgent,
  profileAtRuntimeBinding,
  sessionToRow,
  parseGatewaySessionKey,
  reassembleHistory,
  projectNativeHistory,
  now = Date.now,
}) {
  if (
    !paths?.stateDir ||
    !paths?.stateSnapshotPath ||
    !paths?.eventLogPath ||
    !paths?.agentsDir ||
    !paths?.trustedRoot
  ) {
    return null;
  }
  if (!lstatIfExists(paths.stateSnapshotPath)) return null;

  let productStore = null;
  let chatSessionStore = null;
  let transcriptStore = null;
  let closed = false;
  const cursorCodec = createQueryCursorCodec({ secret: crypto.randomBytes(32) });

  const cleanup = () => {
    closed = true;
    try {
      transcriptStore?.close();
    } catch {}
    try {
      chatSessionStore?.close();
    } catch {}
    try {
      productStore?.close();
    } catch {}
    transcriptStore = null;
    chatSessionStore = null;
    productStore = null;
  };

  try {
    productStore = new JsonlProductStore({ paths, readOnly: true });
    productStore.openReadOnly();
    chatSessionStore = new ChatSessionStore({
      paths,
      readOnly: true,
      getProfileBinding(profileId, bindingId) {
        return productStore.getAgentRuntimeBinding(
          profileId,
          bindingId ?? productStore.getAgentProfile(profileId)?.defaultBindingId,
        );
      },
    });
    chatSessionStore.openReadOnly();
    transcriptStore = new TranscriptStore({ paths, readOnly: true });
    transcriptStore.openReadOnly();
  } catch {
    cleanup();
    return null;
  }

  // Snapshot group metadata via a short-lived immutable read-only handle and
  // immediately close SQLite before Agent Service acquires the writer lock.
  let groupSnapshot = null;
  try {
    const groupStore = new GroupChatStore({ paths, readOnly: true, now });
    groupStore.openReadOnly();
    try {
      const internalSessions = groupStore.listInternalSessions();
      const internalSessionKeys = new Set(groupStore.internalSessionKeys);
      const activeList = validateGroupChatServiceResult(
        "group.list",
        {
          groups: groupStore
            .listGroups({ includeArchived: false })
            .map((view) => publicGroupView(view, productStore)),
          internalSessions,
        },
        { includeArchived: false },
      );
      const allList = validateGroupChatServiceResult(
        "group.list",
        {
          groups: groupStore
            .listGroups({ includeArchived: true })
            .map((view) => publicGroupView(view, productStore)),
          internalSessions,
        },
        { includeArchived: true },
      );
      const byId = new Map(allList.groups.map((view) => [view.group.id, view]));
      groupSnapshot = { activeList, allList, byId, internalSessionKeys };
    } finally {
      groupStore.close();
    }
  } catch {
    groupSnapshot = null;
  }

  const enabledProfiles = productStore
    .listAgentProfilesReadOnly()
    .filter((profile) => profile && profile.enabled)
    .sort(compareProfiles);
  const sharedCounts = runtimeAccountReferenceCounts(enabledProfiles);
  const profilesById = new Map();
  const profilesByAgent = new Map();
  const agents = [];
  for (const profile of enabledProfiles) {
    profilesById.set(profile.id, profile);
    profilesByAgent.set(profile.agentId, profile);
    const defaultBinding = productStore.getAgentRuntimeBinding(
      profile.id,
      profile.defaultBindingId,
    );
    agents.push(
      profileToAgent(
        profileAtRuntimeBinding(profile, defaultBinding),
        backendId,
        sharedCounts.get(profile.runtimeAccountId) || 1,
        undefined,
      ),
    );
  }

  // Read background-task child session keys strictly read-only so background
  // worker sessions never flash into the user's direct-chat sidebar during boot.
  const backgroundChildKeys = new Set();
  try {
    const bgIndexPath = path.join(paths.stateDir, "background-tasks", "index-v1.json");
    if (lstatIfExists(bgIndexPath)) {
      const parsed = JSON.parse(
        readPrivateFile(bgIndexPath, { maxBytes: 16 * 1024 * 1024 }).toString("utf8"),
      );
      if (parsed && parsed.version === 1 && Array.isArray(parsed.tasks)) {
        for (const task of parsed.tasks) {
          if (typeof task?.childSessionKey === "string" && task.childSessionKey) {
            backgroundChildKeys.add(task.childSessionKey);
          }
        }
      }
    }
  } catch {
    // Fail soft: missing or mid-write index never blocks direct-chat preview.
  }

  const isHiddenSession = (session) => {
    if (!session || session.status === "archived" || session.status === "delete_pending")
      return true;
    if (groupSnapshot?.internalSessionKeys.has(session.sessionKey)) return true;
    if (backgroundChildKeys.has(session.sessionKey)) return true;
    if (session.parentSessionKey || session.backgroundTaskId) return true;
    return false;
  };

  const sessionsByKey = new Map();
  const rows = [];
  for (const session of chatSessionStore.listSessions()) {
    if (isHiddenSession(session)) continue;
    const profile = profilesById.get(session.profileId);
    if (!profile) continue;
    const binding = productStore.getAgentRuntimeBinding(
      profile.id,
      session.runtimeBindingId ?? profile.defaultBindingId,
    );
    const effectiveProfile = profileAtRuntimeBinding(profile, binding);
    sessionsByKey.set(session.sessionKey, session);
    const listed = chatSessionStore.isCompanionSession(session.sessionKey)
      ? { ...session, source: "companion" }
      : session;
    rows.push(sessionToRow(effectiveProfile, listed, backendId));
  }
  rows.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));

  const legacyToolProjector = createLegacyBorrowedToolProjector(paths);
  const readRun = (runId) => {
    try {
      return productStore?.getWorkRun(runId) ?? null;
    } catch {
      return null;
    }
  };

  const readSingleHistoryFrame = (profile, session, cursor, limit) => {
    const params = { sessionKey: session.sessionKey, cursor, limit };
    const events = transcriptStore.eventsView(profile.id, session.id);
    if (!Array.isArray(events) || events.length === 0) return null;
    const position = transcriptHistoryPosition(params, cursorCodec);
    const isPublic = publicCronEventFilter(() => null);
    const page = (source, precedingEvent) =>
      paginateTranscriptEvents({
        params,
        responseId: "cold-preview",
        cursorCodec,
        position,
        events: withoutLegacyCompactionDuplicates(source, precedingEvent).filter(isPublic),
        resolveDisplay: (event) => transcriptStore.displayEvent(profile.id, session.id, event),
        projectLegacyTool: (event) => legacyToolProjector(event),
        getRunSource: (runId) => readRun(runId)?.source,
        getTurnTiming: (runId) => {
          const run = readRun(runId);
          if (
            !run ||
            run.profileId !== session.profileId ||
            !Number.isSafeInteger(run.createdAt) ||
            !Number.isSafeInteger(run.finishedAt) ||
            run.createdAt < 0 ||
            run.finishedAt < run.createdAt
          )
            return undefined;
          return { startedAt: run.createdAt, finishedAt: run.finishedAt };
        },
      });
    const count = 2 * (limit + 1);
    if (events.length > count && typeof transcriptStore.historyWindow === "function") {
      const { start, end } = transcriptStore.historyWindow(
        profile.id,
        session.id,
        position.beforeSeq,
        count,
      );
      if (start > 0 || end < events.length) {
        const window = events.slice(start, end);
        const needsFullHistory = window.some(
          (event) =>
            (event.kind === "error" && event.content?.errorCode === "PRODUCT_COMPACTION_TIMEOUT") ||
            (!event.runId &&
              !(
                (event.kind === "user" || event.kind === "assistant") &&
                typeof event.content?.text === "string" &&
                (event.content.transcriptType == null || event.content.transcriptType === "text")
              )),
        );
        if (!needsFullHistory) {
          const result = page(window, events[start - 1]);
          if (result.hasMore || start === 0) return result;
        }
      }
    }
    return page(events);
  };

  return Object.freeze({
    get closed() {
      return closed;
    },
    agents: Object.freeze(agents),
    rows: Object.freeze(rows),

    getHistoryPage(key, options = {}, cursorOwner) {
      if (closed || !transcriptStore || !productStore || !chatSessionStore) return null;
      let parsed;
      try {
        parsed = parseGatewaySessionKey(key);
      } catch {
        return null;
      }
      const { agentId, sessionKey } = parsed;
      const profile = profilesByAgent.get(agentId);
      const session = sessionsByKey.get(sessionKey);
      if (!profile || !session || session.profileId !== profile.id) return null;
      if (groupSnapshot?.internalSessionKeys.has(sessionKey) || backgroundChildKeys.has(sessionKey))
        return null;
      try {
        if (!isSettledTranscriptFiles(paths, profile.id, session.id)) return null;
        const { limit, cursor: wireCursor } = historyPageOptions(options);
        const sourceId = historySource(
          "cold-preview",
          backendId,
          key,
          profile.id,
          session.runtimeBindingId ?? null,
        );
        const cursorScope = historySource(sourceId, limit);
        const position = decodeHistoryCursor(cursorOwner, cursorScope, wireCursor);
        let cursor = position?.cursor ?? null;
        let bytes = 0;
        const items = [];
        const seen = new Set();
        const pageByteBudget = 512 * 1024;
        for (let pageIndex = 0; pageIndex < MAX_PREVIEW_PAGES; pageIndex += 1) {
          const result = readSingleHistoryFrame(profile, session, cursor, limit);
          if (!result || !Array.isArray(result.messages) || typeof result.hasMore !== "boolean")
            return null;
          if (result.messages.length > limit) return null;
          if (
            result.hasMore &&
            (typeof result.nextCursor !== "string" ||
              !result.nextCursor ||
              result.nextCursor === cursor ||
              seen.has(result.nextCursor))
          )
            return null;
          items.unshift(...result.messages);
          for (const item of result.messages) bytes += Buffer.byteLength(JSON.stringify(item));
          if (bytes > MAX_HISTORY_BYTES || items.length > MAX_HISTORY_ITEMS) return null;
          const complete = !items[0]?.fragment || items[0].fragment.index === 0;
          if (!result.hasMore || (complete && (items.length >= limit || bytes >= pageByteBudget))) {
            const page = historyPage(
              projectNativeHistory(reassembleHistory(items)),
              result.hasMore,
              result.hasMore
                ? encodeHistoryCursor(cursorOwner, cursorScope, { cursor: result.nextCursor })
                : null,
              sourceId,
            );
            return { ...page, provisional: true };
          }
          if (!result.nextCursor || seen.has(result.nextCursor) || result.nextCursor === cursor)
            return null;
          seen.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        return null;
      } catch {
        return null;
      }
    },

    listGroupChats({ includeArchived = false } = {}) {
      if (closed || !groupSnapshot) return null;
      return includeArchived ? groupSnapshot.allList : groupSnapshot.activeList;
    },

    getGroupChat(groupId) {
      if (closed || !groupSnapshot) return null;
      const view = groupSnapshot.byId.get(groupId);
      if (!view) return null;
      try {
        return validateGroupChatServiceResult("group.get", view, { groupId });
      } catch {
        return null;
      }
    },

    listGroupChatMessages(groupId, query = {}) {
      if (closed || !groupSnapshot) return null;
      let groupStore = null;
      try {
        const params = {
          groupId,
          afterSeq: query.afterSeq ?? null,
          beforeSeq: query.beforeSeq ?? null,
          limit: query.limit ?? 50,
          ...(query.afterRevision === undefined ? {} : { afterRevision: query.afterRevision }),
        };
        groupStore = new GroupChatStore({ paths, readOnly: true, now });
        groupStore.openReadOnly();
        const result = groupStore.listMessages(params);
        const rowsList = result.messages.map((message) => publicMessage(message));
        const candidates = params.afterSeq !== null ? rowsList : [...rowsList].reverse();
        const messages = [];
        let bytes = 0;
        for (const message of candidates) {
          const size = Buffer.byteLength(JSON.stringify(message)) + 1;
          if (bytes + size > GROUP_HISTORY_MAX_BYTES) break;
          messages.push(message);
          bytes += size;
        }
        if (params.afterSeq === null) messages.reverse();
        const history = {
          messages,
          hasMore: result.hasMore || messages.length < rowsList.length,
          ...(result.revision === undefined ? {} : { revision: result.revision }),
        };
        if (params.afterRevision !== undefined) {
          const updates = [];
          for (const row of result.updates ?? []) {
            const message = publicMessage(row);
            const size = Buffer.byteLength(JSON.stringify(message)) + 1;
            if (bytes + size > GROUP_HISTORY_MAX_BYTES) break;
            updates.push(message);
            bytes += size;
          }
          history.updates = updates;
        }
        return validateGroupChatServiceResult("group.history", history, params);
      } catch {
        return null;
      } finally {
        try {
          groupStore?.close();
        } catch {}
      }
    },

    close: cleanup,
  });
}

module.exports = { createShoggothColdPreview };
