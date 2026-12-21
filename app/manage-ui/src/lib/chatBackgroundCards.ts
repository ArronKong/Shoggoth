import type { BackgroundTask } from "../types";

interface CardMessage {
  role: string;
  nativeRunId?: string;
  ts?: number;
  pending?: boolean;
  backgroundReport?: unknown;
  promptRequestId?: string;
  canonicalSourceEventId?: string;
  sourceEventIds?: string[];
  parts: { type: string; text?: string; sourceEventId?: string }[];
}

// Keep a dispatch in the part of the turn in which it was made. Resuming a
// question reuses the run ID, so the final message is not a stable anchor.
export function attachBackgroundCards<T extends CardMessage>(
  messages: T[],
  tasks?: BackgroundTask[],
): (T & { backgroundCards?: BackgroundTask[] })[] {
  if (!tasks?.length) return messages;
  const runs = new Map<string, T[]>(),
    sources = new Map<string, T>();
  const selectionIds = new Set(
    tasks.flatMap((task) => (task.selection ? [task.selection.eventId] : [])),
  );
  for (const message of messages) {
    if (message.role !== "assistant" && message.role !== "user") continue;
    if (selectionIds.size && !message.pending) {
      // A report belongs to the parent chat, but its Pages retain child event IDs.
      const ids = message.backgroundReport
        ? [message.canonicalSourceEventId]
        : [
            message.canonicalSourceEventId,
            ...(message.sourceEventIds ?? []),
            ...message.parts.map((p) => p.sourceEventId),
          ];
      for (const id of ids) {
        if (id && selectionIds.has(id)) sources.set(id, message);
      }
    }
    if (message.backgroundReport || !message.nativeRunId) continue;
    const run = runs.get(message.nativeRunId) ?? [];
    run.push(message);
    runs.set(message.nativeRunId, run);
  }
  const cards = new Map<T, BackgroundTask[]>();
  for (const task of tasks) {
    let anchor = task.selection && sources.get(task.selection.eventId);
    if (!task.selection && task.sourceRunId) {
      for (const m of runs.get(task.sourceRunId) ?? []) {
        if (m.role === "user") {
          if (m.ts != null ? m.ts > task.createdAt : anchor) break;
          anchor = undefined;
          continue;
        }
        if (m.promptRequestId || m.parts.some((p) => p.type === "prompt")) {
          // A question may itself be the first visible acknowledgement.
          if (m.ts == null || m.ts >= task.createdAt) {
            anchor ??= m;
            break;
          }
          continue;
        }
        if (
          !m.pending &&
          !m.parts.some((p) => (p.type === "text" && p.text?.trim()) || p.type === "page_artifact")
        )
          continue;
        // If dispatch preceded all public text, use the first acknowledgement.
        if (m.ts == null || m.ts > task.createdAt) {
          anchor ??= m;
          break;
        }
        anchor = m;
      }
    }
    if (anchor) cards.set(anchor, [...(cards.get(anchor) ?? []), task]);
  }
  return messages.map((m) => (cards.has(m) ? { ...m, backgroundCards: cards.get(m) } : m));
}
