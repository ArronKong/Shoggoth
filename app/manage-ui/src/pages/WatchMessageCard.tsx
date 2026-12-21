import {
  IconChevronRight,
  IconCopy,
  IconPencil,
  IconSend,
  IconTrash,
} from "../components/ActionIcons";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_MEDIA_READY_EVENT } from "../lib/chatReplyScroll";
import { getFollowUp } from "../api/client";
import { useToast } from "../components/ui";
import { watchSourceHref } from "../lib/watchMessage";
import type { FollowUpDetail, WatchCardKind, WatchMessageDetails } from "../types";
import gmailLogo from "../assets/mcp-logos/gmail.png";
import githubLogo from "../assets/mcp-logos/github.png";
import agentMailLogo from "../assets/mcp-logos/agently-mail.png";
import WatchPriceChart from "./WatchPriceChart";
import styles from "./WatchMessageCard.module.css";

const paths = {
  open: "M6 18 18 6M7 6h11v11",
  folder: "M2 7a3 3 0 0 1 3-3h4l3 3h7a3 3 0 0 1 3 3v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7ZM2 10h20",
  tag: "M3 4a1 1 0 0 1 1-1h8l10 10-9 9L3 12ZM8 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2",
  pause: "M8 5v14M16 5v14",
  resume: "M6 4.5v15L19 12Z",
  stop: "M8.5 4h7a4.5 4.5 0 0 1 4.5 4.5v7a4.5 4.5 0 0 1-4.5 4.5h-7a4.5 4.5 0 0 1-4.5-4.5v-7a4.5 4.5 0 0 1 4.5-4.5Z",
  history: "M3 5v5h5M3.4 10a9 9 0 1 1 1.7 8M12 7v5l3 2",
  more: "M4 12h.1M12 12h.1M20 12h.1",
  task: "M9 6h11M9 12h11M9 18h11M2 6l1.5 1.5L6 4M2 12l1.5 1.5L6 10M2 18l1.5 1.5L6 16",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  link: "M8 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M13 3h8v8M21 3 10 14",
  product: "M5 7h14l2 14H3zM9 10V6a3 3 0 0 1 6 0v4",
  pr: "M6 8v8M8.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M20.5 18.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 16V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3",
  file: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4",
  web: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20",
  connector:
    "M7 14a5 5 0 0 1 0-7l3-3a5 5 0 0 1 7 7l-2 2M17 10a5 5 0 0 1 0 7l-3 3a5 5 0 0 1-7-7l2-2",
  sent: "M4 12l5 5L20 6",
};
export function CardIcon({
  name,
}: {
  name: keyof typeof paths | "copy" | "edit" | "chevron" | "trash" | "send";
}) {
  switch (name) {
    case "copy":
      return <IconCopy />;
    case "edit":
      return <IconPencil />;
    case "chevron":
      return <IconChevronRight />;
    case "trash":
      return <IconTrash />;
    case "send":
      return <IconSend />;
  }
  return (
    <svg
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={name === "more" ? 3.4 : 1.7}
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
  inline,
}: {
  kind: WatchCardKind | "task";
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  immersive: boolean;
  inline?: boolean;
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
      className={inline ? styles.inline : styles.card}
      data-watch-card={kind}
      data-immersive={immersive || undefined}
      aria-label={title}
    >
      {(!inline || kind === "mail_draft") && (
        <header className={styles.heading}>
          {inline ? (
            <img src={gmailLogo} width={17} height={17} alt="" />
          ) : (
            <span className={styles.icon} data-icon={icon}>
              <CardIcon name={icon} />
            </span>
          )}
          <strong>{title}</strong>
          {badge}
        </header>
      )}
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

// Avoid issuing a detail read for every old notice on opening a long chat.
export function useCardVisibility() {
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
  return { anchor, visible };
}

type Scope = { backendId: string; agentId: string; sessionKey: string };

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
    item.kind !== kind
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

// Details describe the latest verified record. Keep the source and text of
// the historical notice intact, including the price recorded at that time.
function Observation({ id, kind, scope }: { id: string; kind: WatchCardKind; scope: Scope }) {
  const { anchor, visible } = useCardVisibility();
  return (
    <div ref={anchor} className={styles.observation}>
      {visible && (
        <RecordDetail
          id={id}
          kind={kind}
          scope={scope}
          onResize={() =>
            anchor.current
              ?.closest("[data-chat-media-viewport]")
              ?.dispatchEvent(new Event(CHAT_MEDIA_READY_EVENT))
          }
        />
      )}
    </div>
  );
}

function RecordDetail({
  id,
  kind,
  scope,
  onResize,
}: {
  id: string;
  kind: WatchCardKind;
  scope: Scope;
  onResize: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = useCopy();
  const [result, set] = useState<FollowUpDetail | "failed">();
  const [attempt, retry] = useState(0);
  const { backendId, agentId, sessionKey } = scope;
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined);
    void scopedResult({ backendId, agentId, sessionKey }, id, kind, signal)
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
  }, [backendId, agentId, sessionKey, id, kind, attempt]);

  // Before a queued scroll event can mistake asynchronous growth for a
  // deliberate scroll, let the current viewport apply its own follow policy.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useLayoutEffect(() => {
    onResize();
  }, [result]);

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
  if (result.kind === "product_offer") return <WatchPriceChart offer={result.offer} />;
  const time =
    result.lastVerifiedAt &&
    new Date(result.lastVerifiedAt).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const { version, reviews, resource, requiredChecks } = result.investigation;
  const file = result.kind === "workspace_file";
  return (
    <div className={styles.record}>
      <div className={styles.recordTitle}>
        <strong dir="auto">{resource}</strong>
        <span>
          {t(file ? "chat.followUp.card.analysisCount" : "chat.followUp.card.reviewCount", {
            count: reviews,
          })}
        </span>
      </div>
      {requiredChecks.length > 0 && (
        <div className={styles.checks}>
          {t("chat.followUp.investigation.requiredChecks")}
          {requiredChecks.map((check) => (
            <span key={check}>{check}</span>
          ))}
        </div>
      )}
      {version && (
        <div className={styles.version}>
          {t("chat.followUp.investigation.version")}
          <code title={version}>{version.slice(0, 12)}</code>
          <button
            type="button"
            aria-label={t("chat.followUp.card.copyVersion")}
            title={t("chat.followUp.card.copyVersion")}
            onClick={() => void copy(version)}
          >
            <CardIcon name="copy" />
          </button>
        </div>
      )}
      {file && version && result.tracking?.actions.includes("view_file") && (
        <WorkspaceFilePreview key={version} scope={scope} id={id} version={version} />
      )}
      {!!time && (
        <div className={styles.foot}>
          <time>{t("chat.followUp.card.updated", { time })}</time>
        </div>
      )}
    </div>
  );
}

