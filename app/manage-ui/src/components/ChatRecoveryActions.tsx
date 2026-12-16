import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import i18next from "../i18n";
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

export type ChatRecoveryCode = keyof typeof recoveryActions;
export type ChatRecoveryAction = (typeof recoveryActions)[ChatRecoveryCode][number];

export interface ChatRecoveryCopy {
  title: Record<ChatRecoveryCode, string>;
  reason: Record<ChatRecoveryCode, string>;
  action: Record<ChatRecoveryAction, string>;
  restartFromDesktop: string;
  compactReason: string;
  compactPending: string;
  compactUnavailable: string;
  compactBusy: string;
  missing: string;
  readFailed: string;
  details: string;
  editTimeout: string;
  editSize: string;
  modelSizeTitle: string;
  modelSize: string;
  modelSizeEdit: string;
}

export function chatRecoveryCopy(language: string): ChatRecoveryCopy {
  const fixedT = i18next.getFixedT(language.startsWith("zh") ? "zh-CN" : "en");
  return {
    title: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE: fixedT("chat.recovery.title.CODEX_RUNTIME_CLEANUP_INCOMPLETE"),
      PRODUCT_COMPACTION_TIMEOUT: fixedT("chat.recovery.title.PRODUCT_COMPACTION_TIMEOUT"),
      CONTEXT_INPUT_TOO_LARGE: fixedT("chat.recovery.title.CONTEXT_INPUT_TOO_LARGE"),
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE: fixedT("chat.recovery.title.CONTEXT_INPUT_TRANSPORT_TOO_LARGE"),
      CONTEXT_BORROWED_MEMORY_REVOKED: fixedT("chat.recovery.title.CONTEXT_BORROWED_MEMORY_REVOKED"),
      RUNTIME_OUTPUT_LIMIT_EXCEEDED: fixedT("chat.recovery.title.RUNTIME_OUTPUT_LIMIT_EXCEEDED"),
      CONTEXT_COMPACTION_REQUIRED: fixedT("chat.recovery.title.CONTEXT_COMPACTION_REQUIRED"),
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: fixedT("chat.recovery.title.PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE"),
    },
    reason: {
      CODEX_RUNTIME_CLEANUP_INCOMPLETE: fixedT("chat.recovery.reason.CODEX_RUNTIME_CLEANUP_INCOMPLETE"),
      PRODUCT_COMPACTION_TIMEOUT: fixedT("chat.recovery.reason.PRODUCT_COMPACTION_TIMEOUT"),
      CONTEXT_INPUT_TOO_LARGE: fixedT("chat.recovery.reason.CONTEXT_INPUT_TOO_LARGE"),
      CONTEXT_INPUT_TRANSPORT_TOO_LARGE: fixedT("chat.recovery.reason.CONTEXT_INPUT_TRANSPORT_TOO_LARGE"),
      CONTEXT_BORROWED_MEMORY_REVOKED: fixedT("chat.recovery.reason.CONTEXT_BORROWED_MEMORY_REVOKED"),
      RUNTIME_OUTPUT_LIMIT_EXCEEDED: fixedT("chat.recovery.reason.RUNTIME_OUTPUT_LIMIT_EXCEEDED"),
      CONTEXT_COMPACTION_REQUIRED: fixedT("chat.recovery.reason.CONTEXT_COMPACTION_REQUIRED"),
      PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: fixedT("chat.recovery.reason.PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE"),
    },
    action: {
      compact: fixedT("chat.recovery.action.compact"),
      model: fixedT("chat.recovery.action.model"),
      edit: fixedT("chat.recovery.action.edit"),
      supply: fixedT("chat.recovery.action.supply"),
      narrow: fixedT("chat.recovery.action.narrow"),
    },
    restartFromDesktop: fixedT("chat.recovery.restartFromDesktop"),
    compactReason: fixedT("chat.recovery.compactReason"),
    compactPending: fixedT("chat.recovery.compactPending"),
    compactUnavailable: fixedT("chat.recovery.compactUnavailable"),
    compactBusy: fixedT("chat.recovery.compactBusy"),
    missing: fixedT("chat.recovery.missing"),
    readFailed: fixedT("chat.recovery.readFailed"),
    details: fixedT("chat.recovery.details"),
    editTimeout: fixedT("chat.recovery.editTimeout"),
    editSize: fixedT("chat.recovery.editSize"),
    modelSizeTitle: fixedT("chat.recovery.modelSizeTitle"),
    modelSize: fixedT("chat.recovery.modelSize"),
    modelSizeEdit: fixedT("chat.recovery.modelSizeEdit"),
  };
}

export function chatRecoveryCode(code?: string, afterCompact = false): ChatRecoveryCode | undefined {
  if (code === "CONTEXT_COMPACTION_REQUIRED" || code === "PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE") {
    return afterCompact ? code : undefined;
  }
  if (afterCompact && code?.startsWith("RUNTIME_COMPACTION_")) return "PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE";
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
      setNotice((error as { code?: string })?.code === "COMPUTER_PERMISSION_RELOAD_BUSY"
        ? "settings.computerUse.reloadBusy" : "settings.computerUse.reloadFailed");
    } finally {
      pending.current = false;
      setRestarting(false);
    }
  };
  return <>
    <button type="button" disabled={restarting} onClick={restart}>
      {t(restarting ? "settings.serviceWorking" : "settings.shoggothRestart")}
    </button>
    {notice && <span role="status">{t(notice)}</span>}
  </>;
}

export default function ChatRecoveryActions({ code, onAction, detail, technicalCode = code, canPickModel = true,
  canCompactAndContinue = false, compactPending = false, modelLimitKnown = false }: {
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
  if (!canPickModel && code === "CONTEXT_INPUT_TOO_LARGE") reason = modelLimit ? copy.modelSizeEdit : copy.editSize;
  if (canCompactAndContinue && code === "PRODUCT_COMPACTION_TIMEOUT") reason = copy.compactReason;
  return <div className="chat-recovery-actions" data-recovery-code={code}>
    <strong>{modelLimit ? copy.modelSizeTitle : copy.title[code]}</strong>
    <p>{reason}</p>
    <div>{canRestart && <RestartBackgroundService />}{recoveryActions[code].filter(action => (canPickModel || action !== "model")
      && (canCompactAndContinue || action !== "compact")).map(action =>
      <button key={action} type="button" disabled={compactPending} onClick={() => onAction(action)}>
        {action === "compact" && compactPending ? copy.compactPending : copy.action[action]}
      </button>)}</div>
    <details><summary>{copy.details}</summary><pre>{detail?.includes(technicalCode) ? detail : [detail, technicalCode].filter(Boolean).join("\n")}</pre></details>
  </div>;
}
