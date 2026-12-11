import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ChatFileLabel } from "../../../app/manage-ui/src/components/ChatFileButton";
import ChatPlanDock from "../../../app/manage-ui/src/components/ChatPlanDock";
import { RuntimeResumeNotice } from "../../../app/manage-ui/src/components/RuntimeFeatureNotice";
import {
  IconClip,
  IconMic,
  IconRemoveAttachment,
  IconSend,
  IconStop,
} from "../../../app/manage-ui/src/pages/chatIcons";
import { IconQuote } from "../../../app/manage-ui/src/pages/ChatMessageActions";
import ChatComposerTextarea from "../../../app/manage-ui/src/pages/ChatComposerTextarea";
import type { GroupDraftText } from "../../../app/manage-ui/src/lib/groupMentions";
import groupStyles from "../../../app/manage-ui/src/pages/GroupChatPanel.module.css";
import glass from "../../../app/manage-ui/src/pages/immersive/ImmersiveChat.module.css";
import taskStyles from "../../../app/manage-ui/src/pages/chat-background-task/BackgroundTaskModal.module.css";
import { GroupField } from "./GroupField";
import { ComposerControls, useSlashMenu } from "./Menus";
import {
  members,
  sampleBackdrop,
  sampleVideo,
  type Attachment,
  type Quote,
  type QueuedMessage,
  type Scene,
} from "./scenes";

const planSteps = [
  { content: "梳理聊天输入框现有状态", status: "completed" },
  { content: "核对宽窄布局与视觉间距", status: "in_progress" },
  { content: "记录需要调整的组件", status: "pending" },
];

function initialDraft(scene: Scene): GroupDraftText {
  if (scene.mention === "token") {
    const member = members[0];
    const handle = `@${member.handle}`;
    return {
      text: `${handle} 请检查附件预览。`,
      mentions: [{ start: 0, end: handle.length, memberId: member.id }],
    };
  }
  return { text: scene.mention === "menu" ? "@" : (scene.draft ?? ""), mentions: [] };
}

function QuoteBar({
  quote,
  mode,
  onRemove,
}: {
  quote: Quote;
  mode: Scene["mode"];
  onRemove(): void;
}) {
  const { t } = useTranslation();
  const immersive = mode === "immersive";
  const group = mode === "group";
  const removeTitle = t(group ? "groupChat.reply.cancel" : "chat.removeQuote");
  const text = quote.text.length > 300 ? `${quote.text.slice(0, 300)}…` : quote.text;
  const images = Boolean(quote.images?.length) && (
    <span className={group ? groupStyles.quoteImages : "chat-quote-images"}>
      {quote.images?.map((item) => (
        <img
          key={item.id}
          className={group ? groupStyles.quoteThumb : "chat-quote-image"}
          src={item.url}
          alt={item.name}
        />
      ))}
    </span>
  );
  return (
    <div className={immersive ? glass.quoteBar : "chat-quote-bar"}>
      <IconQuote className={immersive ? `chat-quote-icon ${glass.quoteIco}` : "chat-quote-icon"} />
      {!group && images}
      <span
        className={
          immersive
            ? glass.quoteText
            : group
              ? `chat-quote-bar__text ${groupStyles.replyPreview}`
              : "chat-quote-bar__text"
        }
        title={quote.text.length > 600 ? `${quote.text.slice(0, 600)}…` : quote.text}
      >
        {group ? (
          <>
            <strong>{t("groupChat.reply.to", { name: quote.member })}</strong>
            <span className={groupStyles.quotePreview}>
              {images}
              <span className={groupStyles.quoteExcerpt}>{text}</span>
            </span>
          </>
        ) : (
          text
        )}
      </span>
      <button
        type="button"
        className={`chat-quote-bar__x${immersive ? ` ${glass.quoteX}` : ""}`}
        title={removeTitle}
        aria-label={removeTitle}
        onClick={onRemove}
      >
        <IconRemoveAttachment />
      </button>
    </div>
  );
}

