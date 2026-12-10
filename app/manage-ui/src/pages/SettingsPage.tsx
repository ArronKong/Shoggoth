import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useTranslation } from "react-i18next";
import { filterLegacyHostSettings, type ManagedPluginHostModes } from "../lib/managedPluginHostSettings";
import type {
  AppConfig,
  BackendStatus,
  RuntimeStatus,
  ConnTestResult,
  HermesRemote,
  LanDiscoveryState,
  ShoggothProductStatus,
  StandingGrant,
  StandingGrantList,
} from "../types";
import {
  getConfig,
  getLanDiscovery,
  getShoggothProductStatus,
  getStatus,
  getRuntimeStatuses,
  listStandingGrants,
  revokeStandingGrant,
  runShoggothBackgroundAction,
  setLanDiscovery,
  testConnection,
  updateConfig,
} from "../api/client";
import { Field, Switch, TextInput } from "../components/Field";
import { useConfirm, useToast } from "../components/ui";
import { applyConfiguredLocale } from "../i18n";
import { setTheme } from "../lib/theme";
import { createSettingsLifecycleGuard } from "../lib/lowUiLifecycle";
import { isLocalGatewayUrl, REMOTE_CONNECTIONS_ENABLED } from "../lib/connectionOptions";
import {
  recoverShoggothStartup,
  shouldRecoverShoggothStartup,
} from "../lib/shoggothStartupRecovery";
import { setDebugEnabled, SHOW_UI_TOOLS, useDebugEnabled } from "../components/debug/store";
import { PageHead } from "../components/PageHead";
import Modal from "../components/Modal";
import SettingsPreferences from "./settings/SettingsPreferences";
import SettingsTelemetry from "./settings/SettingsTelemetry";
import SettingsProject from "./settings/SettingsProject";
import SettingsComputerUse from "./settings/SettingsComputerUse";
import SettingsBrowserUse from "./settings/SettingsBrowserUse";
import SettingsWeb from "./settings/SettingsWeb";
import BackendOverview, { BackendMark, type ConnectionStatusState } from "./settings/BackendOverview";
import { useBackendUpdates } from "./settings/useBackendUpdates";
import ServiceSettings from "./settings/ServiceSettings";
import RuntimeStatusList from "./settings/RuntimeStatusList";
import BackgroundStopDialog from "./settings/BackgroundStopDialog";
import { useRegisterPageRefresh, useRegisterPageLoading } from "../lib/page-refresh";
import { applyDisabledBackends, useBackendCatalog } from "../lib/backends";
import "./SettingsPage.css";
import "./settings/SettingsLayout.css";
import "./settings/SettingsOperations.css";
import "./settings/SettingsCards.css";
import "./settings/SettingsOverview.css";

// Keep the web-service settings implementation available while its UI is hidden.
const SHOW_WEB_SETTINGS = false;
const SHOGGOTH_POST_START_REFRESH_DELAYS_MS = [250, 500, 1_000, 2_000] as const;
// Keep writes ordered even when Settings is left and reopened before a response.
let settingsSaveQueue: Promise<void> = Promise.resolve();
// Reopening Settings paints the last connection snapshot while a fresh read runs.
let lastBackends: BackendStatus[] = [];
let lastConnectionModes: Pick<AppConfig, "hermesPluginHostMode" | "openclawPluginHostMode"> = {};

// REST 已把 standing grants 白名单化；组件再只取展示所需身份与生命周期字段，
// 防止未来扩展 API 字段时被无意渲染。
export function standingGrantView(grant: StandingGrant) {
  return {
    title: grant.cronJobName || grant.agentId,
    agentId: grant.agentId,
    createdAtMs: grant.createdAtMs,
    expiresAtMs: grant.expiresAtMs,
    useCount: grant.useCount,
  };
}

function cloneConfig(c: AppConfig): AppConfig {
  return {
    ...c,
    hermesRemotes: (c.hermesRemotes || []).map((remote) => ({ ...remote })),
    disabledBackends: [...(c.disabledBackends || [])],
    notifications: { ...c.notifications },
    notificationPolicy: c.notificationPolicy ? { ...c.notificationPolicy, quietHours: c.notificationPolicy.quietHours ? { ...c.notificationPolicy.quietHours } : null } : undefined,
  };
}

const EMPTY: AppConfig = {
  gatewayUrl: "",
  token: "",
  locale: "",
  theme: "light",
  appIcon: "shoggoth-ip",
  hermesMode: "local",
  hermesRemotes: [],
  hermesKeepAlive: true,
  stopBackendOnQuit: false,
  disabledBackends: [],
  notifications: { chat: true, cron: true, task: true, proactive: true },
  setupCompletedAt: 0,
};

type SettingsTabId = "general" | "connections" | "tools" | "advanced";
const SETTINGS_TABS: ReadonlyArray<SettingsTabId> = ["general", "connections", "tools", "advanced"];

type ConnectionModalDraft = {
  gatewayUrl: string;
  token: string;
  hermesMode: AppConfig["hermesMode"];
  hermesRemotes: HermesRemote[];
};

type RemoteProfileValidationIssue =
  | { kind: "missing-url"; row: number }
  | { kind: "duplicate-profile"; profile: string };

