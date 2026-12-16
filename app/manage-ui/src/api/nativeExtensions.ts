import i18next from "i18next";
import { ApiError, jsonFetch } from "./client";
import {
  validExtensionManifest,
  type ExtensionManifest,
} from "../../../core/native-extension-manifest.mjs";
import contextMeter from "../../../core/extensions/context-meter.shoggoth.json";
import example from "../examples/text-kit.shoggoth.json";
import tableKit from "../examples/table-kit.shoggoth.json";
export type { ExtensionManifest, ExtensionTool } from "../../../core/native-extension-manifest.mjs";

export type ExtensionItem = {
  manifest: ExtensionManifest;
  digest: string;
  profileIds: string[];
  previousVersion: string | null;
};
export type ExtensionList = {
  revision: number;
  available: boolean;
  agents: { id: string; name: string }[];
  items: ExtensionItem[];
};

const errors: Record<string, [string, string]> = {
  EXTENSION_INVALID: [
    "插件文件无效，请检查清单、工具参数和版本。",
    "Check the plugin manifest, tool parameters and version.",
  ],
  EXTENSION_ARGUMENTS_INVALID: [
    "请检查工具参数的格式和长度。",
    "Check the format and size of the tool arguments.",
  ],
  EXTENSION_NOT_FOUND: ["找不到这个插件或工具。", "Plugin or tool not found."],
  EXTENSION_REVISION_CONFLICT: [
    "插件已发生变化，请刷新后再试。",
    "Plugins have changed. Refresh and try again.",
  ],
  EXTENSION_VERSION_CONFLICT: [
    "请选择版本号更高的插件文件。",
    "Choose a newer version of this plugin.",
  ],
  EXTENSION_ROLLBACK_UNAVAILABLE: ["没有可回滚的版本。", "No previous version is available."],
  EXTENSION_PROFILE_INVALID: [
    "所选助理已不可用，请刷新。",
    "This assistant is unavailable. Refresh and try again.",
  ],
  EXTENSION_SANDBOX_UNAVAILABLE: [
    "沙箱不可用，无法运行插件。",
    "The sandbox is unavailable. Plugins cannot run.",
  ],
  EXTENSION_CAPACITY: ["插件或输入超出容量限制。", "Plugin or input exceeds the size limit."],
  EXTENSION_STORE_UNAVAILABLE: ["无法访问插件存储。", "Cannot access plugin storage."],
  EXTENSION_STORAGE_FULL: ["磁盘空间不足，请释放空间后重试。", "Free up disk space and try again."],
  EXTENSION_REVOKED: ["插件授权已变化，请刷新。", "Plugin access changed. Refresh and try again."],
  EXTENSION_CANCELED: ["插件运行已取消。", "Plugin run canceled."],
  EXTENSION_TIMEOUT: ["插件运行超时。", "Plugin timed out."],
  EXTENSION_EXECUTION_FAILED: [
    "插件运行失败，请检查源码、输入及返回值。",
    "Check the plugin code, input and return value.",
  ],
  EXTENSION_SECRET_FORBIDDEN: [
    "请移除插件或输入中包含的凭据。",
    "Remove credentials from the plugin or input.",
  ],
  EXTENSION_UNAVAILABLE: [
    "插件服务暂不可用，请检查 Shoggoth 服务。",
    "Plugin management is unavailable. Check the Shoggoth service.",
  ],
};
function failure(code?: string) {
  const message = code && Object.hasOwn(errors, code) ? errors[code] : errors.EXTENSION_UNAVAILABLE;
  return new Error(message[i18next.language?.startsWith("en") ? 1 : 0]);
}
export function validateExtension(value: unknown): ExtensionManifest {
  if (!validExtensionManifest(value)) throw failure("EXTENSION_INVALID");
  return value;
}
export const exampleExtension = validateExtension(example);
export const tableExtension = validateExtension(tableKit);
export const contextExtension = validateExtension(contextMeter);
export const bundledExtensions = [contextExtension, tableExtension, exampleExtension];

export type SessionList = {
  profileId: string;
  sessionId: null;
  sessions: { id: string; title: string | null; updatedAt: number }[];
  truncated: boolean;
};
type Reading = NonNullable<import("../types").ChatResponseMetadata["context"]>;
type Count = number | null;
export type ContextTurn = {
  runId: string;
  at: number;
  model: string | null;
  context: Reading | null;
  inputTokens: Count;
  outputTokens: Count;
  cachedInputTokens: Count;
  cacheWriteInputTokens: Count;
  totalTokens: Count;
  toolCalls: number;
  durationMs: Count;
};
export type ContextStats = {
  profileId: string;
  sessionId: string;
  updatedAt: number;
  runId: string | null;
  current: Reading | null;
  composition: import("../types").ContextComposition | null;
  turns: ContextTurn[];
  truncated: boolean;
  turnOffset: number;
  counts: { userMessages: number; replies: number; toolCalls: number; compactions: number };
  tools: { name: string; count: number }[];
};
export type ContextSummary = {
  total: Count;
  reported: number;
  input: Count;
  output: Count;
  cached: Count;
  written: Count;
  hitRate: Count;
  complete: number;
  split: Count[];
  peak: Count;
  duration: Count;
  timed: number;
};
export type ContextReport = { stats: ContextStats; summary: ContextSummary };

async function request<T = ExtensionList>(
  action: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await jsonFetch<T>(
      "/__api/extensions/" + action,
      body
        ? {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : { cache: "no-store" },
    );
  } catch (error) {
    throw failure(error instanceof ApiError ? error.code : undefined);
  }
}
export const nativeExtensions = {
  list: () => request("list"),
  sessions: (expectedRevision: number, profileId: string, signal: AbortSignal) =>
    request<{ stats: SessionList; summary: null }>(
      "context",
      {
        id: contextExtension.id,
        expectedRevision,
        profileId,
        sessionId: null,
        runId: null,
      },
      signal,
    ),
  context: (
    expectedRevision: number,
    profileId: string,
    sessionId: string,
    runId: string | null,
    signal: AbortSignal,
  ) =>
    request<ContextReport>(
      "context",
      { id: contextExtension.id, expectedRevision, profileId, sessionId, runId },
      signal,
    ),
  install: (manifest: ExtensionManifest, expectedRevision: number) =>
    request("install", { manifest, expectedRevision }),
  assign: (id: string, profileIds: string[], expectedRevision: number) =>
    request("assign", { id, profileIds, expectedRevision }),
  rollback: (id: string, expectedRevision: number) => request("rollback", { id, expectedRevision }),
  remove: (id: string, expectedRevision: number) => request("remove", { id, expectedRevision }),
  test: (id: string, toolName: string, args: Record<string, unknown>, expectedRevision: number) =>
    request<{ output: unknown }>("test", { id, toolName, arguments: args, expectedRevision }),
};
