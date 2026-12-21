// Extracted chat thread view, message card, process dialog, artifacts, and background task conversation.
import { Fragment,Suspense,memo,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type MouseEvent as ReactMouseEvent,type ReactNode } from "react";
import { lazy } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { formatChatTime as absTime } from "../../lib/chatTime";
import { validPluginAppCallId } from "../../lib/turnTimeline";
import { ChatRunWait,updateChatRunWait,type ChatRunWaitState } from "../../components/ChatRunWait";
import { chatRunWaitActivity,withStartupWait } from "../../lib/chatRunWait";
import ChatToast,{ type ChatToastNotice } from "../../components/ChatToast";
import { ChatPopupContainerContext } from "../../components/ChatPopupContainerContext";
import ChatResponseMetadata from "../ChatResponseMetadata";
import { displayExcerptText } from "../../lib/chatAnnotations";
import { excerptAttributes } from "../../lib/chatExcerpts";
import { IconChevronDown, IconChevronRight, IconClose, IconRefresh } from "../../components/ActionIcons";
import { IconSend, IconPlus } from "../chatIcons";
import type { BackgroundTaskConversationProps } from "../chat-background-task/BackgroundTaskModal";
import { connectBackgroundChat,type BackgroundChatConnection,type BackgroundChatEvent } from "../chat-background-task/backgroundTaskChat";
import { formatReasoningMarkdown, type HtmlArtifactPolicy } from "../../lib/markdown";
import ChatMarkdown from "../../components/ChatMarkdown";
import ChatHtmlCard, { ChatHtmlAttachmentCard } from "../../components/ChatHtmlCard";
import ChatPublishedMedia from "../../components/ChatPublishedMedia";
import type { ChatLightboxMedia } from "../../components/ChatMediaLightbox";
import ChatPlanDock from "../../components/ChatPlanDock";
import { chatMessagesWithoutPlans,latestChatPlan,type ChatPlanEntry as PlanEntry } from "../../lib/chatPlan";
import { normalizeNativePagePart,groupNativeUiHistory } from "../../lib/chatUiContent";
import { createChatHistoryPager } from "../../lib/chatHistoryPager";
import { extractAgentMedia } from "../../lib/agentMedia";
import { translateGatewayError } from "../../lib/gatewayErrors";
import {
keyedChatChildren,
keyedChatGroups,parseQuoteFromText,
prependChatQuote
} from "../../lib/chatRuntime";
import { ChatFileCard,ChatFileGrid } from "../../components/ChatFileGrid";
import ChatPromptCard,{
chatPromptAttentionOf,type ChatPromptEntry,
type ChatPromptResponse
} from "../ChatPromptCard";
import ChatWidget from "../../components/ChatWidget";
import Modal from "../../components/Modal";
import FusionLoader from "../../components/FusionLoader";
import ChatLiveActivityBubble from "../../components/ChatLiveActivityBubble";
import { getTurnProcessStats,TurnProcessSummary } from "../../components/TurnTimeline/TurnProcess";
import TurnTimeline from "../../components/TurnTimeline/TurnTimeline";
import { IconTrajectory } from "../../components/TurnTimeline/trajectoryIcons";
import {
createTimeline,reduceTimeline,toolActivityTitle,toolResultFailed,type TurnTiming,type TurnEvent,type TurnStep,type TurnTimelineState
} from "../../lib/turnTimeline";
import {
mergeLiveText
} from "../../lib/chatBackend";
import { usePageCache } from "../../lib/usePageCache";
import ChatFileButton from "../../components/ChatFileButton";
import { FollowUpNotice, TrackingCards } from "../ChatFollowUpContext";
import { ChatMessageContextMenu,ChatTaskDetailsButton,IconCopy,IconPin,IconQuote,IconTrash,MESSAGE_DELETION_ENABLED,MESSAGE_PINNING_ENABLED } from "../ChatMessageActions";
import type {
ChatCanvasWidgetPart,AgentArtifactsResult,
DashboardArtifactItem
} from "../../types";
import {
ApiError,listAgentArtifacts,revealAttachment,
revealPath,
locateManagedAgentFile,
revealManagedAgentFile
} from "../../api/client";


import {
offersCompactContext,Part,ChatFile,ChatMsg,
ChatTurnActivity,
activityOwnerOf,
visibleTimelineSteps,msgText,attachmentChipTitle,isInjectedPrompt,chatHistoryWindow,rawHistoryId,TFn,relTime,contentToText,planEntriesFromBlock,normalize,
ToolEntry,formatToolResultSummary,composePendingParts,isPendingTailPart,Group,isErrorTurn,groupMessages,absorbTurnTimelines,
groupSnippet,messageExcerptSource,lastQuoteableBubble,
chatErrorPresentation,
groupCopyText,
MessageAttachment,
copyChatMessage,
ChatMessageMenuTarget,
chatMessageMenuTarget,
groupQuotePayload,messageImage,
messageFile,
messageMedia,
attachmentQuoteText,ANSI_PATTERN,
ansiToHtml,keyThreadGroups,savedTaskLabel
} from "./chatMessageModel";

const ChatPageArtifact = lazy(() => import("../../components/ChatPageArtifact"));
const ChatMediaLightbox = lazy(() => import("../../components/ChatMediaLightbox"));

export function renderActivityBubble(activity: ChatTurnActivity | undefined, openTimeline: (activity: ChatTurnActivity) => void) {
  if (!activity?.steps.length) return null;
  return <TurnTimeline steps={activity.steps} status={activity.live ? "running" : "done"} onOpenPreview={() => openTimeline(activity)} />;
}

export function ChatAgentArtifacts({ backend, agentId, running, setToast }: {
  backend: string;
  agentId: string;
  running: boolean;
  setToast: (notice: ChatToastNotice | null) => void;
}) {
  const { t } = useTranslation();
  const { data, error, loading, refresh } = usePageCache<AgentArtifactsResult>(
    `chat-agent-artifacts:${JSON.stringify([backend, agentId])}`,
    () => listAgentArtifacts(backend, agentId).catch((failure: unknown) => {
      if (failure instanceof ApiError && ([401, 403, 404].includes(failure.status) || failure.code === "AGENT_NOT_FOUND")) {
        return { supported: false, reason: "access-unavailable", items: [] };
      }
      throw failure;
    }),
    {
      shareInFlight: true,
      loadingOnEmptyRefresh: true,
      validateResult(result, previous) {
        if (result.partial && previous?.supported && !previous.partial) {
          throw new Error("Agent output list is incomplete");
        }
        if (!result.supported && !["remote", "unsupported", "access-unavailable"].includes(result.reason ?? "")) {
          throw new Error("Agent output list is unavailable");
        }
      },
    },
  );
  const wasRunning = useRef(running);
  useEffect(() => {
    const finished = wasRunning.current && !running;
    wasRunning.current = running;
    if (finished) void refresh();
  }, [running, refresh]);

  const reveal = async (file: DashboardArtifactItem) => {
    try {
      if (file.fileId) await revealManagedAgentFile(backend, agentId, file.fileId);
      else await revealPath(file.path);
    } catch (failure) {
      setToast({
        text: failure instanceof ApiError && failure.code?.startsWith("AGENT_FILE_")
          ? t(`agents.managedFiles.errors.${failure.code}`, { defaultValue: t("agents.managedFiles.unavailable") })
          : t("chat.artifactsRevealFailed", { msg: failure instanceof Error ? failure.message : String(failure) }),
        kind: "error",
      });
      setTimeout(() => setToast(null), 2600);
    }
  };
  const copyPath = async (file: DashboardArtifactItem) => {
    try {
      const path = file.fileId
        ? (await locateManagedAgentFile(backend, agentId, file.fileId)).path : file.path;
      if (!path) throw new Error(t("agents.managedFiles.missing"));
      await navigator.clipboard?.writeText(path);
      setToast({ text: t("chat.artifactsPathCopied"), kind: "success" });
      setTimeout(() => setToast(null), 1200);
    } catch {
      setToast({ text: t("agents.managedFiles.unavailable"), kind: "error" });
      setTimeout(() => setToast(null), 2600);
    }
  };
  const items = data?.items ?? [];
  const count = data?.total ?? items.length;
  return <div id="chat-agent-artifacts" className="chat-artifacts-panel">
    <div className="chat-artifacts-head">
      <div>
        <h2 className="chat-artifacts-title">{t("chat.agentArtifactsTitle")}</h2>
        <div className="chat-artifacts-subtitle">
          {t("chat.agentArtifactsProduced")}
          {data?.supported && (!data.partial || count > 0) && <> · {t("agents.artifactsCount", { count })}
            {items.length < count && t("agents.artifactsShown", { shown: items.length })}</>}
        </div>
      </div>
    </div>
    {loading && !data && <div className="chat-artifacts-note" role="status">{t("chat.agentArtifactsLoading")}</div>}
    {(data?.supported === false || (error && !data)) && <div className="chat-artifacts-note" role="status">
      {t(data?.reason === "remote" ? "chat.artifactsRemote" : "chat.agentArtifactsUnavailable")}
    </div>}
    {data?.supported && (error || data.partial) && <p className="chat-artifacts-note" role="status">
      {t(error ? "chat.agentArtifactsRefreshFailed" : "chat.agentArtifactsPartial")}
    </p>}
    {data?.supported && !data.partial && items.length === 0 && (
      <div className="chat-artifacts-empty">{t("chat.agentArtifactsEmpty")}</div>
    )}
    {items.length > 0 && <ChatFileGrid>
      {items.map((artifact) => <div className="chat-artifact-row" key={artifact.fileId || artifact.path}>
        <ChatFileCard
          className="chat-artifact-open"
          name={artifact.name}
          detail={artifact.missing ? t("chat.agentArtifactMoved") : artifact.path}
          size={artifact.size}
          timestamp={artifact.mtimeMs || undefined}
          timeLabel={relTime(artifact.mtimeMs, t("chat.justNow"))}
          title={artifact.missing ? t("chat.agentArtifactMoved") : `${t("chat.artifactsRevealInFolder")} · ${artifact.path}`}
          onClick={() => { void reveal(artifact); }}
        />
        <button type="button" className="chat-artifact-copy"
          title={t("chat.artifactsCopyPath")} aria-label={t("chat.artifactsCopyPath")}
          onClick={() => { void copyPath(artifact); }}>
          <IconCopy />
        </button>
      </div>)}
    </ChatFileGrid>}
  </div>;
}

