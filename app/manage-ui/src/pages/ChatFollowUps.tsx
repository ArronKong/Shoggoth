import { IconChevronLeft, IconChevronRight } from "../components/ActionIcons";
import { Menu } from "@base-ui/react/menu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  ApiError,
  changeFollowUp,
  followUpDesktop,
  getFollowUp,
  listFollowUps,
} from "../api/client";
import { Field, TextArea, TextInput } from "../components/Field";
import Modal, { DetailRow, ModalSection } from "../components/Modal";
import { useConfirm, useToast } from "../components/ui";
import { usePageCache } from "../lib/usePageCache";
import { formatTurnElapsed } from "../lib/turnTimeline";
import { formatTrackingSchedule } from "../lib/trackingSchedule";
import type {
  FollowUpChange,
  FollowUpDetail as Detail,
  FollowUpItem,
  InvestigationFollowUp,
  MailFollowUp,
  NativeCronModelSelection,
  OrdinaryWatch,
  ProductFollowUp,
  SequenceFollowUp,
  WatchExecution,
  WatchMessageDetails,
} from "../types";
import { watchSourceHref } from "../lib/watchMessage";
import { CardShell, CardIcon, CardLoading, SourceIcon } from "./WatchMessageCard";
import cardStyles from "./WatchMessageCard.module.css";
import ChatInvestigationDetail, {
  investigationReason,
  investigationState,
} from "./ChatInvestigationDetail";
import ChatOfferDetail, { formatMoney, offerIssue } from "./ChatOfferDetail";
import FollowUpGmailPermissions from "./FollowUpGmailPermissions";
import { CronTaskModelField } from "./cron/CronModelPicker";
import { taskIcon, useFollowUpChat } from "./ChatFollowUpContext";
import styles from "./ChatFollowUps.module.css";

type Scope = { backendId: string; agentId: string };
type SummaryFields =
  | "kind"
  | "id"
  | "name"
  | "state"
  | "lastVerifiedAt"
  | "nextCheckAt"
  | "deadlineAt"
  | "reason"
  | "revision";
type ReadOnlySummary =
  | Pick<ProductFollowUp, SummaryFields | "updatedAt">
  | Pick<InvestigationFollowUp, SummaryFields | "updatedAt">;
type SequenceSummary = Pick<
  SequenceFollowUp,
  SummaryFields | "updatedAt" | "stepsDone" | "stepsTotal" | "nextStep"
>;
type WatchSummary = Pick<OrdinaryWatch, SummaryFields | "updatedAt" | "sourceKind"> & {
  dailyReport?: boolean;
};
type Group = "attention" | "active" | "paused" | "history";
const currentGroups = ["attention", "active", "paused"] as const;
type Summary = (
  | Pick<MailFollowUp, SummaryFields | "ifNoReply">
  | ReadOnlySummary
  | SequenceSummary
  | WatchSummary
) & { group?: Group; updatedAt: number };
type View = "all" | "history";
type Snapshot = { status: "ready" | "denied" | "unsupported"; items: Summary[]; at: number };

const done = (item: Pick<Summary, "state">) =>
  ["completed", "canceled", "failed"].includes(item.state);
const groupOf = (item: Summary): Group => {
  if (item.group) return item.group;
  if (done(item)) return "history";
  const issue = item.kind === "product_offer" && offerIssue(item);
  const state =
    item.kind === "github_pr" || item.kind === "workspace_file"
      ? investigationState(item)
      : item.state;
  if (state === "paused" || issue === "disabled") return "paused";
  return state === "awaiting_user" || state === "needs_attention" || issue ? "attention" : "active";
};
const nextAt = (item: Summary) =>
  Math.min(item.nextCheckAt ?? Number.MAX_SAFE_INTEGER, item.deadlineAt ?? Number.MAX_SAFE_INTEGER);
const inScope = (item: FollowUpItem | undefined, agentId: string) =>
  item?.agentId === agentId &&
  item.sessionKey?.startsWith(`agent:${agentId}:`) &&
  Number.isInteger(item.revision) &&
  (item.kind === "watch" ||
  item.kind === "product_offer" ||
  item.kind === "github_pr" ||
  item.kind === "workspace_file"
    ? /^watch-[0-9a-f]{64}$/.test(item.id)
    : (item.kind === undefined || item.kind === "sequence") &&
      /^follow-[0-9a-f]{64}$/.test(item.id));
const denied = (error: unknown) =>
  error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
const dailyReportKey = "chat.followUp.dailyReport.";
const isDailyReport = (item: OrdinaryWatch | WatchSummary) =>
  item.sourceKind === "directory" &&
  ("tracking" in item
    ? item.tracking?.condition?.op === "missing_daily" ||
      item.tracking?.trigger?.op === "missing_daily"
    : "dailyReport" in item && item.dailyReport === true);

// Only visible list fields can enter the page cache. Never cache a detail response.
function summarize(item: FollowUpItem): Summary {
  const { id, name, updatedAt, lastVerifiedAt, nextCheckAt, reason, revision } = item;
  const base = {
    id,
    name,
    updatedAt,
    lastVerifiedAt,
    nextCheckAt,
    reason,
    revision,
    group: item.tracking?.group,
  };
  if (item.kind === "watch")
    return {
      ...base,
      kind: item.kind,
      sourceKind: item.sourceKind,
      state: item.state,
      deadlineAt: item.deadlineAt,
      ...(isDailyReport(item) && { dailyReport: true }),
    };
  if (item.kind === "sequence")
    return {
      ...base,
      kind: item.kind,
      state: item.state,
      deadlineAt: item.deadlineAt,
      stepsDone: item.stepsDone,
      stepsTotal: item.stepsTotal,
      nextStep: item.nextStep,
    };
  return item.kind !== undefined
    ? { ...base, kind: item.kind, state: item.state, deadlineAt: item.deadlineAt }
    : { ...base, state: item.state, deadlineAt: item.deadlineAt, ifNoReply: item.ifNoReply };
}
async function readList(backendId: string, agentId: string, view: View): Promise<Snapshot> {
  try {
    let results = await listFollowUps(backendId, agentId, undefined, { view, limit: 50 }).catch(
      (error) => {
        if (error instanceof ApiError && error.code === "WATCH_INVALID") {
          if (view === "all") return listFollowUps(backendId, agentId);
          return { supported: false, items: [], nextCursor: null };
        }
        throw error;
      },
    );
    const rows = new Map<string, Summary>();
    const seenCursors = new Set<string>();
    for (;;) {
      if (results.supported !== true) return { status: "unsupported", items: [], at: Date.now() };
      for (const item of results.items) {
        if (!inScope(item, agentId)) continue;
        const row = summarize(item);
        if ((groupOf(row) === "history") === (view === "history")) rows.set(row.id, row);
      }
      const cursor = results.nextCursor;
      if (!cursor) break;
      if (seenCursors.has(cursor)) throw new Error("Repeated follow-up list cursor");
      seenCursors.add(cursor);
      results = await listFollowUps(backendId, agentId, undefined, { view, cursor, limit: 50 });
    }
    return { status: "ready", items: [...rows.values()], at: Date.now() };
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 404 || error.code === "FOLLOW_UP_UNSUPPORTED")
    )
      return { status: "unsupported", items: [], at: Date.now() };
    if (denied(error)) return { status: "denied", items: [], at: Date.now() };
    throw error;
  }
}

