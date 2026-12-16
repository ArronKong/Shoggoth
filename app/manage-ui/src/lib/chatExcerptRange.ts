import type { ChatSelectionAnchor } from "../types";

export interface SelectedExcerpt {
  anchor: ChatSelectionAnchor;
  text: string;
  background: boolean;
  range: Range;
}
const parentOf = (node: Node) =>
  node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
const replyComment = "[data-chat-reply-comment]";

function visibleSourceText(range: Range): string {
  const fragment = range.cloneContents();
  fragment.querySelectorAll(`[hidden], ${replyComment}`).forEach((el) => {
    el.remove();
  });
  return fragment.textContent ?? "";
}

export function selectedExcerpt(scope: string): SelectedExcerpt | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const root = parentOf(range.startContainer)?.closest<HTMLElement>("[data-excerpt-event]");
  if (
    !root ||
    root.dataset.excerptScope !== scope ||
    !root.contains(range.endContainer) ||
    parentOf(range.endContainer)?.closest("[data-excerpt-event]") !== root
  )
    return null;
  if (
    [range.startContainer, range.endContainer].some((node) =>
      parentOf(node)?.closest(`button, .code-block-header, [aria-hidden=true], ${replyComment}`),
    )
  )
    return null;
  // Displayed comments and quotes share this label. Persist offsets in the assistant's original text.
  const comments = Array.from(root.querySelectorAll(replyComment));
  const commentLength = (part: Range) =>
    comments.reduce(
      (sum, el) => sum + (part.intersectsNode(el) ? (el.textContent ?? "").length : 0),
      0,
    );
  const repeated = commentLength(range);
  const text = repeated ? visibleSourceText(range) : selection.toString();
  if (!text.trim()) return null;
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length - commentLength(before);
  return {
    text,
    anchor: {
      eventId: root.dataset.excerptEvent!,
      part: Number(root.dataset.excerptPart),
      start,
      end: start + range.toString().length - repeated,
    },
    background: root.hasAttribute("data-excerpt-background"),
    range: range.cloneRange(),
  };
}

export function rangeAt(root: HTMLElement, anchor: ChatSelectionAnchor): Range | null {
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT,
    root.querySelector(replyComment)
      ? {
          acceptNode: (node) =>
            node.parentElement?.closest(replyComment)
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT,
        }
      : null,
  );
  let offset = 0;
  let range: Range | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const end = offset + node.length;
    if (!range && anchor.start < end) {
      range = document.createRange();
      range.setStart(node, anchor.start - offset);
    }
    if (range && anchor.end <= end) {
      range.setEnd(node, anchor.end - offset);
      return range;
    }
    offset = end;
  }
  return null;
}

export function matchesExcerpt(range: Range, selected: string): boolean {
  const normalize = (text: string) => text.replace(/\s/gu, "");
  const expected = normalize(selected);
  if (normalize(range.toString()) === expected) return true;
  return normalize(visibleSourceText(range)) === expected;
}

export function visibleEnd(range: Range): DOMRect | null {
  if (!range.startContainer.isConnected) return null;
  const rect = Array.from(range.getClientRects())
    .filter((item) => item.width && item.height)
    .at(-1);
  if (
    !rect ||
    rect.bottom < 0 ||
    rect.top > innerHeight ||
    rect.right < 0 ||
    rect.left > innerWidth
  )
    return null;
  for (let el = parentOf(range.commonAncestorContainer); el; el = el.parentElement) {
    if (
      el.scrollHeight <= el.clientHeight ||
      !/(auto|scroll|hidden|clip)/u.test(getComputedStyle(el).overflowY)
    )
      continue;
    const clip = el.getBoundingClientRect();
    if (rect.bottom > clip.bottom + 1 || rect.top < clip.top - 1) return null;
  }
  return rect;
}
