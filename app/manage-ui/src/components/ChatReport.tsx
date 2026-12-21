import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { NativePageArtifactPart } from "../lib/chatUiContent";
import type { ExcerptSource } from "../lib/chatExcerpts";
import { IconChevronLeft, IconChevronUp, IconMinus } from "./ActionIcons";
import ChatAgentTitle from "./ChatAgentTitle";
import { ChatBubbleGlyph } from "./ChatBubbleGlyph";
import { ChatPopupContainerContext } from "./ChatPopupContainerContext";
import type { PinnedReportHost } from "./PinnedReportSlot";
import PageSelectionTools, { type PageSelectionActions } from "./PageSelectionTools";
import "./ChatReport.css";

const PageReader = lazy(() => import("./PageReader"));

type OpenReport = (
  part: NativePageArtifactPart,
  source: ExcerptSource,
  opener: HTMLButtonElement,
) => void;
export const ChatReportOpenContext = createContext<OpenReport | null>(null);

// Measure the live draft (including wrapped text, attachments and quotes) before
// changing layout. Animate its box, never a scaled copy of its contents.
function reportBounds(dock: HTMLElement) {
  const card = dock.querySelector<HTMLElement>(
    ":is(.chat-report__main:not([hidden]), [data-report-background]) [data-chat-composer]",
  );
  const input = card?.querySelector("textarea");
  if (!card || !input) return;
  const { width, height, borderRadius } = getComputedStyle(dock);
  const style = getComputedStyle(card);
  const field = getComputedStyle(input);
  const strip = card.querySelector<HTMLElement>(".chat-excerpt-strip");
  const toolbar = card.querySelector<HTMLElement>(".chat-composer__bar");
  return {
    dock,
    card,
    input,
    icon: dock.dataset.minimized === "true",
    panel: { width, height, borderRadius },
    composer: { height: style.height, margin: style.margin, borderRadius: style.borderRadius },
    strip,
    gap: strip && getComputedStyle(strip).marginBottom,
    toolbar,
    offset: toolbar && getComputedStyle(toolbar).translate,
    text: { height: field.height, width: field.width, translate: field.translate },
  };
}

type ReportMode = "bar" | "expanded" | "icon";

function useReportResize(mode: ReportMode) {
  const dock = useRef<HTMLDivElement | null>(null);
  const from = useRef<ReturnType<typeof reportBounds>>(undefined);
  const prepareResize = useCallback((next: boolean) => {
    const el = dock.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const icon = el.dataset.minimized === "true";
    if ((icon && next) || (!icon && el.dataset.expanded === String(next))) return;
    from.current = reportBounds(el);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    const start = from.current;
    from.current = undefined;
    if (!start || start.dock !== dock.current) return;
    const end = reportBounds(start.dock);
    if (!end || end.card !== start.card) return;
    const el = end.dock;
    const timing: KeyframeAnimationOptions = {
      duration: start.icon ? 280 : 320,
      easing: getComputedStyle(el).getPropertyValue("--ui-motion-modal-ease"),
      fill: "both",
    };
    const panel = el.animate([start.panel, end.panel], timing);
    const animations = [panel];
    if (start.icon) {
      // Lay out at the final width so the draft doesn't rewrap as the icon opens.
      el.dataset.revealing = "";
      el.style.setProperty("--report-bar-width", end.panel.width);
    } else {
      el.dataset.resizing = "";
      animations.push(end.card.animate([start.composer, end.composer], timing));
      // Let the longer placeholder use its new line width from the first frame.
      animations.push(
        end.input.animate(
          end.input.value
            ? [start.text, end.text]
            : {
                height: [start.text.height, end.text.height],
                translate: [start.text.translate, end.text.translate],
              },
          timing,
        ),
      );
      if (end.strip && start.gap && end.gap) {
        animations.push(end.strip.animate({ marginBottom: [start.gap, end.gap] }, timing));
      }
      if (end.toolbar && start.offset && end.offset) {
        animations.push(end.toolbar.animate({ translate: [start.offset, end.offset] }, timing));
      }
    }
    const finish = () => {
      panel.onfinish = null;
      for (const animation of animations) animation.cancel();
      delete el.dataset.resizing;
      delete el.dataset.revealing;
      el.style.removeProperty("--report-bar-width");
    };
    panel.onfinish = finish;
    return finish;
  }, [mode]);
  return { dock, prepareResize };
}

