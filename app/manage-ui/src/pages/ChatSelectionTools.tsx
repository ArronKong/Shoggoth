import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { BackgroundTask, ChatSelectionAnchor } from "../types";
import { ChatPopupContainerContext } from "../components/ChatPopupContainerContext";
import { displayExcerptText } from "../lib/chatAnnotations";
import { removeExcerpt, saveExcerpt, type ChatExcerpt } from "../lib/chatExcerpts";
import {
  matchesExcerpt,
  rangeAt,
  selectedExcerpt,
  visibleEnd,
  type SelectedExcerpt,
} from "../lib/chatExcerptRange";
import { IconExcerptMessage, IconPencil, IconRemoveAttachment } from "./chatIcons";
import "./ChatSelectionTools.css";

type Popup =
  | { kind: "actions" | "comment"; selected: SelectedExcerpt }
  | { kind: "detail" | "edit"; item: ChatExcerpt; trigger: HTMLElement; pinned: boolean };
interface Props {
  scope: string;
  items: ChatExcerpt[];
  scrollContainer?: HTMLElement;
  backgroundTasks?: readonly BackgroundTask[];
  onOpenBackgroundChat?(taskId: string): void;
  onAsk?(anchor: ChatSelectionAnchor, text: string): void;
}
type HighlightWindow = Window & { Highlight?: new (...ranges: Range[]) => unknown };
const highlights = () => (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;

function ExcerptStrip({ children, label }: { children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = ref.current!;
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      )
        return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? strip.clientWidth
            : 1;
      const before = strip.scrollLeft;
      strip.scrollLeft += event.deltaY * unit;
      if (strip.scrollLeft !== before) event.preventDefault();
    };
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => strip.removeEventListener("wheel", wheel);
  }, []);
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
    <div
      ref={ref}
      className="chat-excerpt-strip"
      data-scrollbar="hidden"
      data-excerpt-ui
      aria-label={label}
    >
      {children}
    </div>
  );
}

function CommentInput({ initial, onSave }: { initial: string; onSave(value: string): void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  return (
    <form
      className="chat-excerpt-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value.trim());
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
        autoFocus
        value={value}
        aria-label={t("excerpt.comment")}
        placeholder={t("excerpt.optional")}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
            event.preventDefault();
        }}
      />
      <button type="submit" className="chat-excerpt-confirm" aria-label={t("excerpt.confirm")}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 6v12M6 12h12" />
        </svg>
      </button>
    </form>
  );
}

