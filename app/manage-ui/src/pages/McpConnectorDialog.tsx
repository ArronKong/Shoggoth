import {
  measureTelemetry,
  retainTelemetryOperation,
  startTelemetryOperation,
  useTelemetryOperations,
} from "../lib/productTelemetry";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Modal from "../components/Modal";
import McpConnectorIcon from "../components/McpConnectorIcon";
import ConnectorTools from "../components/ConnectorTools";
import {
  ConnectorConnectionHeading,
  ConnectorFooter,
  ConnectorInfo,
} from "../components/ConnectorDetails";
import { useConfirm } from "../components/ui";
import {
  getGoogleWorkspaceStatus,
  changeGoogleWorkspaceSetup,
  type GoogleWorkspaceStatus,
  addMcpConnector,
  cancelMcpSignIn,
  getMcpSignIn,
  getMcpOAuthInfo,
  importMcpConnectors,
  listMcpConnectors,
  formatMcpError,
  searchMcpRegistry,
  removeMcpConnector,
  rebindMcpConnector,
  saveMcpCredentials,
  startMcpSignIn,
  updateMcpConnector,
  verifyMcpConnector,
  type McpFields,
  type McpMutation,
  type McpRegistryItem,
  type McpServer,
  type McpSignIn,
  type McpSetupField,
  type McpTransport,
} from "../api/mcpConnectors";
import {
  FIGMA_DESKTOP_URL,
  FIGMA_REGISTRY_NAME,
  isFigmaDesktopConnector,
  mcpFieldsFromInputs,
  parseMcpArguments,
  mcpRecommendationText,
  mcpRemoteUrlsMatch,
  mcpRecommendationPackageTransport,
  mcpRecommendationMatchesServer,
  mcpRecommendationForTarget,
  mcpServiceGroupEndpoints,
  mcpServiceGroupSummary,
  type McpRecommendation,
} from "../lib/mcpConnectorUi";
import {
  mcpBrandId,
  mcpConnectorDeveloper,
  mcpConnectorName,
  mcpOfficialSkillBrand,
  mcpRegistrySummary,
} from "../lib/mcpRecommendationCatalog";
import featuredPresets from "../../../agent-service/data/mcp-featured-presets.json";
import bridgeVersions from "../../../agent-service/data/mcp-bundled-bridge-versions.json";
import s from "./ConnectorsPage.module.css";
import flightawarePolicy from "../../../core/flightaware-connector-policy.json";

function InlineFrame({ children }: { children?: ReactNode }) {
  return <div>{children}</div>;
}

const googleWorkspaceCopy = {
  "zh-CN": {
    personal: "打开 Google 个人模式",
    createClient: "在 Google 创建个人客户端并下载 JSON，然后回到这里选择文件。",
    import: "选择 JSON 并登录",
    login: "登录 Google",
    authorizeWrite: "授权读写权限",
    readOnly: "首次登录申请只读权限。",
    sharedClient: "已找到共用的 Google OAuth 客户端，可以直接登录授权。",
    replaceClient: "更换客户端 JSON",
    install: "重试安装",
    installing: "正在安装 Google Workspace CLI…",
    choosingFile: "请选择从 Google 下载的 JSON 文件。",
    signingIn: "正在准备 Google 授权…",
    waitingForConsent: "请在浏览器完成 Google 授权。授权后会自动连接。",
    signedIn: "已检测到本机的 Google 授权。",
    checking: "正在连接 Google Workspace…",
    gmailSendMissing:
      "已登录 Google，尚未授权 Gmail 发信。如需发信，请在「其他设置」中选择「授权读写权限」。",
    advanced: "其他设置",
    enable: "在 Google Cloud 启用全部 17 个 API",
    check: "重新检测并连接",
    errors: {
      GOOGLE_WORKSPACE_CLIENT_INVALID: "请选择 Google 个人模式下载的桌面客户端 JSON 文件。",
      GOOGLE_WORKSPACE_CLIENT_REQUIRED: "请先导入 Google 个人模式的 JSON 文件。",
      GOOGLE_WORKSPACE_INSTALL_FAILED: "安装 Google Workspace CLI 失败。请检查网络后重试。",
      GOOGLE_WORKSPACE_DESKTOP_REQUIRED: "请在 Shoggoth 桌面 App 中完成连接。",
      GOOGLE_WORKSPACE_BUSY: "正在处理上一次请求。",
      GOOGLE_WORKSPACE_SIGNIN_FAILED: "Google 授权未完成。请重试，并在打开的浏览器中完成授权。",
      GOOGLE_WORKSPACE_SIGNIN_TIMEOUT: "Google 授权超时。请重新登录。",
      GOOGLE_WORKSPACE_SIGNIN_DENIED: "Google 授权已拒绝。可以重新登录。",
      GOOGLE_WORKSPACE_BROWSER_FAILED: "无法打开系统浏览器。请确认默认浏览器可用后重试。",
      GOOGLE_WORKSPACE_CONNECT_FAILED: "Google 已授权。请重新检测连接。",
    },
  },
  en: {
    personal: "Open Google Personal mode",
    createClient:
      "Create a personal client in Google and download the JSON, then return here to select it.",
    import: "Select JSON and sign in",
    login: "Sign in with Google",
    authorizeWrite: "Authorize write access",
    readOnly: "First sign-in requests read-only access.",
    sharedClient: "A shared Google OAuth client is available. Sign in to grant access.",
    replaceClient: "Replace client JSON",
    install: "Retry installation",
    installing: "Installing Google Workspace CLI…",
    choosingFile: "Select the JSON file you downloaded from Google.",
    signingIn: "Preparing Google authorization…",
    waitingForConsent: "Finish authorization in your browser. Shoggoth will connect automatically.",
    signedIn: "A local Google authorization was found.",
    checking: "Connecting Google Workspace…",
    gmailSendMissing:
      "Signed in to Google. To send email with Gmail, choose “Authorize write access” under “More settings”.",
    advanced: "More settings",
    enable: "Enable all 17 APIs in Google Cloud",
    check: "Check and connect again",
    errors: {
      GOOGLE_WORKSPACE_CLIENT_INVALID:
        "Select the desktop client JSON downloaded from Google Personal mode.",
      GOOGLE_WORKSPACE_CLIENT_REQUIRED: "Import your Google Personal mode JSON file first.",
      GOOGLE_WORKSPACE_INSTALL_FAILED:
        "Could not install Google Workspace CLI. Check your network and try again.",
      GOOGLE_WORKSPACE_DESKTOP_REQUIRED: "Complete this connection in the Shoggoth desktop app.",
      GOOGLE_WORKSPACE_BUSY: "The previous request is still in progress.",
      GOOGLE_WORKSPACE_SIGNIN_FAILED:
        "Google authorization did not complete. Try again and finish in your browser.",
      GOOGLE_WORKSPACE_SIGNIN_TIMEOUT: "Google authorization timed out. Sign in again.",
      GOOGLE_WORKSPACE_SIGNIN_DENIED: "Google authorization was declined. You can sign in again.",
      GOOGLE_WORKSPACE_BROWSER_FAILED:
        "Could not open the system browser. Check your default browser and try again.",
      GOOGLE_WORKSPACE_CONNECT_FAILED: "Google authorized access. Check the connection again.",
    },
  },
};
type GoogleWorkspaceAction = Parameters<typeof changeGoogleWorkspaceSetup>[0];

async function readGeminiNotebookClient(file: File): Promise<McpFields["oauthClient"]> {
  if (!file.size || file.size > 64 * 1024) return;
  try {
    const { installed } = JSON.parse((await file.text()).replace(/^\uFEFF/u, ""));
    if (
      typeof installed?.client_id !== "string" ||
      !/^[0-9A-Za-z_-]{1,180}\.apps\.googleusercontent\.com$/u.test(installed.client_id)
    )
      return;
    const secret = installed.client_secret;
    if (secret !== undefined && (typeof secret !== "string" || !/^[!-~]{1,512}$/u.test(secret)))
      return;
    // The connector owns the endpoints and callback. The file supplies only these two fields.
    return { clientId: installed.client_id, ...(secret ? { clientSecret: secret } : {}) };
  } catch {
    return;
  }
}

