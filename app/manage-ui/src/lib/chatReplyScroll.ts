const REPLY_TOP_GAP = 24;
// Interaction cards are part of the reply: a card before any text still anchors it.
const REPLY_BUBBLE =
  "[data-chat-reply-bubble], [data-chat-reply-message] > :is(.chat-att-row, .chat-bubble.chat-md, .chat-bubble.is-streaming:has(> .chat-md), .chat-prompt)";

export const CHAT_MEDIA_READY_EVENT = "chat-media-ready";

export function chatContentTop(thread: HTMLElement): number {
  const top = thread.getBoundingClientRect().top;
  const fade = parseFloat(getComputedStyle(thread).getPropertyValue("--chat-fade-top")) || 0;
  const dock = thread.parentElement?.querySelector(":scope > .chat-topdock");
  return Math.max(
    top + fade,
    ...Array.from(dock?.children ?? [], (child) => child.getBoundingClientRect().bottom),
  );
}

export class ChatReplyScroll {
  private armed = false;
  private atLimit = false;
  private pausedByReader = false;
  private lastPosition: { top: number; height: number; viewport: number } | null = null;

  get active() {
    return this.armed && !this.pausedByReader;
  }
  get limited() {
    return this.atLimit;
  }

  start() {
    this.reset();
    this.armed = true;
  }

  reset() {
    this.armed = false;
    this.atLimit = false;
    this.pausedByReader = false;
    this.lastPosition = null;
  }

  // Reading earlier text suspends following, but the same turn still owns
  // its opening when the reader returns to the bottom.
  pause() {
    this.pausedByReader = this.armed;
    this.atLimit = false;
    this.lastPosition = null;
  }

  cancelForScroll(upward: boolean): boolean {
    const interrupted = this.active && (upward || this.atLimit);
    if (interrupted) this.pause();
    return interrupted;
  }

  follow(thread: HTMLElement): boolean {
    if (this.pausedByReader) return false;
    const first = this.armed ? thread.querySelector<HTMLElement>(REPLY_BUBBLE) : null;
    const limit = first
      ? Math.max(
          0,
          first.getBoundingClientRect().top +
            thread.scrollTop -
            chatContentTop(thread) -
            REPLY_TOP_GAP,
        )
      : Infinity;
    const bottom = Math.max(0, thread.scrollHeight - thread.clientHeight);
    const target = Math.min(bottom, limit);
    const moved = Math.abs(thread.scrollTop - target) > 1;
    if (moved) thread.scrollTo({ top: target, behavior: "instant" });
    this.atLimit = limit < bottom - 1;
    if (this.armed)
      this.lastPosition = {
        top: thread.scrollTop,
        height: thread.scrollHeight,
        viewport: thread.clientHeight,
      };
    return moved;
  }

  onScroll(thread: HTMLElement): boolean {
    const { scrollTop, scrollHeight, clientHeight } = thread;
    const last = this.lastPosition;
    // Estimated history heights can change as the browser lays out offscreen messages.
    if (
      last &&
      (Math.abs(scrollTop - last.top) <= 1 ||
        scrollHeight !== last.height ||
        clientHeight !== last.viewport)
    ) {
      return true;
    }
    const gap = scrollHeight - scrollTop - clientHeight;
    if (!this.armed) return gap < 80;
    // A small deliberate scroll is still an instruction to hold the viewport.
    if (gap >= 2) {
      this.pause();
      return false;
    }
    this.pausedByReader = false;
    return true;
  }
}
