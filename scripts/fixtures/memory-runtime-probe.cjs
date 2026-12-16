"use strict";

const crypto = require("node:crypto");
const assert = require("node:assert/strict");

// Only the remote end of the Runtime is synthetic. Inspect the actual injected items.
function runtimeProbe() {
  const sessions = new Map(),
    listeners = new Set(),
    requests = [];
  const host = {
    terminated: new Promise(() => {}),
    authenticationState: () => ({ authenticated: true, credentialPresent: true }),
    accountRead: async () => ({ account: { type: "chatgpt" }, requiresOpenaiAuth: false }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    registerServerRequestHandler() {
      return () => {};
    },
    async threadStart({ threadSource, cwd, approvalsReviewer }) {
      const session = { id: crypto.randomUUID(), threadSource, cwd, archived: false, turns: [] };
      sessions.set(session.id, session);
      return { thread: structuredClone(session), approvalsReviewer };
    },
    async threadRead({ threadId }) {
      return { thread: structuredClone(sessions.get(threadId)) };
    },
    async threadResume(input) {
      return { ...(await this.threadRead(input)), approvalsReviewer: input.approvalsReviewer };
    },
    async threadList() {
      return {
        data: [...sessions.values()].map((session) => structuredClone(session)),
        nextCursor: null,
      };
    },
    async threadInjectItems({ threadId, items }) {
      sessions.get(threadId).injectedContext = items.find(
        (item) => item.role === "user",
      )?.content[0].text;
      return {};
    },
    async modelList() {
      return {
        data: [{ model: "fixture", isDefault: true, defaultReasoningEffort: "medium" }],
        nextCursor: null,
      };
    },
    async turnStart(input) {
      const session = sessions.get(input.threadId);
      const turn = {
        id: crypto.randomUUID(),
        status: "inProgress",
        itemsView: "full",
        items: [
          { type: "userMessage", id: crypto.randomUUID(), clientId: input.clientUserMessageId },
        ],
      };
      session.turns.push(turn);
      requests.push({ context: session.injectedContext, session, turn });
      delete session.injectedContext;
      return { turn: structuredClone(turn) };
    },
  };
  const wait = async (check) => {
    const deadline = Date.now() + 30000;
    while (!(await check())) {
      assert.ok(Date.now() < deadline, "native chat did not reach expected state");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const runtimePool = {
    async get() {
      return host;
    },
    async stopAll() {},
  };
  async function send(f, prompt, session = f.session(), text = "Done.") {
    const index = requests.length;
    const start = performance.now();
    const { run } = await f.ipc("chat.send", {
      operationId: crypto.randomUUID(),
      sessionKey: session.sessionKey,
      prompt,
      createdAt: f.now(),
    });
    const current = () => f.service.workRunCoordinator.getRun(run.id);
    await wait(() => {
      const row = current();
      assert.ok(
        !["failed", "canceled", "interrupted"].includes(row?.status),
        JSON.stringify([row?.status, row?.errorCode]),
      );
      return requests.length > index && row?.status === "running";
    });
    const { context, turn, session: runtime } = requests[index];
    const dispatchMs = performance.now() - start;
    turn.status = "completed";
    turn.items.push({ type: "agentMessage", id: crypto.randomUUID(), phase: "final_answer", text });
    for (const listener of listeners)
      listener({
        known: true,
        type: "complete",
        method: "turn/completed",
        threadId: runtime.id,
        sessionId: runtime.id,
        turnId: turn.id,
        status: "completed",
      });
    await wait(() => current()?.status === "completed");
    await Promise.allSettled([...f.owner.signalCommits]);
    return {
      context: context || "",
      run: current(),
      session,
      dispatchMs,
      elapsed: performance.now() - start,
    };
  }
  return { send, runtimePool, requests, listeners, wait };
}
module.exports = { runtimeProbe };
