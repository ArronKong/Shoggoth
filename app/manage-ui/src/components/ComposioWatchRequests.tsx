import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  cancelComposioWatchCard,
  formatMcpError,
  listComposioWatchCards,
  startComposioWatchCard,
  type ComposioWatchCard,
} from "../api/mcpConnectors";
import McpConnectorIcon from "./ChatConnectorIcon";
import McpConnectionRequests from "./McpConnectionRequests";
import s from "../pages/ConnectorsPage.module.css";

export default function ChatConnectionRequests({
  backendId,
  agentId,
  sessionKey,
  visible,
}: {
  backendId: string;
  agentId: string;
  sessionKey: string;
  visible: boolean;
}) {
  return (
    <>
      {backendId === "shoggoth" && (
        <ComposioWatchRequests agentId={agentId} sessionKey={sessionKey} visible={visible} />
      )}
      <McpConnectionRequests
        backendId={backendId}
        agentId={agentId}
        sessionKey={sessionKey}
        visible={visible}
      />
    </>
  );
}

function ComposioWatchRequests({
  agentId,
  sessionKey,
  visible,
}: {
  agentId: string;
  sessionKey: string;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t(`mcpConnectors.composioWatch.${key}`);
  const owner = { backendId: "shoggoth" as const, agentId, sessionKey };
  const [items, setItems] = useState<ComposioWatchCard[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const mutation = useRef<string | null>(null);
  const started = useRef(new Set<string>());
  const lastOpened = useRef(new Map<string, string>());

  function openAuthorization(card: ComposioWatchCard) {
    if (!card.authorizationUrl) return;
    lastOpened.current.set(card.setupId, card.authorizationUrl);
    window.open(card.authorizationUrl, "_blank", "noopener,noreferrer");
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    setItems([]);
    setBusyId(null);
    setErrors({});
    setChoices({});
    started.current.clear();
    lastOpened.current.clear();
    if (!visible || !sessionKey || !agentId) return;
    const controller = new AbortController();
    active.current = controller;
    let reading = false;
    const load = async () => {
      if (reading || mutation.current || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const result = await listComposioWatchCards(owner, controller.signal);
        if (controller.signal.aborted || mutation.current) return;
        setItems(result.items);
        for (const card of result.items) {
          if (
            card.authorizationUrl &&
            started.current.has(card.setupId) &&
            lastOpened.current.get(card.setupId) !== card.authorizationUrl
          )
            openAuthorization(card);
        }
      } catch {
        // This optional chat surface does not affect the rest of the conversation.
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    const onVisible = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      active.current = null;
      mutation.current = null;
    };
  }, [agentId, sessionKey, visible]);

  async function update(card: ComposioWatchCard, cancel = false) {
    const controller = active.current;
    if (!controller || mutation.current) return;
    const { setupId } = card;
    mutation.current = setupId;
    setBusyId(setupId);
    setErrors((current) => ({ ...current, [setupId]: "" }));
    try {
      if (cancel) {
        await cancelComposioWatchCard({ ...owner, setupId });
        if (!controller.signal.aborted)
          setItems((current) => current.filter((item) => item.setupId !== setupId));
      } else {
        const account = selectedAccount(card);
        if (card.status === "chooseAccount" && !account) return;
        const next = await startComposioWatchCard({
          ...owner,
          setupId,
          ...(account && { accountId: account.id }),
        });
        if (controller.signal.aborted) return;
        started.current.add(setupId);
        setItems((current) =>
          next.status === "continued"
            ? current.filter((item) => item.setupId !== setupId)
            : current.map((item) => (item.setupId === setupId ? next : item)),
        );
        openAuthorization(next);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setErrors((current) => ({ ...current, [setupId]: formatMcpError(error, t) }));
    } finally {
      if (!controller.signal.aborted) {
        mutation.current = null;
        setBusyId(null);
      }
    }
  }

  function selectedAccount(card: ComposioWatchCard) {
    if (card.status !== "chooseAccount") return;
    if (card.toolkit === "agently-mail" && card.accounts?.length === 1) return card.accounts[0];
    return card.accounts?.find((account) => account.id === choices[card.setupId]);
  }

  if (!visible || !items.length) return null;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
    <div className={s.requestList} data-composio-watch-requests aria-label={tr("title")}>
      {items.map((card) => {
        const mail = card.toolkit === "agently-mail";
        const name = mail ? "Agent Mail" : card.toolkit === "gmail" ? "Gmail" : "GitHub";
        const choosing = card.status === "chooseAccount";
        const account = selectedAccount(card);
        const single = mail && card.accounts?.length === 1;
        const connecting = card.status === "connecting" || card.status === "continuing";
        const error =
          errors[card.setupId] ||
          (mail && card.errorCode === "MCP_REQUEST_ACCESS_DENIED"
            ? tr("mailUnavailable")
            : card.errorCode && formatMcpError({ code: card.errorCode }, t));
        const action =
          card.status === "ready"
            ? "connect"
            : card.status === "failed"
              ? "retry"
              : choosing
                ? mail
                  ? "allowMail"
                  : "useAccount"
                : card.authorizationUrl
                  ? "openBrowser"
                  : null;
        return (
          <section key={card.setupId} className={`${s.requestCard} ${s.requestConnection}`}>
            <McpConnectorIcon name={name} identity={card.toolkit} iconId={card.toolkit} />
            <div className={s.requestIdentity}>
              <h3>{t("mcpConnectors.composioWatch.accountTitle", { name })}</h3>
              {choosing && single && <bdi>{account?.name}</bdi>}
              <p role="status">
                {tr(
                  choosing && mail
                    ? card.accounts?.length
                      ? "mailEvents"
                      : "mailUnavailable"
                    : card.status,
                )}
              </p>
            </div>
            <div className={s.requestActions}>
              {action && (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={Boolean(busyId) || (choosing && !account)}
                  onClick={() =>
                    card.authorizationUrl ? openAuthorization(card) : void update(card)
                  }
                >
                  {tr(busyId === card.setupId ? "connecting" : action)}
                </button>
              )}
              {!connecting && (
                <button
                  type="button"
                  className={s.textButton}
                  disabled={Boolean(busyId)}
                  onClick={() => void update(card, true)}
                >
                  {tr("cancel")}
                </button>
              )}
            </div>
            {choosing && !single && !!card.accounts?.length && (
              <label className={`${s.field} ${s.requestError}`}>
                <span>{tr("account")}</span>
                <select
                  value={account?.id || ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setChoices((current) => ({ ...current, [card.setupId]: value }));
                  }}
                >
                  <option value="" disabled>
                    {tr("chooseAccount")}
                  </option>
                  {card.accounts?.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {error && (
              <p className={`${s.error} ${s.requestError}`} role="alert">
                {error}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
