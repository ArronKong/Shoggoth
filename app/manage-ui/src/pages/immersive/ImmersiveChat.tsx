import { excerptAttributes, type ExcerptSource } from "../../lib/chatExcerpts";
import { anchorUnreadMessage } from "../../lib/chatUnread";
import { CHAT_MEDIA_READY_EVENT, ChatReplyScroll } from "../../lib/chatReplyScroll";
import AgentAvatarView from "../../components/AgentAvatar";
import { IconChevronDown, IconChevronRight, IconRefresh } from "../../components/ActionIcons";
import { ChatRunWait } from "../../components/ChatRunWait";
import ChatFileButton from "../../components/ChatFileButton";
import ChatPublishedMedia from "../../components/ChatPublishedMedia";
import type { ChatLightboxMedia } from "../../components/ChatMediaLightbox";
import FusionLoader from "../../components/FusionLoader";
import ChatLiveActivityBubble, {
  type ChatLiveActivityBubbleProps,
} from "../../components/ChatLiveActivityBubble";
import { IconTrajectory } from "../../components/TurnTimeline/trajectoryIcons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ComponentProps,
  CSSProperties,
  ClipboardEvent,
  DragEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
  WheelEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useGlassRenderer } from "./useGlassRenderer";
import FilterTabs from "../../components/FilterTabs";
import {
  SESSION_CATEGORY_ORDER,
  isVisibleSession,
  sessionCategoryOf,
  type SessionCategory,
  type SessionCategoryRow,
} from "../../lib/sessionKind";
import ChatModelMenu, { type ModelMenuChoice } from "../ChatModelMenu";
import { FollowUpNotice, TrackingCards } from "../ChatFollowUpContext";
import type { WatchMessageDetails } from "../../types";
import {
  ChatTaskDetailsButton,
  IconCopy,
  IconPin,
  IconQuote,
  IconTrash,
  MESSAGE_DELETION_ENABLED,
} from "../ChatMessageActions";
import ChatPermissionMenu from "../ChatPermissionMenu";
import ChatThinkFastMenu from "../ChatThinkFastMenu";
import type { ChatPermissionModeOption } from "../../types";
import ChatPromptCard, { type ChatPromptEntry, type ChatPromptResponse } from "../ChatPromptCard";
import ImmersiveBackdrop from "./ImmersiveBackdrop";
import ImmersiveStatusLine, { type ImmersiveLiveStatus } from "./ImmersiveStatusLine";
import ImmersiveActivityView from "./ImmersiveActivityView";
import ImmersiveOverlay from "./ImmersiveOverlay";
import ImmersiveCronPanel from "./ImmersiveCronPanel";
import ChatAgentTasks from "../ChatAgentTasks";
import ImmersiveKanbanPanel from "./ImmersiveKanbanPanel";
import ImmersiveProfilePanel from "./ImmersiveProfilePanel";
import type { ImmersivePhase } from "./immersiveBg";
import type { MediaSource } from "../glass/scene";
import {
  IconSend,
  IconClip,
  IconRemoveAttachment,
  IconClock,
  IconMic,
  IconStop,
  IconPencil,
  IconActivity,
  IconBoard,
  IconUser,
  IconImmersiveExit,
} from "../chatIcons";
import ChatComposerTextarea from "../ChatComposerTextarea";
import styles from "./ImmersiveChat.module.css";
import type { CodexDesktopWriterState } from "../../lib/codexDesktopWriter";

// 聊天列宽持久化键（右缘把手拖出的宽度，px；无键=Figma 默认）
const COL_W_KEY = "shoggoth.chat.immersive.colw.v1";

// 一条会话（切换浮层用）。用纯字符串而非 ChatPage 内部 SessionRow，避免类型耦合 / 循环 import。
export interface ImmersiveSessionRow extends SessionCategoryRow {
  unread?: boolean;
  codexDesktopWriter?: CodexDesktopWriterState;
  title: string;
  sub: string;
  /** 已格式化的相对时间（"3m"），空串 = 不显示。 */
  time?: string;
  active: boolean;
}

// 一条消息（中央消息流用）。ChatPage 侧把 Group 预渲染成简单判别联合，
// 这样 ImmersiveChat 不耦合 ChatPage 内部的 Group/ChatMsg/Part 类型。
// kind 缺省 = "chat"（普通对话正文）。交互（重试/回答审批）用无参闭包传入，
// Group 本体留在 ChatPage 内部。
export interface ImmersiveMessage {
  excerptSource?: ExcerptSource;
  id: string;
  role: string; // "user" → 右侧气泡；其余 → 左侧折射玻璃卡
  kind?: "chat" | "injected" | "divider" | "error" | "local";
  content?: ReactNode[];
  pageCards?: ReactNode[];
  backgroundCards?: ReactNode[];
  loadingReply?: boolean;
  replyInLatestTurn?: boolean;
  liveActivity?: Pick<ChatLiveActivityBubbleProps, "preview" | "onOpen">;
  activityBubble?: ReactNode;
  hideLiveStatus?: boolean;
  html: string; // 已 sanitize 的 markdown（injected = 展开后的全文；divider/error 不用）
  publishedFileParts?: readonly string[];
  images: string[]; // user 自发图（base64）/ agent MEDIA 图（/__media 或 URL）
  // 非图附件（视频/PDF/文件）。带 src 的视频渲染成可点开灯箱的预览窗，其余是文件 chip。
  files?: { name: string; kind: string; src?: string; path?: string }[];
  connectorSelectionLabel?: string;
  connectorSelectionHint?: string;
  footer: string;
  footerModel?: ReactNode;
  unreadStart?: boolean;
  pending?: boolean; // 流式中 → 正文尾部渲染光标
  prompts?: ChatPromptEntry[]; // 阻塞等答的审批/澄清/sudo/密钥卡（挂在 pending 泡上）
  injectedHead?: string; // kind=injected：折叠单行预览
  errorText?: string; // kind=error：显示文本（已 i18n/网关错误翻译）
  errorRaw?: string; // kind=error：hover 原文（与显示不同才给）
  errorRepeat?: number; // kind=error：连续相同失败 ×N
  onRetry?: () => void; // kind=error：重发上一条用户消息
  onCompact?: () => void; // kind=error：上下文整理失败时发 /compact
  recovery?: ReactNode;
  dividerLabel?: string; // kind=divider：分隔线文案
  dividerTitle?: string; // kind=divider：hover 原文（模型切换标记）
  // 悬浮操作 / 右键（无参闭包捕获 Group，动作与普通模式同一套 handler）
  onCopy?: () => void;
  onQuote?: () => void;
  onOpenActivity?: () => void;
  onOpenTaskDetails?: () => void;
  watchDetails?: WatchMessageDetails;
  trackingAnchor?: string;
  proactiveNoticeId?: string;
  onPin?: () => void;
  pinned?: boolean;
  onDelete?: () => void;
  onCtx?: (e: ReactMouseEvent<HTMLDivElement>) => void;
  onAttachmentContextMenu?: (e: ReactMouseEvent, kind: "image" | "file", index: number) => void;
}