// The reader belongs to the conversation. A publication row can disappear during
// history updates and must never own the expanded conversation containing itself.
export function useChatReport(scope: string | null) {
  const [target, setTarget] = useState<{
    part: NativePageArtifactPart;
    source: ExcerptSource;
    open: boolean;
    opener: HTMLButtonElement;
    scrollTop?: number;
    segment: string;
  } | null>(null);
  const [mode, setMode] = useState<ReportMode>("bar");
  const { dock, prepareResize } = useReportResize(mode);
  const setExpanded = useCallback(
    (expanded: boolean) => {
      prepareResize(expanded);
      setMode(expanded ? "expanded" : "bar");
    },
    [prepareResize],
  );
  const onReaderScroll = useCallback(
    () => setMode((previous) => (previous === "bar" ? "icon" : previous)),
    [],
  );
  const current = target && target.source.scope === scope ? target : null;
  useLayoutEffect(() => {
    if (target && !current) setTarget(null);
  }, [target, current]);

  const openReport = useCallback<OpenReport>((part, source, opener) => {
    const thread = opener.closest("[data-chat-media-viewport]");
    const scrollTop =
      thread && thread.scrollHeight - thread.clientHeight - thread.scrollTop < 32
        ? Infinity
        : thread?.scrollTop;
    setTarget((previous) =>
      previous
        ? { ...previous, part, source, open: true }
        : { part, source, open: true, opener, scrollTop, segment: part.segmentId },
    );
    setMode("bar");
  }, []);
  function close() {
    setTarget((previous) => previous && { ...previous, open: false });
  }
  function onOpenChangeComplete(open: boolean) {
    if (open || !current) return;
    setTarget(null);
    requestAnimationFrame(() => {
      const selector = `[data-page-segment="${CSS.escape(current.segment)}"] button`;
      const opener = current.opener.isConnected
        ? current.opener
        : Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(
            (node) => node.getClientRects().length,
          );
      const viewport = opener?.closest("[data-chat-media-viewport]");
      if (viewport && current.scrollTop != null)
        viewport.scrollTop = Math.min(viewport.scrollHeight, current.scrollTop);
      opener?.focus({ preventScroll: true });
    });
  }
  return {
    current,
    openReport: scope ? openReport : null,
    expanded: mode === "expanded",
    minimized: mode === "icon",
    dock,
    setExpanded,
    onReaderScroll,
    close,
    onOpenChangeComplete,
  };
}

