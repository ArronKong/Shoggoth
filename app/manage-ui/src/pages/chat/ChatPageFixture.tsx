// Extracted ChatPage history & send-readiness test fixture.
import { Suspense,lazy,useEffect,useRef,useState } from "react";
import { canSendSession as canSendSessionByReadiness,createChatHistoryController as createHistoryController,createChatSendController as createSendController } from "../../lib/chatHistoryRuntime";
import { backendOfSessionRows,type ChatBackendId } from "../../lib/chatBackend";
import { agentOf } from "./chatMessageModel";
const ImmersiveChat = lazy(() => import("../immersive/ImmersiveChat"));

export type HistoryFixtureMessage = { id?: string; text?: string };
export type HistoryFixtureSession = { key: string; title?: string; backendId?: string };

export interface HistoryFixtureSnapshot {
  activeKey: string | null;
  messages: HistoryFixtureMessage[];
}

export interface ChatPageTestDeps {
  subscribe(listener: () => void): () => void;
  getSnapshot(): HistoryFixtureSnapshot;
  controller: ReturnType<typeof createHistoryController<HistoryFixtureMessage>>;
  lastActive: string;
  sendHarness?: {
    snapshot(): {
      draft: string;
      attachments: Array<{ id: string; dataUrl?: string; name?: string }>;
      quote: { id?: string; text?: string } | null;
      immersive: boolean;
      canSend: boolean;
    };
    setDraft(value: string): void;
    invoke(entry: ChatSendEntry): void;
  };
}

export type ChatSendEntry = "composerButton" | "composerEnter" | "immersiveButton" | "immersiveEnter";

