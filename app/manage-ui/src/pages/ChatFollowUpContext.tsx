import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { changeFollowUp, listFollowUps } from "../api/client";
import { usePageCacheRevision } from "../lib/usePageCache";
import { formatTrackingSchedule } from "../lib/trackingSchedule";
import type { FollowUpItem, MailFollowUp, WatchMessageDetails } from "../types";
import WatchMessageAttribution from "./WatchMessageAttribution";
import { useTranslation } from "react-i18next";
import { useConfirm, useToast } from "../components/ui";
import styles from "./WatchMessageCard.module.css";
import { WatchSourceCard, CardLoading, CardShell } from "./WatchMessageCard";
import { formatMoney } from "./ChatOfferDetail";

const Detail = lazy(() =>
  import("./ChatFollowUps").then((module) => ({ default: module.FollowUpDetail })),
);
type Scope = { sessionKey: string; backendId: string; agentId: string };
type Card = Pick<MailFollowUp, "id" | "revision" | "noticeId" | "reason" | "state">;
type Cards = Map<string, Card>;
function card({ id, revision, noticeId, reason, state }: MailFollowUp): Card {
  return { id, revision, noticeId, reason, state };
}
type Anchor = {
  id?: string;
  role?: string;
  nativeRunId?: string;
  pending?: boolean;
  canonicalSourceEventId?: string;
  automation?: string;
  isError?: boolean;
  local?: boolean;
  proactiveNoticeId?: string;
  watchDetails?: WatchMessageDetails;
};
export function trackingAnchor(message?: Anchor) {
  if (
    !message?.nativeRunId ||
    message.role !== "assistant" ||
    message.pending ||
    message.local ||
    message.automation ||
    message.isError ||
    message.proactiveNoticeId ||
    message.watchDetails
  )
    return;
  return JSON.stringify([message.nativeRunId, message.canonicalSourceEventId ?? message.id]);
}
type Chat = Scope & {
  tasks: Map<string, FollowUpItem[]>;
  dismissTask: (id: string) => void;
  immersive: boolean;
  cards: Cards;
  nativePending: { current: boolean };
  panelId: string | null;
  setPanelId: (id: string | null) => void;
  onContinue: (scope: Scope, text: string) => void;
  update: (item: FollowUpItem | null, previousNotice?: string) => void;
};
const Context = createContext<Chat | null>(null);
export const useFollowUpChat = () => useContext(Context);

function matches(item: FollowUpItem, scope: Scope): item is MailFollowUp {
  return (
    item.kind === undefined &&
    item.agentId === scope.agentId &&
    item.sessionKey === scope.sessionKey &&
    /^follow-[a-f0-9]{64}$/.test(item.id) &&
    !!item.noticeId &&
    /^notice-[a-f0-9]{64}$/.test(item.noticeId) &&
    (item.state === "awaiting_user" ||
      item.state === "needs_attention" ||
      item.reason === "SEND_UNCERTAIN")
  );
}

