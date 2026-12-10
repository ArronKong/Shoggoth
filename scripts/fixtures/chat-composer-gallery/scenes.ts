import brandLogo from "../../../app/manage-ui/public/logo.png";
import sampleVideo from "../../../app/manage-ui/public/immersive/idle.mp4";
import type { ChatPermissionModeOption, GroupChatMember } from "../../../app/manage-ui/src/types";
import sampleBackdrop from "./immersive-frame.jpg";

export type Attachment = {
  id: string;
  kind: "image" | "video" | "pdf" | "file";
  name: string;
  url?: string;
  status?: "uploading" | "error";
};

export type Quote = { text: string; images?: Attachment[]; member?: string };
export type QueuedMessage = { id: string; text: string; attachments?: Attachment[] };
export type SlashCatalog = "ready" | "waiting" | "loading" | "error" | "unsupported";

export type Scene = {
  id: string;
  title: string;
  note?: string;
  mode?: "group" | "immersive" | "background";
  draft?: string;
  quote?: Quote;
  attachments?: Attachment[];
  noAttachments?: boolean;
  running?: boolean;
  stopping?: boolean;
  blocked?: boolean;
  closed?: boolean;
  placeholder?: string;
  writerHint?: string;
  resumeUnavailable?: boolean;
  queue?: QueuedMessage[];
  reconnecting?: boolean;
  steer?: boolean;
  plan?: "folded" | "expanded";
  catalog?: SlashCatalog;
  model?: "loading" | "error" | "empty" | "pending" | "locked" | "stale" | "recovery";
  fast?: "on" | "unavailable";
  contextPercent?: number;
  compacting?: boolean;
  mention?: "menu" | "prefill" | "token";
  mic?: "listening" | "unavailable";
  noSession?: boolean;
};

const image: Attachment = { id: "image", name: "概念图.jpg", kind: "image", url: sampleBackdrop };
const video: Attachment = { id: "video", name: "动态预览.mp4", kind: "video", url: sampleVideo };
const pdf: Attachment = { id: "pdf", name: "方案评审稿.pdf", kind: "pdf" };
const file: Attachment = { id: "file", name: "本周界面调整清单与组件验收记录.xlsx", kind: "file" };
const reference = { text: "这个是用什么生图模型生成的？" };
const imageQuote = { text: "参考这张图里的光影关系。", images: [image] };
const draft = "请把今天讨论的界面调整整理成检查清单。";

export const members: GroupChatMember[] = [
  { id: "maya", handle: "maya", displayName: "Maya" },
  { id: "codex", handle: "codex", displayName: "Codex" },
  { id: "gemini", handle: "gemini", displayName: "Gemini" },
].map((member, position) => ({
  ...member,
  state: "active",
  position,
  agentId: "",
  backendId: "shoggoth",
  groupId: "composer-preview",
  joinedSeq: 0,
  leftSeq: null,
}));

export const permissions: ChatPermissionModeOption[] = [
  {
    id: "request-approval",
    label: "Request approval",
    description: "Ask you when an action needs approval.",
    risk: "safe",
  },
  {
    id: "auto-review",
    label: "Approve for me",
    description: "Review actions automatically and ask you when needed.",
    risk: "standard",
  },
  {
    id: "full-access",
    label: "Full access",
    description: "Allow broad access to files, network, and tools.",
    risk: "danger",
    requiresConfirmation: true,
  },
];

const queue = [
  { id: "queued-text", text: "再补上空态和加载态的截图。" },
  { id: "queued-file", text: "把附件里的修改点也加进去。", attachments: [pdf] },
];

