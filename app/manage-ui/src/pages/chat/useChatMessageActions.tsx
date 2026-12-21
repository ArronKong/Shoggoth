// Extracted useChatMessageActions domain hook from ChatPageApp.
import { useEffect,type MouseEvent as ReactMouseEvent } from "react";
import { resumeChatAfterSummaryTimeout } from "../../api/client";
import { type NativePageArtifactPart } from "../../lib/chatUiContent";
import {
PAGE_QUOTE_MIME_TYPE,retryChatAttachments,type ChatAttachment
} from "../../lib/chatRuntime";
import ChatRecoveryActions,{ chatRecoveryCode,chatRecoveryCopy,type ChatRecoveryAction } from "../../components/ChatRecoveryActions";
import {
forkEditorDraft,shouldApplySessionResult
} from "../chat-session-advanced/sessionAdvancedModel";
import { isScheduledCronUserMessage } from "../../lib/chatMessageVisibility";
import {
supportsContextCompactionResume,supportsPageQuote,supportsStructuredContinuation
} from "./chatCapabilities";
import {
forkSessionAtEntry
} from "../../api/client";


import {
ChatMsg,activityOwnerOf,agentOf,hasPendingTrackedSend,msgText,PINNED_PREFIX,writeIdSet,normalize,Group,isErrorTurn,groupSnippet,groupQuoteText,MessageAttachment,chatMessageMenuTarget,
groupQuotePayload,
continuationMessageReference,messageMedia,
attachmentQuoteText
} from "./chatMessageModel";


export interface UseChatMessageActionsParams {
  getDeferredDerived: () => { footerActivityFor: any; activityByOwner: any; keyedShownGroups: any; groupInternalKeys: any };
  activeKeyRef: any;
  sendController: any;
  inFlightRef: any;
  messages: any;
  recentSendRef: any;
  sendChatMessage: any;
  setToast: any;
  t: any;
  activeBackendDescriptor: any;
  activeAgentId: any;
  chatBackendDescriptors: any;
  activeBackend: any;
  activeCaps: any;
  startingContextRecoveries: any;
  activeKey: any;
  setStartingContextRecoveries: any;
  i18n: any;
  loadHistory: any;
  messagesRef: any;
  historyPager: any;
  prepareHistoryMessages: any;
  inputRef: any;
  restoredRecoveryRef: any;
  setInput: any;
  setComposerAttachments: any;
  immersiveRef: any;
  immersiveModelButtonRef: any;
  modelButtonRef: any;
  setModelRecovery: any;
  focusComposer: any;
  nativeModelSelectionDisabled: any;
  usesRuntimeModelPicker: any;
  canDispatchComposerMessage: any;
  pinnedIds: Set<string>;
  setPinnedIds: any;
  groups: any;
  setPinNavIndex: any;
  setPinnedOnly: any;
  setMenu: any;
  setQuote: any;
  visibleComposerEl: any;
  backendOfSession: any;
  capabilitiesForSession: any;
  cancelInitialScroll: any;
  groupRefs: any;
  activeGroupIdRef: any;
  active: any;
  menu: any;
  sessionsRef: any;
  forkRequestEpochRef: any;
  ensureSessionRow: any;
  openSession: any;
  draftsRef: any;
  composerRef: any;
}

