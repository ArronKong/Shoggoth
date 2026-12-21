import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, generateDashboard } from "../../../api/client";
import { PageHead } from "../../../components/PageHead";
import { Option, Select } from "../../../components/Field";
import { useToast } from "../../../components/ui";
import FilterTabs from "../../../components/FilterTabs";
import AgentAvatar from "../../../components/AgentAvatar";
import FusionLoader from "../../../components/FusionLoader";
import { useBackendCatalog } from "../../../lib/backends";
import type { UnifiedAgent } from "../../../types";
import {
  addRevision,
  starterPages,
  updateChecks,
  type DesignState,
  type Revision,
} from "./designState";
import { parseDesignReply } from "./pageSpec";
import DesignCanvas, { type DashboardSlots } from "./DesignCanvas";
import LayoutDialog from "./LayoutDialog";
import styles from "./DesignEditor.module.css";

const starters = ["work", "usage", "focus"] as const;
const agentKey = (agent: UnifiedAgent) => JSON.stringify([agent.backendId, agent.id]);
const errors: Record<string, string> = {
  DASHBOARD_DESIGN_INVALID: "invalid",
  DASHBOARD_DESIGN_UNAVAILABLE: "unavailable",
  DASHBOARD_DESIGN_TIMEOUT: "timeout",
  DASHBOARD_DESIGN_AUTH: "auth",
  DASHBOARD_DESIGN_BUSY: "busy",
};

function LayoutIcon({ name }: { name: (typeof starters)[number] }) {
  return (
    <svg className={styles.layoutIcon} viewBox="0 0 48 38" aria-hidden="true" fill="currentColor">
      <rect
        x=".5"
        y=".5"
        width="47"
        height="37"
        rx="8"
        fill="var(--ui-surface-1)"
        stroke="var(--ui-hairline)"
      />
      {name === "work" ? (
        <>
          <rect x="5" y="5" width="17" height="8" rx="2" fill="var(--ui-primary)" />
          <rect x="25" y="5" width="18" height="8" rx="2" opacity=".13" />
          <rect x="5" y="16" width="24" height="17" rx="3" opacity=".78" />
          <rect x="32" y="16" width="11" height="17" rx="3" opacity=".13" />
        </>
      ) : name === "usage" ? (
        <>
          <rect x="6" y="6" width="15" height="3" rx="1.5" opacity=".65" />
          {[8, 13, 10, 20, 14, 17].map((n, i) => (
            <rect
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              key={i}
              x={6 + i * 6.2}
              y={32 - n}
              width="4.3"
              height={n}
              rx="2"
              fill={i === 3 ? "var(--ui-primary-active)" : "currentColor"}
              opacity={i === 3 ? 1 : 0.28}
            />
          ))}
        </>
      ) : (
        <>
          {[8, 17, 26].map((y, i) => (
            <g key={y}>
              <rect
                x="6"
                y={y}
                width="5"
                height="5"
                rx="2"
                fill={i === 0 ? "var(--ui-primary-active)" : "currentColor"}
                opacity={i ? 0.16 : 1}
              />
              <rect
                x="15"
                y={y + 1}
                width={i === 1 ? 19 : 26}
                height="3"
                rx="1.5"
                opacity={i ? 0.16 : 0.75}
              />
            </g>
          ))}
        </>
      )}
    </svg>
  );
}