function GoogleWorkspaceSetup({
  locked,
  connectOnOpen,
  connect,
}: {
  locked: boolean;
  connectOnOpen: boolean;
  connect: (verify?: boolean) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const copy =
    googleWorkspaceCopy[(i18n.resolvedLanguage || i18n.language).startsWith("zh") ? "zh-CN" : "en"];
  const tr = (key: Exclude<keyof typeof copy, "errors">) =>
    t(`mcpConnectors.googleWorkspace.${key}`, { defaultValue: copy[key] });
  const [status, setStatus] = useState<GoogleWorkspaceStatus>();
  const [error, setError] = useState<unknown>(),
    [opening, setOpening] = useState(false),
    [refresh, setRefresh] = useState(0);
  const attemptedInstall = useRef(false),
    attemptedConnect = useRef(false),
    requesting = useRef(false),
    alive = useRef(true);
  const connectRef = useRef(connect);
  connectRef.current = connect;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { state, phase, configured, errorCode, enableApisUrl, workspaceNeedsSetup } = status || {};
  const start = async (action: GoogleWorkspaceAction) => {
    if (requesting.current) return;
    requesting.current = true;
    setOpening(true);
    setError(undefined);
    try {
      if (state === "signedOut" && (action === "import" || action === "login"))
        await connectRef.current(false);
      if (!alive.current) return;
      const result = await changeGoogleWorkspaceSetup(action);
      if (alive.current)
        setStatus(
          (previous) => previous && { ...previous, phase: result.phase, errorCode: undefined },
        );
    } catch (cause) {
      if (alive.current) setError(cause);
    } finally {
      requesting.current = false;
      if (alive.current) {
        setOpening(false);
        setRefresh((value) => value + 1);
      }
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const controller = new AbortController();
    let checking = false;
    const check = async () => {
      if (checking || controller.signal.aborted || requesting.current) return;
      checking = true;
      try {
        const result = await getGoogleWorkspaceStatus(controller.signal);
        if (!controller.signal.aborted && !requesting.current) setStatus(result);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause);
      } finally {
        checking = false;
      }
    };
    void check();
    window.addEventListener("focus", check);
    const timer = phase ? setInterval(check, 1500) : undefined;
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [phase, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (locked || opening || phase || !connectOnOpen) return;
    if (state === "missing" && !errorCode && !attemptedInstall.current) {
      attemptedInstall.current = true;
      void start("install");
    } else if (state === "signedIn" && !attemptedConnect.current) {
      attemptedConnect.current = true;
      void connectRef.current();
    }
  }, [state, phase, errorCode, locked, opening, connectOnOpen]);

  const problem = error || (errorCode && { code: errorCode });
  const code = (problem as { code?: keyof typeof copy.errors } | undefined)?.code;
  const hint = phase
    ? tr(phase)
    : state === "signedIn"
      ? tr(locked ? "checking" : status?.gmailSendMissing ? "gmailSendMissing" : "signedIn")
      : undefined;
  const personal = (
    <a
      href="https://console.cloud.google.com/auth/overview/personal?apis=ws%2Cwsmcp%2Ctasksmcp&amp;clientType=desktop&amp;isAgent=true"
      target="_blank"
      rel="noreferrer"
    >
      {tr("personal")}
    </a>
  );
  const disabled = locked || opening || !!phase;
  return (
    <div className={s.desktopConnection}>
      {!state && !problem && (
        <p className={s.muted} role="status">
          {t("mcpConnectors.loading")}
        </p>
      )}
      {hint && (
        <p className={s.muted} role="status">
          {hint}
        </p>
      )}
      {!phase &&
        state === "missing" &&
        (problem || !connectOnOpen ? (
          <button
            type="button"
            className="btn-dark btn-sm"
            disabled={disabled}
            onClick={() => void start("install")}
          >
            {tr("install")}
          </button>
        ) : (
          <p className={s.muted} role="status">
            {tr("installing")}
          </p>
        ))}
      {!phase && state === "signedOut" && (
        <>
          {!configured && (
            <p>
              {tr("createClient")} {personal}
            </p>
          )}
          {workspaceNeedsSetup && <p className={s.muted}>{tr("sharedClient")}</p>}
          <div className={s.actions}>
            <button
              type="button"
              className="btn-dark btn-sm"
              disabled={disabled}
              onClick={() => void start(configured ? "login" : "import")}
            >
              {tr(configured ? "login" : "import")}
            </button>
            <span className={s.muted}>{tr("readOnly")}</span>
          </div>
        </>
      )}
      {(phase === "signingIn" || phase === "waitingForConsent") && (
        <button
          type="button"
          className={s.textButton}
          disabled={opening}
          onClick={() => void start("cancel")}
        >
          {t("mcpConnectors.cancelSignin")}
        </button>
      )}
      {!phase && state && state !== "missing" && (
        <details className={s.clientSetup}>
          <summary>{tr("advanced")}</summary>
          <div className={s.actions}>
            {state === "signedIn" ? (
              <>
                <button
                  type="button"
                  className={s.textButton}
                  disabled={disabled}
                  onClick={() => void start("authorizeWrite")}
                >
                  {tr("authorizeWrite")}
                </button>
                <button
                  type="button"
                  className={s.textButton}
                  disabled={disabled}
                  onClick={() => void start("import")}
                >
                  {tr("replaceClient")}
                </button>
              </>
            ) : (
              configured && (
                <>
                  {personal}
                  <button
                    type="button"
                    className={s.textButton}
                    disabled={disabled}
                    onClick={() => void start("import")}
                  >
                    {tr("import")}
                  </button>
                </>
              )
            )}
            {enableApisUrl && (
              <a href={enableApisUrl} target="_blank" rel="noreferrer">
                {tr("enable")}
              </a>
            )}
          </div>
        </details>
      )}
      {!phase && (state === "signedIn" || problem) && (
        <button
          type="button"
          className={s.textButton}
          disabled={disabled}
          onClick={() => {
            setError(undefined);
            setRefresh((value) => value + 1);
            if (state === "signedIn") void connectRef.current();
          }}
        >
          {tr("check")}
        </button>
      )}
      {problem && (
        <p className={s.error} role="alert">
          {code && Object.hasOwn(copy.errors, code)
            ? copy.errors[code]
            : formatMcpError(problem, t)}
        </p>
      )}
    </div>
  );
}

function McpServiceGroupDialog({
  recommendation,
  server,
  initialUrl,
  catalogEntry,
  pending,
  autoAdd,
  onStage,
  onUnstage,
  onClose,
  onChanged,
  onReady,
  connectionRequest,
}: McpConnectorDialogProps & { recommendation: McpRecommendation }) {
  const { t, i18n } = useTranslation(),
    confirm = useConfirm();
  const tr = (key: string) => t(`mcpConnectors.${key}`),
    language = i18n?.resolvedLanguage || i18n?.language || "en";
  const displayName = mcpConnectorName(recommendation.id, recommendation.name);
  const endpoints = mcpServiceGroupEndpoints(recommendation);
  const [servers, setServers] = useState<McpServer[]>(server ? [server] : []),
    [loaded, setLoaded] = useState(false);
  const [added, setAdded] = useState(!!pending),
    [editing, setEditing] = useState(false),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [loadError, setLoadError] = useState("");
  const [accessToken, setAccessToken] = useState(""),
    [values, setValues] = useState<Record<string, string>>({}),
    [showSecrets, setShowSecrets] = useState(false);
  const [selected, setSelected] = useState<McpServer>();
  const mounted = useRef(true),
    actionLock = useRef(false),
    readGeneration = useRef(0),
    initialAdd = useRef(false);
  const summary = mcpServiceGroupSummary(recommendation, servers),
    ready = summary.ready === summary.total;
  const locked = busy || !!connectionRequest?.busy;
  const preAdd = !!catalogEntry && !added && !servers.length;
  const fields = recommendation.fields || [];
  const missingKey =
    (recommendation.setup === "token" && !accessToken.trim()) ||
    fields.some(
      (field) =>
        field.required &&
        !(values[`${field.location}:${field.name}`] ?? field.default ?? "").trim(),
    );
  const load = async (signal?: AbortSignal) => {
    const generation = ++readGeneration.current;
    const snapshot = await listMcpConnectors(signal);
    if (mounted.current && !signal?.aborted && generation === readGeneration.current) {
      setServers(mcpServiceGroupSummary(recommendation, snapshot.servers).members);
      setLoaded(true);
      setLoadError("");
    }
    return snapshot;
  };
  const reload = () =>
    void load().catch((error) => {
      if (mounted.current) {
        setLoaded(false);
        setLoadError(formatMcpError(error, t));
      }
    });
  const notifyReady = (members: McpServer[]) => {
    const current = mcpServiceGroupSummary(recommendation, members);
    if (!onReady || current.ready !== current.total || current.ambiguous) return;
    const targetUrl =
      initialUrl ||
      (server?.transport.kind === "remote" ? server.transport.url : recommendation.url);
    const target = current.members.find(
      (value) =>
        value.transport.kind === "remote" && mcpRemoteUrlsMatch(value.transport.url, targetUrl),
    );
    if (target) onReady(target);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void load(controller.signal).catch((error) => {
      if (mounted.current && !controller.signal.aborted) setLoadError(formatMcpError(error, t));
    });
    return () => {
      mounted.current = false;
      controller.abort();
      readGeneration.current++;
    };
  }, []);
  const stage = () => {
    try {
      onStage?.();
      setAdded(true);
    } catch {
      setError(tr("flow.storageError"));
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (autoAdd && loaded && preAdd && !initialAdd.current) {
      initialAdd.current = true;
      stage();
    }
  }, [autoAdd, loaded, preAdd]);
  const remember = (result: McpMutation) => {
    if (!mounted.current) return;
    setServers((previous) => [
      ...previous.filter((value) => value.id !== result.server.id),
      result.server,
    ]);
    onChanged();
  };
  const run = async (action: () => Promise<void>, completeWhenReady = false) => {
    if (actionLock.current || connectionRequest?.busy) return;
    actionLock.current = true;
    setBusy(true);
    setError("");
    readGeneration.current++;
    let succeeded = false;
    try {
      await action();
      succeeded = true;
    } catch (error) {
      if (mounted.current) setError(formatMcpError(error, t));
    } finally {
      if (mounted.current) {
        setAccessToken("");
        setValues({});
        setShowSecrets(false);
        let refreshed: McpServer[] | undefined;
        try {
          refreshed = (await load()).servers;
        } catch (error) {
          if (mounted.current) {
            setLoaded(false);
            setLoadError(formatMcpError(error, t));
          }
        }
        if (mounted.current && succeeded && completeWhenReady && refreshed) notifyReady(refreshed);
        if (mounted.current) setBusy(false);
      }
      actionLock.current = false;
    }
  };
  const configure = () =>
    run(async () => {
      if (missingKey) return;
      const credentials = mcpFieldsFromInputs({
        env: "",
        headers: "",
        definitions: fields,
        values,
        includeDefaults: true,
      });
      if (recommendation.setup === "token") {
        const token = accessToken.trim().replace(/^Bearer[ \t]+/i, "");
        if (!/^[\x21-\x7e]{1,16384}$/u.test(token)) throw { code: "MCP_SECRET_INVALID" };
        credentials.headers = { ...credentials.headers, Authorization: `Bearer ${token}` };
      }
      const feature = servers.length ? "connector_auth" : "connector_add";
      await measureTelemetry<"success" | "error" | null>(
        feature,
        "shoggoth",
        async () => {
          const statuses: McpServer["status"][] = [];
          for (const endpoint of endpoints) {
            if (!mounted.current) return null;
            const snapshot = await load();
            if (!mounted.current) return null;
            const group = mcpServiceGroupSummary(recommendation, snapshot.servers);
            // Multiple accounts at one URL must be resolved explicitly, never guessed.
            if (group.ambiguous) throw { code: "MCP_REGISTRY_REVISION_CONFLICT" };
            const existing = group.members.find(
              (value) =>
                value.transport.kind === "remote" &&
                mcpRemoteUrlsMatch(value.transport.url, endpoint.url),
            );
            if (existing && (!existing.enabled || existing.status === "disabled")) continue;
            const result = existing
              ? await saveMcpCredentials(existing.id, credentials, snapshot.revision)
              : await addMcpConnector({
                  source: { kind: "custom" },
                  option: { kind: "remote", protocol: "streamable-http", url: endpoint.url },
                  name: `${recommendation.name} · ${mcpRecommendationText(endpoint.label, language)}`,
                  fields: credentials,
                  expectedRevision: snapshot.revision,
                });
            statuses.push(result.server.status);
            remember(result);
          }
          if (feature === "connector_add") return statuses.length ? "success" : null;
          if (statuses.includes("failed")) return "error";
          return statuses.length && statuses.every((status) => status === "ready")
            ? "success"
            : null;
        },
        (outcome) => outcome,
      );
      if (mounted.current) {
        setEditing(false);
        try {
          onUnstage?.();
        } catch {
          setError(tr("flow.storageError"));
        }
      }
    }, true);
  const verify = () =>
    run(async () => {
      for (const member of servers) {
        if (!mounted.current) return;
        const snapshot = await load(),
          current = snapshot.servers.find((value) => value.id === member.id);
        if (!mounted.current) return;
        if (
          current?.enabled &&
          current.status !== "disabled" &&
          mcpRecommendationMatchesServer(recommendation, current)
        )
          remember(await verifyMcpConnector(current.id));
      }
    }, true);
  const remove = () =>
    run(async () => {
      if (
        !(await confirm({
          title: tr("group.remove"),
          message: t("mcpConnectors.group.removeConfirm", { count: servers.length }),
          confirmLabel: tr("flow.remove"),
          danger: true,
        }))
      )
        return;
      if (servers.length)
        await measureTelemetry(
          "connector_remove",
          "shoggoth",
          async () => {
            for (const member of servers) {
              if (!mounted.current) return false;
              const snapshot = await load(),
                current = snapshot.servers.find((value) => value.id === member.id);
              if (!mounted.current) return false;
              if (!current) continue;
              if (!mcpRecommendationMatchesServer(recommendation, current))
                throw { code: "MCP_REGISTRY_REVISION_CONFLICT" };
              await removeMcpConnector(current.id, snapshot.revision);
              if (mounted.current) {
                setServers((previous) => previous.filter((value) => value.id !== current.id));
                onChanged();
              }
            }
            return true;
          },
          (completed) => (completed ? "success" : null),
        );
      if (mounted.current) {
        onUnstage?.();
        onChanged();
        onClose();
      }
    });
  if (selected)
    return (
      <McpSingleConnectorDialog
        key={selected.id}
        server={selected}
        recommendation={recommendation}
        onClose={() => {
          setSelected(undefined);
          reload();
        }}
        onChanged={() => {
          onChanged();
          reload();
        }}
      />
    );
  const footer = (
    <ConnectorFooter
      hint={tr(ready ? "flow.connectedHint" : "defaultAccess")}
      onRemove={servers.length || added ? () => void remove() : undefined}
      removeDisabled={locked || !loaded}
    >
      {preAdd ? (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={!loaded || locked}
          onClick={stage}
        >
          {tr("add")}
        </button>
      ) : !ready || editing ? (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={locked || !loaded || !!missingKey || summary.ambiguous}
          onClick={() => void configure()}
        >
          {tr(locked ? "working" : "group.connectAll")}
        </button>
      ) : (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={locked}
          onClick={onReady ? () => notifyReady(servers) : onClose}
        >
          {tr("flow.done")}
        </button>
      )}
    </ConnectorFooter>
  );
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!locked}
      title={
        <span className={s.dialogIdentity}>
          <McpConnectorIcon
            name={displayName}
            identity={recommendation.id}
            iconId={recommendation.id}
          />
          {displayName}
        </span>
      }
      width={640}
      variant="connector"
      subtitle={mcpRecommendationText(recommendation.description, language)}
      footer={footer}
    >
      <div className={s.detail}>
        <ConnectorTools
          overview
          description={mcpRecommendationText(recommendation.description, language)}
          previewId={recommendation.id}
        />
        <section className={s.connectionPanel}>
          <ConnectorConnectionHeading
            title={tr("flow.connectionStatus")}
            guide={
              added || servers.length
                ? { url: recommendation.docsUrl, label: tr("officialGuide") }
                : undefined
            }
            status={
              <span
                className={s.status}
                data-state={ready ? "ready" : undefined}
                role="status"
                aria-live="polite"
              >
                {locked
                  ? tr("working")
                  : !loaded
                    ? tr("loading")
                    : !servers.length
                      ? tr(preAdd ? "flow.notAdded" : "flow.pending")
                      : t("mcpConnectors.group.summary", {
                          ready: summary.ready,
                          total: summary.total,
                        })}
              </span>
            }
          />
          <p className={s.muted}>{tr(preAdd ? "flow.addHint" : "group.hint")}</p>
          <details className={s.clientSetup}>
            <summary>{tr("group.services")}</summary>
            {endpoints.map((endpoint) => {
              const members = servers.filter(
                (value) =>
                  value.transport.kind === "remote" &&
                  mcpRemoteUrlsMatch(value.transport.url, endpoint.url),
              );
              return (
                <div key={endpoint.url}>
                  <div className={s.accountRow}>
                    <strong className={s.accountLabel}>
                      {mcpRecommendationText(endpoint.label, language)}
                    </strong>
                    <span
                      className={s.status}
                      data-state={members.length === 1 ? members[0].status : undefined}
                    >
                      {members.length
                        ? members.length > 1
                          ? tr("group.multiple")
                          : tr(`statuses.${members[0].status}`)
                        : tr("flow.notAdded")}
                    </span>
                  </div>
                  {members.map((member) => (
                    <details key={member.id} className={s.clientSetup}>
                      <summary>{member.name}</summary>
                      {member.lastCheck?.errorCode && (
                        <p className={s.error}>
                          {formatMcpError({ code: member.lastCheck.errorCode }, t)}
                        </p>
                      )}
                      <ConnectorTools
                        serverId={member.id}
                        status={member.status}
                        checkedAt={member.lastCheck?.at}
                      />
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={locked}
                        onClick={() => setSelected(member)}
                      >
                        {tr("group.manageService")}
                      </button>
                    </details>
                  ))}
                </div>
              );
            })}
            {summary.ambiguous && <p className={s.notice}>{tr("group.ambiguous")}</p>}
            {servers.some((value) => !value.enabled || value.status === "disabled") && (
              <p className={s.notice}>{tr("group.disabledHint")}</p>
            )}
          </details>
          {!preAdd && (
            <>
              {(!ready || editing) && (
                <>
                  {recommendation.note && (
                    <p className={s.notice}>
                      {mcpRecommendationText(recommendation.note, language)}
                    </p>
                  )}
                  {recommendation.setupSteps && (
                    <ol className={s.setupSteps}>
                      {recommendation.setupSteps.map((step, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                        <li key={index}>{mcpRecommendationText(step, language)}</li>
                      ))}
                    </ol>
                  )}
                  <p className={s.muted}>{tr("group.keyHint")}</p>
                  <div className={s.fields}>
                    {recommendation.setup === "token" && (
                      <label className={s.field}>
                        <span>{tr("accessTokenRequired")}</span>
                        <input
                          type={showSecrets ? "text" : "password"}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={locked}
                          value={accessToken}
                          onChange={(event) => setAccessToken(event.target.value)}
                        />
                      </label>
                    )}
                    {fields.map((field) => (
                      <label className={s.field} key={`${field.location}:${field.name}`}>
                        <span>
                          {field.label ? mcpRecommendationText(field.label, language) : field.name}
                          {field.required ? " *" : ""}
                        </span>
                        <input
                          type={field.secret && !showSecrets ? "password" : "text"}
                          autoComplete="off"
                          spellCheck={false}
                          required={field.required}
                          disabled={locked}
                          value={values[`${field.location}:${field.name}`] ?? field.default ?? ""}
                          onChange={(event) =>
                            setValues((previous) => ({
                              ...previous,
                              [`${field.location}:${field.name}`]: event.target.value,
                            }))
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <p className={s.muted}>{tr("secretsHint")}</p>
                  <button
                    type="button"
                    className={s.textButton}
                    disabled={locked}
                    aria-pressed={showSecrets}
                    onClick={() => setShowSecrets((value) => !value)}
                  >
                    {tr(showSecrets ? "hideValue" : "showValue")}
                  </button>
                </>
              )}
              {!!servers.length && (
                <div className={s.actions}>
                  <button
                    type="button"
                    className={s.textButton}
                    disabled={locked || !loaded}
                    onClick={() => void verify()}
                  >
                    {tr("group.verifyAll")}
                  </button>
                  {ready && (
                    <button
                      type="button"
                      className={s.textButton}
                      disabled={locked}
                      onClick={() => setEditing((value) => !value)}
                    >
                      {tr("flow.configure")}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
        {loadError && (
          <p className={s.error} role="alert">
            {loadError}{" "}
            <button type="button" className={s.textButton} disabled={locked} onClick={reload}>
              {tr("retry")}
            </button>
          </p>
        )}
        <ConnectorInfo developer={mcpConnectorDeveloper(recommendation.id, recommendation.name)} />
        {(connectionRequest?.error || error) && (
          <p className={s.error} role="alert">
            {connectionRequest?.error || error}
          </p>
        )}
      </div>
    </Modal>
  );
}

type McpServerSelection = { servers: McpServer[]; onSelect: (serverId: string) => void };
type McpConnectorDialogProps = {
  embedded?: boolean;
  catalogEntry?: boolean;
  pending?: boolean;
  autoAdd?: boolean;
  onStage?: () => void;
  onUnstage?: () => void;
  server?: McpServer;
  item?: McpRegistryItem;
  latest?: McpRegistryItem;
  onLatest?: (item: McpRegistryItem) => void;
  recommendation?: McpRecommendation;
  initialUrl?: string;
  allowFigmaDesktop?: boolean;
  managed?: boolean;
  credentialsOnly?: boolean;
  onClose: () => void;
  onChanged: () => void;
  onReady?: (server: McpServer) => void;
  connectionRequest?: McpServerSelection & { busy: boolean; error: string };
  serverSelection?: McpServerSelection;
};

export default function McpConnectorDialog(props: McpConnectorDialogProps) {
  const registryName =
    props.item?.registryName ||
    (props.server?.source?.kind === "registry" ? props.server.source.registryName : undefined);
  const recommendation =
    props.recommendation ||
    mcpRecommendationForTarget(featuredPresets as McpRecommendation[], {
      server: props.server,
      registryName,
      catalogId: registryName ? mcpBrandId(registryName) : undefined,
      url: props.initialUrl,
    });
  return mcpServiceGroupEndpoints(recommendation).length &&
    !props.managed &&
    !props.credentialsOnly &&
    !props.embedded &&
    !props.serverSelection ? (
    <McpServiceGroupDialog key={recommendation!.id} {...props} recommendation={recommendation!} />
  ) : (
    <McpSingleConnectorDialog {...props} recommendation={recommendation} />
  );
}

function McpSingleConnectorDialog({
  server: initialServer,
  item,
  latest,
  onLatest,
  recommendation,
  initialUrl = "",
  allowFigmaDesktop = false,
  managed = false,
  credentialsOnly = false,
  embedded = false,
  catalogEntry = false,
  pending = false,
  autoAdd = false,
  onStage,
  onUnstage,
  onClose,
  onChanged,
  onReady,
  connectionRequest,
  serverSelection,
}: McpConnectorDialogProps) {
  const confirm = useConfirm();
  const { t, i18n } = useTranslation();
  const tr = (key: string) => t(`mcpConnectors.${key}`);
  const selection = serverSelection ?? connectionRequest;
  const language = i18n?.resolvedLanguage || i18n?.language || "en";
  const flightaware = recommendation?.id === "flightaware";
  const googleWorkspace = recommendation?.id === "google-workspace";
  const geminiNotebook =
    recommendation?.id === "gemini-notebook" &&
    (!initialServer || initialServer.auth.kind === "oauth-client");
  const builtinQuery = flightaware || recommendation?.id === "ticketmaster";
  const registryDescription = (entry: McpRegistryItem) => {
    const description =
      featuredPresets.find((value) => value.registryName === entry.registryName)?.description ||
      mcpRegistrySummary(entry.registryName)?.description;
    return description ? mcpRecommendationText(description, language) : entry.description;
  };
  const [server, setServer] = useState(initialServer),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [added, setAdded] = useState(pending),
    [editing, setEditing] = useState(false),
    [verifying, setVerifying] = useState(false);
  const actionLock = useRef(false),
    initialAdd = useRef(false);
  const [figmaMode, setFigmaMode] = useState<"desktop" | "remote">("desktop");
  const [desktopStepsOpen, setDesktopStepsOpen] = useState(initialServer?.status !== "ready");
  // Scoped chat connection requests keep their requested registry identity.
  const canChooseFigmaMode =
    !server && allowFigmaDesktop && item?.registryName === FIGMA_REGISTRY_NAME;
  const figmaDesktop =
    isFigmaDesktopConnector(server) || (canChooseFigmaMode && figmaMode === "desktop");
  useEffect(() => {
    setDesktopStepsOpen(server?.status !== "ready");
  }, [server?.status]);
  const presetCommand =
    recommendation?.transport?.kind === "stdio-command" ? recommendation.transport : undefined;
  const presetPackage =
    recommendation?.transport?.kind === "stdio-package" ? recommendation.transport : undefined;
  const [mode, setMode] = useState<"remote" | "command" | "paste">(
    initialServer?.transport.kind === "stdio-command" || presetCommand || presetPackage
      ? "command"
      : "remote",
  );
  const [repair, setRepair] = useState(
    !managed && !credentialsOnly && initialServer?.status === "disabled",
  );
  const [url, setUrl] = useState(
      initialServer?.transport.kind === "remote"
        ? initialServer.transport.url
        : recommendation?.url || initialUrl,
    ),
    [command, setCommand] = useState(
      initialServer?.transport.kind === "stdio-command"
        ? initialServer.transport.command
        : presetCommand?.command || "",
    ),
    [args, setArgs] = useState(JSON.stringify(presetCommand?.args || [])),
    [cwd, setCwd] = useState("");
  const [name, setName] = useState(recommendation?.name || "");
  const [config, setConfig] = useState(""),
    [headers, setHeaders] = useState(""),
    [env, setEnv] = useState("");
  const [showSecrets, setShowSecrets] = useState(false);
  const savedMetered = !!server?.setup.configuredFields.includes(flightawarePolicy.METERED_MARKER);
  const [meteredConsent, setMeteredConsent] = useState(savedMetered),
    [meteredChanged, setMeteredChanged] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    setMeteredConsent(savedMetered);
    setMeteredChanged(false);
  }, [server?.id, savedMetered]);
  const [accessToken, setAccessToken] = useState("");
  const [clientRequired, setClientRequired] = useState(
    initialServer?.lastCheck?.errorCode === "MCP_OAUTH_CLIENT_REQUIRED",
  );
  const [credentialsOpen, setCredentialsOpen] = useState(
    initialServer?.lastCheck?.errorCode === "MCP_OAUTH_CLIENT_REQUIRED" ||
      recommendation?.setup === "oauth-client",
  );
  const [clientId, setClientId] = useState(""),
    [clientSecret, setClientSecret] = useState(""),
    [oauthClient, setOAuthClient] = useState(
      initialServer?.auth?.kind === "oauth-client" ||
        (!initialServer && recommendation?.setup === "oauth-client"),
    );
  const notebookClientFile = useRef<HTMLInputElement>(null);
  const [notebookManual, setNotebookManual] = useState(false);
  const [sharedGoogleClient, setSharedGoogleClient] = useState<boolean>();
  const [optionId, setOptionId] = useState(
      (recommendation
        ? item?.options.find(
            (value) =>
              value.transport.kind === "remote" &&
              value.transport.protocol === "streamable-http" &&
              mcpRemoteUrlsMatch(value.transport.url, recommendation.url),
          )
        : item?.options[0]
      )?.id || "",
    ),
    [values, setValues] = useState<Record<string, string>>({});
  const [signIn, setSignIn] = useState<McpSignIn | null>(null);
  const [redirectUri, setRedirectUri] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!oauthClient && !geminiNotebook) return;
    const controller = new AbortController();
    const read = () =>
      void getMcpOAuthInfo(controller.signal, geminiNotebook)
        .then((value) => {
          if (controller.signal.aborted) return;
          if (geminiNotebook) setSharedGoogleClient(value.googleDesktopClient?.configured === true);
          else setRedirectUri(value.redirectUri);
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          if (geminiNotebook) setSharedGoogleClient(false);
          else setError(formatMcpError(error, t));
        });
    read();
    if (geminiNotebook && typeof window !== "undefined") window.addEventListener("focus", read);
    return () => {
      controller.abort();
      if (geminiNotebook && typeof window !== "undefined")
        window.removeEventListener("focus", read);
    };
  }, [oauthClient, geminiNotebook]);
  const [version, setVersion] = useState(latest?.version || initialServer?.availableUpdate || "");
  const [latestEntry, setLatestEntry] = useState(latest),
    [checkingUpdate, setCheckingUpdate] = useState(false),
    [updateError, setUpdateError] = useState("");
  const mounted = useRef(true),
    signInRef = useRef(signIn);
  signInRef.current = signIn;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = signInRef.current;
      if (
        pending &&
        !["completed", "authorized", "cancelled", "failed", "expired"].includes(
          pending.status || pending.phase || "",
        )
      )
        void cancelMcpSignIn(pending.signInId).catch(() => {});
    };
  }, []);
  const registryName = server?.source.kind === "registry" ? server.source.registryName : null;
  const installedVersion = server?.source.kind === "registry" ? server.source.version : null;
  const checkUpdates = async (signal?: AbortSignal) => {
    if (!registryName) return;
    setCheckingUpdate(true);
    setUpdateError("");
    try {
      const page = await searchMcpRegistry(registryName, undefined, signal);
      if (!mounted.current || signal?.aborted) return;
      const found = page.items.find((value) => value.registryName === registryName);
      if (!found) {
        setUpdateError(formatMcpError({ code: "MCP_REGISTRY_ENTRY_UNAVAILABLE" }, t));
        return;
      }
      setLatestEntry(found);
      onLatest?.(found);
      if (found.version !== installedVersion) setVersion((previous) => previous || found.version);
    } catch (error) {
      if (mounted.current && !signal?.aborted) setUpdateError(formatMcpError(error, t));
    } finally {
      if (mounted.current && !signal?.aborted) setCheckingUpdate(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const controller = new AbortController();
    void checkUpdates(controller.signal);
    return () => controller.abort();
  }, [registryName, installedVersion]);
  const option = item?.options.find((value) => value.id === optionId);
  const clearValues = () => {
    setValues((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(([name]) =>
          option?.fields.some(
            (field) =>
              `${field.location}:${field.name}` === name &&
              !field.secret &&
              ["argument", "variable"].includes(field.location),
          ),
        ),
      ),
    );
    setAccessToken("");
    setHeaders("");
    setEnv("");
    setClientSecret("");
    setClientId("");
    setConfig("");
    setShowSecrets(false);
    setNotebookManual(false);
    setMeteredChanged(false);
  };
  const accept = (result: McpMutation) => {
    if (!mounted.current) return;
    setServer(result.server);
    setEditing(false);
    try {
      onUnstage?.();
    } catch {
      setError(tr("flow.storageError"));
    }
    onChanged();
    if (result.server.status === "ready") onReady?.(result.server);
  };
  const telemetrySignIns = useTelemetryOperations();
  const signin = async (id: string) => {
    const telemetry = startTelemetryOperation("connector_auth", "shoggoth");
    const result = await startMcpSignIn(id).catch((error) => {
      telemetry?.finish("error", error);
      throw error;
    });
    if (!mounted.current) {
      void cancelMcpSignIn(result.signInId).catch(() => {});
      return;
    }
    const status = result.status || result.phase || "";
    if (["completed", "authorized"].includes(status)) telemetry?.finish("success");
    else if (["failed", "expired"].includes(status)) telemetry?.finish("error", result.errorCode);
    else if (status === "cancelled") telemetry?.finish("canceled");
    else retainTelemetryOperation(telemetrySignIns, result.signInId, telemetry);
    setClientRequired(false);
    setSignIn(result);
    const href = result.authorizationUrl || result.url;
    if (href && /^https?:\/\//i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (
      !signIn ||
      ["completed", "authorized", "cancelled", "failed", "expired"].includes(
        signIn.status || signIn.phase || "",
      )
    )
      return;
    let active = true,
      polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void getMcpSignIn(signIn.signInId)
        .then(async (result) => {
          if (!active) return;
          const status = result.status || result.phase || "";
          if (["completed", "authorized", "cancelled", "failed", "expired"].includes(status)) {
            telemetrySignIns
              .get(signIn.signInId)
              ?.finish(
                status === "cancelled"
                  ? "canceled"
                  : ["completed", "authorized"].includes(status)
                    ? "success"
                    : "error",
                result.errorCode,
              );
            telemetrySignIns.delete(signIn.signInId);
          }
          if (["completed", "authorized"].includes(result.status || result.phase || "") && server) {
            setVerifying(true);
            try {
              const check = await verifyMcpConnector(server.id);
              if (active) accept(check);
            } finally {
              if (active) setVerifying(false);
            }
          }
          if (active) setSignIn(result);
        })
        .catch((error) => {
          if (active) setError(formatMcpError(error, t));
        })
        .finally(() => {
          polling = false;
        });
    }, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [signIn?.signInId, signIn?.status, signIn?.phase, server?.id]);
  const act = async (action: () => Promise<void>) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError("");
    setSignIn((previous) =>
      previous &&
      ["failed", "expired", "cancelled"].includes(previous.status || previous.phase || "")
        ? null
        : previous,
    );
    try {
      await action();
    } catch (error) {
      if (!mounted.current) return;
      const code = (error as { code?: string })?.code;
      if (code === "MCP_OAUTH_CLIENT_REQUIRED") {
        setClientRequired(true);
        setCredentialsOpen(true);
      }
      setError(
        (error as Error)?.message === "INVALID_JSON" ||
          error instanceof SyntaxError ||
          code === "MCP_IMPORT_INVALID"
          ? tr("invalidJson")
          : formatMcpError(error, t),
      );
    } finally {
      actionLock.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const checkDesktop = () =>
    act(async () => {
      const snapshot = await listMcpConnectors();
      const current = server
        ? snapshot.servers.find((value) => value.id === server.id)
        : snapshot.servers.find(isFigmaDesktopConnector);
      if (server && !current) throw { code: "MCP_SERVER_NOT_FOUND" };
      if (current) {
        if (!isFigmaDesktopConnector(current)) throw { code: "MCP_REGISTRY_REVISION_CONFLICT" };
        accept(
          current.status === "disabled"
            ? await measureTelemetry("connector_toggle", "shoggoth", () =>
                rebindMcpConnector(current.id, current.transport, snapshot.revision),
              )
            : await verifyMcpConnector(current.id),
        );
      } else {
        accept(
          await measureTelemetry("connector_add", "shoggoth", () =>
            addMcpConnector({
              source: { kind: "custom" },
              name: tr("figmaDesktop.name"),
              option: { kind: "remote", protocol: "streamable-http", url: FIGMA_DESKTOP_URL },
              expectedRevision: snapshot.revision,
            }),
          ),
        );
      }
    });
  const connectGoogleWorkspace = (verify = true) =>
    act(async () => {
      const snapshot = await listMcpConnectors();
      if (!mounted.current || !recommendation) return;
      const current = server
        ? snapshot.servers.find((value) => value.id === server.id)
        : snapshot.servers.find((value) => mcpRecommendationMatchesServer(recommendation, value));
      const option = { kind: "stdio-command" as const, command: "gwscli", args: [], cwd: "" };
      if (server && !current) throw { code: "MCP_SERVER_NOT_FOUND" };
      if (current && !mcpRecommendationMatchesServer(recommendation, current))
        throw { code: "MCP_REGISTRY_REVISION_CONFLICT" };
      const needsRebind =
        current?.status === "disabled" ||
        current?.lastCheck?.errorCode === "MCP_SERVER_PATH_INVALID";
      const result = current
        ? needsRebind
          ? await rebindMcpConnector(current.id, option, snapshot.revision)
          : verify && current.status !== "ready"
            ? await verifyMcpConnector(current.id)
            : { revision: snapshot.revision, server: current }
        : await measureTelemetry("connector_add", "shoggoth", () =>
            addMcpConnector({
              source: { kind: "custom" },
              name: recommendation.name,
              option,
              expectedRevision: snapshot.revision,
            }),
          );
      accept(result);
      if (
        mounted.current &&
        result.server.status === "failed" &&
        result.server.lastCheck?.errorCode
      )
        setError(formatMcpError({ code: result.server.lastCheck.errorCode }, t));
    });
  const fieldValues = (): McpFields => {
    const fields: McpFields = mcpFieldsFromInputs({
      env,
      headers,
      definitions: setupFields,
      values,
      includeDefaults: !server,
    });
    if (!server && recommendation?.defaults?.env)
      fields.env = { ...recommendation.defaults.env, ...fields.env };
    if (isRemote && accessToken.trim()) {
      const token = accessToken.trim().replace(/^Bearer[ \t]+/i, "");
      if (!/^[\x21-\x7e]{1,16384}$/u.test(token))
        throw Object.assign(new Error("MCP_SECRET_INVALID"), { code: "MCP_SECRET_INVALID" });
      fields.headers = Object.fromEntries([
        ...Object.entries(fields.headers || {}).filter(
          ([key]) => key.toLowerCase() !== "authorization",
        ),
        ["Authorization", `Bearer ${token}`],
      ]);
    }
    const secret = geminiNotebook ? clientSecret.trim() : clientSecret;
    if (
      oauthClient &&
      (!accessToken.trim() || clientId.trim()) &&
      (!server || clientId.trim() || secret)
    )
      fields.oauthClient = {
        clientId: clientId.trim(),
        ...(secret ? { clientSecret: secret } : {}),
      };
    if (flightaware && (!server || meteredChanged))
      fields.env = {
        ...fields.env,
        [flightawarePolicy.METERED_FIELD]: meteredConsent
          ? flightawarePolicy.METERED_ENABLED
          : flightawarePolicy.METERED_DISABLED,
      };
    return fields;
  };
  const save = async (notebookClient?: McpFields["oauthClient"]) => {
    if (recommendation?.setup === "restricted") return;
    if (!notebookClient && !useSharedGoogleClient && recommendationMissingSetup)
      throw Object.assign(new Error("MCP_SETUP_REQUIRED"), { code: "MCP_SETUP_REQUIRED" });
    const snapshot = await listMcpConnectors();
    if (!server && !item && mode === "paste") {
      const result = await measureTelemetry(
        "connector_add",
        "shoggoth",
        () => importMcpConnectors(config, snapshot.revision),
        (result) => (result.errors?.length ? "error" : "success"),
      );
      clearValues();
      onChanged();
      if (result.errors?.length)
        setError(
          result.errors.map((value) => formatMcpError({ code: value.errorCode }, t)).join(" · "),
        );
      else onClose();
      return;
    }
    const fields: McpFields = notebookClient
      ? { oauthClient: notebookClient }
      : useSharedGoogleClient
        ? {}
        : fieldValues();
    const packageArgumentsChanged =
      !!presetPackage && Object.keys(fields.arguments || {}).length > 0;
    const resolvedPackage =
      presetPackage && (!server || packageArgumentsChanged)
        ? mcpRecommendationPackageTransport(recommendation!, fields, server?.transport)
        : undefined;
    // Custom package arguments are resolved into private transport configuration;
    // credentials contain only the service's encrypted credential fields.
    if (!item && presetPackage) delete fields.arguments;
    // Home Assistant uses the client's URL as its public client ID. Its auth API
    // accepts a redirect with the same host and port, without app registration.
    if (
      !server &&
      recommendation?.setup === "instance" &&
      mode === "remote" &&
      !accessToken.trim() &&
      !oauthClient
    ) {
      const callback = await getMcpOAuthInfo();
      fields.oauthClient = { clientId: new URL(callback.redirectUri).origin };
    }
    if (server) {
      let result: McpMutation;
      if (repair) {
        let replacement: McpTransport;
        if (builtinQuery && presetCommand) replacement = presetCommand;
        else if (server.transport.kind === "stdio-package")
          replacement = resolvedPackage || server.transport;
        else if (mode === "remote")
          replacement = {
            kind: "remote",
            protocol:
              server.transport.kind === "remote" ? server.transport.protocol : "streamable-http",
            url,
          };
        else {
          const parsed = parseMcpArguments(args);
          replacement = { kind: "stdio-command", command, args: parsed, cwd };
        }
        result = await rebindMcpConnector(server.id, replacement, snapshot.revision);
        if (Object.keys(fields).length)
          result = await saveMcpCredentials(server.id, fields, result.revision);
        setRepair(false);
      } else if (packageArgumentsChanged && resolvedPackage) {
        result = await rebindMcpConnector(server.id, resolvedPackage, snapshot.revision);
        if (Object.keys(fields).length)
          result = await saveMcpCredentials(server.id, fields, result.revision);
      } else if (
        item &&
        (Object.keys(fields.arguments || {}).length || Object.keys(fields.variables || {}).length)
      ) {
        result = await addMcpConnector({
          source: server.source,
          option: { id: optionId },
          fields,
          expectedRevision: snapshot.revision,
        });
      } else
        result = Object.keys(fields).length
          ? await saveMcpCredentials(server.id, fields, snapshot.revision)
          : await verifyMcpConnector(server.id);
      clearValues();
      accept(result);
      if (result.server.status === "signedOut" && canSignIn) await signin(result.server.id);
      return;
    }
    let transport: McpTransport | { id: string };
    if (item) transport = { id: optionId };
    else if (presetPackage) transport = resolvedPackage!;
    else if (mode === "remote") transport = { kind: "remote", protocol: "streamable-http", url };
    else {
      const parsed = parseMcpArguments(args);
      transport = { kind: "stdio-command", command, args: parsed, cwd };
    }
    const result = await measureTelemetry("connector_add", "shoggoth", () =>
      addMcpConnector({
        source: item
          ? { kind: "registry", registryName: item.registryName, version: item.version }
          : { kind: "custom" },
        option: transport,
        fields,
        expectedRevision: snapshot.revision,
        ...(geminiNotebook && !fields.oauthClient
          ? { auth: { kind: "oauth-client" as const } }
          : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      }),
    );
    clearValues();
    accept(result);
    if (result.server.status === "signedOut" && canSignIn) await signin(result.server.id);
  };
  const importNotebookClient = (file: File) =>
    act(async () => {
      const credentials = await readGeminiNotebookClient(file);
      if (!mounted.current) return;
      if (!credentials) {
        setError(tr("geminiNotebook.invalidClient"));
        return;
      }
      await save(credentials);
    });
  const input = (
    label: string,
    value: string,
    set: (value: string) => void,
    secret = false,
    multiline = false,
  ) => (
    // biome-ignore lint/a11y/noLabelWithoutControl: preserve baseline label markup
    <label className={s.field}>
      <span>{label}</span>
      {multiline ? (
        <textarea
          className={secret && !showSecrets ? s.masked : undefined}
          rows={4}
          value={value}
          disabled={locked}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set(event.target.value)}
        />
      ) : (
        <input
          type={secret && !showSecrets ? "password" : "text"}
          value={value}
          disabled={locked}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set(event.target.value)}
        />
      )}
    </label>
  );
  const transport = server?.transport || option?.transport || presetPackage;
  const isRemote =
    server && repair && server.transport.kind !== "stdio-package"
      ? mode === "remote"
      : transport
        ? transport.kind === "remote"
        : mode === "remote";
  const presetFields =
    recommendation?.fields ||
    (recommendation?.envKey
      ? [{ name: recommendation.envKey, location: "env" as const, required: true, secret: true }]
      : []);
  const explicitAuthorization = presetFields.some(
    (field) => field.location === "header" && field.name.toLowerCase() === "authorization",
  );
  const requiredCredentials: McpSetupField[] = (server?.setup.requiredFields || []).flatMap(
    (field) => {
      if (typeof field !== "string") return [];
      const match = field.match(/^(env|header):(.+)$/);
      return match
        ? [
            {
              name: match[2],
              location: match[1] === "header" ? ("header" as const) : ("env" as const),
              required: true,
              secret: true,
            },
          ]
        : [];
    },
  );
  const setupFields = [
    ...new Map(
      [...(option?.fields || presetFields), ...requiredCredentials].map((field) => [
        `${field.location}:${field.name}`,
        field,
      ]),
    ).values(),
  ].filter(
    (field) =>
      !(
        isRemote &&
        !explicitAuthorization &&
        field.location === "header" &&
        field.name.toLowerCase() === "authorization"
      ),
  );
  const setupFieldLabel = (field: McpSetupField) => {
    const label = recommendation?.fields?.find(
      (value) => value.location === field.location && value.name === field.name,
    )?.label;
    return label ? mcpRecommendationText(label, language) : field.name;
  };
  const canSignIn = !["none", "token", "api-key", "local", "endpoint"].includes(
    recommendation?.setup || "",
  );
  const signInLabel =
    server?.status === "ready" && server.auth?.kind === "none"
      ? "flow.authorize"
      : "flow.reconnect";
  const recommendationMissingSetup =
    !!recommendation &&
    !server &&
    ((isRemote && !item && !url.trim()) ||
      setupFields.some(
        (field) =>
          field.required &&
          !(values[`${field.location}:${field.name}`] ?? field.default ?? "").trim(),
      ) ||
      (recommendation.setup === "token" && !accessToken.trim()) ||
      (recommendation.setup === "oauth-client" &&
        !accessToken.trim() &&
        (!oauthClient ||
          !clientId.trim() ||
          (recommendation.clientSecretRequired && !clientSecret.trim()))) ||
      (recommendation.setup === "local" && !presetPackage && !command.trim()));
  const notebookHasSavedClient = !!server?.setup.configuredFields.includes("oauthClient:clientId");
  const useSharedGoogleClient = geminiNotebook && !notebookManual && sharedGoogleClient === true;
  const notebookHasClient = notebookHasSavedClient || useSharedGoogleClient;
  const notebookChooseFile =
    geminiNotebook && !managed && !notebookManual && (!notebookHasClient || editing);
  const notebookMissingClient =
    geminiNotebook &&
    notebookManual &&
    !clientId.trim() &&
    (!notebookHasSavedClient || !!clientSecret.trim());
  const notebookApiDisabled =
    geminiNotebook && server?.lastCheck?.errorCode === "MCP_GEMINI_NOTEBOOK_API_DISABLED";
  const authUrl = signIn?.authorizationUrl || signIn?.url;
  const signingIn =
    !!signIn &&
    !["completed", "authorized", "cancelled", "failed", "expired"].includes(
      signIn.status || signIn.phase || "",
    );
  const locked = busy || verifying || signingIn || !!connectionRequest?.busy;
  const ready = server?.status === "ready";
  const preAdd = catalogEntry && !server && !added;
  const setupVisible = !preAdd && (!ready || editing || credentialsOnly);
  const savedOAuth = server?.transport.kind === "remote" && server.auth?.kind === "oauth-dcr";
  const needsForm =
    setupFields.length > 0 ||
    ["token", "api-key", "oauth-client", "instance", "endpoint", "local"].includes(
      recommendation?.setup || "",
    ) ||
    (!recommendation && !item && !savedOAuth);
  const lastError = server?.lastCheck?.errorCode;
  const connectionFailed =
    server?.status === "failed" &&
    server.transport.kind === "remote" &&
    !!lastError &&
    [
      "MCP_OAUTH_DNS_BLOCKED",
      "MCP_SERVER_URL_INVALID",
      "MCP_SERVER_CONNECTION_FAILED",
      "MCP_SERVER_TIMEOUT",
    ].includes(lastError);
  const previewIdentity = registryName || item?.registryName;
  const registrySummary = previewIdentity ? mcpRegistrySummary(previewIdentity) : undefined;
  const savedName =
    server?.name === registryName ? registrySummary?.name || server?.name : server?.name;
  const title = mcpConnectorName(
    figmaDesktop ? "figma" : mcpOfficialSkillBrand(server) || recommendation?.id || previewIdentity,
    savedName || recommendation?.name || registrySummary?.name || item?.name || tr("addTitle"),
  );
  const previewId = figmaDesktop
    ? "figma-desktop"
    : mcpOfficialSkillBrand(server) ||
      recommendation?.id ||
      (previewIdentity ? mcpBrandId(previewIdentity) : undefined);
  const description = recommendation
    ? mcpRecommendationText(recommendation.description, language)
    : item
      ? registryDescription(item)
      : server?.source.kind === "registry"
        ? mcpRegistrySummary(server.source.registryName)?.description[
            language.startsWith("zh") ? "zh-CN" : "en"
          ]
        : "";
  const developer = mcpConnectorDeveloper(
    figmaDesktop
      ? "figma"
      : recommendation?.id ||
          mcpOfficialSkillBrand(server) ||
          server?.recommendationId ||
          previewIdentity,
    recommendation?.name,
  );
  const bridgeId = server ? server.recommendationId : recommendation?.id;
  const bridgeVersion =
    bridgeId === "ticketmaster" || bridgeId === "flightaware"
      ? bridgeVersions[bridgeId]
      : undefined;
  const infoVersion =
    (server
      ? installedVersion ||
        (server.transport.kind === "stdio-package" ? server.transport.version : undefined)
      : !figmaDesktop
        ? item?.version || presetPackage?.version
        : undefined) || bridgeVersion;
  const repositoryUrl =
    item?.repositoryUrl ||
    (latestEntry?.registryName === registryName ? latestEntry?.repositoryUrl : undefined);
  const guide =
    !embedded && (server || added)
      ? {
          url: recommendation?.docsUrl || repositoryUrl,
          label: tr(recommendation?.docsUrl ? "officialGuide" : "repository"),
        }
      : undefined;
  const add = () =>
    act(async () => {
      // Configuration-dependent entries only join the UI list at this stage.
      // Never invent an endpoint/path or persist credentials to make them installable.
      const deferred =
        canChooseFigmaMode ||
        recommendation?.setup === "local" ||
        recommendation?.setup === "instance" ||
        (recommendation?.setup === "endpoint" && !url.trim()) ||
        setupFields.some((field) => field.required && !field.default) ||
        recommendation?.setup === "token" ||
        recommendation?.setup === "oauth-client" ||
        (!item && !presetPackage && !presetCommand && !url.trim());
      if (deferred) {
        try {
          onStage?.();
        } catch {
          setError(tr("flow.storageError"));
          return;
        }
        setAdded(true);
        return;
      }
      const snapshot = await listMcpConnectors();
      const transport: McpTransport | { id: string } = item
        ? { id: optionId }
        : presetPackage || presetCommand || { kind: "remote", protocol: "streamable-http", url };
      accept(
        await measureTelemetry("connector_add", "shoggoth", () =>
          addMcpConnector({
            source: item
              ? { kind: "registry", registryName: item.registryName, version: item.version }
              : { kind: "custom" },
            option: transport,
            expectedRevision: snapshot.revision,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(recommendation?.defaults?.env
              ? { fields: { env: recommendation.defaults.env } }
              : {}),
          }),
        ),
      );
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (autoAdd && preAdd && !initialAdd.current) {
      initialAdd.current = true;
      void add();
    }
  }, [autoAdd]);
  const primary = () => {
    if (notebookChooseFile) return notebookClientFile.current?.click();
    if (notebookApiDisabled && server && !editing && !notebookManual)
      return act(async () => accept(await verifyMcpConnector(server.id)));
    const changed =
      Object.keys(values).length > 0 ||
      !!(accessToken || headers || env || clientId || clientSecret) ||
      meteredChanged;
    if (server && geminiNotebook && !repair && !changed) return act(() => signin(server.id));
    if (
      server?.status === "signedOut" &&
      server.transport.kind === "remote" &&
      canSignIn &&
      !needsForm &&
      !repair &&
      !editing &&
      !changed
    )
      return act(() => signin(server.id));
    return act(() => save());
  };
  const remove = () =>
    act(async () => {
      if (
        !(await confirm({
          title: tr("flow.remove"),
          message: tr("removeConfirm"),
          confirmLabel: tr("flow.remove"),
          danger: true,
        }))
      )
        return;
      if (server) {
        const current = await listMcpConnectors();
        await measureTelemetry("connector_remove", "shoggoth", () =>
          removeMcpConnector(server.id, current.revision),
        );
      }
      onUnstage?.();
      onChanged();
      onClose();
    });
  const primaryLabel = verifying
    ? "flow.verifying"
    : signingIn
      ? "flow.waiting"
      : busy
        ? "working"
        : notebookChooseFile
          ? "geminiNotebook.import"
          : notebookApiDisabled && !editing && !notebookManual
            ? "verify"
            : geminiNotebook && !managed
              ? "geminiNotebook.signIn"
              : needsForm || editing || credentialsOpen
                ? "flow.saveConnect"
                : connectionFailed
                  ? "verify"
                  : isRemote && canSignIn
                    ? "flow.authorize"
                    : "flow.checkConnect";
  const primaryAction = (
    <button
      type="button"
      className="btn-dark btn-sm"
      disabled={
        locked ||
        (geminiNotebook && !notebookManual && sharedGoogleClient === undefined) ||
        (!notebookChooseFile &&
          !useSharedGoogleClient &&
          (recommendationMissingSetup || notebookMissingClient)) ||
        (!server && !!item && (!optionId || option?.available === false))
      }
      onClick={() =>
        void (managed && server
          ? act(async () => accept(await verifyMcpConnector(server.id)))
          : primary())
      }
    >
      {tr(primaryLabel)}
    </button>
  );
  const connectionState = (
    <span className={s.status} data-state={server?.status} role="status" aria-live="polite">
      {verifying ? (
        tr("flow.verifying")
      ) : signingIn ? (
        tr("flow.waiting")
      ) : ready ? (
        <>
          {tr("flow.connected")}
          {server.lastCheck
            ? ` · ${t("mcpConnectors.toolCount", { count: server.lastCheck.toolCount })}`
            : ""}
        </>
      ) : server ? (
        tr(`statuses.${server.status}`)
      ) : (
        tr(preAdd ? "flow.notAdded" : added ? "flow.pending" : "flow.notAdded")
      )}
    </span>
  );
  const footer = (
    <ConnectorFooter
      hint={tr(ready ? "flow.connectedHint" : "defaultAccess")}
      onRemove={(server || added) && !managed && !credentialsOnly ? () => void remove() : undefined}
      removeDisabled={locked}
    >
      {preAdd ? (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={
            busy ||
            recommendation?.setup === "restricted" ||
            (!!item && (!option || option.available === false))
          }
          onClick={() => void add()}
        >
          {tr(busy ? "working" : "add")}
        </button>
      ) : ready && !editing && !credentialsOnly ? (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={locked}
          onClick={connectionRequest && onReady ? () => onReady(server) : onClose}
        >
          {tr(connectionRequest?.busy ? "working" : "flow.done")}
        </button>
      ) : googleWorkspace ? (
        <button type="button" className="btn-secondary btn-sm" disabled={locked} onClick={onClose}>
          {tr("close")}
        </button>
      ) : recommendation?.setup === "restricted" ? (
        <button type="button" className="btn-dark btn-sm" disabled={locked} onClick={onClose}>
          {tr("flow.done")}
        </button>
      ) : figmaDesktop ? (
        <button
          type="button"
          className="btn-dark btn-sm"
          disabled={locked}
          onClick={() => void checkDesktop()}
        >
          {tr(
            busy
              ? "figmaDesktop.checking"
              : server?.status === "disabled"
                ? "figmaDesktop.reconnect"
                : server
                  ? "verify"
                  : "figmaDesktop.connect",
          )}
        </button>
      ) : (
        primaryAction
      )}
    </ConnectorFooter>
  );
  const maintenance = server && !credentialsOnly && (
    <>
      <p className={s.muted}>
        {tr("currentTransport")}{" "}
        <code>
          {server.transport.kind === "remote"
            ? server.transport.url
            : server.transport.kind === "stdio-package"
              ? `${server.transport.identifier}@${server.transport.version}`
              : server.transport.command}
        </code>
      </p>
      {server.source.kind === "registry" && (
        <details className={s.clientSetup}>
          <summary>{tr("update")}</summary>
          {latestEntry && (
            <>
              <p className={latestEntry.version !== server.source.version ? s.updateHint : s.muted}>
                {latestEntry.version !== server.source.version
                  ? t("mcpConnectors.updateAvailable", { version: latestEntry.version })
                  : tr("upToDate")}
              </p>
              <p className={s.muted}>{registryDescription(latestEntry)}</p>
              {latestEntry.repositoryUrl && /^https:\/\//i.test(latestEntry.repositoryUrl) && (
                <a href={latestEntry.repositoryUrl} target="_blank" rel="noreferrer">
                  {tr("repository")}
                </a>
              )}
              <p className={s.muted}>
                {tr("targetTransport")}{" "}
                {latestEntry.options
                  .map((option) =>
                    option.transport.kind === "stdio-package"
                      ? `${option.transport.registryType} · ${option.transport.identifier}@${option.transport.version}`
                      : option.transport.kind === "remote"
                        ? option.transport.url
                        : option.transport.command,
                  )
                  .join(" · ")}
              </p>
            </>
          )}
          <button
            className={s.textButton}
            type="button"
            disabled={locked || checkingUpdate}
            onClick={() => void checkUpdates()}
          >
            {tr(checkingUpdate ? "loading" : "checkUpdates")}
          </button>
          {updateError && (
            <p className={s.error} role="alert">
              {updateError}
            </p>
          )}
          <p className={s.muted}>{tr("manualUpdateHint")}</p>
          {input(tr("newVersion"), version, setVersion)}
          <button
            className="btn-secondary btn-sm"
            disabled={locked || !version.trim() || version.trim() === server.source.version}
            type="button"
            onClick={() =>
              void act(async () => {
                const current = await listMcpConnectors();
                accept(await updateMcpConnector(server.id, version.trim(), current.revision));
              })
            }
          >
            {tr("update")}
          </button>
        </details>
      )}
    </>
  );
  const Frame = embedded ? InlineFrame : Modal;
  const notebookApiLink = (
    <a
      href="https://console.cloud.google.com/apis/library/notebook.googleapis.com"
      target="_blank"
      rel="noreferrer"
    >
      {tr("geminiNotebook.enableApi")}
    </a>
  );
  return (
    <Frame
      open
      onClose={onClose}
      dismissible={!busy && !verifying && !connectionRequest?.busy}
      title={
        <span className={s.dialogIdentity}>
          <McpConnectorIcon
            name={title}
            identity={
              item?.registryName || registryName || recommendation?.id || server?.id || "custom"
            }
            iconId={
              recommendation?.id ||
              mcpOfficialSkillBrand(server) ||
              server?.recommendationId ||
              registrySummary?.iconId
            }
          />
          {title}
        </span>
      }
      width={640}
      variant="connector"
      subtitle={description}
      footer={footer}
    >
      <div className={s.detail}>
        {selection && selection.servers.length > 1 && (
          <label className={s.field}>
            <span>{tr("selectInstalled")}</span>
            <select
              value={initialServer?.id || ""}
              disabled={locked}
              onChange={(event) => selection.onSelect(event.target.value)}
            >
              {selection.servers.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} · {tr(`statuses.${candidate.status}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        {!embedded && (
          <ConnectorTools
            overview
            description={description}
            serverId={server?.id}
            status={server?.status}
            checkedAt={server?.lastCheck?.at}
            previewId={previewId}
          />
        )}
        {preAdd ? (
          <section className={s.connectionPanel}>
            <ConnectorConnectionHeading
              title={t("mcpConnectors.flow.connectionTitle", { name: title })}
              status={connectionState}
            />
            <p className={s.muted}>{tr("flow.addHint")}</p>
          </section>
        ) : (
          <>
            {ready && !editing && !credentialsOnly && (
              <section className={s.connectionPanel}>
                <ConnectorConnectionHeading
                  title={tr("flow.connectionStatus")}
                  status={connectionState}
                  guide={guide}
                />
                <p className={s.muted}>{tr("flow.readyHint")}</p>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={s.textButton}
                    disabled={locked}
                    onClick={() =>
                      void act(async () => accept(await verifyMcpConnector(server.id)))
                    }
                  >
                    {tr(busy ? (figmaDesktop ? "figmaDesktop.checking" : "working") : "verify")}
                  </button>
                  {!figmaDesktop && !managed && (
                    <button
                      type="button"
                      className={s.textButton}
                      disabled={locked}
                      aria-expanded={editing}
                      onClick={() => setEditing((value) => !value)}
                    >
                      {tr("flow.configure")}
                    </button>
                  )}
                  {server.transport.kind === "remote" && !figmaDesktop && canSignIn && (
                    <button
                      type="button"
                      className={s.textButton}
                      disabled={locked}
                      onClick={() => {
                        setEditing(true);
                        void act(() => signin(server.id));
                      }}
                    >
                      {tr(signInLabel)}
                    </button>
                  )}
                </div>
                <details className={s.clientSetup}>
                  <summary>{tr("flow.advanced")}</summary>
                  {figmaDesktop && (
                    <details
                      className={s.clientSetup}
                      open={desktopStepsOpen}
                      onToggle={(event) => setDesktopStepsOpen(event.currentTarget.open)}
                    >
                      <summary>{tr("figmaDesktop.setupTitle")}</summary>
                      <ol>
                        <li>{tr("figmaDesktop.stepOpen")}</li>
                        <li>{tr("figmaDesktop.stepEnable")}</li>
                        <li>{tr("figmaDesktop.stepCheck")}</li>
                      </ol>
                    </details>
                  )}
                  {maintenance}
                </details>
              </section>
            )}
            {setupVisible && (
              <section className={s.connectionPanel}>
                <ConnectorConnectionHeading
                  title={t("mcpConnectors.flow.connectionTitle", { name: title })}
                  status={connectionState}
                  guide={guide}
                />
                {added && !server && !googleWorkspace && !geminiNotebook && (
                  <p className={s.muted}>{tr("flow.pendingHint")}</p>
                )}
                {canChooseFigmaMode && (
                  // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
                  <div
                    className={s.modeTabs}
                    role="group"
                    aria-label={tr("figmaDesktop.connectionMode")}
                  >
                    {(["desktop", "remote"] as const).map((value) => (
                      <button
                        type="button"
                        key={value}
                        className={figmaMode === value ? "btn-dark btn-sm" : "btn-secondary btn-sm"}
                        aria-pressed={figmaMode === value}
                        disabled={locked}
                        onClick={() => {
                          setFigmaMode(value);
                          setError("");
                          clearValues();
                        }}
                      >
                        {tr(`figmaDesktop.${value}`)}
                      </button>
                    ))}
                  </div>
                )}
                {googleWorkspace ? (
                  <GoogleWorkspaceSetup
                    locked={locked}
                    connectOnOpen={!ready}
                    connect={connectGoogleWorkspace}
                  />
                ) : figmaDesktop ? (
                  <section className={s.desktopConnection} aria-label={tr("figmaDesktop.desktop")}>
                    {server?.status === "failed" && (
                      <p className={s.notice}>{tr("figmaDesktop.failedHint")}</p>
                    )}
                    <p>{tr("figmaDesktop.description")}</p>
                    <p className={s.muted}>
                      {tr(
                        server?.status === "disabled"
                          ? "figmaDesktop.disabledHint"
                          : "figmaDesktop.setupHint",
                      )}
                    </p>
                    <details
                      className={s.clientSetup}
                      open={desktopStepsOpen}
                      onToggle={(event) => setDesktopStepsOpen(event.currentTarget.open)}
                    >
                      <summary>{tr("figmaDesktop.setupTitle")}</summary>
                      <ol>
                        <li>{tr("figmaDesktop.stepOpen")}</li>
                        <li>{tr("figmaDesktop.stepEnable")}</li>
                        <li>{tr("figmaDesktop.stepCheck")}</li>
                      </ol>
                      <a
                        href="https://developers.figma.com/docs/figma-mcp-server/local-server-installation/"
                        target="_blank"
                        rel="noreferrer"
                      >
                        {tr("figmaDesktop.guide")}
                      </a>
                      {maintenance}
                    </details>
                    {embedded && (
                      <div className={s.actions}>
                        <button
                          type="button"
                          className="btn-dark btn-sm"
                          disabled={locked}
                          onClick={() => void checkDesktop()}
                        >
                          {tr(
                            busy
                              ? "figmaDesktop.checking"
                              : server?.status === "disabled"
                                ? "figmaDesktop.reconnect"
                                : server
                                  ? "verify"
                                  : "figmaDesktop.connect",
                          )}
                        </button>
                      </div>
                    )}
                  </section>
                ) : recommendation?.setup === "restricted" ? (
                  <p className={s.notice}>
                    {recommendation.note && mcpRecommendationText(recommendation.note, language)}
                  </p>
                ) : (
                  <>
                    {canChooseFigmaMode && (
                      <p className={s.muted}>{tr("figmaDesktop.remoteHint")}</p>
                    )}
                    {recommendation?.note && !geminiNotebook && (
                      <p className={s.notice}>
                        {mcpRecommendationText(recommendation.note, language)}
                      </p>
                    )}
                    {geminiNotebook && !managed && (
                      <>
                        <input
                          ref={notebookClientFile}
                          type="file"
                          accept=".json,application/json"
                          hidden
                          disabled={locked}
                          onChange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            if (file) void importNotebookClient(file);
                          }}
                        />
                        {!signingIn && !verifying && (
                          <>
                            {(!notebookHasClient || editing) && (
                              <>
                                <p className={s.muted}>{tr("geminiNotebook.account")}</p>
                                <ol className={s.setupSteps}>
                                  <li>
                                    <a
                                      href="https://console.cloud.google.com/auth/overview/personal?clientType=desktop&amp;isAgent=true"
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {tr("geminiNotebook.personal")}
                                    </a>{" "}
                                    {tr("geminiNotebook.download")}
                                  </li>
                                  <li>
                                    {notebookApiLink} {tr("geminiNotebook.sameProject")}
                                  </li>
                                </ol>
                              </>
                            )}
                            {(useSharedGoogleClient || notebookApiDisabled) &&
                              notebookHasClient &&
                              !editing && (
                                <>
                                  {useSharedGoogleClient && !notebookApiDisabled && (
                                    <p className={s.muted}>{tr("geminiNotebook.sharedClient")}</p>
                                  )}
                                  <ul className={s.setupSteps}>
                                    <li>
                                      {notebookApiLink} {tr("geminiNotebook.sameProject")}
                                    </li>
                                  </ul>
                                </>
                              )}
                            {notebookHasClient && !notebookChooseFile && (
                              <button
                                type="button"
                                className={s.textButton}
                                disabled={locked}
                                onClick={() => notebookClientFile.current?.click()}
                              >
                                {tr("geminiNotebook.replace")}
                              </button>
                            )}
                            <details
                              className={s.clientSetup}
                              open={notebookManual}
                              onToggle={(event) => {
                                setNotebookManual(event.currentTarget.open);
                                if (!event.currentTarget.open) {
                                  setClientId("");
                                  setClientSecret("");
                                  setShowSecrets(false);
                                }
                              }}
                            >
                              <summary>{tr("geminiNotebook.manual")}</summary>
                              <div className={s.fields}>
                                {input(tr("clientId"), clientId, setClientId)}
                                {input(tr("clientSecret"), clientSecret, setClientSecret, true)}
                              </div>
                            </details>
                          </>
                        )}
                      </>
                    )}
                    {recommendation?.setupSteps && (
                      <ol className={s.setupSteps}>
                        {recommendation.setupSteps.map((step, index) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                          <li key={index}>{mcpRecommendationText(step, language)}</li>
                        ))}
                      </ol>
                    )}
                    {server &&
                      ["failed", "needsSetup", "disabled"].includes(server.status) &&
                      !signingIn &&
                      !verifying &&
                      !error &&
                      !signIn?.errorCode &&
                      !connectionRequest?.error && (
                        <p className={s.notice}>
                          {!connectionFailed && tr("failedHint")}
                          {lastError && !clientRequired && (
                            <span> {formatMcpError({ code: lastError }, t)}</span>
                          )}
                        </p>
                      )}
                    {clientRequired && !error && server?.status !== "ready" && (
                      <p className={s.notice}>{tr("errors.client")}</p>
                    )}
                    {!managed && setupFields.length > 0 && (
                      <div className={s.fields}>
                        {setupFields.map((field) => (
                          <label key={`${field.location}:${field.name}`} className={s.field}>
                            <span>
                              {setupFieldLabel(field)}
                              {field.required ? " *" : ""}
                            </span>
                            <input
                              autoComplete="off"
                              spellCheck={false}
                              type={field.secret && !showSecrets ? "password" : "text"}
                              required={field.required}
                              disabled={locked}
                              value={
                                values[`${field.location}:${field.name}`] ??
                                (!server ? field.default : undefined) ??
                                ""
                              }
                              onChange={(event) =>
                                setValues((current) => ({
                                  ...current,
                                  [`${field.location}:${field.name}`]: event.target.value,
                                }))
                              }
                            />
                            <small>{field.description}</small>
                          </label>
                        ))}
                      </div>
                    )}
                    {!builtinQuery &&
                      recommendation?.setup === "local" &&
                      !presetPackage &&
                      (!server || repair) &&
                      input(tr("commandLabel"), command, setCommand)}
                    {!managed &&
                      recommendation?.setup === "token" &&
                      !explicitAuthorization &&
                      input(
                        tr(!server ? "accessTokenRequired" : "accessToken"),
                        accessToken,
                        setAccessToken,
                        true,
                      )}
                    {!server &&
                      !item &&
                      (!!recommendation?.endpoints?.length ||
                        ["instance", "endpoint"].includes(recommendation?.setup || "")) &&
                      (recommendation?.endpoints?.length ? (
                        <label className={s.field}>
                          <span>{tr("url")}</span>
                          <select
                            value={url}
                            disabled={locked}
                            onChange={(event) => setUrl(event.target.value)}
                          >
                            {recommendation.endpoints.map((endpoint) => (
                              <option key={endpoint.url} value={endpoint.url}>
                                {mcpRecommendationText(endpoint.label, language)}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        input(
                          tr(recommendation?.setup === "instance" ? "instanceUrl" : "url"),
                          url,
                          setUrl,
                        )
                      ))}
                    {flightaware && !managed && !credentialsOnly && (
                      <>
                        <label className={s.choice}>
                          <input
                            type="checkbox"
                            checked={meteredConsent}
                            disabled={locked}
                            onChange={(event) => {
                              setMeteredConsent(event.target.checked);
                              setMeteredChanged(true);
                            }}
                          />
                          <span>{tr("flightawareMetered")}</span>
                        </label>
                        <p className={s.notice}>{tr("flightawareMeteredHint")}</p>
                      </>
                    )}
                    {!managed && !geminiNotebook && (
                      <details
                        className={s.clientSetup}
                        open={
                          (!recommendation && !item && !server) ||
                          repair ||
                          credentialsOpen ||
                          undefined
                        }
                        onToggle={(event) => setCredentialsOpen(event.currentTarget.open)}
                      >
                        <summary>{tr("flow.advanced")}</summary>
                        {item && (
                          <>
                            <p className={s.muted}>
                              {item.registryName} · {tr("version")} {item.version}
                            </p>
                            {!server && (
                              <label className={s.field}>
                                <span>{tr("transport")}</span>
                                <select
                                  value={optionId}
                                  onChange={(event) => {
                                    setOptionId(event.target.value);
                                    setValues({});
                                    setAccessToken("");
                                  }}
                                  disabled={locked}
                                >
                                  {item.options.map((value) => (
                                    <option
                                      key={value.id}
                                      value={value.id}
                                      disabled={value.available === false}
                                    >
                                      {value.transport.kind === "remote"
                                        ? value.transport.url
                                        : value.transport.kind === "stdio-package"
                                          ? `${value.transport.registryType} · ${value.transport.identifier}@${value.transport.version}`
                                          : value.transport.command}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </>
                        )}
                        {!builtinQuery && !server && !item && input(tr("name"), name, setName)}
                        {!builtinQuery &&
                          ((!server && !item && !presetPackage) ||
                            (server && repair && server.transport.kind !== "stdio-package")) && (
                            <>
                              {
                                <div className={s.modeTabs}>
                                  {(["remote", "command", "paste"] as const)
                                    .filter((value) =>
                                      recommendation?.setup === "local"
                                        ? value === "command"
                                        : !server || value !== "paste",
                                    )
                                    .map((value) => (
                                      <button
                                        type="button"
                                        key={value}
                                        disabled={locked}
                                        aria-pressed={mode === value}
                                        className={
                                          mode === value
                                            ? "btn-dark btn-sm"
                                            : "btn-secondary btn-sm"
                                        }
                                        onClick={() => {
                                          setMode(value);
                                          setAccessToken("");
                                        }}
                                      >
                                        {tr(value)}
                                      </button>
                                    ))}
                                </div>
                              }
                              {mode === "remote" &&
                                !(
                                  recommendation &&
                                  ["instance", "endpoint"].includes(recommendation.setup || "") &&
                                  !server
                                ) &&
                                input(tr("url"), url, setUrl)}
                              {mode === "command" && (
                                <>
                                  {recommendation?.setup !== "local" &&
                                    input(tr("commandLabel"), command, setCommand)}
                                  {input(tr("args"), args, setArgs, false, true)}
                                  {input(tr("cwd"), cwd, setCwd)}
                                </>
                              )}
                              {mode === "paste" &&
                                input(tr("config"), config, setConfig, true, true)}
                            </>
                          )}
                        {transport?.kind === "stdio-package" && (
                          <p>
                            <code>
                              {transport.registryType} · {transport.identifier} ·{" "}
                              {transport.version}
                            </code>
                          </p>
                        )}
                        {!builtinQuery && !credentialsOnly && server?.source.kind === "custom" && (
                          <label className={s.choice}>
                            <input
                              type="checkbox"
                              checked={repair}
                              disabled={locked || server.status === "disabled"}
                              onChange={(event) => setRepair(event.target.checked)}
                            />
                            <span>{tr("repair")}</span>
                          </label>
                        )}
                        {isRemote &&
                          !explicitAuthorization &&
                          recommendation?.setup !== "token" && (
                            <>
                              {input(tr("accessToken"), accessToken, setAccessToken, true)}
                              <p className={s.muted}>{tr("accessTokenHint")}</p>
                            </>
                          )}
                        {!builtinQuery && (
                          <>
                            {input(tr("headers"), headers, setHeaders, true, true)}
                            {input(tr("env"), env, setEnv, true, true)}
                          </>
                        )}
                        {isRemote && (
                          <>
                            <label className={s.choice}>
                              <input
                                type="checkbox"
                                disabled={locked}
                                checked={oauthClient}
                                onChange={(event) => setOAuthClient(event.target.checked)}
                              />
                              <span>{tr("oauthClient")}</span>
                            </label>
                            {oauthClient && (
                              <>
                                {input(tr("clientId"), clientId, setClientId)}
                                {input(
                                  tr(
                                    recommendation?.clientSecretRequired
                                      ? "clientSecretRequired"
                                      : "clientSecret",
                                  ),
                                  clientSecret,
                                  setClientSecret,
                                  true,
                                )}
                              </>
                            )}
                          </>
                        )}
                        {maintenance}
                      </details>
                    )}
                    {!builtinQuery &&
                      !managed &&
                      ((transport && transport.kind !== "remote") ||
                        (!server && !item && mode === "command")) && (
                        <p className={s.notice}>
                          {tr("localWarning")} {!recommendation && tr("trustedCommand")}
                        </p>
                      )}
                    {!managed &&
                      (geminiNotebook
                        ? notebookManual && !signingIn && !verifying
                        : needsForm || credentialsOpen) && (
                        <>
                          <p className={s.muted}>{tr("secretsHint")}</p>
                          <button
                            type="button"
                            className={s.textButton}
                            aria-pressed={showSecrets}
                            onClick={() => setShowSecrets((value) => !value)}
                          >
                            {tr(showSecrets ? "hideValue" : "showValue")}
                          </button>
                        </>
                      )}
                    {!geminiNotebook && (signIn?.redirectUri || (oauthClient && redirectUri)) && (
                      <p className={s.muted}>
                        {tr("callbackHint")} <code>{signIn?.redirectUri || redirectUri}</code>
                      </p>
                    )}
                    {signIn?.flow === "device" && signIn.userCode && signingIn && (
                      <div className={s.notice} role="status">
                        <p>{tr("deviceCodeHint")}</p>
                        <p>
                          <code data-device-user-code>{signIn.userCode}</code>
                        </p>
                        <p className={s.muted}>
                          {tr("deviceWaiting")}
                          {signIn.expiresAt
                            ? ` · ${t("mcpConnectors.expires", { time: new Date(signIn.expiresAt).toLocaleTimeString() })}`
                            : ""}
                        </p>
                      </div>
                    )}
                    {authUrl && /^https?:\/\//i.test(authUrl) && signingIn && (
                      <p>
                        <a href={authUrl} target="_blank" rel="noreferrer">
                          {tr("openSignin")}
                        </a>{" "}
                        <button
                          className={s.textButton}
                          type="button"
                          disabled={busy || verifying}
                          onClick={() =>
                            void act(async () => {
                              await cancelMcpSignIn(signIn!.signInId);
                              setSignIn(null);
                            })
                          }
                        >
                          {tr("cancelSignin")}
                        </button>
                      </p>
                    )}
                    {signIn?.installationUrl && /^https:\/\//i.test(signIn.installationUrl) && (
                      <p>
                        <a href={signIn.installationUrl} target="_blank" rel="noreferrer">
                          {tr("chooseRepositories")}
                        </a>
                        <small className={s.muted}> {tr("repositoryAccessHint")}</small>
                      </p>
                    )}
                    {embedded && <p className={s.muted}>{tr("defaultAccess")}</p>}
                    <div className={s.actions}>
                      {embedded && primaryAction}
                      {!geminiNotebook &&
                        !credentialsOnly &&
                        server?.transport.kind === "remote" &&
                        canSignIn && (
                          <button
                            type="button"
                            className={s.textButton}
                            disabled={locked}
                            onClick={() => {
                              setEditing(true);
                              void act(() => signin(server.id));
                            }}
                          >
                            {tr(signInLabel)}
                          </button>
                        )}
                      {editing && (
                        <button
                          type="button"
                          className={s.textButton}
                          disabled={locked}
                          onClick={() => {
                            if (geminiNotebook) clearValues();
                            setEditing(false);
                          }}
                        >
                          {t("common.cancel")}
                        </button>
                      )}
                      {clientRequired && server?.auth?.kind !== "oauth-client" && (
                        <button
                          className="btn-secondary btn-sm"
                          type="button"
                          disabled={locked}
                          onClick={() => {
                            setCredentialsOpen(true);
                            setOAuthClient(true);
                          }}
                        >
                          {tr("configureOAuth")}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}
          </>
        )}
        {!embedded && (recommendation || item || server) && (
          <ConnectorInfo developer={developer} version={infoVersion} />
        )}
        {(connectionRequest?.error || error || signIn?.errorCode) && (
          <p className={s.error} role="alert">
            {connectionRequest?.error || error || formatMcpError({ code: signIn?.errorCode }, t)}
          </p>
        )}
      </div>
    </Frame>
  );
}
