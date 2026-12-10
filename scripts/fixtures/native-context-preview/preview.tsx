import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import zh from "../../../app/manage-ui/src/i18n/locales/zh-CN";
import errors from "../../../app/agent-service/chat-error-messages.json";
import ChatLiveActivityBubble from "../../../app/manage-ui/src/components/ChatLiveActivityBubble";
import ChatRecoveryActions, {
  chatRecoveryCode,
  type ChatRecoveryAction,
} from "../../../app/manage-ui/src/components/ChatRecoveryActions";
import TurnTimeline from "../../../app/manage-ui/src/components/TurnTimeline/TurnTimeline";
import { withStartupWait } from "../../../app/manage-ui/src/lib/chatRunWait";
import {
  createTimeline,
  reduceTimeline,
  type TurnEvent,
} from "../../../app/manage-ui/src/lib/turnTimeline";
import avatar from "../../../app/assets/agent-avatars/builtin/Shoggoth.jpg";
import { scenes, runtimes, type Scene, type Step } from "./scenes";
import "../../../app/manage-ui/src/styles.css";
import "../../../app/manage-ui/src/pages/ChatPage.css";
import "./preview.css";

declare const __SEARCH_SAMPLE__: {
  firstLine: string;
  match: string;
  marker: string;
  lines: string[];
  totalLines: number;
};
const sample = __SEARCH_SAMPLE__;
const i18n = i18next.createInstance();
void i18n.init({
  lng: "zh-CN",
  fallbackLng: false,
  initImmediate: false,
  resources: { "zh-CN": { translation: zh } },
  interpolation: { escapeValue: false },
});
const errorText: Record<string, string> = { ...errors.runtime, ...errors.productContext };
const time = (n: number) =>
  [Math.floor(n / 60), n % 60].map((value) => String(value).padStart(2, "0")).join(":");
const stepErrorCode = (step: Step) => chatRecoveryCode(step.error, step.afterCompact);
const sceneEntries = scenes.map((scene, index) => ({
  scene,
  index,
  errorStep: scene.steps.findLastIndex((step) => !!stepErrorCode(step)),
}));
const groups = [
  { name: "会出现红色报错", entries: sceneEntries.filter((entry) => entry.errorStep >= 0) },
  ...[...new Set(scenes.map((scene) => scene.category))].map((name) => ({
    name,
    entries: sceneEntries.filter((entry) => entry.scene.category === name && entry.errorStep < 0),
  })),
].filter((group) => group.entries.length > 0);
type Position = { scene: number; step: number; matrix: boolean };
function position(): Position {
  const [id, step] = location.hash.slice(1).split("/");
  const scene = Math.max(
    0,
    scenes.findIndex((item) => item.id === id),
  );
  return {
    scene,
    step: Math.min(Math.max(Number(step) || 0, 0), scenes[scene].steps.length - 1) | 0,
    matrix: id === "runtimes",
  };
}

function ToolActivity({ step }: { step: number }) {
  const events: TurnEvent[] = [
    {
      kind: "tool",
      toolCallId: "search",
      name: "exec_command",
      phase: "start",
      args: { cmd: "rg -n '首版预览' 会议纪要.md" },
    },
  ];
  if (step >= 1)
    events.push({
      kind: "tool",
      toolCallId: "search",
      name: "exec_command",
      phase: "result",
      result: [sample.firstLine, sample.marker, sample.match].join("\n"),
    });
  if (step >= 2)
    events.push(
      {
        kind: "tool",
        toolCallId: "read",
        name: "read_file",
        phase: "start",
        args: { path: "会议纪要.md", offset: 417, limit: 10 },
      },
      {
        kind: "tool",
        toolCallId: "read",
        name: "read_file",
        phase: "result",
        result: sample.lines.join("\n"),
      },
    );
  const timeline = events.reduce(
    (state, event, i) => reduceTimeline(state, event, 1000 + i * 1000),
    createTimeline(),
  );
  return (
    <div className="demo-tool">
      <TurnTimeline
        steps={timeline.steps}
        status={step === 0 ? "running" : "done"}
        showDurations={false}
        autoFollow={false}
        detail
      />
    </div>
  );
}

