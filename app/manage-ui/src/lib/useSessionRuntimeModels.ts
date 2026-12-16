import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, getSessionRuntimeModels, selectSessionRuntimeModel } from "../api/client";
import { useToast } from "../components/ui";
import type { SessionRuntimeModel, SessionRuntimeModels } from "../types";
import { sessionRuntimeSupportKey } from "./sessionRuntimeSupport";

type RuntimeCatalog = Pick<SessionRuntimeModels, "models" | "runtimes">;
type ReadState = { key: string; data?: SessionRuntimeModels; error?: boolean; needsRead?: boolean };
type PickRequest = {
  choice: SessionRuntimeModel;
  permissionMode: string | null;
  quiet: boolean;
  activeTurn: boolean;
};
type SettingPick = { kind: "thinking"; level: string } | { kind: "fast" };
type WriteKind = "model" | SettingPick["kind"];
type WriteResults = Partial<Record<WriteKind, boolean>> & {
  selection?: SessionRuntimeModels["selection"];
};
type QueuedWrite = {
  kind: WriteKind;
  save: (isLast: () => boolean, results: WriteResults) => Promise<boolean>;
};
type WriteChain = { queued: QueuedWrite[]; done: Promise<WriteResults> };

// Opening the menu re-reads only a catalog older than this.
const MENU_REFRESH_AFTER_MS = 30_000;
const REMEMBERED_SESSIONS = 64;
// Last read of each conversation, shown at once when it is reopened while its own read refreshes it.
const sessionReads = new Map<string, { data: SessionRuntimeModels; at: number }>();
// Last catalog of each Agent, shown for a conversation that has no read yet. Display only:
// the selection, capabilities and every write wait for that conversation's own read.
const agentCatalogs = new Map<string, RuntimeCatalog>();

function remember(key: string, agentKey: string, data: SessionRuntimeModels) {
  sessionReads.delete(key);
  sessionReads.set(key, { data, at: Date.now() });
  while (sessionReads.size > REMEMBERED_SESSIONS)
    sessionReads.delete(sessionReads.keys().next().value!);
  agentCatalogs.set(agentKey, { models: data.models, runtimes: data.runtimes });
}

function availablePick(data: SessionRuntimeModels, choice: SessionRuntimeModel) {
  return (
    (data.selection.canSwitch || choice.bindingId === data.selection.bindingId) &&
    data.models.some(
      (item) =>
        item.id === choice.id &&
        item.bindingId === choice.bindingId &&
        item.runtime === choice.runtime &&
        item.modelProviderRef === choice.modelProviderRef &&
        item.provider === choice.provider,
    )
  );
}

// Applying a queued pick or attaching a native thread advances the revision without
// changing the displayed route. Never overwrite another model, source or permission change.
function canRetryPick(
  before: SessionRuntimeModels["selection"],
  after: SessionRuntimeModels,
  choice: SessionRuntimeModel,
) {
  const next = after.selection;
  const original = before.candidates.find(
    (item) => item.bindingId === choice.bindingId,
  )?.adjustments;
  const updated = next.candidates.find((item) => item.bindingId === choice.bindingId)?.adjustments;
  return (
    next.sessionKey === before.sessionKey &&
    next.revision > before.revision &&
    next.bindingId === before.bindingId &&
    next.runtime === before.runtime &&
    next.model === before.model &&
    next.modelProviderRef === before.modelProviderRef &&
    next.canSwitch === before.canSwitch &&
    original &&
    updated &&
    updated.permissionMode === original.permissionMode &&
    updated.clearModelOverride === original.clearModelOverride &&
    availablePick(after, choice)
  );
}

