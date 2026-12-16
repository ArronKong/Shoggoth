import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_MEDIA_READY_EVENT } from "../lib/chatReplyScroll";
import { getFollowUp } from "../api/client";
import { useToast } from "../components/ui";
import { watchSourceHref } from "../lib/watchMessage";
import type { FollowUpDetail, WatchCardKind, WatchMessageDetails } from "../types";
import { formatMoney } from "./ChatOfferDetail";
import styles from "./WatchMessageCard.module.css";

const paths = {
  task: "M9 6h11M9 12h11M9 18h11M2 6l1.5 1.5L6 4M2 12l1.5 1.5L6 10M2 18l1.5 1.5L6 16",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  send: "M21 3 10 14M21 3l-7 18-4-7-7-4z",
  link: "M8 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M13 3h8v8M21 3 10 14",
  product: "M5 7h14l2 14H3zM9 10V6a3 3 0 0 1 6 0v4",
  pr: "M6 8v8M8.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M20.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 16V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3",
  file: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4",
  web: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20",
  connector:
    "M7 14a5 5 0 0 1 0-7l3-3a5 5 0 0 1 7 7l-2 2M17 10a5 5 0 0 1 0 7l-3 3a5 5 0 0 1-7-7l2-2",
  sent: "M4 12l5 5L20 6",
};
export function CardIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function CardShell({
  kind,
  title,
  badge,
  children,
  immersive,
}: {
  kind: WatchCardKind | "task";
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  immersive: boolean;
}) {
  const icon =
    kind === "task"
      ? "task"
      : kind === "mail_sent"
        ? "sent"
        : kind === "github_pr"
          ? "pr"
          : kind === "file" || kind === "workspace_file"
            ? "file"
            : kind === "product_offer" || kind === "product"
              ? "product"
              : kind === "web" || kind === "connector"
                ? kind
                : "mail";
  const root = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    // Draft verification finishes after the message has been positioned. Let
    // the thread follow the change only when the reader is still at the end.
    if (root.current?.closest("[data-follow-up-notice]")) {
      root.current
        .closest("[data-chat-media-viewport]")
        ?.dispatchEvent(new Event(CHAT_MEDIA_READY_EVENT));
    }
  }, [kind]);
  return (
    <section
      ref={root}
      className={styles.card}
      data-watch-card={kind}
      data-immersive={immersive || undefined}
      aria-label={title}
    >
      <header className={styles.heading}>
        <span className={styles.icon} data-icon={icon}>
          <CardIcon name={icon} />
        </span>
        <strong>{title}</strong>
        {badge}
      </header>
      {children}
    </section>
  );
}

export function CardLoading({ immersive }: { immersive: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={styles.loading} data-immersive={immersive || undefined} role="status">
      {t("common.loading")}
    </div>
  );
}

type Scope = {
  backendId: string;
  agentId: string;
  sessionKey: string;
  immersive: boolean;
  onContinue: (scope: Pick<Scope, "backendId" | "agentId" | "sessionKey">, text: string) => void;
};

function matchesSource(item: FollowUpDetail, kind: WatchCardKind) {
  if (item.kind === kind) return true;
  if (item.kind !== "watch") return false;
  if (kind === "web") return ["public_json", "public_html", "feed"].includes(item.sourceKind);
  if (kind === "file") return ["directory", "log_file", "heartbeat_file"].includes(item.sourceKind);
  return kind === "product" && item.sourceKind === "product_offer";
}

async function scopedResult(
  scope: Scope,
  id: string,
  kind: WatchCardKind,
  signal: AbortSignal,
  readVersion?: string,
) {
  const { item } = await getFollowUp(
    scope.backendId,
    scope.agentId,
    id,
    signal,
    scope.sessionKey,
    readVersion,
  );
  if (
    signal.aborted ||
    !item ||
    item.id !== id ||
    item.agentId !== scope.agentId ||
    item.sessionKey !== scope.sessionKey ||
    !matchesSource(item, kind)
  )
    return null;
  return item;
}

