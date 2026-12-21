import { useState } from "react";
import { Field, Option, Select, Switch, TextInput } from "../../components/Field";
import { useVoicePreview } from "./useVoicePreview";
import type { VoiceProfile } from "../../lib/desktop-companion";
import styles from "./SettingsCompanion.module.css";

const defaults: VoiceProfile = {
  url: "https://api.xiaomimimo.com/v1",
  speechModel: "mimo-v2.5-tts",
  voice: "mimo_default",
  enabled: true,
};
const voices = ["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"];
type Draft = VoiceProfile & { apiKey: string };

export default function CompanionVoiceSettings({
  zh,
  saved,
  disabled,
  run,
}: {
  zh: boolean;
  saved?: VoiceProfile | null;
  disabled: boolean;
  run: (action: string, value?: unknown) => Promise<boolean | undefined>;
}) {
  const [draft, setDraft] = useState<Draft>();
  const preview = useVoicePreview("voiceTest", zh);
  const [removing, setRemoving] = useState(false);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const reuse = saved && draft?.url.trim() === saved.url;
  const valid =
    draft && draft.url.trim() && (reuse || draft.apiKey.trim()) && draft.speechModel.trim();
  const locked = disabled || preview.testing;
  function edit(next?: Draft) {
    setDraft(next);
    preview.reset();
    setRemoving(false);
  }
  async function submit(action: "voiceSave" | "voiceRemove") {
    if (!locked && (await run(action, action === "voiceRemove" ? undefined : draft))) edit();
  }
  const field = (key: "apiKey" | "url" | "speechModel", label: string, placeholder?: string) =>
    draft && (
      <Field label={label}>
        <TextInput
          type={key === "apiKey" ? "password" : key === "url" ? "url" : "text"}
          value={draft[key]}
          disabled={locked}
          placeholder={placeholder}
          name={"companion-" + key}
          autoComplete={key === "apiKey" ? "new-password" : "off"}
          autoCapitalize="off"
          spellCheck={false}
          required={key !== "apiKey" || !reuse}
          maxLength={key === "apiKey" ? 4096 : key === "url" ? 1024 : 192}
          onChange={(e) => edit({ ...draft, [key]: e.target.value })}
        />
      </Field>
    );
  const voiceName = (id: string) => (id === "mimo_default" ? t("默认音色", "Default voice") : id);
  const title = t("语音对话", "Voice chat");
  return (
    <div className={styles.voice} id="companion-voice">
      <div className={styles.head}>
        <div className="settings-list-copy">
          <h4>{title}</h4>
          <p>
            {t(
              "开启陪伴时自动开麦，朗读时也能随时插话。点麦克风可关闭收音和自动朗读，仍可打字。收起浮窗即停麦。",
              "Companion listens when opened. You can interrupt spoken replies. Click the mic to stop listening and automatic reading. You can still type. Collapsing stops the mic.",
            )}
          </p>
        </div>
        {saved ? (
          <Switch
            ariaLabel={title}
            checked={saved.enabled}
            disabled={locked || !!draft}
            onChange={(enabled) => void run("voiceEnabled", enabled)}
          />
        ) : (
          !draft && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={locked}
              onClick={() => edit({ ...defaults, apiKey: "" })}
            >
              {t("添加语音模型", "Add voice model")}
            </button>
          )
        )}
      </div>
      {saved && !draft && (
        <div className={styles.modelRow}>
          <div className="settings-list-copy">
            <h4>{t("语音模型", "Voice model")}</h4>
            <p>
              {saved.speechModel} · {voiceName(saved.voice)}
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={locked}
            onClick={() => edit({ ...saved, apiKey: "" })}
          >
            {t("编辑", "Edit")}
          </button>
        </div>
      )}
      {draft && (
        <form
          ref={preview.form}
          className={styles.voiceForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) void submit("voiceSave");
          }}
        >
          <div className={styles.voicePair}>
            {field("url", t("服务地址 URL", "Base URL"), defaults.url)}
            {field(
              "apiKey",
              "API Key",
              reuse
                ? t("已加密保存，留空沿用", "Saved securely. Leave blank to reuse")
                : t("输入 API Key", "Enter API key"),
            )}
            {field("speechModel", t("模型 ID", "Model ID"), defaults.speechModel)}
            <Field label={t("音色", "Voice")}>
              <Select
                value={draft.voice}
                disabled={locked}
                onChange={(voice) => edit({ ...draft, voice })}
              >
                {voices.map((id) => (
                  <Option key={id} value={id}>
                    {voiceName(id)}
                  </Option>
                ))}
              </Select>
            </Field>
          </div>
          <p className={styles.voiceHint}>
            {t(
              "语音服务只接收要朗读的文字。开麦后由 Mac 本机听写，说完自动将问题和截图发给助理。",
              "Only the text to read goes to the voice service. With the mic on, this Mac transcribes your speech and sends each question and a screenshot to the agent.",
            )}
          </p>
          {preview.player}
          <div className={styles.actions}>
            {saved && (
              <button
                type="button"
                className={styles.remove}
                disabled={locked}
                onClick={() => (removing ? void submit("voiceRemove") : setRemoving(true))}
              >
                {removing ? t("确认移除", "Confirm removal") : t("移除", "Remove")}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={locked || !valid}
              onClick={() => void preview.play(draft)}
              title={t(
                "用固定短句试听，可能产生少量费用。",
                "Synthesize a short test phrase. Charges may apply.",
              )}
            >
              {preview.testing ? t("生成中…", "Generating…") : t("试听", "Preview")}
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={locked}
              onClick={() => edit()}
            >
              {t("取消", "Cancel")}
            </button>
            <button type="submit" className="btn-dark btn-sm" disabled={locked || !valid}>
              {saved ? t("保存", "Save") : t("保存并开启", "Save and enable")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
