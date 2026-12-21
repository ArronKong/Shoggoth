import capacity from "../../../agent-service/runtime-capacity.json";

export const CHAT_HISTORY_PAGE_SIZE = 50;
const MAX_HISTORY_BYTES = capacity.largeResultMiB * 1024 * 1024;
// Reserve space for one legal message plus its enclosing history records.
const WINDOW_BYTES = Math.max(
  1,
  MAX_HISTORY_BYTES - (capacity.messageMiB * 1024 * 1024 + 512 * 1024),
);
export interface HistoryTransportPage<T> {
  messages: T[];
  hasMore: boolean;
  nextCursor: string | null;
  sourceId: string;
  provisional?: boolean;
}
export interface HistoryWindow {
  start: number;
  count: number;
  needsEarlier: boolean;
}
interface HistoryState<T> {
  key: string;
  messages: T[];
  buffer: T[];
  cursor: string | null;
  exhausted: boolean;
  sourceId: string;
  provisional: boolean;
  expanded: boolean;
  token: string;
}
const failure = () => new Error("无法完整读取历史，请重试");

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Backend pages contain transport records. A display projection decides where
 * 50 user/assistant messages start, retaining their tool/thinking predecessors.
 * Candidates commit only after the existing history controller verifies owner,
 * navigation and send epochs. Failed reads never mutate the displayed window.
 */