export function SourceIcon({
  kind,
  name = "",
}: {
  kind: WatchCardKind | "agently-mail" | "task";
  name?: string;
}) {
  const logo =
    kind === "agently-mail" || /^Agent Mail(?: · |$)/i.test(name)
      ? agentMailLogo
      : kind.startsWith("mail_") || kind === "gmail" || /^Gmail(?: · |$)/i.test(name)
        ? gmailLogo
        : kind === "github_pr" || /^GitHub(?: · |$)/i.test(name)
          ? githubLogo
          : null;
  if (logo)
    return (
      <img
        src={logo}
        alt=""
        width={16}
        height={16}
        className={logo === githubLogo ? styles.github : undefined}
      />
    );
  return (
    <CardIcon
      name={
        kind === "file"
          ? "folder"
          : kind === "workspace_file"
            ? "file"
            : kind === "product_offer"
              ? "tag"
              : kind === "web" || kind === "product" || kind === "task"
                ? kind
                : "connector"
      }
    />
  );
}

export function WatchSourceCard({
  details,
  scope,
  immersive,
  outcome,
}: {
  details: WatchMessageDetails;
  scope?: Scope;
  immersive: boolean;
  outcome?: "sent" | "canceled";
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const run = details.action === "agent_run";
  const kind =
    outcome === "sent" ? "mail_sent" : (details.cardKind ?? (run ? "connector" : "mail_attention"));
  const file = kind === "file" || kind === "workspace_file";
  const product = kind === "product" || kind === "product_offer";
  const mail = kind.startsWith("mail_");
  const status = outcome === "canceled" ? "canceled" : kind === "mail_draft" ? "mail" : kind;
  const record = kind === "product_offer" || kind === "github_pr" || kind === "workspace_file";
  const link = product
    ? "openProduct"
    : kind === "github_pr"
      ? "openPull"
      : kind === "gmail"
        ? "openMail"
        : kind === "mail_reply"
          ? "openReply"
          : kind === "mail_sent" && !outcome
            ? "openSent"
            : mail
              ? "openOriginal"
              : "source";
  const title = t(`chat.followUp.card.${status}`);
  const sources: WatchMessageDetails["sources"] = details.sources.length
    ? details.sources
    : [{ label: "" }];
  return (
    <section
      className={styles.inline}
      data-watch-card={kind}
      data-immersive={immersive || undefined}
      aria-label={title}
    >
      {sources.map(({ href, label: name, detail }, index) => {
        const local = file || (kind === "github_pr" && index > 0 && !href);
        const url = !local && watchSourceHref(href);
        const git = /^GitHub · ([^ ]+)(?: (#\d+))?(?: · ([a-f0-9]{7,64}))?$/iu.exec(name);
        const price = product && detail?.match(/(?:^| · )当前 ([^·]+)/u)?.[1]?.trim();
        const primary = index === 0 && !run && (mail || kind === "web" || kind === "github_pr");
        const label =
          (primary && details.title) ||
          git?.[1] ||
          name.replace(/^Gmail · /u, "") ||
          (!run && details.title) ||
          title;
        const marker = price || git?.[2] || git?.[3] || (mail && label !== title && title);
        const tooltip = [!run && details.title, name, detail, url].filter(Boolean).join("\n");
        const content = (
          <>
            <SourceIcon kind={local && !file ? "workspace_file" : kind} name={name} />
            <span className={styles.name} dir="auto">
              {label}
            </span>
            {marker && (
              <span className={styles.marker} data-price={price ? "" : undefined}>
                {marker}
              </span>
            )}
            {url && <CardIcon name="open" />}
          </>
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
          <div key={index}>
            <div className={styles.rail}>
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.origin}
                  title={tooltip}
                  aria-label={t(`chat.followUp.card.${link}`) + " · " + label}
                >
                  {content}
                </a>
              ) : (
                <span className={styles.origin} title={tooltip}>
                  {content}
                </span>
              )}
              {local && name && (
                <button className={styles.pathCopy} type="button" onClick={() => void copy(name)}>
                  <CardIcon name="copy" />
                  {t("chat.followUp.card.copyPath")}
                </button>
              )}
            </div>
            {detail && (!price || /疑似异常标价/u.test(detail)) && (
              <div className={styles.detail} dir="auto">
                {detail}
              </div>
            )}
          </div>
        );
      })}
      {record && details.watchId && scope && (
        <Observation id={details.watchId} kind={kind} scope={scope} />
      )}
    </section>
  );
}
