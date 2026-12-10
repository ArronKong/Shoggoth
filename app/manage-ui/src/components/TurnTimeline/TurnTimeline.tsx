// TurnTimeline —— 「一次 agent 回合」的竖向步骤时间线(纯展示,只吃 TurnStep[])。
// 数据从 lib/turnTimeline.ts 的 reducer 来;本组件不关心事件从哪产生(剧本播放 /
// 历史回放 / 将来聊天页的实时流都一样)。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  deriveRelations,
  formatDuration,
  toolActivityTitles,
  toolLabelKey,
  type StepStatus,
  type TurnStep,
  type TurnTimelineState,
} from "../../lib/turnTimeline";
import { TrajChevron, TrajGlyph } from "./trajectoryIcons";
import styles from "./TurnTimeline.module.css";
import { PluginAppCard, pluginAppCallReference } from "../PluginAppCard";
import { validPluginAppCallId } from "../../lib/turnTimeline";
import { approvalActionText, describeApproval, type ApprovalFacts } from "../../lib/approvalPhrase";
import { approvalChoiceLabel, approvalOptionIsVisible } from "../../lib/approvalOptions";
import type { InteractiveApprovalOption } from "../../types";
import ExternalPluginCallOutcome from "./ExternalPluginCallOutcome";
import type { SubagentProgress } from "../../lib/chatSubagentActivity";
import { ChatRunWait } from "../ChatRunWait";

export interface TurnTimelineProps {
  steps: TurnStep[];
  status: TurnTimelineState["status"];
  showDurations?: boolean; // 历史回放没有可信时序 → false,工具耗时一律「—」
  autoFollow?: boolean;
  detail?: boolean;
  onOpenPreview?: () => void; // Turns the three-row loading preview into a dialog trigger.
  onUserScrollAway?: () => void;
  emptyHint?: ReactNode;
  className?: string;
  pluginConversation?: {
    backendId: string;
    sessionKey: string;
    agentId?: string;
    sessionId?: string;
    duplicateToolCallIds?: ReadonlySet<string>;
  };
}

const ENTER_KEYFRAMES: Keyframe[] = [
  { opacity: 0, transform: "translateY(8px)" },
  { opacity: 1, transform: "none" },
];
const ENTER_MS = 240;
const ENTER_EASE = "cubic-bezier(0.215, 0.61, 0.355, 1)"; // 与 usage uc-grow 同曲线