// 沉浸模式：fixed 覆盖层，盖在普通聊天 `.chat-shell` 之上。底下 ChatPage 原样保活
// （WS 不断、内存态全在），退出 = 卸载本覆盖层。三层合成：<video> 背景 → <canvas>
// WebGL 折射玻璃（pointer-events:none）→ DOM 内容（背景透明，盖在折射面板上）。
// 布局按 Figma 6721:74：左列（内容 ~617px）+ 右侧视频主体。复用 ChatPage 逻辑（bundle 注入）。
export interface ImmersiveBundle {
  onExit: () => void;
  /** agent 状态相位（未滞回原始值）——背景媒体层据此切素材，滞回在 Backdrop 内做。 */
  phase: ImmersivePhase;
  /** 本轮流式过程（工具/思考）——轻量状态行的原料；无过程信息时 null。 */
  live: ImmersiveLiveStatus | null;
  /** The active session's local reply turn. Zero for unrelated history. */
  sendSeq: number;
  onHistoryInput?: (
    event: WheelEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>,
    captureAnchor: () => void,
    onScrollIntent: (upward: boolean) => void,
  ) => void;
  onLeaveHistoryTop?: () => void;
  historyControl?: ReactNode;
  approvalTarget?: ReactNode;
  unreadAnchor?: { key: string; messageId: string | null; pending: boolean };
  /** 拖拽文件到 composer 上传（与普通模式同一 handler）。 */
  onDropFiles: (e: DragEvent<HTMLDivElement>) => void;
  // 中央消息流
  messages: ImmersiveMessage[];
  // composer：输入 + 发送。setInput/onInputKeyDown/onInputPaste 与普通 composer 共享同一套
  // 处理器（IME 组合守卫 / slash 菜单联动导航 / ↑↓ 历史召回 / Enter 发送 / 粘贴图片）。
  input: string;
  setInput: (v: string) => void;
  inputElRef: RefObject<HTMLTextAreaElement>;
  onInputKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onInputPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  submit: (overrideText?: string) => void;
  sending: boolean;
  abortActive: () => void;
  abortDisabled?: boolean;
  stopping?: boolean;
  hasActiveSession: boolean;
  canSend: boolean;
  writerHint?: string | null;
  turnPlaceholder?: string | null;
  // slash 命令菜单：节点由 ChatPage 构建（与普通模式同一份 JSX），渲染进沉浸 composer。
  slashMenu: ReactNode;
  queuedMessages?: ReactNode;
  selectionTools?: ReactNode;
  hasExcerpts?: boolean;
  slashOpen: boolean;
  connectionRequests?: ReactNode;
  /** Shared session plan, anchored above the input in both chat layouts. */
  planDock?: ReactNode;
  // composer：工具行
  models: ModelMenuChoice[];
  displayModel: string;
  changeModel: (
    id: string,
    provider?: string,
    bindingId?: string,
    modelProviderRef?: string,
  ) => void;
  activeBindingId?: string;
  activeModelProviderRef?: string;
  runtimeGroups?: Array<{ runtime: string; bindingId?: string; name: string; available: boolean }>;
  activeModelProvider?: string;
  modelsLoading?: boolean;
  modelsError?: boolean;
  refreshModels?: () => void;
  modelSelectionDisabled: boolean;
  modelButtonRef?: RefObject<HTMLButtonElement>;
  recoveryRequiredTokens?: number;
  onDismissModelRecovery?: () => void;
  permissionOptions?: ChatPermissionModeOption[];
  permissionMode?: string;
  changePermissionMode?: (option: ChatPermissionModeOption) => void;
  permissionSelectionDisabled?: boolean;
  listLive: boolean;
  thinkingControl?: { key: string; props: ComponentProps<typeof ChatThinkFastMenu> };
  contextIndicator?: ReactNode;
  listening: boolean;
  toggleTalk: () => void;
  sttSupported: boolean;
  onAttachClick: () => void;
  supportsAttachments: boolean;
  // 发送前可见状态：附件预览（可移除）+ 引用条（可取消）——否则发送时会带上看不见的内容
  attachments: { id: string; dataUrl: string; name: string; kind?: string }[];
  removeAttachment: (id: string) => void;
  quoteText: string | null;
  quoteImages?: ReactNode;
  clearQuote: () => void;
  // 左上角身份 + 会话切换
  sessionTitle: string;
  sessionMeta: ReactNode;
  // 身份区状态点：与普通模式 header 状态点同口径（statusOf：running=前台轮次在跑）。
  // 初次连接和重连沿用灰点皮肤，title 分别说明当前状态。
  liveStatusKind: "running" | "online" | "offline" | "connecting" | "reconnecting";
  recoveryNotice?: string | null;
  statusNotices?: ReactNode;
  activeAgentId: string | null;
  activeBackendId: string;
  followUpsConnected?: boolean;
  avatarVersion: number;
  sessions: ImmersiveSessionRow[];
  openSession: (key: string) => void;
  // 右上角工具
  onRefresh: () => void;
  sessionLabel: string; // 重命名输入框预填（当前自定义名，可为空）
  onRenameSubmit: (label: string) => void; // sessions.patch；结果 toast（z 高于本层）可见
  onDelete: () => void;
  // 灯箱：复用 ChatPage 的（其 z-index 高于本层）。kind 缺省 image；视频附件传 "video"。
  openLightbox: (media: ChatLightboxMedia) => void;
  revealAttachmentFile?: (file: { name: string; src?: string; path?: string }) => void;
  lightboxOpen: boolean;
  // 回答阻塞式 agent 请求卡（approval/clarify/sudo/secret）→ ChatPage 的 chat.respond
  onRespondPrompt: (entry: ChatPromptEntry, data: ChatPromptResponse) => void;
}