function Chat({
  scene,
  step,
  index,
  onCompact,
}: {
  scene: Scene;
  step: Step;
  index: number;
  onCompact: () => void;
}) {
  const bg = step.view === "history",
    live = ["running", "waiting", "tool", "toolRead", "partial"].includes(step.view);
  const code = stepErrorCode(step);
  const [openedCompaction, setOpenedCompaction] = useState(false);
  const [compactionSince] = useState(Date.now);
  const compactionSteps = withStartupWait([], {
    kind: "starting",
    stage: "compacting",
    reason: null,
    since: compactionSince,
  });
  const openCompaction = () => setOpenedCompaction(true);
  const [draft, setDraft] = useState<string | null>(null);
  const [model, setModel] = useState("当前模型");
  const [picker, setPicker] = useState(false);
  const [attachment, setAttachment] = useState(
    scene.id === "oversize" || scene.id === "input-transport",
  );
  const [sent, setSent] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const focusDraft = () => requestAnimationFrame(() => input.current?.focus());
  const recover = (action: ChatRecoveryAction) => {
    if (action === "compact") {
      onCompact();
      return;
    }
    setDraft((current) => current ?? scene.question);
    setPicker(action === "model");
    if (action !== "model") focusDraft();
  };
  return (
    <section className="demo-chat" aria-label="聊天界面">
      <header className="demo-chat-head">
        <img src={avatar} width="36" height="36" alt="" />
        <div>
          <strong>小助手</strong>
          <small>主会话</small>
        </div>
        <span className="chat-caption">聊天预览</span>
      </header>
      <div className="demo-transcript" aria-live="polite">
        <div className="chat-group is-user">
          <div className="chat-group__stack">
            <div className="chat-bubble">{scene.question}</div>
          </div>
        </div>
        <div className="chat-group is-assistant">
          <div className="chat-group__stack">
            {step.view === "waiting" && (
              <ChatLiveActivityBubble
                className="chat-bubble"
                onOpen={openCompaction}
                preview={
                  <TurnTimeline
                    steps={compactionSteps}
                    status="running"
                    onOpenPreview={openCompaction}
                  />
                }
              />
            )}
            {step.view === "running" && (
              <ChatLiveActivityBubble className="chat-bubble" preview={null} />
            )}
            {(step.view === "tool" || step.view === "toolRead") && <ToolActivity step={index} />}
            {step.answer && (
              <div className="chat-bubble">
                {step.answer}
                {step.view === "partial" && index !== 1 && (
                  <span className="demo-caret" aria-hidden="true" />
                )}
              </div>
            )}
            {code && (
              <div className="chat-bubble is-error" data-error-code={code}>
                <ChatRecoveryActions
                  code={code}
                  detail={errorText[code]}
                  technicalCode={step.error}
                  onAction={recover}
                  canCompactAndContinue={step.compactAndContinue}
                  modelLimitKnown={step.requiredInputTokens !== undefined}
                />
              </div>
            )}
            {openedCompaction && (
              <section className="demo-record" aria-label="实时动态">
                <TurnTimeline steps={compactionSteps} status="running" detail />
                <button type="button" onClick={() => setOpenedCompaction(false)}>
                  收起动态
                </button>
              </section>
            )}
          </div>
        </div>
        {sent && (
          <div className="chat-group is-user">
            <div className="chat-group__stack">
              <div className="chat-bubble">{sent}</div>
            </div>
          </div>
        )}
      </div>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute */}
      <div className="demo-composer" aria-label="示意输入区">
        {draft !== null ? (
          <>
            <textarea
              ref={input}
              aria-label="原消息草稿"
              value={draft}
              rows={2}
              onChange={(event) => setDraft(event.target.value)}
            />
            {attachment && (
              <button
                className="demo-attachment"
                type="button"
                aria-label="移除示例附件 归档.pdf"
                onClick={() => setAttachment(false)}
              >
                归档.pdf ×
              </button>
            )}
          </>
        ) : (
          <span>给 小助手 发消息</span>
        )}
        {picker && (
          <fieldset className="demo-picker">
            <legend>选择示例模型</legend>
            {["当前模型", "大窗口模型"].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={model === name}
                onClick={() => {
                  setModel(name);
                  setPicker(false);
                  focusDraft();
                }}
              >
                {name}
                {step.requiredInputTokens && name === "大窗口模型" ? " · 预计可容纳" : ""}
              </button>
            ))}
          </fieldset>
        )}
        <div>
          <span className="demo-model">
            <i aria-hidden="true" />
            {code ? model : "Codex"}
          </span>
          <span className="demo-composer-state" role="status">
            {draft !== null
              ? "正在编辑示例"
              : sent
                ? "已在预览中发送"
                : bg || !live
                  ? "可以发送"
                  : "本轮进行中"}
          </span>
          {draft !== null ? (
            <button
              className="demo-submit"
              type="button"
              disabled={!draft.trim()}
              onClick={() => {
                setSent(draft);
                setDraft(null);
                setPicker(false);
              }}
            >
              发送示例
            </button>
          ) : (
            <span className="demo-send" aria-hidden="true">
              {live ? "■" : "↑"}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function Source({ step }: { step: number }) {
  const [page, setPage] = useState(0);
  return (
    <section className="source-example" aria-label="示例搜索原文">
      <div className="source-head">
        <strong>{step === 1 ? "模型收到的摘录" : "回读示例原文"}</strong>
        <span>会议纪要.md</span>
      </div>
      {step === 1 ? (
        <>
          <p>{sample.firstLine}</p>
          <code>{sample.marker}</code>
          <p>
            <mark>{sample.match}</mark>
          </p>
        </>
      ) : (
        <>
          <ol start={417 + page * 5}>
            {sample.lines.slice(page * 5, page * 5 + 5).map((line) => (
              <li key={line}>{line === sample.match ? <mark>{line}</mark> : line}</li>
            ))}
          </ol>
          <div className="page-controls">
            <button type="button" disabled={!page} onClick={() => setPage(0)}>
              上一页
            </button>
            <span>第 {page + 1} / 2 页</span>
            <button type="button" disabled={!!page} onClick={() => setPage(1)}>
              下一页
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function Stage({
  scene,
  index,
  playing,
  select,
  toggle,
  compact,
}: {
  scene: Scene;
  index: number;
  playing: boolean;
  select: (i: number) => void;
  toggle: () => void;
  compact: () => void;
}) {
  const step = scene.steps[index];
  const tone =
    step.view === "error" ? "error" : index === scene.steps.length - 1 ? "done" : "active";
  return (
    <main className="preview-main">
      <div className="overline">
        <span className="key-dot" />
        {scene.category}
      </div>
      <h1>{scene.title}</h1>
      <div className="stage-body">
        <Chat key={index} scene={scene} step={step} index={index} onCompact={compact} />
        <aside className="stage-readout" aria-label="后台状态说明">
          <div className="readout-caption">
            <span>后台状态</span>
            {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute */}
            <span className="demo-clock" aria-label={"示例时间 " + time(step.at)}>
              {time(step.at)}
            </span>
          </div>
          <div className={"step-symbol " + tone} aria-hidden="true">
            {tone === "error" ? "!" : tone === "done" ? "✓" : "◷"}
          </div>
          <h2>{step.label}</h2>
          <p>{step.why}</p>
          <dl>
            {step.facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {step.error && <code className="error-id">{step.error}</code>}
          {scene.id === "hold" && (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
            <div className="timer-meter" aria-label={"可选等待 " + Math.min(step.at, 60) + " 秒"}>
              <div>
                <span style={{ transform: "scaleX(" + Math.min(step.at / 60, 1) + ")" }} />
              </div>
              <small>0 秒</small>
              <small>前台上限 1 分钟</small>
            </div>
          )}
        </aside>
      </div>
      <section className="player" aria-label="状态回放">
        <div className="player-head">
          <div>
            <strong>状态回放</strong>
            <span>示例时间</span>
          </div>
          <button type="button" className="play-button" onClick={toggle}>
            <span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span>
            {playing ? "暂停" : index === scene.steps.length - 1 ? "重新播放" : "播放"}
          </button>
        </div>
        <ol
          className="timeline-list"
          style={{ "--steps": scene.steps.length } as React.CSSProperties}
        >
          {scene.steps.map((item, i) => (
            <li key={item.label} className={i < index ? "past" : i === index ? "current" : ""}>
              <button
                type="button"
                aria-current={i === index ? "step" : undefined}
                onClick={() => select(i)}
              >
                <i aria-hidden="true" />
                <span>{time(item.at)}</span>
                <b>{item.label}</b>
              </button>
            </li>
          ))}
        </ol>
      </section>
      {scene.id === "search" && [1, 2].includes(index) && <Source key={index} step={index} />}
    </main>
  );
}

function Matrix() {
  return (
    <main className="preview-main matrix">
      <div className="overline">
        <span className="key-dot" />7 个原生运行时
      </div>
      <h1>运行时覆盖</h1>
      <p className="matrix-intro">
        普通单聊最多为可选整理等待 1 分钟。输入确实放不进模型时，按运行时支持的方式完成必要压缩。
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
      <div className="matrix-table" role="table" aria-label="七个运行时能力对照">
        {/* biome-ignore lint/a11y/useFocusableInteractive: preserve baseline interactive markup */}
        {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
        <div className="matrix-head" role="row">
          {["运行时", "产品摘要", "原生整理", "超大搜索结果"].map((x) => (
            // biome-ignore lint/a11y/useFocusableInteractive: preserve baseline interactive markup
            // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
            <span key={x} role="columnheader">
              {x}
            </span>
          ))}
        </div>
        {runtimes.map((runtime) => (
          // biome-ignore lint/a11y/useFocusableInteractive: preserve baseline interactive markup
          // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
          <div className="matrix-row" key={runtime.name} role="row">
            {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
            <strong role="cell">{runtime.name}</strong>
            {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
            <span role="cell">
              <small>产品摘要</small>
              {runtime.summary}
            </span>
            {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
            <span role="cell">
              <small>原生整理</small>
              {runtime.native}
            </span>
            {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
            <span role="cell">
              <small>搜索结果</small>
              {runtime.search}
            </span>
          </div>
        ))}
      </div>
      <p className="matrix-foot">
        产品摘要按 1 分钟无进展、10
        分钟总预算计时。摘要超时后，如果原消息仍需整理，系统优先尝试当前线程支持的原生压缩。压缩后核对原消息、附件和历史的容量。各
        CLI 自带搜索工具的覆盖范围见表。
      </p>
    </main>
  );
}

function Preview() {
  const [at, setAt] = useState(position),
    [playing, setPlaying] = useState(false);
  const current = scenes[at.scene];
  const move = (next: Position, keepPlaying = false) => {
    setAt(next);
    if (!keepPlaying) setPlaying(false);
    const nextHash = next.matrix ? "#runtimes" : "#" + scenes[next.scene].id + "/" + next.step;
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  };
  const pick = (i: number) =>
    move({ scene: i, step: Math.max(0, sceneEntries[i].errorStep), matrix: false });
  const stage = (step: number) => move({ ...at, step, matrix: false });
  useEffect(() => {
    const follow = () => {
      setPlaying(false);
      setAt(position());
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => {
    if (!playing || at.matrix) return;
    if (at.step === current.steps.length - 1) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => move({ ...at, step: at.step + 1 }, true), 1850);
    return () => clearTimeout(id);
  }, [playing, at, current]);
  const toggle = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (at.step === current.steps.length - 1) move({ ...at, step: 0 }, true);
    setPlaying(true);
  };
  return (
    <div className="context-review">
      <header className="mast">
        <div className="wordmark">
          <span className="brand-icon" aria-hidden="true">
            •••
          </span>
          <strong>Shoggoth</strong>
          <span className="mast-rule" />
          <span className="mast-name">原生聊天状态预览</span>
        </div>
        <nav aria-label="预览视图">
          <button
            type="button"
            aria-pressed={!at.matrix}
            onClick={() => move({ ...at, matrix: false })}
          >
            状态演示
          </button>
          <button
            type="button"
            aria-pressed={at.matrix}
            onClick={() => move({ ...at, matrix: true })}
          >
            运行时覆盖
          </button>
        </nav>
      </header>
      <div className="preview-layout">
        <aside className="scenes-side">
          <div className="scene-nav-header">
            <strong>场景目录</strong>
          </div>
          <select
            aria-label="选择演示场景"
            value={at.matrix ? "matrix" : at.scene}
            onChange={(e) => pick(Number(e.target.value))}
          >
            {at.matrix && (
              <option value="matrix" disabled>
                查看运行时覆盖
              </option>
            )}
            {groups.map(({ name, entries }) => (
              <optgroup key={name} label={name}>
                {entries.map(({ scene, index }) => (
                  <option key={scene.id} value={index}>
                    {scene.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <nav className="scene-nav" aria-label="演示场景">
            {groups.map(({ name, entries }) => (
              <section key={name} aria-label={name}>
                <h2>{name}</h2>
                {entries.map(({ scene, index }) => (
                  <button
                    type="button"
                    key={scene.id}
                    aria-current={!at.matrix && at.scene === index ? "page" : undefined}
                    onClick={() => pick(index)}
                  >
                    {scene.name}
                    <span aria-hidden="true">›</span>
                  </button>
                ))}
              </section>
            ))}
          </nav>
          <div className="scope-note">
            <i aria-hidden="true" />
            本地示例数据
          </div>
        </aside>
        {at.matrix ? (
          <Matrix />
        ) : (
          <Stage
            key={current.id}
            scene={current}
            index={at.step}
            select={stage}
            playing={playing}
            toggle={toggle}
            compact={() => {
              move({ ...at, step: at.step + 1 }, true);
              setPlaying(true);
            }}
          />
        )}
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <I18nextProvider i18n={i18n}>
    <Preview />
  </I18nextProvider>,
);
