import { pageExcerptKey } from "./pageExcerpt";

type Span = { start: number; end: number; highlight: boolean; textKey: string };

// Use the same DOM text offsets as the selection's Range.toString(), including
// whitespace and inline elements. Resolve all endpoints in a single tree walk.
function pageRanges(root: HTMLElement, spans: Span[]) {
  const ranges = spans.map(() => document.createRange());
  const points = spans
    .flatMap(({ start, end }, i) => [
      { at: start, start: true, range: ranges[i] },
      { at: end, start: false, range: ranges[i] },
    ])
    .sort((a, b) => a.at - b.at || Number(a.start) - Number(b.start));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let index = 0,
    length = 0;
  while (index < points.length && walker.nextNode()) {
    const node = walker.currentNode as Text;
    while (index < points.length) {
      const { at, start, range } = points[index];
      // At a boundary start in the following node, but end in the current one.
      if (at > length + node.length || (start && at === length + node.length)) break;
      if (start) range.setStart(node, at - length);
      else range.setEnd(node, at - length);
      index++;
    }
    length += node.length;
  }
  return ranges.map((range) => (range.collapsed ? null : range));
}

function visibleEnd(range: Range | null) {
  if (!range) return null;
  const rect = Array.from(range.getClientRects())
    .filter((item) => item.width && item.height)
    .at(-1);
  if (
    !rect ||
    rect.top < 0 ||
    rect.bottom > innerHeight ||
    rect.right <= 0 ||
    rect.right > innerWidth
  )
    return null;
  for (
    let el = range.endContainer.parentElement;
    el && el !== document.body;
    el = el.parentElement
  ) {
    if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue;
    const style = getComputedStyle(el),
      bounds = el.getBoundingClientRect();
    if (
      (style.overflowY !== "visible" && (rect.top < bounds.top || rect.bottom > bounds.bottom)) ||
      (style.overflowX !== "visible" && (rect.right < bounds.left || rect.right > bounds.right))
    )
      return null;
  }
  return { right: rect.right, top: rect.top, bottom: rect.bottom };
}

// Only an open chat reader supplies a port. No chat identifiers or actions enter the sandbox.
export function connectPageSelection(root: HTMLElement, port: MessagePort) {
  // Allow the last line to scroll past the compact input, including an excerpt.
  root.toggleAttribute("data-spk-chat-reader", true);
  let shown = false;
  function dismiss() {
    if (shown) port.postMessage(null);
    shown = false;
  }
  function select() {
    dismiss();
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    for (const node of [range.startContainer, range.endContainer]) {
      const element = node instanceof Element ? node : node.parentElement;
      if (
        !element ||
        !root.contains(element) ||
        element.closest(
          "button, input, textarea, select, [contenteditable], [role=button], [aria-hidden=true]",
        )
      )
        return;
    }
    const text = selection.toString();
    if (!text.trim()) return;
    const rect = Array.from(range.getClientRects())
      .filter(
        (r) =>
          r.width &&
          r.height &&
          r.bottom > 0 &&
          r.top < innerHeight &&
          r.right > 0 &&
          r.left < innerWidth,
      )
      .at(-1);
    if (!rect) return;
    const before = document.createRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    port.postMessage({
      text,
      start,
      end: start + range.toString().length,
      x: (rect.left + rect.right) / 2,
      top: Math.max(0, rect.top),
      bottom: Math.min(innerHeight, rect.bottom),
    });
    shown = true;
  }
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  // Only the document moves the reader's chat. Ignore nested scrollers and
  // notify the host once per gesture, even when there are no excerpt marks.
  let scrolling = false;
  document.addEventListener(
    "scroll",
    () => {
      if (!scrolling) port.postMessage({ type: "scroll" });
      scrolling = true;
    },
    { signal: controller.signal },
  );
  document.addEventListener(
    "scrollend",
    () => {
      scrolling = false;
    },
    { signal: controller.signal },
  );
  let spans: Span[] = [],
    ranges: (Range | null)[] | undefined;
  // Live ranges follow content inserted before a quote. If a component replaces
  // a node, only restore the offset when the original text still matches.
  const tracked = new Map<string, Range>();
  let version = 0,
    frame = 0;
  const layout = () => {
    frame = 0;
    if (!ranges) {
      const ids = spans.map((span) => span.start + ":" + span.end + ":" + span.textKey);
      const keep = new Set(ids);
      for (const id of tracked.keys()) if (!keep.has(id)) tracked.delete(id);
      const stable = ids.map((id, i) => {
        const range = tracked.get(id);
        return range &&
          root.contains(range.commonAncestorContainer) &&
          pageExcerptKey(range.toString()) === spans[i].textKey
          ? range
          : null;
      });
      const fallback = pageRanges(
        root,
        spans.filter((_, i) => !stable[i]),
      );
      let next = 0;
      ranges = stable.map((range, i) => {
        if (range) return range;
        const restored = fallback[next++];
        if (!restored || pageExcerptKey(restored.toString()) !== spans[i].textKey) return null;
        tracked.set(ids[i], restored);
        return restored;
      });
      if (typeof Highlight !== "undefined") {
        const highlight = new Highlight();
        ranges.forEach((range, i) => {
          if (range && spans[i].highlight) highlight.add(range);
        });
        CSS.highlights.set("page-excerpts", highlight);
      }
    }
    port.postMessage({ type: "marks", version, rects: ranges.map(visibleEnd) });
  };
  const schedule = () => {
    if (spans.length && !frame) frame = requestAnimationFrame(layout);
  };
  const resize = new ResizeObserver(schedule);
  const mutations = new MutationObserver((records) => {
    if (records.some((record) => record.type !== "attributes")) ranges = undefined;
    schedule();
  });
  document.addEventListener("scroll", schedule, options);
  window.addEventListener("resize", schedule, options);
  document.fonts.addEventListener("loadingdone", schedule, options);
  document.addEventListener(
    "pointerdown",
    () => {
      // A numbered reference can have an open detail in the outer reader.
      if (shown || spans.length) port.postMessage(null);
      shown = false;
    },
    options,
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      if (event.isTrusted && event.button === 0) select();
    },
    options,
  );
  document.addEventListener(
    "keyup",
    (event) => {
      if (!event.isTrusted || event.isComposing) return;
      if (
        event.key === "Shift" ||
        (event.shiftKey && event.key.startsWith("Arrow")) ||
        ((event.metaKey || event.ctrlKey) && event.key === "a")
      )
        select();
      else if (event.key === "Escape" || window.getSelection()?.isCollapsed) dismiss();
    },
    options,
  );
  document.addEventListener("scroll", dismiss, options);
  window.addEventListener("resize", dismiss, options);
  port.onmessage = ({ data }) => {
    if (data?.type === "marks") {
      version = data.version;
      spans = data.spans;
      ranges = undefined;
      if (spans.length) {
        resize.observe(root);
        mutations.observe(root, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        schedule();
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
        tracked.clear();
        resize.disconnect();
        mutations.disconnect();
        CSS.highlights?.delete("page-excerpts");
      }
      return;
    }
    shown = false;
    window.getSelection()?.removeAllRanges();
  };
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    mutations.disconnect();
    CSS.highlights?.delete("page-excerpts");
    root.removeAttribute("data-spk-chat-reader");
    controller.abort();
    port.close();
  };
}
