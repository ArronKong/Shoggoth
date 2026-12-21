import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import Modal from "../../components/Modal";
import ChatAgentTitle from "../../components/ChatAgentTitle";
import ScrollBlur from "../../components/ScrollBlur";
import ChatMarkdown from "../../components/ChatMarkdown";
import { ChatPopupContainerContext } from "../../components/ChatPopupContainerContext";
import type { ChatPromptEntry, ChatPromptResponse } from "../ChatPromptCard";
import { IconSend, IconStop } from "../chatIcons";
import ChatComposerQuote from "../ChatComposerQuote";
import ChatComposerTextarea from "../ChatComposerTextarea";
import ChatSelectionTools from "../ChatSelectionTools";
import { controlBackgroundTask, getBackgroundTask, startBackgroundChat } from "../../api/client";
import { prependChatQuote } from "../../lib/chatRuntime";
import { formatChatAnnotations } from "../../lib/chatAnnotations";
import { markExcerptsSent, useChatExcerpts } from "../../lib/chatExcerpts";
import type {
  BackgroundTask,
  ChatSelectionAnchor,
  BackgroundTaskControl,
  BackgroundTaskDetail,
  BackgroundTaskMessage,
  BackgroundTaskStatus,
} from "../../types";
import type { ConnectBackgroundChat } from "./backgroundTaskChat";
import { backgroundTaskTone } from "./BackgroundTaskCard";
import styles from "./BackgroundTaskModal.module.css";

const LIVE: BackgroundTaskStatus[] = [
  "starting",
  "queued",
  "running",
  "stopping",
  "waiting_approval",
  "waiting_input",
  "needs_verification",
];
const STOPPABLE: BackgroundTaskStatus[] = [
  "starting",
  "queued",
  "running",
  "waiting_approval",
  "waiting_input",
];

export interface BackgroundTaskConversationProps {
  sessionKey: string;
  taskId: string;
  detail: BackgroundTaskDetail;
  briefId?: string;
  excerptScope?: string;
  setBrief(brief: BackgroundTaskMessage | null): void;
  refreshKey: string;
  scrollRef: RefObject<HTMLDivElement>;
  agentName?: string;
  respond(entry: ChatPromptEntry, response: ChatPromptResponse): Promise<void>;
  quote(text: string): void;
  connect?: ConnectBackgroundChat;
}

function errorText(t: (key: string, options?: Record<string, unknown>) => string, error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  if (
    code &&
    [
      "BACKGROUND_TASK_WAITING",
      "BACKGROUND_TASK_STOPPING",
      "BACKGROUND_TASK_NOT_FOUND",
      "BACKGROUND_TASK_SEND_REJECTED",
    ].includes(code)
  ) {
    return t(`backgroundTask.errors.${code}`);
  }
  return error instanceof Error && error.message ? error.message : t("backgroundTask.loadFailed");
}

