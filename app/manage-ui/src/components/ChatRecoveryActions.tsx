import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { desktopBackgroundRestartAvailable, reloadDesktopComputerPermissions } from "../api/client";
import "./ChatRecoveryActions.css";

const recoveryActions = {
  CODEX_RUNTIME_CLEANUP_INCOMPLETE: [],
  PRODUCT_COMPACTION_TIMEOUT: ["compact", "model", "edit"],
  CONTEXT_INPUT_TOO_LARGE: ["edit", "model"],
  CONTEXT_INPUT_TRANSPORT_TOO_LARGE: ["edit"],
  CONTEXT_BORROWED_MEMORY_REVOKED: ["supply"],
  RUNTIME_OUTPUT_LIMIT_EXCEEDED: ["narrow"],
  CONTEXT_COMPACTION_REQUIRED: ["model", "edit"],
  PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: ["model", "edit"],
} as const;

const recoveryCopy = {
  "zh-CN": {
    title: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE: "尚未确认上一次 Codex 进程已退出",
      PRODUCT_COMPACTION_TIMEOUT: "摘要超时，本轮尚未发送",
      CONTEXT_INPUT_TOO_LARGE: "本条输入超过发送上限",
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE: "本轮输入超过传输上限",
      CONTEXT_BORROWED_MEMORY_REVOKED: "资料访问权限已撤回",
      RUNTIME_OUTPUT_LIMIT_EXCEEDED: "输出超限，未能确认完整回复",
      CONTEXT_COMPACTION_REQUIRED: "压缩后仍超出容量，本轮尚未发送",
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: "压缩未能完成，本轮尚未发送",
    },
    reason: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE: "请重启 Shoggoth 后台，再重新发送这条消息。",
      PRODUCT_COMPACTION_TIMEOUT:
        "当前模型还需要摘要才能接收这条消息。可以换一个上下文窗口更大的模型，或缩短原消息。",
      CONTEXT_INPUT_TOO_LARGE:
        "这条消息、附件和必需指令合计超过发送上限。可以缩短文字、分段发送或移除附件。如果受模型窗口限制，也可以选择窗口更大的模型。",
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE:
        "本轮输入超过当前运行时的单次传输上限。可以缩短文字、分段发送或移除较大的附件。",
      CONTEXT_BORROWED_MEMORY_REVOKED:
        "本轮已经引用了权限被撤回的资料。请补充有权使用的资料，或调整问题后继续。",
      RUNTIME_OUTPUT_LIMIT_EXCEEDED:
        "运行时输出超过容量上限，已有操作可能已执行。可以缩小任务范围后继续。",
      CONTEXT_COMPACTION_REQUIRED:
        "原消息和保留的上下文仍超出当前模型的容量。可以选择窗口更大的模型，或编辑原消息。",
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE:
        "当前运行时未能完成原生压缩。可以选择窗口更大的模型，或编辑原消息。",
    },
    action: {
      compact: "压缩上下文",
      model: "选择模型",
      edit: "编辑原消息",
      supply: "补充可用资料",
      narrow: "缩小任务范围",
    },
    restartFromDesktop:
      "请打开 Shoggoth 桌面端，在「设置 → 电脑操作」中选择「重启后台」，然后重新发送这条消息。",
    compactReason: "可以尝试原生压缩，成功后会接着处理这条消息。",
    compactPending: "正在启动压缩…",
    compactUnavailable: "暂时无法启动压缩。可以稍后重试、选择模型或编辑原消息。",
    compactBusy: "请等当前任务结束，再点「压缩上下文」。",
    missing: "这段历史里没有可恢复的原消息，可以在输入框写下新的提问。",
    readFailed: "暂时读不到原消息，可以再点一次操作按钮，或直接编辑输入框。",
    details: "技术详情",
    editTimeout: "可用历史仍放不进当前模型。可以缩短原消息，重新指定需要处理的内容。",
    editSize: "这条消息、附件和必需指令合计超过当前上限。可以缩短文字、分段发送或移除附件。",
    modelSizeTitle: "本条输入超过模型容量",
    modelSize:
      "这条消息、附件和必需指令合计超过当前模型的上下文窗口。可以选择窗口更大的模型，或缩短原消息。",
    modelSizeEdit:
      "这条消息、附件和必需指令合计超过当前模型的上下文窗口。可以缩短文字、分段发送或移除附件。",
  },
  en: {
    title: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE:
        "Shoggoth could not confirm that the previous Codex process exited",
      PRODUCT_COMPACTION_TIMEOUT: "Summary timed out before sending",
      CONTEXT_INPUT_TOO_LARGE: "Input exceeds the sending limit",
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE: "Input exceeds the runtime size limit",
      CONTEXT_BORROWED_MEMORY_REVOKED: "Source access was withdrawn",
      RUNTIME_OUTPUT_LIMIT_EXCEEDED: "Output limit reached before the reply could be verified",
      CONTEXT_COMPACTION_REQUIRED: "Context still exceeds capacity after compaction",
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: "Compaction could not finish before sending",
    },
    reason: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE:
        "Restart the Shoggoth background service, then send this message again.",
      PRODUCT_COMPACTION_TIMEOUT:
        "This model still needs a summary to accept the message. Choose a model with a larger context window or shorten your message.",
      CONTEXT_INPUT_TOO_LARGE:
        "The message, attachments and required instructions exceed the sending limit. Shorten the text, send it in sections or remove an attachment. A model with a larger window can help if the model’s context limit was reached.",
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE:
        "This input exceeds the runtime’s per-request size limit. Shorten the text, send it in sections, or remove large attachments.",
      CONTEXT_BORROWED_MEMORY_REVOKED:
        "This turn used material whose access was withdrawn. Provide a source you can use or revise the question.",
      RUNTIME_OUTPUT_LIMIT_EXCEEDED:
        "Runtime output exceeded the limit. Earlier actions may have run. Narrow the request to continue.",
      CONTEXT_COMPACTION_REQUIRED:
        "The original message and retained history still exceed this model’s capacity. Choose a model with a larger window or edit the original message.",
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE:
        "The current runtime could not complete native compaction. Choose a model with a larger window or edit the original message.",
    },
    action: {
      compact: "Compact context",
      model: "Choose model",
      edit: "Edit original message",
      supply: "Add available sources",
      narrow: "Narrow the request",
    },
    restartFromDesktop:
      "In the Shoggoth desktop app, go to Settings → Computer Use and select Restart background service. Then send this message again.",
    compactReason:
      "Try native compaction. This message will continue if compaction makes enough room.",
    compactPending: "Starting compaction…",
    compactUnavailable:
      "Compaction could not start. Try again later, choose a model or edit the original message.",
    compactBusy: "Wait for the current task to finish, then select Compact context.",
    missing:
      "The original message is unavailable in this history. You can write a new question in the composer.",
    readFailed:
      "The original message could not be loaded. Try the action again or edit the composer directly.",
    details: "Technical details",
    editTimeout:
      "The available history still exceeds the current model’s window. Shorten the message or specify which material to use.",
    editSize:
      "The message, attachments and required instructions exceed the current limit. Shorten the text, send it in sections or remove an attachment.",
    modelSizeTitle: "Input exceeds the model’s context limit",
    modelSize:
      "The message, attachments and required instructions exceed this model’s context window. Choose a model with a larger window or shorten the original message.",
    modelSizeEdit:
      "The message, attachments and required instructions exceed this model’s context window. Shorten the text, send it in sections, or remove an attachment.",
  },
};