export default function DesignEditor({
  agents,
  slots,
  state,
  save,
  exit,
  reset,
  alerts,
}: {
  agents?: UnifiedAgent[];
  slots: DashboardSlots;
  state: DesignState;
  save: (state: DesignState) => boolean;
  exit: () => void;
  reset: () => Promise<void>;
  alerts: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const tr = (key: string) => t(`dashboard.design.${key}`);
  const toast = useToast();
  const supported = useBackendCatalog().filter(
    (backend) => backend.surfaces.dashboardDesign === true,
  );
  const available = (agents ?? []).filter(
    (agent) => !agent.archived && supported.some((d) => d.id === agent.backendId),
  );
  const [selected, setSelected] = useState(state.agent);
  const agent = selected
    ? available.find((a) => agentKey(a) === selected)
    : (available.find((a) => a.isDefault) ?? available[0]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState("");
  const [error, setError] = useState("");
  const [layout, setLayout] = useState(false);
  const [panel, setPanel] = useState("chat");
  const [templates, setTemplates] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const latest = useRef(state);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  const draftChecks = state.versions[state.cursor]?.checks ?? {};
  const pages = starterPages(t);
  const page = state.versions[state.cursor]?.page ?? pages.initial;
  const past = state.versions.slice(0, state.cursor + 1);
  const messages = past.filter((version) => version.reply);
  const busy = !!sending;
  const changed = JSON.stringify(page) !== JSON.stringify(state.applied);
  const pendingAgent = agent && agentKey(agent);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => () => controller.current?.abort(), [pendingAgent]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [state.cursor, sending, error, panel, templates]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    if (preview.current) preview.current.scrollTop = 0;
  }, [state.cursor, state.versions[state.cursor]?.page]);

  function revise(revision: Revision, agent = state.agent) {
    const next = addRevision(latest.current, revision, pages.initial);
    if (!save({ ...next, agent })) return false;
    setError("");
    setTemplates(false);
    if (revision.page !== page) setPanel("preview");
    return true;
  }

  async function send() {
    const request = input.trim();
    if (!request || !agent || controller.current) return;
    const operation = new AbortController();
    controller.current = operation;
    // Keep follow-ups on this agent even if the catalog order or default changes.
    setSelected(agentKey(agent));
    setSending(request);
    setInput("");
    setError("");
    setTemplates(false);
    try {
      const { text } = await generateDashboard(
        agent.backendId,
        {
          agentId: agent.id,
          language: i18n.language,
          current: page,
          request,
          history: messages.flatMap((v) =>
            v.request && v.reply ? [{ request: v.request, reply: v.reply }] : [],
          ),
        },
        operation.signal,
      );
      if (operation.signal.aborted) return;
      let result: ReturnType<typeof parseDesignReply>;
      try {
        result = parseDesignReply(text);
      } catch {
        setError("invalid");
        setInput(request);
        return;
      }
      if (
        !revise(
          { page: result.page ?? page, request, reply: result.reply, agent: agent.name },
          agentKey(agent),
        )
      )
        setInput(request);
    } catch (e) {
      if (!operation.signal.aborted) {
        setInput(request);
        setError(e instanceof ApiError && e.code ? (errors[e.code] ?? "failed") : "failed");
      }
    } finally {
      if (controller.current === operation) {
        controller.current = null;
        if (operation.signal.aborted) setInput(request);
        setSending("");
      }
    }
  }

  function apply() {
    if (save({ ...state, applied: page, active: true, checks: draftChecks })) {
      exit();
      toast.success(tr("applied"));
    }
  }

  function jump(cursor: number) {
    if (save({ ...state, cursor })) {
      setError("");
      setTemplates(false);
    }
  }

  return (
    <>
      <PageHead
        title={tr("editor")}
        subtitle={state.versions.length ? tr("saved") : undefined}
        actions={
          <>
            <button className="btn-subtle btn-md" type="button" onClick={exit}>
              {tr("exit")}
            </button>
            <button
              className="btn-primary btn-md"
              type="button"
              onClick={apply}
              disabled={busy || !state.versions.length}
            >
              {tr("apply")}
            </button>
          </>
        }
      />
      <div className={styles.workspace} data-panel={panel}>
        <div className={styles.switcher}>
          <FilterTabs
            value={panel}
            items={["chat", "preview"].map((value) => ({ value, label: tr(value) }))}
            onChange={setPanel}
            ariaLabel={tr("editor")}
          />
        </div>
        <div className={styles.panes}>
          <section className={styles.assistant} aria-label={tr("chat")} data-surface="card">
            <div className={styles.thread} ref={thread}>
              {!messages.length && !busy && !error && (
                <div className={styles.welcome}>
                  <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
                    <path
                      d="M17 3C19 14 22 17 33 19 22 21 19 24 17 35 15 24 12 21 1 19 12 17 15 14 17 3Z"
                      fill="var(--ui-primary)"
                    />
                    <path
                      d="M18 9C19.6 17.8 22 20.4 31 22 22 23.6 19.6 26 18 35 16.4 26 14 23.6 5 22 14 20.4 16.4 17.8 18 9Z"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M31 2Q32 8 38 9 32 10 31 16 30 10 24 9 30 8 31 2Z"
                      fill="currentColor"
                    />
                  </svg>
                  <h2>{tr("welcome")}</h2>
                  <p>{tr("intro")}</p>
                </div>
              )}
              <div role="log" aria-live="polite">
                {messages.map((v, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  <div key={i} className={styles.turn}>
                    {v.request && <div className={styles.question}>{v.request}</div>}
                    {v.agent && <span className={styles.byline}>{v.agent}</span>}
                    <div className={styles.reply}>{v.reply}</div>
                  </div>
                ))}
                {busy && (
                  <div className={styles.turn}>
                    <div className={styles.question}>{sending}</div>
                    <FusionLoader size="sm" label={tr("generating")} />
                  </div>
                )}
              </div>
              {error && (
                <div role="alert" className={styles.error}>
                  {tr(error)}
                  <button
                    type="button"
                    className="btn-subtle btn-sm"
                    disabled={!input.trim() || !agent}
                    onClick={() => void send()}
                  >
                    {tr("retry")}
                  </button>
                </div>
              )}
              {!busy && !error && (
                <>
                  {!!messages.length && (
                    <button
                      className={styles.starterToggle}
                      type="button"
                      aria-expanded={templates}
                      onClick={() => setTemplates(!templates)}
                    >
                      {tr("starters")} {templates ? "−" : "+"}
                    </button>
                  )}
                  {(!messages.length || templates) && (
                    <div className={styles.starters}>
                      {starters.map((name) => (
                        <button
                          type="button"
                          key={name}
                          onClick={() =>
                            revise({
                              page: pages[name],
                              reply: t("dashboard.design.startReply", { title: pages[name].title }),
                            })
                          }
                        >
                          <LayoutIcon name={name} />
                          <span>
                            {tr(name)}
                            <small>{tr(name + "Hint")}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
            {!agent && agents && <p className={styles.connect}>{tr("connect")}</p>}
            <div className={styles.composer}>
              <textarea
                aria-label={tr("chat")}
                value={input}
                maxLength={4000}
                disabled={busy}
                rows={3}
                placeholder={tr(messages.length ? "followup" : "placeholder")}
                onChange={(e) => {
                  setInput(e.target.value);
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
                    void send();
                  }
                }}
              />
              <div className={styles.composerRow}>
                {available.length ? (
                  <Select
                    title={tr("agent")}
                    value={pendingAgent ?? ""}
                    onChange={setSelected}
                    triggerClassName={styles.agent}
                    disabled={busy}
                    side="top"
                  >
                    {!agent && (
                      <Option value="" disabled>
                        {tr("agent")}
                      </Option>
                    )}
                    {available.map((a) => (
                      <Option key={agentKey(a)} value={agentKey(a)}>
                        <span className={styles.identity}>
                          <AgentAvatar agentId={a.id} name={a.name} className={styles.avatar} />
                          <span>{a.name || a.id}</span>
                        </span>
                      </Option>
                    ))}
                  </Select>
                ) : (
                  <span>{agents ? tr("noAgent") : t("common.loading")}</span>
                )}
                <button
                  type="button"
                  className={`btn-primary ${styles.send}`}
                  disabled={!busy && (!input.trim() || !agent)}
                  aria-label={tr(busy ? "stop" : "send")}
                  title={tr(busy ? "stop" : "privacy")}
                  onClick={() => (busy ? controller.current?.abort() : void send())}
                >
                  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                    {busy ? (
                      <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
                    ) : (
                      <path
                        d="M10 16V4m-5.5 5.5L10 4l5.5 5.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                  </svg>
                </button>
              </div>
            </div>
          </section>
          <section className={styles.preview} aria-label={tr("preview")}>
            <div className={styles.tools}>
              <div className={styles.heading}>
                <h2>{page.title}</h2>
                {page.description && <span>{page.description}</span>}
              </div>
              <div className={styles.actions}>
                {([-1, 1] as const).map((step) => {
                  const label = tr(step < 0 ? "undo" : "redo");
                  return (
                    <button
                      type="button"
                      key={step}
                      className={styles.icon}
                      aria-label={label}
                      title={label}
                      disabled={busy || !state.versions[state.cursor + step]}
                      onClick={() => jump(state.cursor + step)}
                    >
                      <svg
                        viewBox="0 0 20 20"
                        width="20"
                        height="20"
                        aria-hidden="true"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        style={{ transform: step > 0 ? "scaleX(-1)" : undefined }}
                      >
                        <path d="M7.5 4 3 8l4.5 4M3 8h8a6 6 0 0 1 6 6v1" />
                      </svg>
                    </button>
                  );
                })}
                <button
                  className="btn-secondary btn-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => setLayout(true)}
                >
                  {tr("layout")}
                </button>
              </div>
            </div>
            <div className={styles.scroll} ref={preview}>
              {alerts}
              <DesignCanvas
                page={page}
                slots={slots}
                checks={draftChecks}
                onCheck={(checks) => save(updateChecks(state, checks))}
              />
            </div>
          </section>
        </div>
      </div>
      {layout && (
        <LayoutDialog
          page={page}
          onClose={() => setLayout(false)}
          onSave={(next) => {
            if (revise({ page: next, reply: tr("manualReply") })) setLayout(false);
          }}
          onRestore={
            state.applied && changed
              ? () => {
                  if (revise({ page: state.applied!, checks: state.checks, reply: tr("restored") }))
                    setLayout(false);
                }
              : undefined
          }
          onReset={state.versions.length ? reset : undefined}
        />
      )}
    </>
  );
}
