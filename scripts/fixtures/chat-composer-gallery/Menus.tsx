import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import ChatModelMenu, {
  type ModelMenuChoice,
} from "../../../app/manage-ui/src/pages/ChatModelMenu";
import ChatThinkFastMenu from "../../../app/manage-ui/src/pages/ChatThinkFastMenu";
import ChatPermissionMenu from "../../../app/manage-ui/src/pages/ChatPermissionMenu";
import ChatContextMeter from "../../../app/manage-ui/src/components/ChatContextMeter";
import { IconActivity, IconCommand, IconModel } from "../../../app/manage-ui/src/pages/chatIcons";
import { sessionContextMeter } from "../../../app/manage-ui/src/lib/chatContextMeter";
import { localizePermissionMode } from "../../../app/manage-ui/src/lib/permissionModeText";
import glass from "../../../app/manage-ui/src/pages/immersive/ImmersiveChat.module.css";
import { permissions, type Scene } from "./scenes";

const catalog: ModelMenuChoice[] = [
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    provider: "openai",
    providerName: "OpenAI",
    bindingId: "codex",
    runtime: "codex",
    runtimeName: "Codex",
    isDefault: true,
    inputTokenLimit: 256_000,
  },
  {
    id: "gpt-5.4-mini",
    name: "GPT-5.4 mini",
    provider: "openai",
    providerName: "OpenAI",
    bindingId: "codex",
    runtime: "codex",
    runtimeName: "Codex",
    inputTokenLimit: 128_000,
  },
  {
    id: "gemini-3.1-pro-preview",
    name: "Gemini 3.1 Pro",
    provider: "google",
    providerName: "Google",
    bindingId: "gemini",
    runtime: "gemini-cli",
    runtimeName: "Gemini CLI",
    inputTokenLimit: 1_000_000,
  },
];
const runtimes = [
  { runtime: "codex", bindingId: "codex", name: "Codex", available: true },
  { runtime: "gemini-cli", bindingId: "gemini", name: "Gemini CLI", available: true },
];
const effortLevels = ["low", "medium", "high", "xhigh"];

export function ComposerControls({ scene }: { scene: Scene }) {
  const { t } = useTranslation();
  const immersive = scene.mode === "immersive";
  const [model, setModel] = useState(catalog[0]);
  const [modelStatus, setModelStatus] = useState(scene.model);
  const [effort, setEffort] = useState("high");
  const [fast, setFast] = useState(scene.fast === "on");
  const [permission, setPermission] = useState("auto-review");
  const [contextPercent, setContextPercent] = useState(scene.contextPercent);
  const modelOpened = useRef(false);
  const emptyModelList =
    modelStatus === "loading" || modelStatus === "error" || modelStatus === "empty";
  const modelPicker = !scene.noSession && (
    <div className={immersive ? glass.modelControls : "chat-composer__model-controls"}>
      <span
        className={
          immersive
            ? `${glass.modelWrap}${modelStatus === "stale" ? ` ${glass.stale}` : ""}`
            : modelStatus === "stale"
              ? "is-stale"
              : undefined
        }
      >
        <ChatModelMenu
          models={emptyModelList ? [] : catalog}
          runtimeGroups={emptyModelList ? undefined : runtimes}
          activeModel={model.id}
          activeProvider={model.provider}
          activeBindingId={model.bindingId}
          disabled={modelStatus === "locked"}
          pending={modelStatus === "pending"}
          loading={modelStatus === "loading"}
          loadError={modelStatus === "error"}
          recoveryRequiredTokens={modelStatus === "recovery" ? 410_000 : undefined}
          onRefresh={
            modelStatus === "error"
              ? () => {
                  if (modelOpened.current) setModelStatus(undefined);
                  modelOpened.current = true;
                }
              : undefined
          }
          onSelect={(id) => {
            setModel(catalog.find((item) => item.id === id) ?? catalog[0]);
            setModelStatus(undefined);
          }}
        />
      </span>
    </div>
  );
  const thinking = !scene.noSession && (
    <ChatThinkFastMenu
      levels={effortLevels}
      value={effort}
      defaultValue="high"
      defaultLabel={t("chat.thinkingTitle", { defaultValue: "思考强度" })}
      levelLabel={(level) => t(`chat.thinkLevel.${level}`)}
      fastCapable={scene.fast !== "unavailable"}
      fastOn={fast}
      onChangeFast={setFast}
      onChangeThinking={setEffort}
      triggerClassName={immersive ? glass.pill : undefined}
      appearance={immersive ? "dark" : "auto"}
    />
  );
  const permissionPicker = !scene.noSession && (
    <ChatPermissionMenu
      options={permissions.map((option) => localizePermissionMode(option, t))}
      activeMode={permission}
      onSelect={(option) => setPermission(option.id)}
      disabled={scene.reconnecting || scene.model === "stale"}
      triggerClassName={immersive ? glass.pill : undefined}
      appearance={immersive ? "dark" : "default"}
    />
  );
  const context = contextPercent !== undefined && (
    <ChatContextMeter
      meter={sessionContextMeter(
        { totalTokens: contextPercent * 2000, contextTokens: 200_000 },
        false,
      )}
      backend="preview"
      agentId="preview"
      sessionKey="preview"
      native={false}
      reply={null}
      contextReplies={null}
      runInFlight={Boolean(scene.running)}
      busy={false}
      compacting={Boolean(scene.compacting)}
      onCompact={() => setContextPercent(28)}
    />
  );

  return immersive ? (
    <div className={glass.barLeft}>
      {modelPicker}
      {permissionPicker}
      {context}
      {thinking}
    </div>
  ) : (
    <div
      className="chat-composer__left"
      title={scene.running ? t("chat.settingsNextTurn") : undefined}
    >
      {modelPicker}
      {thinking}
      <div className="chat-composer__permissions">
        {permissionPicker}
        {context}
      </div>
    </div>
  );
}

