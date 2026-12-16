// Extracted useChatAttachments domain hook from ChatPageApp.
import { useEffect,useMemo,type ClipboardEvent,type DragEvent } from "react";
import { pastedChatAttachment,desktopChatClipboard } from "../../lib/chatClipboard";
import type { InspirationAttachment } from "../../types";
import { normalizeMediaType } from "../inspiration-media";
import { SlashCatalogStore } from "../../lib/slashCatalog";
import {
mergeNativeSlashCommands,SLASH_COMMANDS,
type SlashCommand
} from "../../lib/slashCommands";
import {
nativeChatMedia,
uploadedAttachmentBytes,type ChatAttachment
} from "../../lib/chatRuntime";
import {
supportsBackendAttachments,
supportsBackendSlash
} from "../../lib/chatBackend";
import {
chatSurfacesOf,supportsLocalFileReference
} from "./chatCapabilities";
import type { ChatCapabilities } from "../../types";
import {
getChatCapabilities
} from "../../api/client";


import {
agentOf,readBrowserMediaMetadata
} from "./chatMessageModel";


export interface UseChatAttachmentsParams {
  activeKeyRef: any;
  capabilitiesForSession: any;
  backendOfSession: any;
  chatBackendDescriptors: any;
  setToast: any;
  t: any;
  attachmentsRef: any;
  inspectChatSendPayload: any;
  inputRef: any;
  showPayloadLimit: any;
  setComposerAttachments: any;
  activeKey: any;
  chatCapsRef: any;
  backendOfKnownAgent: any;
  setChatCaps: any;
  capsRetryRef: any;
  setCapsEpoch: any;
  capsEpoch: any;
  sessions: any;
  slashCatalogStore: any;
  chatCaps: any;
  runtimeModels: any;
  slashOpen: any;
  updateSlashMenu: any;
  slashCatalogs: any;
  setInput: any;
  recognitionRef: any;
  setListening: any;
  setError: any;
  allSessions: any;
  setActiveKey: any;
  messagesRef: any;
  setMessages: any;
  activeBackend: any;
  disabledBackends: any;
  visibleInView: any;
}