function useLabels() {
  const { t, i18n } = useTranslation();
  const time = (value: number, full = false, timeZone?: string) =>
    new Date(value).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...(full && { year: "numeric", weekday: "short", timeZoneName: "short" }),
      ...(timeZone && { timeZone, hourCycle: "h23" }),
    });
  const status = (item: Summary | FollowUpItem) => {
    if (item.kind === "watch" && item.state === "waiting") {
      if (item.sourceKind === "github_activity")
        return t(
          "chat.followUp.githubActivity." +
            (item.reason === "activity_recheck_requested"
              ? "rechecking"
              : item.nextCheckAt != null && item.nextCheckAt !== item.deadlineAt
                ? "retrying"
                : "waiting"),
        );
      return t("chat.followUp.watch.active");
    }
    if (item.kind === "sequence" && item.state === "waiting")
      return t("chat.followUp.sequence.progress", {
        done: item.stepsDone,
        total: item.stepsTotal,
      });
    if (item.kind === "github_pr" || item.kind === "workspace_file") {
      const state = investigationState(item);
      return t(
        state === "waiting"
          ? "chat.followUp.investigation.watching"
          : `chat.followUp.state.${state}`,
      );
    }
    if (item.kind !== "product_offer") return t(`chat.followUp.state.${item.state}`);
    const issue = offerIssue(item);
    return t(issue ? `chat.followUp.offer.${issue}` : `chat.followUp.offer.state.${item.state}`);
  };
  const next = (item: Summary | FollowUpItem) => {
    if (item.kind === "watch" && item.sourceKind === "github_activity") {
      const key = "chat.followUp.githubActivity.";
      const source = t("chat.followUp.watch.source.github_activity");
      const action =
        item.state === "waiting" && item.reason === "activity_recheck_requested"
          ? t(key + "recheckWindow")
          : item.reason === "WATCH_EVIDENCE_INCOMPLETE"
            ? t(key + "incomplete")
            : item.reason === "activity_found"
              ? t(key + "found")
              : item.reason === "WATCH_DELIVERY_UNAVAILABLE"
                ? t("chat.followUp.deliveryUnavailable")
                : item.reason === "WATCH_SOURCE_DENIED"
                  ? t("chat.followUp.sourcePermission")
                  : item.reason === "WATCH_RATE_LIMITED"
                    ? t(key + "rateLimited")
                    : [
                          "WATCH_TIMEOUT",
                          "WATCH_SOURCE_UNAVAILABLE",
                          "WATCH_SOURCE_INVALID",
                        ].includes(item.reason ?? "")
                      ? t(key + "unavailable")
                      : item.state === "waiting" && item.deadlineAt != null
                        ? t(key + "at", { time: time(item.deadlineAt) })
                        : item.state === "waiting"
                          ? t(key + "waiting")
                          : t(`chat.followUp.state.${item.state}`);
      const actual =
        item.nextCheckAt != null && item.nextCheckAt !== item.deadlineAt
          ? t(key + "next", { time: time(item.nextCheckAt) })
          : null;
      return [source, action, actual].filter(Boolean).join(" · ");
    }
    if (item.kind === "watch" && isDailyReport(item)) {
      if (item.reason === "coverage_gap") return t(dailyReportKey + "insufficient");
      if (item.state === "waiting" && item.reason === "file_present")
        return t(dailyReportKey + "found");
      if (item.state === "waiting" && (!item.reason || item.reason === "waiting_for_deadline"))
        return item.deadlineAt == null
          ? t(dailyReportKey + "waiting")
          : t(dailyReportKey + "at", { time: time(item.deadlineAt) });
    }
    if (item.kind && item.kind !== "sequence") {
      if (item.reason === "WATCH_REVIEW_UNCERTAIN") return t("chat.followUp.reviewUncertain");
      if (item.reason === "WATCH_REVIEW_LIMITED") return t("chat.followUp.limited");
      if (item.reason === "WATCH_REVIEW_UNAVAILABLE") return t("chat.followUp.model");
      if (item.reason === "WATCH_DELIVERY_UNAVAILABLE")
        return t("chat.followUp.deliveryUnavailable");
      if (item.reason === "WATCH_SOURCE_DENIED") return t("chat.followUp.sourcePermission");
      if (
        item.reason === "WATCH_MAIL_EVIDENCE" ||
        item.reason === "WATCH_CONNECTOR_SETUP" ||
        item.reason === "WATCH_COMPOSIO_SETUP"
      )
        return t("chat.followUp.execution.reason." + item.reason);
      if (item.reason === "coverage_gap" || item.reason === "WATCH_EVIDENCE_INCOMPLETE")
        return t("chat.followUp.sourceGap");
    }
    if (item.kind === "watch") {
      const source = isDailyReport(item)
        ? t(dailyReportKey + "condition")
        : t(`chat.followUp.watch.source.${item.sourceKind}`);
      const action =
        item.state !== "waiting"
          ? t(`chat.followUp.watch.${item.state}`, {
              defaultValue: t(`chat.followUp.state.${item.state}`),
            })
          : item.nextCheckAt != null
            ? t("chat.followUp.watch.next", { time: time(item.nextCheckAt) })
            : t("chat.followUp.watch.event");
      return source + " · " + action;
    }
    if (item.kind === "sequence") {
      if (item.reason === "FOLLOW_UP_DISABLED") return t("chat.followUp.disabled");
      if (item.reason === "WATCH_BUDGET_EXHAUSTED") return t("chat.followUp.sequence.exhausted");
      if (item.state === "needs_attention") return t("chat.followUp.sequence.attention");
      if (item.state === "paused") return t("chat.followUp.sequence.paused");
      if (item.state !== "waiting" || !item.nextStep) return t("chat.followUp.sequence.finished");
      return item.nextStep === "time" && item.nextCheckAt != null
        ? t("chat.followUp.sequence.time", { time: time(item.nextCheckAt) })
        : t("chat.followUp.sequence.event");
    }
    if (item.kind === "product_offer") {
      const issue = offerIssue(item);
      if (issue === "unverified" && item.nextCheckAt != null)
        return t("chat.followUp.offer.retryAt", { time: time(item.nextCheckAt) });
      if (issue) return t(`chat.followUp.offer.${issue}Hint`);
      if (item.state === "waiting" && item.nextCheckAt)
        return t("chat.followUp.offer.nextAt", { time: time(item.nextCheckAt) });
      return t(`chat.followUp.offer.next.${item.state}`);
    }
    if (item.kind !== undefined) {
      const reason = investigationReason(item.reason);
      if (reason) return t(`chat.followUp.investigation.reason.${reason}`);
      if (item.state === "waiting" && item.nextCheckAt != null)
        return t("chat.followUp.investigation.nextAt", { time: time(item.nextCheckAt) });
      return t(`chat.followUp.investigation.next.${item.state}`, {
        defaultValue: t(`chat.followUp.state.${item.state}`),
      });
    }
    if (item.reason === "SEND_UNCERTAIN") return t("chat.followUp.uncertain");
    if (item.state === "awaiting_user" && item.ifNoReply === "draft_for_approval")
      return t("chat.followUp.checkBeforeSend");
    if (item.reason === "FOLLOW_UP_DISABLED") return t("chat.followUp.disabled");
    if (item.state === "waiting" && item.reason === "deferred")
      return item.nextCheckAt != null
        ? t("chat.followUp.deferredUntil", { time: time(item.nextCheckAt) })
        : t("chat.followUp.deferred");
    if (item.reason === "WATCH_REVIEW_UNCERTAIN") return t("chat.followUp.reviewUncertain");
    if (item.reason === "WATCH_SOURCE_DENIED") return t("chat.followUp.reconnect");
    if (item.reason === "WATCH_REVIEW_LIMITED") return t("chat.followUp.limited");
    if (item.reason === "WATCH_REVIEW_UNAVAILABLE") return t("chat.followUp.model");
    if (
      [
        "WATCH_EVIDENCE_INCOMPLETE",
        "WATCH_MAIL_EVIDENCE",
        "history_gap",
        "history_expired",
        "message_missing",
        "page_expired",
      ].includes(item.reason ?? "")
    )
      return t("chat.followUp.incomplete");
    if (
      item.reason &&
      item.nextCheckAt &&
      (item.state === "waiting" || item.state === "needs_attention")
    )
      return t("chat.followUp.retryAt", { time: time(item.nextCheckAt) });
    if (item.state === "waiting")
      return t("chat.followUp.waitUntil", {
        time: time(item.deadlineAt),
        action: t(`chat.followUp.noReply.${item.ifNoReply}`),
      });
    return t(`chat.followUp.next.${item.state}`);
  };
  return { t, i18n, time, status, next };
}

export default function ChatFollowUps({
  backendId,
  agentId,
  active,
  connected,
  onClose,
}: Scope & {
  active: boolean;
  connected: boolean;
  onClose: () => void;
}) {
  const { t, time, status, next } = useLabels();
  const chat = useFollowUpChat();
  const [selected, setSelected] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const nativePending = useRef(false);
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<View>("all");
  const viewTrigger = useRef<HTMLButtonElement>(null);
  const viewChanged = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    if (viewChanged.current) viewTrigger.current?.focus({ preventScroll: true });
  }, [view]);
  const openView = (nextView: View) => {
    viewChanged.current = true;
    setSelected(null);
    setFilter("");
    setView(nextView);
  };
  const { data, loading, error, refresh, replace } = usePageCache(
    `chat-agent-follow-ups:${view}:${JSON.stringify([backendId, agentId])}`,
    () => readList(backendId, agentId, view),
    { enabled: active && connected, loadingOnEmptyRefresh: true },
  );
  const stale = !!error || !connected;
  const current = useRef(data);
  current.current = data;
  const items = data?.items ?? [];
  const selectedItem = active && !stale && items.find((item) => item.id === selected);
  const setPanelId = chat?.setPanelId;
  const detailId = selectedItem ? selectedItem.id : null;
  useLayoutEffect(() => {
    if (!detailId || !setPanelId) return;
    setPanelId(detailId);
    return () => setPanelId(null);
  }, [detailId, setPanelId]);
  useEffect(() => {
    if (!selectedItem) setSelected(null);
  }, [selectedItem]);
  useEffect(() => {
    if (!active || !connected || data?.status === "unsupported") return;
    const sync = () => {
      if (!document.hidden && !nativePending.current) void refresh();
    };
    const timer = window.setInterval(sync, 30_000);
    window.addEventListener("focus", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
    };
  }, [active, connected, data?.status, refresh]);
  const search = filter.trim().toLowerCase();
  const sections = (view === "history" ? (["history"] as const) : currentGroups)
    .map((value) => ({
      value,
      matching: items
        .filter((item) => groupOf(item) === value && item.name.toLowerCase().includes(search))
        .sort((a, b) => (value === "history" ? b.updatedAt - a.updatedAt : nextAt(a) - nextAt(b))),
    }))
    .filter((section) => section.matching.length);
  const closeDetail = () => {
    setSelected(null);
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      {connected && loading && (
        <p className={styles.hint} role="status">
          {t("common.loading")}
        </p>
      )}
      {data?.status === "unsupported" && (
        <p className={styles.hint}>{t("chat.followUp.unsupported")}</p>
      )}
      {view === "history" && (
        <div className={styles.historyHeader}>
          <button
            ref={viewTrigger}
            type="button"
            className={styles.viewButton}
            data-follow-up-view="all"
            onClick={() => openView("all")}
          >
            <IconChevronLeft size={14} /> {t("chat.followUp.tracking.current")}
          </button>
          <h3>{t("chat.followUp.tracking.history")}</h3>
        </div>
      )}
      <div className={styles.meta}>
        {stale || data?.status === "denied" ? (
          <span role="alert">
            {data?.status === "ready"
              ? t("chat.followUp.stale", { time: time(data.at) })
              : t("chat.followUp.unavailable")}
          </span>
        ) : (
          data?.status === "ready" &&
          items.length > 0 && <span>{t("chat.followUp.count", { count: items.length })}</span>
        )}
        {view === "all" && active && !stale && data?.status === "ready" && (
          <FollowUpGmailPermissions
            key={JSON.stringify([backendId, agentId])}
            backend={backendId}
            agentId={agentId}
          />
        )}
        {connected && !loading && data?.status !== "unsupported" && (
          <button type="button" onClick={() => void refresh()}>
            {t(error || data?.status === "denied" ? "common.retry" : "common.refresh")}
          </button>
        )}
      </div>
      {(items.length > (view === "history" ? 0 : 20) || filter) && (
        <TextInput
          aria-label={t("chat.followUp.filter")}
          placeholder={t("chat.followUp.filter")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      {data?.status === "ready" && !items.length && !stale && (
        <p className={styles.hint}>
          {t(view === "history" ? "chat.followUp.tracking.emptyHistory" : "chat.followUp.empty")}
        </p>
      )}
      {!!items.length && !sections.length && (
        <p className={styles.hint}>{t("chat.followUp.tracking.noMatches")}</p>
      )}
      {sections.map(({ value, matching }) => (
        <section key={value} className={styles.group} data-follow-up-group={value}>
          {value !== "history" && <h3>{t(`chat.followUp.tracking.${value}`)}</h3>}
          {matching.map((item) => (
            <button
              key={item.id}
              type="button"
              className={styles.row}
              aria-haspopup="dialog"
              data-follow-up-id={item.id}
              disabled={stale}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setSelected(item.id);
              }}
            >
              <span className={styles.content}>
                <span className={styles.title}>
                  <span className={styles.name}>{item.name}</span>
                  <span className={styles.status} data-tone={value}>
                    {status(item)}
                  </span>
                </span>
                <span className={styles.next}>{next(item)}</span>
                <span className={styles.hint}>
                  {value === "history"
                    ? t("chat.followUp.tracking.updatedAt", { time: time(item.updatedAt) })
                    : item.lastVerifiedAt == null
                      ? t("chat.followUp.notVerified")
                      : t("chat.followUp.verifiedAt", { time: time(item.lastVerifiedAt) })}
                </span>
              </span>
              <IconChevronRight className={styles.arrow} />
            </button>
          ))}
        </section>
      ))}
      {view === "all" && data?.status === "ready" && (
        <div className={styles.historyLink}>
          <button
            ref={viewTrigger}
            type="button"
            className={styles.viewButton}
            data-follow-up-view="history"
            disabled={stale}
            onClick={() => openView("history")}
          >
            {t("chat.followUp.tracking.openHistory")} <IconChevronRight size={14} />
          </button>
        </div>
      )}
      {selectedItem && data && (
        <FollowUpDetail
          key={JSON.stringify([backendId, agentId, selectedItem.id])}
          backendId={backendId}
          agentId={agentId}
          summary={selectedItem}
          nativePending={nativePending}
          onClose={closeDetail}
          onReplied={() => {
            closeDetail();
            chat?.update(null);
            void refresh();
          }}
          onDenied={() => {
            chat?.update(null);
            replace({ status: "denied", items: [], at: Date.now() });
          }}
          onChanged={(item) => {
            const snapshot = current.current;
            if (
              snapshot?.status !== "ready" ||
              !snapshot.items.some((row) => row.id === item.id && row.revision <= item.revision)
            )
              return;
            chat?.update(item);
            const list = snapshot.items.filter((previous) => previous.id !== item.id);
            const row = summarize(item);
            if ((groupOf(row) === "history") === (view === "history")) list.push(row);
            replace({ ...snapshot, items: list });
            void refresh();
          }}
          onOpenSession={onClose}
        />
      )}
    </>
  );
}

