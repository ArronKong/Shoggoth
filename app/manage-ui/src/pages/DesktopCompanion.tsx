import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { CompanionChatThread } from "./ChatPage";
import { IconSend, IconStop } from "./chatIcons";
import { applyConfiguredLocale } from "../i18n";
import AgentAvatar from "../components/AgentAvatar";
import {
  companionPanel as host,
  companionError,
  type CompanionPanel,
  type VoiceTurn,
} from "../lib/desktop-companion";
import { CompanionVoiceButton } from "./CompanionVoiceButton";
import { useCompanionVoice } from "./useCompanionVoice";
import styles from "./DesktopCompanion.module.css";

const icons = {
  play: "M6.7 5.4c0-1 1-1.4 1.8-.9l10.3 6.6c.7.4.7 1.4 0 1.8L8.5 19.5c-.8.5-1.8.1-1.8-.9Z",
  collapse: "M5.5 9l6.5 6.5L18.5 9",
};
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth={name === "collapse" ? 2 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

function ResizeHandles() {
  const start = useRef<{ id: number; x: number; y: number; width: number; height: number } | null>(
    null,
  );
  return (["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const).map((edge) => (
    <span
      key={edge}
      aria-hidden="true"
      className={styles.grip}
      data-resize-edge={edge}
      style={{ cursor: edge + "-resize" }}
      onPointerDown={(e) => {
        if (e.button !== 0 || e.ctrlKey || !e.isPrimary) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = {
          id: e.pointerId,
          x: e.screenX,
          y: e.screenY,
          width: window.innerWidth,
          height: window.innerHeight,
        };
      }}
      onPointerMove={(e) => {
        const origin = start.current;
        if (!origin || origin.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId))
          return;
        // Screen coordinates stay stable when the top or left edge moves.
        const dx = Math.round(e.screenX - origin.x),
          dy = Math.round(e.screenY - origin.y);
        void host?.request("resize", {
          edge,
          width: origin.width + (edge.includes("w") ? -dx : dx),
          height: origin.height + (edge.includes("n") ? -dy : dy),
        });
      }}
      onLostPointerCapture={() => {
        start.current = null;
      }}
    />
  ));
}

function usePanelMotion(motion: CompanionPanel["motion"]) {
  const panel = useRef<HTMLElement>(null);
  const running = useRef<Animation[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const node = panel.current;
    const avatar = node?.querySelector<HTMLElement>("header [data-avatar-state]");
    if (!node || !avatar || !motion) {
      running.current.forEach((animation) => {
        animation.cancel();
      });
      running.current = [];
      return;
    }
    const { id, closing, x, y, size, width, height, duration } = motion;
    const done = () => void host?.request("motionEnd", id);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      done();
      return;
    }
    // Keep the text at its final size. Move the same avatar to the header
    // while a rounded mask reveals the panel around it.
    const title = node.querySelector("header > strong")!;
    const content = node.querySelectorAll("header > strong, header > button, :scope > div");
    const current = running.current.length
      ? {
          transform: getComputedStyle(avatar).transform,
          boxShadow: getComputedStyle(avatar).boxShadow,
          clipPath: getComputedStyle(node).clipPath,
          opacity: getComputedStyle(title).opacity,
          title: getComputedStyle(title).transform,
        }
      : null;
    running.current.forEach((animation) => {
      animation.cancel();
    });
    const rect = avatar.getBoundingClientRect();
    const dx = x + size / 2 - rect.left - rect.width / 2;
    const dy = y + size / 2 - rect.top - rect.height / 2;
    const scale = (size - 4) / rect.width;
    const orb = {
      transform: `translate(${dx}px,${dy}px) scale(${scale})`,
      boxShadow: `0 0 0 ${2 / scale}px white`,
    };
    const header = { transform: "translate(0px,0px) scale(1)", boxShadow: "0 0 0 0px transparent" };
    const circle = `inset(${y}px ${width - x - size}px ${height - y - size}px ${x}px round ${size / 2}px)`;
    const full = "inset(0px 0px 0px 0px round 28px)";
    const timing = { duration, easing: "cubic-bezier(.45,0,.15,1)", fill: "both" } as const;
    const start = current
      ? { transform: current.transform, boxShadow: current.boxShadow }
      : closing
        ? header
        : orb;
    const flight = avatar.animate([start, closing ? orb : header], timing);
    const besideOrb = `translate(${dx + (size - rect.width) / 2}px,${dy}px)`;
    const name = title.animate(
      [
        { transform: current?.title ?? (closing ? "none" : besideOrb) },
        { transform: closing ? besideOrb : "none" },
      ],
      timing,
    );
    const reveal = node.animate(
      [
        { clipPath: current?.clipPath ?? (closing ? full : circle) },
        { clipPath: closing ? circle : full },
      ],
      timing,
    );
    const fade = Array.from(content, (item) =>
      item.animate(
        [{ opacity: current?.opacity ?? (closing ? 1 : 0) }, { opacity: closing ? 0 : 1 }],
        {
          ...timing,
          delay: closing || current ? 0 : duration * 0.52,
          duration: duration * (closing ? 0.32 : 0.48),
          easing: closing ? "cubic-bezier(.23,1,.32,1)" : "ease-out",
        },
      ),
    );
    running.current = [flight, name, reveal, ...fade];
    void host?.request("motionStart", id);
    flight.onfinish = done;
    // Only a new motion ID starts a transition. Chat updates can arrive mid-flight.
  }, [motion?.id]);
  return panel;
}

