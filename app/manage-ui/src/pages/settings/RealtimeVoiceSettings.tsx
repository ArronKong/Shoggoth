import { useState, type ReactNode } from "react";
import { Field, Option, Select, Switch, TextInput } from "../../components/Field";
import {
  isOpenAILive,
  type RealtimeModel,
  type RealtimeProfile,
  type VoiceExpression,
} from "../../lib/desktop-companion";
import { useVoicePreview } from "./useVoicePreview";
import styles from "./SettingsCompanion.module.css";

type Draft = {
  model: string;
  voice: string;
  apiKey: string;
  workspaceId: string;
  agentContext: boolean;
  continuousScreen?: boolean;
  expression: VoiceExpression;
};
const defaults = { style: "agent", pace: "normal", emotion: "natural", length: "brief" };
const speaking = [
  [
    "style",
    "说话风格",
    "Speaking style",
    [
      ["agent", "跟随助理", "Follow agent"],
      ["natural", "自然", "Natural"],
      ["gentle", "温柔", "Gentle"],
      ["lively", "活泼", "Lively"],
      ["calm", "沉稳", "Calm"],
      ["professional", "专业", "Professional"],
    ],
  ],
  [
    "pace",
    "语速",
    "Pace",
    [
      ["slowest", "很慢", "Very slow"],
      ["slow", "稍慢", "Slower"],
      ["normal", "正常", "Normal"],
      ["fast", "稍快", "Faster"],
      ["fastest", "很快", "Very fast"],
    ],
  ],
  [
    "emotion",
    "情绪表现",
    "Expression",
    [
      ["subtle", "克制", "Subtle"],
      ["natural", "自然", "Natural"],
      ["expressive", "丰富", "Expressive"],
    ],
  ],
  [
    "length",
    "回复长度",
    "Reply length",
    [
      ["brief", "简短", "Brief"],
      ["medium", "适中", "Medium"],
      ["detailed", "详细", "Detailed"],
    ],
  ],
] as const;
const qwenNames: Record<string, string> = {
  Tina: "甜甜",
  longanlingxin: "龙安灵心",
  Cindy: "林欣宜",
  Raymond: "林川野",
  Zane: "泽恩",
  Ryan: "甜茶",
  Mia: "舒然",
  Cici: "绵绵",
  Serena: "苏瑶",
  Evan: "江晨",
  Maia: "四月",
  Momo: "茉兔",
};

