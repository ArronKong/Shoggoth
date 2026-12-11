import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { movePinnedPage } from "./pinnedPages";

const PIN = "a[data-pin-id]";
const HOLD_MS = 400;

function findPin(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLAnchorElement>(PIN) : null;
}

export function usePinnedPageReorder(onSaveError: () => void) {
  const stopGesture = useRef<() => void>();
  const suppressClick = useRef(false);
  useEffect(() => () => stopGesture.current?.(), []);

  function move(source: HTMLAnchorElement, target: HTMLAnchorElement, after: boolean) {
    try {
      movePinnedPage(source.dataset.pinId!, target.dataset.pinId!, after);
    } catch {
      onSaveError();
    }
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    stopGesture.current?.();
    suppressClick.current = false;
    const list = event.currentTarget;
    const pressed = findPin(event.target);
    if (!pressed) return;
    const rows = Array.from(list.querySelectorAll<HTMLAnchorElement>(PIN));
    const from = rows.indexOf(pressed);
    if (from < 0 || rows.length < 2) return;
    const source = rows[from];
    const pitch = rows[1].offsetTop - rows[0].offsetTop;
    if (pitch <= 0) return;
    const { pointerId, clientX: startX, clientY: startY } = event;
    const initialScroll = list.scrollTop;
    const initialTop = source.getBoundingClientRect().top;
    const grabOffset = startY - initialTop;
    let x = startX,
      y = startY,
      to = from,
      frame = 0;
    let active = false,
      moved = false;
    const listeners = new AbortController();
    const capture = { signal: listeners.signal, capture: true };
    const listChanges = new MutationObserver(cancel);
    listChanges.observe(list, { childList: true });
    const inside = (rect: DOMRect) =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

    function place(autoScroll: boolean) {
      const bounds = list.getBoundingClientRect();
      const edge = Math.min(28, bounds.height / 3);
      if (autoScroll && moved && inside(bounds)) {
        const delta = Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y);
        list.scrollTop += Math.sign(delta) * Math.ceil(Math.abs(delta) / 3);
      }
      const top = Math.max(
        bounds.top,
        Math.min(bounds.bottom - source.offsetHeight, y - grabOffset),
      );
      const dy = top - initialTop + list.scrollTop - initialScroll;
      source.style.translate = `0 ${dy}px`;
      const next = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / pitch)));
      if (next === to) return;
      to = next;
      rows.forEach((row, i) => {
        if (i === from) return;
        const offset = i > from && i <= to ? -pitch : i < from && i >= to ? pitch : 0;
        row.style.translate = offset ? `0 ${offset}px` : "";
      });
    }
    function tick() {
      place(true);
      frame = requestAnimationFrame(tick);
    }
    function cancel() {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      listeners.abort();
      listChanges.disconnect();
      if (active) {
        delete list.dataset.reordering;
        delete source.dataset.dragging;
        rows.forEach((row) => {
          row.style.removeProperty("translate");
        });
        if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
      }
      stopGesture.current = undefined;
    }
    const hold = window.setTimeout(() => {
      if (!source.isConnected || list.scrollTop !== initialScroll) {
        cancel();
        return;
      }
      active = true;
      suppressClick.current = true;
      list.dataset.reordering = "";
      source.dataset.dragging = "";
      try {
        source.setPointerCapture(pointerId);
      } catch {
        cancel();
        return;
      }
      frame = requestAnimationFrame(tick);
    }, HOLD_MS);
    stopGesture.current = cancel;
    document.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        if (Math.hypot(x - startX, y - startY) > 7) moved = true;
        if (!active && moved) {
          suppressClick.current = true;
          cancel();
        } else if (active) e.preventDefault();
      },
      capture,
    );
    document.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        const commit = active && moved && inside(list.getBoundingClientRect());
        if (commit) place(false);
        cancel();
        if (commit && to !== from) move(source, rows[to], to > from);
      },
      capture,
    );
    document.addEventListener(
      "pointercancel",
      (e) => {
        if (e.pointerId === pointerId) cancel();
      },
      capture,
    );
    source.addEventListener("lostpointercapture", cancel, capture);
    source.addEventListener("contextmenu", (e) => e.preventDefault(), capture);
    document.addEventListener(
      "touchmove",
      (e) => {
        if (active && e.cancelable) e.preventDefault();
      },
      { ...capture, passive: false },
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          if (active) e.stopPropagation();
          cancel();
        }
      },
      capture,
    );
    window.addEventListener("blur", cancel, { signal: listeners.signal });
    window.addEventListener("resize", cancel, capture);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) cancel();
      },
      capture,
    );
  }

  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    if (!suppressClick.current || event.detail === 0) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    const source = findPin(event.target);
    if (!source) return;
    const down = event.key === "ArrowDown";
    const target = down ? source.nextElementSibling : source.previousElementSibling;
    event.preventDefault();
    if (target instanceof HTMLAnchorElement) {
      move(source, target, down);
      requestAnimationFrame(() => {
        source.focus({ preventScroll: true });
        source.scrollIntoView({ block: "nearest" });
      });
    }
  }
  return { onPointerDown, onClickCapture, onKeyDown };
}
