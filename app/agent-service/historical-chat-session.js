"use strict";

// A Runtime renewal retires the native session and returns the product
// session to draft. Its verified transcript remains a valid historical source.
function isHistoricalChatSession(session) {
  return (
    session?.status === "ready" ||
    session?.status === "archived" ||
    (session?.status === "draft" &&
      session.runtimeSessionId === null &&
      Array.isArray(session.retiredRuntimeSessions) &&
      session.retiredRuntimeSessions.length > 0)
  );
}

// Memory maintenance and recall must agree before either reads a transcript.
function isMemorySourceSession(session, sessions, isPrivateSession) {
  return (
    isHistoricalChatSession(session) &&
    !isPrivateSession?.(session.sessionKey) &&
    !sessions.getCronSessionOrigin?.(session.sessionKey)
  );
}

module.exports = { isHistoricalChatSession, isMemorySourceSession };
