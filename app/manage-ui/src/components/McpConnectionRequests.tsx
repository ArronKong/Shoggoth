import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  completeMcpRequest,
  listMcpConnectors,
  listMcpRequests,
  MCP_CHANGE_EVENT,
  formatMcpError,
  searchMcpRegistry,
  type McpConnectionRequest,
  type McpRegistryItem,
  type McpServer,
} from "../api/mcpConnectors";
import {
  mcpRecommendationText,
  mcpRecommendationForTarget,
  mcpRemoteUrlsMatch,
  mcpRequestFields,
  mcpRequestStatus,
  type McpRecommendation,
} from "../lib/mcpConnectorUi";
import { mcpBrandId, mcpConnectorName, mcpRegistrySummary } from "../lib/mcpRecommendationCatalog";
import { useStickyState } from "../lib/useStickyState";
import { usePendingConnectors } from "../lib/usePendingConnectors";
import featuredPresets from "../../../agent-service/data/mcp-featured-presets.json";
import McpConnectorIcon from "./ChatConnectorIcon";
import Modal from "./Modal";
import s from "../pages/ConnectorsPage.module.css";

const McpConnectorDialog = lazy(() => import("../pages/McpConnectorDialog"));

type ConnectionDialog = {
  item?: McpRegistryItem;
  recommendation?: McpRecommendation;
  initialUrl?: string;
  servers: McpServer[];
  serverId?: string;
};
type SetupDialog = { serverId: string; completeOnReady: boolean };
const MAX_DISMISSED_REQUESTS = 512;
const recommendations = featuredPresets as McpRecommendation[];
const recommendationForRequest = (request: McpConnectionRequest) =>
  mcpRecommendationForTarget(recommendations, {
    registryName: request.registryName,
    catalogId: request.registryName ? mcpBrandId(request.registryName) : undefined,
    url: request.url,
  });

function isPendingRequest(request: McpConnectionRequest): boolean {
  return (
    mcpRequestStatus(request) === "pending" &&
    request.continuation !== "scheduled" &&
    request.continuation !== "unknown"
  );
}

function needsConnectorSetup(server: McpServer): boolean {
  return server.status !== "ready" && server.status !== "checking";
}

function matchesConnection(request: McpConnectionRequest, server: McpServer): boolean {
  if (request.registryName)
    return server.source.kind === "registry" && server.source.registryName === request.registryName;
  if (!request.url || server.transport.kind !== "remote") return false;
  // Request URLs use the Service's public endpoint identity.
  const url = new URL(server.transport.url);
  url.search = "";
  url.hash = "";
  return url.href === request.url;
}

function DismissRequestButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={s.requestDismiss}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="m4 4 8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

