import type { GroupChatAuthor, GroupChatMessage } from "../types";

export type ChatExportFormat = "markdown" | "json";

export interface ChatExportMessagePart {
  type?: string;
  text?: string;
  rawText?: string;
  toolName?: string;
  isError?: boolean;
}

export interface ChatExportDirectMessage {
  id?: string;
  role: string;
  ts?: number;
  model?: string;
  provider?: string;
  toolName?: string;
  isError?: boolean;
  errorMessage?: string;
  parts: ChatExportMessagePart[];
  files?: Array<{ name: string; kind?: string }>;
  images?: string[];
}

export interface ChatExportDirectInput {
  sessionKey: string;
  title?: string;
  agentName?: string;
  backend?: string;
  exportedAt?: number;
  messages: ChatExportDirectMessage[];
}

export interface ChatExportGroupInput {
  groupId: string;
  groupName: string;
  exportedAt?: number;
  scope?: "full" | "loaded";
  memberNames?: Record<string, string>;
  messages: GroupChatMessage[];
}

export interface SaveChatExportResult {
  saved: boolean;
  canceled: boolean;
}

type ChatExportDesktopHost = {
  saveChatExport?: (input: { name: string; content: string }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    error?: string;
  }>;
};

const MAX_FILENAME_BASE_LENGTH = 140;

export function sanitizeChatExportFilename(baseName: string, format: ChatExportFormat): string {
  const ext = format === "json" ? ".json" : ".md";
  const stripped = String(baseName || "")
    .replace(/\.(md|markdown|json)$/i, "")
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, "_")
    .replace(/\s+/g, "-")
    .replace(/_+/g, "_")
    .replace(/-+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, MAX_FILENAME_BASE_LENGTH);
  const safeBase = stripped || "chat-export";
  return `${safeBase}${ext}`;
}

function formatIsoTimestamp(ts?: number): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function extractDirectMessageText(message: ChatExportDirectMessage): string {
  const partTexts = (message.parts || [])
    .map((part) => {
      if (typeof part.text === "string" && part.text.trim()) return part.text.trim();
      if (typeof part.rawText === "string" && part.rawText.trim()) return part.rawText.trim();
      return "";
    })
    .filter(Boolean);
  if (partTexts.length > 0) return partTexts.join("\n\n");
  if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
    return message.errorMessage.trim();
  }
  return "";
}

function directRoleHeading(message: ChatExportDirectMessage, agentName?: string): string {
  if (message.role === "user") return "User";
  if (message.role === "assistant") return agentName?.trim() || "Assistant";
  if (message.role === "toolResult") {
    return message.toolName ? `Tool (${message.toolName})` : "Tool";
  }
  if (message.role === "system") return "System";
  return message.role || "Message";
}

export function formatDirectChatMarkdown(input: ChatExportDirectInput): string {
  const exportedAtIso = formatIsoTimestamp(input.exportedAt ?? Date.now()) ?? new Date().toISOString();
  const title = input.title?.trim() || input.sessionKey;
  const headerLines = [
    `# ${title}`,
    "",
    `- Session: \`${input.sessionKey}\``,
  ];
  if (input.agentName?.trim() && input.agentName.trim() !== title) {
    headerLines.push(`- Agent: ${input.agentName.trim()}`);
  }
  if (input.backend?.trim()) {
    headerLines.push(`- Backend: ${input.backend.trim()}`);
  }
  headerLines.push(`- Exported: ${exportedAtIso}`);

  const blocks = input.messages.map((message) => {
    const who = directRoleHeading(message, input.agentName);
    const tsIso = formatIsoTimestamp(message.ts);
    const heading = `### ${who}${tsIso ? ` · ${tsIso}` : ""}`;
    const body = extractDirectMessageText(message);
    const attachmentLines: string[] = [];
    if (Array.isArray(message.files) && message.files.length > 0) {
      for (const file of message.files) {
        if (file?.name) attachmentLines.push(`- Attachment: ${file.name}`);
      }
    }
    if (Array.isArray(message.images) && message.images.length > 0) {
      attachmentLines.push(`- Images: ${message.images.length}`);
    }
    const sections = [heading];
    if (body) sections.push(body);
    if (attachmentLines.length > 0) sections.push(attachmentLines.join("\n"));
    return sections.join("\n\n");
  });

  return `${headerLines.join("\n")}\n\n${blocks.join("\n\n")}\n`;
}