export function chatRecoveryCopy(language: string) {
  return recoveryCopy[language.startsWith("zh") ? "zh-CN" : "en"];
}

export type ChatRecoveryCode = keyof typeof recoveryActions;
export type ChatRecoveryAction = (typeof recoveryActions)[ChatRecoveryCode][number];
export function chatRecoveryCode(
  code?: string,
  afterCompact = false,
): ChatRecoveryCode | undefined {
  if (code === "CONTEXT_COMPACTION_REQUIRED" || code === "PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE") {
    return afterCompact ? code : undefined;
  }
  if (afterCompact && code?.startsWith("RUNTIME_COMPACTION_"))
    return "PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE";
  if (code && Object.hasOwn(recoveryActions, code)) return code as ChatRecoveryCode;
}

function RestartBackgroundService() {
  const { t } = useTranslation();
  const pending = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [notice, setNotice] = useState("");
  const restart = async () => {
    if (pending.current) return;
    pending.current = true;
    setRestarting(true);
    setNotice("");
    try {
      await reloadDesktopComputerPermissions();
      setNotice("common.agentServiceRestarted");
    } catch (error) {
      setNotice(
        (error as { code?: string })?.code === "COMPUTER_PERMISSION_RELOAD_BUSY"
          ? "settings.computerUse.reloadBusy"
          : "settings.computerUse.reloadFailed",
      );
    } finally {
      pending.current = false;
      setRestarting(false);
    }
  };
  return (
    <>
      <button type="button" disabled={restarting} onClick={restart}>
        {t(restarting ? "settings.serviceWorking" : "settings.computerUse.reload")}
      </button>
      {notice && <span role="status">{t(notice)}</span>}
    </>
  );
}