/** Details of one background task opened from its card or report in the source chat. */
export default function BackgroundTaskModal({
  sessionKey,
  taskId,
  opening,
  sideChat,
  onStarted,
  agentName,
  revision,
  onChanged,
  onClose,
  initialFocus,
  inline,
  renderInline,
  onSend,
  Conversation,
  connectChat,
}: {
  sessionKey: string;
  taskId: string;
  agentName?: string;
  opening?: { selection: ChatSelectionAnchor; text: string };
  sideChat?: boolean;
  onStarted?(task: BackgroundTask): void;
  initialFocus?: boolean;
  /** The report reader supplies the window, title and close controls. */
  inline?: boolean;
  /** Select a single host for this task's shared conversation and draft. */
  renderInline?: (content: ReactNode) => ReactNode;
  onSend?: () => void;
  Conversation: ComponentType<BackgroundTaskConversationProps>;
  connectChat?: ConnectBackgroundChat;
  /** Changes when the Service reports a task change for this chat. */
  revision: number;
  /** A control changed the task; the chat refreshes its cards. */
  onChanged?: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [detail, setDetail] = useState<BackgroundTaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [quote, setQuote] = useState<{ text: string } | null>(null);
  const [busy, setBusy] = useState<"send" | "stop" | "respond" | null>(null);
  const [reload, setReload] = useState(0);
  const [canonicalBrief, setBrief] = useState<BackgroundTaskMessage | null | undefined>(undefined);
  const pending = useRef(false);
  const sendOperation = useRef<{ text: string; id: string } | null>(null);
  const alive = useRef(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollBody, setScrollBody] = useState<HTMLDivElement | null>(null);
  const attachScrollBody = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setScrollBody(element);
  }, []);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    // In the reader, the shared chat scroll timeline drives both edges.
    if (!scrollBody || inline) return;
    const updateFade = () => {
      const { scrollTop, scrollHeight, clientHeight } = scrollBody;
      scrollBody.toggleAttribute("data-scrolled", scrollTop > 1);
      scrollBody.toggleAttribute("data-more", scrollHeight - scrollTop > clientHeight + 1);
    };
    updateFade();
    const observer = new ResizeObserver(updateFade);
    observer.observe(scrollBody);
    if (scrollBody.firstElementChild) observer.observe(scrollBody.firstElementChild);
    scrollBody.addEventListener("scroll", updateFade, { passive: true });
    return () => {
      observer.disconnect();
      scrollBody.removeEventListener("scroll", updateFade);
    };
  }, [scrollBody, inline]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    let current = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    alive.current = true;
    const load = async () => {
      try {
        const value = await getBackgroundTask(sessionKey, taskId, controller.signal);
        if (!current) return;
        setDetail(value);
        setError(null);
        if (LIVE.includes(value.task.status)) timer = setTimeout(() => void load(), 2000);
      } catch (cause) {
        if (current && !controller.signal.aborted) setError(errorText(t, cause));
      }
    };
    if (taskId) void load();
    return () => {
      current = false;
      alive.current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionKey, taskId, revision, reload, t]);

  const control = useCallback(
    async (
      kind: "send" | "stop" | "respond",
      value: BackgroundTaskControl,
      onAccepted?: () => void,
      operationId: string = crypto.randomUUID(),
    ) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(kind);
      setActionError(null);
      const rejectSend = () => {
        // A definite rejection can be retried as a new send. An unknown receipt keeps its ID.
        sendOperation.current = null;
        if (alive.current) {
          setActionError(t("backgroundTask.errors.BACKGROUND_TASK_SEND_REJECTED"));
          setReload((next) => next + 1);
          onChanged?.();
        }
      };
      try {
        const { task: updatedTask, delivered } = await controlBackgroundTask(
          sessionKey,
          taskId,
          operationId,
          value,
        );
        if (kind === "send" && delivered === "canceled") return rejectSend();
        onAccepted?.();
        if (!alive.current) return;
        setDetail((current) =>
          current && updatedTask.generation >= current.task.generation
            ? { ...current, task: updatedTask }
            : current,
        );
        setError(null);
        setReload((next) => next + 1);
        onChanged?.();
      } catch (cause) {
        if (
          kind === "send" &&
          (cause as { code?: string } | null)?.code === "BACKGROUND_TASK_SEND_REJECTED"
        ) {
          rejectSend();
        } else if (alive.current) setActionError(errorText(t, cause));
        if (kind === "respond") throw cause;
      } finally {
        pending.current = false;
        if (alive.current) setBusy(null);
      }
    },
    [sessionKey, taskId, t, onChanged],
  );

  const respond = async (entry: ChatPromptEntry, data: ChatPromptResponse) => {
    const requestId =
      "requestId" in entry && typeof entry.requestId === "string" ? entry.requestId : entry.id;
    if (data.choice !== undefined) {
      await control("respond", { action: "approval", requestId, choice: data.choice });
    } else {
      await control("respond", {
        action: "input",
        requestId,
        inputAction: data.action === "cancel" ? "cancel" : "submit",
        answers: data.action === "cancel" ? {} : data.answers || {},
      });
    }
  };

  const isInline = scrollBody?.parentElement?.hasAttribute("data-report-background");
  const focusInline = isInline && initialFocus && !!detail;
  useEffect(() => {
    if ((!opening && !focusInline) || !scrollBody) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [opening, focusInline, scrollBody]);

  const task = detail?.task;
  const isSideChat = !!(opening || sideChat || task?.selection);
  const excerptScope = taskId ? JSON.stringify(["backgroundChat", sessionKey, taskId]) : null;
  const excerpts = useChatExcerpts(excerptScope);
  const draftExcerpts = excerpts.filter((item) => !item.sent);
  const messages = detail?.messages ?? [];
  const brief =
    canonicalBrief === undefined
      ? messages[0]?.role === "user"
        ? messages[0]
        : null
      : canonicalBrief;
  const briefId = isSideChat ? canonicalBrief?.id : brief?.id;
  const when = (value: number | null) =>
    value ? new Date(value).toLocaleString(i18n.language) : "";
  const finished = task && !LIVE.includes(task.status);
  const sending = busy === "send";
  const stopping = busy === "stop" || task?.status === "stopping";
  const showStop = task && (stopping || sending || STOPPABLE.includes(task.status));
  const sendLabel = t("backgroundTask.send");
  const stopLabel = t(
    stopping
      ? "backgroundTask.stoppingAction"
      : sending
        ? "backgroundTask.sending"
        : "backgroundTask.stop",
  );
  const draft = message.trim();
  const canSend = Boolean(draft || draftExcerpts.length);
  const composerQuote = opening ?? quote;
  const sendDraft = async () => {
    if (!canSend || pending.current) return;
    onSend?.();
    const outgoing = formatChatAnnotations(
      quote ? prependChatQuote(draft, quote.text) : draft,
      draftExcerpts,
      t("excerpt.count", { count: draftExcerpts.length }),
    );
    const operation =
      sendOperation.current?.text === outgoing
        ? sendOperation.current
        : { text: outgoing, id: crypto.randomUUID() };
    sendOperation.current = operation;
    if (!opening)
      return control(
        "send",
        { action: "send", message: outgoing },
        () => {
          sendOperation.current = null;
          if (excerptScope) markExcerptsSent(excerptScope, draftExcerpts);
          if (alive.current) {
            setMessage((current) => (current.trim() === draft ? "" : current));
            setQuote((current) => (current === quote ? null : current));
          }
        },
        operation.id,
      );
    pending.current = true;
    setBusy("send");
    setActionError(null);
    try {
      const result = await startBackgroundChat(
        sessionKey,
        operation.id,
        opening.selection,
        opening.text,
        outgoing,
      );
      if (alive.current) onStarted?.(result.task);
    } catch (cause) {
      if (alive.current) setActionError(errorText(t, cause));
    } finally {
      pending.current = false;
      if (alive.current) setBusy(null);
    }
  };
  const subtitle = task
    ? [
        t(`backgroundTask.status.${task.status}`),
        t("backgroundTask.runtime", { runtime: task.runtime }),
        task.generation > 1 ? t("backgroundTask.run", { n: task.generation }) : "",
        task.startedAt ? t("backgroundTask.startedAt", { time: when(task.startedAt) }) : "",
        task.finishedAt ? t("backgroundTask.finishedAt", { time: when(task.finishedAt) }) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  const fileLinks = detail?.files
    .filter((file) => file.url)
    .map((file) => `- [${file.name.replace(/[\\[\]]/gu, "\\$&")}](${file.url})`)
    .join("\n");

  const footer =
    task || opening ? (
      <div
        className={`chat-surface chat-composer${inline ? "" : ` ${styles.composer}`}`}
        data-chat-composer
      >
        {actionError && (
          <p className={styles.error} role="alert">
            {actionError}
          </p>
        )}
        {excerptScope && scrollBody && (
          <ChatSelectionTools scope={excerptScope} items={excerpts} scrollContainer={scrollBody} />
        )}
        {composerQuote && (
          <ChatComposerQuote
            text={composerQuote.text}
            onRemove={opening ? undefined : () => setQuote(null)}
          />
        )}
        <ChatComposerTextarea
          ref={inputRef}
          rows={2}
          value={message}
          placeholder={t(isSideChat ? "excerpt.question" : "backgroundTask.supplementPlaceholder")}
          aria-label={t(isSideChat ? "excerpt.question" : "backgroundTask.supplementPlaceholder")}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              sendDraft();
            }
          }}
        />
        <div className="chat-composer__bar">
          <div className="chat-composer__right">
            {showStop ? (
              <button
                type="button"
                className="chat-iconbtn chat-send chat-stop"
                disabled={busy !== null || stopping}
                aria-label={stopLabel}
                title={stopLabel}
                aria-busy={stopping || sending}
                onClick={() => void control("stop", { action: "cancel" })}
              >
                <IconStop />
              </button>
            ) : (
              <button
                type="button"
                className="chat-iconbtn chat-send"
                disabled={busy !== null || !canSend}
                aria-label={sendLabel}
                title={sendLabel}
                onClick={sendDraft}
              >
                <IconSend />
              </button>
            )}
          </div>
        </div>
      </div>
    ) : undefined;
  const initialBody = opening && !error;
  const body = (
    <div className={styles.body} data-tone={task ? backgroundTaskTone(task.status) : undefined}>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {!opening && !detail && !error ? (
        <p className={styles.muted}>{t("backgroundTask.loading")}</p>
      ) : null}
      {detail?.queueReason && task?.status === "queued" ? (
        <p className={styles.muted}>
          {t("backgroundTask.queueReason", { reason: detail.queueReason })}
        </p>
      ) : null}
      {detail?.queuedFollowUps ? (
        <p className={styles.hint} role="status">
          {t("backgroundTask.queuedFollowUps", { count: detail.queuedFollowUps })}
        </p>
      ) : null}
      {detail ? (
        <section className={styles.section} aria-label={t("backgroundTask.progress")}>
          {brief && !isSideChat && (
            <article className={styles.message} data-role="user">
              <header className={styles.messageHead}>
                <span>{t("backgroundTask.brief")}</span>
                <time>{when(brief.at)}</time>
              </header>
              <ChatMarkdown className="chat-md" text={brief.text} />
            </article>
          )}
          {detail.interaction && <p className={styles.hint}>{t("backgroundTask.waitingHint")}</p>}
          <div className={styles.conversation}>
            <Conversation
              sessionKey={sessionKey}
              taskId={taskId}
              detail={detail}
              briefId={briefId}
              setBrief={setBrief}
              excerptScope={excerptScope ?? undefined}
              refreshKey={`${revision}:${reload}:${detail.task.generation}:${detail.task.status}:${messages.length > 0}`}
              scrollRef={scrollRef}
              agentName={agentName}
              respond={respond}
              connect={connectChat}
              quote={(text) => {
                if (!text.trim()) return;
                setQuote({ text: text.trim() });
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
            />
          </div>
          {!messages.length && <p className={styles.muted}>{t("backgroundTask.noMessages")}</p>}
        </section>
      ) : null}
      {fileLinks ? (
        <section className={styles.section}>
          <h3 className={styles.heading}>{t("backgroundTask.files")}</h3>
          <ChatMarkdown className="chat-md" text={fileLinks} />
        </section>
      ) : null}
      {finished && !isSideChat ? (
        <p className={styles.muted}>{t("backgroundTask.continueHint")}</p>
      ) : null}
    </div>
  );
  const content = inline ? (
    <div className={`chat-surface ${styles.inline}`} data-report-background>
      <div
        ref={attachScrollBody}
        className={`chat-thread ${styles.inlineBody}${initialBody ? ` ${styles.initialBody}` : ""}`}
      >
        {body}
      </div>
      <ScrollBlur className="chat-thread-blur" />
      {footer}
    </div>
  ) : (
    <Modal
      open
      title={
        isSideChat ? (
          <ChatAgentTitle name={agentName} context={t("excerpt.background")} />
        ) : (
          task?.title || t("backgroundTask.detailTitle")
        )
      }
      subtitle={subtitle}
      width={920}
      onClose={onClose}
      className={`chat-surface ${styles.panel}${isSideChat ? ` ${styles.sideChat}` : ""}`}
      initialFocus={initialFocus}
      bodyRef={attachScrollBody}
      bodyClassName={initialBody ? styles.initialBody : styles.scrollBody}
      footer={footer}
    >
      {body}
    </Modal>
  );
  // The small report window may clip its contents. Position popups in the reader's focus scope.
  const popupContainer =
    (isInline && scrollBody?.closest<HTMLElement>('[data-modal-variant="reader"]')) ||
    scrollBody?.parentElement ||
    null;
  return (
    <ChatPopupContainerContext.Provider value={popupContainer}>
      {inline && renderInline ? renderInline(content) : content}
    </ChatPopupContainerContext.Provider>
  );
}