export default function ImmersiveChat(props: ImmersiveBundle) {
  const {
    onExit,
    phase,
    live,
    sendSeq,
    onHistoryInput,
    onLeaveHistoryTop,
    historyControl,
    approvalTarget,
    unreadAnchor,
    onDropFiles,
    messages,
    input,
    setInput,
    inputElRef,
    onInputKeyDown,
    onInputPaste,
    submit,
    sending,
    abortActive,
    abortDisabled,
    hasActiveSession,
    canSend,
    writerHint,
    turnPlaceholder,
    queuedMessages,
    slashMenu,
    slashOpen,
    connectionRequests,
    planDock,
    models,
    displayModel,
    changeModel,
    activeBindingId,
    activeModelProviderRef,
    runtimeGroups,
    activeModelProvider,
    modelsLoading,
    modelsError,
    refreshModels,
    modelSelectionDisabled,
    listLive,
    thinkingControl,
    contextIndicator,
    permissionOptions = [],
    permissionMode = "",
    changePermissionMode,
    permissionSelectionDisabled = false,
    listening,
    toggleTalk,
    sttSupported,
    onAttachClick,
    supportsAttachments,
    attachments,
    removeAttachment,
    quoteText,
    quoteImages,
    clearQuote,
    sessionTitle,
    sessionMeta,
    liveStatusKind,
    recoveryNotice,
    statusNotices,
    activeAgentId,
    activeBackendId,
    avatarVersion,
    sessions: allSessions,
    openSession,
    onRefresh,
    sessionLabel,
    onRenameSubmit,
    onDelete,
    openLightbox,
    revealAttachmentFile,
    lightboxOpen,
    onRespondPrompt,
  } = props;
  const sessions = useMemo(() => allSessions.filter(isVisibleSession), [allSessions]);
  const { t } = useTranslation();
  // 背景媒体层的前台元素（视频/图片），由 Backdrop 维护——GL 折射纹理源。
  const bgSourceRef = useRef<MediaSource | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  // 视图：聊天 / 今日动态（聊天收起成左下胶囊）。纯呈现态，进入沉浸恒为 chat。
  const [view, setView] = useState<"chat" | "activity">("chat");
  // 右上角三面板（当前 agent 的 cron/kanban/档案），玻璃浮层，一次一个。
  const [overlay, setOverlay] = useState<null | "cron" | "kanban" | "profile">(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // 会话类型筛选（null = 全部）。R266 起会话列表不再按类型隐藏 cron/子代理/dream，
  // 靠这排 Tab 分流——与普通模式的 ChatSessionMenu 同一个分类函数、同一个组件。
  const [pickerKind, setPickerKind] = useState<SessionCategory | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  // 聊天列宽（px）：右缘把手拖出的用户宽度，null=未拖过（走 Figma 默认 min(617px,46vw)）。
  // 存原始值，应用侧由 CSS clamp 钳（下限 400 / 上限半窗 50vw），窗口缩放自动跟随。
  const [colW, setColW] = useState<number | null>(() => {
    try {
      const n = parseInt(localStorage.getItem(COL_W_KEY) || "", 10);
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  });
  const [colDragging, setColDragging] = useState(false);
  const colDragRef = useRef(false);
  useEffect(() => {
    try {
      if (colW == null) localStorage.removeItem(COL_W_KEY);
      else localStorage.setItem(COL_W_KEY, String(colW));
    } catch {
      /* ignore */
    }
  }, [colW]);
  const onColDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    colDragRef.current = true;
    setColDragging(true);
  };
  const onColMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!colDragRef.current) return;
    // 列左缘固定 112px；JS 侧同款 clamp 让落盘值本身就干净。上限取半窗但不低于下限
    //（窗口未布局时 innerWidth 可为 0，别把 0 落盘）。
    const cap = Math.max(400, window.innerWidth / 2);
    setColW(Math.round(Math.min(Math.max(400, e.clientX - 112), cap)));
  };
  const onColUp = () => {
    colDragRef.current = false;
    setColDragging(false);
  };
  // 注入伪 user 灰条（kind=injected）的展开集合——按条目 id 记，切会话时消息 id 全换,自然收起。
  const [injectedOpen, setInjectedOpen] = useState<Set<string>>(new Set());
  const toggleInjected = (id: string) =>
    setInjectedOpen((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // 只有用户本来就贴在底部（<80px）时新消息才自动滚底——
  // 往上翻历史时流式输出不再把人拽回底部。
  const stickRef = useRef(true);
  const replyScroll = useRef(new ChatReplyScroll()).current;
  const landedUnreadRef = useRef<string | null>(null);
  const unreadCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => unreadCleanupRef.current?.(), []);
  const lastSendSeqRef = useRef(sendSeq);
  const lastScrollHeightRef = useRef(0);
  const previousFirstRef = useRef<string>();
  const prependAnchorRef = useRef<{ id: string; top: number } | null>(null);
  const captureHistoryAnchor = () => {
    const el = threadRef.current;
    if (!el) return;
    const bounds = el.getBoundingClientRect();
    const node = Array.from(el.querySelectorAll<HTMLElement>("[data-immersive-message]")).find(
      (row) => {
        const rect = row.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      },
    );
    prependAnchorRef.current = node
      ? { id: node.dataset.immersiveMessage!, top: node.getBoundingClientRect().top }
      : null;
    if (node) {
      stickRef.current = false;
      replyScroll.pause();
    }
  };
  const [showJump, setShowJump] = useState(false);
  const cancelUnreadScroll = () => {
    unreadCleanupRef.current?.();
    unreadCleanupRef.current = null;
  };
  const jumpToLatest = () => {
    onLeaveHistoryTop?.();
    cancelUnreadScroll();
    replyScroll.reset();
    stickRef.current = true;
    setShowJump(false);
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const onThreadScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    if (el.scrollTop > 1) onLeaveHistoryTop?.();
    stickRef.current = replyScroll.onScroll(el);
    setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 80);
  };
  const onScrollIntent = (upward: boolean) => {
    if (replyScroll.cancelForScroll(upward)) stickRef.current = false;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const followContent = () => {
      if (stickRef.current) replyScroll.follow(thread);
      setShowJump(thread.scrollHeight - thread.scrollTop - thread.clientHeight >= 80);
    };
    // The activity bubble can grow after React's commit while its contents animate in.
    const lastRow = thread.querySelector(":scope > :nth-last-child(1 of [data-immersive-message])");
    const observer = new ResizeObserver(followContent);
    observer.observe(thread);
    if (lastRow) observer.observe(lastRow);
    const tail = thread.querySelector(
      ":scope > :nth-last-child(1 of :not(.chat-excerpt-mark-layer))",
    );
    if (tail && tail !== lastRow) observer.observe(tail);
    thread.addEventListener(CHAT_MEDIA_READY_EVENT, followContent);
    return () => {
      observer.disconnect();
      thread.removeEventListener(CHAT_MEDIA_READY_EVENT, followContent);
    };
  }, [messages, view, replyScroll]);
  useLayoutEffect(() => {
    const dock = composerDockRef.current;
    const root = dock?.parentElement;
    if (!dock || !root || view !== "chat") return;
    const measure = () => {
      const inputTop = dock
        .querySelector<HTMLElement>("[data-chat-composer]")
        ?.getBoundingClientRect().top;
      const requests = dock.querySelector<HTMLElement>("[data-mcp-connection-requests]");
      const plan = dock.querySelector<HTMLElement>("[data-chat-plan-dock]");
      if (inputTop != null && plan && threadRef.current) {
        const space = Math.max(0, inputTop - threadRef.current.getBoundingClientRect().top);
        const requestsHeight = requests ? inputTop - requests.getBoundingClientRect().top : 0;
        dock.style.setProperty(
          "--chat-plan-body-max",
          `${Math.max(24, Math.floor(space - 54 - requestsHeight - Math.min(220, space * 0.7)))}px`,
        );
      }
      const clearance = Math.ceil(
        root.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + 3,
      );
      const value = `${clearance}px`;
      if (root.style.getPropertyValue("--imm-dock-clearance") === value) return;
      root.style.setProperty("--imm-dock-clearance", value);
      if (stickRef.current && threadRef.current) {
        replyScroll.follow(threadRef.current);
      }
    };
    measure();
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    });
    observer.observe(dock);
    observer.observe(root);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [view, replyScroll]);
  useGlassRenderer({
    getSource: () => bgSourceRef.current,
    canvasRef,
    active: true,
    panelSelector: "[data-glass-panel]",
    onFail: () => setFailed(true),
  });

  // 切会话 → 重新贴底；新消息/流式更新 → 仅贴底时跟随。
  const activeSessKey = useMemo(() => sessions.find((s) => s.active)?.key ?? "", [sessions]);
  // Tab 行只列真实存在的类型（自动分 Tab），顺序固定、各带条数。
  const pickerKinds = useMemo(() => {
    const count = new Map<SessionCategory, number>();
    for (const s of sessions) {
      const k = sessionCategoryOf(s);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    return SESSION_CATEGORY_ORDER.filter((k) => count.has(k)).map((k) => ({
      kind: k,
      count: count.get(k) ?? 0,
    }));
  }, [sessions]);
  const pickerSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          (!pickerKind || sessionCategoryOf(s) === pickerKind) &&
          `${s.title} ${s.sub ?? ""} ${t(`chat.sessionFilter.${sessionCategoryOf(s)}`)}`
            .toLowerCase()
            .includes(pickerQuery.trim().toLowerCase()),
      ),
    [sessions, pickerKind, pickerQuery, t],
  );
  // 关掉浮层就把筛选清回「全部」（下次打开是干净的，与模型菜单同一收尾）。
  useEffect(() => {
    if (!pickerOpen) {
      setPickerKind(null);
      setPickerQuery("");
    }
  }, [pickerOpen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    stickRef.current = !(
      unreadAnchor?.key === activeSessKey &&
      (unreadAnchor.pending || unreadAnchor.messageId)
    );
    landedUnreadRef.current = null;
    prependAnchorRef.current = null;
    previousFirstRef.current = messages[0]?.id;
    cancelUnreadScroll();
    lastSendSeqRef.current = sendSeq;
    if (sendSeq) replyScroll.start();
    else replyScroll.reset();
    setShowJump(false);
    const el = threadRef.current;
    if (el && (stickRef.current || unreadAnchor?.pending)) replyScroll.follow(el);
    lastScrollHeightRef.current = el?.scrollHeight ?? 0;
    // Reopening the selected session replaces its transcript and unread anchor
    // even when the session key stays the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessKey, unreadAnchor]);
  // 发送后显示最新消息，浏览历史时保留阅读位置。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const el = threadRef.current;
    if (!el?.clientHeight) return;
    if (unreadAnchor?.key === activeSessKey) {
      if (unreadAnchor.pending) {
        stickRef.current = false;
        return;
      }
      const anchorId = `${activeSessKey}:${unreadAnchor.messageId}`;
      if (unreadAnchor.messageId && landedUnreadRef.current !== anchorId) {
        const node = el.querySelector<HTMLElement>("[data-unread-start]");
        if (node) {
          cancelUnreadScroll();
          stickRef.current = false;
          replyScroll.reset();
          landedUnreadRef.current = anchorId;
          unreadCleanupRef.current = anchorUnreadMessage(el, node);
          previousFirstRef.current = messages[0]?.id;
          lastScrollHeightRef.current = el.scrollHeight;
          return;
        }
      } else if (!unreadAnchor.messageId && landedUnreadRef.current === null) {
        stickRef.current = true;
        landedUnreadRef.current = anchorId;
      }
    }
    // 顶部前插（封存历史）补偿：视口在上方且非贴底时，把高度差原样加回 scrollTop
    const anchor = prependAnchorRef.current;
    const anchorNode =
      anchor &&
      el.querySelector<HTMLElement>(`[data-immersive-message="${CSS.escape(anchor.id)}"]`);
    const prepended =
      previousFirstRef.current &&
      previousFirstRef.current !== messages[0]?.id &&
      messages.some((message) => message.id === previousFirstRef.current);
    const grown = el.scrollHeight - lastScrollHeightRef.current;
    if (prepended && anchor && anchorNode) {
      el.scrollTop += anchorNode.getBoundingClientRect().top - anchor.top;
      stickRef.current = false;
    } else if (prepended && grown > 0 && !stickRef.current && el.scrollTop < 400) {
      el.scrollTop += grown;
    }
    previousFirstRef.current = messages[0]?.id;
    // The loading/disabled render can rebuild the message projection before
    // any history arrives. Retain the click-time anchor through that render.
    if (prepended) prependAnchorRef.current = null;
    if (sendSeq !== lastSendSeqRef.current) {
      lastSendSeqRef.current = sendSeq;
      if (sendSeq) {
        cancelUnreadScroll();
        replyScroll.start();
        stickRef.current = true;
      } else replyScroll.reset();
    }
    if (stickRef.current) replyScroll.follow(el);
    setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 80);
    lastScrollHeightRef.current = el.scrollHeight;
  }, [messages, sendSeq, activeSessKey, unreadAnchor, replyScroll]);

  // Esc：优先关内部浮层（灯箱由 ChatPage 自己关、slash 菜单由 composer 键盘处理关、
  // 状态行详情浮层在 capture 阶段自拦），再退动态视图回聊天，都没有才退出沉浸模式。
  // 内部输入框里的 Esc 已 stopPropagation，不会走到这里。
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (
        document.querySelector(
          ':is([role="dialog"], [role="alertdialog"]):not([hidden], [data-glass-panel], [aria-modal="false"])',
        )
      )
        return;
      if (
        lightboxOpen ||
        slashOpen ||
        document.querySelector(".model-menu, [data-chat-context-details]")
      )
        return;
      if (overlay) {
        setOverlay(null);
        return;
      }
      if (pickerOpen) {
        setPickerOpen(false);
        return;
      }
      if (renameOpen) {
        setRenameOpen(false);
        return;
      }
      if (view !== "chat") {
        setView("chat");
        return;
      }
      onExit();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightboxOpen, slashOpen, overlay, pickerOpen, renameOpen, view, onExit]);

  // 有运行状态但还没有 pending 消息时，先在聊天尾部显示等待指示。
  const lastMsg = messages[messages.length - 1];
  const hasLoadingReply = messages.some((message) => message.loadingReply);
  const hasLiveActivity = messages.some((message) => message.hideLiveStatus);
  const waiting =
    sending &&
    !(lastMsg && (lastMsg.kind ?? "chat") === "chat" && lastMsg.role !== "user") &&
    !hasLoadingReply &&
    !hasLiveActivity;

  const startRename = () => {
    setRenameDraft(sessionLabel);
    setRenameOpen(true);
  };

  const footerFor = (m: ImmersiveMessage) =>
    m.footer || m.footerModel ? (
      <div className={styles.footer} data-immersive-message-footer>
        {m.footer && <span>{m.footer}</span>}
        {m.footerModel}
      </div>
    ) : null;

  // 消息悬浮操作条，动作闭包来自 ChatPage。
  const actionsFor = (m: ImmersiveMessage) => {
    const onOpenActivity =
      m.footer && m.onCopy && !m.pending && !m.loadingReply ? m.onOpenActivity : undefined;
    const onQuote = !m.pending && !m.loadingReply ? m.onQuote : undefined;
    const onDelete = MESSAGE_DELETION_ENABLED ? m.onDelete : undefined;
    return m.onCopy || onQuote || m.onOpenTaskDetails || m.onPin || onDelete ? (
      <div className={styles.rowActions}>
        {onOpenActivity && (
          <button
            type="button"
            className={styles.actBtn}
            data-icon-button="glass"
            data-chat-footer-icon=""
            onClick={onOpenActivity}
            aria-haspopup="dialog"
            aria-label={t("turnLab.processOpen")}
            title={t("turnLab.processOpen")}
          >
            <IconTrajectory />
          </button>
        )}
        {m.onOpenTaskDetails && (
          <ChatTaskDetailsButton className={styles.actBtn} onOpen={m.onOpenTaskDetails} />
        )}
        {m.onCopy && (
          <button
            type="button"
            className={styles.actBtn}
            data-icon-button="glass"
            data-chat-footer-icon=""
            onClick={m.onCopy}
            aria-label={t("chat.copy")}
            title={t("chat.copy")}
          >
            <IconCopy />
          </button>
        )}
        {onQuote && (
          <button
            type="button"
            className={styles.actBtn}
            data-icon-button="glass"
            data-chat-footer-icon=""
            onClick={onQuote}
            aria-label={t("chat.quote")}
            title={t("chat.quote")}
          >
            <IconQuote />
          </button>
        )}
        {m.onPin && (
          <button
            type="button"
            className={m.pinned ? `${styles.actBtn} ${styles.actBtnOn}` : styles.actBtn}
            onClick={m.onPin}
            aria-label={m.pinned ? t("chat.unpin") : t("chat.pin")}
            title={m.pinned ? t("chat.unpin") : t("chat.pin")}
          >
            <IconPin />
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            className={`${styles.actBtn} ${styles.actBtnDanger}`}
            onClick={onDelete}
            aria-label={t("chat.deleteLocal")}
            title={t("chat.deleteLocal")}
          >
            <IconTrash />
          </button>
        )}
      </div>
    ) : null;
  };

  const backgroundCardsFor = (message: ImmersiveMessage) =>
    message.backgroundCards?.length ? (
      <div className={`chat-background-cards ${styles.backgroundCards}`} data-chat-background-cards>
        {message.backgroundCards}
      </div>
    ) : null;

  const footerWithActions = (message: ImmersiveMessage) => {
    const footer = footerFor(message);
    const actions = actionsFor(message);
    const row =
      message === lastMsg && footer && actions ? (
        <div className={styles.lastMessageFooter}>
          {footer}
          {actions}
        </div>
      ) : (
        <>
          {footer}
          {actions}
        </>
      );
    return (
      <>
        {row}
        {backgroundCardsFor(message)}
      </>
    );
  };

  return (
    <div
      data-testid="immersive-chat"
      data-native-ui-surface
      className={styles.root}
      style={colW != null ? ({ "--imm-col": `${colW}px` } as CSSProperties) : undefined}
    >
      <ImmersiveBackdrop phase={phase} sourceRef={bgSourceRef} />
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline aria-hidden markup */}
      <canvas ref={canvasRef} className={styles.gl} aria-hidden="true" />

      {/* 左上角：身份（会话名 + 状态）+ 点击展开同一 agent 的会话切换浮层。
          动态视图下让位给 ActivityView 自己的标题区（Figma 6677）。 */}
      {view === "chat" && (
        <div className={styles.topleft} data-native-ui-clip-edge="top">
          <button
            type="button"
            className={styles.identity}
            onClick={() => setPickerOpen((v) => !v)}
            disabled={!hasActiveSession}
          >
            {activeAgentId && (
              <AgentAvatarView
                agentId={activeAgentId}
                version={avatarVersion}
                className={styles.avatar}
              />
            )}
            <span className={styles.idText}>
              <span className={styles.idName}>
                {sessionTitle || t("chat.immersiveEnter")}
                {sessions.some((s) => s.unread) && (
                  <span className={styles.unreadDot} role="img" aria-label={t("chat.unread")} />
                )}
              </span>
              <span className={styles.idMeta}>
                <span
                  className={`${styles.statusDot} ${
                    liveStatusKind === "running"
                      ? styles.statusRunning
                      : liveStatusKind === "online"
                        ? styles.statusOnline
                        : styles.statusOffline
                  }`}
                  title={recoveryNotice || t(`chat.liveStatus.${liveStatusKind}`)}
                />
                {sessionMeta}
              </span>
            </span>
          </button>
          {pickerOpen && sessions.length > 0 && (
            <>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
              <div className={styles.backdrop} onMouseDown={() => setPickerOpen(false)} />
              <div className={`${styles.picker} ui-floating-surface`}>
                <input
                  className={styles.pickerSearch}
                  placeholder={t("chat.sessionSearchPlaceholder")}
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
                  autoFocus
                />
                {pickerKinds.length > 1 && (
                  <FilterTabs
                    className={styles.pickerTabs}
                    ariaLabel={t("chat.switchAgentSession")}
                    scrollable
                    toggleOff=""
                    value={pickerKind ?? ""}
                    onChange={(v) => setPickerKind(v === "" ? null : (v as SessionCategory))}
                    items={[
                      { value: "", label: t("chat.sessionFilterAll", { count: sessions.length }) },
                      ...pickerKinds.map((k) => ({
                        value: k.kind,
                        label: `${t(`chat.sessionFilter.${k.kind}`)} ${k.count}`,
                        title: t(`chat.sessionFilter.${k.kind}`),
                      })),
                    ]}
                  />
                )}
                <div className={styles.pickerList}>
                  {pickerSessions.length === 0 && (
                    <div className={styles.pickerSource}>{t("chat.noSessionMatch")}</div>
                  )}
                  {pickerSessions.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      className={
                        s.active
                          ? `${styles.pickerItem} ${styles.pickerItemActive}`
                          : styles.pickerItem
                      }
                      title={s.key}
                      onClick={() => {
                        openSession(s.key);
                        setPickerOpen(false);
                      }}
                    >
                      <span className={styles.pickerTop}>
                        {!pickerKind && (
                          <span className={styles.pickerSource}>
                            {t(`chat.sessionFilter.${sessionCategoryOf(s)}`)}
                          </span>
                        )}
                        <span className={styles.pickerName}>{s.title}</span>
                        {s.time && <span className={styles.pickerTime}>{s.time}</span>}
                        {s.unread && (
                          <span
                            className={styles.unreadDot}
                            role="img"
                            aria-label={t("chat.unread")}
                          />
                        )}
                      </span>
                    </button>
                  ))}
                </div>
                {/* 当前会话动作行（S2 从右上角收纳进来——右上角让位给视图切换/面板入口） */}
                <div className={styles.pickerActions}>
                  <button
                    type="button"
                    data-icon-button="glass"
                    className={styles.pickerAction}
                    aria-label={t("common.refresh")}
                    title={t("common.refresh")}
                    onClick={() => {
                      onRefresh();
                      setPickerOpen(false);
                    }}
                  >
                    <IconRefresh />
                  </button>
                  <button
                    type="button"
                    data-icon-button="glass"
                    className={styles.pickerAction}
                    aria-label={t("chat.renameSession")}
                    title={t("chat.renameSession")}
                    onClick={() => {
                      setPickerOpen(false);
                      startRename();
                    }}
                  >
                    <IconPencil />
                  </button>
                  <button
                    type="button"
                    data-icon-button="glass"
                    className={styles.pickerAction}
                    aria-label={t("chat.deleteSession")}
                    title={t("chat.deleteSession")}
                    onClick={() => {
                      setPickerOpen(false);
                      onDelete();
                    }}
                  >
                    <IconTrash />
                  </button>
                </div>
              </div>
            </>
          )}
          {/* 重命名浮层（随动作行迁到左上；Electron 不支持 window.prompt，用自己的玻璃输入框） */}
          {renameOpen && (
            <>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
              <div className={styles.backdrop} onMouseDown={() => setRenameOpen(false)} />
              <div className={`${styles.renamePop} ${styles.renamePopLeft}`}>
                <div className={styles.renameTitle}>{t("chat.renameSession")}</div>
                <input
                  className={styles.renameInput}
                  value={renameDraft}
                  // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
                  autoFocus
                  placeholder={t("chat.sessionNamePrompt")}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.nativeEvent as { isComposing?: boolean }).isComposing) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onRenameSubmit(renameDraft);
                      setRenameOpen(false);
                    }
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setRenameOpen(false);
                    }
                  }}
                />
                <div className={styles.renameBtns}>
                  <button
                    type="button"
                    className={styles.renameBtn}
                    onClick={() => setRenameOpen(false)}
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    className={`${styles.renameBtn} ${styles.renameBtnPrimary}`}
                    onClick={() => {
                      onRenameSubmit(renameDraft);
                      setRenameOpen(false);
                    }}
                  >
                    {t("common.save")}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 右上角：工具 + 退出 */}
      <div className={styles.topright} data-native-ui-clip-edge="top">
        <button
          type="button"
          className={view === "activity" ? `${styles.tool} ${styles.toolActive}` : styles.tool}
          onClick={() => setView((v) => (v === "chat" ? "activity" : "chat"))}
          title={t("chat.activityToggle")}
        >
          <IconActivity />
        </button>
        <button
          type="button"
          className={overlay === "cron" ? `${styles.tool} ${styles.toolActive}` : styles.tool}
          onClick={() => setOverlay((o) => (o === "cron" ? null : "cron"))}
          title={t("chat.panelCron")}
          disabled={!activeAgentId}
        >
          <IconClock />
        </button>
        <button
          type="button"
          className={overlay === "kanban" ? `${styles.tool} ${styles.toolActive}` : styles.tool}
          onClick={() => setOverlay((o) => (o === "kanban" ? null : "kanban"))}
          title={t("chat.panelKanban")}
          disabled={!activeAgentId}
        >
          <IconBoard />
        </button>
        <button
          type="button"
          className={overlay === "profile" ? `${styles.tool} ${styles.toolActive}` : styles.tool}
          onClick={() => setOverlay((o) => (o === "profile" ? null : "profile"))}
          title={t("chat.panelProfile")}
          disabled={!activeAgentId}
        >
          <IconUser />
        </button>
        <button
          type="button"
          className={styles.tool}
          onClick={onExit}
          title={t("chat.immersiveExit")}
          aria-label={t("chat.immersiveExit")}
        >
          <IconImmersiveExit />
        </button>
      </div>

      {view === "chat" && statusNotices && (
        <div className={`chat-status-notices ${styles.statusNotices}`}>{statusNotices}</div>
      )}

      {/* 中央：消息流。assistant 卡 = data-glass-panel（WebGL 折射）；user 气泡 = CSS 半透明。
          data-glass-clip：卡片的玻璃背景在本容器边界截断（与 overflow 裁掉的文字同步）。 */}
      {view === "chat" && (
        // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
        <div
          className={styles.thread}
          ref={threadRef}
          data-chat-media-viewport
          // biome-ignore lint/a11y/noNoninteractiveTabindex: preserve baseline tabindex markup
          tabIndex={0}
          role="region"
          aria-label={t("chat.historyLabel")}
          onScroll={onThreadScroll}
          onWheel={(event) => onHistoryInput?.(event, captureHistoryAnchor, onScrollIntent)}
          onKeyDown={(event) => onHistoryInput?.(event, captureHistoryAnchor, onScrollIntent)}
          data-glass-clip
        >
          {historyControl && <div onClickCapture={captureHistoryAnchor}>{historyControl}</div>}
          {!hasActiveSession && messages.length === 0 && (
            <div className={styles.empty}>{t("chat.emptySelect")}</div>
          )}
          {messages.map((m) => {
            const kind = m.kind ?? "chat";
            // 封存/模型切换分隔线：安静的一行居中文案
            if (kind === "divider") {
              return (
                <div key={m.id} className={styles.divider} data-immersive-message={m.id}>
                  <span className={styles.dividerLabel} title={m.dividerTitle}>
                    {m.dividerLabel}
                  </span>
                </div>
              );
            }
            // 注入伪 user 消息（cron/系统信封）：折叠灰条，点开展开全文
            if (kind === "injected") {
              const open = injectedOpen.has(m.id);
              return (
                <div key={m.id} className={styles.injectedWrap} data-immersive-message={m.id}>
                  <button
                    type="button"
                    className={open ? `${styles.sysline} ${styles.syslineOpen}` : styles.sysline}
                    title={open ? t("chat.injectedCollapse") : t("chat.injectedExpand")}
                    aria-expanded={open}
                    onClick={() => toggleInjected(m.id)}
                  >
                    <span className={styles.syslineIco}>⚙</span>
                    <span className={styles.syslineText}>{m.injectedHead}</span>
                    {open ? (
                      <IconChevronDown className={styles.syslineChev} size={12} />
                    ) : (
                      <IconChevronRight className={styles.syslineChev} size={12} />
                    )}
                  </button>
                  {open && m.html && (
                    <div className={styles.injectedBody}>
                      <div
                        {...excerptAttributes(m.excerptSource)}
                        data-selectable-text
                        className={styles.md}
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized HTML rendering
                        dangerouslySetInnerHTML={{ __html: m.html }}
                      />
                    </div>
                  )}
                  {footerFor(m)}
                  {backgroundCardsFor(m)}
                </div>
              );
            }
            // 失败轮次：红调卡 + ×N 重复徽标 + hover 原文 + 重试
            if (kind === "error") {
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                <div
                  key={m.id}
                  className={styles.asstRow}
                  data-immersive-message={m.id}
                  data-unread-start={m.unreadStart || undefined}
                  onContextMenu={m.onCtx}
                >
                  <div className={styles.errCard} title={m.errorRaw}>
                    {m.recovery || <span className={styles.errText}>{m.errorText}</span>}
                    {(m.errorRepeat ?? 1) > 1 && (
                      <span
                        className={styles.errRepeat}
                        title={t("chat.repeatedErrors", { count: m.errorRepeat })}
                      >
                        ×{m.errorRepeat}
                      </span>
                    )}
                    {m.onRetry && (
                      <button
                        type="button"
                        className={styles.errRetry}
                        onClick={m.onRetry}
                        aria-label={t("chat.retry")}
                        title={t("chat.retry")}
                      >
                        <IconRefresh size={14} />
                      </button>
                    )}
                    {m.onCompact && (
                      <button type="button" className={styles.errCompact} onClick={m.onCompact}>
                        {t("chat.compactContext")}
                      </button>
                    )}
                  </div>
                  {footerWithActions(m)}
                </div>
              );
            }
            // chat / local
            const files = m.files ?? [];
            const prompts = m.prompts ?? [];
            const attRow =
              m.images.length > 0 || files.length > 0 ? (
                <div
                  className={styles.attRow}
                  data-chat-reply-bubble={m.replyInLatestTurn || undefined}
                >
                  {m.images.map((src, i) => (
                    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                    // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
                    <img
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      key={`i${i}`}
                      className={styles.attThumb}
                      src={src}
                      alt=""
                      data-chat-image
                      onClick={(event) =>
                        openLightbox({ src, kind: "image", trigger: event.currentTarget })
                      }
                      onContextMenu={(event) => m.onAttachmentContextMenu?.(event, "image", i)}
                    />
                  ))}
                  {files.map((f, i) =>
                    // 视频（带 src）= 可播放预览窗，点击进灯箱；其余 = 文件 chip（与普通模式同规则）
                    f.kind === "video" && f.src ? (
                      // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                      // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
                      <span
                        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                        key={`f${i}`}
                        className={styles.attVideo}
                        title={f.name}
                        onClick={() => openLightbox({ src: f.src as string, kind: "video" })}
                        onContextMenu={(event) => m.onAttachmentContextMenu?.(event, "file", i)}
                      >
                        <video
                          className={styles.attThumb}
                          src={f.src}
                          preload="metadata"
                          muted
                          playsInline
                        />
                        <span className={styles.attPlay}>▶</span>
                      </span>
                    ) : (
                      <ChatFileButton
                        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                        key={`f${i}`}
                        name={f.name}
                        title={`${t("chat.artifactsRevealInFolder")} · ${f.name}`}
                        onContextMenu={(event) => m.onAttachmentContextMenu?.(event, "file", i)}
                        onClick={() => revealAttachmentFile?.(f)}
                        disabled={!revealAttachmentFile}
                      />
                    ),
                  )}
                </div>
              ) : null;
            if (m.role === "user") {
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
                <div
                  key={m.id}
                  className={styles.userRow}
                  data-user-row=""
                  data-immersive-message={m.id}
                  data-unread-start={m.unreadStart || undefined}
                  onContextMenu={m.onCtx}
                >
                  {attRow}
                  {m.connectorSelectionLabel && (
                    <div
                      className={styles.connectorSelectionBadge}
                      title={m.connectorSelectionHint || t("chat.connectorChosenHint")}
                    >
                      {m.connectorSelectionLabel}
                    </div>
                  )}
                  {m.content?.length || m.html ? (
                    <div className={styles.userBubble} data-glass-panel>
                      {m.content?.length ? (
                        <div className={styles.md}>{m.content}</div>
                      ) : (
                        <div
                          {...excerptAttributes(m.excerptSource)}
                          data-selectable-text
                          className={styles.md}
                          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized HTML rendering
                          dangerouslySetInnerHTML={{ __html: m.html! }}
                        />
                      )}
                    </div>
                  ) : null}
                  {m.pageCards?.length ? (
                    <div className={styles.pageCards}>{m.pageCards}</div>
                  ) : null}
                  {footerWithActions(m)}
                </div>
              );
            }
            const renderReply = (cards: ReactNode) =>
              m.content?.length || m.html || m.watchDetails || cards ? (
                <div
                  className={[
                    styles.asstCard,
                    m.content?.length
                      ? styles.contentCard
                      : kind === "local"
                        ? styles.localCard
                        : "",
                  ].join(" ")}
                  data-glass-panel
                  data-watch-bubble={m.watchDetails || cards ? "" : undefined}
                  data-chat-reply-bubble={m.replyInLatestTurn || undefined}
                >
                  {m.content?.length ? (
                    <div className={styles.md}>{m.content}</div>
                  ) : (
                    m.html && (
                      <div
                        {...excerptAttributes(m.excerptSource)}
                        data-selectable-text
                        className={styles.md}
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized HTML rendering
                        dangerouslySetInnerHTML={{ __html: m.html }}
                      />
                    )
                  )}
                  {m.watchDetails && (
                    <FollowUpNotice
                      details={m.watchDetails}
                      noticeId={m.proactiveNoticeId}
                      immersive
                    />
                  )}
                  {cards}
                  {!m.content?.length && m.pending && (
                    <span className={styles.cursor} aria-hidden="true" />
                  )}
                </div>
              ) : null;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
              <div
                key={m.id}
                className={styles.asstRow}
                data-immersive-message={m.id}
                data-unread-start={m.unreadStart || undefined}
                onContextMenu={m.onCtx}
              >
                {attRow}
                {((m.loadingReply && !m.liveActivity) || m.activityBubble) && (
                  <div
                    className={
                      m.activityBubble
                        ? `${styles.asstCard} ${styles.activityBubble}`
                        : styles.asstCard
                    }
                    data-glass-panel
                  >
                    {m.activityBubble ?? (
                      <FusionLoader size="sm" ariaLabel={t("chat.liveStatus.running")} />
                    )}
                  </div>
                )}
                {m.trackingAnchor ? (
                  <TrackingCards anchor={m.trackingAnchor} immersive>
                    {renderReply}
                  </TrackingCards>
                ) : (
                  renderReply(null)
                )}
                {(m.publishedFileParts || !!m.watchDetails?.files?.length) && (
                  <ChatPublishedMedia
                    markdownParts={m.publishedFileParts ?? []}
                    attachments={m.watchDetails?.files}
                    onOpen={openLightbox}
                  />
                )}
                {prompts.length > 0 && (
                  <div
                    className={`${styles.asstCard} ${styles.promptCard}`}
                    data-glass-panel
                    data-chat-reply-bubble={m.replyInLatestTurn || undefined}
                  >
                    {prompts.map((p) => (
                      <ChatPromptCard
                        key={p.id}
                        entry={p}
                        onRespond={onRespondPrompt}
                        agentName={sessionTitle || undefined}
                      />
                    ))}
                  </div>
                )}
                {m.liveActivity && (
                  <ChatLiveActivityBubble className={styles.asstCard} glass {...m.liveActivity} />
                )}
                {m.pageCards?.length ? <div className={styles.pageCards}>{m.pageCards}</div> : null}
                {footerWithActions(m)}
              </div>
            );
          })}
          {approvalTarget}
          {live?.wait?.kind === "retrying" && (
            <div className={styles.asstRow} data-testid="immersive-retry-status">
              <div className={styles.errCard}>
                <ChatRunWait state={live.wait} />
              </div>
            </div>
          )}
          {/* 轻量状态行可点开查看思考和工具，完成后自动收起。 */}
          {!hasLoadingReply && !hasLiveActivity && (
            <ImmersiveStatusLine phase={phase} live={live} />
          )}
          {waiting && !live && (
            <div className={styles.asstRow}>
              <div className={styles.asstCard} data-glass-panel>
                <FusionLoader size="sm" ariaLabel={t("chat.liveStatus.running")} />
              </div>
            </div>
          )}
        </div>
      )}
      {/* 聊天列宽拖拽把手：悬停在列右缘浮现细条，拖动改宽（400px ~ 半窗），双击复位默认 */}
      {view === "chat" && (
        // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
        <div
          className={
            colDragging ? `${styles.colHandle} ${styles.colHandleActive}` : styles.colHandle
          }
          role="separator"
          aria-orientation="vertical"
          title={t("chat.immersiveColResize")}
          onPointerDown={onColDown}
          onPointerMove={onColMove}
          onPointerUp={onColUp}
          onPointerCancel={onColUp}
          onDoubleClick={() => setColW(null)}
        />
      )}

      {view === "chat" && showJump && (
        <button
          type="button"
          className={styles.jump}
          data-native-ui-clip-edge="bottom"
          onClick={jumpToLatest}
          title={t("chat.jumpToLatest")}
        >
          ↓ {t("chat.jumpToLatest")}
        </button>
      )}

      {/* 今日动态视图：聊天收起成左下胶囊（点击回聊天并聚焦输入框） */}
      {view === "activity" && (
        <>
          <ImmersiveActivityView />
          <button
            type="button"
            className={styles.capsule}
            onClick={() => {
              setView("chat");
              requestAnimationFrame(() => inputElRef.current?.focus());
            }}
          >
            <span className={styles.capsuleText}>
              {input.trim() ? input.trim().split("\n")[0] : t("chat.immersivePlaceholder")}
            </span>
            <span className={styles.capsuleSend} aria-hidden="true">
              <IconSend />
            </span>
          </button>
        </>
      )}

      {/* 当前 agent 面板浮层（cron/kanban/档案，一次一个；Esc 链最先关它） */}
      {overlay === "cron" && activeAgentId && (
        <ChatAgentTasks
          key={JSON.stringify([activeBackendId, activeAgentId])}
          backendId={activeBackendId}
          agentId={activeAgentId}
          connected={!!props.followUpsConnected}
          immersive
          onClose={() => setOverlay(null)}
        >
          <ImmersiveCronPanel backendId={activeBackendId} agentId={activeAgentId} />
        </ChatAgentTasks>
      )}
      {overlay && overlay !== "cron" && activeAgentId && (
        <ImmersiveOverlay
          title={overlay === "kanban" ? t("chat.panelKanban") : t("chat.panelProfile")}
          onClose={() => setOverlay(null)}
        >
          {overlay === "kanban" ? (
            <ImmersiveKanbanPanel backendId={activeBackendId} agentId={activeAgentId} />
          ) : (
            <ImmersiveProfilePanel
              backendId={activeBackendId}
              agentId={activeAgentId}
              avatarVersion={avatarVersion}
            />
          )}
        </ImmersiveOverlay>
      )}

      {/* 折射玻璃 composer：两行（输入框 + 工具行），对齐 Figma。data-glass-panel 让 WebGL 折射，
          DOM 背景透明；WebGL 不可用时回退 CSS 毛玻璃（fallback）。 */}
      {view === "chat" && (
        <div
          ref={composerDockRef}
          className={styles.composerDock}
          data-chat-composer-dock
          data-native-ui-clip-edge="bottom"
        >
          {planDock}
          {connectionRequests}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
          <div
            className={failed ? `${styles.composer} ${styles.fallback}` : styles.composer}
            data-chat-composer
            data-glass-panel
            onDrop={supportsAttachments ? onDropFiles : undefined}
            onDragOver={supportsAttachments ? (e) => e.preventDefault() : undefined}
          >
            {slashMenu}
            {queuedMessages}
            {props.selectionTools}
            {writerHint && (
              <div role="status" className={input ? styles.writerHint : styles.writerHintEmpty}>
                {writerHint}
              </div>
            )}
            {quoteText != null && (
              <div className={styles.quoteBar}>
                <IconQuote className={`chat-quote-icon ${styles.quoteIco}`} />
                {quoteImages}
                {/* title = 悬停核对将随消息发出的引用文本（显示层限长 300/600，payload 全文不受影响） */}
                <span
                  className={styles.quoteText}
                  title={quoteText.length > 600 ? `${quoteText.slice(0, 600)}…` : quoteText}
                >
                  {quoteText.length > 300 ? `${quoteText.slice(0, 300)}…` : quoteText}
                </span>
                <button
                  type="button"
                  className={`chat-quote-bar__x ${styles.quoteX}`}
                  title={t("chat.removeQuote")}
                  aria-label={t("chat.removeQuote")}
                  onClick={clearQuote}
                >
                  <IconRemoveAttachment />
                </button>
              </div>
            )}
            {attachments.length > 0 && (
              <div className={`${styles.pendRow} chat-att-row--pending`}>
                {attachments.map((a) => (
                  <div
                    key={a.id}
                    className={
                      a.kind && a.kind !== "image" && a.kind !== "video"
                        ? "chat-att-chip chat-att-chip--file"
                        : styles.pendChip
                    }
                  >
                    {a.kind && a.kind !== "image" && a.kind !== "video" ? (
                      <ChatFileButton
                        name={a.name}
                        className="chat-att-chip__open"
                        title={`${t("chat.artifactsRevealInFolder")} · ${a.name}`}
                        disabled={!revealAttachmentFile}
                        onClick={() => revealAttachmentFile?.({ name: a.name, src: a.dataUrl })}
                      />
                    ) : a.kind === "video" ? (
                      <video src={a.dataUrl} title={a.name} preload="metadata" muted playsInline />
                    ) : (
                      <img src={a.dataUrl} alt={a.name} />
                    )}
                    <button
                      type="button"
                      className="chat-att-x"
                      onClick={() => removeAttachment(a.id)}
                      title={t("common.remove")}
                      aria-label={`${t("common.remove")} ${a.name}`}
                    >
                      <IconRemoveAttachment />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <ChatComposerTextarea
              ref={inputElRef}
              className={styles.input}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onInputKeyDown}
              onPaste={supportsAttachments ? onInputPaste : undefined}
              placeholder={writerHint || turnPlaceholder || t("chat.immersivePlaceholder")}
              rows={2}
              disabled={!hasActiveSession}
            />
            <div className={styles.bar}>
              <div className={styles.barLeft}>
                <div className={styles.modelControls}>
                  {hasActiveSession && (
                    <span
                      className={
                        listLive ? styles.modelWrap : `${styles.modelWrap} ${styles.stale}`
                      }
                    >
                      <ChatModelMenu
                        buttonRef={props.modelButtonRef}
                        models={models}
                        activeModel={displayModel}
                        activeProvider={activeModelProvider}
                        activeBindingId={activeBindingId}
                        activeModelProviderRef={activeModelProviderRef}
                        runtimeGroups={runtimeGroups}
                        onSelect={changeModel}
                        loading={modelsLoading}
                        loadError={modelsError}
                        onRefresh={refreshModels}
                        disabled={modelSelectionDisabled}
                        recoveryRequiredTokens={props.recoveryRequiredTokens}
                        onDismissRecovery={props.onDismissModelRecovery}
                      />
                    </span>
                  )}
                </div>
                <ChatPermissionMenu
                  options={permissionOptions}
                  activeMode={permissionMode}
                  onSelect={(option) => changePermissionMode?.(option)}
                  disabled={permissionSelectionDisabled}
                  triggerClassName={styles.pill}
                  appearance="dark"
                />
                {contextIndicator}
                {thinkingControl && (
                  <ChatThinkFastMenu
                    key={thinkingControl.key}
                    {...thinkingControl.props}
                    triggerClassName={styles.pill}
                    appearance="dark"
                  />
                )}
              </div>
              <div className={styles.barRight}>
                <button
                  type="button"
                  className={styles.iconBtn}
                  data-icon-button="glass"
                  aria-pressed={listening}
                  onClick={toggleTalk}
                  disabled={!sttSupported}
                  title={
                    sttSupported
                      ? listening
                        ? t("chat.stopTalk")
                        : t("chat.startTalk")
                      : t("chat.sttUnsupported")
                  }
                >
                  <IconMic />
                </button>
                {supportsAttachments && (
                  <button
                    type="button"
                    data-icon-button="glass"
                    className={styles.iconBtn}
                    onClick={onAttachClick}
                    disabled={!hasActiveSession}
                    title={t("chat.attachImage")}
                  >
                    <IconClip />
                  </button>
                )}
                {sending || props.stopping ? (
                  <button
                    type="button"
                    className={`${styles.send} ${styles.stop}`}
                    onClick={abortActive}
                    disabled={abortDisabled}
                    aria-busy={props.stopping}
                    title={t(props.stopping ? "chat.stopping" : "chat.stopGenerating")}
                  >
                    <IconStop pending={props.stopping} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.send}
                    data-send-entry="immersiveButton"
                    onClick={() => submit()}
                    disabled={
                      !hasActiveSession ||
                      !canSend ||
                      (!input.trim() && attachments.length === 0 && !props.hasExcerpts)
                    }
                    title={t("chat.immersiveSend")}
                  >
                    <IconSend />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