export default function ChatRecoveryActions({
  code,
  onAction,
  detail,
  technicalCode = code,
  canPickModel = true,
  canCompactAndContinue = false,
  compactPending = false,
  modelLimitKnown = false,
}: {
  code: ChatRecoveryCode;
  onAction: (action: ChatRecoveryAction) => void;
  canPickModel?: boolean;
  canCompactAndContinue?: boolean;
  compactPending?: boolean;
  modelLimitKnown?: boolean;
  detail?: string;
  technicalCode?: string;
}) {
  const { i18n } = useTranslation();
  const copy = chatRecoveryCopy(i18n.language);
  const modelLimit = code === "CONTEXT_INPUT_TOO_LARGE" && modelLimitKnown;
  const restartNeeded = code === "CODEX_RUNTIME_CLEANUP_INCOMPLETE";
  const canRestart = restartNeeded && desktopBackgroundRestartAvailable();
  let reason = copy.reason[code];
  if (restartNeeded && !canRestart) reason = copy.restartFromDesktop;
  if (modelLimit) reason = copy.modelSize;
  if (!canPickModel && code === "PRODUCT_COMPACTION_TIMEOUT") reason = copy.editTimeout;
  if (!canPickModel && code === "CONTEXT_INPUT_TOO_LARGE")
    reason = modelLimit ? copy.modelSizeEdit : copy.editSize;
  if (canCompactAndContinue && code === "PRODUCT_COMPACTION_TIMEOUT") reason = copy.compactReason;
  return (
    <div className="chat-recovery-actions" data-recovery-code={code}>
      <strong>{modelLimit ? copy.modelSizeTitle : copy.title[code]}</strong>
      <p>{reason}</p>
      <div>
        {canRestart && <RestartBackgroundService />}
        {recoveryActions[code]
          .filter(
            (action) =>
              (canPickModel || action !== "model") &&
              (canCompactAndContinue || action !== "compact"),
          )
          .map((action) => (
            <button
              key={action}
              type="button"
              disabled={compactPending}
              onClick={() => onAction(action)}
            >
              {action === "compact" && compactPending ? copy.compactPending : copy.action[action]}
            </button>
          ))}
      </div>
      <details>
        <summary>{copy.details}</summary>
        <pre>
          {detail?.includes(technicalCode)
            ? detail
            : [detail, technicalCode].filter(Boolean).join("\n")}
        </pre>
      </details>
    </div>
  );
}