// 保存前按 Hermes 最终 agent id 校验 remote 行；返回结构化问题，由页面负责翻译。
// 归一规则与 backend 的 agentIdForProfile 一致，并由跨层回归向量持续锁定。
export function validateRemoteProfilesForSave(
  remotes: ReadonlyArray<Pick<HermesRemote, "profile" | "baseUrl">>,
): RemoteProfileValidationIssue | null {
  const seenIdentities = new Set<string>();
  for (let i = 0; i < remotes.length; i += 1) {
    const remote = remotes[i];
    if (!String(remote.baseUrl || "").trim()) return { kind: "missing-url", row: i + 1 };
    const profile = String(remote.profile || "").trim() || "default";
    const safe = profile
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const identity = `hermes-${safe || "default"}`;
    if (seenIdentities.has(identity)) return { kind: "duplicate-profile", profile };
    seenIdentities.add(identity);
  }
  return null;
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const backendCatalog = useBackendCatalog();
  const backendDescriptors = useMemo(
    () => new Map(backendCatalog.map((descriptor) => [descriptor.id, descriptor])),
    [backendCatalog],
  );
  const [backends, setBackends] = useState(() => lastBackends);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatusState>("loading");
  const [runtimes, setRuntimes] = useState<RuntimeStatus[]>([]);
  const [runtimesLoading, setRuntimesLoading] = useState(true);
  const [runtimesError, setRuntimesError] = useState(false);
  const [cfg, setCfg] = useState<AppConfig>(() => ({ ...EMPTY, ...lastConnectionModes }));
  const managedModes: ManagedPluginHostModes = {
    openclaw: cfg.openclawPluginHostMode === "managed",
    hermes: cfg.hermesPluginHostMode === "managed",
  };
  const managedModesRef = useRef(managedModes); managedModesRef.current = managedModes;
  const isManagedPluginHost = (backendId: string) => (backendId === "openclaw" || backendId === "hermes") && managedModesRef.current[backendId];
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const backendUpdates = useBackendUpdates();
  const { versions, refresh: refreshVersions } = backendUpdates;
  const [activeTab, setActiveTab] = useState<SettingsTabId>("general");
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const [manageId, setManageId] = useState<string | null>(null);
  const [modalDraft, setModalDraft] = useState<ConnectionModalDraft | null>(null);
  const [modalValidationError, setModalValidationError] = useState<string | null>(null);
  const [modalSaving, setModalSaving] = useState(false);
  const confirmingCloseRef = useRef(false);
  const [standingGrants, setStandingGrants] = useState<Record<string, StandingGrantList>>({});
  const [revokingGrant, setRevokingGrant] = useState<string | null>(null);
  const [shoggothStatus, setShoggothStatus] = useState<ShoggothProductStatus | null>(null);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const shoggothStatusRef = useRef(shoggothStatus);
  shoggothStatusRef.current = shoggothStatus;
  const [shoggothError, setShoggothError] = useState(false);
  const [shoggothBusy, setShoggothBusy] = useState<"install" | "start" | "stop" | "repair" | null>(null);
  const serviceRetrySequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [themeLoaded, setThemeLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // LAN 发现开关(S3):独立小状态,加载失败静默隐藏(不影响其余设置)。
  const [lan, setLan] = useState<LanDiscoveryState | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [configFailed, setConfigFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingBackend, setTogglingBackend] = useState(false);
  const backendConnectionBusy = useRef(false);
  const [reconnectingBackends, setReconnectingBackends] = useState<string[]>([]);
  const savedConfigRef = useRef<AppConfig | null>(null);
  const pendingSavesRef = useRef(0);
  const editVersionsRef = useRef<Partial<Record<keyof AppConfig, number>>>({});
  const [tests, setTests] = useState<Record<string, ConnTestResult | "testing">>({});
  // Stable per-row ids for the remote list so test results + React keys don't
  // shift when a row above is removed (a bare array index would). Not persisted.
  const [remoteUids, setRemoteUids] = useState<string[]>([]);
  const uidSeq = useRef(0);
  const nextUid = () => String((uidSeq.current += 1));
  const lifecycleGuardRef = useRef<ReturnType<typeof createSettingsLifecycleGuard> | null>(null);
  if (!lifecycleGuardRef.current) lifecycleGuardRef.current = createSettingsLifecycleGuard();
  const lifecycleGuard = lifecycleGuardRef.current;
  const refreshReads = useRef<AbortController>();

  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const confirm = useConfirm();
  const debugOn = useDebugEnabled();
  const versionsById = useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);
  useEffect(() => { lastBackends = backends; }, [backends]);

  // Only write edited fields, in order. A slow response must not replace a newer
  // choice or another control's independently persisted configuration.
  const persistSettings = useCallback((incoming: Partial<AppConfig>): Promise<boolean> => {
    const patch = filterLegacyHostSettings(incoming, managedModesRef.current);
    const keys = Object.keys(patch) as Array<keyof AppConfig>;
    if (keys.length === 0) return settingsSaveQueue.then(() => true);
    const versions = { ...editVersionsRef.current };
    pendingSavesRef.current += 1;
    if (lifecycleGuard.isMounted()) setSaving(true);
    const reconcile = (values: AppConfig) => {
      const current = { ...cfgRef.current };
      for (const key of keys) {
        if (editVersionsRef.current[key] === versions[key]) {
          Object.assign(current, { [key]: values[key] });
        }
      }
      cfgRef.current = current;
      if (lifecycleGuard.isMounted()) setCfg(current);
    };
    const task = settingsSaveQueue.then(async (): Promise<boolean> => {
      try {
        const currentPatch = filterLegacyHostSettings(patch, managedModesRef.current);
        if (Object.keys(currentPatch).length === 0) return true;
        const saved = await updateConfig({
          ...currentPatch, setupCompletedAt: savedConfigRef.current?.setupCompletedAt || Date.now(),
        });
        const confirmed = { ...savedConfigRef.current!, setupCompletedAt: saved.setupCompletedAt };
        for (const key of keys) Object.assign(confirmed, { [key]: saved[key] });
        savedConfigRef.current = cloneConfig(confirmed);
        reconcile(saved);
        if ("theme" in patch) setTheme(saved.theme);
        if ("locale" in patch) await applyConfiguredLocale(saved.locale);
        window.dispatchEvent(new CustomEvent("openclaw:config-changed"));
        if (lifecycleGuard.isMounted() && ("gatewayUrl" in patch || "hermesMode" in patch || "hermesRemotes" in patch)) {
          const ids = ["gatewayUrl" in patch ? "openclaw" : "hermes"];
          if ("hermesMode" in patch || "hermesRemotes" in patch) ids.push("hermes");
          setReconnectingBackends((current) => [...new Set([...current, ...ids])]);
        }
        return true;
      } catch (e) {
        if (savedConfigRef.current) {
          reconcile(savedConfigRef.current);
          if ("theme" in patch) setTheme(savedConfigRef.current.theme);
        }
        toastRef.current.error(i18n.t("settings.autoSaveFailed", { msg: e instanceof Error ? e.message : String(e) }));
        return false;
      } finally {
        pendingSavesRef.current -= 1;
        if (lifecycleGuard.isMounted()) setSaving(pendingSavesRef.current > 0);
      }
    });
    settingsSaveQueue = task.then(() => undefined);
    return task;
  }, [i18n, lifecycleGuard]);

  const changeSettings = (incoming: Partial<AppConfig>) => {
    if (loading || configFailed) return;
    const patch = filterLegacyHostSettings(incoming, managedModesRef.current);
    const changed = Object.fromEntries(Object.entries(patch)
      .filter(([key, value]) => JSON.stringify(cfgRef.current[key as keyof AppConfig]) !== JSON.stringify(value))) as Partial<AppConfig>;
    if (Object.keys(changed).length === 0) return;
    for (const key of Object.keys(changed) as Array<keyof AppConfig>) {
      editVersionsRef.current[key] = (editVersionsRef.current[key] || 0) + 1;
    }
    cfgRef.current = { ...cfgRef.current, ...changed };
    setCfg(cfgRef.current);
    void persistSettings(changed);
  };

  const changeStopBackendOnQuit = async (enabled: boolean) => {
    if (enabled && !await confirm({
      title: t("settings.stopBackendOnQuitConfirmTitle"),
      message: <AlertDialog.Description render={<ul className="settings-quit-impact" />}>
        <li>{t("settings.stopBackendOnQuitInterrupt")}</li>
        <li>{t("settings.stopBackendOnQuitPause")}</li>
        <li>{t("settings.stopBackendOnQuitRetain")}</li>
      </AlertDialog.Description>,
      confirmLabel: t("settings.stopBackendOnQuitConfirm"),
      confirmVariant: "dark",
      focusCancel: true,
    })) return;
    if (lifecycleGuard.isMounted()) await persistSettings({ stopBackendOnQuit: enabled });
  };

  const refresh = useCallback(async () => {
    if (!lifecycleGuard.isMounted()) return;
    const refreshTicket = lifecycleGuard.beginRefresh();
    refreshReads.current?.abort();
    const reads = new AbortController();
    refreshReads.current = reads;
    serviceRetrySequence.current += 1;
    setTests({});
    setStandingGrants({});
    // 每个异步分支落状态前都复用同一判定，避免旧实例覆盖新页面。
    const isCurrentRefresh = () => lifecycleGuard.isRefreshCurrent(refreshTicket);
    setLoading(true);
    setConnectionStatus("loading");
    setError(null);
    setConfigFailed(false);
    // Config is a local file read (instant) — load it FIRST and unblock the form,
    // so the editable fields appear even when a backend is unreachable (getStatus
    // can block ~8s on a dead gateway). A config-load failure disables editing so we
    // never PUT an empty form back over the user's real settings.
    try {
      await settingsSaveQueue;
      if (!isCurrentRefresh()) return;
      const c = await getConfig(reads.signal);
      if (!isCurrentRefresh()) return;
      const nextConfig = { ...EMPTY, ...c };
      lastConnectionModes = { hermesPluginHostMode: c.hermesPluginHostMode, openclawPluginHostMode: c.openclawPluginHostMode };
      savedConfigRef.current = cloneConfig(nextConfig);
      setThemeLoaded(true);
      setTheme(nextConfig.theme);
      cfgRef.current = nextConfig;
      setCfg(nextConfig);
      setRemoteUids((c.hermesRemotes || []).map(() => nextUid()));
    } catch (e) {
      if (!isCurrentRefresh()) return;
      setConfigFailed(true);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrentRefresh()) setLoading(false);
    }
    if (!isCurrentRefresh()) return;
    // Status + versions fill in asynchronously; neither blocks editing/saving.
    setRuntimesLoading(true);
    setRuntimesError(false);
    getRuntimeStatuses({ signal: reads.signal }).then((items) => {
      if (!isCurrentRefresh()) return;
      setRuntimes(items);
    })
      .catch(() => { if (isCurrentRefresh()) setRuntimesError(true); })
      .finally(() => { if (isCurrentRefresh()) setRuntimesLoading(false); });
    getStatus(reads.signal)
      .then((next) => {
        if (!isCurrentRefresh()) return;
        setBackends(next.map((backend) => ({ ...backend,
          disabled: backendDescriptors.get(backend.id)?.disconnectable !== false && cfgRef.current.disabledBackends.includes(backend.id),
          connected: (backendDescriptors.get(backend.id)?.disconnectable === false || !cfgRef.current.disabledBackends.includes(backend.id)) && backend.connected,
        })));
        setConnectionStatus("ready");
        void Promise.all(next.filter((backend) => !backend.disabled).map(async (backend) => {
          try {
            return [backend.id, await listStandingGrants(backend.id, undefined, reads.signal)] as const;
          } catch {
            return null;
          }
        })).then((items) => {
          if (!isCurrentRefresh()) return;
          setStandingGrants(Object.fromEntries(items.filter((item): item is readonly [string, StandingGrantList] => !!item)));
        });
      })
      .catch(() => { if (isCurrentRefresh()) setConnectionStatus("failed"); });
    getShoggothProductStatus(reads.signal)
      .then((nextStatus) => {
        if (!isCurrentRefresh()) return;
        setShoggothStatus(nextStatus);
        setShoggothError(false);
      })
      .catch(() => {
        if (isCurrentRefresh()) setShoggothError(true);
      });
    refreshVersions(reads.signal);
  }, [lifecycleGuard, refreshVersions]);

  const shoggothRetry = useCallback(() => {
    // Retry service diagnostics without replacing the user's connection draft.
    const sequence = ++serviceRetrySequence.current;
    const isCurrent = () => lifecycleGuard.isMounted() && serviceRetrySequence.current === sequence;
    setShoggothStatus(current => current?.service.recoveryCode === "SERVICE_RECOVERY_REQUIRED" ? current : null);
    setShoggothError(false);
    void getShoggothProductStatus().then((next) => {
      if (!isCurrent()) return;
      setShoggothStatus(next);
    }).catch(() => {
      if (isCurrent()) setShoggothError(true);
    });
  }, [lifecycleGuard]);

  const runShoggothAction = async (action: "install" | "start" | "stop" | "repair") => {
    if (action === "stop") { setStopDialogOpen(true); return; }
    serviceRetrySequence.current += 1;
    setShoggothBusy(action);
    try {
      const next = await runShoggothBackgroundAction(action);
      if (!lifecycleGuard.isMounted()) return;
      setShoggothStatus(next);
      setShoggothError(false);
      if (next.service.healthy === true && next.service.pendingCommandsLocked) {
        // 待执行命令的加密状态可能晚于 Service 健康收敛，有限回读一次。
        // MCP 凭据按需初始化，不参与 Service 的启动就绪判定。
        for (const delayMs of SHOGGOTH_POST_START_REFRESH_DELAYS_MS) {
          await new Promise((resolve) => window.setTimeout(resolve, delayMs));
          if (!lifecycleGuard.isMounted()) return;
          try {
            const settledStatus = await getShoggothProductStatus();
            if (!lifecycleGuard.isMounted()) return;
            setShoggothStatus(settledStatus);
            if (!settledStatus.service.pendingCommandsLocked) break;
          } catch {
            break;
          }
        }
      }
      toast.success(t("settings.shoggothActionDone"));
    } catch {
      if (!lifecycleGuard.isMounted()) return;
      // launchctl 的 stop/repair 是异步收敛：动作响应可能在权威状态已经变化后
      // 仍返回失败。立即回读一次，让页面保留“启动/重新连接”出口；错误 toast
      // 继续显示，不能把权限失败等真实错误伪报成成功。
      try {
        const recoveredStatus = await getShoggothProductStatus();
        if (!lifecycleGuard.isMounted()) return;
        setShoggothStatus(recoveredStatus);
        setShoggothError(false);
      } catch {
        if (!lifecycleGuard.isMounted()) return;
        setShoggothError(true);
      }
      toast.error(t("settings.shoggothActionFailed"));
    } finally {
      if (lifecycleGuard.isMounted()) setShoggothBusy(null);
    }
  };

  useEffect(() => {
    lifecycleGuard.mount();
    void refresh();
    return () => {
      lifecycleGuard.unmount();
      refreshReads.current?.abort();
    };
  }, [lifecycleGuard, refresh]);
  const shoggothStartupRecoveryNeeded = shoggothBusy === null
    && shouldRecoverShoggothStartup(shoggothStatus);
  useEffect(() => {
    const initialStatus = shoggothStatusRef.current;
    if (!shoggothStartupRecoveryNeeded || !initialStatus) return;
    let current = true;
    void recoverShoggothStartup({
      initialStatus,
      getStatus: getShoggothProductStatus,
      isCurrent: () => current && lifecycleGuard.isMounted(),
      onStatus: (status) => {
        setShoggothStatus(status);
        setShoggothError(false);
      },
    }).catch(() => {});
    return () => { current = false; };
  }, [lifecycleGuard, shoggothStartupRecoveryNeeded]);
  useRegisterPageRefresh("/settings", refresh);
  useRegisterPageLoading("/settings", loading);

  const revokeGrant = async (backend: Pick<BackendStatus, "id" | "name">, grant: StandingGrant) => {
    const view = standingGrantView(grant);
    const ok = await confirm({
      title: t("settings.revokeGrantConfirmTitle"),
      message: t("settings.revokeGrantConfirmMessage", { name: view.title }),
      confirmLabel: t("settings.revokeGrant"),
      confirmVariant: "dark",
    });
    if (!ok) return;
    const busyKey = `${backend.id}:${grant.grantId}`;
    setRevokingGrant(busyKey);
    try {
      const result = await revokeStandingGrant(backend.id, grant.grantId);
      if (!result.supported) {
        setStandingGrants((current) => ({
          ...current,
          [backend.id]: { supported: false, reason: result.reason, grants: [] },
        }));
        toast.info(t("settings.standingGrantsUnavailable", { name: backend.name }));
        return;
      }
      const next = await listStandingGrants(backend.id);
      setStandingGrants((current) => ({ ...current, [backend.id]: next }));
      toast.success(t("settings.grantRevoked"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRevokingGrant(null);
    }
  };

  // 输入变化会立即作废该行的旧测试结果和所有在途响应。
  const invalidateTest = (key: string) => {
    lifecycleGuard.invalidateTest(key);
    setTests((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const createDraftFromConfig = (source: AppConfig): ConnectionModalDraft => ({
    gatewayUrl: source.gatewayUrl,
    token: source.token,
    hermesMode: source.hermesMode,
    hermesRemotes: (source.hermesRemotes || []).map((remote) => ({ ...remote })),
  });

  const updateModalDraft = (updater: (current: ConnectionModalDraft) => ConnectionModalDraft) => {
    setModalValidationError(null);
    setModalDraft((current) => updater(current ?? createDraftFromConfig(cfgRef.current)));
  };

  const setRemote = (i: number, patch: Partial<HermesRemote>) => {
    const uid = remoteUids[i];
    if (uid && ("baseUrl" in patch || "token" in patch)) invalidateTest(`hermes-${uid}`);
    updateModalDraft((current) => {
      const next = current.hermesRemotes.slice();
      next[i] = { ...next[i], ...patch };
      return { ...current, hermesRemotes: next };
    });
  };
  const addRemote = () => {
    updateModalDraft((current) => ({
      ...current,
      hermesRemotes: [...current.hermesRemotes, { profile: "default", baseUrl: "", token: "" }],
    }));
    setRemoteUids((u) => [...u, nextUid()]);
  };
  const removeRemote = (i: number) => {
    const uid = remoteUids[i];
    updateModalDraft((current) => ({
      ...current,
      hermesRemotes: current.hermesRemotes.filter((_, idx) => idx !== i),
    }));
    setRemoteUids((u) => u.filter((_, idx) => idx !== i));
    if (uid) invalidateTest(`hermes-${uid}`);
  };

  // PUT 前阻止无 URL 或最终 agent identity 碰撞，避免后端清洗后行静默消失。
  const validateRemotes = (draft: Pick<ConnectionModalDraft, "hermesMode" | "hermesRemotes">): string | null => {
    if (!REMOTE_CONNECTIONS_ENABLED || draft.hermesMode !== "remote") return null;
    const issue = validateRemoteProfilesForSave(draft.hermesRemotes);
    if (!issue) return null;
    if (issue.kind === "missing-url") return t("settings.remoteUrlRequired", { n: issue.row });
    return t("settings.remoteDuplicateProfile", { profile: issue.profile });
  };

  // LAN 发现:进页拉一次;切换写网关 plugins.allow(重启网关生效,toast 提示)。
  useEffect(() => {
    if (!REMOTE_CONNECTIONS_ENABLED) return;
    getLanDiscovery("openclaw")
      .then(setLan)
      .catch(() => setLan(null));
  }, []);
  const onToggleLan = async (v: boolean) => {
    setLanBusy(true);
    try {
      const r = await setLanDiscovery("openclaw", v);
      setLan((s) => (s ? { ...s, enabled: r.enabled } : s));
      if (r.requiresRestart) toast.success(t("settings.lanRestartHint"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLanBusy(false);
    }
  };

  // The host applies connection changes after responding to the config write.
  // Reconcile reconnecting rows without refreshing the form or its UI state.
  useEffect(() => {
    if (!cfg.gatewayAutoDiscover || managedModes.openclaw || cfg.disabledBackends.includes("openclaw")) return;
    const backend = backends.find(row => row.id === "openclaw");
    if (!backend || backend.disabled) return;
    if (!backend.connected) setReconnectingBackends(ids => ids.includes(backend.id) ? ids : [...ids, backend.id]);
    const gatewayUrl = backend.info.gatewayUrl;
    // Background discovery may finish after the form loaded. Mirror its saved
    // endpoint only while this field has never been edited in this page.
    if (backend.connected && gatewayUrl && gatewayUrl !== cfg.gatewayUrl && !editVersionsRef.current.gatewayUrl) {
      const next = { ...cfgRef.current, gatewayUrl };
      cfgRef.current = next;
      setCfg(next);
      if (savedConfigRef.current) savedConfigRef.current = { ...savedConfigRef.current, gatewayUrl };
    }
  }, [backends, cfg.gatewayAutoDiscover, cfg.gatewayUrl, cfg.disabledBackends, managedModes.openclaw]);

  useEffect(() => {
    if (reconnectingBackends.length === 0) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 180_000;
    const poll = async () => {
      try {
        const statuses = await getStatus();
        if (!active) return;
        setBackends((items) => items.map((backend) => {
          if (!reconnectingBackends.includes(backend.id)) return backend;
          const status = statuses.find((item) => item.id === backend.id);
          if (!status) return backend;
          const disabled = backendDescriptors.get(backend.id)?.disconnectable !== false && cfgRef.current.disabledBackends.includes(backend.id);
          return { ...status, disabled, connected: !disabled && status.connected };
        }));
        const completed = reconnectingBackends.filter((id) =>
          cfgRef.current.disabledBackends.includes(id) || statuses.some((status) => status.id === id && status.connected));
        if (completed.length > 0) {
          setReconnectingBackends((ids) => ids.filter((id) => !completed.includes(id)));
        }
      } catch { /* Keep the saved connection intent; a later sample may recover. */ }
      if (!active) return;
      if (Date.now() < deadline) timer = setTimeout(() => void poll(), 1_000);
      else setReconnectingBackends((ids) => ids.filter((id) => !reconnectingBackends.includes(id)));
    };
    timer = setTimeout(() => void poll(), 250);
    return () => { active = false; clearTimeout(timer); };
  }, [reconnectingBackends]);

  // Only persist disabledBackends. Draft fields, tabs and expanded rows stay in place.
  const isDisconnectable = useCallback((b: BackendStatus) => {
    const descriptor = backendDescriptors.get(b.id);
    if (descriptor) return descriptor.disconnectable;
    return ["gateway", "managed-service", "native-runtime", "builtin-service"].includes(b.info.connectionMode || "");
  }, [backendDescriptors]);
  const enabledCount = backends.filter((b) => !b.disabled).length;
  const toggleBackendConnection = async (b: BackendStatus) => {
    if (!isDisconnectable(b) || connectionStatus !== "ready" || loading || configFailed || saving || backendConnectionBusy.current) return;
    const disconnect = !b.disabled;
    if (disconnect && enabledCount <= 1) return;
    if (disconnect) {
      const mode = backendDescriptors.get(b.id)?.connectionMode || b.info.connectionMode;
      const ok = await confirm({
        title: t("settings.disconnectConfirmTitle", { name: b.name }),
        message: t(mode === "builtin-service" ? "settings.disconnectBuiltinConfirmMessage"
          : mode === "native-runtime" ? "settings.copy.disconnectNativeConfirmMessage" : "settings.disconnectConfirmMessage", { name: b.name }),
        confirmLabel: t("settings.disconnect"),
        confirmVariant: "dark",
      });
      if (!ok) return;
    }
    await applyBackendConnection(b, disconnect);
  };

  const toggleRuntimeConnection = async (runtime: RuntimeStatus) => {
    if (loading || configFailed || saving || backendConnectionBusy.current
      || !runtime.releaseEnabled || runtime.installation !== "available") return;
    if (runtime.enabled && !await confirm({
      title: t("settings.disconnectConfirmTitle", { name: runtime.name }),
      message: t("settings.copy.disconnectNativeConfirmMessage", { name: runtime.name }),
      confirmLabel: t("settings.disconnect"),
      confirmVariant: "dark",
    })) return;
    await applyBackendConnection({ id: runtime.runtime, name: runtime.name }, runtime.enabled);
  };

  const applyBackendConnection = async (b: Pick<BackendStatus, "id" | "name">, disconnect: boolean) => {
    if (saving || backendConnectionBusy.current) return;
    const current = cfgRef.current.disabledBackends || [];
    const next = disconnect ? [...new Set([...current, b.id])] : current.filter((id) => id !== b.id);
    if (disconnect && (connectionStatus !== "ready" || !backends.some((backend) => !next.includes(backend.id)))) return;
    backendConnectionBusy.current = true;
    setTogglingBackend(true);
    try {
      const saved = await updateConfig({ disabledBackends: next });
      applyDisabledBackends(saved.disabledBackends);
      if (!lifecycleGuard.isMounted()) return;
      cfgRef.current = { ...cfgRef.current, disabledBackends: saved.disabledBackends };
      setCfg(cfgRef.current);
      if (savedConfigRef.current) savedConfigRef.current.disabledBackends = [...saved.disabledBackends];
      setBackends((items) => items.map((backend) => ({ ...backend,
        disabled: backendDescriptors.get(backend.id)?.disconnectable !== false && saved.disabledBackends.includes(backend.id),
        connected: (backendDescriptors.get(backend.id)?.disconnectable === false || !saved.disabledBackends.includes(backend.id)) && backend.connected,
      })));
      if (backendDescriptors.has(b.id)) setReconnectingBackends((ids) => disconnect ? ids.filter((id) => id !== b.id) : [...new Set([...ids, b.id])]);
      toast.success(
        disconnect
          ? t("settings.disconnectedToast", { name: b.name })
          : t("settings.reconnectingToast", { name: b.name }),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      backendConnectionBusy.current = false;
      if (lifecycleGuard.isMounted()) setTogglingBackend(false);
    }
  };

  // 测试开始时领取序号，只有当前行最后发出的请求可以落状态。
  const runTest = async (key: string, spec: Parameters<typeof testConnection>[0]) => {
    if (isManagedPluginHost(spec.backend)) return;
    const testTicket = lifecycleGuard.beginTest(key);
    setTests((t) => ({ ...t, [key]: "testing" }));
    const isCurrentTest = () => lifecycleGuard.isTestCurrent(testTicket);
    try {
      const r = await testConnection(spec);
      if (!isCurrentTest()) return;
      setTests((t) => ({ ...t, [key]: r }));
    } catch (e) {
      if (!isCurrentTest()) return;
      setTests((t) => ({ ...t, [key]: { ok: false, error: e instanceof Error ? e.message : String(e) } }));
    }
  };

  const renderTest = (key: string) => {
    const r = tests[key];
    if (!r) return null;
    if (r === "testing") return <span className="muted">{t("settings.copy.testing")}</span>;
    return r.ok ? (
      <span className="status-ok">{t("settings.testOk")}</span>
    ) : (
      <span className="status-error">✗ {r.error}</span>
    );
  };

  const renderStandingGrants = (backend: Pick<BackendStatus, "id" | "name">) => {
    const result = standingGrants[backend.id];
    if (!result?.supported) return null;
    const active = result.grants.filter((grant) => !grant.revokedAtMs);
    return (
      <div className="standing-grants">
        <div className="standing-grants__head">
          <span>{t("settings.standingGrants")}</span>
          <span className="muted">{active.length}</span>
        </div>
        {active.length === 0 ? (
          <p className="ui-hint">{t("settings.noStandingGrants")}</p>
        ) : (
          <div className="standing-grants__list">
            {active.map((grant) => {
              const view = standingGrantView(grant);
              const busyKey = `${backend.id}:${grant.grantId}`;
              return (
                <div className="standing-grant" key={grant.grantId}>
                  <div className="standing-grant__body">
                    <strong>{view.title}</strong>
                    <span className="muted">{t("settings.grantAgent", { agent: view.agentId })}</span>
                    <span className="muted">
                      {view.expiresAtMs
                        ? t("settings.grantExpires", { at: new Date(view.expiresAtMs).toLocaleString() })
                        : t("settings.grantNoExpiry")}
                      {" · "}{t("settings.grantUseCount", { count: view.useCount })}
                    </span>
                  </div>
                  <button
                    className="btn-secondary btn-sm"
                    disabled={revokingGrant === busyKey}
                    onClick={() => void revokeGrant(backend, grant)}
                  >
                    {t("settings.revokeGrant")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const gatewayUrlError = !REMOTE_CONNECTIONS_ENABLED && !loading && !configFailed && !isLocalGatewayUrl(cfg.gatewayUrl)
    ? t("settings.localGatewayUrlRequired") : null;
  const activeDraft = modalDraft ?? createDraftFromConfig(cfg);
  const modalGatewayUrlError = !REMOTE_CONNECTIONS_ENABLED && !loading && !configFailed && !isLocalGatewayUrl(activeDraft.gatewayUrl)
    ? t("settings.localGatewayUrlRequired") : null;
  const openclawBackend = backends.find((b) => b.id === "openclaw");
  const openclawNeedsAttention = !!gatewayUrlError
    || (!!openclawBackend && !openclawBackend.disabled && !openclawBackend.connected && !openclawBackend.info.starting);
  const serviceNeedsAttention = shoggothError
    || (!!shoggothStatus && (
      shoggothStatus.service.healthy !== true
      || !!shoggothStatus.service.pendingCommandsLocked
      || !!shoggothStatus.background?.needsRepair
      || shoggothStatus.service.recoveryCode === "SERVICE_RECOVERY_REQUIRED"
    ));
  const connectionsNeedsAttention = openclawNeedsAttention
    || serviceNeedsAttention
    || connectionStatus === "failed"
    || backends.some((b) => !b.disabled && !b.connected && !b.info.starting)
    || backendUpdates.updates.some((u) => !isManagedPluginHost(u.id) && (u.status?.phase === "repair_required" || u.status?.ok === false));
  const isBuiltinBackend = (b: Pick<BackendStatus, "id" | "info">) =>
    (backendDescriptors.get(b.id)?.connectionMode || b.info.connectionMode) === "builtin-service";
  const hasOpenclawCard = !!openclawBackend;
  const hasShoggothCard = backends.some(isBuiltinBackend);
  const hasHermesCard = backends.some((b) => b.id === "hermes");

  // OpenClaw gateway address and authentication, edited in the OpenClaw dialog.
  const renderOpenclawGateway = () => {
    const inlineGatewayError = modalValidationError || modalGatewayUrlError;
    return (
      <div className="settings-manage-form" id="settings-openclaw">
        <Field label={t("settings.gatewayUrl")} hint={t("settings.gatewayUrlHint")}
          error={inlineGatewayError} errorId="settings-gateway-url-error">
          <TextInput
            id="settings-gateway-url"
            className="field-mono"
            aria-invalid={!!inlineGatewayError}
            aria-describedby={inlineGatewayError ? "settings-gateway-url-error" : undefined}
            disabled={loading || configFailed || modalSaving}
            value={activeDraft.gatewayUrl}
            onChange={(e) => {
              invalidateTest("openclaw");
              updateModalDraft((current) => ({ ...current, gatewayUrl: e.target.value }));
            }}
            placeholder="ws://127.0.0.1:18789"
          />
        </Field>
        <Field label={t("settings.copy.gatewayToken")} hint={t("settings.tokenHint")}>
          <TextInput
            type="password"
            className="field-mono"
            disabled={loading || configFailed || modalSaving}
            value={activeDraft.token}
            onChange={(e) => {
              invalidateTest("openclaw");
              updateModalDraft((current) => ({ ...current, token: e.target.value }));
            }}
            autoComplete="off"
          />
        </Field>
        <div className="settings-actions">
          <button
            className="btn-secondary btn-sm"
            disabled={loading || configFailed || modalSaving || !!modalGatewayUrlError}
            onClick={() => runTest("openclaw", { backend: "openclaw", gatewayUrl: activeDraft.gatewayUrl })}
          >
            {t("common.test")}
          </button>
          {renderTest("openclaw")}
        </div>
        {/* LAN 发现开关(S3):managed=false=无白名单默认已开(只读);写后重启网关生效 */}
        {REMOTE_CONNECTIONS_ENABLED && lan?.supported &&
          (lan.managed ? (
            <div className="settings-actions">
              <Switch
                checked={!!lan.enabled}
                onChange={(v) => {
                  if (!lanBusy) void onToggleLan(v);
                }}
                label={t("settings.lanDiscovery")}
              />
              <span className="ui-hint">{t("settings.lanDiscoveryHint")}</span>
            </div>
          ) : (
            <p className="ui-hint">{t("settings.lanDefaultOn")}</p>
          ))}
        {REMOTE_CONNECTIONS_ENABLED && <p className="ui-hint">
          {t("settings.tunnelNote1")}
          <span className="mono" data-selectable-text> ssh -L 18789:127.0.0.1:18789 user@host</span>
          {t("settings.tunnelNote2")}
          <span className="mono" data-selectable-text> ws://127.0.0.1:18789</span>
          {t("settings.tunnelNote3")}
        </p>}
      </div>
    );
  };

  // Remote Hermes dashboards (only when remote connections are released).
  const renderHermesRemotes = () => {
    const remoteError = modalValidationError || validateRemotes(activeDraft);
    return (
      <div className="settings-manage-form" id="settings-hermes">
        {remoteError && (
          <div className="error" role="alert">{remoteError}</div>
        )}
        <Switch
          checked={activeDraft.hermesMode === "remote"}
          disabled={loading || configFailed || modalSaving}
          onChange={(v) => updateModalDraft((current) => ({ ...current, hermesMode: v ? "remote" : "local" }))}
          label={activeDraft.hermesMode === "remote" ? t("settings.hermesRemoteMode") : t("settings.hermesLocalMode")}
        />
        {activeDraft.hermesMode === "remote" && (
          <div className="remotes">
            {activeDraft.hermesRemotes.length === 0 && <p className="muted">{t("settings.noRemotes")}</p>}
            {activeDraft.hermesRemotes.map((r, i) => {
              const uid = remoteUids[i] ?? String(i);
              const testKey = `hermes-${uid}`;
              return (
                <div key={uid} className="remote-row">
                  <div className="field-row">
                    <Field label={t("common.profile")}>
                      <TextInput
                        disabled={modalSaving}
                        value={r.profile}
                        onChange={(e) => setRemote(i, { profile: e.target.value })}
                        placeholder="default"
                      />
                    </Field>
                    <Field label={t("settings.remoteDashboardUrl")}>
                      <TextInput
                        disabled={modalSaving}
                        className="field-mono"
                        value={r.baseUrl}
                        onChange={(e) => setRemote(i, { baseUrl: e.target.value })}
                        placeholder="http://host:9119"
                      />
                    </Field>
                  </div>
                  <Field label="Token" hint={t("settings.remoteTokenHint")}>
                    <TextInput
                      type="password"
                      disabled={modalSaving}
                      className="field-mono"
                      value={r.token || ""}
                      onChange={(e) => setRemote(i, { token: e.target.value })}
                      autoComplete="off"
                    />
                  </Field>
                  <div className="settings-actions">
                    <button
                      className="btn-secondary btn-sm"
                      disabled={modalSaving}
                      onClick={() => {
                        // Empty URL → the backend would silently probe the LOCAL
                        // default dashboard and could report a misleading ✓. Refuse.
                        if (!r.baseUrl.trim()) {
                          setTests((prev) => ({
                            ...prev,
                            [testKey]: { ok: false, error: t("settings.remoteUrlRequired", { n: i + 1 }) },
                          }));
                          return;
                        }
                        runTest(testKey, { backend: "hermes", baseUrl: r.baseUrl, token: r.token });
                      }}
                    >
                      {t("common.test")}
                    </button>
                    {renderTest(testKey)}
                    <button className="btn-secondary btn-sm" disabled={modalSaving} onClick={() => removeRemote(i)}>
                      {t("common.remove")}
                    </button>
                  </div>
                </div>
              );
            })}
            <button className="btn-dark btn-sm" disabled={modalSaving} onClick={addRemote}>{t("settings.addRemote")}</button>
          </div>
        )}
      </div>
    );
  };

  // Local CLIs run through the built-in Shoggoth backend, so they live in its card.
  const showRuntimeStatus = backendCatalog.some((descriptor) => descriptor.surfaces.runtimeStatus === true);
  const renderShoggothBody = () => showRuntimeStatus ? <RuntimeStatusList
    runtimes={runtimes.map((runtime) => ({ ...runtime,
      enabled: loading || configFailed ? runtime.enabled : !cfg.disabledBackends.includes(runtime.runtime) }))}
    loading={runtimesLoading} error={runtimesError} busy={loading || saving || togglingBackend || configFailed}
    onUpdated={(runtime) => {
      const matches = (row: RuntimeStatus) => row.backendId === runtime.backendId && row.runtimeAccountId === runtime.runtimeAccountId;
      if (!lifecycleGuard.isMounted()) return;
      setRuntimes(items => items.map(item => matches(item) ? { ...item, readiness: "unverified", features: null } : item));
      void getRuntimeStatuses().then(rows => {
        const changed = rows.find(matches);
        if (changed && lifecycleGuard.isMounted()) setRuntimes(items => items.map(item => matches(item) ? changed : item));
      }).catch(() => {});
    }}
    onToggle={(runtime) => void toggleRuntimeConnection(runtime)} /> : null;

  // Every connection relies on the background service; show which ones do.
  const serviceDependents = backends.filter((b) => !b.disabled
    && (backendDescriptors.get(b.id)?.connectionMode || b.info.connectionMode) !== "native-runtime");
  const dependentChips = serviceDependents.length > 0 ? <ul className="settings-service-dependent-list">
    {serviceDependents.map((b) => <li key={b.id} className={b.connected ? "is-connected" : ""}>
      <BackendMark id={b.id} name={b.name} />{b.name}
    </li>)}
  </ul> : undefined;

  // Backend-owned settings open in a dialog so every connection card stays compact.
  const openManageModal = (id: string) => {
    setModalDraft(createDraftFromConfig(cfgRef.current));
    setModalValidationError(null);
    setModalSaving(false);
    setRemoteUids((cfgRef.current.hermesRemotes || []).map(() => nextUid()));
    setManageId(id);
  };

  const manageEntry = (id: string): {
    title: string;
    body: ReactNode;
    label: string;
    attention?: boolean;
    hasFooter?: boolean;
    isDirty?: (draft: ConnectionModalDraft) => boolean;
    prepareSave?: (draft: ConnectionModalDraft) => { error: string } | { patch: Partial<AppConfig> };
  } | null => {
    if (isManagedPluginHost(id)) return null;
    if (id === "openclaw") return {
      title: openclawBackend?.name || "OpenClaw",
      label: t("common.edit"),
      attention: openclawNeedsAttention,
      hasFooter: true,
      isDirty: (draft) => draft.gatewayUrl !== cfg.gatewayUrl || draft.token !== cfg.token,
      prepareSave: (draft) => (!REMOTE_CONNECTIONS_ENABLED && !isLocalGatewayUrl(draft.gatewayUrl))
        ? { error: t("settings.localGatewayUrlRequired") }
        : { patch: { gatewayUrl: draft.gatewayUrl, token: draft.token } },
      body: <>{renderOpenclawGateway()}{renderStandingGrants({ id, name: openclawBackend?.name || "OpenClaw" })}</>,
    };
    if (REMOTE_CONNECTIONS_ENABLED && id === "hermes") return {
      title: "Hermes",
      label: t("common.edit"),
      hasFooter: true,
      isDirty: (draft) => draft.hermesMode !== cfg.hermesMode
        || JSON.stringify(draft.hermesRemotes) !== JSON.stringify(cfg.hermesRemotes),
      prepareSave: (draft) => {
        const remoteError = validateRemotes(draft);
        return remoteError
          ? { error: remoteError }
          : { patch: { hermesMode: draft.hermesMode, hermesRemotes: draft.hermesRemotes } };
      },
      body: renderHermesRemotes(),
    };
    // Local CLIs run inside the built-in backend; nothing to switch while it is disconnected.
    const builtin = backends.find((b) => b.id === id && isBuiltinBackend(b));
    if ((builtin ? !builtin.disabled : id === "shoggoth" && !hasShoggothCard) && showRuntimeStatus) {
      return { title: builtin?.name || "Shoggoth", label: t("settings.localRuntimes"), body: renderShoggothBody() };
    }
    return null;
  };
  const renderManage = (id: string) => {
    const entry = manageEntry(id);
    return entry && <button type="button" className={`btn-secondary btn-sm${entry.attention ? " settings-manage-attention" : ""}`}
      data-manage={id} onClick={() => openManageModal(id)}>{entry.label}</button>;
  };
  const openManage = manageId ? manageEntry(manageId) : null;

  const isModalDirty = Boolean(openManage?.isDirty && modalDraft && openManage.isDirty(modalDraft));

  const clearManageModal = () => {
    setManageId(null);
    setModalDraft(null);
    setModalValidationError(null);
  };

  const requestCloseManage = async () => {
    if (modalSaving || confirmingCloseRef.current) return;
    if (isModalDirty) {
      confirmingCloseRef.current = true;
      try {
        const discard = await confirm({
          title: t("settings.discardChanges"),
          message: t("settings.discardConnectionMessage"),
          confirmLabel: t("settings.discardChanges"),
          confirmVariant: "dark",
          focusCancel: true,
        });
        if (!discard) return;
      } finally {
        confirmingCloseRef.current = false;
      }
    }
    if (lifecycleGuard.isMounted()) clearManageModal();
  };

  const saveManageModal = async () => {
    if (!manageId || !modalDraft || loading || configFailed || modalSaving) return;
    if (!openManage?.prepareSave) {
      clearManageModal();
      return;
    }
    const prepared = openManage.prepareSave(modalDraft);
    if ("error" in prepared) {
      setModalValidationError(prepared.error);
      return;
    }
    const patch = prepared.patch;
    if (!isModalDirty) {
      clearManageModal();
      return;
    }
    const filtered = filterLegacyHostSettings(patch, managedModesRef.current);
    const changed = Object.fromEntries(Object.entries(filtered)
      .filter(([key, value]) => JSON.stringify(cfgRef.current[key as keyof AppConfig]) !== JSON.stringify(value))) as Partial<AppConfig>;
    if (Object.keys(changed).length === 0) {
      clearManageModal();
      return;
    }
    for (const key of Object.keys(changed) as Array<keyof AppConfig>) {
      editVersionsRef.current[key] = (editVersionsRef.current[key] || 0) + 1;
    }
    cfgRef.current = { ...cfgRef.current, ...changed };
    setCfg(cfgRef.current);
    setModalSaving(true);
    try {
      const ok = await persistSettings(changed);
      if (ok && lifecycleGuard.isMounted()) clearManageModal();
    } finally {
      if (lifecycleGuard.isMounted()) setModalSaving(false);
    }
  };

  const tabItems: ReadonlyArray<{ id: SettingsTabId; label: string; attention?: boolean }> = [
    { id: "general", label: t("settings.category.general") },
    { id: "connections", label: t("settings.connectionsTitle"), attention: connectionsNeedsAttention },
    { id: "tools", label: t("settings.category.tools") },
    { id: "advanced", label: t("settings.category.advanced") },
  ];

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % SETTINGS_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = SETTINGS_TABS.length - 1;
    else return;
    event.preventDefault();
    const nextTab = SETTINGS_TABS[nextIndex];
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  // Keep the editors available when their backends do not report status.
  const fallbackBackends = [
    ...(REMOTE_CONNECTIONS_ENABLED && !managedModes.hermes && !hasHermesCard ? [{ id: "hermes", name: "Hermes" }] : []),
    ...(!managedModes.openclaw && !hasOpenclawCard ? [{ id: "openclaw", name: "OpenClaw" }] : []),
    ...(!hasShoggothCard && showRuntimeStatus ? [{ id: "shoggoth", name: "Shoggoth" }] : []),
  ];

  return (
    <div className="page management-page management-page--scroll-card settings-page">
      <PageHead
        title={t("settings.pageTitle")}
        subtitle={
          <span className="settings-sub">
            <span>{t("settings.pageSubtitle")}</span>
          </span>
        }
      />

      {configFailed ? (
        <div className="error">{t("settings.copy.loadFailed")}</div>
      ) : (
        error && <div className="error">{t("settings.copy.error", { msg: error })}</div>
      )}

      <div className="settings-workspace">
        <div className="settings-stack management-page__scroll-card">
          <div className="settings-tabs" role="tablist" aria-label={t("settings.categories")}>
            {tabItems.map((tab, index) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(node) => { tabRefs.current[tab.id] = node; }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`settings-tab${selected ? " settings-tab--active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  <span>{tab.label}</span>
                  {tab.attention && (
                    <span className="settings-tab-dot" aria-label={t("settings.tabNeedsAttention")} />
                  )}
                </button>
              );
            })}
          </div>

          <div
            className="settings-tabpanel"
            role="tabpanel"
            id={`settings-panel-${activeTab}`}
            aria-labelledby={`settings-tab-${activeTab}`}
          >
            {activeTab === "general" && (
              <SettingsPreferences cfg={cfg} onChange={changeSettings} disabled={loading || configFailed} themeLoaded={themeLoaded} />
            )}

            {activeTab === "connections" && (
              <div className="settings-group" id="settings-connections">
                <BackendOverview
                  backends={backends} descriptors={backendDescriptors} fallbackBackends={fallbackBackends} statusState={connectionStatus}
                  versions={new Map([...versionsById].filter(([id]) => !isManagedPluginHost(id)))} loading={loading || saving || togglingBackend}
                  updates={backendUpdates.updates.filter(row => !isManagedPluginHost(row.id))}
                  updatePending={backendUpdates.pending} updateFailed={backendUpdates.failed} onUpdate={backendUpdates.start}
                  renderManage={renderManage}
                  isDisconnectable={isDisconnectable} enabledCount={enabledCount} configFailed={configFailed}
                  onToggle={(b) => void toggleBackendConnection(b)}
                />

                {backendCatalog.filter((descriptor) => descriptor.aliases?.length).flatMap((descriptor) =>
                  [descriptor.id, ...(descriptor.surfaces.runtimeStatus ? [] : descriptor.aliases!)].filter((id) => cfg.disabledBackends.includes(id)).map((id) => (
                    <div className="settings-inline-state" key={`legacy-disabled:${id}`}>
                      <div><strong>{t("settings.legacyRuntimeDisabled", { name: id })}</strong><p>{t("settings.legacyRuntimeDisabledHint")}</p></div>
                      <button className="btn-secondary btn-sm" disabled={loading || saving || togglingBackend || configFailed}
                        onClick={() => void applyBackendConnection({ id, name: id }, false)}>{t("settings.reconnect")}</button>
                    </div>
                  ))) }

                <section className="settings-section" id="settings-service">
                  <header className="settings-section-head">
                    <h3 className="settings-h">{t("settings.serviceSubsection")}</h3>
                    <p className="settings-sech">{t("settings.serviceSharedDesc")}</p>
                  </header>
                  <ServiceSettings
                    status={shoggothStatus} error={shoggothError} busy={shoggothBusy}
                    onRetry={shoggothRetry} onAction={(action) => void runShoggothAction(action)}
                    dependents={dependentChips}
                    quitSetting={(shoggothStatus?.background.supported || cfg.stopBackendOnQuit) && <div className="settings-service-quit">
                      <Switch checked={cfg.stopBackendOnQuit === true} disabled={loading || configFailed || saving}
                        onChange={(enabled) => void changeStopBackendOnQuit(enabled)} ariaLabel={t("settings.stopBackendOnQuit")}
                        label={<span className="settings-switch-copy"><span>{t("settings.stopBackendOnQuit")}</span>
                          <small>{t("settings.stopBackendOnQuitHint")}</small></span>} />
                    </div>}
                  />
                </section>
              </div>
            )}

            {activeTab === "tools" && (
              <div className="settings-tools-grid" id="settings-tools">
                <SettingsComputerUse onServiceRestarted={shoggothRetry} />
                <SettingsBrowserUse cfg={cfg} onChange={changeSettings} disabled={loading || configFailed} />
              </div>
            )}

            {activeTab === "advanced" && (
              <div className="settings-group" id="settings-advanced-tab">
                <SettingsTelemetry />
                {SHOW_WEB_SETTINGS && <SettingsWeb />}
                <SettingsProject />
                {SHOW_UI_TOOLS && <div className="settings-advanced-group">
                  <details className="settings-advanced" id="settings-debug">
                    <summary className="settings-advanced-summary">
                      <div><h3 className="settings-h">{t("settings.copy.debug.section")}</h3><p className="settings-sech">{t("settings.debugSectionDesc")}</p></div>
                      <span className="settings-count">{t("settings.immediateEffect")}</span>
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m5 6 3 3 3-3" /></svg>
                    </summary>
                    <div className="settings-card settings-debug-card">
                      <div className="settings-heading-row">
                        <div><h4 id="settings-debug-label">{t("settings.copy.debug.toggleLabel")}</h4><p>{t("settings.debugPurpose")}</p></div>
                        <Switch checked={debugOn} onChange={setDebugEnabled} ariaLabelledBy="settings-debug-label" />
                      </div>
                      <div className="settings-debug-guide">
                        <p>{t("settings.debugInstructions")} <kbd>Shift</kbd> + {t("settings.debugClick")}</p>
                      </div>
                      {debugOn && <p className="ui-hint" role="status">{t("settings.copy.debug.toggleHint")}</p>}
                    </div>
                  </details>
                </div>}
              </div>
            )}
          </div>
        </div>
      </div>

      <Modal
        open={!!openManage}
        title={openManage?.title}
        onClose={() => void requestCloseManage()}
        dismissible={!modalSaving}
        width={640}
        className="settings-manage-modal"
        footer={openManage?.hasFooter ? (
          <div className="settings-modal-footer">
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={modalSaving}
              onClick={() => void requestCloseManage()}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn-dark btn-sm"
              disabled={loading || configFailed || modalSaving}
              onClick={() => void saveManageModal()}
            >
              {modalSaving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        ) : undefined}
      >
        {openManage?.body}
      </Modal>

      {stopDialogOpen && <BackgroundStopDialog
        onCancel={() => setStopDialogOpen(false)}
        onStopped={(status) => {
          serviceRetrySequence.current += 1;
          setShoggothStatus(status);
          setShoggothError(false);
          setStopDialogOpen(false);
          toast.success(t("settings.shoggothActionDone"));
        }}
      />}

    </div>
  );
}