const sections: { id: string; title: string; mode?: Scene["mode"]; cases: Scene[] }[] = [
  {
    id: "writing",
    title: "文字、引用与附件",
    cases: [
      { id: "empty", title: "空输入" },
      { id: "draft", title: "单行草稿", draft },
      {
        id: "multiline",
        title: "多行草稿",
        draft: "帮我检查这次的聊天界面。\n先对照普通模式和群聊，\n再检查深色主题下的按钮。",
      },
      {
        id: "overflow",
        title: "长草稿达到高度上限",
        draft: Array.from(
          { length: 12 },
          (_, i) => `第 ${i + 1} 条：请核对输入框样式和交互反馈。`,
        ).join("\n"),
      },
      { id: "quote-text", title: "引用文字", quote: reference, draft: "请确认一下。" },
      {
        id: "quote-long",
        title: "长引用省略",
        quote: { text: "请在下一版里一起检查输入框、附件区、模型菜单和权限状态。".repeat(14) },
      },
      { id: "quote-image", title: "引用带图片", quote: imageQuote },
      { id: "quote-file", title: "引用文件", quote: { text: "[方案评审稿.pdf]" } },
      {
        id: "files",
        title: "图片、视频、PDF 与普通文件",
        attachments: [image, video, pdf, file],
        draft,
      },
      { id: "files-only", title: "仅附件也可发送", attachments: [pdf] },
      {
        id: "files-wrap",
        title: "附件换行",
        attachments: Array.from({ length: 7 }, (_, i) => ({
          ...pdf,
          id: `file-${i}`,
          name: `第 ${i + 1} 份方案.pdf`,
        })),
      },
      {
        id: "quote-and-files",
        title: "引用和附件同时存在",
        quote: imageQuote,
        attachments: [image, pdf],
        draft: "对照附件补充这版说明。",
      },
      { id: "no-attachments", title: "运行时未提供附件能力", noAttachments: true, draft },
    ],
  },
  {
    id: "turns",
    title: "发送、停止与排队",
    cases: [
      {
        id: "steer",
        title: "正在生成，可插话",
        running: true,
        steer: true,
        placeholder: "composerSteer",
      },
      { id: "queue-next", title: "等待下一轮", running: true, placeholder: "composerQueue" },
      {
        id: "queue-runtime",
        title: "运行时不支持插话",
        running: true,
        placeholder: "composerQueueRuntime",
      },
      {
        id: "queue-card",
        title: "等待回应确认卡片",
        running: true,
        placeholder: "composerWaitingCard",
      },
      {
        id: "queue-attachment",
        title: "带附件的消息进入下一轮",
        running: true,
        attachments: [pdf],
        placeholder: "composerQueueAttachment",
      },
      {
        id: "queued",
        title: "多条待发消息",
        note: "点队列里的文字可取回编辑，也可以插话、移除或清空。",
        running: true,
        steer: true,
        queue,
      },
      {
        id: "queue-quote-files",
        title: "待发消息、引用和附件同屏",
        running: true,
        queue,
        quote: reference,
        attachments: [image, pdf],
      },
      { id: "reconnecting", title: "断线后等待队列恢复", reconnecting: true, blocked: true, queue },
      { id: "stop-requested", title: "停止请求处理中", running: true, stopping: true },
      { id: "send-blocked", title: "有草稿，发送不可用", blocked: true, model: "stale", draft },
      {
        id: "writer-desktop",
        title: "Codex Desktop 占用",
        blocked: true,
        writerHint: "codexDesktopWriterBusyHint",
      },
      {
        id: "writer-client",
        title: "Codex 客户端占用时保留草稿",
        blocked: true,
        writerHint: "codexClientWriterBusyHint",
        draft,
      },
      {
        id: "writer-unknown",
        title: "暂时无法确认 Codex 会话状态",
        blocked: true,
        writerHint: "codexWriterUnknownHint",
      },
      { id: "resume", title: "运行时无法续接会话", resumeUnavailable: true },
      {
        id: "plan-folded",
        title: "计划收起",
        plan: "folded",
        running: true,
        placeholder: "composerQueue",
      },
      {
        id: "plan-expanded",
        title: "计划展开",
        plan: "expanded",
        running: true,
        placeholder: "composerQueue",
      },
    ],
  },
  {
    id: "menus",
    title: "命令与工具菜单",
    cases: [
      { id: "slash-commands", title: "斜杠命令列表", draft: "/", catalog: "ready" },
      { id: "slash-arguments", title: "命令参数", draft: "/think ", catalog: "ready" },
      { id: "slash-empty", title: "没有匹配的命令", draft: "/z", catalog: "ready" },
      { id: "slash-waiting", title: "等待运行时命令目录", draft: "/", catalog: "waiting" },
      { id: "slash-loading", title: "命令目录加载中", draft: "/", catalog: "loading" },
      { id: "slash-error", title: "命令目录加载失败", draft: "/", catalog: "error" },
      {
        id: "slash-unsupported",
        title: "运行时未提供命令目录",
        draft: "/",
        catalog: "unsupported",
      },
      { id: "model-list", title: "模型切换与搜索", note: "点击模型名称展开目录。" },
      {
        id: "model-loading",
        title: "模型加载中",
        note: "点开模型菜单查看加载状态。",
        model: "loading",
      },
      { id: "model-empty", title: "模型列表为空", note: "点开模型菜单查看空态。", model: "empty" },
      {
        id: "model-error",
        title: "模型加载失败",
        note: "点开模型菜单查看重试入口。",
        model: "error",
      },
      { id: "model-switching", title: "模型切换处理中", model: "pending" },
      { id: "model-locked", title: "当前模型不可切换", model: "locked" },
      {
        id: "model-recovery",
        title: "模型容量不足，提示选择更大窗口",
        note: "点开模型菜单查看建议。",
        model: "recovery",
      },
      { id: "thinking", title: "思考强度与 Fast", note: "点击思考强度，体验档位和 Fast 开关。" },
      { id: "fast-enabled", title: "Fast 已开启", fast: "on" },
      { id: "fast-unavailable", title: "模型不支持 Fast", fast: "unavailable" },
      { id: "permissions", title: "权限菜单", note: "点击权限模式查看选项与说明。" },
      {
        id: "context-normal",
        title: "上下文容量正常",
        contextPercent: 34,
        note: "悬停或点击容量环查看详情。",
      },
      { id: "context-warning", title: "上下文容量预警", contextPercent: 76 },
      { id: "context-high", title: "上下文容量接近上限", contextPercent: 92 },
      { id: "context-compacting", title: "上下文压缩中", contextPercent: 92, compacting: true },
    ],
  },
  {
    id: "group",
    title: "群聊",
    mode: "group",
    cases: [
      { id: "group-empty", title: "空输入", note: "可输入 @ 选择成员。" },
      { id: "group-draft", title: "群聊草稿", draft },
      { id: "group-presel", title: "预选回复对象", mention: "prefill" },
      { id: "group-token", title: "已选择 @ 成员", mention: "token" },
      { id: "group-menu", title: "@ 成员与全体成员菜单", mention: "menu" },
      {
        id: "group-quote",
        title: "引用成员消息",
        quote: { ...reference, member: "Maya" },
        draft: "我补充一条。",
      },
      { id: "group-quote-image", title: "引用成员图片", quote: { ...imageQuote, member: "Maya" } },
      { id: "group-file", title: "附件待发送", attachments: [image, pdf] },
      {
        id: "group-uploading",
        title: "附件上传中，发送暂不可用",
        attachments: [{ ...image, status: "uploading" }],
        draft,
      },
      {
        id: "group-upload-error",
        title: "附件上传失败",
        attachments: [{ ...pdf, status: "error" }],
        draft,
      },
      { id: "group-running", title: "讨论进行中，可停止", running: true },
      { id: "group-stopping", title: "讨论停止请求处理中", running: true, stopping: true },
      { id: "group-closed", title: "群聊已归档，输入不可用", closed: true, blocked: true, draft },
    ],
  },
  {
    id: "immersive",
    title: "沉浸模式",
    mode: "immersive",
    cases: [
      { id: "imm-empty", title: "空输入与语音入口" },
      { id: "imm-draft", title: "沉浸草稿", draft, contextPercent: 34 },
      {
        id: "imm-quote",
        title: "引用、图片与附件",
        quote: imageQuote,
        attachments: [image, video, pdf],
        draft,
      },
      { id: "imm-slash", title: "沉浸命令菜单", draft: "/", catalog: "ready" },
      { id: "imm-queue", title: "生成与排队", running: true, queue, placeholder: "composerQueue" },
      { id: "imm-stop", title: "停止请求处理中", running: true, stopping: true },
      { id: "imm-voice", title: "语音输入已开启", mic: "listening" },
      { id: "imm-voice-off", title: "语音不可用", mic: "unavailable" },
      {
        id: "imm-writer",
        title: "会话占用提示",
        blocked: true,
        writerHint: "codexDesktopWriterBusyHint",
        draft,
      },
      { id: "imm-no-session", title: "未选择可用会话", noSession: true },
    ],
  },
  {
    id: "background",
    title: "后台任务补充输入",
    mode: "background",
    cases: [
      { id: "task-empty", title: "等待补充要求" },
      { id: "task-draft", title: "有可发送的补充要求", draft: "以最新的评审记录为准。" },
      { id: "task-running", title: "任务进行中，可停止", running: true },
      { id: "task-stopping", title: "任务正在停止", running: true, stopping: true },
    ],
  },
];

export const reviewSections = sections.map(({ id, title, mode, cases }) => ({
  id,
  title,
  cases: cases.map((scene) => ({ ...scene, mode })),
}));

export { brandLogo, sampleBackdrop, sampleVideo };