export function useChatMessageActions(params: UseChatMessageActionsParams) {
  const {
    getDeferredDerived,
    activeKeyRef,
    sendController,
    inFlightRef,
    messages,
    recentSendRef,
    sendChatMessage,
    setToast,
    t,
    activeBackendDescriptor,
    activeAgentId,
    chatBackendDescriptors,
    activeBackend,
    activeCaps,
    startingContextRecoveries,
    activeKey,
    setStartingContextRecoveries,
    i18n,
    loadHistory,
    messagesRef,
    historyPager,
    prepareHistoryMessages,
    inputRef,
    restoredRecoveryRef,
    setInput,
    setComposerAttachments,
    immersiveRef,
    immersiveModelButtonRef,
    modelButtonRef,
    setModelRecovery,
    focusComposer,
    nativeModelSelectionDisabled,
    usesRuntimeModelPicker,
    canDispatchComposerMessage,
    pinnedIds,
    setPinnedIds,
    groups,
    setPinNavIndex,
    setPinnedOnly,
    setMenu,
    setQuote,
    visibleComposerEl,
    backendOfSession,
    capabilitiesForSession,
    cancelInitialScroll,
    groupRefs,
    activeGroupIdRef,
    active,
    menu,
    sessionsRef,
    forkRequestEpochRef,
    ensureSessionRow,
    openSession,
    draftsRef,
    composerRef,
  } = params;

  // Re-send the user message that preceded a failed assistant turn (the error
  // bubble's ↻). Locates the failed turn in the raw thread, walks back to the
  // nearest user text, and sends it again as a fresh turn.
  const retryErrorGroup = (g: Group) => {
    const key = activeKeyRef.current;
    if (!key || !sendController.retry(key, () => true) || inFlightRef.current.has(key) || hasPendingTrackedSend(key)) return;
    const first = g.msgs[0];
    let idx = messages.findIndex(
      (m: any) => (first.id ? m.id === first.id : m.ts === first.ts && msgText(m) === msgText(first)),
    );
    if (idx < 0) idx = messages.length;
    for (let i = idx - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === "user") {
        const txt = msgText(m);
        if (isScheduledCronUserMessage(m, txt)) break;
        const atts = m.retryAttachments?.length ? m.retryAttachments
          : m.nativeAttachments?.length ? m.nativeAttachments : retryChatAttachments(m.images ?? []);
        if (txt || atts.length) {
          recentSendRef.current.delete(key); // explicit retry = a real new turn; opt out of double-fire dedup
          void sendChatMessage(txt, atts, false, txt);
          return;
        }
      }
    }
    setToast({ text: t("chat.retryNoSource"), kind: "error" });
    setTimeout(() => setToast(null), 2200);
  };
  const renderErrorRecovery = (
    group: Group,
    message: ChatMsg,
    derivedActivity?: { footerActivityFor: (group: Group, message?: ChatMsg) => any; activityByOwner: Map<string, any> },
  ) => {
    const { footerActivityFor, activityByOwner } = derivedActivity ?? getDeferredDerived();
    const code = chatRecoveryCode(message.errorCode, !!message.contextRecoverySourceRunId);
    if (!code || activeBackendDescriptor?.surfaces.agentHarness !== true || message.pending || message.automation === "cron"
      || (message.role !== "system" && !isErrorTurn(message))) return null;
    const activity = footerActivityFor(group, message) ?? activityByOwner.get(activityOwnerOf(message));
    const runId = message.nativeRunId ?? message.activityRunId ?? activity?.runId;
    const canCompact = !!message.canCompactAndContinue && !!runId && !!activeAgentId
      && supportsContextCompactionResume(chatBackendDescriptors, activeBackend, activeCaps);
    const compactPending = !!runId && startingContextRecoveries.has(runId);
    const act = async (action: ChatRecoveryAction) => {
      if (!activeKey || activeKeyRef.current !== activeKey) return;
      if (action === "compact") {
        if (!canCompact || !runId || !activeAgentId || compactPending) return;
        setStartingContextRecoveries((current: any) => new Set(current).add(runId));
        try {
          await resumeChatAfterSummaryTimeout(activeBackend, activeAgentId, activeKey, runId);
        } catch (error) {
          if (activeKeyRef.current === activeKey) {
            const copy = chatRecoveryCopy(i18n.language);
            const reason = (error as { code?: string } | null)?.code;
            setToast({ text: reason === "SESSION_BUSY" ? copy.compactBusy : copy.compactUnavailable, kind: "error" });
            setTimeout(() => setToast(null), 3200);
          }
        } finally {
          if (activeKeyRef.current === activeKey) await loadHistory(activeKey, { refresh: true });
          setStartingContextRecoveries((current: any) => {
            const next = new Set(current);
            next.delete(runId);
            return next;
          });
        }
        return;
      }
      const ordinaryUser = (item: ChatMsg) => item.role === "user" && !item.promptResponse && !isScheduledCronUserMessage(item, msgText(item));
      const operation = message.idempotencyKey;
      const originalRunId = message.contextRecoverySourceRunId ?? runId;
      const matchesOriginal = (item: ChatMsg) => ordinaryUser(item) && ((originalRunId && item.nativeRunId === originalRunId)
        || (operation && (item.localSendId === operation || item.idempotencyKey === operation)));
      let source = messagesRef.current.find(matchesOriginal);
      let historyUnavailable = false;
      if (!source && (runId || operation) && !message.recoveryDraftRestored && historyPager.hasMore) {
        try {
          const original = await historyPager.findEarlier(activeKey, (row: any) => Boolean(matchesOriginal(normalize(row))));
          if (original && activeKeyRef.current === activeKey) {
            [source] = await prepareHistoryMessages(activeKey, [original]);
          }
        } catch { historyUnavailable = true; }
        if (activeKeyRef.current !== activeKey) return;
      }
      if (!runId && !operation) {
        const index = messages.findIndex((item: any) => item === message || (message.id && item.id === message.id)
          || (message.actionId && item.actionId === message.actionId));
        if (index >= 0) source = messages.slice(0, index).reverse().find(ordinaryUser);
      }
      if (source) {
        const original = msgText(source);
        const draft = inputRef.current;
        const identity = runId || operation || source.id || source.actionId || source;
        const alreadyEditing = restoredRecoveryRef.current?.key === activeKey && restoredRecoveryRef.current.source === identity;
        if (original && !alreadyEditing && draft !== original && !draft.endsWith("\n\n" + original)) {
          const next = draft.trim() ? draft + "\n\n" + original : original;
          inputRef.current = next;
          setInput(next);
        }
        const attachments = source.retryAttachments?.length ? source.retryAttachments
          : source.nativeAttachments?.length ? source.nativeAttachments : retryChatAttachments(source.images ?? []);
        if (!alreadyEditing && attachments.length) setComposerAttachments((current: any) => [...current, ...attachments.filter((item: any) =>
          !current.some((existing: any) => existing.id === item.id || (item.nativeRef && existing.nativeRef?.id === item.nativeRef.id)
            || (item.dataUrl && existing.dataUrl === item.dataUrl && existing.name === item.name)))]);
        restoredRecoveryRef.current = { key: activeKey, source: identity };
      } else if (!message.recoveryDraftRestored) {
        const copy = chatRecoveryCopy(i18n.language);
        setToast({ text: historyUnavailable ? copy.readFailed : copy.missing, kind: "error" });
        setTimeout(() => setToast(null), 3200);
      }
      if (action === "model") {
        const button = (immersiveRef.current ? immersiveModelButtonRef : modelButtonRef).current;
        if (button && !button.disabled) {
          setModelRecovery(message.requiredInputTokens === undefined ? null : { key: activeKey, tokens: message.requiredInputTokens });
          if (button.getAttribute("aria-expanded") !== "true") button.click();
        }
      } else focusComposer(inputRef.current.length);
    };
    return <ChatRecoveryActions code={code} detail={message.errorMessage ?? msgText(message)} technicalCode={message.errorCode}
      onAction={act} canCompactAndContinue={canCompact} compactPending={compactPending}
      canPickModel={!nativeModelSelectionDisabled && usesRuntimeModelPicker} modelLimitKnown={message.requiredInputTokens !== undefined} />;
  };
  const compactContext = () => {
    const key = activeKeyRef.current;
    if (!key || !canDispatchComposerMessage(key)) return;
    void sendChatMessage("/compact", [], "button");
  };
  // Toggle the group's saved pin, or pin its first actionable message — persisted per session.
  // On add, jump the carousel to the just-pinned item (its thread-order position
  // among the pinned groups) so the bar reflects what you pinned.
  const pinGroup = (g: Group) => {
    const key = activeKeyRef.current;
    if (!key) return;
    const id = g.msgs.find((m) => m.actionId && pinnedIds.has(m.actionId))?.actionId
      ?? g.msgs.find((m) => m.actionId)?.actionId;
    if (!id) return;
    const adding = !pinnedIds.has(id);
    const n = new Set(pinnedIds);
    if (adding) n.add(id);
    else n.delete(id);
    setPinnedIds(n);
    writeIdSet(PINNED_PREFIX, key, n);
    if (adding) {
      const pos = groups.filter((gg: any) => gg.msgs.some((m: any) => m.actionId && n.has(m.actionId))).findIndex((gg: any) => gg.msgs.some((m: any) => m.actionId === id));
      if (pos >= 0) setPinNavIndex(pos);
    } else if (n.size === 0) {
      setPinnedOnly(false); // last pin gone → don't strand the thread in a now-toggle-less pinned-only view
    }
  };
  // Unpin a specific id (the pin carousel's × button).
  const unpinId = (id: string) => {
    const key = activeKeyRef.current;
    if (!key) return;
    const n = new Set(pinnedIds);
    n.delete(id);
    setPinnedIds(n);
    writeIdSet(PINNED_PREFIX, key, n);
    if (n.size === 0) setPinnedOnly(false);
  };
  // Quote a group: stash the FULL visible text (prepended as a `> ` blockquote on
  // send) and focus the composer. R152 前只发 200 字快照当指针（赌原文还在模型上下文
  // 里）；会话被 reset/压缩后指针悬空、模型接不上（Maya topic-3 事故），改为全文随发。
  // R154：优先取右键落点的那条气泡（part）→ 那条消息 → 整组，逐级回退——组是渲染
  // 归并的产物，用户引用的语义单位是气泡。
  const quoteGroup = (g: Group, msgIndex?: number, partIndex?: number, attachmentTarget?: MessageAttachment) => {
    const { text, media } = groupQuotePayload(g, msgIndex, partIndex, attachmentTarget);
    setMenu(null);
    const key = activeKeyRef.current;
    if ((!text && !media.length) || !key) return;
    setQuote({ key, text: text || attachmentQuoteText(media), media });
    requestAnimationFrame(() => visibleComposerEl()?.focus());
  };
  const quotePage = ({ key, part }: { key: string; part: Pick<NativePageArtifactPart, "pageId" | "revision" | "title"> }) => {
    setMenu(null);
    if (activeKeyRef.current !== key || !supportsPageQuote(chatBackendDescriptors, backendOfSession(key), capabilitiesForSession(key))) return;
    const attachment: ChatAttachment = {
      id: crypto.randomUUID(), name: part.title, mimeType: PAGE_QUOTE_MIME_TYPE,
      kind: "file", dataUrl: "", pageQuote: part.pageId, pageRevision: part.revision,
    };
    setQuote({ key, text: part.title, media: [{ kind: "file", name: part.title, original: attachment }] });
    requestAnimationFrame(() => visibleComposerEl()?.focus());
  };
  // Scroll a pinned message into view (the carousel thumbnail click).
  const scrollToMessage = (id: string) => {
    cancelInitialScroll();
    groupRefs.current.get(id)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  // Jump to the message a quote refers to — best-effort: match the quoted text to a
  // loaded group's full text（R152 全文引用），或旧格式的 200 字快照（历史消息里的
  // 存量引用），或前缀探针包含匹配（R154：按气泡引用/history 截断后引用只是组全文
  // 的子串）。R155：锚点从「组内首个 message id」改成渲染 key（keyedChatGroups：有 id
  // 用 id，无 id 用内容哈希，重复内容用 occurrence 消歧）——cron 投递等无 id 消息以前
  // 拿不到 id 就永远跳不了。搜 keyedShownGroups 而非 groups：只跳向真的渲染出来的组
  // （被搜索/仅置顶过滤掉的没有 DOM 节点，跳了也白跳）。History carries no reply id;
  // no-op if the referenced message isn't in the loaded thread (e.g. reset-archived).
  const jumpToQuoted = (snippet: string) => {
    const { keyedShownGroups } = getDeferredDerived();
    const probe = snippet.slice(0, 200);
    const hit = keyedShownGroups.find(
      ({ item: g }: any) =>
        groupQuoteText(g) === snippet ||
        groupSnippet(g) === snippet ||
        (probe.length >= 20 && groupQuoteText(g).includes(probe)) ||
        (snippet.startsWith("[") && g.msgs.some((message: any) => {
          const media = messageMedia(message);
          return attachmentQuoteText(media) === snippet || media.some(item => attachmentQuoteText([item]) === snippet);
        })),
    );
    if (hit) scrollToMessage(hit.key);
  };
  // Right-click actions for the selected message or attachment.
  const openMenu = (e: ReactMouseEvent, g: Group, copyTextOverride?: string, attachmentTarget?: MessageAttachment,
    segmentMedia?: MessageAttachment[], singleSegmentMessage?: ChatMsg) => {
    const { groupInternalKeys } = getDeferredDerived();
    const target = chatMessageMenuTarget(e, g, t, copyTextOverride, attachmentTarget, segmentMedia);
    if ("selectedText" in target) {
      setMenu(target);
      return;
    }
    const el = e.target instanceof Element ? e.target : null;
    const message = target.msgIndex === undefined ? undefined : g.msgs[target.msgIndex];
    const reference = attachmentTarget ? attachmentTarget.continuationReference : target.partIndex === undefined
      ? continuationMessageReference(singleSegmentMessage) : continuationMessageReference(message, target.partIndex);
    const sessionKey = activeKeyRef.current;
    const pageSegment = el?.closest<HTMLElement>("[data-page-segment]")?.dataset.pageSegment;
    const pagePart = pageSegment ? g.msgs.flatMap(message => message.parts)
      .find(part => part.pageArtifact?.segmentId === pageSegment)?.pageArtifact : undefined;
    const reportTaskId = (singleSegmentMessage ?? message ?? (g.msgs.length === 1 ? g.msgs[0] : undefined))?.backgroundReport?.taskId;
    setMenu({
      ...target,
      pageTarget: pagePart && sessionKey && supportsPageQuote(chatBackendDescriptors, backendOfSession(sessionKey), capabilitiesForSession(sessionKey)) ? { key: sessionKey, part: pagePart } : undefined,
      backgroundTask: reportTaskId && sessionKey ? { key: sessionKey, taskId: reportTaskId } : undefined,
      continuation: reference && sessionKey && supportsStructuredContinuation(chatBackendDescriptors, backendOfSession(sessionKey)) && !activeGroupIdRef.current
        && active?.kind === "direct" && !active.inspirationId && active.source !== "codex-desktop"
        && !groupInternalKeys.has(sessionKey) ? { sessionKey, reference } : undefined,
    });
  };
  const closeMenu = () => setMenu(null);
  // Close the context menu on Escape (clicks/scroll close via its backdrop).
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  const forkFromEntry = async (sourceKey: string, entryId: string) => {
    if (!sourceKey || activeKeyRef.current !== sourceKey) return;
    const backendId = backendOfSession(sourceKey);
    const agentId = agentOf(sourceKey);
    const source = sessionsRef.current.find((session: any) => session.key === sourceKey);
    const ticket = ++forkRequestEpochRef.current;
    const pendingToast = { text: t("chat.advanced.forking"), kind: "pending" as const };
    const clearPendingToast = () => {
      setToast((current: any) => current === pendingToast ? null : current);
    };
    setMenu(null);
    setToast(pendingToast);
    try {
      const result = await forkSessionAtEntry(backendId, agentId, sourceKey, entryId);
      if (!shouldApplySessionResult(ticket, forkRequestEpochRef.current, sourceKey, activeKeyRef.current)) {
        clearPendingToast();
        return;
      }
      if (result.supported !== true || result.methods["sessions.fork"] !== true || !result.sessionKey) {
        throw new Error(result.reason || t("chat.advanced.unsupported"));
      }

      const newKey = result.sessionKey;
      const draft = forkEditorDraft(result);
      ensureSessionRow(newKey, Date.now(), {
        backendId,
        model: source?.model,
        modelProvider: source?.modelProvider,
        thinkingLevel: source?.thinkingLevel,
        thinkingDefault: source?.thinkingDefault,
        thinkingOptions: source?.thinkingOptions,
        contextTokens: source?.contextTokens,
      });
      await openSession(newKey);
      if (!shouldApplySessionResult(ticket, forkRequestEpochRef.current, newKey, activeKeyRef.current)) {
        clearPendingToast();
        return;
      }

      draftsRef.current.set(newKey, draft.text);
      setInput(draft.text);
      inputRef.current = draft.text;
      setComposerAttachments(draft.attachments);
      setQuote(null);
      requestAnimationFrame(() => composerRef.current?.focus());
      const successToast = {
        text: draft.attachmentsOmitted
          ? t("chat.advanced.forkedAttachmentsOmitted")
          : t("chat.advanced.forked"),
        kind: "success" as const,
      };
      setToast(successToast);
      setTimeout(() => setToast((current: any) => current === successToast ? null : current), 2400);
    } catch (error) {
      if (!shouldApplySessionResult(ticket, forkRequestEpochRef.current, sourceKey, activeKeyRef.current)) {
        clearPendingToast();
        return;
      }
      const failureToast = {
        text: t("chat.advanced.forkFailed", { msg: error instanceof Error ? error.message : String(error) }),
        kind: "error" as const,
      };
      setToast(failureToast);
      setTimeout(() => setToast((current: any) => current === failureToast ? null : current), 4200);
    }
  };

  // export the open conversation as a markdown file (client-side, no backend).
  const exportChat = () => {
    if (!activeKey || !messages.length) return;
    const lines = messages.map((m: any) => {
      const who = m.role === "user" ? "🧑 User" : m.role === "assistant" ? "🤖 Assistant" : m.role;
      const body = m.parts.map((p: any) => p.text || "").join("\n").trim();
      return `### ${who}${m.ts ? ` · ${new Date(m.ts).toLocaleString()}` : ""}\n\n${body}\n`;
    });
    const blob = new Blob([`# ${activeKey}\n\n${lines.join("\n")}`], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeKey.replace(/[^\w.-]+/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return {
    retryErrorGroup,
    renderErrorRecovery,
    compactContext,
    pinGroup,
    unpinId,
    quoteGroup,
    quotePage,
    scrollToMessage,
    jumpToQuoted,
    openMenu,
    closeMenu,
    forkFromEntry,
    exportChat,
  };
}