export default function ChatSelectionTools({
  scope,
  items,
  scrollContainer,
  backgroundTasks,
  onOpenBackgroundChat,
  onAsk,
}: Props) {
  const { t } = useTranslation();
  const popupContainer = useContext(ChatPopupContainerContext);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [threadViewport, setThreadViewport] = useState<HTMLElement | null>(null);
  const viewport = scrollContainer ?? threadViewport;
  const markLayer = useRef<HTMLDivElement>(null);
  const markNodes = useRef(new Map<string, HTMLButtonElement>());
  const drafts = useMemo(() => items.filter((item) => !item.sent), [items]);
  const backgroundChats = useMemo(
    () =>
      backgroundTasks?.filter(
        (task): task is BackgroundTask & { selection: ChatSelectionAnchor } => !!task.selection,
      ) ?? [],
    [backgroundTasks],
  );
  const panel = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>();
  const cancelLeave = () => clearTimeout(leaveTimer.current);
  const close = useCallback(() => setPopup(null), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const selection = () => {
      const next = selectedExcerpt(scope);
      setPopup((prior) =>
        prior && prior.kind !== "actions"
          ? prior
          : next
            ? { kind: "actions", selected: next }
            : null,
      );
    };
    const outside = (event: PointerEvent) => {
      if (!(event.target as Element)?.closest?.("[data-excerpt-ui]")) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Shift" || (event.shiftKey && event.key.startsWith("Arrow"))) selection();
    };
    const pointerUp = (event: PointerEvent) => {
      if (event.button === 0) selection();
    };
    document.addEventListener("pointerup", pointerUp);
    document.addEventListener("keyup", key);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelLeave();
      document.removeEventListener("pointerup", pointerUp);
      document.removeEventListener("keyup", key);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [scope, close]);
  useEffect(() => {
    if (!popup) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.getSelection()?.removeAllRanges();
        close();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [popup, close]);

  useLayoutEffect(() => {
    if (!drafts.length && !backgroundChats.length && !popup) return;
    let frame = 0;
    const selector = `[data-excerpt-scope="${CSS.escape(scope)}"]`;
    const layout = () => {
      frame = 0;
      const roots = new Map<string, HTMLElement>();
      for (const root of document.querySelectorAll<HTMLElement>(selector)) {
        if (root.getClientRects().length)
          roots.set(
            JSON.stringify([root.dataset.excerptEvent, Number(root.dataset.excerptPart)]),
            root,
          );
      }
      const thread =
        scrollContainer ??
        roots.values().next().value?.closest<HTMLElement>("[data-chat-media-viewport]") ??
        null;
      if (!scrollContainer && thread !== threadViewport) setThreadViewport(thread);
      const origin = markLayer.current?.getBoundingClientRect();
      const bounds = thread?.getBoundingClientRect();
      const docks = Array.from(
        thread?.parentElement?.querySelectorAll(
          ":scope > .chat-topdock, :scope > .chat-botdock, :scope > [data-native-ui-clip-edge]",
        ) ?? [],
        (dock) => dock.getBoundingClientRect(),
      );
      const positions: { x: number; y: number; width: number }[] = [],
        ranges: Range[] = [];
      const shown = new Set<string>();
      const add = (
        id: string,
        anchor: ChatSelectionAnchor,
        width: number,
        excerptText?: string,
      ) => {
        const root = roots.get(JSON.stringify([anchor.eventId, anchor.part]));
        if (!root) return;
        const range = rangeAt(root, anchor);
        if (!range || (excerptText !== undefined && !matchesExcerpt(range, excerptText))) return;
        const rect = visibleEnd(range);
        if (!rect) return;
        if (excerptText !== undefined) ranges.push(range);
        const button = markNodes.current.get(id);
        if (!button || !origin || !bounds) return;
        const left = Math.max(2, bounds.left + 2),
          right = Math.max(left, Math.min(innerWidth, bounds.right) - width - 2);
        const anchorX = Math.max(left, Math.min(right, rect.right - 8));
        const step = anchorX < (left + right) / 2 ? width + 1 : -width - 1;
        let x = anchorX,
          y = rect.top - 17;
        while (
          positions.some(
            (other) =>
              Math.abs(other.y - y) < 18 && x < other.x + other.width && x + width > other.x,
          )
        ) {
          x += step;
          if (x < left || x > right) {
            x = anchorX;
            y -= 19;
          }
        }
        if (y < bounds.top) return;
        if (
          docks.some(
            (dock) =>
              x + width > dock.left && x < dock.right && y + 18 > dock.top && y < dock.bottom,
          )
        )
          return;
        positions.push({ x, y, width });
        shown.add(id);
        button.hidden = false;
        button.style.left = x - origin.left + "px";
        button.style.top = y - origin.top + "px";
      };
      for (const item of drafts)
        add(item.id, item, Math.max(20, String(item.number).length * 7 + 8), item.text);
      for (const chat of backgroundChats) add(`chat:${chat.taskId}`, chat.selection, 20);
      for (const [id, node] of markNodes.current) if (!shown.has(id)) node.hidden = true;
      const Highlight = (window as HighlightWindow).Highlight;
      if (Highlight) {
        highlights()?.set("chat-excerpts", new Highlight(...ranges));
        if (popup && "selected" in popup)
          highlights()?.set("chat-excerpt-active", new Highlight(popup.selected.range));
      }
      const el = panel.current;
      if (!el || !popup) return;
      const rect =
        "selected" in popup
          ? visibleEnd(popup.selected.range)
          : popup.trigger.getClientRects().length
            ? popup.trigger.getBoundingClientRect()
            : null;
      if (!rect) {
        if (popup.kind === "actions" || popup.kind === "detail") close();
        return;
      }
      const width = el.offsetWidth,
        height = el.offsetHeight;
      const popupOrigin = popupContainer?.getBoundingClientRect();
      el.style.left =
        Math.max(6, Math.min(innerWidth - width - 6, rect.left + rect.width / 2 - width / 2)) -
        (popupOrigin?.left ?? 0) +
        "px";
      el.style.top =
        Math.max(
          5,
          Math.min(
            innerHeight - height - 5,
            rect.top >= height + 10 ? rect.top - height - 7 : rect.bottom + 7,
          ),
        ) -
        (popupOrigin?.top ?? 0) +
        "px";
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(layout);
    };
    layout();
    const observer = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            !(
              record.target instanceof Element ? record.target : record.target.parentElement
            )?.closest("[data-excerpt-ui]"),
        )
      )
        schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(viewport ?? document.body);
    if (panel.current) resize.observe(panel.current);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      highlights()?.delete("chat-excerpts");
      highlights()?.delete("chat-excerpt-active");
    };
  }, [
    scope,
    drafts,
    backgroundChats,
    popup,
    close,
    viewport,
    threadViewport,
    scrollContainer,
    popupContainer,
  ]);

  const detail = (item: ChatExcerpt, trigger: HTMLElement, pinned: boolean) => {
    cancelLeave();
    setPopup((old) => {
      if (
        old?.kind === "detail" &&
        old.item === item &&
        old.trigger === trigger &&
        (old.pinned || !pinned)
      )
        return old;
      if (
        !pinned &&
        old &&
        (old.kind === "edit" || old.kind === "comment" || (old.kind === "detail" && old.pinned))
      )
        return old;
      return { kind: "detail", item, trigger, pinned };
    });
  };
  const leave = () => {
    cancelLeave();
    leaveTimer.current = setTimeout(
      () => setPopup((old) => (old?.kind === "detail" && !old.pinned ? null : old)),
      160,
    );
  };
  const triggers = (item: ChatExcerpt) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => detail(item, e.currentTarget, false),
    onFocus: (e: React.FocusEvent<HTMLButtonElement>) => detail(item, e.currentTarget, false),
    onMouseLeave: leave,
    onBlur: leave,
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => detail(item, e.currentTarget, true),
  });
  const setMarkNode = (id: string, node: HTMLButtonElement | null) => {
    if (node) markNodes.current.set(id, node);
    else markNodes.current.delete(id);
  };
  const keepButtonSpace = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    // Keep the composer's type-anywhere handler from taking this Space press.
    if (event.key === " ") event.stopPropagation();
  };
  const removeLabel = t("excerpt.remove");
  return (
    <>
      {drafts.length > 0 && (
        <ExcerptStrip label={t("excerpt.add")}>
          {drafts.map((item) => (
            <div key={item.id} className="chat-excerpt-chip">
              <button type="button" className="chat-excerpt-open" {...triggers(item)}>
                <IconExcerptMessage />
                <span id={`chat-excerpt-preview-${item.id}`}>
                  {item.number} · {item.text}
                </span>
              </button>
              <button
                type="button"
                className="chat-excerpt-remove"
                title={removeLabel}
                aria-label={removeLabel}
                aria-describedby={`chat-excerpt-preview-${item.id}`}
                onClick={() => {
                  removeExcerpt(scope, item.id);
                  close();
                }}
                onKeyDown={keepButtonSpace}
              >
                <IconRemoveAttachment />
              </button>
            </div>
          ))}
        </ExcerptStrip>
      )}
      {viewport &&
        createPortal(
          <div className="chat-excerpt-mark-layer" ref={markLayer} data-excerpt-ui>
            {drafts.map((item) => (
              <button
                type="button"
                className="chat-excerpt-mark"
                data-excerpt-ui
                key={item.id}
                hidden
                ref={(el) => setMarkNode(item.id, el)}
                aria-label={t("excerpt.number", { n: item.number })}
                {...triggers(item)}
              >
                {item.number}
              </button>
            ))}
            {backgroundChats.map((chat) => {
              const id = `chat:${chat.taskId}`;
              return (
                <button
                  type="button"
                  className="chat-excerpt-mark is-chat"
                  key={id}
                  hidden
                  ref={(el) => setMarkNode(id, el)}
                  aria-label={`${t("excerpt.background")} · ${chat.title}`}
                  title={chat.title}
                  onClick={() => onOpenBackgroundChat?.(chat.taskId)}
                  onKeyDown={keepButtonSpace}
                >
                  <IconExcerptMessage />
                </button>
              );
            })}
          </div>,
          viewport,
        )}
      {popup &&
        createPortal(
          // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
          <div
            ref={panel}
            className={`chat-excerpt-popup is-${popup.kind}`}
            role={popup.kind === "actions" ? "toolbar" : "dialog"}
            aria-label={t(popup.kind === "actions" ? "excerpt.actions" : "excerpt.comment")}
            data-excerpt-ui
            style={popupContainer ? { position: "absolute" } : undefined}
            onMouseEnter={cancelLeave}
            onMouseLeave={leave}
            onFocus={cancelLeave}
            onBlur={leave}
          >
            {popup.kind === "actions" && (
              <>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPopup({ kind: "comment", selected: popup.selected })}
                >
                  {t("excerpt.add")}
                </button>
                {onAsk && popup.selected.background && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onAsk(popup.selected.anchor, popup.selected.text);
                      window.getSelection()?.removeAllRanges();
                      close();
                    }}
                  >
                    {t("excerpt.ask")}
                  </button>
                )}
              </>
            )}
            {(popup.kind === "comment" || popup.kind === "edit") && (
              <CommentInput
                initial={"item" in popup ? popup.item.comment : ""}
                onSave={(value) => {
                  if ("item" in popup)
                    saveExcerpt(scope, popup.item, popup.item.text, value, popup.item.id);
                  else saveExcerpt(scope, popup.selected.anchor, popup.selected.text, value);
                  window.getSelection()?.removeAllRanges();
                  close();
                }}
              />
            )}
            {popup.kind === "detail" && (
              <>
                <span className="chat-excerpt-number">{popup.item.number}.</span>
                <div className="chat-excerpt-fields">
                  <small>{t("excerpt.source")}</small>
                  <p>{displayExcerptText(popup.item.text)}</p>
                  {popup.item.comment && (
                    <>
                      <small>{t("excerpt.comment")}</small>
                      <p>{popup.item.comment}</p>
                    </>
                  )}
                </div>
                {!popup.item.sent && (
                  <div className="chat-excerpt-tools">
                    <button
                      type="button"
                      aria-label={t("excerpt.edit")}
                      onClick={() => setPopup({ ...popup, kind: "edit" })}
                    >
                      <IconPencil />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>,
          popupContainer ?? document.body,
        )}
    </>
  );
}