/** A conversation owns its Runtime and model selection, independently of the Agent default. */
export function useSessionRuntimeModels(
  backend: string,
  agentId: string,
  sessionKey: string | null,
  enabled: boolean,
  connected: boolean,
  connectionEpoch = 0,
) {
  const toast = useToast();
  const { t } = useTranslation();
  const key = enabled && sessionKey ? `${backend}:${agentId}:${sessionKey}` : "";
  const agentKey = `${backend}:${agentId}`;
  const currentKey = useRef(key);
  currentKey.current = key;
  const generation = useRef(0);
  const mounted = useRef(false);
  const [pendingSelections, setPendingSelections] = useState(
    () => new Map<string, SessionRuntimeModel>(),
  );
  const [pendingThinking, setPendingThinking] = useState(() => new Map<string, string>());
  const selecting = useRef(pendingSelections);
  const flight = useRef<{
    key: string;
    request: number;
    promise: Promise<void>;
    controller: AbortController;
  } | null>(null);
  const writes = useRef(new Map<string, WriteChain>());
  const [state, setState] = useState<ReadState>({ key: "" });
  // Mirrors `state` synchronously, so a write that waited for a read sees its result at once.
  const confirmed = useRef<ReadState>(state);
  const commit = (next: ReadState) => {
    confirmed.current = next;
    if (next.data) remember(next.key, agentKey, next.data);
    setState(next);
  };
  const [loading, setLoading] = useState(false);
  const remembered = key ? sessionReads.get(key)?.data : undefined;
  const data =
    state.key === key ? (state.data ?? (state.error ? undefined : remembered)) : remembered;
  const error = state.key === key && state.error === true;
  const catalog: RuntimeCatalog | undefined =
    data ?? (key ? agentCatalogs.get(agentKey) : undefined);
  const pendingModel = pendingSelections.get(key);
  const changePending = (choice?: SessionRuntimeModel) => {
    const next = new Map(selecting.current);
    if (choice) next.set(key, choice);
    else next.delete(key);
    selecting.current = next;
    if (mounted.current) setPendingSelections(next);
  };

  const cancelRead = useCallback(() => {
    generation.current++;
    const previous = flight.current;
    flight.current = null;
    previous?.controller.abort();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);
  // `force`: a pick that is shown but not yet written reads its conversation's revision.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  const read = useCallback(
    async (force: boolean) => {
      if (currentKey.current !== key) return;
      if (!key || !sessionKey || !connected) {
        setLoading(false);
        return;
      }
      if (!force && selecting.current.has(key)) return;
      if (flight.current?.key === key) return flight.current.promise;
      const request = ++generation.current;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60_000);
      setLoading(true);
      const promise = (async () => {
        try {
          const next = await getSessionRuntimeModels(
            backend,
            agentId,
            sessionKey,
            controller.signal,
          );
          if (mounted.current && currentKey.current === key && generation.current === request)
            commit({ key, data: next });
        } catch {
          if (mounted.current && currentKey.current === key && generation.current === request) {
            const previous = confirmed.current;
            commit({ key, data: previous.key === key ? previous.data : undefined, error: true });
          }
        } finally {
          clearTimeout(timer);
          if (flight.current?.request === request) flight.current = null;
          if (mounted.current && currentKey.current === key && generation.current === request)
            setLoading(false);
        }
      })();
      flight.current = { key, request, promise, controller };
      return promise;
    },
    [backend, agentId, sessionKey, key, connected, connectionEpoch],
  );
  const refresh = useCallback(() => read(false), [read]);
  // A reconnected Service must not join a read owned by its previous connection.
  // Cancel on disconnect/session changes and reject any late response by generation.
  useEffect(() => {
    void refresh();
    return cancelRead;
  }, [refresh, cancelRead]);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  // The menu reads again only when this conversation's catalog is old or not yet confirmed.
  const refreshIfStale = useCallback(() => {
    const read = key ? sessionReads.get(key) : undefined;
    const current = confirmed.current;
    if (
      current.key === key &&
      current.data &&
      !current.error &&
      !current.needsRead &&
      read &&
      Date.now() - read.at < MENU_REFRESH_AFTER_MS
    ) {
      return Promise.resolve();
    }
    return refresh();
  }, [key, refresh]);
  const partialCatalog = data?.runtimes.some((group) => group.unavailableSource) === true;
  // Retry once per transition to partial. A second partial response leaves manual reload available.
  useEffect(() => {
    if (!connected || !partialCatalog || pendingModel) return;
    const retry = setTimeout(() => {
      void refresh();
    }, 1500);
    return () => clearTimeout(retry);
  }, [connected, partialCatalog, pendingModel, refresh]);

  // Writes one pick. `isLast` tells whether no newer pick is waiting: only the last one
  // clears the shown choice, reports a failure and re-reads after it.
  const writeModel = async (pick: PickRequest, isLast: () => boolean, results: WriteResults) => {
    const { choice } = pick;
    let writeGeneration = generation.current;
    const live = () =>
      mounted.current && currentKey.current === key && generation.current === writeGeneration;
    const readForPick = async () => {
      const reading = read(true);
      writeGeneration = generation.current;
      await reading;
    };
    let rechecked = false;
    try {
      if (!live()) return false;
      // An in-flight read may carry a newer revision even with a full menu on screen.
      if (
        flight.current?.key === key ||
        confirmed.current.key !== key ||
        !confirmed.current.data ||
        confirmed.current.needsRead ||
        confirmed.current.error
      )
        await readForPick();
      if (!live()) return false;
      let current =
        confirmed.current.key === key && !confirmed.current.error
          ? confirmed.current.data
          : undefined;
      if (!current || !availablePick(current, choice)) {
        if (!pick.quiet && isLast())
          toast.error(t(current ? "agents.defaultModelUnavailable" : "chat.modelLoadFailed"));
        return false;
      }
      const candidate = current.selection.candidates.find(
        (item) => item.bindingId === choice.bindingId,
      );
      const acceptAdjustments =
        choice.bindingId !== current.selection.bindingId ||
        candidate?.adjustments.clearModelOverride === true ||
        candidate?.adjustments.permissionMode !== pick.permissionMode;
      const save = (revision: number) =>
        selectSessionRuntimeModel(backend, agentId, sessionKey!, {
          model: choice.id,
          bindingId: choice.bindingId,
          revision,
          acceptAdjustments,
          ...(choice.modelProviderRef ? { modelProviderRef: choice.modelProviderRef } : {}),
        });
      let selection: Awaited<ReturnType<typeof save>>;
      try {
        selection = await save(current.selection.revision);
      } catch (error) {
        // Only a rejected CAS proves that the first write didn't commit. Never replay a timeout.
        if (
          !live() ||
          !(error instanceof ApiError) ||
          error.status !== 409 ||
          error.code !== "CHAT_SESSION_REVISION_CONFLICT"
        )
          throw error;
        await readForPick();
        rechecked = true;
        if (!live() || !isLast()) return false;
        const fresh = confirmed.current;
        if (
          pick.quiet ||
          fresh.key !== key ||
          fresh.error ||
          !fresh.data ||
          !canRetryPick(current.selection, fresh.data, choice)
        )
          throw error;
        current = fresh.data;
        rechecked = false;
        selection = await save(current.selection.revision);
      }
      results.selection = selection;
      // Navigation can invalidate the view while the Service still saves this conversation's pick.
      if (!live()) return true;
      const runtime =
        current.runtimes.find((group) => group.bindingId === selection.bindingId) ??
        current.runtimes.find((group) => !group.bindingId && group.runtime === selection.runtime);
      const capabilities = runtime?.capabilities ?? current.capabilities;
      commit({
        key,
        data: {
          ...current,
          selection,
          capabilities: pick.activeTurn
            ? { ...capabilities, steer: current.capabilities.steer }
            : capabilities,
        },
      });
      return true;
    } catch (error) {
      const supportKey = error instanceof ApiError ? sessionRuntimeSupportKey(error.code) : null;
      if (live() && !pick.quiet && isLast()) {
        toast.error(
          supportKey ? t(supportKey) : error instanceof Error ? error.message : String(error),
        );
      }
      if (live() && !rechecked) confirmed.current = { ...confirmed.current, needsRead: true };
    } finally {
      if (isLast()) changePending();
      // A return to this session or a reconnect may have skipped its read while the write was outstanding.
      if (mounted.current && currentKey.current === key && generation.current !== writeGeneration)
        void latestRefresh.current();
    }
    if (!rechecked && isLast() && live()) await latestRefresh.current();
    return false;
  };

  // Model and effort settings share a session revision. Keep them in click order
  // and coalesce repeated picks that have no intervening change of a different kind.
  const enqueueWrite = (job: QueuedWrite) => {
    let chain = writes.current.get(key);
    if (chain) {
      if (chain.queued.at(-1)?.kind === job.kind) chain.queued.pop();
      chain.queued.push(job);
    } else {
      const current: WriteChain = { queued: [job], done: Promise.resolve({}) };
      writes.current.set(key, current);
      current.done = (async () => {
        const results: WriteResults = {};
        try {
          while (current.queued.length) {
            const next = current.queued.shift()!;
            results[next.kind] = await next.save(
              () => current.queued.every((item) => item.kind !== next.kind),
              results,
            );
          }
          return results;
        } finally {
          writes.current.delete(key);
        }
      })();
      chain = current;
    }
    return chain.done.then((results) => results[job.kind] === true);
  };

  // The composer shows choices immediately and waits for their writes only before sending.
  // `quiet`: an automatic choice fails silently; the menu still offers every model.
  const select = (
    model: string,
    bindingId: string,
    permissionMode: string | null,
    {
      quiet = false,
      modelProviderRef,
      activeTurn = false,
    }: { quiet?: boolean; modelProviderRef?: string; activeTurn?: boolean } = {},
  ) => {
    if (!sessionKey || currentKey.current !== key || !connected) return Promise.resolve(false);
    const choice = catalog?.models.find(
      (item) =>
        item.id === model &&
        item.bindingId === bindingId &&
        item.modelProviderRef === modelProviderRef,
    );
    if (!choice || (data && !data.selection.canSwitch && bindingId !== data.selection.bindingId))
      return Promise.resolve(false);
    changePending(choice);
    const pick = { choice, permissionMode, quiet, activeTurn };
    return enqueueWrite({
      kind: "model",
      save: (isLast, results) => writeModel(pick, isLast, results),
    });
  };

  const changePendingThinking = (level?: string) => {
    if (!mounted.current) return;
    setPendingThinking((previous) => {
      const next = new Map(previous);
      if (level === undefined) next.delete(key);
      else next.set(key, level);
      return next;
    });
  };
  const selectSetting = (
    pick: SettingPick,
    save: (reportError: () => boolean) => Promise<boolean>,
  ) => {
    if (!sessionKey || currentKey.current !== key || !connected) return Promise.resolve(false);
    if (pick.kind === "thinking") changePendingThinking(pick.level);
    return enqueueWrite({
      kind: pick.kind,
      save: async (isLast, results) => {
        try {
          // The user chose from the new model's options while its pick was pending.
          if (pendingModel && results.model === false) return false;
          const saved = await save(() => mounted.current && currentKey.current === key && isLast());
          if (mounted.current && currentKey.current === key && confirmed.current.key === key) {
            // The settings RPC may have changed the revision without returning it.
            cancelRead();
            confirmed.current = { ...confirmed.current, needsRead: true };
            setLoading(false);
          }
          return saved;
        } finally {
          if (pick.kind === "thinking" && isLast()) changePendingThinking();
        }
      },
    });
  };
  const getPendingWrite = useCallback(() => writes.current.get(key)?.done, [key]);
  return {
    data,
    catalog,
    loading: !!key && connected && (loading || (!data && !error)),
    error,
    confirmed: state.key === key && !!state.data && !error,
    pending: !!pendingModel,
    pendingModel,
    pendingThinking: pendingThinking.get(key),
    refresh,
    refreshIfStale,
    select,
    selectSetting,
    getPendingWrite,
  };
}