const session = () => host!.request("session");
const hasThread = (visible: boolean) => {
  void host!.request("hasThread", visible);
};

export default function DesktopCompanion() {
  const [state, setState] = useState<CompanionPanel>();
  const [voiceTurns, setVoiceTurns] = useState<VoiceTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const voice = useCompanionVoice(state, setError);
  const sending = useRef(false);
  const drag = useRef({ x: 0, y: 0, startX: 0, startY: 0, moved: false });
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = usePanelMotion(state?.motion);
  useEffect(() => {
    if (!host) return;
    let updated = false;
    // This window belongs to exactly one agent/session. Keep a bounded local
    // transcript across collapse and model changes without returning it over IPC.
    function receive(value: CompanionPanel) {
      setState(value);
      const turn = value.caption;
      if (turn)
        setVoiceTurns((rows) => [
          ...(rows.at(-1)?.id === turn.id ? rows.slice(0, -1) : rows.slice(-29)),
          turn,
        ]);
    }
    const off = host.onChange((value) => {
      if (typeof value === "object") {
        updated = true;
        receive(value);
      }
    });
    void host.request("get").then(({ result }) => {
      if (!updated && typeof result === "object") receive(result);
    });
    return off;
  }, []);
  useEffect(() => {
    if (state?.locale) void applyConfiguredLocale(state.locale);
  }, [state?.locale]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    if (!input.current || state?.question) return;
    const focusComposer = () => {
      if (document.activeElement === document.body) input.current?.focus({ preventScroll: true });
    };
    // Focus inside an active panel only. A reply can finish while another app owns the keyboard.
    if (document.hasFocus()) input.current.focus({ preventScroll: true });
    window.addEventListener("focus", focusComposer);
    return () => window.removeEventListener("focus", focusComposer);
  }, [state?.compact, state?.paused, state?.question, state?.error]);
  const bridge = host;
  if (!state || !bridge) return null;
  const { name, compact, paused, question } = state;
  const zh = state.locale === "zh-CN";
  const label = (cn: string, en: string) => (zh ? cn : en);
  const problem = error || state.error;
  const lost = problem === "SOURCE";
  const blocked = !paused && problem === "COMPANION_SENSITIVE";
  const needsSettings = ["PERMISSION", "COMPANION_STALE"].includes(problem);
  const noticeTitle = blocked
    ? label("这张截图没有发出", "Screenshot not sent")
    : lost
      ? label("当前屏幕不可用", "Screen unavailable")
      : label("陪伴已暂停", "Companion paused");
  const noticeText = blocked
    ? label("请遮挡画面中的敏感信息。", "Hide sensitive information and try again.")
    : lost
      ? label("请检查显示器连接，然后继续。", "Check your display connection, then resume.")
      : problem && problem !== "COMPANION_SENSITIVE"
        ? companionError(problem, zh)
        : label("暂停期间不会截取画面。", "Screenshots are paused.");
  const run = (action: string, value?: string) => {
    setError("");
    void bridge.request(action, value).catch(() => {});
  };
  // A native drag region swallows clicks and the context menu on macOS.
  const draggable = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0 || e.ctrlKey || (e.target as Element).closest("header button")) return;
      drag.current = {
        x: e.clientX,
        y: e.clientY,
        startX: e.screenX,
        startY: e.screenY,
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const start = drag.current;
      if (!start.moved && Math.hypot(e.screenX - start.startX, e.screenY - start.startY) < 4)
        return;
      start.moved = true;
      void bridge.request("move", {
        x: Math.round(e.screenX - start.x),
        y: Math.round(e.screenY - start.y),
      });
    },
  };
  const send = async (text: string) => {
    if (!text.trim() || sending.current || question || state.typedPending || paused) return false;
    sending.current = true;
    setError("");
    try {
      const response = await bridge.request("send", text);
      if (response.result === true) setDraft("");
      if (response.error) setError(response.error);
      return response.result === true;
    } catch {
      setError("OPEN");
      return false;
    } finally {
      sending.current = false;
      if (document.hasFocus()) input.current?.focus();
    }
  };
  const hint = state.hasHistory
    ? label("继续提问…", "Ask a follow-up…")
    : label("问问当前画面…", "Ask about this view…");
  const collapse = label("收起", "Collapse");
  const realtime = state.realtime;
  const voiceLabel =
    voice.phase &&
    {
      starting: label("正在打开麦克风…", "Starting microphone…"),
      listening: label("正在听，直接说话", "Listening · Go ahead"),
      speaking: label("正在听，说完自动发送", "Pause to send"),
      transcribing: realtime
        ? label("等待回复…", "Waiting for a reply…")
        : label("正在识别…", "Transcribing…"),
      synthesizing: realtime
        ? label("正在回复…", "Replying…")
        : label("准备朗读…", "Preparing speech…"),
      playing: state.listenId
        ? label("可以随时插话", "Speak anytime")
        : label("正在朗读…", "Reading aloud…"),
      muted: label("语音对话已关闭", "Voice chat off"),
    }[voice.phase];
  const avatar = (
    <AgentAvatar agentId={state.agentId} name={name} className={styles.avatar} loading="eager" />
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    <section
      ref={panel}
      className={styles.panel + " chat-surface"}
      data-glass={state.glass}
      data-compact={compact}
      data-motion={state.motion ? (state.motion.closing ? "closing" : "opening") : undefined}
      style={state.motion && { width: state.motion.width, height: state.motion.height }}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.nativeEvent.isComposing &&
          !e.defaultPrevented &&
          !compact &&
          !state.motion?.closing &&
          e.currentTarget.contains(e.target as Node) &&
          !document.querySelector('[role="dialog"]')
        )
          run("compact", "instant");
      }}
    >
      {compact ? (
        <button
          type="button"
          className={styles.orb}
          {...draggable}
          aria-label={label("展开", "Expand")}
          title={
            name + label(" · 单击展开，右键关闭陪伴", " · Click to expand, right-click to close")
          }
          onClick={(e) => {
            if (!e.detail || !drag.current.moved) run("compact");
          }}
        >
          {avatar}
        </button>
      ) : (
        <>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container */}
          <header
            {...draggable}
            onDoubleClick={() => {
              if (!drag.current.moved) run("compact");
            }}
            title={
              name +
              label(
                " · 双击收起，右键查看更多操作",
                " · Double-click to collapse, right-click for options",
              )
            }
          >
            {avatar}
            <strong>{name}</strong>
            {state.sharingScreen && (
              <span className={styles.sharing} role="status">
                {label("屏幕共享中", "Sharing screen")}
              </span>
            )}
            <button
              type="button"
              className={styles.collapse}
              aria-label={collapse}
              title={collapse}
              onClick={() => run("compact")}
            >
              <Icon name="collapse" />
            </button>
          </header>
          <CompanionChatThread
            state={state}
            voiceTurns={voiceTurns}
            session={session}
            hasThread={hasThread}
            logClass={styles.log}
            latestClass={styles.latest}
            send={send}
            draft={draft}
            setDraft={setDraft}
            inputRef={input}
            renderComposer={({ submit, stop, running, waiting }) => {
              const working = state.executing
                ? label("正在操作", "Working in") + " " + state.executing + "…"
                : "";
              const busy = !!question || !!state.typedPending || !!working || running;
              const recognizing = voice.phase === "transcribing";
              const playing = !!state.playbackId;
              const status = waiting
                ? label("请在上方确认", "Waiting for you")
                : state.previewing
                  ? label("试听中，暂停收音", "Previewing · Mic paused")
                  : (busy || state.awaitingReply) && !playing
                    ? label("正在回复…", "Replying…")
                    : voiceLabel;
              const sendLabel = working
                ? label("停止操作", "Stop action")
                : busy
                  ? label("停止回答", "Stop")
                  : label("发送", "Send");
              return paused || blocked ? (
                <div className={styles.notice}>
                  <div role={problem ? "alert" : "status"}>
                    <strong>{noticeTitle}</strong>
                    <div>{noticeText}</div>
                  </div>
                  {blocked ? (
                    <button type="button" onClick={() => run("retry")}>
                      {label("重新提问", "Try again")}
                    </button>
                  ) : needsSettings ? (
                    <button type="button" onClick={() => run("settings")}>
                      {label("陪伴设置", "Companion settings")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={label("继续陪伴", "Resume companion")}
                      onClick={() => run("resume")}
                    >
                      <Icon name="play" />
                      {label("继续", "Resume")}
                    </button>
                  )}
                </div>
              ) : (
                <div className={styles.input} data-voice={voice.phase}>
                  {problem && (
                    <div role="alert" className={styles.error}>
                      {companionError(problem, zh)}
                      {state.canResumeSpeech &&
                        problem === state.error &&
                        !busy &&
                        !playing &&
                        !recognizing && (
                          <button type="button" onClick={voice.resume}>
                            {label("继续朗读", "Resume reading")}
                          </button>
                        )}
                    </div>
                  )}
                  <textarea
                    ref={input}
                    rows={1}
                    placeholder={
                      waiting
                        ? label("请在上方卡片中回复", "Respond on the card above")
                        : busy
                          ? working || label("正在回复…", "Replying…")
                          : state.listenId && !state.previewing
                            ? voiceLabel
                            : hint
                    }
                    aria-label={hint}
                    readOnly={busy || recognizing}
                    value={busy && (!voice.phase || sending.current) ? "" : draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setError("");
                    }}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault();
                        submit();
                      }
                    }}
                  />
                  {state.voiceConfigured && (
                    <CompanionVoiceButton state={state} voice={voice} busy={busy} status={status} />
                  )}
                  <button
                    type="button"
                    className={busy ? "chat-iconbtn chat-send chat-stop" : "chat-iconbtn chat-send"}
                    aria-label={sendLabel}
                    title={sendLabel}
                    disabled={!busy && (recognizing || !draft.trim())}
                    onClick={() =>
                      busy
                        ? question || state.typedPending || working
                          ? run("stop")
                          : stop()
                        : submit()
                    }
                  >
                    {busy ? <IconStop /> : <IconSend />}
                  </button>
                </div>
              );
            }}
          />
          <ResizeHandles />
        </>
      )}
    </section>
  );
}
