import type { CronModels, NativeCronModelSelection, UnifiedAgent } from "../types";

// The main process resolves saved model versions before publishing the catalog or panel state.
export const isOpenAILive = (model?: string) => model?.startsWith("gpt-live-") === true;

export type VoiceTurn = {
  id: string;
  startedAt: number;
  model: string;
  question: string;
  answer: string;
  delegated?: boolean;
  userEventId?: string;
  interrupted?: boolean;
};
export type CompanionPanel = {
  backgroundTask?: string;
  windowOnly?: boolean;
  executing?: string;
  typedPending?: boolean;
  realtime?: RealtimeProfile["model"];
  inputRate?: number;
  caption?: VoiceTurn;
  voiceConfigured?: boolean;
  voiceEnabled?: boolean;
  voiceActive?: boolean;
  listenId?: string;
  reconnecting?: string;
  retryAttempt?: number;
  resetInput?: boolean;
  sharingScreen?: boolean;
  speechTurnId?: string;
  playbackId?: string;
  previewing?: boolean;
  awaitingReply?: boolean;
  canResumeSpeech?: boolean;
  locale: string;
  agentId: string;
  name: string;
  model: string;
  source: string;
  paused: boolean;
  compact: boolean;
  glass: boolean;
  question: string;
  turnId?: string;
  startedAt?: number;
  userEventId?: string;
  accepted: boolean;
  sessionKey: string;
  backendId: string;
  error: string;
  hasHistory: boolean;
  canReadReply: boolean;
  saveScreenshots: boolean;
  motion?: {
    id: number;
    closing: boolean;
    x: number;
    y: number;
    size: number;
    width: number;
    height: number;
    duration: number;
  };
};
export type VoiceProfile = { url: string; speechModel: string; voice: string; enabled: boolean };
export type VoiceExpression = {
  pace: string;
  style: string;
  emotion: string;
  length: string;
  custom?: string;
};
export type RealtimeProfile = {
  model: string;
  voice: string;
  enabled: boolean;
  workspaceId?: string;
  agentContext?: boolean;
  continuousScreen?: boolean;
  expression?: VoiceExpression;
};
export type RealtimeModel = {
  model: string;
  name: string;
  voices: string[];
  provider: "openai" | "google" | "qwen";
  saved: Omit<RealtimeProfile, "enabled"> | null;
};
export type CompanionSettings = {
  direct?: { enabled: boolean; model: string; agent: string };
  realtimeModels?: RealtimeModel[];
  realtime?: RealtimeProfile | null;
  voice?: VoiceProfile | null;
  enabled: boolean;
  agent: string;
  selection: NativeCronModelSelection;
  catalog: CronModels;
  catalogError: boolean;
  agents: (UnifiedAgent & { key: string; backendName: string })[];
};
type Bridge<T> = {
  request: (action: string, input?: unknown) => Promise<{ result?: T; error?: string }>;
  onChange: (fn: (state: T) => void) => () => void;
};
const host = window as unknown as {
  openclawDesktop?: {
    desktopCompanion?: {
      request(
        action: "voiceTest" | "realtimeTest",
        input: unknown,
      ): Promise<{ result?: { sample: Uint8Array }; error?: string }>;
    } & Bridge<CompanionSettings>;
  };
  companionPanel?: {
    request(
      action: "voiceStart" | "voiceReady" | "voiceSpeechStart",
      input: { id: string },
    ): Promise<{ result?: string; error?: string }>;
    request(
      action: "voiceTurn" | "voiceChunk",
      input: { id: string; pcm: Uint8Array },
    ): Promise<{ result?: boolean; error?: string }>;
    request(
      action: "voiceNext",
      input: { id: string },
    ): Promise<{ result?: { audio: Uint8Array; pcm?: boolean; more: boolean }; error?: string }>;
    request(action: "session"): Promise<{
      result?: { key: string; sessionId?: string; backendId?: string };
      error?: string;
    }>;
  } & Bridge<CompanionPanel | boolean | string>;
};
export const companionSettings = host.openclawDesktop?.desktopCompanion;
export const companionPanel = host.companionPanel;