// Credentials stay in the mounted forms and are never included in chat messages.
export default function McpConnectionRequests({
  backendId,
  agentId,
  sessionKey,
  visible = true,
  group = false,
}: {
  backendId: string;
  agentId: string;
  sessionKey: string;
  visible?: boolean;
  group?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const tr = (key: string) => t(`mcpConnectors.${key}`);
  const language = i18n?.resolvedLanguage || i18n?.language;
  const pending = usePendingConnectors();
  const [items, setItems] = useState<McpConnectionRequest[]>([]);
  const [dismissedIds, setDismissedIds] = useStickyState<string[]>(
    "chat.dismissedMcpConnectionRequests",
    [],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [servers, setServers] = useState<McpServer[]>([]);
  const [connection, setConnection] = useState<ConnectionDialog | null>(null);
  const [setupDialog, setSetupDialog] = useState<SetupDialog | null>(null);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const scope = `${backendId}:${agentId}:${sessionKey}`;
  const activeScope = useRef<string | null>(null);
  activeScope.current = visible && !group ? scope : null;
  const requestPoll = useRef<AbortController | null>(null);
  const lookup = useRef<AbortController | null>(null);
  const completing = useRef<object | null>(null);
  const pendingItems = items.filter(
    (item) => isPendingRequest(item) && !dismissedIds.includes(item.requestId),
  );
  const setupTargets = (item: McpConnectionRequest) =>
    servers.filter((server) => item.serverIds?.includes(server.id));
  const visibleItems = pendingItems.filter(
    (item) => item.kind !== "setup" || setupTargets(item).some(needsConnectorSetup),
  );
  const request = pendingItems.find((item) => item.requestId === selectedId);
  const selectedTargets = request?.kind === "setup" && setupDialog ? setupTargets(request) : [];
  const setupServer = selectedTargets.find((server) => server.id === setupDialog?.serverId);
  const activeConnection = request?.kind === "connection" ? connection : null;
  const activeServer = activeConnection?.servers.find(
    (server) => server.id === activeConnection.serverId,
  );
  const activeRecommendation = activeServer
    ? mcpRecommendationForTarget(recommendations, {
        server: activeServer,
        catalogId:
          activeServer.source?.kind === "registry"
            ? mcpBrandId(activeServer.source.registryName)
            : undefined,
      })
    : activeConnection?.recommendation;
  const pendingKey = activeConnection?.item
    ? `registry:${activeConnection.item.registryName}`
    : activeRecommendation
      ? `preset:${activeRecommendation.id}`
      : undefined;

  const closeRequest = useCallback(() => {
    lookup.current?.abort();
    lookup.current = null;
    setOpening(false);
    setSelectedId(null);
    setValues({});
    setConnection(null);
    setSetupDialog(null);
    setError("");
  }, []);
  const dismissRequest = (requestId: string) => {
    setDismissedIds((ids) => [...ids, requestId].slice(-MAX_DISMISSED_REQUESTS));
    if (selectedId === requestId) closeRequest();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    setItems([]);
    setServers([]);
  }, [scope]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    closeRequest();
    setBusy(false);
    return () => {
      lookup.current?.abort();
      lookup.current = null;
      completing.current = null;
    };
  }, [scope, visible, group, closeRequest]);
  useEffect(() => {
    if (selectedId && !request) closeRequest();
  }, [selectedId, request, closeRequest]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!visible || group || !sessionKey || !agentId) return;
    const controller = new AbortController();
    requestPoll.current = controller;
    let pending = false;
    const load = async () => {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const result = await listMcpRequests({ backendId, agentId, sessionKey }, controller.signal);
        if (controller.signal.aborted) return;
        setItems(result.items);
        if (result.items.some((item) => item.kind === "setup" && isPendingRequest(item))) {
          const installed = await listMcpConnectors(controller.signal);
          if (!controller.signal.aborted) setServers(installed.servers);
        }
      } catch {
        // Chat remains usable when the local management plane is unavailable.
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    const changed = () => void load();
    window.addEventListener(MCP_CHANGE_EVENT, changed);
    return () => {
      controller.abort();
      requestPoll.current = null;
      clearInterval(timer);
      window.removeEventListener(MCP_CHANGE_EVENT, changed);
    };
  }, [scope, visible, group, reload]);

  const openRequest = (item: McpConnectionRequest) => {
    setSelectedId(item.requestId);
    setValues({});
    setError("");
  };
  const openSetup = (item: McpConnectionRequest, serverId: string, completeOnReady = false) => {
    if (lookup.current || completing.current || activeScope.current !== scope) return;
    openRequest(item);
    setSetupDialog({ serverId, completeOnReady });
  };
  const openConnection = async (value: McpConnectionRequest) => {
    if (lookup.current || completing.current || activeScope.current !== scope) return;
    const controller = new AbortController();
    lookup.current = controller;
    openRequest(value);
    setOpening(true);
    try {
      const installed = await listMcpConnectors(controller.signal);
      const recommendation = recommendationForRequest(value);
      const catalogAlias =
        !!value.registryName && recommendation?.registryAliases?.includes(value.registryName);
      const matches = installed.servers.filter((server) =>
        catalogAlias
          ? server.source.kind === "custom" &&
            server.transport.kind === "remote" &&
            server.transport.protocol === "streamable-http" &&
            mcpRemoteUrlsMatch(server.transport.url, recommendation?.url)
          : matchesConnection(value, server),
      );
      let item: McpRegistryItem | undefined;
      if (!matches.length && value.registryName && !catalogAlias) {
        const page = await searchMcpRegistry(value.registryName, undefined, controller.signal);
        item = page.items.find((entry) => entry.registryName === value.registryName);
        if (!item) throw { code: "MCP_REGISTRY_ENTRY_UNAVAILABLE" };
      }
      if (!controller.signal.aborted && activeScope.current === scope) {
        setConnection({
          item,
          recommendation,
          initialUrl: value.url || recommendation?.url,
          servers: matches,
          serverId: matches[0]?.id,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted && activeScope.current === scope)
        setError(formatMcpError(error, t));
    } finally {
      if (lookup.current === controller) {
        lookup.current = null;
        setOpening(false);
      }
    }
  };
  const complete = async (serverId = request?.serverId || undefined) => {
    if (!request || completing.current || activeScope.current !== scope) return;
    const ticket = {};
    completing.current = ticket;
    const isCurrent = () => completing.current === ticket && activeScope.current === scope;
    setBusy(true);
    setError("");
    try {
      const result = await completeMcpRequest({
        requestId: request.requestId,
        ...(serverId && request.kind !== "setup" ? { serverId } : {}),
        ...(request.kind === "secret" ? { fields: mcpRequestFields(request, values) } : {}),
      });
      if (isCurrent()) {
        if (result.status === "completed") {
          requestPoll.current?.abort();
          setItems((current) => current.filter((item) => item.requestId !== request.requestId));
        }
        closeRequest();
        setReload((value) => value + 1);
      }
    } catch (error) {
      if (isCurrent()) setError(formatMcpError(error, t));
    } finally {
      if (isCurrent()) {
        completing.current = null;
        setBusy(false);
      }
    }
  };

  if (!visible) return null;
  if (group)
    return (
      <div className={s.requestList} role="note">
        <p>{tr("privateOnly")}</p>
      </div>
    );
  if (!visibleItems.length && !request) return null;
  const cards = visibleItems.map((item) => {
    if (item.kind === "connection") {
      const identity = item.registryName || item.url || item.title;
      const recommendation = recommendationForRequest(item);
      const summary = item.registryName ? mcpRegistrySummary(item.registryName) : undefined;
      const name = mcpConnectorName(
        recommendation?.id || identity,
        recommendation?.name || summary?.name || item.title,
      );
      const description = recommendation
        ? mcpRecommendationText(recommendation.description, language)
        : summary
          ? mcpRecommendationText(summary.description, language)
          : item.purpose;
      const current = item.requestId === selectedId;
      const dismissLabel = t("mcpConnectors.requestDismiss", { name });
      return (
        <section className={`${s.requestCard} ${s.requestConnection}`} key={item.requestId}>
          <McpConnectorIcon
            name={name}
            identity={identity}
            iconId={recommendation?.id || summary?.iconId}
          />
          <div className={s.requestIdentity}>
            <h3>{name}</h3>
            <p title={recommendation || summary ? item.purpose : undefined}>{description}</p>
          </div>
          <div className={s.requestActions}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={opening || busy}
              title={t("mcpConnectors.expires", {
                time: new Date(item.expiresAt).toLocaleString(),
              })}
              onClick={() => void openConnection(item)}
            >
              {tr(current && opening ? "loading" : "add")}
            </button>
            <DismissRequestButton
              label={dismissLabel}
              onClick={() => dismissRequest(item.requestId)}
            />
          </div>
          {current && !activeConnection && error && (
            <p className={`${s.error} ${s.requestError}`} role="alert">
              {error}
            </p>
          )}
        </section>
      );
    }

    if (item.kind === "setup") {
      const targets = setupTargets(item).filter(needsConnectorSetup);
      const primary = targets.find((server) => server.id === item.serverId) ?? targets[0];
      const single = item.serverIds?.length === 1 ? targets[0] : undefined;
      const identity =
        single?.source?.kind === "registry" ? single.source.registryName : item.title;
      const name = mcpConnectorName(identity, single?.name || item.title);
      const detailsLabel = t("mcpConnectors.requestDetails", { name });
      const description = single ? tr(`statuses.${single.status}`) : tr("setupWaiting");
      const setupAction = (server: McpServer) => {
        if (server.status !== "signedOut" && server.status !== "needsSetup") return null;
        return (
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={opening || busy}
            onClick={() => openSetup(item, server.id, true)}
          >
            {tr(server.status === "signedOut" ? "signin" : "requestSecret")}
          </button>
        );
      };
      return (
        <section
          className={`${s.requestCard} ${s.requestConnection} ${s.requestSetup}`}
          key={item.requestId}
        >
          {primary && (
            <button
              type="button"
              className={s.requestOpen}
              aria-haspopup="dialog"
              disabled={opening || busy}
              aria-label={detailsLabel}
              title={detailsLabel}
              onClick={() => openSetup(item, primary.id)}
            />
          )}
          <McpConnectorIcon name={name} identity={identity} />
          <div className={s.requestIdentity}>
            <h3 title={name}>{name}</h3>
            <p title={description}>{description}</p>
          </div>
          <div className={s.requestActions}>
            {single && setupAction(single)}
            <DismissRequestButton
              label={t("mcpConnectors.requestDismiss", { name })}
              onClick={() => dismissRequest(item.requestId)}
            />
          </div>
          {!single && (
            <div className={s.requestServices}>
              {targets.map((server) => {
                const label = `${server.name} · ${tr(`statuses.${server.status}`)}`;
                return (
                  <div key={server.id} className={s.requestService}>
                    <span title={label}>{label}</span>
                    {setupAction(server)}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      );
    }

    return (
      <section className={s.requestCard} key={item.requestId}>
        <h3>{item.title}</h3>
        <p>{item.purpose}</p>
        <p className={s.muted}>
          {t("mcpConnectors.expires", { time: new Date(item.expiresAt).toLocaleString() })}
        </p>
        <button
          type="button"
          className={s.button}
          disabled={opening || busy}
          onClick={() => openRequest(item)}
        >
          {tr("requestSecret")}
        </button>
      </section>
    );
  });
  return (
    <>
      {cards.length > 0 && (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: preserve baseline ARIA attribute
        <div className={s.requestList} data-mcp-connection-requests aria-label={tr("request")}>
          {cards}
        </div>
      )}
      <Modal
        open={request?.kind === "secret"}
        onClose={() => {
          if (!busy) closeRequest();
        }}
        dismissible={!busy}
        title={request?.title || tr("request")}
        width={600}
        className={s.modal}
      >
        <div className={s.detail}>
          <p>{request?.purpose}</p>
          <p className={s.muted}>{tr("secretsHint")}</p>
          <div className={s.fields}>
            {request?.requiredFields.map((field) => {
              const key = `${field.kind}:${field.name}`;
              return (
                <label className={s.field} key={key}>
                  <span>{field.label}</span>
                  <input
                    className={s.requestSecretInput}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                    value={values[key] || ""}
                    onChange={(event) =>
                      setValues((previous) => ({ ...previous, [key]: event.target.value }))
                    }
                  />
                </label>
              );
            })}
          </div>
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
          <div className={s.actions}>
            <button
              type="button"
              className="btn-dark btn-sm"
              disabled={busy}
              onClick={() => void complete()}
            >
              {tr(busy ? "working" : "finish")}
            </button>
          </div>
        </div>
      </Modal>
      {(activeConnection || (setupDialog && setupServer)) && (
        <Suspense
          fallback={
            <Modal open title={request?.title} onClose={closeRequest}>
              <p role="status">{t("common.loading")}</p>
            </Modal>
          }
        >
          {activeConnection && (
            <McpConnectorDialog
              key={`${selectedId}:${activeConnection.serverId || "new"}`}
              server={activeServer}
              recommendation={activeRecommendation}
              item={activeConnection.item}
              initialUrl={activeConnection.initialUrl}
              catalogEntry={!!pendingKey}
              pending={!!pendingKey && pending.ids.includes(pendingKey)}
              autoAdd={!!pendingKey}
              onStage={pendingKey ? () => pending.add(pendingKey) : undefined}
              onUnstage={pendingKey ? () => pending.remove(pendingKey) : undefined}
              connectionRequest={{
                busy,
                error,
                servers: activeConnection.servers,
                onSelect: (serverId) => {
                  setError("");
                  setConnection({ ...activeConnection, serverId });
                },
              }}
              onClose={closeRequest}
              onChanged={() => setReload((value) => value + 1)}
              onReady={(server) => void complete(server.id)}
            />
          )}
          {setupDialog && setupServer && (
            <McpConnectorDialog
              key={`${selectedId}:${setupServer.id}`}
              server={setupServer}
              serverSelection={
                !setupDialog.completeOnReady && selectedTargets.length > 1
                  ? {
                      servers: selectedTargets,
                      onSelect: (serverId) => setSetupDialog({ ...setupDialog, serverId }),
                    }
                  : undefined
              }
              onClose={closeRequest}
              onChanged={() => setReload((value) => value + 1)}
              onReady={setupDialog.completeOnReady ? () => void complete() : undefined}
            />
          )}
        </Suspense>
      )}
    </>
  );
}