export function createChatHistoryPager<T>(deps: {
  request(key: string, cursor: string | null): Promise<HistoryTransportPage<T>>;
  window(messages: T[], count: number, key: string): HistoryWindow;
  id(message: T): string;
}) {
  let activeKey = "",
    operation = 0;
  let generation = 0,
    queue = Promise.resolve();
  let committed: HistoryState<T> | null = null;
  const candidates = new WeakMap<T[], HistoryState<T>>();
  const latestWindows = new WeakMap<T[], T[]>();
  const releases = new WeakMap<T[], () => void>();
  const pending = new Set<() => void>();
  // Hold the reader through prepare/cache/owner checks, until commit or explicit
  // discard. A background refresh must not supersede a user's earlier-page click.
  const serial = async (key: string, read: () => Promise<T[]>) => {
    const epoch = generation,
      previous = queue;
    let done!: () => void;
    const complete = new Promise<void>((resolve) => {
      done = () => {
        pending.delete(done);
        resolve();
      };
    });
    pending.add(done);
    queue = previous.then(() => complete);
    await previous;
    try {
      if (epoch !== generation || key !== activeKey) throw failure();
      const messages = await read();
      releases.set(messages, done);
      return messages;
    } catch (error) {
      done();
      throw error;
    }
  };
  const release = (messages: T[]) => {
    releases.get(messages)?.();
    releases.delete(messages);
    candidates.delete(messages);
  };
  const empty = (key: string): HistoryState<T> => ({
    key,
    messages: [],
    buffer: [],
    cursor: null,
    exhausted: false,
    sourceId: "",
    provisional: false,
    expanded: false,
    token: "",
  });
  const context = () => ({ bytes: 0, pages: 0, cursors: new Set<string>(), operation });
  type ReadContext = ReturnType<typeof context>;
  const fetchOlder = async (state: HistoryState<T>, read: ReadContext) => {
    if (read.operation !== operation || state.key !== activeKey) throw failure();
    if (++read.pages > 256) throw failure();
    const page = await deps.request(state.key, state.cursor);
    if (read.operation !== operation || state.key !== activeKey) throw failure();
    if (
      !Array.isArray(page?.messages) ||
      typeof page.hasMore !== "boolean" ||
      typeof page.sourceId !== "string" ||
      !page.sourceId ||
      (page.hasMore
        ? typeof page.nextCursor !== "string" || !page.nextCursor
        : page.nextCursor !== null)
    )
      throw failure();
    if (state.sourceId && state.sourceId !== page.sourceId)
      throw Object.assign(failure(), { code: "CHAT_HISTORY_CURSOR_INVALID" });
    read.bytes += utf8ByteLength(JSON.stringify(page.messages));
    if (read.bytes > MAX_HISTORY_BYTES) throw failure();
    if (page.hasMore && (page.nextCursor === state.cursor || read.cursors.has(page.nextCursor!)))
      throw failure();
    if (page.nextCursor) read.cursors.add(page.nextCursor);
    state.sourceId = page.sourceId;
    state.provisional = state.provisional || page.provisional === true;
    state.buffer = [...page.messages, ...state.buffer];
    state.cursor = page.nextCursor;
    state.exhausted = !page.hasMore;
  };
  const take = async (state: HistoryState<T>, read: ReadContext) => {
    while (true) {
      const window = deps.window(state.buffer, CHAT_HISTORY_PAGE_SIZE, state.key);
      // Leave the cursor at a complete message boundary for large replies.
      // Older messages remain available through the next explicit page.
      const largeWindow = read.bytes >= WINDOW_BYTES && window.count > 0;
      if (
        state.exhausted ||
        largeWindow ||
        (window.count >= CHAT_HISTORY_PAGE_SIZE && !window.needsEarlier)
      ) {
        let start = window.count < CHAT_HISTORY_PAGE_SIZE ? 0 : window.start;
        if (state.exhausted && !deps.window(state.buffer.slice(0, start), 1, state.key).count)
          start = 0;
        state.messages = [...state.buffer.slice(start), ...state.messages];
        state.buffer = state.buffer.slice(0, start);
        return;
      }
      await fetchOlder(state, read);
    }
  };
  const candidate = (state: HistoryState<T>, token: number) => {
    state.token = String(token);
    candidates.set(state.messages, state);
    return state.messages;
  };
  const copy = (state: HistoryState<T>) => ({
    ...state,
    messages: state.messages.slice(),
    buffer: state.buffer.slice(),
  });
  const first = async (key: string, read: ReadContext) => {
    const state = empty(key);
    await take(state, read);
    return state;
  };
  const recover = async (old: HistoryState<T>, read: ReadContext) => {
    const state = empty(old.key);
    const anchor = old.messages[0] && deps.id(old.messages[0]);
    while (true) {
      await fetchOlder(state, read);
      if (state.sourceId !== old.sourceId) break;
      const index = anchor ? state.buffer.findIndex((message) => deps.id(message) === anchor) : -1;
      if (index >= 0) {
        state.messages = state.buffer.slice(index);
        state.buffer = state.buffer.slice(0, index);
        state.expanded = old.expanded;
        return { state, found: true };
      }
      if (state.exhausted) break;
    }
    // Reset/replaced transcript: only a fresh authoritative window survives.
    await take(state, read);
    return { state, found: false };
  };
  return {
    reset(key: string) {
      activeKey = key;
      committed = null;
      operation++;
      generation++;
      for (const done of pending) done();
      queue = Promise.resolve();
    },
    get current() {
      return committed;
    },
    sourceOf(messages: T[]) {
      return candidates.get(messages)?.sourceId;
    },
    isProvisional(messages: T[]) {
      return candidates.get(messages)?.provisional === true;
    },
    latestWindow(messages: T[]) {
      return latestWindows.get(messages) ?? messages;
    },
    get hasMore() {
      return !!committed && (committed.buffer.length > 0 || !committed.exhausted);
    },
    async findEarlier(key: string, matches: (message: T) => boolean): Promise<T | undefined> {
      if (!committed || key !== activeKey || committed.key !== key) return;
      // A recovery action needs one original. Preserve the visible window and
      // discard each unneeded page while applying the usual source and byte limits.
      const state = { ...committed, messages: [], buffer: committed.buffer };
      const read = context();
      while (true) {
        const original = state.buffer.find(matches);
        if (original !== undefined || state.exhausted) return original;
        state.buffer = [];
        await fetchOlder(state, read);
      }
    },
    refresh(key: string) {
      return serial(key, async () => {
        const token = ++operation,
          old = committed?.key === key ? committed : null,
          read = context();
        const state = await first(key, read);
        const latest = state.messages;
        if (old?.expanded && state.sourceId === old.sourceId && state.messages.length) {
          const oldIds = new Map(old.messages.map((message, index) => [deps.id(message), index]));
          while (true) {
            const overlap = state.messages.find((message) => oldIds.has(deps.id(message)));
            if (overlap) {
              state.messages = [
                ...old.messages.slice(0, oldIds.get(deps.id(overlap))),
                ...state.messages,
              ];
              state.buffer = old.buffer.slice();
              state.cursor = old.cursor;
              state.exhausted = old.exhausted;
              state.expanded = true;
              break;
            }
            // A large new answer can fill the read budget before overlap.
            // Keep the verified new cursor; do not splice an unverified prefix.
            if (read.bytes >= WINDOW_BYTES) break;
            if (state.exhausted && !state.buffer.length) {
              // The same logical session may have been reset/rewritten. A failed
              // overlap search must not expose the entire replacement transcript.
              state.buffer = state.messages;
              state.messages = [];
              await take(state, read);
              break;
            }
            await take(state, read);
          }
        }
        // A refresh may retain expanded pages in the active thread. The next
        // visit still starts at the latest window from this same read.
        if (state.expanded && state.messages !== latest) latestWindows.set(state.messages, latest);
        return candidate(state, token);
      });
    },
    earlier(key: string) {
      return serial(key, async () => {
        const token = ++operation,
          old = committed;
        if (!old || old.key !== key) throw failure();
        let state = copy(old);
        const read = context();
        try {
          await take(state, read);
          state.expanded = true;
        } catch (error) {
          if (!/CURSOR/.test((error as { code?: string })?.code ?? "")) throw error;
          const recovered = await recover(old, context());
          state = recovered.state;
          if (recovered.found) {
            await take(state, context());
            state.expanded = true;
          }
        }
        return candidate(state, token);
      });
    },
    release,
    commit(messages: T[]) {
      const state = candidates.get(messages);
      if (!state || state.key !== activeKey || state.token !== String(operation)) return false;
      committed = state;
      release(messages);
      return true;
    },
  };
}