function AttachmentRow({
  files,
  mode,
  onRemove,
  onOpen,
}: {
  files: Attachment[];
  mode: Scene["mode"];
  onRemove(id: string): void;
  onOpen(file: Attachment): void;
}) {
  const { t } = useTranslation();
  const immersive = mode === "immersive";
  const group = mode === "group";
  return (
    <div
      className={`chat-att-row--pending ${immersive ? glass.pendRow : `chat-att-row${group ? ` ${groupStyles.pendingFiles}` : ""}`}`}
    >
      {files.map((file) => {
        const thumbnail = file.kind === "image" || (!group && file.kind === "video");
        const className = thumbnail
          ? immersive
            ? glass.pendChip
            : "chat-att-chip"
          : "chat-att-chip chat-att-chip--file";
        const title =
          file.status === "uploading"
            ? t("groupChat.attach.uploading", { name: file.name })
            : file.status === "error"
              ? t("groupChat.attach.failed")
              : file.name;
        return (
          <div key={file.id} className={className} title={title} data-status={file.status}>
            {file.kind === "image" ? (
              <img src={file.url} alt={file.name} />
            ) : thumbnail ? (
              <video
                src={file.url}
                poster={file.url === sampleVideo ? sampleBackdrop : undefined}
                preload="metadata"
                muted
                playsInline
                aria-label={file.name}
              />
            ) : group ? (
              <span className="chat-att-chip__open">
                <ChatFileLabel name={file.name} />
              </span>
            ) : (
              <button
                type="button"
                className="chat-att-chip__open"
                title={file.name}
                onClick={() => onOpen(file)}
              >
                <ChatFileLabel name={file.name} />
              </button>
            )}
            <button
              type="button"
              className="chat-att-x"
              aria-label={`${t("common.remove")} ${file.name}`}
              title={t("common.remove")}
              onClick={() => onRemove(file.id)}
            >
              {file.kind === "image" || (!group && file.kind === "video") ? (
                <IconRemoveAttachment />
              ) : (
                <span aria-hidden="true">×</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Queue({
  entries,
  scene,
  onEdit,
  onSteer,
  onRemove,
  onClear,
}: {
  entries: QueuedMessage[];
  scene: Scene;
  onEdit(entry: QueuedMessage): void;
  onSteer(entry: QueuedMessage): void;
  onRemove(id: string): void;
  onClear(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="chat-queue">
      {entries.map((entry, index) => (
        <div className="chat-queue__chip" key={entry.id}>
          <span className="chat-queue__idx">{index + 1}</span>
          <button
            type="button"
            className="chat-queue__text"
            title={t("chat.queueEditHint")}
            onClick={() => onEdit(entry)}
          >
            {entry.text.length > 200 ? `${entry.text.slice(0, 200)}…` : entry.text || "📎"}
            {Boolean(entry.attachments?.length) && (
              <span className="chat-queue__att">📎{entry.attachments?.length}</span>
            )}
          </button>
          {scene.steer && !entry.attachments?.length && (
            <button type="button" className="chat-queue__steer" onClick={() => onSteer(entry)}>
              {t("chat.queueSteer")}
            </button>
          )}
          <button
            type="button"
            className="chat-queue__x"
            aria-label={t("common.remove")}
            title={t("common.remove")}
            onClick={() => onRemove(entry.id)}
          >
            <IconRemoveAttachment />
          </button>
        </div>
      ))}
      {scene.reconnecting && (
        <span className="chat-queue__pending">{t("chat.queuePendingReconnect")}</span>
      )}
      {entries.length >= 2 && (
        <button type="button" className="chat-queue__clear" onClick={onClear}>
          {t("chat.queueClearAll")}
        </button>
      )}
    </div>
  );
}

export function ComposerSample({ scene }: { scene: Scene }) {
  const { t } = useTranslation();
  const immersive = scene.mode === "immersive";
  const group = scene.mode === "group";
  const task = scene.mode === "background";
  const [draft, setDraft] = useState(() => initialDraft(scene));
  const [quote, setQuote] = useState(scene.quote);
  const [files, setFiles] = useState(scene.attachments ?? []);
  const [queue, setQueue] = useState(scene.queue ?? []);
  const [running, setRunning] = useState(Boolean(scene.running));
  const [listening, setListening] = useState(scene.mic === "listening");
  const [plan, setPlan] = useState(scene.plan);
  const [notice, setNotice] = useState("");
  const [popoverHeight, setPopoverHeight] = useState(0);
  const composer = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const objectUrls = useRef<string[]>([]);
  const statusId = useId();
  const setText = (text: string) => setDraft({ text, mentions: [] });
  const slash = useSlashMenu(scene, draft.text, setText);
  const canAttach = !task && !scene.noAttachments && !scene.closed && !scene.noSession;
  const canSend =
    !scene.blocked &&
    !scene.closed &&
    !scene.noSession &&
    !scene.stopping &&
    !files.some((file) => file.status) &&
    Boolean(draft.text.trim() || files.length);
  const writerHint = scene.writerHint && t(`chat.${scene.writerHint}`);
  const normalPlaceholder = task
    ? t("backgroundTask.supplementPlaceholder")
    : immersive
      ? t("chat.immersivePlaceholder")
      : t("chat.composerPlaceholder", { name: "Gemini" });
  const placeholder =
    writerHint ||
    (running && t(`chat.${scene.placeholder ?? "composerQueue"}`)) ||
    normalPlaceholder;
  const sendTitle = t(
    task
      ? "backgroundTask.send"
      : group
        ? "groupChat.send"
        : immersive
          ? "chat.immersiveSend"
          : "chat.send",
  );
  const stopTitle = t(
    task
      ? scene.stopping
        ? "backgroundTask.stoppingAction"
        : "backgroundTask.stop"
      : group
        ? scene.stopping
          ? "groupChat.stopState.requesting"
          : "groupChat.stop"
        : "chat.stopGenerating",
  );

  useEffect(
    () => () =>
      objectUrls.current.forEach((url) => {
        URL.revokeObjectURL(url);
      }),
    [],
  );

  useLayoutEffect(() => {
    const field = textarea.current;
    if (scene.id === "overflow" && field)
      field.scrollTop = (field.scrollHeight - field.clientHeight) / 2;
  }, [scene.id]);

  // The app floats slash and mention menus above the composer. Reserve that space in the review grid.
  useLayoutEffect(() => {
    const node = composer.current;
    if (!node) return;
    let popup: HTMLElement | null = null;
    const measure = () => setPopoverHeight(popup ? popup.offsetHeight + 10 : 0);
    const resize = new ResizeObserver(measure);
    const update = () => {
      const next = node.querySelector<HTMLElement>("[data-preview-floating]");
      if (next === popup) return;
      resize.disconnect();
      popup = next;
      if (popup) resize.observe(popup);
      measure();
    };
    const mutations = new MutationObserver(update);
    mutations.observe(node, { childList: true, subtree: true });
    update();
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);

  function addFiles(list: FileList) {
    const picked = Array.from(list, (file) => {
      const kind = file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("video/")
          ? "video"
          : file.type === "application/pdf"
            ? "pdf"
            : "file";
      const url = kind === "image" || kind === "video" ? URL.createObjectURL(file) : undefined;
      if (url) objectUrls.current.push(url);
      return { id: crypto.randomUUID(), name: file.name, kind, url } satisfies Attachment;
    });
    setFiles((current) => [...current, ...picked]);
  }

  function submit() {
    if (!canSend) return;
    if (running && !group && !task) {
      if (scene.steer && !files.length) setNotice("已在示例中补充到当前这轮。");
      else {
        setQueue((entries) => [
          ...entries,
          { id: crypto.randomUUID(), text: draft.text, attachments: files },
        ]);
        setNotice("已加入示例队列。");
      }
    } else {
      setRunning(true);
      setNotice("示例消息已发送。");
    }
    setText("");
    setQuote(undefined);
    setFiles([]);
  }

  function removeQueued(id: string) {
    setQueue((entries) => entries.filter((entry) => entry.id !== id));
  }

  function editQueued(entry: QueuedMessage) {
    setText(entry.text);
    setFiles(entry.attachments ?? []);
    removeQueued(entry.id);
    textarea.current?.focus({ preventScroll: true });
  }

  const composerClass = immersive
    ? `${glass.composer} ${glass.fallback}`
    : `chat-composer${group ? ` ${groupStyles.composer}` : task ? ` ${taskStyles.composer}` : ""}`;
  return (
    <div
      className={`review-stage chat-surface${immersive ? " review-stage--immersive" : ""}${task ? " review-stage--task" : ""}`}
      style={{ "--review-menu-height": `${popoverHeight}px` } as CSSProperties}
    >
      {immersive && <img className="review-backdrop" src={sampleBackdrop} alt="" />}
      {plan && (
        <ChatPlanDock
          entries={planSteps}
          expanded={plan === "expanded"}
          onToggle={() => setPlan(plan === "expanded" ? "folded" : "expanded")}
          onDismiss={() => setPlan(undefined)}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
      <div
        className={composerClass}
        ref={composer}
        data-chat-composer
        onDragOver={canAttach ? (event) => event.preventDefault() : undefined}
        onDrop={
          canAttach
            ? (event) => {
                event.preventDefault();
                addFiles(event.dataTransfer.files);
              }
            : undefined
        }
      >
        {slash.menu}
        {queue.length > 0 && (
          <Queue
            entries={queue}
            scene={scene}
            onEdit={editQueued}
            onRemove={removeQueued}
            onClear={() => setQueue([])}
            onSteer={(entry) => {
              removeQueued(entry.id);
              setNotice("已在示例中补充到当前这轮。");
            }}
          />
        )}
        {scene.resumeUnavailable && <RuntimeResumeNotice />}
        {immersive && writerHint && (
          <div role="status" className={draft.text ? glass.writerHint : glass.writerHintEmpty}>
            {writerHint}
          </div>
        )}
        {quote && <QuoteBar quote={quote} mode={scene.mode} onRemove={() => setQuote(undefined)} />}
        {files.length > 0 && (
          <AttachmentRow
            files={files}
            mode={scene.mode}
            onOpen={(file) => setNotice(`示例附件：${file.name}`)}
            onRemove={(id) => setFiles((current) => current.filter((file) => file.id !== id))}
          />
        )}
        {group ? (
          <GroupField scene={scene} value={draft} onChange={setDraft} onSubmit={submit} />
        ) : (
          <ChatComposerTextarea
            className={immersive ? glass.input : undefined}
            ref={textarea}
            value={draft.text}
            placeholder={placeholder}
            aria-label={task ? normalPlaceholder : "消息草稿"}
            disabled={scene.noSession}
            aria-describedby={!immersive && writerHint ? statusId : undefined}
            rows={immersive || task ? 2 : undefined}
            onChange={(event) => slash.updateDraft(event.target.value)}
            onPaste={
              canAttach
                ? (event) => {
                    if (event.clipboardData.files.length > 0) {
                      event.preventDefault();
                      addFiles(event.clipboardData.files);
                    }
                  }
                : undefined
            }
            onKeyDown={(event) => {
              if (slash.onKeyDown(event) || event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
          />
        )}
        {!immersive && writerHint && (
          <div
            id={statusId}
            role="status"
            className={`chat-composer__writer-status${draft.text ? "" : " is-empty"}`}
          >
            {writerHint}
          </div>
        )}
        {!task && (
          <input
            type="file"
            ref={upload}
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files) addFiles(event.target.files);
              event.target.value = "";
            }}
          />
        )}
        <div className={immersive ? glass.bar : "chat-composer__bar"}>
          {!group && !task && <ComposerControls scene={scene} />}
          <div className={immersive ? glass.barRight : "chat-composer__right"}>
            {immersive && (
              <button
                type="button"
                className={`${glass.iconBtn}${listening ? ` ${glass.iconBtnActive}` : ""}`}
                disabled={scene.mic === "unavailable"}
                aria-pressed={listening}
                title={t(
                  scene.mic === "unavailable"
                    ? "chat.sttUnsupported"
                    : listening
                      ? "chat.stopTalk"
                      : "chat.startTalk",
                )}
                onClick={() => setListening((active) => !active)}
              >
                <IconMic />
              </button>
            )}
            {!task && !scene.noAttachments && (
              <button
                type="button"
                className={immersive ? glass.iconBtn : "chat-iconbtn"}
                disabled={!canAttach}
                title={t(immersive ? "chat.attachImage" : "chat.attachFile")}
                onClick={() => upload.current?.click()}
              >
                <IconClip />
              </button>
            )}
            <button
              type="button"
              className={
                immersive
                  ? `${glass.send}${running ? ` ${glass.stop}` : ""}`
                  : `chat-iconbtn chat-send${running ? " chat-stop" : ""}`
              }
              title={running ? stopTitle : sendTitle}
              aria-label={running ? stopTitle : sendTitle}
              aria-busy={scene.stopping || undefined}
              disabled={running ? scene.stopping : !canSend}
              onClick={
                running
                  ? () => {
                      setRunning(false);
                      setNotice("已停止示例生成。");
                    }
                  : submit
              }
            >
              {running ? <IconStop /> : <IconSend />}
            </button>
          </div>
        </div>
      </div>
      {notice && (
        <p className="review-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
