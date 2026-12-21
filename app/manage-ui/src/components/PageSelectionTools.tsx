import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { pageExcerptKey } from "../../../page-kit/src/pageExcerpt";
import { getBackgroundTask } from "../api/client";
import type { BackgroundTask, ChatSelectionAnchor } from "../types";
import {
  saveExcerpt,
  useChatExcerpts,
  type AskAboutExcerpt,
  type ChatExcerpt,
  type ExcerptSource,
} from "../lib/chatExcerpts";
import { placeExcerptMark, type ExcerptMarkPosition } from "../lib/chatExcerptRange";
import { IconBackgroundChatMark } from "../pages/chatIcons";
import { CommentInput, ExcerptActions, ExcerptDetail } from "../pages/ExcerptActions";

interface PageSelection {
  text: string;
  start: number;
  end: number;
  x: number;
  top: number;
  bottom: number;
}

// Same selectedText limit as background-task-protocol.js. A longer selection
// can still be added to the ordinary composer.
const sideChatLimit = 16 * 1024;

// Treat even a connected sandbox as untrusted. It can suggest a selection, never
// a destination, event ID, command, or a reason to submit anything.
function readSelection(data: unknown, frame: HTMLIFrameElement): PageSelection | null {
  if (!data || typeof data !== "object") return null;
  const { text, start, end, x, top, bottom } = data as PageSelection;
  if (
    typeof text !== "string" ||
    text.length > 65_536 ||
    !text.trim() ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    ![x, top, bottom].every(Number.isFinite) ||
    x < 0 ||
    x > frame.clientWidth ||
    top < 0 ||
    bottom <= top ||
    bottom > frame.clientHeight
  )
    return null;
  return { text, start, end, x, top, bottom };
}

export interface PageSelectionActions {
  onAsk?: AskAboutExcerpt;
  onAdded(): void;
  onReaderScroll?: () => void;
  backgroundTasks?: readonly BackgroundTask[];
  onOpenBackgroundChat?(taskId: string): void;
}

type Mark = { id: string; anchor: ChatSelectionAnchor; textKey: string } & (
  | { item: ChatExcerpt }
  | { task: BackgroundTask }
);
type MarkRect = Pick<DOMRect, "right" | "top" | "bottom">;

function validRect(value: MarkRect | null, frame: HTMLIFrameElement): value is MarkRect {
  return (
    !!value &&
    [value.right, value.top, value.bottom].every(Number.isFinite) &&
    value.right > 0 &&
    value.right <= frame.clientWidth &&
    value.top >= 0 &&
    value.bottom > value.top &&
    value.bottom <= frame.clientHeight
  );
}