// Keep only identifiers here. Draft plaintext stays in the original chat's mounted review.
export function FollowUpChatProvider({
  sessionKey,
  backendId,
  agentId,
  connected,
  messages,
  immersive,
  onContinue,
  children,
}: {
  sessionKey: string | null;
  backendId: string;
  agentId: string | null;
  connected: boolean;
  immersive: boolean;
  messages: readonly Anchor[];
  onContinue: Chat["onContinue"];
  children: ReactNode;
}) {
  const revision = usePageCacheRevision();
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  const scope = useMemo(
    () => (connected && sessionKey && agentId ? { sessionKey, backendId, agentId } : null),
    [sessionKey, backendId, agentId, connected, revision],
  );
  const ids = useMemo(() => {
    if (!scope) return "";
    // A reply or receipt supersedes its earlier draft as soon as the message
    // arrives, even if the chat keeps focus and no task panel is open.
    const latest = new Map<string, string>();
    for (const { watchDetails: details, proactiveNoticeId: id } of messages) {
      if (!details || !id) continue;
      const { cardKind, watchId } = details;
      if (!cardKind) latest.set(id, id);
      else if (watchId && cardKind.startsWith("mail_")) {
        if (["mail_draft", "mail_uncertain", "mail_attention"].includes(cardKind))
          latest.set(watchId, id);
        else latest.delete(watchId);
      }
    }
    return Array.from(latest.values()).join(",");
  }, [scope, messages]);
  // One lookup per settled turn, never one per bubble or streamed token.
  const anchors = useMemo(() => {
    const visible = new Map<string, string>();
    if (scope)
      for (const message of messages) {
        const key = trackingAnchor(message);
        if (key && message.nativeRunId) visible.set(message.nativeRunId, key);
      }
    return visible.size ? JSON.stringify([...visible]) : "";
  }, [messages, scope]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  const nativePending = useMemo(() => ({ current: false }), [scope]);
  const [panelId, setPanelId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{
    scope: Scope;
    cards: Cards;
    tasks: Map<string, FollowUpItem[]>;
  }>();
  const [generation, invalidate] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!scope || (!ids && !anchors)) {
      setSnapshot(undefined);
      return;
    }
    const visible = new Set(ids.split(","));
    const byRun = new Map<string, string>(anchors ? JSON.parse(anchors) : []);
    let controller: AbortController | undefined;
    const read = () => {
      controller?.abort();
      if (document.hidden) {
        setSnapshot(undefined);
        return;
      }
      if (nativePending.current) return;
      controller = new AbortController();
      const { signal } = controller;
      void listFollowUps(scope.backendId, scope.agentId, signal, {
        view: "all",
        sessionKey: scope.sessionKey,
      })
        .then((result) => {
          if (signal.aborted || nativePending.current) return;
          setSnapshot((old) => {
            const cards: Cards = new Map();
            const tasks = new Map<string, FollowUpItem[]>();
            const prior = old?.scope === scope ? old.cards : undefined;
            if (result.supported === true) {
              for (const item of result.items) {
                const anchor = item.tracking?.anchorRunId && byRun.get(item.tracking.anchorRunId);
                if (
                  anchor &&
                  item.agentId === scope.agentId &&
                  item.sessionKey === scope.sessionKey &&
                  /^(?:watch|follow)-[a-f0-9]{64}$/.test(item.id) &&
                  item.tracking?.group !== "history" &&
                  !(item.kind === undefined && item.noticeId && visible.has(item.noticeId))
                ) {
                  const entries = tasks.get(anchor) ?? [];
                  if (!entries.some((row) => row.id === item.id))
                    tasks.set(anchor, [...entries, item]);
                }
                if (!matches(item, scope) || !item.noticeId) continue;
                // During receipt publication the old draft notice can still be the
                // last visible message. Show only reconciliation in its place.
                const slot = visible.has(item.noticeId)
                  ? item.noticeId
                  : item.reason === "SEND_UNCERTAIN"
                    ? Array.from(prior ?? []).find(
                        ([key, last]) => last.id === item.id && visible.has(key),
                      )?.[0]
                    : null;
                if (slot) cards.set(slot, card(item));
              }
              for (const [key, last] of prior ?? []) {
                if (visible.has(key) && (last.state === "completed" || last.state === "canceled"))
                  cards.set(key, last);
              }
            }
            return { scope, cards, tasks };
          });
        })
        .catch(() => {
          if (!signal.aborted && !nativePending.current) setSnapshot(undefined);
        });
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [scope, ids, anchors, generation, nativePending]);
  const update = useCallback(
    (item: FollowUpItem | null, previousNotice?: string) => {
      if (!scope || (!ids && !anchors)) return;
      setSnapshot((old) => {
        if (!old || old.scope !== scope || (!item && !previousNotice)) return undefined;
        const cards = new Map(old.cards);
        if (!item) {
          cards.delete(previousNotice!);
        } else if (
          item.kind === undefined &&
          item.sessionKey === scope.sessionKey &&
          item.agentId === scope.agentId
        ) {
          for (const [key, last] of cards)
            if (last.id === item.id && last.revision <= item.revision) {
              cards.delete(key);
              if (item.state === "completed" || item.state === "canceled" || matches(item, scope))
                cards.set(key, card(item));
              break;
            }
        }
        const tasks = new Map(old.tasks);
        if (item)
          for (const [anchor, rows] of tasks) {
            if (!rows.some((row) => row.id === item.id && row.revision <= item.revision)) continue;
            tasks.set(
              anchor,
              rows.flatMap((row) =>
                row.id !== item.id
                  ? [row]
                  : item.agentId !== scope.agentId ||
                      item.sessionKey !== scope.sessionKey ||
                      item.tracking?.group === "history"
                    ? []
                    : [item],
              ),
            );
          }
        return { scope, cards, tasks };
      });
      // A denied review is removed immediately. Never revive it from a stale
      // list until an independent visibility or conversation change.
      if (item) invalidate((count) => count + 1);
    },
    [scope, ids, anchors],
  );
  const dismissTask = useCallback(
    (id: string) => {
      setSnapshot((old) => {
        if (!old || old.scope !== scope) return old;
        const tasks = new Map(old.tasks);
        for (const [key, items] of tasks)
          tasks.set(
            key,
            items.filter((item) => item.id !== id),
          );
        const cards = new Map(old.cards);
        for (const [notice, item] of cards) if (item.id === id) cards.delete(notice);
        return { ...old, cards, tasks };
      });
    },
    [scope],
  );
  const value = useMemo(
    () =>
      scope && {
        ...scope,
        immersive,
        tasks: snapshot?.scope === scope ? snapshot.tasks : new Map<string, FollowUpItem[]>(),
        cards: snapshot?.scope === scope ? snapshot.cards : new Map<string, Card>(),
        update,
        dismissTask,
        nativePending,
        panelId,
        setPanelId,
        onContinue,
      },
    [scope, snapshot, immersive, update, dismissTask, nativePending, panelId, onContinue],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

// Opening an old conversation must not verify every mailbox in its history.
// Once visible, keep the editor mounted as the user scrolls.
function InlineMail({
  chat,
  item,
  noticeId,
  details,
}: {
  chat: Chat;
  item: Card;
  noticeId: string;
  details: WatchMessageDetails;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, reveal] = useState(false);
  useEffect(() => {
    if (visible || !anchor.current) return;
    if (typeof IntersectionObserver === "undefined") {
      reveal(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) reveal(true);
    });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [visible]);
  const denied = () => chat.update(null, noticeId);
  const pending = <CardLoading immersive={chat.immersive} />;
  return (
    <div ref={anchor} data-follow-up-notice={noticeId} style={{ width: "100%", minWidth: 0 }}>
      {!visible ? (
        pending
      ) : (
        <Suspense fallback={pending}>
          <Detail
            backendId={chat.backendId}
            agentId={chat.agentId}
            summary={item}
            fromNotice={details}
            nativePending={chat.nativePending}
            onClose={() => {}}
            onDenied={denied}
            onReplied={denied}
            onChanged={(result) => chat.update(result, noticeId)}
          />
        </Suspense>
      )}
    </div>
  );
}

export function FollowUpNotice({
  noticeId,
  details,
  immersive = false,
}: {
  noticeId?: string;
  details: WatchMessageDetails;
  immersive?: boolean;
}) {
  const chat = useFollowUpChat();
  if (!noticeId || !chat || chat.immersive !== immersive) {
    return details.cardKind ? (
      <WatchMessageAttribution details={details} immersive={immersive} />
    ) : null;
  }
  const item = chat.cards.get(noticeId);
  const key = JSON.stringify([chat.backendId, chat.agentId, chat.sessionKey, noticeId]);
  if (item && item.state !== "completed" && item.state !== "canceled") {
    return <InlineMail key={key} chat={chat} item={item} noticeId={noticeId} details={details} />;
  }
  if (!details.cardKind && !item) return null;
  return (
    <WatchSourceCard
      key={key}
      details={details}
      scope={chat}
      outcome={
        item?.reason === "sent" ? "sent" : item?.state === "canceled" ? "canceled" : undefined
      }
    />
  );
}

export function TrackingCards({
  anchor,
  immersive = false,
}: {
  anchor?: string;
  immersive?: boolean;
}) {
  const chat = useFollowUpChat();
  if (!anchor || !chat || chat.immersive !== immersive) return null;
  return (
    chat.tasks
      .get(anchor)
      ?.map((item) => (
        <TrackingCard
          key={JSON.stringify([chat.backendId, chat.agentId, chat.sessionKey, item.id])}
          chat={chat}
          task={item}
        />
      )) ?? null
  );
}

type QuickAction =
  | "watch_pause"
  | "watch_resume"
  | "watch_cancel"
  | "watch_retry"
  | "pause"
  | "resume"
  | "cancel";
function TrackingCard({ chat, task }: { chat: Chat; task: FollowUpItem }) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const watch = task.kind !== undefined && task.kind !== "sequence";
  const paused = task.state === "paused";
  const ending = watch ? "watch_cancel" : "cancel";
  const toggle = watch ? (paused ? "watch_resume" : "watch_pause") : paused ? "resume" : "pause";
  const actions = task.tracking?.actions ?? [];
  const retryEventId = watch && actions.includes("watch_retry") ? task.retryEventId : undefined;
  const close = () => setOpen(false);
  const invalid = () => {
    close();
    chat.dismissTask(task.id);
  };
  const submit = async (action: QuickAction) => {
    if (pending.current || !actions.includes(action) || document.hidden) return;
    pending.current = true;
    setBusy(true);
    try {
      if (
        action === ending &&
        !(await confirm({
          title: t("chat.followUp.watch.confirm"),
          message: t("chat.followUp.cancelHint"),
          confirmLabel: t("chat.followUp.watch.end"),
          focusCancel: true,
          danger: true,
        }))
      )
        return;
      if (!live.current || document.hidden) return;
      if (action === "watch_retry" && !retryEventId) return;
      const change = action === "watch_retry" ? { action, eventId: retryEventId! } : { action };
      const { item } = await changeFollowUp(
        chat.backendId,
        chat.agentId,
        task.id,
        task.revision,
        crypto.randomUUID(),
        change,
      );
      if (!live.current) return;
      if (
        item.id !== task.id ||
        item.agentId !== chat.agentId ||
        item.sessionKey !== chat.sessionKey ||
        item.kind !== task.kind
      )
        return invalid();
      chat.update(item);
    } catch {
      if (live.current) {
        toast.error(t("chat.followUp.changeFailed"));
        invalid();
      }
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  };
  const scheduleChange = task.tracking?.scheduleChange;
  const additionalPage =
    task.kind === "watch" && task.sourceKind === "public_html"
      ? task.tracking?.additionalPage
      : undefined;
  const badge =
    task.tracking?.group === "attention"
      ? t("chat.followUp.state." + task.state)
      : scheduleChange && task.tracking?.updated
        ? t("chat.followUp.tracking.updatedBadge")
        : paused
          ? t("chat.followUp.state.paused")
          : task.tracking?.updated
            ? t("chat.followUp.tracking.updatedBadge")
            : t("chat.followUp.tracking.createdBadge");
  const fields = task.tracking?.changes
    ?.map((k) => t("chat.followUp.tracking.field." + k, { defaultValue: "" }))
    .filter(Boolean);
  const trigger = task.tracking?.trigger;
  const condition =
    trigger && t("chat.followUp.tracking.conditionOp." + trigger.op, { defaultValue: "" });
  const price =
    trigger?.currency && trigger.target != null
      ? formatMoney(i18n.language, trigger.currency)(trigger.target)
      : null;
  const at = task.deadlineAt ?? task.nextCheckAt;
  const label =
    task.deadlineAt != null ? t("chat.followUp.deadline") : t("chat.followUp.nextCheck");
  return (
    <div data-tracking-card={task.id} style={{ width: "100%", minWidth: 0 }}>
      <CardShell
        kind="task"
        title={task.name}
        immersive={chat.immersive}
        badge={<span className={styles.badge}>{badge}</span>}
      >
        <p>
          {task.kind === "sequence"
            ? t("chat.followUp.sequence.progress", { done: task.stepsDone, total: task.stepsTotal })
            : watch && task.state === "waiting"
              ? t("chat.followUp.watch.active")
              : t(`chat.followUp.state.${task.state}`)}
          {at != null && !paused && (
            <>
              {" "}
              · {label}{" "}
              {new Date(at).toLocaleString(i18n.language, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </>
          )}
        </p>
        {trigger && (
          <div className={styles.record} data-tracking-trigger="">
            {trigger.intervalMs != null && (
              <div>
                {t("chat.followUp.watch.every", {
                  minutes: Number((trigger.intervalMs / 60000).toFixed(2)),
                })}
              </div>
            )}
            {condition && (
              <div>
                {condition}
                {price && (
                  <>
                    {" "}
                    <bdi>{price}</bdi>
                  </>
                )}
                {trigger.confirmation > 1 && (
                  <>
                    {" "}
                    · {t("chat.followUp.tracking.confirmations", { count: trigger.confirmation })}
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {task.kind === undefined && task.state === "waiting" && (
          <div className={styles.record}>
            <div>
              {t("chat.followUp.onReply")} · {t("chat.followUp.reply." + task.onReply)}
            </div>
            <div>
              {t("chat.followUp.ifNoReply")} · {t("chat.followUp.noReply." + task.ifNoReply)}
            </div>
          </div>
        )}
        {additionalPage && (
          <div className={styles.record} data-tracking-additional-page="">
            <div>{t("chat.followUp.tracking.field.additionalPage")}</div>
            <bdi dir="ltr">{additionalPage.url}</bdi>
            {task.state === "waiting" &&
              (task.reason === "additional_page_unavailable" ||
                task.reason === "primary_page_unavailable") && (
                <div>{t("chat.followUp.tracking.pageIssue." + task.reason)}</div>
              )}
          </div>
        )}
        {(!!fields?.length || scheduleChange) && (
          <div className={styles.record}>
            {!!fields?.length && (
              <>
                <div>{t("chat.followUp.tracking.kept")}</div>
                <div>
                  {t("chat.followUp.tracking.changedFields", {
                    fields: fields.join(i18n.language.startsWith("zh") ? "、" : ", "),
                  })}
                </div>
              </>
            )}
            {scheduleChange && (
              <div data-tracking-schedule-change="">
                {t("chat.followUp.tracking.scheduleChange", {
                  before: formatTrackingSchedule(scheduleChange.before, i18n.language),
                  after: formatTrackingSchedule(scheduleChange.after, i18n.language),
                })}
              </div>
            )}
          </div>
        )}
        <footer className={styles.actions}>
          {actions.includes(ending) && (
            <button
              type="button"
              className={styles.quiet}
              disabled={busy || open}
              data-tracking-action={ending}
              onClick={() => void submit(ending)}
            >
              {t("chat.followUp.watch.end")}
            </button>
          )}
          <span className={styles.spacer} />
          {retryEventId && (
            <button
              type="button"
              disabled={busy || open}
              data-tracking-action="watch_retry"
              onClick={() => void submit("watch_retry")}
            >
              {t("common.retry")}
            </button>
          )}
          {actions.includes(toggle) && (
            <button
              type="button"
              disabled={busy || open}
              data-tracking-action={toggle}
              onClick={() => void submit(toggle)}
            >
              {t(paused ? "chat.followUp.resume" : "chat.followUp.pause")}
            </button>
          )}
          <button
            type="button"
            className={styles.primary}
            disabled={busy || !!chat.panelId}
            data-tracking-action="detail"
            onClick={() => setOpen(true)}
          >
            {t(
              actions.includes("watch_edit")
                ? "chat.followUp.watch.edit"
                : "chat.followUp.tracking.viewTask",
            )}
          </button>
        </footer>
      </CardShell>
      {open && (
        <Suspense fallback={<CardLoading immersive={chat.immersive} />}>
          <Detail
            summary={task}
            backendId={chat.backendId}
            agentId={chat.agentId}
            nativePending={chat.nativePending}
            cardSession={chat.sessionKey}
            onClose={close}
            onChanged={(item) => chat.update(item)}
            onDenied={invalid}
            onReplied={invalid}
          />
        </Suspense>
      )}
    </div>
  );
}