export default function RealtimeVoiceSettings({
  saved,
  models,
  agentName,
  zh,
  disabled,
  run,
  children,
}: {
  saved?: RealtimeProfile | null;
  models: RealtimeModel[];
  agentName?: string;
  zh: boolean;
  disabled: boolean;
  run: (action: string, value?: unknown) => Promise<boolean | undefined>;
  children?: ReactNode;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [draft, setDraft] = useState<Draft>();
  const [removing, setRemoving] = useState(false);
  const preview = useVoicePreview("realtimeTest", zh);
  const title = t("实时语音", "Realtime voice");
  const screenTitle = t("连续看屏", "Continuous screen sharing");
  const info = models.find((item) => item.model === (draft?.model ?? saved?.model)) ?? models[0];
  // Enabling companion can change the saved switch while this form is open.
  const continuousScreen = draft?.continuousScreen ?? info.saved?.continuousScreen ?? false;
  const service = {
    openai: "OpenAI",
    google: "Google AI Studio",
    qwen: t("阿里云百炼", "Alibaba Cloud Model Studio"),
  };
  const provider = service[info.provider];
  const workspace = info.provider === "qwen";
  const voiceLabel = (name: string) => {
    if (zh && workspace && qwenNames[name]) return qwenNames[name] + " · " + name;
    if (isOpenAILive(info.model)) {
      if (name === "bailin") return t("Bailin · 普通话女声", "Bailin · Mandarin, feminine");
      if (name === "tanyang") return t("Tanyang · 普通话男声", "Tanyang · Mandarin, masculine");
    }
    return name[0].toUpperCase() + name.slice(1);
  };
  const reuse =
    info.saved &&
    (!workspace || info.saved.workspaceId === draft?.workspaceId.trim().toLowerCase());
  const valid = draft && (reuse || draft.apiKey.trim()) && (!workspace || draft.workspaceId.trim());
  function update(next?: Draft) {
    preview.reset();
    setRemoving(false);
    setDraft(next);
  }
  function edit(item: RealtimeModel) {
    if (draft?.model === item.model) return;
    const shared = info.provider === item.provider ? draft : undefined;
    update({
      model: item.model,
      voice: item.saved?.voice ?? item.voices[0],
      apiKey: shared?.apiKey ?? "",
      workspaceId: item.saved?.workspaceId ?? "",
      agentContext: shared?.agentContext ?? item.saved?.agentContext ?? !item.saved,
      expression: item.saved?.expression ?? defaults,
    });
  }
  async function submit(remove = false) {
    if (disabled || preview.testing || (!remove && !valid)) return;
    preview.reset();
    const value = info.provider === "openai" ? { ...draft, continuousScreen } : draft;
    if (
      await run(remove ? "realtimeRemove" : "realtimeSave", remove ? { model: info.model } : value)
    ) {
      setDraft(undefined);
      setRemoving(false);
    }
  }
  const settings = (
    <div className={styles.voice} id="companion-realtime">
      <div className={styles.head}>
        <div className="settings-list-copy">
          <h4>{title}</h4>
          <p>
            {t(
              "点发送键左侧的麦克风开始对话。助理说话时也能随时插话。再点一次关麦，仍可打字。",
              "Click the mic next to Send to start talking. You can interrupt while the assistant speaks. Click again to turn off the mic and keep typing.",
            )}
          </p>
        </div>
        {saved ? (
          <Switch
            ariaLabel={title}
            checked={saved.enabled}
            disabled={disabled || !!draft}
            onChange={(enabled) => void run("realtimeEnabled", enabled)}
          />
        ) : (
          !draft && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={disabled}
              onClick={() => edit(info)}
            >
              {t("添加实时模型", "Add voice model")}
            </button>
          )
        )}
      </div>
      {(draft || saved) && (
        <div className={styles.modes}>
          {models.map((item) => (
            <button
              key={item.model}
              type="button"
              data-model={item.model}
              title={item.model}
              disabled={disabled || (!draft && saved?.enabled && info.model === item.model)}
              aria-pressed={info.model === item.model}
              onClick={() => {
                if (draft || !item.saved) edit(item);
                else void run("realtimeSave", item.saved);
              }}
            >
              <strong>{item.name}</strong>
              <span>
                {service[item.provider]} ·{" "}
                {isOpenAILive(item.model)
                  ? t("全双工 · 支持连续看屏", "Duplex · Live screen available")
                  : item.model === "gemini-live-duplex-1"
                    ? t("全双工 · 画面流", "Duplex · Video")
                    : item.provider === "qwen"
                      ? t("单帧截图", "Screenshot")
                      : t("支持连续看屏", "Live screen available")}
                {item.saved ? t(" · 已配置", " · Saved") : ""}
              </span>
            </button>
          ))}
        </div>
      )}
      {saved && !draft && (
        <div className={styles.modelRow}>
          <p className={styles.voiceHint}>
            {voiceLabel(saved.voice)} ·{" "}
            {saved.agentContext
              ? t("同步助理设定和记忆", "Agent context on")
              : t("未同步助理设定和记忆", "Agent context off")}
            {saved.agentContext && agentName ? " · " + agentName : ""}
          </p>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={disabled}
            onClick={() => edit(info)}
          >
            {t("编辑", "Edit")}
          </button>
        </div>
      )}
      {info.provider === "openai" && (draft || saved) && (
        <div className={styles.modelRow}>
          <div className="settings-list-copy">
            <h4>{screenTitle}</h4>
            <p>
              {isOpenAILive(info.model)
                ? t(
                    "开麦时，以视频方式向 OpenAI 共享所选窗口或屏幕，关麦即停，可能增加费用。关闭此选项时，每轮只共享屏幕文字。",
                    "While the mic is on, OpenAI receives live video of the selected window or screen. Muting stops the stream. Extra charges may apply. When off, only screen text is shared each turn.",
                  )
                : t(
                    "开麦时，持续向 OpenAI 发送所选窗口或屏幕的变化画面，关麦即停，可能增加费用。关闭此选项时，每轮只共享一张截图。",
                    "While the mic is on, OpenAI receives updated images of the selected window or screen. Muting stops the stream. Extra charges may apply. When off, one screenshot is shared per turn.",
                  )}
            </p>
          </div>
          <Switch
            ariaLabel={screenTitle}
            checked={continuousScreen}
            disabled={disabled || (!draft && !saved?.enabled)}
            onChange={(continuousScreen) => {
              if (draft) update({ ...draft, continuousScreen });
              else if (saved?.enabled && info.saved)
                void run("realtimeSave", { ...info.saved, continuousScreen });
            }}
          />
        </div>
      )}
      {draft && (
        <form
          ref={preview.form}
          className={styles.voiceForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className={styles.credentials}>
            <Field label={provider + " API Key"}>
              <TextInput
                type="password"
                value={draft.apiKey}
                name="companion-realtime-key"
                required={!reuse}
                placeholder={
                  reuse
                    ? t("已加密保存，留空沿用", "Leave blank to reuse saved key")
                    : t("输入密钥", "Enter API key")
                }
                autoComplete="new-password"
                maxLength={4096}
                spellCheck={false}
                disabled={disabled}
                onChange={(e) => update({ ...draft, apiKey: e.target.value })}
              />
            </Field>
            {workspace && (
              <Field label={t("业务空间 ID（北京）", "Workspace ID (Beijing)")}>
                <TextInput
                  name="companion-workspace"
                  value={draft.workspaceId}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={63}
                  disabled={disabled}
                  placeholder="Workspace ID"
                  onChange={(e) => update({ ...draft, workspaceId: e.target.value })}
                />
              </Field>
            )}
          </div>
          <section className={styles.expression} data-voice-expression>
            <div className={styles.expressionTitle}>
              <h4>{t("声音与表达", "Voice and delivery")}</h4>
              <button
                type="button"
                disabled={disabled}
                onClick={() => update({ ...draft, expression: defaults })}
              >
                {t("重置表达", "Reset delivery")}
              </button>
            </div>
            <div className={styles.audition}>
              <Field label={t("音色", "Voice")}>
                <Select
                  title={t("音色", "Voice")}
                  value={draft.voice}
                  disabled={disabled}
                  onChange={(voice) => update({ ...draft, voice })}
                >
                  {info.voices.map((name) => (
                    <Option key={name} value={name}>
                      {voiceLabel(name)}
                    </Option>
                  ))}
                </Select>
              </Field>
              <button
                type="button"
                className="btn-secondary"
                data-audition
                disabled={disabled || !valid}
                onClick={() => (preview.testing ? preview.reset() : void preview.play(draft))}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="15"
                  height="15"
                  aria-hidden="true"
                  fill="currentColor"
                >
                  <path
                    d={
                      preview.testing
                        ? "M4 4h8v8H4z"
                        : "M4 2.8a.8.8 0 0 1 1.2-.7l8.2 5.2a.8.8 0 0 1 0 1.4l-8.2 5.2A.8.8 0 0 1 4 13.2z"
                    }
                  />
                </svg>
                {preview.testing ? t("取消试听", "Cancel preview") : t("试听", "Preview")}
              </button>
            </div>
            {preview.player}
            <div className={styles.delivery}>
              {speaking.map(([key, cn, en, choices]) => (
                <Field key={key} label={t(cn, en)}>
                  <Select
                    title={t(cn, en)}
                    value={draft.expression[key]}
                    disabled={disabled}
                    onChange={(value) =>
                      update({ ...draft, expression: { ...draft.expression, [key]: value } })
                    }
                  >
                    {choices.map(([id, label, english]) => (
                      <Option key={id} value={id}>
                        {id === "agent" && !draft.agentContext
                          ? t("模型默认", "Model default")
                          : t(label, english)}
                      </Option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <Field label={t("表达偏好（选填）", "Speaking preferences (optional)")}>
              <TextInput
                name="companion-speaking"
                maxLength={240}
                disabled={disabled}
                autoComplete="off"
                value={draft.expression.custom ?? ""}
                placeholder={t(
                  "比如，像朋友一样聊天，重点前稍微停顿。",
                  "Speak like a friend. Pause before key points.",
                )}
                onChange={(e) =>
                  update({ ...draft, expression: { ...draft.expression, custom: e.target.value } })
                }
              />
            </Field>
            <p className={styles.voiceHint}>
              {t(
                "试听用固定中文短句和当前表达偏好，不开麦、不截图，也不读取助理资料。可能产生少量费用。",
                "Preview reads a short English phrase using your speaking preferences. No mic, screen or agent data. API charges may apply.",
              )}
            </p>
          </section>
          <div className={styles.contextRow}>
            <div className="settings-list-copy">
              <h4>
                {t("同步助理设定和记忆", "Share agent context")}
                {agentName ? " · " + agentName : ""}
              </h4>
              <p>
                {t(
                  "向所选服务发送助理身份、性格、用户偏好、相关记忆、最近陪伴消息和任务状态。",
                  "Share identity, personality, preferences, relevant memories, recent Companion messages and task status with this provider.",
                )}
              </p>
            </div>
            <Switch
              checked={draft.agentContext}
              ariaLabel={t("同步助理设定和记忆", "Share agent context")}
              disabled={disabled}
              onChange={(agentContext) => update({ ...draft, agentContext })}
            />
          </div>
          <p className={styles.voiceHint}>
            {info.model === "gemini-live-duplex-1" ? (
              t(
                "此模型主要针对英语优化，中文表现和工具响应可能不稳定。全双工对话期间会向 Google 发送麦克风音频、约每秒一帧的共享画面",
                "Optimized for English. Other languages and tool timing may vary. During duplex calls, Google receives microphone audio, about one shared frame per second",
              )
            ) : info.model === "gemini-4-live" || info.model === "gemini-live-1" ? (
              t(
                "开启实时电脑操作后，开麦期间会持续向 Gemini 分享屏幕变化和可见窗口信息。对话会发送语音、屏幕画面",
                "With real-time desktop control on, screen changes and visible windows are shared with Gemini while the mic is on. Conversations include speech, screen images",
              )
            ) : isOpenAILive(info.model) ? (
              <>
                {t(
                  "GPT-Live 支持全双工。对话期间，包括助理说话时，麦克风音频会持续发送给 OpenAI。",
                  "GPT-Live uses full duplex. During a conversation, audio streams to OpenAI even while the assistant speaks. ",
                )}
                {continuousScreen
                  ? t("还会发送共享画面", "OpenAI also receives shared video")
                  : t(
                      "每轮还会发送本机识别的屏幕文字",
                      "Each turn also includes screen text recognized on your Mac",
                    )}
              </>
            ) : continuousScreen ? (
              t("向 OpenAI 发送语音、共享画面", "OpenAI receives speech, shared images")
            ) : (
              <>
                {t("每轮向", "Each turn sends audio to ")} {provider}{" "}
                {t("发送语音、一张截图", "with one screenshot")}
              </>
            )}
            {draft.agentContext
              ? t("和最近 6 条陪伴消息。", " and up to six recent Companion messages.")
              : t(
                  "和当前模型最近三轮语音对话。",
                  " and up to three recent voice exchanges with this model.",
                )}
            {t(
              "完整语音问答以文字存入当前陪伴会话。委派任务时按截图设置保存。按量计费。",
              " Completed voice exchanges are saved as text in this Companion conversation. Screenshot settings apply to delegated tasks. API charges apply.",
            )}
          </p>
          <div className={styles.actions}>
            {info.saved && (
              <button
                type="button"
                className={styles.remove}
                disabled={disabled || preview.testing}
                onClick={() => (removing ? void submit(true) : setRemoving(true))}
              >
                {removing
                  ? t("确认移除", "Confirm removal")
                  : t("移除 ", "Remove ") + provider + t(" 密钥", " key")}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={disabled}
              onClick={() => update()}
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="submit"
              className="btn-dark btn-sm"
              disabled={disabled || !valid || preview.testing}
            >
              {t("保存并开启", "Save and enable")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
  // Desktop authorization belongs to the saved model, never to the draft.
  return (
    <>
      {settings}
      {!draft && children}
    </>
  );
}