export function QuotedMessageRefs({ message, quotes, jumpToQuoted }: {
  message: ChatMsg; quotes: string[]; jumpToQuoted?: (snippet: string) => void;
}) {
  const { t } = useTranslation();
  return keyedChatChildren(message, "quote", quotes).map(({ item: quote, key }) => {
    const preview = quote.length > 600 ? quote.slice(0, 600) + "…" : quote;
    const content = <>
      <IconQuote className="chat-quote-icon" />
      <span className="chat-quote-ref__text">{quote.length > 300 ? quote.slice(0, 300) + "…" : quote}</span>
    </>;
    return jumpToQuoted ? <button key={key} type="button" className="chat-quote-ref"
      title={`${preview}\n\n${t("chat.jumpToQuoted")}`} onClick={event => {
        const id = message.promptQuote?.id;
        if (!id) return jumpToQuoted(quote);
        // Identically worded prompts can repeat. Target this event in this view.
        event.currentTarget.closest("[data-chat-media-viewport]")
          ?.querySelector(`[data-excerpt-event="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      }}>{content}</button>
      : <span key={key} className="chat-quote-ref" title={preview}>{content}</span>;
  });
}


export function QuoteImages({ media = [] }: { media?: readonly MessageAttachment[] }) {
  const images = media.filter(item => item.kind === "image" && (item.preview || item.src));
  return images.length ? <span className="chat-quote-images">{images.map((item, index) =>
    <img key={index} className="chat-quote-image" src={item.preview ?? item.src} alt={item.name} />)}</span> : null;
}

export function Card({
  icon,
  name,
  status,
  body,
  summary,
  diff,
  diffText,
  isError,
  defaultOpen,
}: {
  icon: ReactNode;
  name: string;
  status?: string;
  body?: string;
  summary?: string | null;
  diff?: { path: string; oldText: string; newText: string };
  diffText?: string; // unified diff text (Hermes gateway inline_diff) — per-line ± tinting
  isError?: boolean;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!!defaultOpen);
  const [raw, setRaw] = useState(false); // false = product (summary), true = technical (raw body)
  const hasBody = !!body;
  const expandable = hasBody || !!diff || !!diffText;
  const showRaw = raw || !summary;
  return (
    <div className={`chat-card${open ? " is-open" : ""}${isError ? " is-error" : ""}`}>
      <button className="chat-card__head" onClick={() => expandable && setOpen((o) => !o)} disabled={!expandable}>
        <span className="chat-card__ico">{icon}</span>
        <span className="chat-card__name">{name}</span>
        {status && <span className="chat-card__status">{status}</span>}
        {expandable && <IconChevronRight className="chat-card__chevron" size={14} />}
      </button>
      {open && expandable && (
        <div className="chat-card__bodywrap">
          {diffText ? (
            <div className="chat-diff">
              <pre className="chat-diff__body">
                {diffText.split("\n").map((l, i) => (
                  <div
                    key={i}
                    className={
                      l.startsWith("+") && !l.startsWith("+++")
                        ? "chat-diff__add"
                        : l.startsWith("-") && !l.startsWith("---")
                          ? "chat-diff__del"
                          : l.startsWith("@@")
                            ? "chat-diff__hunk"
                            : "chat-diff__ctx"
                    }
                  >
                    {l || " "}
                  </div>
                ))}
              </pre>
            </div>
          ) : diff ? (
            <div className="chat-diff">
              {diff.path && <div className="chat-diff__path mono">{diff.path}</div>}
              <pre className="chat-diff__body">
                {diff.oldText
                  ? diff.oldText.split("\n").map((l, i) => (
                      <div key={`o${i}`} className="chat-diff__del">- {l}</div>
                    ))
                  : null}
                {diff.newText.split("\n").map((l, i) => (
                  <div key={`n${i}`} className="chat-diff__add">+ {l}</div>
                ))}
              </pre>
            </div>
          ) : (
            <>
              {summary && (
                <div className="chat-card__views">
                  <button type="button" className={!raw ? "is-on" : ""} onClick={() => setRaw(false)}>
                    {t("chat.toolSummary")}
                  </button>
                  <button type="button" className={raw ? "is-on" : ""} onClick={() => setRaw(true)}>
                    {t("chat.toolRaw")}
                  </button>
                </div>
              )}
              {showRaw ? (
                body && ANSI_PATTERN.test(body) ? (
                  <pre className="chat-card__body" dangerouslySetInnerHTML={{ __html: ansiToHtml(body) }} />
                ) : (
                  <pre className="chat-card__body">{body}</pre>
                )
              ) : (
                <div className="chat-card__summary">{summary}</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Collapsed rendering for system-injected user prompts (see isInjectedPrompt):
// one dim row with the first line; click to expand the full markdown.
export function InjectedRow({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const head = text.replace(/\s+/g, " ").trim();
  return (
    <>
      <button
        type="button"
        className={open ? "chat-sysline is-open" : "chat-sysline"}
        title={open ? t("chat.injectedCollapse") : t("chat.injectedExpand")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="chat-sysline__ico">⚙</span>
        <span className="chat-sysline__text">{head.length > 96 ? `${head.slice(0, 96)}…` : head}</span>
        {open ? <IconChevronDown className="chat-sysline__chev" size={12} /> : <IconChevronRight className="chat-sysline__chev" size={12} />}
      </button>
      {open && (
        <ChatMarkdown
          className="chat-bubble chat-md is-injected"
          text={text}
        />
      )}
    </>
  );
}

// header tools + composer icons (Figma 6377:264 — drawn to match, wired only where the feature exists)。
// 与沉浸模式共用的那批（Send/Clip/Search/Clock/Mic/Command/Stop/Pencil）在 ./chatIcons.tsx。
export function IconBulb() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.6.6 1 1.4 1 2.3h6c0-.9.4-1.7 1-2.3A6 6 0 0012 3z" />
    </svg>
  );
}
export function IconWrench() {
  // exact Figma vector (16×16)
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8.15698 5.26448C8.06057 5.36284 8.00657 5.49508 8.00657 5.63281C8.00657 5.77054 8.06057 5.90278 8.15698 6.00113L8.99887 6.84302C9.09722 6.93943 9.22946 6.99343 9.36719 6.99343C9.50492 6.99343 9.63716 6.93943 9.73552 6.84302L11.7192 4.85933C11.9838 5.44401 12.0639 6.09544 11.9489 6.72681C11.8338 7.35818 11.5291 7.93949 11.0753 8.39329C10.6215 8.84708 10.0402 9.1518 9.40884 9.26684C8.77747 9.38187 8.12604 9.30176 7.54135 9.03718L3.90546 12.6731C3.69613 12.8824 3.41223 13 3.11619 13C2.82016 13 2.53625 12.8824 2.32693 12.6731C2.1176 12.4637 2 12.1798 2 11.8838C2 11.5878 2.1176 11.3039 2.32693 11.0945L5.96282 7.45865C5.69824 6.87396 5.61813 6.22253 5.73316 5.59116C5.8482 4.9598 6.15292 4.37848 6.60671 3.92469C7.06051 3.47089 7.64182 3.16617 8.27319 3.05114C8.90456 2.9361 9.55599 3.01621 10.1407 3.28079L8.16224 5.25922L8.15698 5.26448Z" />
    </svg>
  );
}

export function IconImmersive() {
  // 沉浸模式入口：四角扩展（fullscreen/expand）。原先占位用 IconBulb，与「显示思考」开关撞图标。
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 4H6a2 2 0 0 0-2 2v3" />
      <path d="M15 4h3a2 2 0 0 1 2 2v3" />
      <path d="M9 20H6a2 2 0 0 1-2-2v-3" />
      <path d="M15 20h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}
export function IconFork() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="6" cy="5" r="2" />
      <circle cx="18" cy="7" r="2" />
      <circle cx="18" cy="18" r="2" />
      <path d="M8 5h2a4 4 0 014 4v5a4 4 0 004 4M14 10a4 4 0 014-3" />
    </svg>
  );
}

// Per-command icons for the slash palette. The keys mirror OpenClaw's icon names
// (slash-commands.ts COMMAND_ICON_OVERRIDES); unknown keys fall back to a terminal
// glyph. Reuse the shared actions and keep command-specific artwork here.
export function SlashIcon({ name }: { name: string }) {
  switch (name) {
    case "refresh": return <IconRefresh />;
    case "plus": return <IconPlus />;
    case "trash": return <IconTrash />;
    case "x": return <IconClose />;
    case "send": return <IconSend />;
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {slashIconBody(name)}
    </svg>
  );
}
export function slashIconBody(name: string) {
  switch (name) {
    case "stop":
      return <rect x="6" y="6" width="12" height="12" rx="2" />;
    case "loader":
      return <path d="M12 3v3M12 18v3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M3 12h3M18 12h3M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />;
    case "brain":
      return <path d="M12 5a3 3 0 00-5 2 3 3 0 00-1.5 5.5A3 3 0 008 18a3 3 0 004 1.5M12 5a3 3 0 015 2 3 3 0 011.5 5.5A3 3 0 0116 18a3 3 0 01-4 1.5M12 5v14" />;
    case "zap":
      return <path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" />;
    case "book":
      return <path d="M5 4h11a2 2 0 012 2v14H7a2 2 0 00-2 2zM18 18H7" />;
    case "barChart":
      return <path d="M5 20V10M12 20V4M19 20v-7" />;
    case "download":
      return <path d="M12 4v10M8 11l4 4 4-4M5 19h14" />;
    case "volume2":
      return <path d="M4 9v6h4l5 4V5L8 9zM16 8.5a4 4 0 010 7M19 6a8 8 0 010 12" />;
    case "folder":
      return <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />;
    case "monitor":
      return <path d="M4 5h16v11H4zM9 20h6M12 16v4" />;
    case "terminal":
    default:
      return <path d="M5 7l4 4-4 4M12 15h7" />;
  }
}


export function renderChatHtmlCards(parts: ReturnType<typeof keyThreadGroups>[number]["messages"][number]["parts"], policy: HtmlArtifactPolicy | undefined, backend: string, nestedBackdrop?: boolean) {
  if (!policy || policy === "source") return [];
  return parts.flatMap(({ key, htmlLayout, htmlAttachment }, pi) => {
    const props = { policy, partIndex: pi, backend, nestedBackdrop };
    if (htmlAttachment) return [<ChatHtmlAttachmentCard key={`${policy.scope}:${htmlAttachment.artifactId}:${key}`}
      {...props} attachment={htmlAttachment} cardKey={htmlAttachment.artifactId} />];
    return htmlLayout?.cards.map((card, index) => <ChatHtmlCard key={`${policy.scope}:${key}:html:${index}`}
      html={card.html} {...props} cardKey={`${key}:${index}`} />) || [];
  });
}

export function renderPageArtifactCards(parts: readonly { item: Part; key: string }[], previewScope: string, message: ChatMsg,
  excerptScope?: string | null, nestedBackdrop?: boolean) {
  return parts.flatMap(({ item, key }, index) => item.type === "page_artifact" && item.pageArtifact
    ? [<Suspense key={key} fallback={null}>
      <ChatPageArtifact part={item.pageArtifact} previewScope={previewScope} nestedBackdrop={nestedBackdrop}
        excerptSource={messageExcerptSource(excerptScope, message, item, index)} />
    </Suspense>]
    : []);
}

export interface ChatThreadViewProps {
  keyedThreadGroups: ReturnType<typeof keyThreadGroups>;
  t: TFn;
  nestedPageReader?: boolean;
  standaloneActivityFor(message: ChatMsg): ChatTurnActivity | undefined;
  footerActivityFor(group: Group, message: ChatMsg): ChatTurnActivity | undefined;
  openTimelineModal(activity: ChatTurnActivity): void;
  respondPrompt(entry: ChatPromptEntry, response: ChatPromptResponse): Promise<void>;
  liveTurn?: { group: Group; pending: ChatMsg; activity?: ChatTurnActivity };
  liveBubble?: { preview: ReactNode; onOpen?: () => void };
  runWait?: ChatRunWaitState;
  agentName?: string;
  groupRefs?: { current: Map<string, HTMLDivElement> };
  openMenu?: (event: ReactMouseEvent, group: Group, text?: string, attachment?: MessageAttachment) => void;
  setLightbox?: (value: ChatLightboxMedia) => void;
  revealAttachmentFile?: (file: ChatFile) => Promise<void>;
  activeBackend?: string;
  activeKey?: string | null;
  excerptScope?: string | null;
  activeLegacyHtmlPolicy?: Parameters<typeof ChatMarkdown>[0]["htmlArtifactPolicy"];
  sendCanvasWidgetPrompt?: (ownerSessionKey: string, text: string) => void;
  canPinActiveCanvas?: boolean;
  pinnedSessionBoardWidgets?: Set<string>;
  sessionBoardMutating?: boolean;
  pinCanvasWidget?: (spec: { name: string; docId: string }) => void;
  jumpToQuoted?: (snippet: string) => void;
  latestUserMessageKey?: string;
  latestAssistantMessageKeys?: Set<string>;
  latestReplyMessages?: ReadonlySet<ChatMsg>;
  imageContext?: { backendId: string; sessionKey: string };
  renderGroupContinuation?: (message: ChatMsg) => ReactNode;
  renderBackgroundTasks?: (message: ChatMsg) => ReactNode[];
  openTaskDetails?: (taskId: string) => void;
  sending?: boolean;
  retryErrorGroup?: (group: Group) => void;
  renderErrorRecovery?: (group: Group, message: ChatMsg) => ReactNode;
  compactContext?: () => void;
  copyText?: (text: string, media: MessageAttachment[]) => void;
  quoteGroup?: (group: Group, msgIndex?: number, partIndex?: number) => void;
  pinnedIds?: Set<string>;
  pinGroup?: (group: Group) => void;
  deleteGroup?: (group: Group) => void;
}

export const ChatThreadView = memo(function ChatThreadView({
  keyedThreadGroups, t, nestedPageReader, standaloneActivityFor, footerActivityFor, openTimelineModal, respondPrompt, liveTurn, liveBubble,
  runWait, agentName, groupRefs, openMenu, setLightbox, revealAttachmentFile,
  activeBackend = "shoggoth", activeKey, excerptScope = activeKey, activeLegacyHtmlPolicy,
  sendCanvasWidgetPrompt, canPinActiveCanvas, pinnedSessionBoardWidgets, sessionBoardMutating, pinCanvasWidget,
  jumpToQuoted, latestUserMessageKey, latestAssistantMessageKeys, latestReplyMessages, imageContext, renderGroupContinuation,
  renderBackgroundTasks, openTaskDetails, sending, retryErrorGroup, renderErrorRecovery, compactContext, copyText, quoteGroup, pinnedIds, pinGroup, deleteGroup,
}: ChatThreadViewProps) {
  const livePending = liveTurn?.pending;
  const pagePreviewScope = JSON.stringify([activeBackend, activeKey]);
  return keyedThreadGroups.map(({ item: g, key: groupRenderKey, messages: keyedMessages }) => {
    if (g.msgs.length === 1 && g.msgs[0].divider) {
      const d = g.msgs[0].divider;
      const when = d.sealedAt ? absTime(d.sealedAt) : "";
      return (
        <div key={groupRenderKey} className="chat-reset-divider">
          <span className="chat-reset-divider__label">
            {d.fromReset ? t("chat.archiveResetAt", { time: when }) : t("chat.archiveEarlierAt", { time: when })}
            {d.truncated ? ` · ${t("chat.archiveTruncated")}` : ""}
          </span>
        </div>
      );
    }
    // Backend timeline notice — a quiet divider line, same
    // shape as the archive divider. The backend's raw marker text (the
    // string the MODEL sees) stays on the hover title only.
    if (g.msgs.length === 1 && g.msgs[0].notice) {
      const n = g.msgs[0];
      return (
        <div key={groupRenderKey} className="chat-reset-divider">
          <span className="chat-reset-divider__label" data-notice={n.notice}
            title={savedTaskLabel(n.notice) ? undefined : n.parts.find((p) => p.text)?.text || undefined}>
            {t(savedTaskLabel(n.notice) ?? (n.notice === "runInterrupted" ? "chat.runInterruptedNotice"
              : n.notice === "processComplete" ? "chat.processCompleteNotice" : "chat.modelSwitchedNotice"))}
            {n.notice === "modelSwitch" && n.model ? ` · ${n.model}` : ""}
          </span>
        </div>
      );
    }
    const last = g.msgs[g.msgs.length - 1];
    const recovery = renderErrorRecovery?.(g, last);
    const reportTaskId = last.backgroundReport?.taskId;
    const cls = g.role === "user" ? "is-user" : g.role === "toolResult" ? "is-tool" : "is-assistant";
    // A saved pin can belong to any message after groups merge.
    const pinIds = g.msgs.map((m) => m.actionId).filter((id): id is string => !!id);
    const metadata = [...g.msgs].reverse().find(message => message.responseMetadata)?.responseMetadata;
    // Skip empty groups after folding their activity into a reply's footer.
    const isMsgVisible = (m: ChatMsg) =>
      m.pending ||
      (m.images?.length ?? 0) > 0 ||
      (m.files?.length ?? 0) > 0 ||
      m.parts.some((p) =>
        p.type === "canvas" || p.type === "page_artifact" || p.type === "html_attachment"
          ? true
          : p.type === "prompt"
          ? !!p.promptEntry
          : p.type === "toolCall" || p.type === "toolResult"
            ? true
            : p.type === "timeline"
              ? !!standaloneActivityFor(m)
              : !!p.text?.trim(),
      );
    if (!g.msgs.some(isMsgVisible)) return null;
    // Footer 时间 = 组内最后一条可见消息的时间（不是组首 g.ts）：footer 渲染在组尾，
    // 必须与用户看到的末条内容、以及列表/头部 badge 的 updatedAt 对齐。组首兜底仅在
    // 全组消息都无 ts 时生效。
    const footerTs = [...g.msgs].reverse().find((m) => isMsgVisible(m) && m.ts)?.ts ?? g.ts;
    const liveMessage = g.msgs.find((message) => message.pending);
    const liveActivity = liveMessage && liveMessage === liveTurn?.pending ? liveTurn.activity : undefined;
    const waitingForPrompt = liveMessage?.parts.some(part => part.type === "prompt" && part.promptEntry
      && chatPromptAttentionOf([part.promptEntry]));
    const footerMedia = last.pending ? [] : g.msgs.flatMap(messageMedia);
    const hasText = !last.pending && g.msgs.some(m => m.parts.some(p => p.text?.trim()));
    const quoteTarget = hasText ? lastQuoteableBubble(g) : undefined;
    const footerActivity = footerTs && hasText ? footerActivityFor(g, last) : undefined;
    const backgroundCards = g.msgs.flatMap(message => renderBackgroundTasks?.(message) ?? []);
    return (
      <div
        key={groupRenderKey}
        ref={(el) => {
          // 渲染 key 恒有 → 无 id 组（cron 投递等）也能被引用跳转锚定（R155）。
          // 同时注册各条消息的操作 ID，让已有置顶在组归并后仍能定位。
          if (!groupRefs) return;
          if (el) {
            groupRefs.current.set(groupRenderKey, el);
            pinIds.forEach((id) => groupRefs.current.set(id, el));
          } else {
            groupRefs.current.delete(groupRenderKey);
            pinIds.forEach((id) => groupRefs.current.delete(id));
          }
        }}
        onContextMenu={(e) => openMenu?.(e, g)}
      >
        <div className={`chat-group ${cls}`}>
          <div className="chat-group__stack">
            {/* display:contents 包装不产生盒子（stack 的 flex/gap 不受影响），
                只为右键菜单提供 data-mi 落点定位（R154 按气泡引用） */}
            {keyedMessages.map(({ item: m, key: messageRenderKey, images: keyedImages, files: keyedFiles, parts: keyedParts, publishedFileParts, anchor, trackingPart }, mi) => (
              <div key={messageRenderKey} data-mi={mi} data-message-key={messageRenderKey} data-chat-message-id={m.actionId}
                data-agent-greeting={m.agentGreeting ? (keyedThreadGroups.length === 1 && g.msgs.length === 1 ? "opening" : "history") : undefined}
                data-chat-reply-message={latestReplyMessages?.has(m) || undefined} style={{ display: "contents" }}>
                {m.images?.length ? (
                  <div className="chat-att-row">
                    {keyedImages.map(({ item: src, key: imageRenderKey }, imageIndex) => (
                      <img
                        key={imageRenderKey}
                        className="chat-att-thumb"
                        data-chat-image
                        src={src}
                        alt=""
                        onContextMenu={e => openMenu?.(e, g, undefined, messageImage(m, src, imageIndex))}
                        onClick={event => setLightbox?.({ src, kind: "image", trigger: event.currentTarget })}
                      />
                    ))}
                  </div>
                ) : null}
                {m.files?.length ? (
                  <div className="chat-att-row">
                    {keyedFiles.map(({ item: f, key: fileRenderKey }) =>
                      // 视频（带 src）= 可播放的预览窗，点击进 lightbox；
                      // 其余（含大到没缓存 src 的视频）= 文件 chip。
                      f.kind === "video" && f.src ? (
                        <span
                          key={fileRenderKey}
                          className="chat-att-videowrap"
                          title={attachmentChipTitle(f)}
                          onContextMenu={e => openMenu?.(e, g, undefined, messageFile(m, f))}
                          onClick={() => setLightbox?.({ src: f.src as string, kind: "video" })}
                        >
                          <video
                            className="chat-att-thumb chat-att-video"
                            src={f.src}
                            preload="metadata"
                            muted
                            playsInline
                          />
                          <span className="chat-att-play">▶</span>
                        </span>
                      ) : (
                        <ChatFileButton key={fileRenderKey} name={f.name}
                          title={`${t("chat.artifactsRevealInFolder")} · ${attachmentChipTitle(f)}`}
                          onContextMenu={e => openMenu?.(e, g, undefined, messageFile(m, f))}
                          onClick={() => void revealAttachmentFile?.(f)} />
                      ),
                    )}
                  </div>
                ) : null}
                {m.role === "user" && m.connectorSelection?.length ? (
                  <div className="chat-plugin-selection-badge" title={t("chat.connectorChosenHint")}>
                    {t("chat.connectorChosen")} · {m.connectorSelectionSnapshot?.length
                      ? m.connectorSelectionSnapshot.map(item => `${item.service} · ${item.label}`).join("、")
                      : m.connectorSelection.length}
                  </div>
                ) : null}
                {m.role === "user" && m.legacyPluginSelection?.length ? (
                  <div className="chat-plugin-selection-badge" title={t("chat.legacyPluginChosenHint")}>
                    {t("chat.legacyPluginChosen")}
                  </div>
                ) : null}
                {m === liveMessage && runWait
                  && runWait.kind === "retrying" && (
                  <div className="chat-bubble is-error" data-testid="chat-retry-status">
                    <ChatRunWait state={runWait} />
                  </div>
                )}
                {keyedParts.map(({ item: p, key: k, annotations, replyNotes, htmlLayout }, pi) => {
                // Agent names are literal text, even if they look like Markdown.
                if (m.agentGreeting) return <div key={k} className="chat-bubble" data-qp={pi} data-selectable-text
                  {...excerptAttributes(messageExcerptSource(excerptScope, m, p, pi))}>{p.text}</div>;
                const visibleText = htmlLayout?.prose ?? p.text;
                if (htmlLayout && !visibleText && !m.watchDetails) return null;
                if (p.type === "timeline") {
                  const preview = pi === m.parts.findIndex(part => part.type === "timeline")
                    ? renderActivityBubble(standaloneActivityFor(m), openTimelineModal) : null;
                  return preview ? <div key={k} className="chat-bubble is-activity-loading">{preview}</div> : null;
                }
                if (p.type === "page_artifact" || p.type === "html_attachment") return null;
                if (p.type === "canvas") {
                  if (!sendCanvasWidgetPrompt) return null;
                  return (
                    <ChatWidget
                      key={`${activeKey ?? ""}:${k}`}
                      part={p.preview ? p as ChatCanvasWidgetPart : null}
                      backendId={activeBackend}
                      sessionKey={activeKey ?? ""}
                      onSendPrompt={sendCanvasWidgetPrompt}
                      canPin={canPinActiveCanvas}
                      pinned={p.preview?.boardWidgetName
                        ? pinnedSessionBoardWidgets?.has(p.preview.boardWidgetName)
                        : false}
                      pinning={sessionBoardMutating}
                      onPinCanvas={pinCanvasWidget}
                    />
                  );
                }
                // Live thought/tool activity stays in the timeline; plans use the composer dock.
                if (m === liveMessage && liveActivity && (p.type === "thinking" || p.type === "toolCall" || p.type === "toolResult")) return null;
                if (p.type === "prompt") {
                  if (!p.promptEntry) return null;
                  const entry = p.promptEntry;
                  return <ChatPromptCard key={k} entry={entry} onRespond={respondPrompt} agentName={agentName}
                    draftKey={"version" in entry && entry.kind === "user_input"
                      ? JSON.stringify([activeBackend, activeKey, entry.runId, entry.requestId]) : undefined} />;
                }
                if (p.type === "thinking") {
                  if (!p.text?.trim()) return null;
                  return (
                    <div key={k} className="chat-thinking">
                      <span className="chat-thinking__ico"><IconBulb /></span>
                      <ChatMarkdown
                        className="chat-thinking__body chat-md"
                        text={formatReasoningMarkdown(p.text)}
                      />
                    </div>
                  );
                }
                if (p.type === "toolCall") {
                  const title = toolActivityTitle(p.toolName, p.toolArgs, t);
                  // …and make the card expandable to reveal the raw input args
                  // (OpenClaw's "TOOL INPUT" panel), like the output cards.
                  const argsBody =
                    p.toolArgs && typeof p.toolArgs === "object" && Object.keys(p.toolArgs).length
                      ? JSON.stringify(p.toolArgs, null, 2)
                      : undefined;
                  return (
                    <Card
                      key={k}
                      icon={<IconWrench />}
                      name={title}
                      body={argsBody}
                      diff={p.diff}
                      diffText={p.diffText}
                    />
                  );
                }
                if (p.type === "toolResult") {
                  // Per-part error flag (set by normalize/live), NOT the message's —
                  // a failed tool renders the red "Tool error <name>" card, matching
                  // OpenClaw; a success renders "Tool output <name>".
                  const err = toolResultFailed(p.text, p.isError ?? (m.isError ? true : undefined));
                  const action = toolActivityTitle(p.toolName, p.toolArgs, t);
                  const name = err
                    ? p.toolName
                      ? t("chat.toolErrorNamed", { tool: action })
                      : t("chat.toolError")
                    : p.toolName
                      ? t("chat.toolOutputNamed", { tool: action })
                      : t("chat.toolOutput");
                  return (
                    <Card
                      key={k}
                      icon={<IconWrench />}
                      name={name}
                      status={err ? t("common.error") : p.durationS != null ? `${p.durationS >= 10 ? Math.round(p.durationS) : p.durationS.toFixed(1)}s` : undefined}
                      body={p.text}
                      summary={formatToolResultSummary(p.text)}
                      diff={p.diff}
                      diffText={p.diffText}
                      isError={err}
                    />
                  );
                }
                // local (client-generated) slash-command result → neutral markdown info bubble
                if (m.local) {
                  if (!p.text?.trim()) return null;
                  return (
                    <ChatMarkdown
                      key={k}
                      className="chat-bubble chat-md is-local"
                      data-qp={pi}
                      text={p.text}
                    />
                  );
                }
                // text part: settled text renders as markdown; while streaming we now
                // also render markdown (so code blocks/lists/bold take shape live), with
                // the cursor trailing the rendered HTML.
                if (m.pending) {
                  const isLoading = !p.text?.trim() && isPendingTailPart(m.parts, pi);
                  if (!p.text?.trim() && (!isLoading || waitingForPrompt || (m === livePending && liveBubble))) return null;
                  return (
                    <div key={k} className="chat-bubble is-streaming" data-qp={pi}>
                      {visibleText?.trim() ? (
                        <ChatMarkdown
                          className="chat-md"
                          excerptSource={messageExcerptSource(excerptScope, m, p, pi)} text={visibleText} replyNotes={replyNotes}
                          htmlArtifactPolicy={m.role === "assistant" ? activeLegacyHtmlPolicy : "source"}
                          streamingCursor={!waitingForPrompt && isPendingTailPart(m.parts, pi)}
                        />
                      ) : null}
                      {isLoading && <FusionLoader size="sm" ariaLabel={t("chat.liveStatus.running")} />}
                    </div>
                  );
                }
                if (p.segmentId?.endsWith(":terminal-error") && p.text?.startsWith("⚠ ")) {
                  const rawErr = p.text.slice(2);
                  const translatedErr = translateGatewayError(rawErr, t);
                  return (
                    <div key={k} className="chat-bubble is-error" data-qp={pi} data-selectable-text
                      title={rawErr !== translatedErr ? rawErr : undefined}>
                      {`⚠ ${translatedErr}`}
                    </div>
                  );
                }
                if (m.role === "system" || m.stopReason === "error" || m.isError) {
                  const error = chatErrorPresentation(m, p.text ?? "", t);
                  const guided = pi === m.parts.length - 1 && (m === last ? recovery : renderErrorRecovery?.(g, m));
                  return (
                    <div key={k} className="chat-bubble is-error" data-qp={pi} data-selectable-text title={error.original}>
                      {guided || error.text}
                      {pi === m.parts.length - 1 && (m.repeat ?? 1) > 1 ? (
                        <span
                          className="chat-bubble__repeat"
                          title={t("chat.repeatedErrors", { count: m.repeat })}
                        >
                          ×{m.repeat}
                        </span>
                      ) : null}
                    </div>
                  );
                }
                if (m.watchDetails && p === m.parts.find(part => part.type === "text")) {
                  const intro = m.watchDetails.quotedBody?.intro ?? visibleText;
                  return <div key={k} className="chat-bubble" data-watch-bubble="" data-qp={pi}>
                    {intro && <ChatMarkdown className="chat-md" text={intro} replyNotes={replyNotes}
                      excerptSource={messageExcerptSource(excerptScope, m, p, pi)} />}
                    <FollowUpNotice details={m.watchDetails} noticeId={m.proactiveNoticeId} />
                  </div>;
                }
                if (!p.text?.trim()) return null;
                // System-injected automation prompt (cron/heartbeat envelope) →
                // compact expandable row instead of a giant user bubble (黄墙).
                if (m.role === "user" && isInjectedPrompt(m)) {
                  return <InjectedRow key={k} text={p.text} />;
                }
                // A sent user message that carries a quote → collapse each leading
                // blockquote to one clickable line (jump to the quoted message) and
                // render the body normally, instead of a full markdown blockquote.
                const userBody = annotations?.body ?? p.text;
                const qr = m.promptQuote ? { quotes: [m.promptQuote.text], body: userBody }
                  : m.role === "user" ? parseQuoteFromText(userBody) : null;
                if (qr || annotations) {
                  const body = qr?.body ?? userBody;
                  return (
                    <Fragment key={k}>
                      {qr && <QuotedMessageRefs message={m} quotes={qr.quotes} jumpToQuoted={jumpToQuoted} />}
                      {(body.trim() || annotations) ? (
                        <ChatMarkdown
                          className={`chat-bubble chat-md${messageRenderKey === latestUserMessageKey ? " is-latest-send" : ""}`}
                          data-qp={pi}
                          excerptSource={messageExcerptSource(excerptScope, m, p, pi)} text={body} sentNotes={annotations?.notes}
                        />
                      ) : null}
                    </Fragment>
                  );
                }
                // Agent replies may carry OpenClaw `MEDIA:<path/url>` directive
                // lines (its way of attaching images); the gateway returns them as
                // raw text, so pull them out and render the images ourselves (local
                // paths via /__media, URLs directly). See lib/agentMedia.ts.
                const media =
                  m.role === "assistant"
                    ? extractAgentMedia(visibleText ?? "", imageContext)
                    : { text: p.text, srcs: [] as string[] };
                const bubbleClass = `chat-bubble${messageRenderKey === latestUserMessageKey ? " is-latest-send" : ""}${latestAssistantMessageKeys?.has(messageRenderKey) ? " is-latest-reply" : ""}${m.keepLiveLayout ? " is-streamed-reply" : ""}`;
                const renderReply = (cards: ReactNode) => {
                  const text = media.text.trim() ? (
                    <ChatMarkdown
                      className={cards ? "chat-md" : `${bubbleClass} chat-md`}
                      data-qp={pi}
                      excerptSource={messageExcerptSource(excerptScope, m, p, pi)} text={media.text} replyNotes={replyNotes}
                      inspirationSources={p.inspirationCitations}
                      htmlArtifactPolicy={m.role === "assistant" ? activeLegacyHtmlPolicy : "source"}
                    />
                  ) : null;
                  return cards ? <div className={bubbleClass} data-watch-bubble="" data-qp={pi}>{text}{cards}</div> : text;
                };
                return (
                  <Fragment key={k}>
                    {media.srcs.length ? (
                      <div className="chat-att-row">
                        {keyedChatChildren(m, "media", media.srcs).map(({ item: src, key: mediaRenderKey }) => (
                          <img
                        key={mediaRenderKey}
                        className="chat-att-thumb"
                        data-chat-image
                        src={src}
                        alt=""
                        onClick={event => setLightbox?.({ src, kind: "image", trigger: event.currentTarget })}
                      />
                        ))}
                      </div>
                    ) : null}
                    {anchor && p === trackingPart ? <TrackingCards anchor={anchor}>{renderReply}</TrackingCards> : renderReply(null)}
                  </Fragment>
                );
                })}
                {renderChatHtmlCards(keyedParts, activeLegacyHtmlPolicy, activeBackend, nestedPageReader)}
                {setLightbox && (publishedFileParts.length > 0 || !!m.watchDetails?.files?.length) && (
                  <ChatPublishedMedia markdownParts={publishedFileParts} attachments={m.watchDetails?.files} onOpen={setLightbox} />
                )}
                {anchor && !trackingPart && <TrackingCards anchor={anchor}>
                  {cards => cards && <div className="chat-bubble" data-watch-bubble="">{cards}</div>}
                </TrackingCards>}
                {renderGroupContinuation?.(m)}
              </div>
            ))}
            {g === liveTurn?.group && liveBubble && <ChatLiveActivityBubble className="chat-bubble" {...liveBubble} />}
            {/* The publication event can precede the final answer in the transcript. */}
            {keyedMessages.map(({ item, key, parts }, mi) => {
              const cards = renderPageArtifactCards(parts, pagePreviewScope, item, excerptScope, nestedPageReader);
              return cards.length ? <div key={key} data-mi={mi} style={{ display: "contents" }}>{cards}</div> : null;
            })}
          </div>
          {g.role !== "toolResult" && (
          <div className="chat-group__footer">
            {footerTs ? (
              <>
                <span className="dot">·</span>
                <span>{absTime(footerTs)}</span>
              </>
            ) : null}
            <ChatResponseMetadata metadata={metadata} fallbackModel={last.model} />
            {!recovery && !last.pending && last.automation !== "cron" && !last.errorCode?.startsWith("PRODUCT_COMPACTION_") && isErrorTurn(last) && retryErrorGroup && (
              <button
                type="button"
                className="chat-copybtn chat-retrybtn"
                title={t("chat.retry")}
                disabled={sending}
                onClick={() => retryErrorGroup(g)}
              >
                <IconRefresh />
              </button>
            )}
            {!recovery && !last.pending && isErrorTurn(last) && offersCompactContext(last) && compactContext && (
              <button type="button" className="chat-compactbtn" disabled={sending} onClick={compactContext}>
                {t("chat.compactContext")}
              </button>
            )}
            {(!last.proactiveNoticeId && !last.backgroundReport && footerActivity && !footerActivity.live) && (
              <button type="button" className="chat-copybtn" data-chat-footer-icon="" aria-haspopup="dialog"
                aria-label={t("turnLab.processOpen")} title={t("turnLab.processOpen")}
                onClick={() => footerActivity && openTimelineModal(footerActivity)}>
                <IconTrajectory />
              </button>
            )}
            {reportTaskId && openTaskDetails && <ChatTaskDetailsButton className="chat-copybtn" onOpen={() => openTaskDetails(reportTaskId)} />}
            {copyText && (hasText || footerMedia.length > 0) && (
              <button
                type="button"
                className="chat-copybtn"
                data-chat-footer-icon=""
                title={t(footerMedia.length ? "chat.copy" : "chat.copyAsMarkdown")}
                onClick={() => copyText(groupCopyText(g, t), footerMedia)}
              >
                <IconCopy />
              </button>
            )}
            {quoteGroup && (quoteTarget || footerMedia.length > 0) && (
              <button type="button" className="chat-copybtn" data-chat-footer-icon=""
                aria-label={t("chat.quote")} title={t("chat.quote")} onClick={() => quoteGroup(g, quoteTarget?.[0], quoteTarget?.[1])}>
                <IconQuote />
              </button>
            )}
            {(MESSAGE_PINNING_ENABLED || MESSAGE_DELETION_ENABLED) && !last.pending && pinIds.length > 0 && (
              <>
                {MESSAGE_PINNING_ENABLED && pinGroup && <button
                  type="button"
                  className={g.msgs.some((m) => m.actionId && pinnedIds?.has(m.actionId)) ? "chat-copybtn is-pinned" : "chat-copybtn"}
                  title={g.msgs.some((m) => m.actionId && pinnedIds?.has(m.actionId)) ? t("chat.unpin") : t("chat.pin")}
                  onClick={() => pinGroup(g)}
                >
                  <IconPin />
                </button>}
                {MESSAGE_DELETION_ENABLED && deleteGroup && <button type="button" className="chat-copybtn" title={t("chat.deleteLocal")} onClick={() => deleteGroup(g)}>
                  <IconTrash />
                </button>}
              </>
            )}
          </div>
          )}
          {backgroundCards.length > 0 && <div className="chat-group__stack chat-background-cards" data-chat-background-cards>{backgroundCards}</div>}
        </div>
      </div>
    );
  });
});

export function ChatProcessDialog({ open, steps, status, timing, notice, pluginConversation, nestedBackdrop, onClose }: {
  open: boolean;
  steps: TurnStep[];
  status: TurnTimelineState["status"];
  timing?: TurnTiming;
  notice?: ReactNode;
  pluginConversation?: Parameters<typeof TurnTimeline>[0]["pluginConversation"];
  nestedBackdrop?: boolean;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const stats = open ? getTurnProcessStats(steps) : null;
  return <Modal open={open} title={t("turnLab.processLabel")} variant="activity" width={640} nestedBackdrop={nestedBackdrop} onClose={onClose}
    subtitle={stats && <TurnProcessSummary stats={stats} timing={timing} live={status === "running"} />}>
    {notice || (open && <TurnTimeline steps={steps} status={status} showDurations={stats?.showDurations}
      autoFollow={status === "running"} detail pluginConversation={pluginConversation} />)}
  </Modal>;
}

export type ChatThreadRun = {
  id?: string;
  active: boolean | null;
  timeline: TurnTimelineState;
  text: string;
  nativeReply?: ChatMsg;
  finalReply?: boolean;
  recent: ChatMsg[];
  wait?: ChatRunWaitState;
  plan?: PlanEntry[];
};

export const emptyChatThreadRun = (id?: string): ChatThreadRun => ({
  id, active: null, timeline: createTimeline(), text: "", recent: [],
});

export function updateChatThreadRun(previous: ChatThreadRun, { event, payload }: BackgroundChatEvent) {
  const message = payload.message as { content?: unknown; shoggoth?: { runId?: unknown; nativeUiVersion?: unknown } } | undefined;
  const id = typeof payload.nativeRunId === "string" ? payload.nativeRunId
    : typeof message?.shoggoth?.runId === "string" ? message.shoggoth.runId : previous.id;
  const state = id !== previous.id ? emptyChatThreadRun(id) : previous;
  let live = { ...state };
  const kind = typeof payload.state === "string" ? payload.state : "";
  const nativeReply = ["delta", "final", "aborted"].includes(kind) && message?.shoggoth?.nativeUiVersion === 1
    && Array.isArray(message.content) && message.content.some(part => normalizeNativePagePart(part))
    ? normalize(message) : undefined;
  const text = nativeReply
    ? nativeReply.parts.filter(part => part.type === "text" && !part.activity).map(part => part.text ?? "").join("")
    : contentToText(message?.content) || contentToText(message);
  let step: TurnEvent | undefined;
  if (event === "session.tool") {
    const tool = payload.data as { toolCallId?: string; id?: string; name?: string; phase?: string; args?: unknown; result?: unknown;
      partialResult?: unknown; isError?: boolean; durationS?: number; diff?: ToolEntry["diff"]; diffText?: string; pluginAppCallId?: unknown } | undefined;
    const toolCallId = tool?.toolCallId || tool?.id;
    if (!tool || !toolCallId) return state;
    step = { ...tool, kind: "tool", toolCallId, phase: tool.phase === "result" ? "result" : tool.phase === "update" ? "update" : "start",
      pluginAppCallId: validPluginAppCallId(tool.pluginAppCallId) };
    live.active = true;
  } else if (kind === "status") {
    const status = String(payload.statusKind ?? "");
    if (status === "idle") live.active = false;
    else if (["queued", "starting", "running", "waiting_approval", "waiting_input", "retrying"].includes(status)) live.active = true;
    step = { kind: "status", status: { kind: status } };
  } else if (kind === "thinking" && typeof payload.thinking === "string") {
    live.active = true;
    step = { kind: "thinking", text: payload.thinking };
  } else if (kind === "plan" && Array.isArray(payload.plan)) {
    const entries = planEntriesFromBlock({ planEntries: payload.plan });
    live.active = true;
    live.plan = entries;
    step = { kind: "plan", entries };
  } else if (kind === "delta") {
    live.active = true;
    live.finalReply = payload.replyPhase === "final_answer" ? true : payload.replyPhase === "commentary" ? false : live.finalReply;
    live.nativeReply = nativeReply;
    live.text = nativeReply ? text : mergeLiveText(live.text, text);
    for (const part of nativeReply?.parts ?? []) {
      if (part.type === "text" && part.activity && part.segmentId && part.text) {
        live.timeline = reduceTimeline(live.timeline, { kind: "progress", text: part.text, activityId: part.segmentId }, Date.now());
      }
    }
    step = { kind: "delta", text };
  } else if (kind === "interim" && message) {
    const canonical = normalize(message);
    const progress = canonical.parts.find(part => part.type === "text" && part.activity);
    live.active = true;
    live.text = "";
    live.nativeReply = undefined;
    live.finalReply = undefined;
    // This buffer belongs to one run. Replayed segments share an ID, but
    // distinct progress messages can have identical wording.
    const replay = state.recent.some(item => item.nativeRunId === id && (progress?.segmentId
      ? item.parts.some(part => part.activity && part.segmentId === progress.segmentId)
      : msgText(item) === text));
    if (!replay) {
      live.recent = [...state.recent, { ...canonical, nativeRunId: canonical.nativeRunId ?? id, interimReply: true }];
    }
    step = { kind: "interim", text, activity: progress?.activity, activityId: progress?.segmentId };
  } else if (kind === "final" || kind === "aborted" || kind === "error") {
    live.active = false;
    const finalText = text || (kind === "error" && typeof payload.errorMessage === "string" ? payload.errorMessage : "");
    if (nativeReply || finalText) live.recent = [...state.recent, {
      ...(nativeReply ?? normalize(message ?? { role: kind === "error" ? "system" : "assistant", content: finalText, timestamp: Date.now() })),
      nativeRunId: id,
      ...(kind === "error" && typeof payload.errorCode === "string" ? { errorCode: payload.errorCode } : {}),
    }];
    live.text = "";
    live.nativeReply = undefined;
    step = kind === "error" ? { kind: "error", message: finalText }
      : kind === "aborted" ? { kind: "aborted" } : { kind: "final", text: finalText };
  } else if (kind === "prompt") {
    live.active = true;
    const prompt = payload.prompt as Extract<TurnEvent, { kind: "prompt" }>["prompt"] | undefined;
    if (typeof prompt?.kind === "string") step = { kind: "prompt", prompt };
  } else if (kind === "promptExpire" && typeof payload.requestId === "string") {
    step = { kind: "promptExpire", requestId: payload.requestId };
  }
  if (step) live.timeline = reduceTimeline(live.timeline, step, Date.now());
  const hasOutput = !!live.text || !!live.nativeReply || live.timeline.steps.length > 0;
  live.wait = updateChatRunWait(live.wait, { ...payload, state: kind }, hasOutput);
  return live;
}

// Both the task dialog and companion show a scoped stream without selecting it in the main Chat.
export function projectThreadRun(normalized: ChatMsg[], run: ChatThreadRun, timing?: TurnTiming, turnKey?: string) {
  const groups = groupMessages(normalized);
  const tail = groups.at(-1);
  const pendingGroup = tail?.msgs.some(message => message.pending) ? tail : undefined;
  const livePending = pendingGroup?.msgs.find(message => message.pending);
  const owners = new Map<ReturnType<typeof activityOwnerOf>, ChatTurnActivity>();
  const footerGroups = new Map<ReturnType<typeof activityOwnerOf>, Group>();
  for (const group of groups) for (const message of group.msgs) {
    const owner = activityOwnerOf(message);
    const part = message.parts.find(part => part.type === "timeline" && part.steps?.length);
    if (part?.steps) owners.set(owner, { steps: visibleTimelineSteps(part.steps), runId: message.nativeRunId, timing: part.turnTiming,
      live: part.liveTimeline });
    if (!message.pending && group.role !== "user" && message.parts.some(part => part.type === "text" && !part.activity && part.text?.trim()))
      footerGroups.set(owner, group);
  }
  const runId = livePending?.nativeRunId;
  const maintenanceWait = run.wait?.kind === "queued" || run.wait?.stage === "compacting" || run.wait?.stage === "reconnecting"
    ? chatRunWaitActivity(run.wait) : undefined;
  const activity = livePending && !livePending.finalReplyStreaming ? {
    steps: withStartupWait(owners.get(activityOwnerOf(livePending))?.steps
      ?? visibleTimelineSteps(run.timeline.steps), maintenanceWait), runId, live: true, timing,
  } : undefined;
  const keyed = keyedChatGroups(groups).map(group => turnKey && group.item === pendingGroup
    ? { ...group, key: `group:live-activity:${turnKey}` } : group);
  const activeOwner = livePending && activityOwnerOf(livePending);
  const activityFor = (message: ChatMsg, group?: Group) => {
    const owner = activityOwnerOf(message);
    return owner !== activeOwner && footerGroups.get(owner) === group ? owners.get(owner) : undefined;
  };
  return {
    keyed: keyThreadGroups(keyed), activity,
    liveTurn: pendingGroup && livePending ? { group: pendingGroup, pending: livePending, activity } : undefined,
    standaloneActivityFor: (message: ChatMsg) => activityFor(message),
    footerActivityFor: (group: Group, message: ChatMsg) => activityFor(message, group),
    resolveActivity(process: ChatTurnActivity | null) {
      if (!process?.live) return process;
      if (activity && activity.runId === process.runId) return activity;
      return [...owners.values()].find(item => item.runId === process.runId) ?? process;
    },
  };
}

export function liveActivityBubble(livePending: ChatMsg | undefined, activeTurnActivity: ChatTurnActivity | undefined,
  openTimelineModal: (activity: ChatTurnActivity) => void) {
  const livePreview = renderActivityBubble(activeTurnActivity, openTimelineModal);
  const liveTail = livePending?.parts.filter((part) => part.type !== "prompt").at(-1);
  const liveLoading = !livePending?.finalReplyStreaming && liveTail?.type === "text" && !liveTail.text?.trim()
    && !livePending?.parts.some(part => part.type === "prompt" && part.promptEntry && chatPromptAttentionOf([part.promptEntry]));
  return livePreview || liveLoading ? {
    preview: livePreview,
    onOpen: livePreview && activeTurnActivity ? () => openTimelineModal(activeTurnActivity) : undefined,
  } : undefined;
}

export function useChatMarkdownImages(setLightbox: (value: ChatLightboxMedia) => void) {
  useEffect(() => {
    const onMarkdownImageClick = (event: MouseEvent) => {
      const image = (event.target as HTMLElement)?.closest?.("img.markdown-inline-image") as HTMLImageElement | null;
      if (image) {
        event.preventDefault();
        if (image.complete && image.naturalWidth > 0) setLightbox({ src: image.src, kind: "image", trigger: image });
        return;
      }
    };
    document.addEventListener("click", onMarkdownImageClick);
    return () => document.removeEventListener("click", onMarkdownImageClick);
  }, [setLightbox]);
}

/** This view uses the same chat renderer and turn projection without changing the foreground selection. */
export function BackgroundTaskConversation({ sessionKey, taskId, detail, briefId, excerptScope, setBrief, refreshKey, scrollRef, agentName,
  respond, quote, connect = connectBackgroundChat }: BackgroundTaskConversationProps) {
  const { t } = useTranslation();
  const popupContainer = useContext(ChatPopupContainerContext);
  const [copyNotice, setCopyNotice] = useState<ChatToastNotice | null>(null);
  const copyRequest = useRef(0);
  const [history, setHistory] = useState<unknown[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [run, setRun] = useState(() => emptyChatThreadRun());
  const [process, setProcess] = useState<ChatTurnActivity | null>(null);
  const [lightbox, setLightbox] = useState<ChatLightboxMedia | null>(null);
  const [menu, setMenu] = useState<ChatMessageMenuTarget | null>(null);
  const [planExpanded, setPlanExpanded] = useState(false);
  const [dismissedPlan, setDismissedPlan] = useState<string | null>(null);
  const connectionRef = useRef<BackgroundChatConnection | null>(null);
  const ready = useRef(false);
  const scrollFollow = useRef(true);
  const positioned = useRef(false);
  const preserveTop = useRef<number | null>(null);
  const scope = `${sessionKey}:${taskId}`;
  const pager = useMemo(() => createChatHistoryPager<unknown>({
    request: async (_key, cursor) => {
      const connection = connectionRef.current;
      if (!connection) throw new Error("Background chat disconnected");
      const page = await connection.history(cursor);
      if (cursor === null && connectionRef.current === connection && page.brief !== undefined) setBrief(page.brief);
      return page;
    },
    window: chatHistoryWindow,
    id: rawHistoryId,
  }), [setBrief]);

  const load = useCallback(async (older = false) => {
    const connection = connectionRef.current;
    if (!connection || !ready.current) return;
    if (older) setEarlier(true);
    try {
      const rows = await (older ? pager.earlier(scope) : pager.refresh(scope));
      if (connectionRef.current !== connection) { pager.release(rows); return; }
      if (older && scrollRef.current) preserveTop.current = scrollRef.current.scrollHeight;
      if (pager.commit(rows)) {
        setHistory(rows);
        setHistoryError(false);
      }
    } catch {
      if (connectionRef.current === connection) setHistoryError(true);
    } finally {
      if (older && connectionRef.current === connection) setEarlier(false);
    }
  }, [pager, scope, scrollRef]);

  useEffect(() => {
    pager.reset(scope);
    const connection = connect({ sessionKey, taskId }, {
      ready: () => { ready.current = true; setRun(emptyChatThreadRun()); void load(); },
      event: frame => {
        setRun(previous => updateChatThreadRun(previous, frame));
        if (frame.event === "chat" && ["final", "aborted", "error"].includes(String(frame.payload.state))) void load();
      },
      disconnected: () => { ready.current = false; setHistoryError(true); },
    });
    connectionRef.current = connection;
    return () => { ready.current = false; connectionRef.current = null; connection.close(); pager.reset(""); };
  }, [connect, load, pager, scope, sessionKey, taskId]);
  useEffect(() => { void load(); }, [refreshKey, load]);

  const interaction = detail.interaction?.payload;
  const isSideChat = Boolean(detail.task.selection);
  const openingSelection = detail.selectedText;
  const fallbackMessages = history === null ? detail.messages : undefined;
  const prompt = useMemo(() => interaction ? { ...interaction, id: interaction.requestId } : null, [interaction]);
  const messages = useMemo(() => {
    const raw = history ?? fallbackMessages?.map(item => ({
      id: item.id, role: item.role, timestamp: item.at,
      content: [{ type: "text", text: item.text, activity: item.activity, segmentId: item.id }],
      shoggoth: { nativeUiVersion: 1, runId: item.runId, sourceEventId: item.id },
    })) ?? [];
    const saved = groupNativeUiHistory(raw).map(normalize);
    const textKey = (item: ChatMsg, text: string) => `${item.nativeRunId ?? ""}:\0${text.trim()}`;
    const savedText = new Set<string>();
    const savedSourceIds = new Set<string>();
    const savedProgressIds = new Set<string>();
    const terminalKey = (item: ChatMsg) => item.nativeRunId && item.errorCode
      ? `${item.nativeRunId}\0${item.errorCode}` : undefined;
    const seenErrors = new Set<string>();
    for (const item of saved) {
      if (item.role === "user") continue;
      savedText.add(textKey(item, msgText(item)));
      const error = terminalKey(item);
      if (item.role === "system" && error) seenErrors.add(error);
      if (item.role !== "assistant") continue;
      for (const part of item.parts) {
        if (part.type === "text") savedText.add(textKey(item, part.text ?? ""));
        if (part.sourceEventId) savedSourceIds.add(part.sourceEventId);
        if (history && item.nativeRunId === run.id && part.activity && part.segmentId) savedProgressIds.add(part.segmentId);
      }
    }
    const nativeReplyParts = (item: ChatMsg) => item.parts.filter(part => {
      // The shared turn projection coalesces Page revisions. Leave the live
      // card as the last occurrence until the canonical history takes over.
      if (part.pageArtifact) return true;
      if (part.segmentId === `${item.nativeDisplayId}:terminal-error` && seenErrors.has(terminalKey(item) ?? "")) return false;
      if (part.sourceEventId) return !savedSourceIds.has(part.sourceEventId);
      return part.type !== "text" || !savedText.has(textKey(item, part.text ?? ""));
    });
    const recent = run.recent.flatMap(item => {
      // Durable errors and live notifications use different display prefixes.
      const error = terminalKey(item);
      if (item.role === "system" && error) {
        if (seenErrors.has(error)) return [];
        seenErrors.add(error);
        return [item];
      }
      if (item.parts.some(part => part.pageArtifact)) return [{ ...item, parts: nativeReplyParts(item) }];
      const progressId = item.interimReply && item.parts.find(part => part.activity)?.segmentId;
      if (progressId && savedProgressIds.size) return savedProgressIds.has(progressId) ? [] : [item];
      return savedText.has(textKey(item, msgText(item))) ? [] : [item];
    });
    // Keep the opening instruction in the turn reducer so activity follows its run.
    const sequence = [...saved, ...recent];
    const active = run.active ?? ["starting", "queued", "running", "stopping", "waiting_input", "waiting_approval"].includes(detail.task.status);
    if (active || prompt || run.nativeReply) {
      sequence.push({ ...run.nativeReply, role: "assistant", nativeRunId: run.id ?? detail.interaction?.runId ?? saved.at(-1)?.nativeRunId,
        pending: active || !!prompt, finalReplyStreaming: run.finalReply,
        parts: run.nativeReply
          ? [...nativeReplyParts(run.nativeReply), ...(prompt ? [{ type: "prompt", promptEntry: prompt } as Part] : [])]
          : composePendingParts([], run.text, "", [], prompt ? [prompt] : []) });
    }
    return { sequence, active };
  }, [fallbackMessages, detail.task.status, detail.interaction?.runId, history, prompt,
    run.active, run.finalReply, run.id, run.nativeReply, run.recent, run.text]);

  const projection = useMemo(() => {
    const pending = messages.sequence.at(-1)?.pending ? messages.sequence.at(-1) : undefined;
    const timing = { startedAt: detail.task.startedAt ?? detail.task.createdAt, finishedAt: detail.task.finishedAt ?? undefined };
    const timeline = run.id && pending ? { ...run.timeline, nativeRunId: run.id, timing } : undefined;
    const normalized = absorbTurnTimelines(chatMessagesWithoutPlans(messages.sequence), undefined, timeline)
      .flatMap(message => {
        if (!briefId || (message.canonicalSourceEventId !== briefId && message.id !== briefId)) return [message];
        if (!isSideChat) return [];
        if (!openingSelection?.trim()) return [message];
        const firstText = message.parts.find(part => part.type === "text" && part.text?.trim());
        if (!firstText?.text) return [message];
        const text = prependChatQuote(firstText.text, displayExcerptText(openingSelection));
        return [{ ...message, parts: message.parts.map(part => part === firstText ? { ...part, text } : part) }];
      });
    return projectThreadRun(normalized, run, timing);
  }, [briefId, isSideChat, openingSelection, detail.task.createdAt, detail.task.finishedAt, detail.task.startedAt, messages.sequence, run.id, run.timeline, run.wait]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => { scrollFollow.current = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 48; };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scrollRef]);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (preserveTop.current !== null) {
      scroller.scrollTop += scroller.scrollHeight - preserveTop.current;
      preserveTop.current = null;
    } else if (positioned.current && scrollFollow.current) scroller.scrollTop = scroller.scrollHeight;
    positioned.current = true;
  }, [projection.keyed, scrollRef]);

  const openProcess = (activity: ChatTurnActivity) => setProcess(activity);
  const preview = renderActivityBubble(projection.activity, openProcess);
  const openActivity = projection.resolveActivity(process);
  const plan = run.plan ?? latestChatPlan(messages.sequence);
  const showPlan = plan.length > 0 && dismissedPlan !== (run.id ?? scope);
  const copyBackgroundText = (text: string, media: MessageAttachment[] = []) => {
    const viewport = scrollRef.current;
    const request = ++copyRequest.current;
    copyChatMessage(text, media, () => !!viewport?.isConnected && scrollRef.current === viewport
      && request === copyRequest.current, t, setCopyNotice);
  };
  const quoteBackgroundMessage = (group: Group, mi?: number, pi?: number, attachment?: MessageAttachment) => {
    const { text, media } = groupQuotePayload(group, mi, pi, attachment);
    if (text || media.length) quote(text || attachmentQuoteText(media));
  };
  const messageMenu = menu && "group" in menu ? menu : null;
  const menuText = menu ? "selectedText" in menu ? menu.selectedText : menu.copyText : "";
  const menuMedia = messageMenu?.media ?? [];
  return <>
    {copyNotice && popupContainer && createPortal(<ChatToast notice={copyNotice} onDismiss={() => setCopyNotice(null)} />, popupContainer)}
    {pager.hasMore && <button className="chat-archive-bar is-retry" type="button" disabled={earlier}
      onClick={() => void load(true)}>{t(earlier ? "chat.historyLoadingEarlier" : "chat.messageNavigatorEarlier")}</button>}
    {historyError && <button className="chat-archive-bar is-retry" type="button" onClick={() => void load()}>
      {t("chat.historyRetry")}</button>}
    <ChatThreadView keyedThreadGroups={projection.keyed} t={t} agentName={agentName} respondPrompt={respond} activeKey={sessionKey}
      excerptScope={excerptScope ?? null} nestedPageReader
      openMenu={excerptScope ? (event, group, text, attachment) => setMenu(chatMessageMenuTarget(event, group, t, text, attachment)) : undefined}
      liveTurn={projection.liveTurn} liveBubble={projection.liveTurn && (preview || !prompt && !run.text.trim())
        ? { preview, onOpen: projection.activity?.steps.length ? () => openProcess(projection.activity!) : undefined } : undefined}
      runWait={run.wait} openTimelineModal={openProcess}
      standaloneActivityFor={projection.standaloneActivityFor} footerActivityFor={projection.footerActivityFor}
      copyText={copyBackgroundText}
      quoteGroup={quoteBackgroundMessage}
      setLightbox={setLightbox}
      revealAttachmentFile={async file => { if (file.path) await revealPath(file.path); else if (file.src) await revealAttachment(file.name, file.src); }} />
    {menu && <ChatMessageContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
      onCopy={menuText || menuMedia.length ? () => copyBackgroundText(menuText, menuMedia) : undefined}
      onQuote={messageMenu && (menuMedia.length || groupSnippet(messageMenu.group)) ? () =>
        quoteBackgroundMessage(messageMenu.group, messageMenu.msgIndex, messageMenu.partIndex, messageMenu.attachmentTarget) : undefined} />}
    {showPlan ? <ChatPlanDock entries={plan} expanded={planExpanded} onToggle={() => setPlanExpanded(value => !value)}
      onDismiss={() => setDismissedPlan(run.id ?? scope)} /> : null}
    <ChatProcessDialog open={!!openActivity} steps={openActivity?.steps ?? []} timing={openActivity?.timing} nestedBackdrop
      status={openActivity?.live && messages.active ? "running" : "done"} onClose={() => setProcess(null)} />
    {lightbox && <Suspense fallback={null}><ChatMediaLightbox media={lightbox} onClose={() => setLightbox(null)} /></Suspense>}
  </>;
}

// ---- main ---------------------------------------------------------------

