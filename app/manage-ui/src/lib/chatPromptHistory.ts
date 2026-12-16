interface PromptMessage {
  id?: string;
  role: string;
  pending?: boolean;
  parts: {
    type: string;
    text?: string;
    segmentId?: string;
    promptEntry?: { requestId?: string };
  }[];
}
const containsPrompt = (message: PromptMessage, requestId: string) =>
  message.parts.some((part) => part.type === "prompt" && part.promptEntry?.requestId === requestId);
const identity = (message: PromptMessage) =>
  message.id ? `id:${message.id}` : message.parts.find((part) => part.segmentId)?.segmentId;

const hasText = (message: PromptMessage) =>
  message.parts.some((part) => part.type === "text" && !!part.text?.trim());

// Text the runtime wrote before requesting input stays above the question/answer.
export function promptMessageHasText(message: PromptMessage, requestId: string): boolean {
  return containsPrompt(message, requestId) && hasText(message);
}

// Capture the request's position before awaiting its acknowledgement. Text may
// resume, seal another bubble and expire the card before that RPC returns. A
// live bubble that wrote text before the card is part of the snapshot.
export function promptHistoryAnchor<T extends PromptMessage>(
  messages: T[],
  requestId: string,
): T[] {
  const index = messages.findIndex((message) => containsPrompt(message, requestId));
  return index < 0 ? [] : messages.slice(0, index + (hasText(messages[index]) ? 1 : 0));
}

export interface PromptHistorySplit<T> {
  // Settle the live bubble that wrote text before the request.
  freeze: (message: T) => T;
  // Fresh live bubble for the rest of the run, after the answer.
  continuation: () => T;
}

export function applyPromptHistory<T extends PromptMessage>(
  previous: T[],
  requestId: string,
  receipt: T[],
  anchors: T[],
  split?: PromptHistorySplit<T>,
): T[] {
  if (
    receipt.length !== 2 ||
    receipt[0].role !== "assistant" ||
    receipt[1].role !== "user" ||
    !receipt[0].id ||
    !receipt[1].id ||
    previous.some((message) => message.id === receipt[1].id)
  )
    return previous;
  let at = previous.findIndex((message) => containsPrompt(message, requestId));
  let owner = at >= 0 && hasText(previous[at]) ? previous[at] : undefined;
  if (at < 0) {
    for (const anchor of [...anchors].reverse()) {
      const key = identity(anchor);
      if (containsPrompt(anchor, requestId)) {
        // The card expired first; its live bubble is the one still streaming.
        const index = previous.findIndex((message) =>
          key
            ? identity(message) === key
            : message === anchor || (message.pending && message.role === anchor.role),
        );
        if (index >= 0) {
          at = index;
          owner = previous[index];
          break;
        }
        continue;
      }
      const index = previous.findIndex((message) =>
        key ? identity(message) === key : message === anchor,
      );
      if (index >= 0) {
        at = index + 1;
        break;
      }
    }
  }
  // A cleared/replaced conversation must not be revived by an old receipt.
  if (at < 0) return previous;
  const clean = previous.map((message) =>
    containsPrompt(message, requestId)
      ? {
          ...message,
          parts: message.parts.filter((part) => part.promptEntry?.requestId !== requestId),
        }
      : message,
  );
  const missing = receipt.filter((message) => !previous.some((item) => item.id === message.id));
  if (owner && split) {
    const continuation = owner.pending ? [split.continuation()] : [];
    return [
      ...clean.slice(0, at),
      split.freeze(clean[at]),
      ...missing,
      ...continuation,
      ...clean.slice(at + 1),
    ];
  }
  return [...clean.slice(0, at), ...missing, ...clean.slice(at)];
}