export function ReportChatSurface({
  report,
  pinned,
  agent,
  contextLabel,
  onAsk,
  backgroundTasks,
  onOpenBackgroundChat,
  background,
  onBack,
  children,
}: {
  pinned?: PinnedReportHost & { sessionKey: string };
  report: ReturnType<typeof useChatReport>;
  agent: { id: string; name: string; avatarVersion: number } | null;
  contextLabel?: string;
  background?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
} & Omit<PageSelectionActions, "onAdded" | "onReaderScroll">) {
  const { t } = useTranslation();
  const { current, expanded, minimized, setExpanded, onReaderScroll, dock: dockRef } = report;
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const attachDock = useCallback(
    (node: HTMLDivElement | null) => {
      dockRef.current = node;
      setDock(node);
    },
    [dockRef],
  );
  const toggle = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const cancelHover = useCallback(() => window.clearTimeout(hoverTimer.current), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => cancelHover, [dock, minimized, cancelHover]);
  const side = !!background;
  // Move focus before the comment editor unmounts. Otherwise the dialog's focus
  // manager restores the reader itself after the next animation frame.
  const focusComposer = () => {
    const focus = () =>
      dock
        ?.querySelector<HTMLTextAreaElement>(
          ":is(.chat-report__main:not([hidden]), [data-report-background]) [data-chat-composer] textarea",
        )
        ?.focus({ preventScroll: true });
    if (!minimized && !side) return focus();
    // The toggle stays mounted while the hidden input becomes visible.
    toggle.current?.focus({ preventScroll: true });
    if (minimized) setExpanded(false);
    requestAnimationFrame(focus);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    if ((current || pinned) && side) setExpanded(true);
  }, [!!current, !!pinned, side, setExpanded]);
  useLayoutEffect(() => {
    if (!expanded || side) return;
    const thread = dock?.querySelector<HTMLElement>(".chat-thread");
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [dock, expanded, side]);

  if (!current && !pinned) return <>{children}</>;
  const label = t(
    minimized
      ? "chat.pageArtifact.showComposer"
      : expanded
        ? "chat.pageArtifact.collapseChat"
        : "chat.pageArtifact.expandChat",
  );
  const backLabel = t("chat.pageArtifact.backToChat");
  const context = side ? t("excerpt.background") : contextLabel;
  const container = current
    ? (dock?.closest<HTMLElement>('[data-modal-variant="reader"]') ?? null)
    : (pinned?.slot.parentElement ?? null);
  const actions = {
    backgroundTasks,
    onReaderScroll,
    onOpenBackgroundChat:
      onOpenBackgroundChat &&
      ((taskId) => {
        if (side) onBack?.();
        onOpenBackgroundChat(taskId);
        setExpanded(true);
      }),
    onAsk:
      onAsk &&
      ((anchor, text) => {
        if (side) onBack?.();
        onAsk(anchor, text);
        setExpanded(true);
      }),
    onAdded: () => {
      if (side) onBack?.();
      focusComposer();
    },
  } satisfies PageSelectionActions;
  const chat = (
    <ChatPopupContainerContext.Provider value={container}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
      <div
        ref={attachDock}
        data-report-chat
        data-expanded={expanded}
        data-minimized={minimized}
        className="chat-surface chat-report"
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.nativeEvent.isComposing ||
            !expanded ||
            event.defaultPrevented ||
            !(event.target instanceof HTMLElement) ||
            !event.target.matches("textarea, [data-report-toggle], [data-report-back]") ||
            dock?.querySelector('.chat-composer [aria-expanded="true"], [role="listbox"]')
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          setExpanded(false);
          toggle.current?.focus({ preventScroll: true });
        }}
      >
        <svg
          className="chat-report__bubble"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <ChatBubbleGlyph />
        </svg>
        <div className="chat-report__header">
          {side && (
            <button
              data-report-back
              type="button"
              title={backLabel}
              aria-label={backLabel}
              onClick={() => {
                onBack?.();
                focusComposer();
              }}
            >
              <IconChevronLeft size={24} />
            </button>
          )}
          {expanded && (
            <ChatAgentTitle
              agentId={agent?.id}
              name={agent?.name}
              avatarVersion={agent?.avatarVersion}
              context={context}
            />
          )}
          <button
            ref={toggle}
            data-report-toggle
            type="button"
            aria-label={label}
            title={label}
            onPointerEnter={(event) => {
              if (minimized && event.pointerType === "mouse") {
                hoverTimer.current = window.setTimeout(() => setExpanded(false), 100);
              }
            }}
            onPointerLeave={cancelHover}
            onPointerDown={cancelHover}
            aria-expanded={expanded}
            onClick={() => (minimized ? focusComposer() : setExpanded(!expanded))}
          >
            {!minimized && (expanded ? <IconMinus size={24} /> : <IconChevronUp size={20} />)}
          </button>
        </div>
        <div className="chat-report__main" hidden={side}>
          {children}
        </div>
        {background}
      </div>
    </ChatPopupContainerContext.Provider>
  );
  if (current) {
    const { part, source } = current;
    return (
      <Suspense fallback={null}>
        <PageReader
          key={JSON.stringify([part.pageId, part.revision])}
          pageId={part.pageId}
          title={part.title}
          entryRevision={part.revision}
          excerptSource={source}
          {...actions}
          dialog={{
            open: current.open,
            onClose: () => {
              if (side) onBack?.();
              report.close();
            },
            onOpenChangeComplete: report.onOpenChangeComplete,
          }}
        >
          {chat}
        </PageReader>
      </Suspense>
    );
  }
  if (!pinned) return <>{children}</>;
  // Move only the existing conversation. Navigation owns the document and its scrollbar.
  return createPortal(
    <>
      <PageSelectionTools
        key={JSON.stringify([pinned.sessionKey, pinned.pageId, pinned.revision, pinned.eventId])}
        frame={pinned.frame}
        {...actions}
        source={{
          scope: pinned.sessionKey,
          eventId: pinned.eventId ?? `page:${pinned.pageId}:${pinned.revision}`,
          part: pinned.part ?? 0,
          background: !!pinned.eventId,
        }}
      />
      {chat}
    </>,
    pinned.slot,
  );
}
