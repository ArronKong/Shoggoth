import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { Switch } from "../../components/Field";
import CompanionVoiceSettings from "./CompanionVoiceSettings";
import RealtimeVoiceSettings from "./RealtimeVoiceSettings";
import CronAgentPicker from "../cron/CronAgentPicker";
import { CronTaskModelField } from "../cron/CronModelPicker";
import {
  companionError,
  companionSettings as host,
  isOpenAILive,
  type CompanionSettings,
} from "../../lib/desktop-companion";
import styles from "./SettingsCompanion.module.css";

export default function SettingsCompanion({ disabled }: { disabled: boolean }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const location = useLocation();
  const [state, setState] = useState<CompanionSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const submitting = useRef(false);
  const run = useCallback(async (action = "get", value?: unknown, background = false) => {
    if (!host || submitting.current) return;
    submitting.current = action !== "get";
    const seq = ++sequence.current;
    setBusy(!background);
    setError("");
    try {
      const reply = await host.request(action, value);
      if (seq !== sequence.current) return;
      const data = reply.result;
      if (!data) {
        setError(reply.error || "OPEN");
        return;
      }
      setState(data);
      return true;
    } catch {
      if (seq === sequence.current) setError("OPEN");
    } finally {
      if (seq === sequence.current) {
        submitting.current = false;
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    if (!host) return;
    void run();
    const off = host.onChange(() => {
      void run();
    });
    return () => {
      ++sequence.current;
      off();
    };
  }, [run]);
  const ready = !!state && !disabled;
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (ready && new URLSearchParams(location.search).get("section") === "companion") {
      document.getElementById("settings-companion")?.scrollIntoView({ block: "start" });
    }
  }, [ready, location.key, location.search]);
  if (!host) return null;
  const locked = disabled || busy;
  const title = zh ? "开启陪伴模式" : "Enable companion mode";
  const agents = state?.agents ?? [];
  const current = agents.find((row) => row.key === state?.agent);
  const backends = [
    ...new Map(
      agents.map((row) => [row.backendId, { id: row.backendId, name: row.backendName }]),
    ).values(),
  ];
  const byBackend = Object.fromEntries(
    backends.map(({ id }) => [id, agents.filter((row) => row.backendId === id)]),
  );
  return (
    <div id="settings-companion" className="settings-list-row">
      <div className={styles.head}>
        <div className="settings-list-copy">
          <h4>{title}</h4>
          <p>
            {zh
              ? "向助理提问时，浮窗所在屏幕的截图会发给所选模型，随问题保存在本机。"
              : "Questions to the agent share the panel’s screen with the selected model and save the screenshot with the question locally."}
          </p>
          {state?.realtime?.enabled && (
            <p>
              {zh
                ? "每次开启陪伴模式，当前模型支持的「连续看屏」和「实时电脑操作」会默认开启，可在下方关闭。"
                : "Each time you turn on companion mode, continuous screen sharing and real-time desktop control turn on where supported. You can turn them off below."}
            </p>
          )}
        </div>
        <Switch
          ariaLabel={title}
          checked={!!state?.enabled}
          disabled={locked || !state || (!state.enabled && !current)}
          onChange={(v) => void run("enabled", v)}
        />
      </div>
      {state && (
        <div className={`${styles.controls} cron-form`}>
          {!current ? (
            <div className={styles.actions}>
              <p className="ui-hint">
                {zh
                  ? "暂无可用助理。请先连接支持图片输入的助理。"
                  : "Connect an agent that supports image input."}
              </p>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={locked}
                onClick={() => void run()}
              >
                {zh ? "刷新" : "Refresh"}
              </button>
            </div>
          ) : (
            <div id="companion-choice" className="field-row">
              <CronAgentPicker
                value={{ backendId: current.backendId, agentId: current.id }}
                backends={backends}
                agents={byBackend}
                loading={busy}
                failedBackends={[]}
                onRetry={() => void run()}
                disabled={locked}
                onChange={({ backendId, agentId }) => {
                  const next = state.agents.find(
                    (row) => row.backendId === backendId && row.id === agentId,
                  );
                  if (next && next.key !== current.key) void run("agent", next.key);
                }}
              />
              <CronTaskModelField
                backendId={current.backendId}
                agentId={current.id}
                kind="native"
                label={zh ? "模型" : "Model"}
                value={state.selection}
                disabled={locked}
                catalog={{
                  data: state.catalog,
                  error: state.catalogError,
                  refresh: () => void run("get", undefined, true),
                }}
                onChange={(choice) => {
                  if (choice && choice.model !== state.selection.model)
                    void run("model", { agent: current.key, ...choice });
                }}
              />
            </div>
          )}
        </div>
      )}
      {!!state?.realtimeModels?.length && (
        <RealtimeVoiceSettings
          zh={zh}
          saved={state.realtime}
          models={state.realtimeModels}
          agentName={current?.name}
          disabled={locked}
          run={run}
        >
          {state.direct && state.realtime?.enabled && (
            <DirectSettings
              key={state.direct.agent + state.direct.model}
              direct={state.direct}
              continuousScreen={state.realtime.continuousScreen}
              run={run}
              disabled={locked}
              zh={zh}
            />
          )}
        </RealtimeVoiceSettings>
      )}
      {/* 普通语音设置暂时仅供隔离的语音测试构建使用。 */}
      {import.meta.env.MODE === "companion-voice-test" && state && (
        <CompanionVoiceSettings zh={zh} saved={state.voice} disabled={locked} run={run} />
      )}
      {error && (
        <div className={styles.error} role="alert">
          {companionError(error, zh)}
          {error === "PERMISSION" && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => void run("permission")}
            >
              {zh ? "打开系统设置" : "Open System Settings"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DirectSettings({
  zh,
  direct,
  continuousScreen,
  disabled,
  run,
}: {
  zh: boolean;
  direct: NonNullable<CompanionSettings["direct"]>;
  continuousScreen?: boolean;
  disabled: boolean;
  run: (action: string, input: unknown) => Promise<boolean | undefined>;
}) {
  const label = zh ? "实时电脑操作" : "Real-time desktop control";
  const voiceOnly = direct.model === "qwen3.8-omni-flash-realtime";
  return (
    <section id="companion-direct" className={styles.voice}>
      <div className={styles.head}>
        <div className="settings-list-copy">
          <h4>{label}</h4>
          <p>
            {zh
              ? "助理可以打开应用，在指定窗口后台点击和输入，无需逐次确认，可随时停止。说「圈给我看，我自己操作」，助理会标出位置并讲解。"
              : "The assistant can open apps, click and type in a target window in the background without asking each time. Stop at any time. Say “Show me where, I’ll do it myself” for a marker and instructions."}
          </p>
          <p className={styles.voiceHint}>
            {direct.model === "gemini-4-live" || direct.model === "gemini-live-1"
              ? zh
                ? "开麦时，Gemini 会持续接收共享范围内的变化画面和可见窗口信息。关麦后仅在文字提问或核对操作时取图。可联网搜索，问答以文字保存。"
                : "While the mic is on, Gemini receives screen changes and visible window details within the shared area. With the mic off, it gets images only for typed requests and action checks. Web search is available. Chats are saved as text."
              : direct.model === "gemini-live-duplex-1"
                ? zh
                  ? "语音对话期间持续共享麦克风和画面。可以直接操作电脑和联网搜索，文字提问由当前助理处理。"
                  : "Duplex conversations stream audio and shared images. Voice can control the desktop and search the web. Typed questions go to your agent."
                : isOpenAILive(direct.model)
                  ? zh
                    ? `GPT-Live 转写后，本机可直接处理「刷新」等指令。必要时会通过同一 OpenAI API 将转写和${continuousScreen ? "共享画面" : "屏幕文字"}发给 GPT-6 Luna，可能额外计费。复杂任务和文字消息交给当前助理。`
                    : `Your Mac handles commands like “Refresh” locally after GPT-Live transcribes them. GPT-6 Luna may receive the transcript and ${continuousScreen ? "shared view" : "screen text"} via the same OpenAI API. Extra charges may apply. Complex tasks and typed messages go to your agent.`
                  : zh
                    ? `实时模型会收到${voiceOnly ? "语音" : "语音或文字"}提问和截图。查询公开信息时可使用联网搜索。问答以文字保存。`
                    : `The model receives ${voiceOnly ? "speech" : "speech or text"} and a screenshot. Public questions may use web search. Conversations are saved as text.`}
          </p>
        </div>
        <Switch
          ariaLabel={label}
          checked={direct.enabled}
          disabled={disabled}
          onChange={(enabled) =>
            void run("directSave", { agent: direct.agent, model: direct.model, enabled })
          }
        />
      </div>
    </section>
  );
}
