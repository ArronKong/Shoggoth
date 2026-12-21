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
import { Menu } from "@base-ui/react/menu";
import { changeFollowUp, listFollowUps } from "../api/client";
import { usePageCacheRevision } from "../lib/usePageCache";
import { formatTrackingSchedule } from "../lib/trackingSchedule";
import type { FollowUpItem, MailFollowUp, WatchMessageDetails } from "../types";
import WatchMessageAttribution from "./WatchMessageAttribution";
import { useTranslation } from "react-i18next";
import { useConfirm, useToast } from "../components/ui";
import styles from "./WatchMessageCard.module.css";
import {
  WatchSourceCard,
  CardLoading,
  CardIcon,
  SourceIcon,
  useCardVisibility,
} from "./WatchMessageCard";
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
  children,
}: {
  sessionKey: string | null;
  backendId: string;
  agentId: string | null;
  connected: boolean;
  immersive: boolean;
  messages: readonly Anchor[];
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
      if (!details || !id || details.action === "agent_run") continue;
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
  // A result may change the anchored task (for example, a partial delivery)
  // without adding a new foreground turn. Only refresh if the task is visible.
  const deliveryIds = useMemo(
    () =>
      anchors &&
      messages
        .filter((message) => message.watchDetails?.action === "agent_run")
        .map((message) => message.proactiveNoticeId)
        .join(","),
    [messages, anchors],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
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
  }, [scope, ids, anchors, deliveryIds, generation, nativePending]);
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
      },
    [scope, snapshot, immersive, update, dismissTask, nativePending, panelId],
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
  const { anchor, visible } = useCardVisibility();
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
  // The ordinary chat stays mounted underneath the immersive conversation.
  // Only the active surface should render source controls or read records.
  if (chat && chat.immersive !== immersive) return null;
  const scope = noticeId ? (chat ?? undefined) : undefined;
  const key = JSON.stringify([
    scope?.backendId,
    scope?.agentId,
    scope?.sessionKey,
    noticeId,
    details.watchId,
    details.cardKind,
  ]);
  // An execution can publish a literal original and files, never a draft approval.
  if (details.action === "agent_run") {
    return (
      <>
        <WatchMessageAttribution details={details} immersive={immersive} bodyOnly />
        {!!details.sources.length && (
          <WatchSourceCard key={key} details={details} scope={scope} immersive={immersive} />
        )}
      </>
    );
  }
  const item = noticeId && scope ? scope.cards.get(noticeId) : undefined;
  if (!details.cardKind && !item)
    return <WatchMessageAttribution details={details} immersive={immersive} />;
  if (scope && noticeId && item && item.state !== "completed" && item.state !== "canceled") {
    return <InlineMail key={key} chat={scope} item={item} noticeId={noticeId} details={details} />;
  }
  return (
    <WatchSourceCard
      key={key}
      details={details}
      scope={scope}
      immersive={immersive}
      outcome={
        item?.reason === "sent" ? "sent" : item?.state === "canceled" ? "canceled" : undefined
      }
    />
  );
}

// Only wrap the reply once a real task is attached. Ordinary Markdown keeps its
// own bubble and memoization while the session's task list is loading.
export function TrackingCards({
  anchor,
  immersive = false,
  children,
}: {
  anchor: string;
  immersive?: boolean;
  children: (cards: ReactNode) => ReactNode;
}) {
  const chat = useFollowUpChat();
  const items = chat?.immersive === immersive ? chat.tasks.get(anchor) : undefined;
  return children(
    chat && items?.length
      ? items.map((item) => (
          <TrackingCard
            key={JSON.stringify([chat.backendId, chat.agentId, chat.sessionKey, item.id])}
            chat={chat}
            task={item}
          />
        ))
      : null,
  );
}