export default function PageSelectionTools({
  frame,
  source,
  onAsk,
  onAdded,
  onReaderScroll,
  backgroundTasks,
  onOpenBackgroundChat,
}: {
  frame: RefObject<HTMLIFrameElement>;
  source: ExcerptSource;
} & PageSelectionActions) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<PageSelection | null>(null);
  const [comment, setComment] = useState(false);
  const [detailId, setDetailId] = useState<string>();
  const excerpts = useChatExcerpts(source.scope);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  const chats = useMemo(
    () =>
      source.background && onOpenBackgroundChat
        ? (backgroundTasks?.filter(
            (task): task is BackgroundTask & { selection: ChatSelectionAnchor } =>
              task.selection?.eventId === source.eventId && task.selection.part === source.part,
          ) ?? [])
        : [],
    [backgroundTasks, source.eventId, source.part, source.background, !!onOpenBackgroundChat],
  );
  // Task lists contain only offsets. Read the original excerpt once for this
  // Page, retaining only its comparison key across status refreshes.
  const [keys, setKeys] = useState(() => new Map<string, string>());
  useEffect(() => {
    const missing = chats.filter((task) => !keys.has(task.taskId));
    if (!missing.length) return;
    const controller = new AbortController();
    void Promise.all(
      missing.map(async ({ taskId }) => {
        const detail = await getBackgroundTask(source.scope, taskId, controller.signal).catch(
          () => null,
        );
        return [taskId, detail?.selectedText ? pageExcerptKey(detail.selectedText) : ""] as const;
      }),
    ).then((results) => {
      if (!controller.signal.aborted && results.some(([, key]) => key)) {
        setKeys(new Map([...keys, ...results.filter(([, key]) => key)]));
      }
    });
    return () => controller.abort();
  }, [source.scope, chats, keys]);
  const marks = useMemo(() => {
    const result: Mark[] = [];
    for (const item of excerpts) {
      if (!item.sent && item.eventId === source.eventId && item.part === source.part) {
        result.push({ id: item.id, item, anchor: item, textKey: pageExcerptKey(item.text) });
      }
    }
    for (const task of chats) {
      const textKey = keys.get(task.taskId);
      if (textKey)
        result.push({ id: "chat:" + task.taskId, task, anchor: task.selection, textKey });
    }
    return result;
  }, [excerpts, chats, keys, source.eventId, source.part]);
  const version = useRef(0);
  // Retain coordinates by stable ID while a poll refreshes task objects. An
  // open comment editor must not unmount while measurement is in flight.
  const [positions, setPositions] = useState(
    () => new Map<string, { left: number; top: number }>(),
  );
  const channel = useRef<MessagePort | null>(null);
  const dismiss = () => {
    setSelection(null);
    setDetailId(undefined);
    channel.current?.postMessage(null);
  };
  const panel = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    const iframe = frame.current;
    if (!iframe?.contentWindow) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (data?.type === "marks" || frame.current !== iframe || !iframe.isConnected) return;
      if (data?.type === "scroll") return onReaderScroll?.();
      if (data && document.activeElement !== iframe) return;
      setDetailId(undefined);
      setComment(false);
      setSelection(readSelection(data, iframe));
    };
    iframe.contentWindow.postMessage({ type: "shoggoth-page:selection" }, "*", [port2]);
    channel.current = port1;
    const outside = (event: PointerEvent) => {
      if (panel.current && !panel.current.contains(event.target as Node)) dismiss();
    };
    const pressEscape = (event: KeyboardEvent) => {
      if (panel.current && event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismiss();
        iframe.focus();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", pressEscape, true);
    return () => {
      channel.current = null;
      port1.close();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", pressEscape, true);
    };
  }, [frame, onReaderScroll]);

  // The sandbox measures anonymous offsets. Only the host owns the association
  // between a measured range and the button that can open a conversation.
  useLayoutEffect(() => {
    const port = channel.current,
      iframe = frame.current;
    if (!port || !iframe) return;
    const request = ++version.current;
    const receive = ({ data }: MessageEvent) => {
      if (
        !iframe.isConnected ||
        frame.current !== iframe ||
        data?.type !== "marks" ||
        data.version !== request ||
        !Array.isArray(data.rects) ||
        data.rects.length !== marks.length
      )
        return;
      const bounds = { left: 0, right: iframe.clientWidth, top: 0, bottom: iframe.clientHeight };
      const placed: ExcerptMarkPosition[] = [];
      const next = new Map<string, { left: number; top: number }>();
      marks.forEach((mark, index) => {
        const rect = data.rects[index];
        if (!validRect(rect, iframe)) return;
        const width = "item" in mark ? Math.max(20, String(mark.item.number).length * 7 + 8) : 20;
        const point = placeExcerptMark(rect, bounds, width, "task" in mark, placed);
        if (point)
          next.set(mark.id, { left: iframe.offsetLeft + point.x, top: iframe.offsetTop + point.y });
      });
      setPositions(next);
    };
    port.addEventListener("message", receive);
    port.postMessage({
      type: "marks",
      version: request,
      spans: marks.map((mark) => ({
        start: mark.anchor.start,
        end: mark.anchor.end,
        highlight: "item" in mark,
        textKey: mark.textKey,
      })),
    });
    return () => port.removeEventListener("message", receive);
  }, [frame, marks]);

  const buttons = marks.map((mark) => {
    const style = positions.get(mark.id);
    if (!style) return null;
    if ("item" in mark) {
      const { item } = mark;
      return (
        <button
          key={item.id}
          type="button"
          className="chat-excerpt-mark"
          style={style}
          aria-label={t("excerpt.number", { n: item.number })}
          onClick={() => {
            dismiss();
            setComment(false);
            setDetailId(item.id);
          }}
        >
          {item.number}
        </button>
      );
    }
    const { task } = mark;
    return (
      <button
        key={task.taskId}
        type="button"
        className="chat-excerpt-mark is-chat"
        style={style}
        aria-label={`${t("excerpt.background")} · ${task.title}`}
        title={task.title}
        onClick={() => {
          dismiss();
          onOpenBackgroundChat?.(task.taskId);
        }}
      >
        <IconBackgroundChatMark />
      </button>
    );
  });
  const current = marks.find((mark) => mark.id === detailId);
  const detail = current && "item" in current ? current.item : null;
  const trigger = detail && positions.get(detail.id);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    const el = panel.current,
      iframe = frame.current;
    if (!el || !iframe || (!trigger && !selection)) return;
    const layout = () => {
      const width = el.offsetWidth,
        height = el.offsetHeight;
      const { x, top, bottom } = trigger
        ? {
            x: trigger.left + 10 - iframe.offsetLeft,
            top: trigger.top - iframe.offsetTop,
            bottom: trigger.top + 18 - iframe.offsetTop,
          }
        : selection!;
      const y = top >= height + 12 ? top - height - 7 : bottom + 7;
      el.style.left =
        iframe.offsetLeft +
        Math.max(6, Math.min(iframe.clientWidth - width - 6, x - width / 2)) +
        "px";
      el.style.top =
        iframe.offsetTop + Math.max(5, Math.min(iframe.clientHeight - height - 5, y)) + "px";
    };
    layout();
    const resize = new ResizeObserver(layout);
    resize.observe(el);
    return () => resize.disconnect();
  }, [trigger, selection, comment, frame]);

  const layer = (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    <div
      data-page-excerpt-marks
      data-excerpt-ui
      className="chat-excerpt-mark-layer"
      onKeyDown={(event) => {
        if (event.key === " ") event.stopPropagation();
      }}
    >
      {buttons}
    </div>
  );
  const selected = detail ?? selection;
  if (!selected || (detail && !trigger && !comment)) return layer;
  const { text, start, end } = selected;
  const anchor = { eventId: source.eventId, part: source.part, start, end };
  const ask =
    source.background && onAsk && new TextEncoder().encode(text).length <= sideChatLimit
      ? () => {
          dismiss();
          onAsk(anchor, text);
        }
      : undefined;
  const kind = comment ? (detail ? "edit" : "comment") : detail ? "detail" : "actions";
  return (
    <>
      {layer}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline aria attributes */}
      <div
        ref={panel}
        className={`chat-excerpt-popup is-${kind}`}
        data-excerpt-ui
        style={{
          position: "absolute",
          maxWidth: "calc(100% - 12px)",
          display: detail && !trigger ? "none" : undefined,
        }}
        role={kind === "actions" ? "toolbar" : "dialog"}
        aria-label={t(kind === "actions" ? "excerpt.actions" : "excerpt.comment")}
      >
        {comment ? (
          <CommentInput
            initial={detail?.comment ?? ""}
            onSave={(value) => {
              saveExcerpt(source.scope, anchor, text, value, detail?.id);
              dismiss();
              onAdded();
            }}
          />
        ) : detail ? (
          <ExcerptDetail item={detail} onEdit={() => setComment(true)} />
        ) : (
          <ExcerptActions onAdd={() => setComment(true)} onAsk={ask} />
        )}
      </div>
    </>
  );
}