function WorkspaceFilePreview({
  scope,
  id,
  version,
}: {
  scope: Scope;
  id: string;
  version: string;
}) {
  const { t } = useTranslation();
  const pending = useRef<AbortController>();
  const [preview, setPreview] = useState<
    { status: "loading" | "failed" } | { status: "ready"; text: string }
  >();
  const discard = () => {
    pending.current?.abort();
    pending.current = undefined;
    setPreview(undefined);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    const hide = () => {
      if (document.hidden) discard();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("blur", discard);
    return () => {
      pending.current?.abort();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("blur", discard);
    };
  }, []);

  const read = async () => {
    if (document.hidden || pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setPreview({ status: "loading" });
    try {
      const item = await scopedResult(scope, id, "workspace_file", signal, version);
      if (signal.aborted || document.hidden) return;
      if (
        item?.kind === "workspace_file" &&
        item.investigation.version === version &&
        item.tracking?.actions.includes("view_file") &&
        typeof item.tracking.filePreview === "string"
      ) {
        setPreview({ status: "ready", text: item.tracking.filePreview });
      } else setPreview({ status: "failed" });
    } catch {
      if (!signal.aborted && !document.hidden) setPreview({ status: "failed" });
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  };
  const open = preview?.status === "ready" || preview?.status === "loading";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: preserve baseline interactive container
    <div
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) discard();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !preview) return;
        event.stopPropagation();
        event.currentTarget.querySelector("button")?.focus();
        discard();
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={(event) => {
          event.currentTarget.focus();
          if (open) discard();
          else void read();
        }}
      >
        {t(open ? "chat.followUp.card.closeFilePreview" : "chat.followUp.card.viewFile")}
      </button>
      {preview?.status === "loading" && <p role="status">{t("common.loading")}</p>}
      {preview?.status === "failed" && (
        <p role="alert">{t("chat.followUp.card.filePreviewUnavailable")}</p>
      )}
      {preview?.status === "ready" && (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
        <pre
          // biome-ignore lint/a11y/noNoninteractiveTabindex: preserve baseline focus management
          tabIndex={0}
          className={styles.filePreview}
          aria-label={t("chat.followUp.card.filePreview")}
          data-watch-file-preview
          dir="auto"
        >
          {preview.text}
        </pre>
      )}
    </div>
  );
}

function useCopy() {
  const toast = useToast();
  const { t } = useTranslation();
  return async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("chat.followUp.card.copied"));
    } catch {
      toast.error(t("chat.followUp.card.copyFailed"));
    }
  };
}

// A historical notice describes that observation. Read a fresh snapshot only
// on expansion, and never replace the original observation with a newer one.
function Observation({ id, kind, scope }: { id: string; kind: WatchCardKind; scope: Scope }) {
  const { t, i18n } = useTranslation();
  const copy = useCopy();
  const [result, set] = useState<FollowUpDetail | "failed">();
  const [attempt, retry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined);
    void scopedResult(scope, id, kind, signal)
      .then((item) => {
        if (signal.aborted) return;
        if (
          !item ||
          (item.kind === "product_offer"
            ? !item.offer?.history
            : (item.kind !== "workspace_file" && item.kind !== "github_pr") ||
              !item.investigation ||
              (item.kind === "github_pr" && !item.tracking?.actions.includes("view_report")))
        )
          return set("failed");
        set(item);
      })
      .catch(() => {
        if (!signal.aborted) set("failed");
      });
    return () => controller.abort();
  }, [scope.backendId, scope.agentId, scope.sessionKey, id, kind, attempt]);

  if (!result) return <p role="status">{t("common.loading")}</p>;
  if (
    result === "failed" ||
    result.kind === undefined ||
    result.kind === "sequence" ||
    result.kind === "watch"
  )
    return (
      <p role="alert">
        {t("chat.followUp.card.unsupported")}{" "}
        <button type="button" onClick={() => retry((n) => n + 1)}>
          {t("common.retry")}
        </button>
      </p>
    );
  const time =
    result.lastVerifiedAt &&
    new Date(result.lastVerifiedAt).toLocaleString(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  if (result.kind === "product_offer") {
    const { history, currency, target, op, seller, sku } = result.offer;
    const money = formatMoney(i18n.language, currency);
    return (
      <div className={styles.record}>
        <div>
          {seller} · {sku} · {t("chat.followUp.offer.target")}{" "}
          {t(`chat.followUp.offer.${op}`, { amount: money(target) })}
        </div>
        {history.count ? (
          <>
            <dl className={styles.prices}>
              {(
                [
                  ["latest", history.lastAmount],
                  ["low", history.minAmount],
                  ["high", history.maxAmount],
                ] as const
              ).map(
                ([key, amount]) =>
                  amount != null && (
                    <div key={key}>
                      <dt>{t(`chat.followUp.offer.${key}`)}</dt>
                      <dd>{money(amount)}</dd>
                    </div>
                  ),
              )}
            </dl>
            <div>
              {t("chat.followUp.offer.observed", { count: history.count })}
              {time ? " · " + time : ""}
            </div>
          </>
        ) : (
          t("chat.followUp.offer.empty")
        )}
      </div>
    );
  }
  const { version, reviews, resource, requiredChecks, mode } = result.investigation;
  return (
    <div className={styles.record}>
      <div>
        {t("chat.followUp.card.latest")} · {resource}
        {time ? " · " + time : ""}
      </div>
      <div>
        {t(`chat.followUp.investigation.mode.${mode}`)} · {t("chat.followUp.investigation.reviews")}{" "}
        {reviews}
      </div>
      {requiredChecks.length > 0 && (
        <div>
          {t("chat.followUp.investigation.requiredChecks")} · {requiredChecks.join(", ")}
        </div>
      )}
      {version && (
        <div>
          <code title={version}>{version.slice(0, 12)}</code>{" "}
          <button type="button" onClick={() => void copy(version)}>
            {t("chat.followUp.card.copyVersion")}
          </button>
        </div>
      )}
      {result.kind === "workspace_file" &&
        version &&
        result.tracking?.actions.includes("view_file") && (
          <WorkspaceFilePreview
            key={JSON.stringify([scope.backendId, scope.agentId, scope.sessionKey, id, version])}
            scope={scope}
            id={id}
            version={version}
          />
        )}
    </div>
  );
}