const commands = [
  {
    name: "help",
    description: "查看当前会话可用命令",
    icon: IconCommand,
    category: "会话",
    source: "Shoggoth",
    instant: true,
  },
  {
    name: "model",
    description: "查看或切换当前模型",
    icon: IconModel,
    category: "模型与生成",
    source: "Codex",
    args: "<model>",
  },
  {
    name: "think",
    description: "调整思考强度",
    icon: IconActivity,
    category: "模型与生成",
    source: "Codex",
    args: "<level>",
    options: effortLevels,
  },
];

export function useSlashMenu(scene: Scene, draft: string, setDraft: (text: string) => void) {
  const { t } = useTranslation();
  const [status, setStatus] = useState(scene.catalog ?? "ready");
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const enabled = scene.mode !== "group" && scene.mode !== "background" && !scene.noSession;
  const query = /^\/(\w*)$/u.exec(draft);
  const args = /^\/(\w+) (\w*)$/u.exec(draft);
  const argCommand = args && commands.find((cmd) => cmd.name === args[1] && cmd.options);
  const options = argCommand?.options?.filter((item) => item.startsWith(args?.[2] ?? "")) ?? [];
  const matches = query
    ? commands.filter(
        (cmd) => cmd.name.startsWith(query[1]) && (status === "ready" || cmd.source === "Shoggoth"),
      )
    : [];
  const commandMode = Boolean(query);
  const open = enabled && dismissed !== draft && (commandMode || options.length > 0);
  const count = commandMode ? matches.length : options.length;
  const highlighted = Math.min(index, count - 1);

  function updateDraft(text: string) {
    setIndex(0);
    setDismissed(null);
    setDraft(text);
  }

  function choose(item: number, fill = false) {
    const command = matches[item];
    if (!commandMode && options[item]) {
      const text = `/${argCommand?.name} ${options[item]}`;
      setDraft(text);
      setDismissed(text);
    } else if (command) {
      if (command.instant && !fill) updateDraft("");
      else updateDraft(`/${command.name} `);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") setDismissed(draft);
    else if (count && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setIndex((highlighted + direction + count) % count);
    } else if (count && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
      choose(highlighted, event.key === "Tab");
    } else return false;
    event.preventDefault();
    return true;
  }

  const catalogStatus = {
    ready: t("chat.slashCatalogReady", { count: commands.length }),
    waiting: t("chat.slashWaiting"),
    loading: t("chat.slashLoading"),
    error: t("chat.slashLoadFailed", { message: "连接已超时" }),
    unsupported: "当前运行时未提供命令目录。",
  }[status];
  const menu = open && (
    <div
      className="slash-menu"
      data-preview-floating
      role="listbox"
      aria-label={t(commandMode ? "chat.slashCommands" : "chat.argOptions")}
      onMouseDown={(event) => event.preventDefault()}
    >
      {commandMode ? (
        <>
          <div className="slash-menu__catalog" role="status">
            <span>{catalogStatus}</span>
            {status !== "waiting" && status !== "loading" && (
              <button type="button" onClick={() => setStatus("ready")}>
                {t("chat.slashRefresh")}
              </button>
            )}
          </div>
          {!matches.length && <div className="slash-menu__label">{t("chat.slashNoMatches")}</div>}
          {matches.map((command, item) => (
            <div key={command.name}>
              {(item === 0 || matches[item - 1].category !== command.category) && (
                <div className="slash-menu__label">{command.category}</div>
              )}
              <button
                type="button"
                role="option"
                aria-selected={item === highlighted}
                className={`slash-menu__item${item === highlighted ? " is-active" : ""}`}
                onMouseMove={() => setIndex(item)}
                onClick={() => choose(item)}
              >
                <span className="slash-menu__icon">
                  <command.icon />
                </span>
                <span className="slash-menu__name">/{command.name}</span>
                {command.args && <span className="slash-menu__args">{command.args}</span>}
                <span className="slash-menu__desc" title={command.description}>
                  {command.description}
                </span>
                <span className="slash-menu__badge">{command.source}</span>
                {command.options && (
                  <span className="slash-menu__badge">
                    {t("chat.slashOptionCount", { count: command.options.length })}
                  </span>
                )}
                {command.instant && (
                  <span className="slash-menu__badge">{t("chat.slashInstant")}</span>
                )}
              </button>
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="slash-menu__label">
            /{argCommand?.name} — {argCommand?.description}
          </div>
          {options.map((option, item) => (
            <button
              type="button"
              key={option}
              role="option"
              aria-selected={item === highlighted}
              className={`slash-menu__item${item === highlighted ? " is-active" : ""}`}
              onMouseMove={() => setIndex(item)}
              onClick={() => choose(item)}
            >
              <span className="slash-menu__name">{option}</span>
              <span className="slash-menu__desc">
                /{argCommand?.name} {option}
              </span>
            </button>
          ))}
        </>
      )}
      <div className="slash-menu__footer">
        <kbd>↑↓</kbd> {t("chat.kbdNavigate")}　<kbd>Tab</kbd> {t("chat.kbdFill")}
        {"　"}
        <kbd>Enter</kbd> {t(commandMode ? "chat.kbdSelect" : "chat.kbdRun")}　<kbd>Esc</kbd>{" "}
        {t("chat.kbdClose")}
      </div>
    </div>
  );
  return { menu, updateDraft, onKeyDown };
}