function localInput(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function priceInput(amount: number, places: number) {
  const digits = String(amount).padStart(places + 1, "0");
  return places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits;
}

function parsePrice(value: string, places: number) {
  const match = /^(\d{1,14})(?:\.(\d+))?$/u.exec(value.trim());
  if (!match) return null;
  const fraction = match[2] || "";
  if (/[1-9]/u.test(fraction.slice(places))) return null;
  const amount = Number(match[1] + fraction.slice(0, places).padEnd(places, "0"));
  return Number.isSafeInteger(amount) ? amount : null;
}

function detailTone(item: Detail) {
  if (item.state === "failed") return "error";
  if (done(item)) return "history";
  if (item.kind === "product_offer") {
    const issue = offerIssue(item);
    if (issue) return issue === "disabled" ? "paused" : "attention";
  }
  if (item.state === "setup" || item.reason === "SEND_UNCERTAIN") return "attention";
  return groupOf(summarize(item));
}

function ExecutionDetails({ run }: { run: WatchExecution }) {
  const { t, time } = useLabels();
  const prefix = "chat.followUp.execution.";
  const reason = run.reason && t(prefix + "reason." + run.reason, { defaultValue: "" });
  const attention = ["partial", "uncertain", "waiting_approval", "waiting_input"].includes(
    run.state,
  );
  const recorded = !["queued", "running", "waiting_approval", "waiting_input"].includes(run.state);
  const tone =
    run.state === "failed"
      ? "error"
      : attention
        ? "attention"
        : run.state === "canceled"
          ? "history"
          : "active";
  return (
    <section className={styles.execution} data-watch-execution={run.state} data-tone={tone}>
      <div className={styles.runHeader} role="status">
        <strong>{t(prefix + "latest")}</strong>
        <span className={styles.badge} data-tone={tone}>
          {t(prefix + "state." + run.state, {
            defaultValue: t("chat.followUp.tracking.notRecorded"),
          })}
        </span>
        {run.triggeredAt != null && (
          <span className={styles.hint}>
            {t(prefix + "triggered", { time: time(run.triggeredAt) })}
          </span>
        )}
      </div>
      {reason && <span>{reason}</span>}
      {(["delivered", "pending"] as const).map((key) =>
        run[key]?.length ? (
          <DetailRow key={key} label={t(prefix + key)}>
            {run[key].map((part, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              <bdi className={styles.result} key={index}>
                {part}
              </bdi>
            ))}
          </DetailRow>
        ) : null,
      )}
      {(run.model || recorded) && (
        <DetailRow label={t(prefix + "model")}>
          <bdi>{run.model || t("chat.followUp.tracking.notRecorded")}</bdi>
        </DetailRow>
      )}
    </section>
  );
}

export function FollowUpDetail({
  backendId,
  agentId,
  summary,
  fromNotice,
  cardSession,
  nativePending,
  onClose,
  onChanged,
  onDenied,
  onReplied,
  onOpenSession,
}: Scope & {
  cardSession?: string;
  nativePending: { current: boolean };
  summary: Summary | Pick<MailFollowUp, "id" | "revision" | "kind" | "noticeId">;
  fromNotice?: WatchMessageDetails;
  onClose: () => void;
  onChanged: (item: FollowUpItem) => void;
  onDenied: () => void;
  onReplied: () => void;
  onOpenSession?: () => void;
}) {
  const chat = useFollowUpChat();
  const navigate = useNavigate();
  const currentSession =
    chat?.agentId === agentId && chat.backendId === backendId ? chat.sessionKey : null;
  const { t, i18n, time, status, next } = useLabels();
  const confirm = useConfirm();
  const toast = useToast();
  const { id, revision } = summary;
  const noticeId = "noticeId" in summary ? summary.noticeId : undefined;
  // Read-only records can gain a new observation without changing their revision.
  const sampleKey =
    summary.kind !== undefined
      ? [
          summary.updatedAt,
          summary.lastVerifiedAt,
          summary.nextCheckAt,
          summary.state,
          summary.reason,
        ].join("|")
      : null;
  const alreadyReplied = () => {
    toast.info(t("chat.followUp.alreadyReplied"));
    onReplied();
  };
  const invalidated = (error: unknown) => {
    if (!(error instanceof ApiError)) return false;
    if (error.code === "WATCH_ALREADY_REPLIED") alreadyReplied();
    else if (error.code === "WATCH_SOURCE_DENIED" || denied(error)) {
      if (error.code === "WATCH_SOURCE_DENIED") toast.error(t("chat.followUp.sourceChanged"));
      onDenied();
    } else return false;
    return true;
  };
  const [detail, setItem] = useState<Detail | null>(null);
  const [edit, setEdit] = useState<{ digest: string; body: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const current = detail?.revision === revision && detail.kind === summary.kind ? detail : null;
  const item = current?.kind === undefined ? current : null;
  const sequence = current?.kind === "sequence" ? current : null;
  const watch = current?.kind === "watch" ? current : null;
  const githubActivity = watch?.sourceKind === "github_activity" ? watch : null;
  const activityKey = "chat.followUp.githubActivity.";
  const sourceTask =
    current && current.kind !== undefined && current.kind !== "sequence" ? current : null;
  const predicate = current?.tracking?.condition;
  const dailyReport =
    watch?.sourceKind === "directory" && predicate?.op === "missing_daily" ? watch : null;
  const dailyKey = dailyReportKey;
  const cadence = githubActivity || dailyReport ? null : (sourceTask?.intervalMs ?? null);
  const price =
    (sourceTask?.kind === "product_offer" ||
      (sourceTask?.kind === "watch" && sourceTask.sourceKind === "product_offer")) &&
    (predicate?.op === "lt" || predicate?.op === "lte") &&
    typeof predicate.value === "number" &&
    Number.isSafeInteger(predicate.value) &&
    predicate.value >= 0 &&
    predicate.unit &&
    /^[A-Z]{3}$/u.test(predicate.unit) &&
    Intl.supportedValuesOf("currency").includes(predicate.unit)
      ? {
          amount: predicate.value,
          currency: predicate.unit,
          places:
            new Intl.NumberFormat("en", {
              style: "currency",
              currency: predicate.unit,
            }).resolvedOptions().maximumFractionDigits ?? 0,
        }
      : null;
  const allows = (action: string, fallback = false) =>
    fromNotice || !current?.tracking
      ? !dailyReport && fallback
      : current.tracking.group !== "history" && current.tracking.actions.includes(action);
  const canRecheck = !!githubActivity && allows("watch_recheck");
  const canResumeDaily = !!dailyReport && allows("watch_resume");
  const dailyCoverageGap =
    dailyReport?.state === "needs_attention" && dailyReport.reason === "coverage_gap";
  const [watchEdit, setWatchEdit] = useState<{
    revision: number;
    name: string;
    minutes: string;
    price: string;
  } | null>(null);
  const [modelEdit, setModelEdit] = useState<{
    revision: number;
    choice: NativeCronModelSelection | null;
  } | null>(null);
  const modelChange = modelEdit?.revision === revision && allows("set_model") ? modelEdit : null;
  const changes = watchEdit?.revision === sourceTask?.revision ? watchEdit : null;
  const intervalMs =
    changes && cadence != null ? Math.round(Number(changes.minutes) * 60000) : null;
  const initialPrice = price ? priceInput(price.amount, price.places) : "";
  const targetAmount =
    price && changes
      ? changes.price === initialPrice
        ? price.amount
        : parsePrice(changes.price, price.places)
      : null;
  const badPrice =
    !!price && !!changes && (targetAmount === null || (targetAmount === 0 && price.amount !== 0));
  const uncertain = item?.reason === "SEND_UNCERTAIN";
  const approval = item?.ifNoReply === "draft_for_approval" && item.state === "awaiting_user";
  const elsewhere = (approval || uncertain) && item?.sessionKey !== currentSession;
  const draft =
    item?.state === "awaiting_user" && !uncertain && !elsewhere ? item.draft : undefined;
  const body = draft && edit?.digest === draft.digest ? edit.body : (draft?.body ?? "");
  const dirty = draft && body !== draft.body;
  const invalid = dirty && (!body.trim() || new TextEncoder().encode(body).length > 12_000);
  const inline = !!fromNotice;
  const readSession = inline ? (currentSession ?? undefined) : cardSession;
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState<string | null>(null);
  const [approvalIssue, setApprovalIssue] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!approval || dirty) return;
    const refreshPermission = (event: Event) => {
      const scope = (event as CustomEvent).detail;
      if (scope?.backend === backendId && scope.agentId === agentId)
        setReload((value) => value + 1);
    };
    window.addEventListener("follow-up-permission", refreshPermission);
    return () => window.removeEventListener("follow-up-permission", refreshPermission);
  }, [approval, dirty, backendId, agentId]);
  const [date, setDate] = useState<{ action: "defer" | "reschedule"; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  const access = useRef<AbortSignal>();
  const operation = useRef<{ key: string; id: string }>();
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const controller = new AbortController();
    access.current = controller.signal;
    setFailed(false);
    setItem(null);
    setDate(null);
    operation.current = undefined;
    const visibility = () => {
      if (document.hidden) {
        controller.abort();
        setItem(null);
        setEdit(null);
        operation.current = undefined;
      } else setReload((value) => value + 1);
    };
    document.addEventListener("visibilitychange", visibility);
    if (inline && !readSession) {
      onDenied();
      return () => document.removeEventListener("visibilitychange", visibility);
    }
    if (!document.hidden)
      void getFollowUp(backendId, agentId, id, controller.signal, readSession)
        .then(({ item: result }) => {
          if (controller.signal.aborted || document.hidden) return;
          if (
            !inScope(result, agentId) ||
            result.id !== id ||
            result.kind !== summary.kind ||
            (readSession && result.sessionKey !== readSession)
          )
            return onDenied();
          if (
            result.kind === "sequence" &&
            (!Array.isArray(result.sequence?.steps) ||
              result.sequence.steps.length !== result.stepsTotal ||
              result.stepsDone > result.stepsTotal ||
              result.sequence.steps.some(
                (step, index) => (step.completedAt !== null) !== index < result.stepsDone,
              ))
          )
            return setFailed(true);
          if (result.kind === "product_offer" && !result.offer?.history) return setFailed(true);
          if (
            (result.kind === "github_pr" || result.kind === "workspace_file") &&
            !result.investigation
          )
            return setFailed(true);
          if (
            inline &&
            (result.kind !== undefined ||
              result.sessionKey !== currentSession ||
              result.noticeId !== noticeId)
          )
            return onDenied();
          if (result.revision < revision) return setFailed(true);
          setItem(result);
          // Routine mailbox checks can advance the revision without changing the draft.
          setEdit((previous) =>
            result.kind === undefined && result.draft && previous?.digest === result.draft.digest
              ? previous
              : null,
          );
          if (
            result.revision > revision ||
            (done(result) && !("state" in summary && groupOf(summary) === "history"))
          )
            onChanged(result);
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          setEdit(null);
          if (!invalidated(error)) setFailed(true);
        });
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [
    backendId,
    agentId,
    id,
    revision,
    reload,
    inline,
    currentSession,
    readSession,
    noticeId,
    summary.kind,
    sampleKey,
  ]);

  // The run can enter or leave an approval without a change to task revision.
  // Refresh only live execution details while open. No connector is queried.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    const run = current?.tracking?.lastRun;
    if (
      !current ||
      !run ||
      !["queued", "running", "waiting_approval", "waiting_input"].includes(run.state) ||
      busy ||
      changes ||
      modelChange ||
      failed ||
      document.hidden
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      if (signal.aborted || document.hidden || pending.current) return;
      try {
        const { item: result } = await getFollowUp(backendId, agentId, id, signal, readSession);
        if (signal.aborted || document.hidden || pending.current) return;
        if (
          !inScope(result, agentId) ||
          result.id !== id ||
          result.kind !== current.kind ||
          result.sessionKey !== current.sessionKey ||
          result.revision < current.revision
        )
          return onDenied();
        setItem(result);
        if (result.revision !== current.revision || result.state !== current.state)
          onChanged(result);
      } catch (error) {
        if (!signal.aborted && !invalidated(error)) setFailed(true);
      }
    }, 5000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [current, busy, changes, modelChange, failed, backendId, agentId, id, readSession]);

  const leave = async () =>
    !dirty ||
    (await confirm({
      title: t("chat.followUp.discardEdits"),
      confirmLabel: t("chat.followUp.leave"),
      focusCancel: true,
      confirmVariant: "dark",
    }));
  const verifiedAction = async (action: "copy" | "return") => {
    const signal = access.current;
    if (!current || !signal || pending.current) return;
    pending.current = true;
    try {
      if (action === "return" && !(await leave())) return;
      if (!alive.current || signal.aborted || document.hidden) return;
      setBusy(true);
      // Verify the destination and permission again just before leaving this scope or copying content.
      const { item: latest } = await getFollowUp(backendId, agentId, id, signal, readSession);
      if (!alive.current || signal.aborted || document.hidden) return;
      if (
        !inScope(latest, agentId) ||
        latest.id !== id ||
        latest.kind !== current.kind ||
        latest.sessionKey !== current.sessionKey
      )
        return onDenied();
      if (action === "return") {
        const session = latest.sessionKey;
        const messageId = latest.tracking?.assignment?.messageId;
        (onOpenSession ?? onClose)();
        navigate(
          `/chat?${new URLSearchParams({ backend: backendId, session })}`,
          messageId ? { state: { watchAssignment: { session, agentId, messageId } } } : undefined,
        );
        return;
      }
      if (
        latest.kind !== undefined ||
        !draft ||
        dirty ||
        latest.revision !== revision ||
        latest.state !== "awaiting_user" ||
        latest.draft?.digest !== draft.digest
      ) {
        setReload((value) => value + 1);
        toast.error(t("chat.followUp.conflict"));
        return;
      }
      try {
        await navigator.clipboard.writeText(latest.draft.body);
        toast.success(t("chat.followUp.copied"));
      } catch {
        toast.error(t("chat.followUp.copyFailed"));
      }
    } catch (error) {
      if (!alive.current || signal.aborted) return;
      if (invalidated(error)) return;
      setItem(null);
      setEdit(null);
      setFailed(true);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const submit = async (change: FollowUpChange) => {
    const target = current;
    if (
      !target ||
      pending.current ||
      !allows(change.action, true) ||
      (change.action === "watch_recheck" && !canRecheck)
    )
      return;
    pending.current = true;
    try {
      if (
        change.action === "watch_cancel" &&
        !(await confirm({
          title: t("chat.followUp.watch.confirm"),
          message: t("chat.followUp.cancelHint"),
          confirmLabel: t("chat.followUp.watch.end"),
          focusCancel: true,
          confirmVariant: "dark",
        }))
      )
        return;
      if (
        change.action === "cancel" &&
        !(await confirm({
          title: t(draft ? "chat.followUp.confirmDiscard" : "chat.followUp.confirmCancel"),
          message: t("chat.followUp.cancelHint"),
          confirmLabel: t(draft ? "chat.followUp.discard" : "chat.followUp.cancel"),
          focusCancel: true,
          confirmVariant: "dark",
        }))
      )
        return;
      if (!alive.current || document.hidden) return;
      setBusy(true);
      const key = JSON.stringify([target.revision, change]);
      if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
      const { item: result } = await changeFollowUp(
        backendId,
        agentId,
        id,
        target.revision,
        operation.current.id,
        change,
      );
      if (!alive.current) return;
      if (
        !inScope(result, agentId) ||
        result.id !== id ||
        result.sessionKey !== target.sessionKey ||
        result.kind !== target.kind
      )
        return onDenied();
      onChanged(result);
      if (change.action === "set_model") {
        setModelEdit(null);
        toast.success(t("chat.followUp.tracking.modelSaved"));
      } else if (change.action === "edit") {
        setEditing(false);
        setEdit(null);
        setApprovalIssue(null);
        toast.success(t("chat.followUp.saved"));
      } else onClose();
    } catch (error) {
      if (!alive.current) return;
      if (invalidated(error)) return;
      const conflict =
        error instanceof ApiError && (error.status === 409 || error.code === "REVISION_CONFLICT");
      toast.error(
        t(
          error instanceof ApiError && error.code === "WATCH_REVIEW_UNAVAILABLE"
            ? "chat.followUp.tracking.modelUnavailable"
            : conflict
              ? "chat.followUp.conflict"
              : "chat.followUp.changeFailed",
        ),
      );
      if (conflict) setReload((value) => value + 1);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const canChange = item && !elsewhere && !done(item) && item.state !== "executing" && !uncertain;
  const readOnly = item?.reason === "FOLLOW_UP_DISABLED";
  const canSchedule =
    !readOnly &&
    (item?.state === "waiting" || item?.state === "needs_attention" || item?.state === "paused");
  const bridge = followUpDesktop();
  const review =
    approval &&
    draft &&
    !readOnly &&
    !elsewhere &&
    item?.sendReview?.actionId &&
    item.sendReview.threadId &&
    item.sendReview.messageId &&
    Number.isSafeInteger(item.sendReview.expiresAt)
      ? item.sendReview
      : undefined;
  const staleReview = !!review && (review.expiresAt <= Date.now() || expired === review.actionId);
  useEffect(() => {
    if (!review) return;
    const timer = window.setTimeout(
      () => setExpired(review.actionId),
      Math.max(0, review.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [review]);
  const refreshPreview = () => {
    setApprovalIssue(null);
    setItem(null);
    setReload((value) => value + 1);
  };
  // Only a desktop click on the saved revision can request native confirmation.
  // A failed bridge call is never retransmitted. Only a receipt can prove delivery.
  const desktopAction = async (action: "confirm" | "reconcile") => {
    if (
      !item ||
      !allows(action, true) ||
      item.sessionKey !== currentSession ||
      !bridge ||
      pending.current ||
      nativePending.current ||
      document.hidden ||
      dirty ||
      editing
    )
      return;
    const input = {
      backend: backendId,
      agentId,
      sessionKey: currentSession,
      id,
      expectedRevision: revision,
      operationId: crypto.randomUUID(),
    };
    pending.current = true;
    nativePending.current = true;
    setBusy(true);
    try {
      let response:
        | Awaited<ReturnType<typeof bridge.confirm>>
        | Awaited<ReturnType<typeof bridge.reconcile>>;
      if (action === "confirm") {
        if (!draft || !review || approvalIssue || staleReview || Date.now() >= review.expiresAt)
          return;
        response = await bridge.confirm({
          ...input,
          actionId: review.actionId,
          draftVersion: draft.version,
          digest: draft.digest,
        });
      } else {
        if (!uncertain || !item.canReconcile) return;
        response = await bridge.reconcile(input);
      }
      if (!alive.current) return;
      if (!response.ok) {
        if (response.code === "USER_CANCELED") return;
        if (response.code === "WATCH_SOURCE_DENIED") {
          toast.error(t("chat.followUp.sourceChanged"));
          onDenied();
          return;
        }
        if (response.code === "APPROVAL_STALE") {
          setApprovalIssue(t("chat.followUp.expired"));
          return;
        }
        if (response.code === "WATCH_ALREADY_REPLIED") return alreadyReplied();
        throw new Error("Follow-up requires verification");
      }
      const result = response.item;
      if (
        !inScope(result, agentId) ||
        result.id !== id ||
        result.sessionKey !== currentSession ||
        result.revision < revision
      )
        return onDenied();
      if (result.state === "completed" && result.reason === "sent")
        toast.success(t("chat.followUp.sent"));
      else if (result.reason !== "SEND_UNCERTAIN") throw new Error("Missing follow-up receipt");
      onChanged(result);
      if (result.reason === "SEND_UNCERTAIN") refreshPreview();
      else onClose();
    } catch {
      if (!alive.current) return;
      setItem(null);
      setApprovalIssue(t("chat.followUp.verifyStatus"));
      setReload((value) => value + 1);
    } finally {
      nativePending.current = false;
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const waiting = item?.state === "waiting" && !uncertain && !draft;
  if (fromNotice) {
    const immersive = !!chat?.immersive;
    if (!item && !failed) return <CardLoading immersive={immersive} />;
    const cardBusy = busy || chat?.panelId === id;
    const canSend =
      approval && review && typeof bridge?.confirm === "function" && !staleReview && !approvalIssue;
    const kind = uncertain ? "mail_uncertain" : draft ? "mail_draft" : "mail_attention";
    const link = watchSourceHref(fromNotice.sources[0]?.href);
    const discard = canChange && (draft || item?.state === "needs_attention");
    const copyDraft = draft && canSend && chat?.panelId !== id;
    const more = !editing && (copyDraft || discard) && (
      <Menu.Root modal={false}>
        <Menu.Trigger
          className={cardStyles.more}
          disabled={cardBusy}
          aria-label={t("chat.followUp.card.more")}
        >
          <CardIcon name="more" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="chat-aside__menu-positioner" align="end" sideOffset={5}>
            <Menu.Popup className="chat-ctxmenu ui-floating-surface">
              {copyDraft && (
                <Menu.Item
                  className="chat-ctxmenu__item"
                  onClick={() => void verifiedAction("copy")}
                >
                  <CardIcon name="copy" />
                  {t("chat.followUp.copy")}
                </Menu.Item>
              )}
              {discard && (
                <Menu.Item
                  className="chat-ctxmenu__item is-danger"
                  onClick={() => void submit({ action: "cancel" })}
                >
                  <CardIcon name="trash" />
                  {t(draft ? "chat.followUp.discard" : "chat.followUp.cancel")}
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    );
    return (
      <CardShell
        inline
        immersive={immersive}
        kind={kind}
        title={t(`chat.followUp.card.${kind}`)}
        badge={
          <>
            {draft && (
              <span className={cardStyles.badge}>
                {t(
                  editing
                    ? "chat.followUp.card.editing"
                    : approval
                      ? "chat.followUp.card.pending"
                      : "chat.followUp.card.local",
                )}
              </span>
            )}
            {draft && more}
          </>
        }
      >
        {failed || !item ? (
          <p role="alert">
            {t("chat.followUp.unavailable")}{" "}
            <button type="button" onClick={refreshPreview}>
              {t("common.retry")}
            </button>
          </p>
        ) : draft ? (
          <>
            <dl className={cardStyles.envelope}>
              <dt>{t("chat.followUp.from")}</dt>
              <dd dir="ltr">{draft.from}</dd>
              <dt>{t("chat.followUp.recipient")}</dt>
              <dd dir="ltr">{draft.recipient}</dd>
              <dt>{t("chat.followUp.subject")}</dt>
              <dd dir="auto">{draft.subject}</dd>
            </dl>
            {editing ? (
              <>
                <textarea
                  // biome-ignore lint/a11y/noAutofocus: preserve baseline focus behavior
                  autoFocus
                  aria-label={t("chat.followUp.body")}
                  value={body}
                  rows={5}
                  disabled={cardBusy}
                  onChange={(event) => setEdit({ digest: draft.digest, body: event.target.value })}
                  onKeyDown={(event) => event.stopPropagation()}
                  aria-invalid={!!invalid}
                />
                {invalid && <p role="alert">{t("chat.followUp.invalidDraft")}</p>}
              </>
            ) : (
              <div className={cardStyles.body} data-draft-body="" dir="auto">
                {body}
              </div>
            )}
            {!editing && approval && !canSend && (
              <p role="status">
                {approvalIssue ||
                  t(staleReview ? "chat.followUp.expired" : "chat.followUp.unavailableSend")}{" "}
                {!readOnly && bridge && (
                  <button type="button" disabled={cardBusy} onClick={refreshPreview}>
                    {t("chat.followUp.refreshPreview")}
                  </button>
                )}
              </p>
            )}
            <footer className={cardStyles.actions}>
              {editing ? (
                <>
                  <span className={cardStyles.spacer} />
                  <button
                    type="button"
                    disabled={cardBusy}
                    onClick={() => {
                      setEdit(null);
                      setEditing(false);
                    }}
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    className={cardStyles.primary}
                    disabled={cardBusy || !dirty || !!invalid}
                    onClick={() => void submit({ action: "edit", body })}
                  >
                    {t("chat.followUp.saveDraft")}
                  </button>
                </>
              ) : (
                <>
                  {link && (
                    <a
                      className={cardStyles.original}
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("chat.followUp.card.openOriginal")}
                      <CardIcon name="link" />
                    </a>
                  )}
                  <span className={cardStyles.spacer} />
                  {canChange && !readOnly && (
                    <button
                      type="button"
                      disabled={cardBusy}
                      data-draft-edit=""
                      onClick={() => setEditing(true)}
                    >
                      <CardIcon name="edit" />
                      {t("chat.followUp.card.edit")}
                    </button>
                  )}
                  {canSend && chat?.panelId !== id ? (
                    <button
                      type="button"
                      className={cardStyles.primary}
                      disabled={busy}
                      data-follow-up-confirm=""
                      data-follow-up-scope={JSON.stringify([
                        backendId,
                        currentSession,
                        id,
                        revision,
                        "confirm",
                      ])}
                      onClick={(event) => {
                        if (event.isTrusted) void desktopAction("confirm");
                      }}
                    >
                      <CardIcon name="send" />
                      {t("chat.followUp.card.send")}
                    </button>
                  ) : (
                    !canSend && (
                      <button
                        type="button"
                        disabled={cardBusy}
                        className={cardStyles.primary}
                        onClick={() => void verifiedAction("copy")}
                      >
                        {t("chat.followUp.copy")}
                      </button>
                    )
                  )}
                </>
              )}
            </footer>
          </>
        ) : (
          <>
            <footer className={cardStyles.issue}>
              {link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cardStyles.origin}
                  title={t("chat.followUp.card.openOriginal") + " · " + item.name}
                >
                  <CardIcon name="mail" />
                  <span className={cardStyles.name}>{item.name}</span>
                  <CardIcon name="open" />
                </a>
              ) : (
                <span className={cardStyles.origin} title={item.name}>
                  <CardIcon name="mail" />
                  <span className={cardStyles.name}>{item.name}</span>
                </span>
              )}
              {uncertain &&
                !elsewhere &&
                item.canReconcile &&
                typeof bridge?.reconcile === "function" &&
                chat?.panelId !== id && (
                  <button
                    type="button"
                    disabled={busy}
                    className={cardStyles.primary}
                    data-follow-up-reconcile=""
                    data-follow-up-scope={JSON.stringify([
                      backendId,
                      currentSession,
                      id,
                      revision,
                      "reconcile",
                    ])}
                    onClick={(event) => {
                      if (event.isTrusted) void desktopAction("reconcile");
                    }}
                  >
                    {t("chat.followUp.reconcile")}
                  </button>
                )}
              {!uncertain && canChange && item.state === "needs_attention" && !readOnly && (
                <button
                  type="button"
                  disabled={cardBusy}
                  onClick={() => void submit({ action: "retry" })}
                >
                  {t("chat.followUp.retry")}
                </button>
              )}
              {more}
            </footer>
            <p role="status">{approvalIssue || next(item)}</p>
          </>
        )}
      </CardShell>
    );
  }
  const progress =
    item &&
    !readOnly &&
    !elsewhere &&
    !uncertain &&
    item.reason !== "WATCH_SOURCE_DENIED" &&
    (waiting || item.state === "paused" || item.state === "needs_attention" || draft)
      ? item.progress
      : undefined;
  const deferred = waiting && item.reason === "deferred";
  const canAdjustCheck =
    allows("defer", !!progress) &&
    waiting &&
    canChange &&
    (item.reason === null || deferred) &&
    item.deadlineAt > Date.now();
  const checkDate = date?.action === "defer";
  const selectedTime = date ? Date.parse(date.value) : NaN;
  const validTime = () =>
    selectedTime > Date.now() &&
    localInput(selectedTime) === date?.value &&
    (!checkDate || (canAdjustCheck && selectedTime < item.deadlineAt));
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const progressSection = progress && !date && (
    <ModalSection title={waiting ? t("chat.followUp.progress") : undefined}>
      <dl className={`${styles.samples} ${styles.progress}`}>
        {(["checks", "analyses", "drafts", "notices"] as const).map((key) => (
          <div key={key}>
            <dt>{t(`chat.followUp.steps.${key}`)}</dt>
            <dd>{progress[key]}</dd>
          </div>
        ))}
      </dl>
      {progress.lastNoticeAt != null && (
        <DetailRow label={t("chat.followUp.lastNotice")}>
          {time(progress.lastNoticeAt, true)}
        </DetailRow>
      )}
      <DetailRow label={t("chat.followUp.modelToday")}>
        {t("chat.followUp.modelQuota", {
          used: progress.modelCallsToday,
          limit: progress.modelLimit,
        })}
      </DetailRow>
    </ModalSection>
  );
  const formatDeadline = (at: number) => time(at, true);
  const tracking = current?.tracking;
  const trackingKey = "chat.followUp.tracking.";
  const executionKey = "chat.followUp.execution.";
  const assignment = tracking?.assignment;
  const lastRun = tracking?.lastRun;
  const savedModel = tracking?.modelSelection ?? null;
  const modelField = !date &&
    !changes &&
    !elsewhere &&
    allows("set_model") &&
    tracking?.modelBindingIds && (
      <div className={styles.modelField} data-follow-up-model="">
        <CronTaskModelField
          backendId={backendId}
          agentId={agentId}
          kind="native"
          allowedBindingIds={tracking.modelBindingIds}
          popupBoundary="viewport"
          value={modelChange ? modelChange.choice : savedModel}
          disabled={busy || !!dirty}
          onChange={(choice) => {
            if (choice && !("bindingId" in choice)) return;
            const unchanged =
              choice?.bindingId === savedModel?.bindingId &&
              choice?.model === savedModel?.model &&
              choice?.modelProviderRef === savedModel?.modelProviderRef;
            setModelEdit(unchanged ? null : { revision, choice });
          }}
        />
        {modelChange && <div className={styles.hint}>{t(trackingKey + "modelHint")}</div>}
      </div>
    );
  const usage = tracking?.usage;
  const timing = usage?.timing;
  const formatUsageTime = (ms: number | null) => {
    if (ms === null) return t(trackingKey + "notRecorded");
    if (ms > 0 && ms < 1000)
      return new Intl.NumberFormat(i18n.language, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "narrow",
      }).format(ms);
    return formatTurnElapsed(ms);
  };
  const condition = tracking?.condition;
  const conditionLabel =
    condition && t(trackingKey + "conditionOp." + condition.op, { defaultValue: "" });
  const heartbeatThreshold =
    watch?.sourceKind === "heartbeat_file" && condition?.op === "stale_for"
      ? condition.durationMs
      : undefined;
  const heartbeatDuration =
    heartbeatThreshold == null
      ? null
      : (() => {
          const seconds = heartbeatThreshold / 1000;
          const [value, unit]: [number, string] =
            seconds % 3600 === 0
              ? [seconds / 3600, "hour"]
              : seconds % 60 === 0
                ? [seconds / 60, "minute"]
                : [seconds, "second"];
          return new Intl.NumberFormat(i18n.language, {
            style: "unit",
            unit,
            unitDisplay: "short",
          }).format(value);
        })();
  const activityScope =
    githubActivity && (condition?.op === "no_commits" || condition?.op === "no_releases")
      ? condition
      : null;
  const activityHint = () => {
    if (!githubActivity || githubActivity.state === "completed") return null;
    if (canRecheck || githubActivity.reason === "activity_recheck_requested")
      return t(activityKey + "recheckWindow");
    if (
      githubActivity.state === "waiting" &&
      githubActivity.nextCheckAt != null &&
      githubActivity.nextCheckAt !== githubActivity.deadlineAt
    ) {
      return t(
        activityKey +
          (githubActivity.reason === "WATCH_RATE_LIMITED" ? "rateLimited" : "unavailable"),
      );
    }
    return t(activityKey + "once");
  };
  const watchToggle = allows("watch_resume", sourceTask?.state === "paused")
    ? "watch_resume"
    : "watch_pause";
  const retryEventId =
    allows("watch_retry") && lastRun?.state !== "uncertain" ? sourceTask?.retryEventId : undefined;
  const taskAction = allows("resume", current?.state === "paused")
    ? "resume"
    : allows("pause", current?.state === "waiting")
      ? "pause"
      : "retry";
  const taskActionLabel = taskAction === "retry" ? "common.retry" : `chat.followUp.${taskAction}`;
  const headerItem = failed ? null : current;
  const showActivityResult =
    githubActivity &&
    (githubActivity.state === "needs_attention" || githubActivity.reason === "activity_found");
  const activityNote = activityHint();
  const nextStep = () => {
    if (!headerItem || changes) return null;
    if (elsewhere) return t("chat.followUp.originalOnly");
    if (deferred) return t("chat.followUp.deferred");
    if (dailyReport) {
      if (dailyReport.reason === "coverage_gap") return t(dailyKey + "insufficient");
      if (dailyReport.state !== "waiting") return null;
      if (dailyReport.reason === "file_present") return t(dailyKey + "found");
      if (!dailyReport.reason || dailyReport.reason === "waiting_for_deadline")
        return t(dailyKey + "waiting");
    }
    if (githubActivity && !showActivityResult) return activityNote;
    if (watch?.state === "paused" && (!watch.reason || watch.reason === "paused")) {
      return watch.canResume
        ? t(`chat.followUp.watch.source.${watch.sourceKind}`)
        : t("chat.followUp.watch.needs_attention");
    }
    return next(headerItem);
  };
  const lastCheck =
    current && current.kind !== undefined
      ? current.lastVerifiedAt == null
        ? t("chat.followUp.notVerified")
        : time(current.lastVerifiedAt, true)
      : null;
  const subtitle = nextStep();
  return (
    <Modal
      open
      onClose={() => {
        if (!dirty) return onClose();
        void leave().then((ok) => {
          if (ok && alive.current) onClose();
        });
      }}
      width={lastRun && retryEventId ? 700 : 620}
      dismissible={!busy}
      title={
        headerItem ? (
          <span className={styles.identity}>
            <span className={styles.sourceIcon}>
              <SourceIcon kind={taskIcon(headerItem)} />
            </span>
            <span className={styles.srOnly}>{t("chat.followUp.detail")} </span>
            <bdi>{headerItem.name}</bdi>
            <span
              className={styles.badge}
              data-tone={detailTone(headerItem)}
              data-task-state={headerItem.state}
            >
              {uncertain
                ? t("chat.followUp.resultPending")
                : sequence?.state === "waiting"
                  ? t(trackingKey + "active")
                  : status(headerItem)}
            </span>
          </span>
        ) : (
          t("chat.followUp.detail")
        )
      }
      subtitle={subtitle && <span className={styles.nextStep}>{subtitle}</span>}
      className={styles.detailPanel}
      bodyClassName={styles.detailFields}
      footer={
        !headerItem ? null : modelChange ? (
          <>
            <button
              type="button"
              className="btn-secondary btn-md"
              disabled={busy}
              onClick={() => setModelEdit(null)}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn-dark btn-md"
              disabled={busy}
              onClick={() =>
                void submit({ action: "set_model", modelSelection: modelChange.choice })
              }
            >
              {t("common.save")}
            </button>
          </>
        ) : sourceTask ? (
          changes ? (
            <>
              <button
                type="button"
                className="btn-secondary btn-md"
                disabled={busy}
                onClick={() => setWatchEdit(null)}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn-dark btn-md"
                disabled={
                  busy ||
                  !changes.name.trim() ||
                  new TextEncoder().encode(changes.name.trim()).length > 160 ||
                  badPrice ||
                  (intervalMs !== null && !(intervalMs >= 60000 && intervalMs <= 604800000))
                }
                onClick={() =>
                  void submit({
                    action: "watch_edit",
                    name: changes.name.trim(),
                    intervalMs,
                    ...(targetAmount !== null &&
                      targetAmount !== price?.amount && { targetAmount }),
                  })
                }
              >
                {t("common.save")}
              </button>
            </>
          ) : (
            <>
              {allows("watch_cancel", !!watch && !done(watch)) && (
                <button
                  type="button"
                  className="btn-secondary btn-md foot-left"
                  disabled={busy}
                  onClick={() => void submit({ action: "watch_cancel" })}
                >
                  <CardIcon name="stop" />
                  {t("chat.followUp.watch.end")}
                </button>
              )}
              {allows("watch_edit", !!watch && !done(watch)) && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() =>
                    setWatchEdit({
                      revision,
                      name: sourceTask.name,
                      minutes: String((cadence ?? 0) / 60000),
                      price: initialPrice,
                    })
                  }
                >
                  <CardIcon name="edit" />
                  {t("chat.followUp.watch.edit")}
                </button>
              )}
              {allows(
                watchToggle,
                !!watch &&
                  ((watch.state === "paused" && watch.canResume) || watch.state === "waiting"),
              ) && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() => void submit({ action: watchToggle })}
                >
                  <CardIcon name={watchToggle === "watch_resume" ? "resume" : "pause"} />
                  {t(
                    watchToggle === "watch_resume"
                      ? dailyCoverageGap
                        ? dailyKey + "resume"
                        : "chat.followUp.resume"
                      : "chat.followUp.pause",
                  )}
                </button>
              )}
              {(onOpenSession || assignment?.messageId) && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() => void verifiedAction("return")}
                >
                  {t(assignment?.messageId ? executionKey + "original" : "chat.followUp.return")}
                </button>
              )}
              {canRecheck && (
                <button
                  type="button"
                  className={retryEventId ? "btn-secondary btn-md" : "btn-dark btn-md"}
                  disabled={busy}
                  onClick={() => void submit({ action: "watch_recheck" })}
                >
                  {t(activityKey + "recheck")}
                </button>
              )}
              {retryEventId && (
                <button
                  type="button"
                  className="btn-dark btn-md"
                  disabled={busy}
                  onClick={() => void submit({ action: "watch_retry", eventId: retryEventId })}
                >
                  {t(lastRun?.state === "partial" ? executionKey + "retry" : "common.retry")}
                </button>
              )}
            </>
          )
        ) : sequence ? (
          <>
            {allows("cancel", !done(sequence)) && (
              <button
                type="button"
                className="btn-secondary btn-md foot-left"
                disabled={busy}
                onClick={() => void submit({ action: "cancel" })}
              >
                {t("chat.followUp.cancel")}
              </button>
            )}
            {allows(taskAction, !done(sequence) && sequence.reason !== "FOLLOW_UP_DISABLED") && (
              <button
                type="button"
                className="btn-secondary btn-md"
                disabled={busy}
                onClick={() => void submit({ action: taskAction })}
              >
                {t(taskActionLabel)}
              </button>
            )}
            {onOpenSession && (
              <button
                type="button"
                className="btn-secondary btn-md"
                disabled={busy}
                onClick={() => void verifiedAction("return")}
              >
                {t("chat.followUp.return")}
              </button>
            )}
          </>
        ) : (
          item &&
          (date !== null ? (
            <>
              <button
                type="button"
                className="btn-secondary btn-md"
                disabled={busy}
                onClick={() => setDate(null)}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn-dark btn-md"
                disabled={busy || !validTime()}
                onClick={() => {
                  if (validTime())
                    void submit(
                      checkDate
                        ? { action: "defer", checkAt: selectedTime, timeZone: localZone }
                        : { action: "reschedule", deadlineAt: selectedTime, timeZone: localZone },
                    );
                  else setDate({ ...date });
                }}
              >
                {t(checkDate ? "chat.followUp.saveCheck" : "common.save")}
              </button>
            </>
          ) : (
            <>
              {canChange && allows("cancel", true) && (
                <button
                  type="button"
                  className="btn-secondary btn-md foot-left"
                  disabled={busy}
                  onClick={() => void submit({ action: "cancel" })}
                >
                  {t(draft ? "chat.followUp.discard" : "chat.followUp.cancel")}
                </button>
              )}
              {draft && !dirty && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() => void verifiedAction("copy")}
                >
                  {t("chat.followUp.copy")}
                </button>
              )}
              {canChange && canSchedule && allows("reschedule", true) && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() =>
                    setDate({ action: "reschedule", value: localInput(item.deadlineAt) })
                  }
                >
                  {t("chat.followUp.reschedule")}
                </button>
              )}
              {canChange &&
                (["retry", "pause", "resume"] as const)
                  .filter((action) => allows(action, canSchedule && taskAction === action))
                  .map((action) => (
                    <button
                      key={action}
                      type="button"
                      className="btn-secondary btn-md"
                      disabled={busy || !!dirty}
                      onClick={() => void submit({ action })}
                    >
                      {t(action === "retry" ? "common.retry" : `chat.followUp.${action}`)}
                    </button>
                  ))}
              {onOpenSession && ((!approval && !uncertain) || elsewhere) && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  disabled={busy}
                  onClick={() => void verifiedAction("return")}
                >
                  {t("chat.followUp.return")}
                </button>
              )}
              {dirty && (
                <button
                  type="button"
                  className="btn-dark btn-md"
                  disabled={busy || invalid || !allows("edit", true)}
                  onClick={() => void submit({ action: "edit", body })}
                >
                  {t("chat.followUp.saveDraft")}
                </button>
              )}
              {allows("confirm", true) &&
                approval &&
                review &&
                typeof bridge?.confirm === "function" &&
                !dirty &&
                !staleReview &&
                !approvalIssue && (
                  <button
                    type="button"
                    className="btn-dark btn-md"
                    disabled={busy}
                    data-follow-up-confirm=""
                    data-follow-up-scope={JSON.stringify([
                      backendId,
                      currentSession,
                      id,
                      revision,
                      "confirm",
                    ])}
                    onClick={(event) => {
                      if (event.isTrusted) void desktopAction("confirm");
                    }}
                  >
                    {t("chat.followUp.confirmSend")}
                  </button>
                )}
              {allows("reconcile", true) &&
                uncertain &&
                !elsewhere &&
                item.canReconcile &&
                typeof bridge?.reconcile === "function" && (
                  <button
                    type="button"
                    className="btn-dark btn-md"
                    disabled={busy}
                    data-follow-up-reconcile=""
                    data-follow-up-scope={JSON.stringify([
                      backendId,
                      currentSession,
                      id,
                      revision,
                      "reconcile",
                    ])}
                    onClick={(event) => {
                      if (event.isTrusted) void desktopAction("reconcile");
                    }}
                  >
                    {t("chat.followUp.reconcile")}
                  </button>
                )}
            </>
          ))
        )
      }
    >
      {failed ? (
        <div role="alert" className={styles.feedback}>
          {t("chat.followUp.unavailable")}{" "}
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setReload((value) => value + 1)}
          >
            {t("common.retry")}
          </button>
        </div>
      ) : changes ? (
        <>
          <Field label={t("chat.followUp.watch.name")}>
            <TextInput
              value={changes.name}
              disabled={busy}
              onChange={(event) => setWatchEdit({ ...changes, name: event.target.value })}
            />
          </Field>
          {price && (
            <Field
              label={t(trackingKey + "targetPrice", { currency: price.currency })}
              error={badPrice ? t(trackingKey + "invalidPrice") : undefined}
            >
              <TextInput
                value={changes.price}
                inputMode="decimal"
                disabled={busy}
                onChange={(event) => setWatchEdit({ ...changes, price: event.target.value })}
              />
            </Field>
          )}
          {cadence !== null && (
            <Field label={t("chat.followUp.watch.minutes")}>
              <TextInput
                type="number"
                min={1}
                max={10080}
                step="any"
                value={changes.minutes}
                disabled={busy}
                onChange={(event) => setWatchEdit({ ...changes, minutes: event.target.value })}
              />
            </Field>
          )}
          <div className={styles.hint}>
            {t(price ? trackingKey + "priceChangeHint" : "chat.followUp.watch.changeHint")}
          </div>
        </>
      ) : (
        !current && (
          <div role="status" className={styles.feedback}>
            {t("common.loading")}
          </div>
        )
      )}
      {current && !failed && !changes && (
        <>
          {!date && lastRun && <ExecutionDetails run={lastRun} />}
          {!date && (assignment?.text || tracking?.instruction) && (
            <DetailRow label={t(trackingKey + "instruction")}>
              <bdi className={styles.instruction}>{assignment?.text || tracking?.instruction}</bdi>
            </DetailRow>
          )}
          {!date && !!assignment?.updates?.length && (
            <DetailRow label={t(executionKey + "updates")}>
              {assignment.updates.map((text, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <bdi className={styles.result} key={index}>
                  {text}
                </bdi>
              ))}
            </DetailRow>
          )}
          {watch ? (
            <>
              {!dailyReport && watch.deadlineAt != null && activityScope?.fromAt == null && (
                <DetailRow
                  label={t(githubActivity ? activityKey + "deadline" : "chat.followUp.deadline")}
                >
                  {time(watch.deadlineAt, true, condition?.timeZone)}
                </DetailRow>
              )}
              {showActivityResult && activityNote && (
                <div className={styles.hint}>{activityNote}</div>
              )}
            </>
          ) : sequence ? (
            <>
              <DetailRow label={t("chat.followUp.deadline")}>
                {time(sequence.deadlineAt, true)}
              </DetailRow>
              {modelField}
              <ModalSection
                title={t("chat.followUp.sequence.progress", {
                  done: sequence.stepsDone,
                  total: sequence.stepsTotal,
                })}
              >
                <ol className={styles.sequence}>
                  {sequence.sequence.steps.map((step, index) => {
                    const active = index === sequence.stepsDone && sequence.state === "waiting";
                    const complete = step.completedAt !== null;
                    return (
                      <li
                        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                        key={index}
                        aria-current={active ? "step" : undefined}
                        data-complete={complete || undefined}
                      >
                        <span aria-hidden="true">{complete ? "✓" : index + 1}</span>
                        <div>
                          <div>
                            {step.kind === "event" ? (
                              <bdi>{step.name}</bdi>
                            ) : (
                              t("chat.followUp.sequence.time", { time: time(step.at, true) })
                            )}
                          </div>
                          <div className={styles.hint}>
                            {step.completedAt !== null
                              ? t("chat.followUp.sequence.completedAt", {
                                  time: time(step.completedAt),
                                })
                              : active
                                ? t("chat.followUp.sequence.current")
                                : t("chat.followUp.sequence.pending")}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <div className={styles.hint}>
                  {t("chat.followUp.sequence.wakes", {
                    used: sequence.sequence.wakes,
                    limit: sequence.sequence.maxWakes,
                  })}
                </div>
                <div className={styles.hint}>{t("chat.followUp.sequence.replan")}</div>
              </ModalSection>
            </>
          ) : current.kind === "product_offer" ? (
            <ChatOfferDetail item={current} formatDeadline={formatDeadline} />
          ) : current.kind === "github_pr" || current.kind === "workspace_file" ? (
            <ChatInvestigationDetail item={current} formatDeadline={formatDeadline} />
          ) : (
            item && (
              <>
                <DetailRow label={t("chat.followUp.deadline")}>
                  {time(item.deadlineAt, true)}
                </DetailRow>
                {!approval && (
                  <>
                    <DetailRow label={t("chat.followUp.lastCheck")}>
                      {item.lastVerifiedAt == null
                        ? t("chat.followUp.notVerified")
                        : time(item.lastVerifiedAt, true)}
                    </DetailRow>
                    <DetailRow label={t("chat.followUp.onReply")}>
                      {t(`chat.followUp.reply.${item.onReply}`)}
                    </DetailRow>
                    <DetailRow label={t("chat.followUp.ifNoReply")}>
                      {t(`chat.followUp.noReply.${item.ifNoReply}`)}
                    </DetailRow>
                  </>
                )}
                {modelField}
                {waiting && !readOnly && (item.nextCheckAt != null || canAdjustCheck) && !date && (
                  <DetailRow label={t("chat.followUp.nextCheck")}>
                    <span className={styles.checkTime}>
                      {item.nextCheckAt == null
                        ? t("chat.followUp.noCheckTime")
                        : time(item.nextCheckAt, true)}
                      {canAdjustCheck && !modelChange && (
                        <>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => {
                              const suggested =
                                deferred && item.nextCheckAt != null
                                  ? item.nextCheckAt
                                  : Date.now() + 3600000;
                              setDate({
                                action: "defer",
                                value: localInput(Math.min(suggested, item.deadlineAt - 1)),
                              });
                            }}
                          >
                            {t(deferred ? "chat.followUp.moveCheck" : "chat.followUp.defer")}
                          </button>
                          {deferred && allows("check_now", true) && (
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              disabled={busy}
                              onClick={() => void submit({ action: "check_now" })}
                            >
                              {t("chat.followUp.checkNow")}
                            </button>
                          )}
                        </>
                      )}
                    </span>
                  </DetailRow>
                )}
                {!elsewhere && (staleReview || approvalIssue) && (
                  <div role="alert" className={styles.reviewHint}>
                    {approvalIssue ?? t("chat.followUp.expired")}
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={refreshPreview}
                    >
                      {t("chat.followUp.refreshPreview")}
                    </button>
                  </div>
                )}
                {draft && (
                  <ModalSection title={t("chat.followUp.draft", { version: draft.version })}>
                    <DetailRow label={t("chat.followUp.from")}>{draft.from}</DetailRow>
                    <DetailRow label={t("chat.followUp.recipient")}>{draft.recipient}</DetailRow>
                    <DetailRow label={t("chat.followUp.subject")}>{draft.subject}</DetailRow>
                    {review && (
                      <>
                        <DetailRow label={t("chat.followUp.thread")}>{review.threadId}</DetailRow>
                        <DetailRow label={t("chat.followUp.message")}>{review.messageId}</DetailRow>
                      </>
                    )}
                    <Field
                      label={t("chat.followUp.body")}
                      hint={
                        approval
                          ? !review || typeof bridge?.confirm !== "function"
                            ? t("chat.followUp.unavailableSend")
                            : t("chat.followUp.reviewUntil", { time: time(review.expiresAt, true) })
                          : t("chat.followUp.noSend")
                      }
                      error={invalid ? t("chat.followUp.invalidDraft") : undefined}
                    >
                      <TextArea
                        value={body}
                        readOnly={readOnly || !!modelChange || !allows("edit", true)}
                        disabled={busy}
                        rows={5}
                        onChange={(event) =>
                          setEdit({ digest: draft.digest, body: event.target.value })
                        }
                      />
                    </Field>
                  </ModalSection>
                )}
                {waiting
                  ? progressSection
                  : progressSection && (
                      <details
                        className={styles.progressFold}
                        onToggle={(event) => {
                          if (event.currentTarget.open)
                            event.currentTarget.scrollIntoView({ block: "nearest" });
                        }}
                      >
                        <summary>
                          <CardIcon name="history" />
                          {t("chat.followUp.progress")}
                          <CardIcon name="chevron" />
                        </summary>
                        {progressSection}
                      </details>
                    )}
                {date && (
                  <Field
                    label={t(checkDate ? "chat.followUp.newCheck" : "chat.followUp.newDeadline", {
                      zone: localZone,
                    })}
                    error={
                      !validTime()
                        ? t(checkDate ? "chat.followUp.checkRange" : "chat.followUp.future")
                        : undefined
                    }
                    hint={
                      checkDate
                        ? t("chat.followUp.checkHint")
                        : validTime()
                          ? time(selectedTime, true)
                          : undefined
                    }
                  >
                    <TextInput
                      type="datetime-local"
                      value={date.value}
                      disabled={busy}
                      onChange={(event) => setDate({ ...date, value: event.target.value })}
                    />
                  </Field>
                )}
              </>
            )
          )}
        </>
      )}
      {current && !failed && !changes && !date && (
        <>
          {watch?.sourceKind === "public_html" && tracking?.additionalPage && (
            <DetailRow label={t(trackingKey + "field.additionalPage")}>
              <span data-tracking-additional-page="">
                <bdi dir="ltr" className={styles.instruction}>
                  {tracking.additionalPage.url}
                </bdi>
                <span className={styles.sourceHint}>{t(trackingKey + "additionalPageHint")}</span>
                {current.state === "waiting" &&
                  (current.reason === "additional_page_unavailable" ||
                    current.reason === "primary_page_unavailable") && (
                    <span className={styles.sourceHint}>
                      {t(trackingKey + "pageIssue." + current.reason)}
                    </span>
                  )}
              </span>
            </DetailRow>
          )}
          {(watch?.sourceKind === "heartbeat_file" || watch?.sourceKind === "directory") &&
            tracking?.diagnosticLog && (
              <>
                <DetailRow label={t(trackingKey + "field.diagnosticLog")}>
                  <bdi className={styles.instruction}>{tracking.diagnosticLog.path}</bdi>
                  <span className={styles.sourceHint}>{t(trackingKey + "diagnosticLogHint")}</span>
                </DetailRow>
              </>
            )}
          {activityScope && (
            <>
              <DetailRow
                label={t(
                  activityKey + (activityScope.op === "no_commits" ? "branch" : "repository"),
                )}
              >
                <bdi>{activityScope.value}</bdi>
              </DetailRow>
              {activityScope.fromAt != null && githubActivity?.deadlineAt != null && (
                <DetailRow label={t(activityKey + "range")}>
                  <bdi>
                    {time(activityScope.fromAt, true, activityScope.timeZone)} –{" "}
                    {time(githubActivity.deadlineAt, true, activityScope.timeZone)}
                  </bdi>
                </DetailRow>
              )}
              <DetailRow label={t(trackingKey + "condition")}>
                {t(activityKey + activityScope.op)}
              </DetailRow>
            </>
          )}
          {dailyReport && condition && (
            <>
              <DetailRow label={t(trackingKey + "condition")}>
                {t(dailyKey + "condition")}
              </DetailRow>
              {condition.localTime && condition.timeZone && (
                <DetailRow label={t(dailyKey + "schedule")}>
                  <bdi>
                    {condition.localTime} · {condition.timeZone}
                  </bdi>
                </DetailRow>
              )}
              <DetailRow label={t(dailyKey + "file")}>
                {typeof condition.value === "string" ? (
                  <bdi>{condition.value}</bdi>
                ) : (
                  t(dailyKey + "configuredFile")
                )}
              </DetailRow>
              <DetailRow label={t(dailyKey + "scope")}>
                {t(
                  dailyKey +
                    (typeof condition.value !== "string"
                      ? "scopeHint"
                      : condition.value.includes("{date}")
                        ? "datedFileHint"
                        : "fixedFileHint"),
                )}
              </DetailRow>
              {condition.fromAt != null && (
                <DetailRow label={t(dailyKey + "start")}>
                  {time(condition.fromAt, true, condition.timeZone)}
                </DetailRow>
              )}
              {dailyReport.deadlineAt != null && (
                <DetailRow label={t(dailyKey + "deadline")}>
                  {time(dailyReport.deadlineAt, true, condition.timeZone)}
                </DetailRow>
              )}
              {dailyCoverageGap && canResumeDaily && (
                <div className={styles.hint}>{t(dailyKey + "resumeHint")}</div>
              )}
            </>
          )}
          {heartbeatDuration && (
            <DetailRow label={t(trackingKey + "heartbeatThreshold")}>
              {t(trackingKey + "heartbeatStaleFor", { duration: heartbeatDuration })}
            </DetailRow>
          )}
          {conditionLabel &&
            !heartbeatDuration &&
            !githubActivity &&
            !dailyReport &&
            current.kind !== "product_offer" && (
              <DetailRow label={t(trackingKey + "condition")}>
                <span>{conditionLabel}</span>
                {condition?.value !== undefined && (
                  <>
                    {" · "}
                    <bdi>
                      {price
                        ? formatMoney(i18n.language, price.currency)(price.amount)
                        : [condition.value, condition.unit]
                            .filter((value) => value !== undefined)
                            .join(" ")}
                    </bdi>
                  </>
                )}
                {condition?.confirmation != null && condition.confirmation > 1 && (
                  <span className={styles.hint}>
                    {" · "}
                    {t(trackingKey + "confirmations", { count: condition.confirmation })}
                  </span>
                )}
              </DetailRow>
            )}
          {tracking?.dailyDigest && (
            <DetailRow label={t(trackingKey + "field.dailyDigest")}>
              <bdi>
                {tracking.dailyDigest.at} · {tracking.dailyDigest.timeZone}
              </bdi>
            </DetailRow>
          )}
          {cadence != null && (
            <DetailRow label={t("chat.followUp.watch.frequency")}>
              {t("chat.followUp.watch.every", { minutes: Number((cadence / 60000).toFixed(2)) })}
            </DetailRow>
          )}
          {watch && !dailyReport && !githubActivity && (
            <DetailRow
              label={t(
                tracking?.action === "agent_run"
                  ? trackingKey + "field.action"
                  : "chat.followUp.watch.notification",
              )}
            >
              {t(
                (tracking?.action === "agent_run" ? executionKey : "chat.followUp.watch.") +
                  (watch.stopAfterDelivery ? "once" : "repeat"),
              )}
            </DetailRow>
          )}
          {current.kind !== undefined &&
            current.nextCheckAt != null &&
            (githubActivity || groupOf(summarize(current)) === "active") && (
              <DetailRow
                label={t(
                  githubActivity
                    ? activityKey + "nextCheck"
                    : dailyReport
                      ? dailyKey + "nextCheck"
                      : "chat.followUp.nextCheck",
                )}
              >
                {time(current.nextCheckAt, true, dailyReport ? condition?.timeZone : undefined)}
              </DetailRow>
            )}
          {tracking?.access && (
            <DetailRow label={t(trackingKey + "accessLabel")}>
              <span className={styles.access} data-access={tracking.access}>
                {tracking.access === "bound" && <CardIcon name="sent" />}
                {t(trackingKey + "access." + tracking.access)}
              </span>
            </DetailRow>
          )}
          {sourceTask && modelField}
          {lastCheck && !usage && (
            <DetailRow label={t("chat.followUp.lastCheck")}>{lastCheck}</DetailRow>
          )}
          {usage && (
            <section className={styles.usage}>
              <div className={styles.usageHeader}>
                <h4>{t(trackingKey + "usage")}</h4>
                {lastCheck && (
                  <span>
                    {t("chat.followUp.lastCheck")} · {lastCheck}
                  </span>
                )}
              </div>
              <dl className={`${styles.samples} ${timing ? styles.progress : styles.counts}`}>
                <div>
                  <dt>{t(trackingKey + "checks")}</dt>
                  <dd>{usage.checks}</dd>
                </div>
                <div>
                  <dt>{t(trackingKey + "modelCalls")}</dt>
                  <dd>{usage.modelCalls}</dd>
                </div>
                {timing &&
                  (["onlineMs", "recoveryMs", "userWaitMs"] as const).map((key) => (
                    <div key={key}>
                      <dt>{t(trackingKey + "timing." + key)}</dt>
                      <dd>{formatUsageTime(timing[key])}</dd>
                    </div>
                  ))}
              </dl>
            </section>
          )}
          {!!tracking?.timeline?.length && (
            <details
              className={styles.progressFold}
              open={tracking.group === "history" || undefined}
              onToggle={(event) => {
                if (event.currentTarget.open && tracking.group !== "history")
                  event.currentTarget.scrollIntoView({ block: "nearest" });
              }}
            >
              <summary>
                <CardIcon name="history" />
                {t(trackingKey + "timeline")}
                <CardIcon name="chevron" />
              </summary>
              <ol className={styles.timeline}>
                {tracking.timeline.map(({ at, kind, summary, scheduleChange }, index) => {
                  const fields =
                    summary
                      ?.split(",")
                      .map((key) => t(trackingKey + "field." + key, { defaultValue: "" }))
                      .filter(Boolean) ?? [];
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                    <li key={`${at}:${kind}:${index}`} data-event={kind}>
                      <div>
                        <strong>
                          {t(trackingKey + "event." + kind, {
                            defaultValue: t(trackingKey + "event.other"),
                          })}
                        </strong>
                        <time dateTime={new Date(at).toISOString()}>{time(at, true)}</time>
                      </div>
                      {!!fields.length && <bdi>{fields.join(" · ")}</bdi>}
                      {scheduleChange && (
                        <div data-tracking-schedule-change="">
                          {t(trackingKey + "scheduleChange", {
                            before: formatTrackingSchedule(scheduleChange.before, i18n.language),
                            after: formatTrackingSchedule(scheduleChange.after, i18n.language),
                          })}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </details>
          )}
        </>
      )}
    </Modal>
  );
}