export function WatchSourceCard({
  details,
  scope,
  outcome,
}: {
  details: WatchMessageDetails;
  scope: Scope;
  outcome?: "sent" | "canceled";
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [expanded, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>();
  const copy = useCopy();
  const kind = outcome === "sent" ? "mail_sent" : (details.cardKind ?? "mail_attention");
  const id = details.watchId;
  const file = kind === "file" || kind === "workspace_file";
  const continuation =
    kind === "web"
      ? "continueAnalysis"
      : file
        ? "continueProcessing"
        : kind === "product" || kind === "product_offer"
          ? "adjustTarget"
          : null;
  const action =
    kind === "web" ? "continue_analysis" : file ? "continue_processing" : "adjust_target";
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = undefined;
    };
  }, [scope.backendId, scope.agentId, scope.sessionKey, scope.immersive, id, kind]);
  const continueInChat = async () => {
    if (!continuation || !id || pending.current || document.hidden) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    try {
      const item = await scopedResult(scope, id, kind, signal);
      if (signal.aborted || document.hidden) return;
      if (item?.tracking?.actions.includes(action))
        scope.onContinue(scope, t(`chat.followUp.card.${continuation}Prompt`));
      else toast.error(t("chat.followUp.card.actionUnavailable"));
    } catch {
      if (!signal.aborted && !document.hidden)
        toast.error(t("chat.followUp.card.actionUnavailable"));
    } finally {
      if (!signal.aborted) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  };
  const label = outcome === "canceled" ? "canceled" : kind === "mail_draft" ? "mail" : kind;
  const more =
    kind === "product_offer"
      ? "prices"
      : kind === "github_pr"
        ? "viewReport"
        : kind === "workspace_file"
          ? "analysis"
          : null;
  const link =
    kind === "product" || kind === "product_offer"
      ? "openProduct"
      : kind === "github_pr"
        ? "openPull"
        : kind === "gmail"
          ? "openMail"
          : kind === "mail_reply"
            ? "openReply"
            : kind === "mail_sent" && !outcome
              ? "openSent"
              : kind.startsWith("mail_")
                ? "openOriginal"
                : "source";
  return (
    <CardShell kind={kind} title={t(`chat.followUp.card.${label}`)} immersive={scope.immersive}>
      <div className={styles.subject}>{details.title}</div>
      {details.sources.map(({ href, label: name, detail }, index) => {
        const url = !file && watchSourceHref(href);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
          <div key={index} className={styles.source}>
            {name && name !== details.title && !kind.startsWith("mail_") && (
              <div dir="auto">{name}</div>
            )}
            {detail && <div className={styles.notes}>{detail}</div>}
            <div className={styles.actions}>
              {url && (
                <a href={url} target="_blank" rel="noopener noreferrer" className={styles.primary}>
                  {t(`chat.followUp.card.${link}`)}
                  <CardIcon name="link" />
                </a>
              )}
              {(url || name) && (
                <button type="button" onClick={() => void copy(url || name)}>
                  {t(
                    file
                      ? "chat.followUp.card.copyPath"
                      : url
                        ? "chat.followUp.card.copyLink"
                        : "chat.followUp.card.copyInfo",
                  )}
                </button>
              )}
              {index === 0 && more && details.watchId && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => show((value) => !value)}
                >
                  {t(`chat.followUp.card.${expanded ? "collapse" : more}`)}
                </button>
              )}
            </div>
          </div>
        );
      })}
      {continuation && id && /^watch-[a-f0-9]{64}$/.test(id) && (
        <footer className={styles.actions}>
          <button type="button" disabled={busy} onClick={() => void continueInChat()}>
            {t(`chat.followUp.card.${continuation}`)}
          </button>
        </footer>
      )}
      {expanded && more && details.watchId && (
        <Observation id={details.watchId} kind={kind} scope={scope} />
      )}
    </CardShell>
  );
}