function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function oneLine(text: string | undefined, max = 90): string {
  const s = (text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function fmtK(n?: number): string {
  if (typeof n !== "number") return "";
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

// 节点着色用的语义槽:tool 用分类,其他 kind 用固定映射。
function nodeAccent(step: TurnStep): string {
  if (step.status === "error" || step.isError) return "error";
  if (step.kind === "tool") return step.category ?? "other";
  if (step.kind === "prompt") return step.status === "pending" ? "pending" : "neutral";
  if (step.kind === "final") return "final";
  if (step.kind === "error") return "error";
  if (step.kind === "plan") return "plan";
  return "neutral";
}

function nodeGlyph(step: TurnStep): ReactNode {
  return <TrajGlyph kind={step.kind === "tool" ? (step.category ?? "execute") : step.kind} />;
}

function SubagentActivity({ progress }: { progress: SubagentProgress }) {
  const { t } = useTranslation();
  const running = progress.status === "running";
  const [open, setOpen] = useState(running || progress.status === "pending");
  const failed = progress.status === "failed" || progress.status === "timeout";
  const status = running
    ? "running"
    : failed
      ? "error"
      : progress.status === "done"
        ? "ok"
        : progress.status === "killed" || progress.status === "interrupted"
          ? "aborted"
          : "pending";
  const labels: Record<string, string> = {
    running: "turnLab.running",
    done: "turnLab.done",
    failed: "turnLab.failed",
    timeout: "turnLab.subagentTimeout",
    killed: "turnLab.aborted",
    interrupted: "turnLab.aborted",
    pending: "turnLab.subagentWaiting",
  };
  return (
    <section className={styles.subagent} data-subagent-key={progress.key}>
      <button
        type="button"
        className={styles.head}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.title}>
          {t("turnLab.subagentTask", { label: progress.label || t("turnLab.subagentDefault") })}
        </span>
        {progress.status !== "queued" && (
          <span className={styles.chip} data-st={status}>
            {t(labels[progress.status] || "turnLab.subagentWaiting")}
          </span>
        )}
        <span className={styles.chev} data-show="1" data-open={open ? "1" : undefined}>
          <TrajChevron />
        </span>
      </button>
      {progress.unavailable ? (
        <p className={styles.subagentHint}>{t("turnLab.subagentUnavailable")}</p>
      ) : null}
      {progress.error ? <p className={styles.subagentHint}>{progress.error}</p> : null}
      {open ? (
        <TurnTimeline
          steps={progress.steps}
          status={running ? "running" : failed ? "error" : "done"}
          showDurations={false}
          autoFollow={running}
          emptyHint={t(
            running || status === "pending" ? "turnLab.subagentWaiting" : "turnLab.subagentNoSteps",
          )}
        />
      ) : null}
      {open && progress.truncated ? (
        <p className={styles.subagentHint}>{t("turnLab.subagentTruncated")}</p>
      ) : null}
    </section>
  );
}

export default function TurnTimeline({
  steps,
  status,
  showDurations = true,
  autoFollow = true,
  detail = false,
  onOpenPreview,
  onUserScrollAway,
  emptyHint,
  className,
  pluginConversation,
}: TurnTimelineProps) {
  const { t } = useTranslation();
  const preview = !!onOpenPreview;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const enteredRef = useRef<Set<string>>(new Set());
  const prevLenRef = useRef(0);
  const followedStepsRef = useRef<TurnStep[]>([]);
  const followedAutoRef = useRef(false);

  const relations = useMemo(() => (preview ? null : deriveRelations(steps)), [steps, preview]);
  const activityTitles = useMemo(() => toolActivityTitles(steps, t), [steps, t]);
  const duplicateStepCallIds = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const step of steps) {
      if (step.kind !== "tool" || !step.toolCallId) continue;
      if (seen.has(step.toolCallId)) duplicates.add(step.toolCallId);
      else seen.add(step.toolCallId);
    }
    return duplicates;
  }, [steps]);

  // 重播/换剧本(steps 变短)时重置进入动画与展开状态。
  if (steps.length < prevLenRef.current) {
    enteredRef.current.clear();
    if (open.size) setOpen(new Set());
  }
  prevLenRef.current = steps.length;

  // 新步进入动画(WAAPI,家法;连接线随行一起长出来)。
  useEffect(() => {
    if (preview) return;
    for (const s of steps) {
      if (enteredRef.current.has(s.id)) continue;
      enteredRef.current.add(s.id);
      const el = rowRefs.current.get(s.id);
      if (!el || reducedMotion()) continue;
      el.animate(ENTER_KEYFRAMES, { duration: ENTER_MS, easing: ENTER_EASE });
      const rail = el.querySelector(`.${styles.rail}`);
      if (rail instanceof HTMLElement)
        rail.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], {
          duration: ENTER_MS,
          easing: ENTER_EASE,
        });
    }
  }, [steps, preview]);

  // 只滚动时间线自身，避免嵌套在聊天流时带动外层滚动容器。ChatPage 每次
  // render 都会 filter 出新数组，因此按 step 对象逐项比较：真实 reducer 更新会
  // 替换发生变化的 step，纯父级重渲染仍复用原对象，不会把用户无故拽回底部。
  useEffect(() => {
    const prevSteps = followedStepsRef.current;
    // The loading preview follows new steps; partial output updates within a row
    // leave its scroll position alone.
    const stepsChanged =
      prevSteps.length !== steps.length ||
      (preview
        ? prevSteps.at(-1)?.id !== steps.at(-1)?.id
        : steps.some((step, index) => step !== prevSteps[index]));
    const autoFollowEnabled = autoFollow && !followedAutoRef.current;
    followedStepsRef.current = steps;
    followedAutoRef.current = autoFollow;
    if (!autoFollow || (!stepsChanged && !autoFollowEnabled)) return;
    const el = wrapRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  });

  const hasSteps = steps.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const viewport = wrapRef.current;
    const list = listRef.current;
    if (!detail || !viewport || !list) return;
    const updateFade = () => {
      // Entrance transforms can extend scrollHeight without changing the layout.
      const style = getComputedStyle(viewport);
      const overflow =
        list.offsetHeight +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom) -
        viewport.clientHeight;
      viewport.toggleAttribute("data-scrolled", overflow > 1 && viewport.scrollTop > 1);
      viewport.toggleAttribute("data-more", overflow > 1 && viewport.scrollTop < overflow - 1);
    };
    updateFade();
    const observer = new ResizeObserver(updateFade);
    observer.observe(viewport);
    observer.observe(list);
    viewport.addEventListener("scroll", updateFade, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", updateFade);
      viewport.removeAttribute("data-scrolled");
      viewport.removeAttribute("data-more");
    };
  }, [detail, hasSteps]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !onUserScrollAway) return;
    const away = () => onUserScrollAway();
    el.addEventListener("wheel", away, { passive: true });
    el.addEventListener("touchmove", away, { passive: true });
    return () => {
      el.removeEventListener("wheel", away);
      el.removeEventListener("touchmove", away);
    };
  }, [onUserScrollAway]);

  // Choices read as the card's buttons did, never as internal choice ids.
  const choiceLabel = (s: TurnStep, choice: string): string => {
    const prompt = s.prompt as
      | { approvalOptions?: InteractiveApprovalOption[]; approvalDetails?: ApprovalFacts }
      | undefined;
    return approvalChoiceLabel(
      choice,
      t,
      prompt?.approvalOptions?.filter(approvalOptionIsVisible),
      prompt?.approvalDetails?.kind === "permissions",
    );
  };

  const chipLabel = (s: TurnStep): string => {
    if (s.kind === "tool" && s.toolName === "shoggoth_plugin_call" && s.status === "ok") {
      // The host wrapper ended; Service audit may still have an unknown remote result.
      return t("plugins.externalHostToolEnded");
    }
    if (s.kind === "prompt") {
      if (s.promptOutcome === "answered")
        return t("turnLab.promptAnswered", { choice: choiceLabel(s, s.promptChoice ?? "") });
      if (s.promptOutcome === "expired") return t("turnLab.promptExpired");
      if (s.status === "pending") return t("turnLab.pending");
    }
    const m: Record<StepStatus, string> = {
      running: t("turnLab.running"),
      ok: t("turnLab.done"),
      error: t("turnLab.failed"),
      aborted: t("turnLab.aborted"),
      pending: t("turnLab.pending"),
    };
    return m[s.status];
  };

  const kindLabel = (s: TurnStep): string => {
    switch (s.kind) {
      case "user":
        return t("turnLab.stepUser");
      case "thinking":
        return t("turnLab.stepThinking");
      case "text":
        return t("turnLab.stepSegment");
      case "plan":
        return t("turnLab.stepPlan");
      case "prompt":
        return t("turnLab.stepPrompt");
      case "status":
        return s.statusKind === "recalling" || s.statusKind === "recalled"
          ? t("turnLab.stepRecall")
          : t("turnLab.stepStatus");
      case "error":
        return t("turnLab.stepError");
      case "final":
        return t("turnLab.stepFinal");
      default: {
        // 工具显示名(R340):中文模式映射人话,en 的映射值就是原标识符;
        // 未收录(MCP 长名等)回退原名。原始标识符恒在行悬停 title 上。
        const raw = s.toolName ?? "tool";
        return t(toolLabelKey(raw), { defaultValue: "" }) || raw;
      }
    }
  };

  const titleFor = (s: TurnStep): string => {
    if (s.startupWait) return "";
    switch (s.kind) {
      case "tool":
        return activityTitles.get(s.id) || "";
      case "plan": {
        const total = s.planEntries?.length ?? 0;
        const done = s.planEntries?.filter((e) => e.status === "completed").length ?? 0;
        return `${done}/${total} · ${t("turnLab.planVersion", { n: s.planVersion ?? 1 })}`;
      }
      case "prompt": {
        // Same plain-language action as the approval card, without the subject.
        const details = (s.prompt as { approvalDetails?: ApprovalFacts } | undefined)
          ?.approvalDetails;
        const phrase = details ? describeApproval(details) : null;
        if (!phrase)
          return oneLine(
            s.prompt?.command || s.prompt?.question || s.prompt?.message || s.prompt?.title,
            80,
          );
        const action = approvalActionText(phrase, t);
        return phrase.target?.kind === "command"
          ? `${action} · ${oneLine(phrase.target.text, 60)}`
          : action;
      }
      case "status":
        // 进度使用界面语言；后端原文保留在展开详情。
        if (s.statusKind === "recalling" || s.statusKind === "recalled") {
          return s.status === "running"
            ? t("chat.recallingMemory")
            : s.statusKind === "recalled"
              ? t("chat.recalledMemory")
              : "";
        }
        return s.status === "running"
          ? t("chat.compactingCtx")
          : s.statusKind === "compacted"
            ? t("chat.compactedCtx")
            : oneLine(s.text, 90);
      case "final": {
        const u = s.usage;
        const meta = [s.model, u ? `↑${fmtK(u.input)} ↓${fmtK(u.output)}` : ""]
          .filter(Boolean)
          .join(" · ");
        return meta || oneLine(s.text, 80);
      }
      default:
        return oneLine(s.text, 90);
    }
  };

  const bodyFor = (s: TurnStep): ReactNode => {
    if (s.kind === "tool") {
      const argsText = s.args !== undefined ? JSON.stringify(s.args, null, 2) : "";
      const appCall =
        pluginConversation &&
        (validPluginAppCallId(s.pluginAppCallId) || pluginAppCallReference(s.output));
      return (
        <>
          <div className={styles.secLabel}>
            {t("turnLab.argsLabel")}
            {s.toolName ? ` · ${s.toolName}` : ""}
          </div>
          {argsText ? (
            <pre className={styles.pre}>{argsText}</pre>
          ) : (
            <div className={styles.noArgs}>{t("turnLab.noArgs")}</div>
          )}
          {s.diffText || s.diff ? (
            <>
              <div className={styles.secLabel}>{t("turnLab.diffLabel")}</div>
              <pre className={styles.pre}>
                {s.diffText ? (
                  s.diffText.split("\n").map((ln, i) => (
                    <div
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      key={i}
                      className={
                        ln.startsWith("+")
                          ? styles.diffAdd
                          : ln.startsWith("-")
                            ? styles.diffDel
                            : ln.startsWith("@@")
                              ? styles.diffHunk
                              : styles.diffCtx
                      }
                    >
                      {ln}
                    </div>
                  ))
                ) : (
                  <>
                    <div className={styles.diffHunk}>{s.diff!.path}</div>
                    {s.diff!.oldText.split("\n").map((ln, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      <div key={`o${i}`} className={styles.diffDel}>
                        - {ln}
                      </div>
                    ))}
                    {s.diff!.newText.split("\n").map((ln, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                      <div key={`n${i}`} className={styles.diffAdd}>
                        + {ln}
                      </div>
                    ))}
                  </>
                )}
              </pre>
            </>
          ) : null}
          {s.output ? (
            <>
              <div className={styles.secLabel}>{t("turnLab.resultLabel")}</div>
              <pre className={styles.pre}>{s.output}</pre>
              {s.outputTruncated ? (
                <div className={styles.noArgs}>{t("turnLab.truncatedNote")}</div>
              ) : null}
            </>
          ) : null}
          {appCall && pluginConversation && (
            <PluginAppCard
              key={`${pluginConversation.sessionKey}:${appCall}`}
              callId={appCall}
              {...pluginConversation}
            />
          )}
        </>
      );
    }
    if (s.kind === "plan") {
      return (
        <div className={styles.planList}>
          {(s.planEntries ?? []).map((e, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              key={i}
              className={styles.planLine}
              data-st={
                e.status === "completed" ? "done" : e.status === "in_progress" ? "run" : "todo"
              }
            >
              <span className={styles.planMark}>
                {e.status === "completed" ? "✓" : e.status === "in_progress" ? "▸" : "○"}
              </span>
              <span>{e.content}</span>
            </div>
          ))}
        </div>
      );
    }
    if (s.kind === "prompt") {
      return (
        <>
          {s.prompt?.message || s.prompt?.description ? (
            <div className={styles.bodyText}>{s.prompt.message || s.prompt.description}</div>
          ) : null}
          {s.prompt?.command ? <pre className={styles.pre}>{s.prompt.command}</pre> : null}
          {s.prompt?.choices?.length ? (
            <div className={styles.noArgs}>
              {s.prompt.choices.map((choice) => choiceLabel(s, choice)).join(" / ")}
            </div>
          ) : null}
        </>
      );
    }
    if (s.text) return <div className={styles.bodyText}>{s.text}</div>;
    return null;
  };

  const hasBody = (s: TurnStep): boolean => {
    if (s.kind === "tool")
      return (
        s.args !== undefined ||
        !!s.output ||
        !!s.diffText ||
        !!s.diff ||
        !!validPluginAppCallId(s.pluginAppCallId)
      );
    if (s.kind === "plan") return (s.planEntries?.length ?? 0) > 0;
    if (s.kind === "prompt")
      return !!(
        s.prompt?.message ||
        s.prompt?.description ||
        s.prompt?.command ||
        s.prompt?.choices?.length
      );
    return !!s.text?.trim();
  };

  if (!hasSteps)
    return (
      <div ref={wrapRef} className={`${styles.wrap} ${className ?? ""}`}>
        {emptyHint ?? null}
      </div>
    );

  const timelineClassName = [
    styles.wrap,
    preview && styles.preview,
    detail && styles.detailTimeline,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
    <div
      ref={wrapRef}
      className={timelineClassName}
      data-status={status}
      data-chat-activity-preview={preview || undefined}
      tabIndex={preview ? 0 : undefined}
      role={preview ? "button" : undefined}
      aria-label={preview ? t("turnLab.processOpen") : undefined}
      aria-haspopup={preview ? "dialog" : undefined}
      onClick={onOpenPreview}
      onKeyDown={
        onOpenPreview &&
        ((event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (!event.repeat) onOpenPreview();
        })
      }
    >
      <ol ref={detail ? listRef : undefined} className={styles.list}>
        {steps.map((s, i) => {
          const expandable = !preview && hasBody(s);
          const StepHead = expandable ? "button" : "div";
          const isOpen = expandable && open.has(s.id);
          const rel = relations?.get(s.id);
          const running = s.status === "running" || s.status === "pending";
          const actionTitle = s.kind === "tool" || s.statusKind === "proactive" ? titleFor(s) : "";
          const isTextStep = s.kind === "text" || s.kind === "thinking";
          return (
            <li
              key={s.id}
              ref={(el) => {
                if (el) rowRefs.current.set(s.id, el);
                else rowRefs.current.delete(s.id);
              }}
              className={styles.row}
              aria-current={running ? "step" : undefined}
            >
              <div className={styles.gutter}>
                <span
                  className={styles.node}
                  data-accent={nodeAccent(s)}
                  data-running={running ? "1" : undefined}
                >
                  {nodeGlyph(s)}
                </span>
                {/* 连接下一项；随标签行增高而延长，当前项展开时隐藏。 */}
                {i < steps.length - 1 ? (
                  <span className={styles.rail} data-hidden={isOpen ? "1" : undefined} />
                ) : null}
              </div>
              <div className={styles.main}>
                {rel ? (
                  <span className={styles.relBadge} data-type={rel.type}>
                    {rel.type === "retry" ? "↻ " : "⇄ "}
                    {rel.type === "retry" ? t("turnLab.retryBadge") : t("turnLab.switchBadge")}
                  </span>
                ) : null}
                <StepHead
                  className={styles.head}
                  {...(expandable && {
                    type: "button" as const,
                    "aria-expanded": isOpen,
                    onClick: () =>
                      setOpen((prev) => {
                        const n = new Set(prev);
                        if (n.has(s.id)) n.delete(s.id);
                        else n.add(s.id);
                        return n;
                      }),
                  })}
                >
                  {!s.startupWait && !actionTitle && !isTextStep ? (
                    <span
                      className={styles.name}
                      data-mono={
                        s.kind === "tool" && /^[\w.:-]+$/.test(kindLabel(s)) ? "1" : undefined
                      }
                      title={s.kind === "tool" ? s.toolName : undefined}
                    >
                      {kindLabel(s)}
                    </span>
                  ) : null}
                  <span
                    className={styles.title}
                    data-action={actionTitle ? "1" : undefined}
                    data-progress={isTextStep ? "1" : undefined}
                    title={
                      actionTitle && s.kind === "tool"
                        ? `${actionTitle} (${s.toolName})`
                        : isTextStep || actionTitle
                          ? s.text
                          : undefined
                    }
                  >
                    {s.startupWait ? <ChatRunWait state={s.startupWait} /> : titleFor(s)}
                  </span>
                  <span className={styles.dur}>
                    {s.kind === "tool" || (s.kind === "status" && !!s.durationS)
                      ? showDurations
                        ? formatDuration(s.durationS)
                        : "—"
                      : ""}
                  </span>
                  {!s.startupWait && (
                    <span
                      className={styles.chip}
                      data-st={
                        s.kind === "prompt" && s.promptOutcome === "expired" ? "aborted" : s.status
                      }
                      data-external-plugin={
                        s.kind === "tool" && s.toolName === "shoggoth_plugin_call" ? "1" : undefined
                      }
                    >
                      {chipLabel(s)}
                    </span>
                  )}
                  {!preview && (
                    <span
                      className={styles.chev}
                      data-show={expandable ? "1" : undefined}
                      data-open={isOpen ? "1" : undefined}
                    >
                      <TrajChevron />
                    </span>
                  )}
                </StepHead>
                {!preview && s.subagent ? (
                  <SubagentActivity key={s.subagent.key} progress={s.subagent} />
                ) : null}
                {!preview &&
                s.kind === "tool" &&
                s.toolName === "shoggoth_plugin_call" &&
                s.toolCallId &&
                pluginConversation?.agentId &&
                pluginConversation.sessionId &&
                !pluginConversation.duplicateToolCallIds?.has(s.toolCallId) &&
                !duplicateStepCallIds.has(s.toolCallId) &&
                (pluginConversation.backendId === "openclaw" ||
                  pluginConversation.backendId === "hermes") ? (
                  <ExternalPluginCallOutcome
                    identity={{
                      backendId: pluginConversation.backendId,
                      agentId: pluginConversation.agentId,
                      sessionId: pluginConversation.sessionId,
                      toolCallId: s.toolCallId,
                    }}
                    running={running}
                  />
                ) : null}
                {!preview && (
                  <div className={styles.bodyClip} data-open={isOpen ? "1" : undefined}>
                    <div className={styles.bodyInner}>
                      {isOpen ? (
                        <div className={styles.body}>{bodyFor(s)}</div>
                      ) : (
                        <div className={styles.body} />
                      )}
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