export function ChatPageHistoryFixture({ deps }: { deps: ChatPageTestDeps }) {
  const [snapshot, setSnapshot] = useState(deps.getSnapshot);
  const immersiveInputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => deps.subscribe(() => setSnapshot(deps.getSnapshot())), [deps]);
  useEffect(() => {
    void deps.controller.bootstrap(deps.lastActive);
  }, [deps]);
  const send = deps.sendHarness?.snapshot();
  const composer = send ? (
    <>
      <textarea
        value={send.draft}
        onChange={(event) => deps.sendHarness?.setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            deps.sendHarness?.invoke("composerEnter");
          }
        }}
      />
      <button
        type="button"
        data-send-entry="composerButton"
        disabled={!send.canSend || (!send.draft.trim() && !send.attachments.length)}
        onClick={() => deps.sendHarness?.invoke("composerButton")}
      >
        Send
      </button>
    </>
  ) : null;
  return (
    <div data-active-session={snapshot.activeKey ?? undefined}>
      {snapshot.messages.map((message, index) => <div key={message.id ?? index}>{message.text ?? ""}</div>)}
      {composer}
      {send?.immersive && (
        <Suspense fallback={null}>
        <ImmersiveChat
          onExit={() => {}}
          phase="offline"
          live={null}
          sendSeq={0}
          onDropFiles={(event) => event.preventDefault()}
          messages={[]}
          input={send.draft}
          setInput={(value) => deps.sendHarness?.setDraft(value)}
          inputElRef={immersiveInputRef}
          onInputKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              deps.sendHarness?.invoke("immersiveEnter");
            }
          }}
          onInputPaste={() => {}}
          submit={() => deps.sendHarness?.invoke("immersiveButton")}
          sending={false}
          abortActive={() => {}}
          hasActiveSession={!!snapshot.activeKey}
          canSend={send.canSend}
          slashMenu={null}
          slashOpen={false}
          models={[]}
          displayModel=""
          changeModel={() => {}}
          modelSelectionDisabled={false}
          listLive
          listening={false}
          toggleTalk={() => {}}
          sttSupported={false}
          onAttachClick={() => {}}
          supportsAttachments
          attachments={send.attachments.map((item) => ({ id: item.id, dataUrl: item.dataUrl ?? "", name: item.name ?? item.id }))}
          removeAttachment={() => {}}
          quoteText={send.quote?.text ?? null}
          clearQuote={() => {}}
          sessionTitle="Hermes"
          sessionMeta=""
          liveStatusKind="connecting"
          activeAgentId={snapshot.activeKey ? agentOf(snapshot.activeKey) : null}
          activeBackendId="hermes"
          avatarVersion={0}
          sessions={[]}
          openSession={() => {}}
          onRefresh={() => {}}
          sessionLabel=""
          onRenameSubmit={() => {}}
          onDelete={() => {}}
          openLightbox={() => {}}
          lightboxOpen={false}
          onRespondPrompt={() => {}}
        />
        </Suspense>
      )}
    </div>
  );
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** 仅供真实 BrowserWindow 回归驱动；生产页面仍走上面的同一个 controller。 */
export function createChatPageTestFixture(options: {
  lastActive: string;
  sessions: HistoryFixtureSession[];
  cache?: Record<string, HistoryFixtureMessage[]>;
  historyRpc?: Record<string, "deferred">;
  [key: string]: unknown;
}) {
  const sessions = [...options.sessions];
  const cache = new Map<string, HistoryFixtureMessage[]>(Object.entries(options.cache ?? {}));
  const cacheReads = new Map<string, ReturnType<typeof deferred<HistoryFixtureMessage[] | undefined>>>();
  const historyRequests = new Map<string, Array<ReturnType<typeof deferred<unknown>>>>();
  const queuedHistoryResults = new Map<string, { ok: boolean; value: unknown }>();
  const requestCounts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const inFlight = new Set<string>();
  let snapshot: HistoryFixtureSnapshot = { activeKey: null, messages: [] };
  let activeSignal = deferred<void>();
  let historyCommitSignal = deferred<void>();
  let historySettledSignal = deferred<void>();
  let historyRequestedSignal = deferred<void>();
  let archive: HistoryFixtureMessage[] = [];
  let canonicalLoaded = false;
  type FixtureSendState = {
    draft: string;
    attachments: Array<{ id: string; dataUrl?: string; name?: string }>;
    quote: { id?: string; text?: string } | null;
  };
  const initialSendState = options.sendState as Partial<FixtureSendState> | undefined;
  let sendState: FixtureSendState = {
    draft: initialSendState?.draft ?? "",
    attachments: structuredClone(initialSendState?.attachments ?? []),
    quote: structuredClone(initialSendState?.quote ?? null),
  };
  let sendConnected = options.connected !== false;
  let sendReadyAgentIds = new Set(Array.isArray(options.readyAgentIds) ? options.readyAgentIds as string[] : []);
  let sendImmersive = false;
  const sendQueues = new Map<string, Array<{ id: string; text: string; atts: unknown[] }>>();
  const rpcCalls: Array<{ key: string; id: string; text: string }> = [];
  const enqueued: Array<{ key: string; id: string; text: string }> = [];
  const sentIds: string[] = [];
  let queueFlushedSignal = deferred<void>();

  const notify = () => listeners.forEach((listener) => listener());
  const setSnapshot = (next: HistoryFixtureSnapshot) => {
    snapshot = next;
    notify();
  };
  const requestCanonical = (key: string): Promise<unknown> => {
    const request = deferred<unknown>();
    const list = historyRequests.get(key) ?? [];
    list.push(request);
    historyRequests.set(key, list);
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);
    historyRequestedSignal.resolve();
    const queued = queuedHistoryResults.get(key);
    if (queued) {
      queuedHistoryResults.delete(key);
      list.pop();
      if (queued.ok) request.resolve(queued.value);
      else request.reject(queued.value);
    }
    return request.promise;
  };
  const fixtureBackendOf = (key: string): ChatBackendId =>
    backendOfSessionRows(sessions, key, agentOf(key));
  const controller = createHistoryController<HistoryFixtureMessage>({
    backendOfSession: fixtureBackendOf,
    agentOfSession: agentOf,
    getCacheScope: async () => "fixture-scope",
    getCached: async (_scope, key) => {
      if (cache.has(key)) return structuredClone(cache.get(key));
      const pendingRead = cacheReads.get(key);
      return pendingRead ? pendingRead.promise : undefined;
    },
    putCached: async (_scope, key, messages) => {
      cache.set(key, structuredClone(messages) as HistoryFixtureMessage[]);
    },
    deleteCached: async (_scope, key) => {
      cache.delete(key);
    },
    clearCachedExcept: async () => {},
    prepare: async (_key, messages) => structuredClone(messages) as HistoryFixtureMessage[],
    requestCanonical,
    isInFlight: (key) => inFlight.has(key),
    commitOpen: (key, messages) => {
      canonicalLoaded = false;
      setSnapshot({ activeKey: key, messages });
      requestAnimationFrame(() => activeSignal.resolve());
    },
    commitCanonical: (key, messages) => {
      canonicalLoaded = true;
      setSnapshot({ activeKey: key, messages });
      requestAnimationFrame(() => {
        historyCommitSignal.resolve();
        historySettledSignal.resolve();
      });
    },
    commitFailure: (_key, _error, cacheVisible) => {
      if (!cacheVisible && snapshot.messages.length === 0) setSnapshot({ ...snapshot, messages: [] });
      historySettledSignal.resolve();
    },
  });

  const fixtureCanSend = (key: string | null | undefined) => canSendSessionByReadiness(key, {
    backendOfSession: fixtureBackendOf,
    agentOfSession: agentOf,
    readyAgentIds: sendReadyAgentIds,
    connected: sendConnected,
    connectedBackends: new Set(["openclaw", ...sessions.map((session) => fixtureBackendOf(session.key))]),
  });
  const fixtureSendController = createSendController(fixtureCanSend);
  const fixtureTransportReady = (key: string) => sendConnected && fixtureCanSend(key);
  const flushFixtureQueue = (key: string) => {
    fixtureSendController.flushQueue(key, () => {
      if (!fixtureTransportReady(key)) return;
      const queue = sendQueues.get(key);
      if (!queue?.length) return;
      const item = queue.shift()!;
      rpcCalls.push({ key, id: item.id, text: item.text });
      sentIds.push(item.id);
      queueFlushedSignal.resolve();
      notify();
    });
  };
  const invokeFixtureSend = (entry: ChatSendEntry) => {
    const key = snapshot.activeKey;
    const action = () => {
      if (!key || (!sendState.draft.trim() && !sendState.attachments.length)) return;
      const text = sendState.draft.trim();
      const item = { id: crypto.randomUUID(), text, atts: structuredClone(sendState.attachments) };
      const queue = sendQueues.get(key) ?? [];
      queue.push(item);
      sendQueues.set(key, queue);
      enqueued.push({ key, id: item.id, text });
      sendState = { draft: "", attachments: [], quote: null };
      flushFixtureQueue(key);
      notify();
    };
    fixtureSendController[entry](key, action);
  };

  const fixture = {
    deps: {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snapshot,
      controller,
      lastActive: options.lastActive,
      ...(initialSendState ? {
        sendHarness: {
          snapshot: () => ({
            ...structuredClone(sendState),
            immersive: sendImmersive,
            canSend: fixtureCanSend(snapshot.activeKey),
          }),
          setDraft(value: string) {
            sendState = { ...sendState, draft: value };
            setSnapshot({ ...snapshot });
          },
          invoke: invokeFixtureSend,
        },
      } : {}),
    } satisfies ChatPageTestDeps,
    get committedActive() { return activeSignal.promise; },
    get historyCommitted() { return historyCommitSignal.promise; },
    get historySettled() { return historySettledSignal.promise; },
    get historyRequested() { return historyRequestedSignal.promise; },
    resolveHistory(key: string, messages: HistoryFixtureMessage[]) {
      historyCommitSignal = deferred<void>();
      historySettledSignal = deferred<void>();
      const request = historyRequests.get(key)?.shift();
      if (request) request.resolve(messages);
      else queuedHistoryResults.set(key, { ok: true, value: messages });
    },
    rejectHistory(key: string, error: Error) {
      historySettledSignal = deferred<void>();
      const request = historyRequests.get(key)?.shift();
      if (request) request.reject(error);
      else queuedHistoryResults.set(key, { ok: false, value: error });
    },
    requestHistory(key: string) {
      void controller.load(key);
    },
    readCache: async (key: string) => structuredClone(cache.get(key) ?? []),
    seedCache(key: string, messages: HistoryFixtureMessage[]) {
      cache.set(key, structuredClone(messages));
      if (snapshot.activeKey === key) setSnapshot({ activeKey: key, messages: structuredClone(messages) });
    },
    addSession(session: HistoryFixtureSession) {
      sessions.push(session);
    },
    selectSession(key: string) {
      activeSignal = deferred<void>();
      if (agentOf(key).startsWith("hermes-") && !cache.has(key)) cacheReads.set(key, deferred());
      void controller.open(key);
    },
    resolveCachedSelection(key: string, messages: HistoryFixtureMessage[]) {
      cache.set(key, structuredClone(messages));
      cacheReads.get(key)?.resolve(structuredClone(messages));
      cacheReads.delete(key);
    },
    async resolveCanonicalOutOfOrder(key: string, newest: HistoryFixtureMessage[], oldest: HistoryFixtureMessage[]) {
      void controller.load(key);
      void controller.load(key);
      for (let attempt = 0; attempt < 20 && (historyRequests.get(key)?.length ?? 0) < 2; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const list = historyRequests.get(key) ?? [];
      const pending = list.splice(0);
      const newerRequest = pending.pop();
      if (!newerRequest || !pending.length) throw new Error(`missing out-of-order requests for ${key}`);
      newerRequest.resolve(newest);
      pending.forEach((request) => request.resolve(oldest));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    },
    beginOptimisticSend(key: string, message: HistoryFixtureMessage) {
      void controller.load(key);
      inFlight.add(key);
      const messages = [...snapshot.messages, message];
      controller.markSend(key, messages);
      setSnapshot({ activeKey: key, messages });
    },
    resolvePreSendHistory(messages: HistoryFixtureMessage[]) {
      const key = snapshot.activeKey ?? "";
      const request = historyRequests.get(key)?.shift();
      if (request) request.resolve(messages);
      else queuedHistoryResults.set(key, { ok: true, value: messages });
    },
    markNeedsRevalidate(key: string) {
      requestCounts.set(key, 0);
      historyRequestedSignal = deferred<void>();
      controller.markNeedsRevalidate(key);
    },
    setReadyAgentIds(ids: string[]) {
      sendReadyAgentIds = new Set(ids);
      setSnapshot({ ...snapshot });
      if (snapshot.activeKey) flushFixtureQueue(snapshot.activeKey);
      void controller.revalidateReady(ids);
    },
    historyRequestsFor: (key: string) => requestCounts.get(key) ?? 0,
    seedArchive(messages: HistoryFixtureMessage[]) {
      archive = structuredClone(messages);
    },
    releaseArchive() {
      if (canonicalLoaded) setSnapshot({ ...snapshot, messages: [...archive, ...snapshot.messages] });
    },
    rpcCalls,
    enqueued,
    sentIds,
    get queue() { return structuredClone(sendQueues.get(snapshot.activeKey ?? "") ?? []); },
    readSendState: () => structuredClone(sendState),
    openImmersive() {
      sendImmersive = true;
      setSnapshot({ ...snapshot });
    },
    triggerWidget() {
      fixtureSendController.widget(snapshot.activeKey, () => invokeFixtureSend("composerButton"));
    },
    triggerSlash() {
      fixtureSendController.slash(snapshot.activeKey, () => invokeFixtureSend("composerButton"));
    },
    triggerRetry() {
      fixtureSendController.retry(snapshot.activeKey, () => invokeFixtureSend("composerButton"));
    },
    triggerFlushQueue() {
      flushFixtureQueue(snapshot.activeKey ?? "");
    },
    setConnected(value: boolean) {
      sendConnected = value;
      setSnapshot({ ...snapshot });
      if (value && snapshot.activeKey) flushFixtureQueue(snapshot.activeKey);
    },
    queueMessage(message: { id: string; text: string; atts?: unknown[] }) {
      const key = snapshot.activeKey ?? "";
      const queue = sendQueues.get(key) ?? [];
      queue.push({ id: message.id, text: message.text, atts: structuredClone(message.atts ?? []) });
      sendQueues.set(key, queue);
      queueFlushedSignal = deferred<void>();
      setSnapshot({ ...snapshot });
    },
    get queueFlushed() { return queueFlushedSignal.promise; },
  };
  return fixture;
}