export function formatDirectChatJson(input: ChatExportDirectInput): string {
  const exportedAtIso = formatIsoTimestamp(input.exportedAt ?? Date.now()) ?? new Date().toISOString();
  const payload = {
    format: "shoggoth.chat-export",
    version: 1,
    kind: "direct",
    exportedAt: exportedAtIso,
    sessionKey: input.sessionKey,
    title: input.title?.trim() || input.sessionKey,
    ...(input.agentName?.trim() ? { agentName: input.agentName.trim() } : {}),
    ...(input.backend?.trim() ? { backend: input.backend.trim() } : {}),
    messageCount: input.messages.length,
    messages: input.messages.map((message) => ({
      ...(message.id ? { id: message.id } : {}),
      role: message.role,
      timestamp: formatIsoTimestamp(message.ts),
      ...(typeof message.ts === "number" ? { ts: message.ts } : {}),
      text: extractDirectMessageText(message),
      ...(message.model ? { model: message.model } : {}),
      ...(message.provider ? { provider: message.provider } : {}),
      ...(message.toolName ? { toolName: message.toolName } : {}),
      ...(message.isError ? { isError: true } : {}),
      ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
      ...(message.files?.length ? { files: message.files.map((f) => ({ name: f.name, ...(f.kind ? { kind: f.kind } : {}) })) } : {}),
      ...(message.images?.length ? { imageCount: message.images.length } : {}),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function sortGroupMessages(messages: GroupChatMessage[]): GroupChatMessage[] {
  return [...messages].sort((a, b) => a.seq - b.seq);
}

function groupAuthorLabel(author: GroupChatAuthor | undefined, memberNames?: Record<string, string>): string {
  if (!author) return "Member";
  if (author.kind === "user") return "User";
  if (author.kind === "system") return "System";
  return memberNames?.[author.memberId]?.trim() || author.memberId || "Member";
}

export function formatGroupChatMarkdown(input: ChatExportGroupInput): string {
  const exportedAtIso = formatIsoTimestamp(input.exportedAt ?? Date.now()) ?? new Date().toISOString();
  const ordered = sortGroupMessages(input.messages);
  const scope = input.scope ?? "full";
  const headerLines = [
    `# ${input.groupName?.trim() || input.groupId}`,
    "",
    `- Group ID: \`${input.groupId}\``,
    `- Scope: ${scope === "loaded" ? "Loaded messages only" : "Full conversation"}`,
    `- Exported: ${exportedAtIso}`,
  ];

  const blocks = ordered.map((message) => {
    const who = groupAuthorLabel(message.author, input.memberNames);
    const tsIso = formatIsoTimestamp(message.createdAt);
    const heading = `### ${who}${tsIso ? ` · ${tsIso}` : ""}`;
    const sections = [heading];

    if (message.replyTo) {
      const replyAuthor = groupAuthorLabel(message.replyTo.author, input.memberNames);
      const excerpt = (message.replyTo.excerpt || "").replace(/\s+/g, " ").trim();
      sections.push(`> Replying to ${replyAuthor}${excerpt ? `: ${excerpt}` : ""}`);
    }

    const body = (message.body || "").trim();
    if (body) {
      sections.push(body);
    } else if (message.system?.eventType) {
      sections.push(`_[System: ${message.system.eventType}]_`);
    }

    if (Array.isArray(message.attachments) && message.attachments.length > 0) {
      const attLines = message.attachments
        .map((att) => `- Attachment: ${att.name || att.id}`)
        .join("\n");
      sections.push(attLines);
    }

    return sections.join("\n\n");
  });

  return `${headerLines.join("\n")}\n\n${blocks.join("\n\n")}\n`;
}

export function formatGroupChatJson(input: ChatExportGroupInput): string {
  const exportedAtIso = formatIsoTimestamp(input.exportedAt ?? Date.now()) ?? new Date().toISOString();
  const ordered = sortGroupMessages(input.messages);
  const scope = input.scope ?? "full";
  const payload = {
    format: "shoggoth.chat-export",
    version: 1,
    kind: "group",
    exportedAt: exportedAtIso,
    groupId: input.groupId,
    groupName: input.groupName?.trim() || input.groupId,
    scope,
    messageCount: ordered.length,
    messages: ordered.map((message) => ({
      id: message.id,
      seq: message.seq,
      threadId: message.threadId,
      author: message.author,
      timestamp: formatIsoTimestamp(message.createdAt),
      createdAt: message.createdAt,
      body: message.body,
      ...(message.mentions ? { mentions: message.mentions } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.system ? { system: message.system } : {}),
      ...(message.attachments?.length ? {
        attachments: message.attachments.map((att) => ({
          id: att.id,
          name: att.name,
          mimeType: att.mimeType,
          size: att.size,
        })),
      } : {}),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export async function saveChatExport(input: {
  name: string;
  content: string;
  format: ChatExportFormat;
}): Promise<SaveChatExportResult> {
  const host = typeof window !== "undefined"
    ? (window as unknown as { openclawDesktop?: ChatExportDesktopHost }).openclawDesktop
    : undefined;

  if (host?.saveChatExport) {
    const result = await host.saveChatExport({ name: input.name, content: input.content });
    if (!result?.ok) {
      throw new Error(result?.error || "CHAT_EXPORT_SAVE_FAILED");
    }
    return { saved: !result.canceled, canceled: Boolean(result.canceled) };
  }

  const mimeType = input.format === "json"
    ? "application/json;charset=utf-8"
    : "text/markdown;charset=utf-8";
  const blob = new Blob([input.content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = input.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { saved: true, canceled: false };
}