export function useChatAttachments(params: UseChatAttachmentsParams) {
  const {
    activeKeyRef,
    capabilitiesForSession,
    backendOfSession,
    chatBackendDescriptors,
    setToast,
    t,
    attachmentsRef,
    inspectChatSendPayload,
    inputRef,
    showPayloadLimit,
    setComposerAttachments,
    activeKey,
    chatCapsRef,
    backendOfKnownAgent,
    setChatCaps,
    capsRetryRef,
    setCapsEpoch,
    capsEpoch,
    sessions,
    slashCatalogStore,
    chatCaps,
    runtimeModels,
    slashOpen,
    updateSlashMenu,
    slashCatalogs,
    setInput,
    recognitionRef,
    setListening,
    setError,
    allSessions,
    setActiveKey,
    messagesRef,
    setMessages,
    activeBackend,
    disabledBackends,
    visibleInView,
  } = params;

  const addFile = (picked: File | InspirationAttachment) => {
    const targetKey = activeKeyRef.current;
    if (!targetKey) return;
    const caps = capabilitiesForSession(targetKey);
    const backend = backendOfSession(targetKey);
    const backendSupportsLocalRef = supportsLocalFileReference(chatBackendDescriptors, backend, caps);
    const showBatchLimit = () => setToast({ text: t("chat.attachBatchLimit", { count: caps?.maxAttachments,
      limit: Math.round((caps?.maxAttachmentBytes || 0) / 1024 / 1024) }), kind: "error" });
    const full = () => Boolean(caps?.maxAttachments && attachmentsRef.current.length >= caps.maxAttachments);
    const exceedsBatch = (size: number) => Boolean(caps?.maxAttachmentBytes
      && uploadedAttachmentBytes(attachmentsRef.current, size) > caps.maxAttachmentBytes);
    const append = (attachment: ChatAttachment) => {
      if (activeKeyRef.current !== targetKey) return;
      if (full()) { showBatchLimit(); return; }
      const next = [...attachmentsRef.current, attachment];
      const budget = inspectChatSendPayload(targetKey, inputRef.current.trim(), next);
      if (!budget.allowed) { showPayloadLimit("chat.attachPayloadTooLarge", budget.payloadBytes, budget.maxPayload); return; }
      setComposerAttachments(next);
    };
    const appendReference = (reference: InspirationAttachment) => {
      const [attachment] = nativeChatMedia([reference]).attachments;
      if (attachment?.nativeRef?.local && backendSupportsLocalRef) append(attachment);
    };
    if ("id" in picked) { appendReference(picked); return; }
    const file = picked;
    const atts: ChatCapabilities["attachments"] = caps?.attachments ?? (supportsBackendAttachments(backend, undefined, chatSurfacesOf(chatBackendDescriptors, backend)) ? { image: {} } : {});
    const normalizedType = backendSupportsLocalRef ? normalizeMediaType(file.type, file.name) : "application/octet-stream";
    const mimeType = normalizedType !== "application/octet-stream" ? normalizedType : file.type || normalizedType;
    const kind: ChatAttachment["kind"] = mimeType.startsWith("image/")
      ? "image"
      : mimeType === "application/pdf" || /\.pdf$/i.test(file.name)
        ? "pdf"
        : mimeType.startsWith("audio/")
          ? "audio"
        : mimeType.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name)
          ? "video"
          : "file";
    if (kind === "image" && !atts.image) {
      setToast({ text: t("chat.attachKindUnsupported", { name: file.name }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    if (kind === "pdf" && !atts.pdf) {
      setToast({ text: t("chat.attachKindUnsupported", { name: file.name }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    // Audio and video use the file transport. A backend can set a lower audio limit.
    if ((kind === "file" || kind === "audio" || kind === "video") && !atts.file) {
      setToast({ text: t("chat.attachKindUnsupported", { name: file.name }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    const limit = kind === "image" ? atts.image?.maxBytes : kind === "pdf" ? atts.pdf?.maxBytes
      : (kind === "audio" ? atts.file?.maxAudioBytes : undefined) ?? atts.file?.maxBytes;
    const showSizeLimit = () => {
      setToast({ text: t("chat.attachTooLarge", { name: file.name, limit: `${Math.round((limit ?? 0) / 1024 / 1024)}MB` }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
    };
    const referenceInstead = (showLimit: () => void) => {
      const reference = backendSupportsLocalRef ? desktopChatClipboard()?.referenceChatLocalFile : undefined;
      const pending = reference?.(file, mimeType);
      if (!pending) { showLimit(); return; }
      void pending.then(appendReference, () => {
        if (activeKeyRef.current === targetKey) setToast({ text: t("chat.localAttachmentUnavailable", { name: file.name }), kind: "error" });
      });
    };
    if (full()) { showBatchLimit(); return; }
    if (limit && file.size > limit) {
      referenceInstead(showSizeLimit);
      return;
    }
    if (exceedsBatch(file.size)) {
      referenceInstead(showBatchLimit);
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || "");
      if (dataUrl) {
        const mediaMetadata = await readBrowserMediaMetadata(file, kind);
        if (activeKeyRef.current !== targetKey) return;
        if (exceedsBatch(file.size)) {
          referenceInstead(showBatchLimit);
          return;
        }
        append({ id: crypto.randomUUID(), dataUrl, mimeType, name: file.name, kind, sizeBytes: file.size, ...mediaMetadata });
      }
    };
    reader.readAsDataURL(file);
  };
  const onPickFiles = (files: FileList | null) => {
    if (files) Array.from(files).forEach(addFile);
  };
  // 聊天面能力懒取（失败静默 → 回落 image-only 基线）。
  useEffect(() => {
    const ag = activeKey ? agentOf(activeKey) : "";
    if (!ag || (chatCapsRef.current[ag] && !chatCapsRef.current[ag].notReady)) return;
    let alive = true;
    getChatCapabilities(ag, backendOfKnownAgent(ag))
      .then((caps) => {
        if (!alive || !caps?.attachments) return;
        // notReady = 后端冷启动竞态返回的临时能力。先保存它，让 gatewayPolicy
        // 可使用当前连接的安全 hello 上限；但 early-return 会跳过 notReady，定时器
        // 仍持续重取，直到后端返回完整终态能力。
        if (caps.notReady) {
          setChatCaps((prev: any) => ({ ...prev, [ag]: caps }));
          const n = (capsRetryRef.current[ag] ?? 0) + 1;
          if (n > 6) return; // 冷启动 5 dashboard + 模型目录抓取可达 20s+，给足重试轮次
          capsRetryRef.current[ag] = n;
          setTimeout(() => {
            if (chatCapsRef.current[ag]?.notReady) setCapsEpoch((e: any) => e + 1);
          }, Math.min(n * 3000, 8000));
          return;
        }
        setChatCaps((prev: any) => ({ ...prev, [ag]: caps }));
      })
      .catch(() => {
        // 后端重启/未就绪 → 退避重试（3s/6s/9s），拿到能力即停。不重试的话
        // composer 会一直停在 image-only，用户得切走再切回才恢复。
        const n = (capsRetryRef.current[ag] ?? 0) + 1;
        if (n > 3) return;
        capsRetryRef.current[ag] = n;
        setTimeout(() => {
          if (!chatCapsRef.current[ag]) setCapsEpoch((e: any) => e + 1);
        }, n * 3000);
      });
    return () => {
      alive = false;
    };
  }, [activeKey, capsEpoch]);

  // Runtime command catalogs are session/workspace scoped. Store-owned requests
  // survive session/capability updates and safely populate only their own scope.
  const slashCatalogSessionUpdatedAt = activeKey
    ? sessions.find((session: any) => session.key === activeKey)?.updatedAt
    : undefined;
  useEffect(() => {
    const key = activeKey;
    const ag = key ? agentOf(key) : "";
    const caps = key ? capabilitiesForSession(key) : undefined;
    if (!key || !ag || !caps?.slash || caps.notReady) return;
    void slashCatalogStore.load(ag, backendOfKnownAgent(ag), key);
  }, [activeKey, slashCatalogSessionUpdatedAt, chatCaps, runtimeModels.data?.selection.bindingId, capsEpoch, slashCatalogStore]);

  useEffect(() => {
    const value = inputRef.current;
    if (slashOpen && value.startsWith("/")) updateSlashMenu(value);
  }, [slashCatalogs, activeKey, slashOpen, t]);

  const activeSlashAgent = activeKey ? agentOf(activeKey) : "";
  const activeSlashBackend = activeSlashAgent ? backendOfKnownAgent(activeSlashAgent) : "";
  const activeNativeSlash = chatBackendDescriptors.get(activeSlashBackend)?.surfaces.agentHarness === true;
  const activeSlashCatalog = activeKey ? slashCatalogs[
    SlashCatalogStore.key(activeSlashAgent, activeSlashBackend, activeKey)
  ] : undefined;
  const retrySlashCatalog = () => {
    if (activeKey) void slashCatalogStore.load(activeSlashAgent, activeSlashBackend, activeKey, true);
  };

  // CLI 名称和别名优先；冲突的应用命令保留在显式 shoggoth: 命名空间。
  const slashPool = (): SlashCommand[] => {
    const key = activeKeyRef.current;
    const ag = key ? agentOf(key) : "";
    if (!ag) return SLASH_COMMANDS;
    const backend = backendOfKnownAgent(ag);
    const server = key ? slashCatalogStore.getSnapshot()[SlashCatalogStore.key(ag, backend, key)]?.commands : undefined;
    const nativeAgent = chatBackendDescriptors.get(backend)?.surfaces.agentHarness === true;
    if (nativeAgent) return mergeNativeSlashCommands(server || []);
    if (server?.length) return server;
    if (supportsBackendSlash(backend, chatCapsRef.current[ag], chatSurfacesOf(chatBackendDescriptors, backend))) return SLASH_COMMANDS;
    return [];
  };

  // Paste all clipboard files; addFile enforces the active backend's types and limits.
  const onPasteImages = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.items || [])
      .filter((it) => it.kind === "file")
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f);
    const desktop = desktopChatClipboard();
    if (files.length && !desktop?.readChatClipboard) {
      e.preventDefault();
      files.forEach(addFile);
      return;
    }
    // Chromium can expose only the bitmap or omit the caption when the OS
    // clipboard has both text and files. Read our complete copy when available.
    if (desktop?.readChatClipboard || desktop?.readClipboardFiles) {
      const pastedText = e.clipboardData.getData("text/plain");
      const before = e.currentTarget.value;
      const start = e.currentTarget.selectionStart;
      const end = e.currentTarget.selectionEnd;
      const withText = before.slice(0, start) + pastedText + before.slice(end);
      if (files.length || !pastedText) e.preventDefault();
      const key = activeKeyRef.current;
      const read = desktop.readChatClipboard ? desktop.readChatClipboard(files.length > 0, Boolean(key && supportsLocalFileReference(chatBackendDescriptors, backendOfSession(key), capabilitiesForSession(key))))
        : desktop.readClipboardFiles!().then(items => ({ files: items, caption: undefined }));
      void read.then(({ files: items, caption }) => {
        if (activeKeyRef.current !== key) return;
        // Finder may supply a filename as text. Replace only the original paste
        // and preserve edits made while IPC was pending.
        if (caption !== undefined && (inputRef.current === before || inputRef.current === withText)) {
          setInput(before.slice(0, start) + caption + before.slice(end));
        } else if (!files.length && items.length && pastedText && inputRef.current === withText) {
          setInput(before);
        }
        (items.length ? items.map(pastedChatAttachment) : files).forEach(addFile);
      }).catch(error => {
        if (activeKeyRef.current !== key) return;
        if (files.length) { files.forEach(addFile); return; }
        setToast({ text: String(error.message || error), kind: "error" });
      });
    }
  };
  // drag-and-drop image files onto the composer
  const onDropFiles = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      onPickFiles(e.dataTransfer.files);
    }
  };
  const removeAttachment = (id: string) => setComposerAttachments((prev: any) => prev.filter((a: any) => a.id !== id));

  // Talk: browser-native Web Speech API speech-to-text (client-only, like the official UI).
  const sttSupported =
    typeof window !== "undefined" && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const toggleTalk = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
      setListening(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setError(t("chat.sttUnsupported"));
      return;
    }
    const rec = new SR();
    rec.lang = navigator.language || "zh-CN";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev: any) => {
      let finalText = "";
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        if (ev.results[i].isFinal) finalText += ev.results[i][0].transcript;
      }
      if (finalText) setInput((prev: any) => (prev ? `${prev}${finalText}` : finalText));
    };
    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    rec.onerror = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
    }
  };

  const active = useMemo(() => sessions.find((s: any) => s.key === activeKey) || null, [sessions, activeKey]);
  useEffect(() => {
    if (!activeKey) return;
    const row = allSessions.find((candidate: any) => candidate.key === activeKey);
    if (!row || (visibleInView(row) && !disabledBackends.has(activeBackend))) return;
    activeKeyRef.current = null;
    setActiveKey(null);
    messagesRef.current = [];
    setMessages([]);
  }, [allSessions, activeKey, activeBackend, disabledBackends, visibleInView]);

  return {
    active,
    addFile,
    onPickFiles,
    onPasteImages,
    onDropFiles,
    removeAttachment,
    sttSupported,
    toggleTalk,
    slashPool,
    activeSlashCatalog,
    activeNativeSlash,
    retrySlashCatalog,
  };
}
