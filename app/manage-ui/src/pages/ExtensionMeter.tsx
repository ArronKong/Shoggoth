import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  nativeExtensions,
  type ContextReport,
  type ContextStats,
  type ContextTurn,
  type ExtensionList,
  type SessionList,
} from "../api/nativeExtensions";
import { Option, Select } from "../components/Field";
import { contextParts, replyContextMeter } from "../lib/chatContextMeter";
import "../i18n/contextMeterResources";
import s from "./ExtensionMeter.module.css";

const colors = [
  "#547fe3",
  "#45af8e",
  "#eda34a",
  "#9b7bd5",
  "#4ca9c9",
  "#da738f",
  "#8c9448",
  "#8d97ad",
];
const format = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
const short = (n: number | null | undefined) =>
  n == null
    ? "—"
    : n >= 1e6
      ? +(n / 1e6).toFixed(2) + "M"
      : n >= 1e4
        ? +(n / 1e3).toFixed(1) + "K"
        : format(n);
const pct = (ratio: number) =>
  ratio > 0 && ratio < 0.001 ? "<0.1%" : +(ratio * 100).toFixed(1) + "%";
function duration(ms: number | null) {
  if (ms == null) return "—";
  if (ms < 1000) return ms + " ms";
  const sec = Math.round(ms / 1000);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .slice(sec < 3600 ? 1 : 0)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
const useCopy = () => useTranslation("translation", { keyPrefix: "nativeExtensions" });

function Ring({
  values,
  title,
  value,
  palette = colors,
}: {
  values: number[];
  title: string;
  value: string;
  palette?: string[];
}) {
  const total = values.reduce((sum, item) => sum + item, 0);
  let offset = 0;
  const segments = total
    ? values.map((item, i) => {
        const start = offset;
        offset += (100 * item) / total;
        return palette[i] + " " + start + "% " + offset + "%";
      })
    : [];
  return (
    <div
      className={s.ring}
      style={
        segments.length ? { background: "conic-gradient(" + segments.join(",") + ")" } : undefined
      }
    >
      <div>
        <strong>{value}</strong>
        <span>{title}</span>
      </div>
    </div>
  );
}

function Overview({ report }: { report: ContextReport }) {
  const { t } = useCopy();
  const {
    stats: { counts, turns, tools, current, truncated },
    summary,
  } = report;
  const [target, setTarget] = useState("80");
  const n = turns.length;
  const fraction = current && current.usedTokens / current.windowTokens;
  const free = current && Math.max(0, current.windowTokens - current.usedTokens);
  const warning = fraction !== null && fraction * 100 >= Number(target);
  const top = tools.slice(0, 6);
  const rest = counts.toolCalls - top.reduce((sum, item) => sum + item.count, 0);
  const complete = summary.complete > 0 && summary.split.every((v) => v !== null);
  const labels = complete
    ? ["meterFresh", "meterRead", "meterWrite", "meterOutput"]
    : ["meterInput", "meterOutput"];
  const values = complete ? summary.split : [summary.input, summary.output];
  const range = truncated ? " · " + t("meterRecentTurns", { n }) : "";
  const items = [
    [t("meterMessages"), format(counts.userMessages)],
    [t("meterReplies"), format(counts.replies)],
    [t("meterCalls"), format(counts.toolCalls)],
    [t("meterCompactions"), format(counts.compactions)],
    [t("meterPeak") + range, format(summary.peak), t("meterPeakHelp")],
    [
      t("meterDuration") + range,
      duration(summary.duration),
      t("meterDurationScope", { covered: summary.timed, n }),
    ],
  ];
  return (
    <>
      <section className={s.card} aria-label={t("meterSummary")}>
        <div className={s.metrics}>
          {items.map(([label, value, hint]) => (
            <div key={label} title={hint}>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        {!!top.length && (
          <div className={s.tools}>
            <span>{t("meterTools")}</span>
            {top.map((tool) => (
              <span key={tool.name}>
                {tool.name} <b>{format(tool.count)}</b>
              </span>
            ))}
            {rest > 0 && (
              <span>
                {t("meterMore")} <b>{format(rest)}</b>
              </span>
            )}
          </div>
        )}
      </section>
      <div className={s.pair}>
        <section className={s.card} data-context-window="">
          <header>
            <h2 title={t("meterCurrentHelp")}>{t("meterCurrent")}</h2>
            <span data-warning={warning}>
              {warning ? t("meterReached") + " · " : ""}
              {!current
                ? t("meterUnknown")
                : current.quality === "exact"
                  ? t("meterMeasured")
                  : t("meterEstimate")}
            </span>
          </header>
          <div className={s.middle}>
            <Ring
              value={fraction == null ? "—" : pct(fraction)}
              title={t("meterUsed")}
              values={current ? [current.usedTokens, free!] : []}
              palette={[warning ? "#e49235" : colors[1], "var(--ui-surface-2)"]}
            />
            <div className={s.legend}>
              <div>
                <span>{t("meterUsed")}</span>
                <b>{format(current?.usedTokens)}</b>
              </div>
              <div>
                <span>{t("meterCapacity")}</span>
                <b>{format(current?.windowTokens)}</b>
              </div>
              <div>
                <span>{t("meterFree")}</span>
                <b>{format(free)}</b>
              </div>
              <label title={t("meterBudgetHint")}>
                {t("meterBudget")}
                <select
                  value={target}
                  aria-label={t("meterBudget")}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  {[60, 70, 80, 90].map((n) => (
                    <option key={n} value={n}>
                      {n}%
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>
        <section className={s.card} data-context-usage="">
          <header>
            <h2 title={t("meterCountHelp")}>{t("meterTotal")}</h2>
            <span>
              {t("meterCache")} <b>{summary.hitRate == null ? "—" : pct(summary.hitRate)}</b>
            </span>
          </header>
          <div className={s.middle}>
            <div title={format(summary.total)}>
              <Ring
                title={t("meterTotalLabel")}
                value={short(summary.total)}
                values={
                  complete && summary.complete === summary.reported ? values.map((v) => v ?? 0) : []
                }
              />
            </div>
            <div className={s.legend}>
              {values.map((v, i) => (
                <div key={labels[i]}>
                  <span>
                    <i style={{ background: colors[i] }} />
                    {t(labels[i])}
                  </span>
                  <b>{format(v)}</b>
                </div>
              ))}
            </div>
          </div>
          {(truncated || summary.reported !== n || summary.complete !== n) && (
            <p className={s.note}>
              {[
                truncated && t("meterRecentTurns", { n }),
                summary.reported !== n && t("meterScope", { covered: summary.reported, n }),
                summary.complete !== n && t("meterSplitScope", { covered: summary.complete, n }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </section>
      </div>
    </>
  );
}

function Timeline({ stats, select }: { stats: ContextStats; select: (id: string) => void }) {
  const { t, i18n } = useCopy();
  const [metric, setMetric] = useState("meterWindow");
  const [delta, setDelta] = useState(false);
  const { turns, runId } = stats;
  const raw = turns.map((turn) =>
    metric === "meterWindow"
      ? (turn.context?.usedTokens ?? null)
      : metric === "meterTime"
        ? turn.durationMs
        : turn.totalTokens,
  );
  const values = raw.map((v, i) => {
    const prev = raw[i - 1];
    return !delta ? v : v == null || prev == null ? null : v - prev;
  });
  const max = Math.max(1, ...values.map((v) => Math.abs(v ?? 0)));
  const index = turns.findIndex((turn) => turn.runId === runId);
  const number = (i: number) => stats.turnOffset + i + 1;
  const turn = turns[index];
  const show = (n: number | null) =>
    n == null
      ? "—"
      : (n < 0 ? "−" : delta && n > 0 ? "+" : "") +
        (metric === "meterTime" ? duration(Math.abs(n)) : format(Math.abs(n)));
  return (
    <section className={s.card} data-timeline="">
      <header>
        <h2>{t("meterTimeline")}</h2>
        <div className={s.switches}>
          <div>
            {["meterWindow", "meterAmount", "meterTime"].map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={metric === key}
                onClick={() => setMetric(key)}
              >
                {t(key)}
              </button>
            ))}
          </div>
          <div>
            {["meterFull", "meterDelta"].map((key, i) => (
              <button
                type="button"
                key={key}
                aria-pressed={delta === !!i}
                onClick={() => setDelta(!!i)}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline ARIA role */}
      <div className={s.plot} data-delta={delta} aria-label={t("meterObserve")} role="group">
        {turns.map((entry, i) => {
          const v = values[i];
          const label = t("meterTurn", { n: number(i) });
          const display = v == null ? t("meterMissing") : show(v);
          return (
            <button
              key={entry.runId}
              type="button"
              aria-label={label}
              aria-pressed={runId === entry.runId}
              title={label + " · " + t(metric) + " " + display}
              onClick={() => select(entry.runId)}
            >
              <span className={s.stem}>
                <i
                  data-missing={v === null}
                  data-negative={v !== null && v < 0}
                  style={{ height: (Math.abs(v ?? 0) / max) * (delta ? 48 : 100) + "%" }}
                />
              </span>
              <span>{i % Math.ceil(turns.length / 16) === 0 ? number(i) : ""}</span>
            </button>
          );
        })}
      </div>
      {turn && (
        <>
          <div className={s.selected}>
            <strong>{t("meterTurn", { n: number(index) })}</strong>
            <span>{new Date(turn.at).toLocaleTimeString(i18n.language, { hour12: false })}</span>
            <span>{turn.model}</span>
            <b>
              {t(metric)} {delta && t("meterDelta")} {show(values[index])}
            </b>
          </div>
          <div className={s.details}>
            {[
              [t("meterWindow"), format(turn.context?.usedTokens)],
              [t("meterInput"), format(turn.inputTokens)],
              [t("meterOutput"), format(turn.outputTokens)],
              [t("meterTime"), duration(turn.durationMs)],
            ].map(([label, value]) => (
              <span key={label}>
                {label}
                <b>{value}</b>
              </span>
            ))}
          </div>
          <p className={s.note}>
            {t("meterCalls")} {turn.toolCalls} · {t("meterRead")} {format(turn.cachedInputTokens)}
            {" · "}
            {t("meterWrite")} {format(turn.cacheWriteInputTokens)}
          </p>
        </>
      )}
    </section>
  );
}

function Breakdown({ stats, turn }: { stats: ContextStats; turn: ContextTurn }) {
  const { t } = useCopy();
  const { t: context } = useTranslation("translation", { keyPrefix: "contextMeter" });
  const { composition } = stats;
  const meter = replyContextMeter(turn.context ?? undefined);
  // A partial snapshot can still show input estimates without a window
  // measurement. Never reconcile with another turn's reading.
  const breakdown = composition && contextParts(composition, meter, turn.context ?? undefined);
  const parts = breakdown?.parts ?? [];
  const total = parts.reduce((sum, p) => sum + p.tokens, 0);
  return (
    <section className={s.card} data-breakdown="">
      <header>
        <h2>{t("meterBrowser")}</h2>
        <span>
          {t("meterTurn", { n: stats.turnOffset + stats.turns.indexOf(turn) + 1 })} ·{" "}
          {turn.context?.quality === "estimated" && "≈ "}
          {format(turn.context?.usedTokens)} Tokens
        </span>
      </header>
      {parts.length ? (
        <>
          <div className={s.stack} aria-hidden="true">
            {parts.map((p, i) => (
              <span key={p.key} style={{ background: colors[i], flex: p.tokens }} />
            ))}
          </div>
          <div className={s.legend}>
            {parts.map((p, i) => (
              <div key={p.key} title={p.key === "other" ? context("otherHint") : undefined}>
                <span>
                  <i style={{ background: colors[i] }} />
                  {p.key === "other" ? t("meterOther") : context(p.key)}
                </span>
                <b>{format(p.tokens)}</b>
                <span className={s.share}>{pct(p.tokens / total)}</span>
              </div>
            ))}
          </div>
          <p className={s.note}>
            {t("meterFromSnapshot")} · {format(total)} Tokens
            {!breakdown?.reconciled && " · " + context("separate")}
          </p>
        </>
      ) : (
        <p className={s.note}>{t("meterNoParts")}</p>
      )}
      {breakdown?.catalog && (
        <p className={s.note} title={context("catalogHint")}>
          {context("catalog", { count: breakdown.catalog.count })} ·{" "}
          {format(breakdown.catalog.tokens)} Tokens
        </p>
      )}
    </section>
  );
}

type Props = {
  agents: ExtensionList["agents"];
  available: boolean;
  revision: number;
  version: string;
};
export default function ExtensionMeter({ agents, available, revision, version }: Props) {
  const { t, i18n } = useCopy();
  const [profile, setProfile] = useState("");
  const agent = agents.find((a) => a.id === profile) ?? agents[0];
  const profileId = agent?.id;
  const [list, setList] = useState<(SessionList & { revision: number }) | null>(null);
  const [selection, setSelection] = useState<{ id: string; runId: string | null }>({
    id: "",
    runId: null,
  });
  const [report, setReport] = useState<ContextReport | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const sessions =
    list?.profileId === profileId && list.revision === revision ? list.sessions : undefined;
  const sessionId = (sessions?.find((item) => item.id === selection.id) ?? sessions?.[0])?.id;
  const current =
    report && report.stats.sessionId === sessionId && report.stats.profileId === profileId
      ? report
      : null;
  const turn = current?.stats.turns.find((t) => t.runId === current.stats.runId);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!available || !profileId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    nativeExtensions.sessions(revision, profileId, signal).then(
      ({ stats }) => {
        if (signal.aborted) return;
        setList({ ...stats, revision });
        if (!stats.sessions.length) setLoading(false);
      },
      (err) => {
        if (signal.aborted) return;
        setList(null);
        setReport(null);
        setLoading(false);
        setError(err.message);
      },
    );
    return () => controller.abort();
  }, [available, profileId, revision, refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!available || !profileId || !sessionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    const run = selection.id === sessionId ? selection.runId : null;
    nativeExtensions
      .context(revision, profileId, sessionId, run, signal)
      .then(
        (result) => {
          if (!signal.aborted) setReport(result);
        },
        (err) => {
          if (signal.aborted) return;
          setReport(null);
          setError(err.message);
        },
      )
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [available, profileId, revision, sessionId, selection, list]);

  if (!available) return null;
  const time = (at: number) =>
    new Date(at).toLocaleString(i18n.language, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  const choose = (id: string, runId: string | null = null) => setSelection({ id, runId });
  return (
    <div className={s.page} data-extension-meter="" data-page-scroll="" aria-busy={loading}>
      <div className={s.filters}>
        {agent && (
          <div>
            <span>{t("meterAgent")}</span>
            <Select
              title={t("meterAgent")}
              value={profileId}
              onChange={(value) => {
                setProfile(value);
                choose("");
                setList(null);
                setReport(null);
              }}
            >
              {agents.map((a) => (
                <Option key={a.id} value={a.id}>
                  {agents.some((other) => other.id !== a.id && other.name === a.name)
                    ? a.name + " · " + a.id
                    : a.name}
                </Option>
              ))}
            </Select>
          </div>
        )}
        {sessions && sessionId && (
          <div>
            <span>{list?.truncated ? t("meterRecent") : t("meterSession")}</span>
            <Select title={t("meterSession")} value={sessionId} onChange={(id) => choose(id)}>
              {sessions.map((item) => (
                <Option key={item.id} value={item.id}>
                  {item.title &&
                  !sessions.some((other) => other.id !== item.id && other.title === item.title)
                    ? item.title
                    : [item.title, time(item.updatedAt), item.id.slice(0, 6)]
                        .filter(Boolean)
                        .join(" · ")}
                </Option>
              ))}
            </Select>
          </div>
        )}
        <div className={s.fill} />
        <span>
          {loading
            ? t("meterLoading")
            : current && t("meterAt", { time: time(current.stats.updatedAt) })}
        </span>
        <button
          type="button"
          className="btn-subtle btn-sm"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setRefresh((n) => n + 1);
          }}
        >
          {t("meterRefresh")}
        </button>
      </div>
      {error ? (
        <div className={s.card} role="alert">
          {error}{" "}
          {selection.runId && (
            <button
              className="btn-subtle btn-sm"
              type="button"
              onClick={() => choose(selection.id)}
            >
              {t("meterLatest")}
            </button>
          )}
        </div>
      ) : !agent ? (
        <div className={s.card}>{t("meterNoAgent")}</div>
      ) : !loading && sessions && !sessions.length ? (
        <div className={s.card}>{t("meterNoSession")}</div>
      ) : (
        current && (
          <>
            <Overview report={current} />
            {turn ? (
              <div className={s.pair}>
                <Timeline
                  stats={current.stats}
                  select={(id) => choose(current.stats.sessionId, id)}
                />
                <Breakdown stats={current.stats} turn={turn} />
              </div>
            ) : (
              <div className={s.card}>{t("meterNoTurns")}</div>
            )}
          </>
        )
      )}
      <footer className={s.note}>
        {t("meterCountHelp")} · v{version}
      </footer>
    </div>
  );
}