export function taskIcon(task: FollowUpItem) {
  if (!task.kind) return "gmail";
  if (task.kind === "sequence") return "task";
  if (task.kind !== "watch") return task.kind;
  switch (task.sourceKind) {
    case "gmail":
    case "product_offer":
      return task.sourceKind;
    case "connector_event":
      return task.tracking?.trigger?.provider ?? "connector";
    case "composio_trigger":
      return "connector";
    case "github_activity":
      return "github_pr";
    case "directory":
    case "log_file":
    case "heartbeat_file":
      return "file";
    default:
      return "web";
  }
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
  const retryEventId =
    watch && actions.includes("watch_retry") && task.tracking?.lastRun?.state !== "uncertain"
      ? task.retryEventId
      : undefined;
  const agentRun = task.tracking?.action === "agent_run";
  const missing = agentRun && task.reason === "WATCH_MAIL_EVIDENCE" && !!retryEventId;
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
          confirmVariant: "dark",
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
  const badge = t(
    task.tracking?.updated
      ? "chat.followUp.tracking.updatedBadge"
      : "chat.followUp.tracking.createdBadge",
  );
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
  const state =
    task.kind === "sequence" && task.state === "waiting"
      ? t("chat.followUp.sequence.progress", { done: task.stepsDone, total: task.stepsTotal })
      : watch && task.state === "waiting"
        ? t("chat.followUp.watch.active")
        : t(`chat.followUp.state.${task.state}`);
  const detailLabel = t(
    !agentRun && actions.includes("watch_edit")
      ? "chat.followUp.watch.edit"
      : "chat.followUp.tracking.viewTask",
  );
  const tooltip = [
    task.name,
    badge + " · " + state,
    agentRun && t("chat.followUp.execution.target"),
    detailLabel,
  ]
    .filter(Boolean)
    .join("\n");
  const summary = [
    trigger?.intervalMs != null &&
      t("chat.followUp.watch.every", { minutes: Number((trigger.intervalMs / 60000).toFixed(2)) }),
    condition && trigger?.op !== "new_event" && [condition, price].filter(Boolean).join(" "),
    trigger &&
      trigger.confirmation > 1 &&
      t("chat.followUp.tracking.confirmations", { count: trigger.confirmation }),
    at != null &&
      !paused &&
      label +
        " " +
        new Date(at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" }),
  ]
    .filter(Boolean)
    .join(" · ");
  const icon = taskIcon(task);
  return (
    <section
      data-tracking-card={task.id}
      data-watch-card="task"
      data-immersive={chat.immersive || undefined}
      className={styles.inline}
      aria-label={task.name}
    >
      <div>
        <div className={styles.rail}>
          <button
            type="button"
            className={styles.origin}
            disabled={busy || !!chat.panelId}
            data-tracking-action="detail"
            onClick={() => setOpen(true)}
            title={tooltip}
            aria-label={tooltip}
            aria-haspopup="dialog"
          >
            <SourceIcon kind={icon} />
            <span className={styles.name} dir="auto">
              {task.name}
            </span>
            <span className={styles.marker} data-state={task.tracking?.group}>
              {state}
            </span>
            <CardIcon name="open" />
          </button>
          {retryEventId && (
            <button
              type="button"
              className={styles.pathCopy}
              disabled={busy || open}
              data-tracking-action="watch_retry"
              onClick={() => void submit("watch_retry")}
            >
              {t(missing ? "chat.followUp.execution.retry" : "common.retry")}
            </button>
          )}
          {(actions.includes(toggle) || actions.includes(ending)) && (
            <Menu.Root modal={false}>
              <Menu.Trigger
                className={styles.more}
                disabled={busy || open}
                data-tracking-action="more"
                aria-label={t("chat.followUp.card.more") + " · " + task.name}
                title={t("chat.followUp.card.more")}
              >
                <CardIcon name="more" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner className="chat-aside__menu-positioner" align="end" sideOffset={5}>
                  <Menu.Popup
                    className="chat-ctxmenu ui-floating-surface"
                    data-tracking-menu={task.id}
                  >
                    {actions.includes(toggle) && (
                      <Menu.Item
                        className="chat-ctxmenu__item"
                        data-tracking-action={toggle}
                        onClick={() => void submit(toggle)}
                      >
                        {t(paused ? "chat.followUp.resume" : "chat.followUp.pause")}
                      </Menu.Item>
                    )}
                    {actions.includes(ending) && (
                      <Menu.Item
                        className="chat-ctxmenu__item is-danger"
                        data-tracking-action={ending}
                        onClick={() => void submit(ending)}
                      >
                        {t("chat.followUp.watch.end")}
                      </Menu.Item>
                    )}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          )}
        </div>
        {missing && (
          <div className={styles.detail}>
            {t("chat.followUp.execution.reason.WATCH_MAIL_EVIDENCE")}
          </div>
        )}
        {summary && (
          <div className={styles.detail} data-tracking-trigger="">
            {summary}
          </div>
        )}
        {task.kind === undefined && task.state === "waiting" && (
          <div className={styles.detail}>
            <div>
              {t("chat.followUp.onReply")} · {t("chat.followUp.reply." + task.onReply)}
            </div>
            <div>
              {t("chat.followUp.ifNoReply")} · {t("chat.followUp.noReply." + task.ifNoReply)}
            </div>
          </div>
        )}
        {additionalPage && (
          <div className={styles.detail} data-tracking-additional-page="">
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
          <div className={styles.detail}>
            {!!fields?.length && (
              <>
                <div>
                  {t("chat.followUp.tracking.changedFields", {
                    fields: fields.join(i18n.language.startsWith("zh") ? "、" : ", "),
                  })}{" "}
                  · {t("chat.followUp.tracking.kept")}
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
      </div>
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
    </section>
  );
}
