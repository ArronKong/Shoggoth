import { ContextMenu } from "@base-ui/react/context-menu";
import { isOpenAILive, type CompanionPanel } from "../lib/desktop-companion";
import type { useCompanionVoice } from "./useCompanionVoice";
import { IconMic, IconStop } from "./chatIcons";
import styles from "./DesktopCompanion.module.css";

export function CompanionVoiceButton({
  state,
  voice,
  busy,
  status,
}: {
  state: CompanionPanel;
  voice: ReturnType<typeof useCompanionVoice>;
  busy: boolean;
  status?: string;
}) {
  const t = (cn: string, en: string) => (state.locale === "zh-CN" ? cn : en);
  const { realtime, previewing, awaitingReply } = state;
  const model =
    realtime === "gemini-live-1"
      ? "Gemini Live 1"
      : realtime === "gemini-live-duplex-1"
        ? "Gemini Live Duplex 1"
        : realtime === "gemini-4-live"
          ? "Gemini 4 Live"
          : realtime === "qwen3.8-omni-flash-realtime"
            ? "Qwen3.8 Omni"
            : isOpenAILive(realtime)
              ? realtime?.replace("gpt-live-", "GPT-Live ")
              : realtime
                ? "GPT-Realtime 2.1"
                : "";
  const playing = !!state.playbackId;
  const armed = !!state.listenId;
  const stopAudio = t("停止朗读", "Stop audio");
  const action = armed
    ? t("关闭语音对话", "End voice chat")
    : playing
      ? stopAudio
      : t("开启语音对话", "Start voice chat");
  const secondary =
    playing && armed && !realtime
      ? { label: stopAudio, run: voice.stopReading }
      : state.canReadReply && !armed && !playing && !busy && !previewing
        ? { label: t("朗读最近回复", "Read latest reply"), run: voice.read }
        : null;
  const latency =
    model && state.caption && voice.firstAudioMs !== undefined
      ? t("首音 ", "First audio ") + (voice.firstAudioMs / 1000).toFixed(2) + " s"
      : "";
  const sharing =
    state.sharingScreen && (isOpenAILive(realtime) || realtime === "gpt-realtime-2.1")
      ? t("正在向 OpenAI 共享画面", "Sharing screen with OpenAI")
      : "";
  const hint = [
    model,
    sharing,
    action,
    status,
    latency,
    secondary && t("右键可选", "Right-click for ") + secondary.label,
  ]
    .filter(Boolean)
    .join(" · ");
  const waiting =
    state.reconnecting ||
    previewing ||
    busy ||
    awaitingReply ||
    voice.phase === "transcribing" ||
    voice.phase === "starting";
  const mode = playing ? "stop" : armed ? (waiting ? "waiting" : "recording") : "idle";
  const button = (
    <button
      type="button"
      className={styles.mic}
      data-voice-control={mode}
      disabled={!playing && !armed && (busy || previewing || awaitingReply)}
      aria-pressed={playing && !armed ? undefined : armed}
      aria-label={action}
      title={hint}
      onClick={armed ? voice.mute : playing ? voice.stopReading : voice.listen}
    >
      {mode === "recording" ? (
        <span aria-hidden="true" className={styles.meter}>
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      ) : mode === "stop" ? (
        <IconStop />
      ) : mode === "waiting" ? (
        <span aria-hidden="true" className={styles.waiting} />
      ) : (
        <IconMic />
      )}
      {status && (
        <span className={styles.voiceStatus} role="status">
          {status}
        </span>
      )}
    </button>
  );
  if (!secondary) return button;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={button} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner collisionPadding={8} className={styles.voiceMenu}>
          <ContextMenu.Popup className={styles.voicePopup}>
            <ContextMenu.Item className={styles.voiceOption} onClick={secondary.run}>
              {secondary.label}
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