const messages: Record<string, [string, string]> = {
  VOICE_ACTION: [
    "操作已停止，请先核对应用中的结果。",
    "Stopped. Check the app before trying again.",
  ],
  VOICE_STYLE: [
    "请移除表达偏好中的敏感内容，最多输入 240 个字符。",
    "Remove sensitive text and keep speaking preferences within 240 characters.",
  ],
  VOICE_SAMPLE: [
    "无法生成试听请求，请检查 Mac 的普通话系统语音是否可用。",
    "Check that the Mandarin system voice is available on this Mac.",
  ],
  VOICE_WORKSPACE: [
    "请填写百炼北京地域的业务空间 ID。",
    "Enter the Beijing Model Studio workspace ID.",
  ],
  VOICE_CONTEXT: [
    "未能读取当前助理设定，请重新打开陪伴或关闭设定同步。",
    "Could not read this agent’s profile. Reopen Companion or disable context sharing.",
  ],
  VOICE_REPORT: [
    "后台任务已结束，语音播报失败，请查看会话。",
    "The task ended. Voice playback failed. See the conversation.",
  ],
  VOICE_HISTORY: [
    "本轮语音未能同步到陪伴会话，仍可继续对话。",
    "This voice exchange did not sync to Companion history. You can keep chatting.",
  ],
  VOICE_URL: [
    "请填写 HTTPS 服务地址。本机服务也可使用 HTTP。",
    "Enter an HTTPS URL. HTTP is allowed for localhost.",
  ],
  VOICE_KEY: ["请重新填写这个地址的 API Key。", "Enter the API key for this URL again."],
  VOICE_STORAGE: [
    "无法加密保存密钥，请检查钥匙串和磁盘空间。",
    "Could not securely save the key. Check Keychain and disk space.",
  ],
  VOICE_AUTH: [
    "语音服务拒绝访问，请检查 API Key 和模型权限。",
    "Check the API key and access to the voice models.",
  ],
  VOICE_BALANCE: [
    "语音服务余额不足（402），请检查该 API Key 所属账户的可用额度。",
    "Insufficient voice service balance (402). Check the quota for this API key.",
  ],
  VOICE_NETWORK: [
    "语音连接中断，请检查网络后重试。",
    "Voice connection lost. Check your network and retry.",
  ],
  VOICE_DNS: [
    "无法解析语音服务地址，请检查网络或代理设置。",
    "Cannot resolve the voice service address. Check your network or proxy.",
  ],
  VOICE_TLS: [
    "语音服务的安全连接失败，请检查证书或代理设置。",
    "Secure connection failed. Check the certificate or proxy.",
  ],
  VOICE_SERVICE: [
    "语音服务暂时不可用，请稍后重试。",
    "Voice service unavailable. Try again later.",
  ],
  VOICE_IDLE: ["语音会话因长时间空闲已关闭。", "The voice session ended due to inactivity."],
  VOICE_ENDED: ["语音服务已结束本次连接。", "The voice service ended this connection."],
  VOICE_POLICY: [
    "语音服务拒绝了当前会话，请检查模型和访问权限。",
    "The service rejected the session. Check model access.",
  ],
  VOICE_CONGESTED: [
    "语音发送积压，请稍后重试。",
    "Voice uploads are backed up. Try again shortly.",
  ],
  VOICE_RESUME: [
    "语音会话已过期，请重新开启语音。",
    "The voice session expired. Start voice chat again.",
  ],
  VOICE_INTERRUPTED: [
    "语音已恢复。上一句被打断，请先核对操作结果。",
    "Voice restored. The last turn was interrupted. Check any actions before retrying.",
  ],
  VOICE_RATE: ["语音服务限流或额度不足。", "Voice rate limit or quota reached."],
  VOICE_TIMEOUT: ["语音服务超时，请稍后重试。", "The voice service timed out. Try again later."],
  VOICE_MIC: [
    "无法使用麦克风，请检查系统设置中的权限和输入设备。",
    "Check the microphone and its permission in System Settings.",
  ],
  VOICE_MODEL: [
    "请检查语音模型权限、音色和服务配置。",
    "Check access to the voice model, voice and service settings.",
  ],
  VOICE_EMPTY: ["最近一条回复没有可朗读的内容。", "No readable text in the latest reply."],
  VOICE_DICTATION: [
    "请在系统设置中允许语音识别。你仍然可以打字提问。",
    "Allow Speech Recognition in System Settings. You can still type.",
  ],
  VOICE_OFFLINE: [
    "本机缺少当前语言的离线语音包。请在系统设置的「键盘 → 听写」中添加对应语言。",
    "Add your language in System Settings → Keyboard → Dictation for offline speech recognition.",
  ],
  VOICE_DICTATION_DISABLED: [
    "请在系统设置的「键盘」中打开「听写」，然后点麦克风图标。",
    "Turn on Dictation in System Settings → Keyboard, then click the microphone.",
  ],
  VOICE_TRANSCRIBE: [
    "未能识别这次请求，未交给助理执行。",
    "Could not transcribe the request for the agent.",
  ],
  VOICE_INPUT: [
    "录音失败，请检查麦克风后重试。",
    "Recording failed. Check your microphone and try again.",
  ],
  VOICE_LONG: [
    "单次说话超过 60 秒，已停止。请分段提问。",
    "Stopped after 60 seconds. Ask in shorter turns.",
  ],
  VOICE_SPEECH: [
    "朗读中断，请检查朗读模型和音色。",
    "Speech interrupted. Check the model and voice.",
  ],
  VOICE_PRIVATE: [
    "回复可能包含敏感信息，已跳过朗读。",
    "Speech skipped for a potentially sensitive reply.",
  ],
  PERMISSION: [
    "请在系统设置中允许 Shoggoth 录制屏幕，再重新开启陪伴模式。",
    "Allow screen recording for Shoggoth in System Settings, then enable Companion again.",
  ],
  SOURCE: ["当前屏幕不可用，请检查显示器后继续。", "Check your display and resume Companion."],
  CAPTURE: [
    "无法获取画面，请检查屏幕录制权限和当前显示器。",
    "Could not capture the current screen. Check screen recording access and the display.",
  ],
  QUESTION: ["问题太长，请缩短后重试。", "Shorten the question and try again."],
  BUSY: [
    "请回到陪伴浮窗，等待当前操作结束后再发送。",
    "Return to Companion and wait for the current action to finish before sending.",
  ],
  COMPANION_BUSY: [
    "这条会话正在更新，请稍后重试。",
    "The conversation is busy. Try again shortly.",
  ],
  COMPANION_STALE: [
    "会话或模型已变化，请重新开始陪伴。",
    "The conversation or model changed. Restart Companion.",
  ],
  COMPANION_SENSITIVE: [
    "问题或画面中可能有密码或密钥，已停止发送。请遮挡后重试。",
    "A possible password or key blocked sending. Hide it and try again.",
  ],
  COMPANION_MEDIA: [
    "无法在本机检查这张画面，已停止发送。",
    "The local image check failed. Nothing was sent.",
  ],
  COMPANION_STORAGE: [
    "文字已保存，本轮截图保存失败。请检查可用磁盘空间。",
    "Text saved. The screenshot could not be saved. Check available storage.",
  ],
  COMPANION_AUTH: [
    "请先登录这个助理使用的模型账户。",
    "Sign in to the model account for this agent first.",
  ],
  COMPANION_TIMEOUT: ["回答超时，请重试。", "The response timed out. Please try again."],
  COMPANION_UNAVAILABLE: [
    "这个助理暂时无法看图，请检查模型或切换助理。",
    "Check image support for this agent or choose another agent.",
  ],
  COMPANION_CANCELED: ["已停止回答。", "Stopped."],
  COMPANION_VERIFY: [
    "请在陪伴浮窗中确认消息状态，避免重复发送。",
    "Check the message in the companion panel before sending again.",
  ],
  COMPANION_MODEL: [
    "暂时无法回答，请检查模型连接和看图能力。",
    "Check the model connection and image support, then try again.",
  ],
};
export function companionError(code: string, zh: boolean) {
  return (
    messages[code]?.[zh ? 0 : 1] ??
    (zh ? "陪伴暂时不可用，请重试。" : "Companion is unavailable. Please try again.")
  );
}
