"use strict";

// Shared, path-injected config store for the desktop app and the dev harness.
//
// Single source of truth for the on-disk config.json schema. main.js binds it
// to Electron's userData path; scripts/manage-serve.cjs binds it to a dev path
// so the 设置 page is editable without Electron. HermesBackend reads it to pick
// local-spawn vs remote-dashboard mode.
//
// Schema:
//   gatewayUrl     ws:// URL of the OpenClaw gateway (may be remote)
//   gatewayAutoDiscover host-owned flag; false after an explicit URL edit
//   token          operator token for the gateway (re-seeded into the UI)
//   locale         "" follow-system | "zh-CN" | "en"
//   theme          "light" (default) | "dark" | "system" follow-OS
//   appIcon        "shoggoth-ip" (default; the bundle's own icon) | "shoggoth-logo".
//                  Applied by desktop-app-icon.js to the Dock and the Finder icon.
//   hermesMode     "local"  → spawn `hermes dashboard` per profile (default)
//                  "remote" → connect to already-running remote dashboards
//   hermesRemotes  [{ profile, baseUrl, token }] used when hermesMode==="remote"
//   hermesKeepAlive  true (default) → app 正常退出时保留自己 spawn 的 dashboard，
//                  下次启动认领复用（冷启动 ~10s 变 ~0.5s，代价是关掉 app 后
//                  每 profile 留一个 Python 进程，本机实测 5 个共 255MB）。
//                  false → 退出即杀。显式 false 仍会落盘；缺字段视为 true；
//                  非布尔脏值 fail-closed 为 false（不能被脏值带成开）。
//                  只在「app 正常退出」这一条路径生效；断开连接/自更新/模式切换
//                  仍然真杀（语义不同，见 ARCHITECTURE §9）。
//   groupChatEnabled  固定为 true，兼容旧版设置读取。旧配置中的 false 不再生效。
//   disabledBackends  backend id 列表（如 ["hermes"]）：用户在设置页「断开连接」
//                  的后端。registry 聚合/路由跳过它们，UI 隐藏对应切换项。
//   notifications  { chat, cron, task } per-category desktop-notification toggles
//                  (all on by default; task also includes Inspiration)
//   setupCompletedAt  epoch ms when the first-run setup overlay was completed or
//                  dismissed; 0 = never. The SPA auto-shows the overlay only when
//                  this is 0 AND token is empty (pre-existing installs skip it).
//   windowBounds   { width, height } of the desktop window, persisted on resize so
//                  the next launch reopens at the size the user left it.
//   companion.panelSize   Optional user-selected width and height of the expanded panel.
//   companionVoice        Desktop-only audio profile and sealed credential, excluded from read().
//   nativeConcurrency { maxActive: 1..100, startupConcurrency: 1..16, revision }
//   runtimeFrameworkFlags four explicit booleans; new installs enable the shipped framework, revisioned with
//                  nativeConcurrency and projected to the Service over IPC.
//   nativeMemory { revision, config } policy for the separately selected memory
//                  owner; CAS updates and an authenticated Service projection.
//   nativeMemorySharing { revision, config: { enabled, excludedProfiles } }
//                  independent read-only sharing policy; enabled native Profiles
//                  participate dynamically, exclusions apply in both directions.

const fs = require("node:fs");
const path = require("node:path");
const {
  normalizeInspirationShortcut,
  DEFAULT_INSPIRATION_SHORTCUT,
} = require("../desktop-inspiration-shortcut");
const {
  DEFAULT_RUNTIME_FRAMEWORK_FLAGS,
  resolveRuntimeFrameworkFlags,
} = require("../agent-service/runtime-framework-flags");
const {
  validateNativeRuntimeConfigProjection,
  NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES,
} = require("../agent-service/native-runtime-config-protocol");
const {
  validateNativeMemoryConfigProjection,
  nativeMemoryConfigError,
} = require("../agent-service/native-memory-config-protocol");
const { defaultNativeMemoryProjection } = require("../agent-service/active-memory-defaults");
const { nativeMemorySharingError } = require("../agent-service/native-memory-sharing-protocol");

const SUPPORTED_LOCALES = new Set(["", "zh-CN", "en"]);
const APP_ICON_IDS = Object.freeze(["shoggoth-ip", "shoggoth-logo"]);
const DEFAULT_APP_ICON = "shoggoth-ip";
const DEFAULT_GATEWAY_URL = "ws://127.0.0.1:18789";
const LEGACY_GATEWAY_URL = "ws://127.0.0.1:18792";

// Older installs persisted the development machine's port without recording
// whether it was chosen by the user. Only those bare defaults are migratable.
function defaultGatewayAddress(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (
      url.protocol === "ws:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      [DEFAULT_GATEWAY_URL, LEGACY_GATEWAY_URL].some((value) => new URL(value).port === url.port) &&
      url.pathname === "/" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
// 窗口尺寸：默认值与下限都住在这里（schema 唯一源），main.js 直接消费这两个常量。
const DEFAULT_WINDOW_BOUNDS = { width: 1728, height: 1117 };
const MIN_WINDOW_BOUNDS = { width: 720, height: 560 };
const DEFAULT_NATIVE_CONCURRENCY = Object.freeze({
  maxActive: 32,
  startupConcurrency: 8,
  revision: 0,
});
// Browser Use keeps sign-ins by default (isolated:false); saved choices are left as they are.
const DEFAULT_BROWSER_USE = Object.freeze({
  enabled: true,
  browser: "chrome",
  headless: false,
  isolated: false,
});

function normalizeBrowserUse(raw) {
  if (raw === undefined) return { ...DEFAULT_BROWSER_USE };
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    typeof raw.enabled !== "boolean" ||
    !["chrome", "msedge"].includes(raw.browser) ||
    typeof raw.headless !== "boolean" ||
    typeof raw.isolated !== "boolean"
  ) {
    return { ...DEFAULT_BROWSER_USE, enabled: false };
  }
  // Current macOS release uses Chrome. The browser picker stays hidden until
  // additional desktop platforms are supported.
  return {
    enabled: raw.enabled,
    browser: "chrome",
    headless: raw.headless,
    isolated: raw.isolated,
  };
}
// These features are part of the current unpublished App baseline. Low-level
// Service defaults remain disabled until Core supplies its authenticated config.
// Preserve explicit saved choices and keep invalid configuration fail-closed.
const DEFAULT_NATIVE_RUNTIME_FLAGS = Object.freeze({
  runtimeAdmissionV1: true,
  runtimeContextLifecycleV1: true,
  runtimeMultiBinding: true,
  runtimeConversationHandoff: true,
});

function projectNativeRuntimeConfig(config) {
  return validateNativeRuntimeConfigProjection({
    ...config.nativeConcurrency,
    flags: config.runtimeFrameworkFlags,
  });
}

// Product settings schema, defaults and closed validation have one authority.
// Missing fields mean a fresh install. Invalid saved values never enable sharing.
function validateNativeMemorySharingProjection(value) {
  const fail = () => {
    throw nativeMemorySharingError("NATIVE_MEMORY_SHARING_INVALID");
  };
  const plain = (input, keys) => {
    if (
      !input ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(input, key))
    )
      fail();
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(input, key);
      if (!field?.enumerable || !Object.hasOwn(field, "value")) fail();
    }
  };
  plain(value, ["revision", "config"]);
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) fail();
  plain(value.config, ["enabled", "excludedProfiles"]);
  const excluded = value.config.excludedProfiles;
  if (
    typeof value.config.enabled !== "boolean" ||
    !Array.isArray(excluded) ||
    Object.getPrototypeOf(excluded) !== Array.prototype ||
    excluded.length > 256 ||
    Reflect.ownKeys(excluded).length !== excluded.length + 1
  )
    fail();
  const excludedProfiles = Array.from({ length: excluded.length }, (_, index) => {
    const field = Object.getOwnPropertyDescriptor(excluded, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, "value")) fail();
    const profile = field.value;
    if (
      typeof profile !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(profile) ||
      ["__proto__", "prototype", "constructor"].includes(profile)
    )
      fail();
    return profile;
  });
  if (new Set(excludedProfiles).size !== excludedProfiles.length) fail();
  return Object.freeze({
    revision: value.revision,
    config: Object.freeze({
      enabled: value.config.enabled,
      excludedProfiles: Object.freeze(excludedProfiles.sort()),
    }),
  });
}
function defaultNativeMemorySharingProjection() {
  return validateNativeMemorySharingProjection({
    revision: 0,
    config: { enabled: true, excludedProfiles: [] },
  });
}
function projectNativeMemorySharingConfig(config) {
  return validateNativeMemorySharingProjection(config.nativeMemorySharing);
}
function normalizeNativeMemorySharingConfig(value) {
  if (value === undefined) return defaultNativeMemorySharingProjection();
  try {
    return validateNativeMemorySharingProjection(value);
  } catch {
    return null;
  }
}

function projectNativeMemoryConfig(config) {
  return validateNativeMemoryConfigProjection(config.nativeMemory);
}
function normalizeNativeMemoryConfig(raw) {
  if (raw === undefined) return defaultNativeMemoryProjection();
  try {
    return validateNativeMemoryConfigProjection(raw);
  } catch {
    return null;
  } // Never replace damaged policy with enabled defaults.
}

function normalizeNativeRuntimeConfig(parsed) {
  try {
    const projection = validateNativeRuntimeConfigProjection({
      ...(parsed.nativeConcurrency === undefined
        ? DEFAULT_NATIVE_CONCURRENCY
        : parsed.nativeConcurrency),
      flags:
        parsed.runtimeFrameworkFlags === undefined
          ? DEFAULT_NATIVE_RUNTIME_FLAGS
          : resolveRuntimeFrameworkFlags(parsed.runtimeFrameworkFlags),
    });
    // Revision zero means the old 100/8 product default was never edited.
    // Move that default to the new policy with a newer revision so a running
    // Service can accept the changed projection. Explicit saved edits remain.
    if (
      parsed.nativeConcurrency !== undefined &&
      projection.revision === 0 &&
      projection.maxActive === 100 &&
      projection.startupConcurrency === 8
    ) {
      return validateNativeRuntimeConfigProjection({
        ...projection,
        revision: 1,
        maxActive: DEFAULT_NATIVE_CONCURRENCY.maxActive,
        flags: { ...projection.flags, runtimeAdmissionV1: true },
      });
    }
    return projection;
  } catch {
    // Invalid persisted capacity must not turn a corrupt value into an enabled
    // higher limit. Retain safe defaults with every experimental path disabled.
    const revision =
      Number.isSafeInteger(parsed.nativeConcurrency?.revision) &&
      parsed.nativeConcurrency.revision >= 0
        ? parsed.nativeConcurrency.revision
        : 0;
    return Object.freeze({
      ...DEFAULT_NATIVE_CONCURRENCY,
      revision,
      flags: DEFAULT_RUNTIME_FRAMEWORK_FLAGS,
    });
  }
}

// 与 HermesBackend.agentIdForProfile 完全一致的最终路由身份；专项回归会把
// 两侧实现逐向量对照，防止 CJS 配置层与 backend 规则以后静默漂移。
function remoteProfileIdentity(profile) {
  const safe = String(profile || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `hermes-${safe || "default"}`;
}

// Coerce the remote-dashboard list to {profile, baseUrl, token}[]; drop entries
// without a baseUrl. baseUrl is an http(s):// origin (no trailing slash kept).
function sanitizeRemotes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIdentities = new Set();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const profile = typeof r.profile === "string" ? r.profile.trim() : "";
    let baseUrl = typeof r.baseUrl === "string" ? r.baseUrl.trim() : "";
    const token = typeof r.token === "string" ? r.token.trim() : "";
    if (!baseUrl) continue;
    baseUrl = baseUrl.replace(/\/+$/, "");
    const normalizedProfile = profile || "default";
    const identity = remoteProfileIdentity(normalizedProfile);
    // 多种 profile 文本可能塌缩到同一 agent id；只让首个合法项占用该身份。
    if (seenIdentities.has(identity)) continue;
    seenIdentities.add(identity);
    out.push({ profile: normalizedProfile, baseUrl, token });
  }
  return out;
}

// 用户显式断开的后端 id 列表；去重、丢弃非字符串。不校验 id 是否已注册——
// 后端可插拔（铁律 1），未知 id 只是不命中任何后端，无副作用。
function sanitizeDisabledBackends(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// All categories default on. The task and cron notification switches are now
// one setting; an old disabled choice in either category keeps both disabled.
function sanitizeNotifications(raw) {
  const n = raw && typeof raw === "object" ? raw : {};
  const taskAndCron = n.cron !== false && n.task !== false;
  return {
    chat: typeof n.chat === "boolean" ? n.chat : true,
    cron: taskAndCron,
    task: taskAndCron,
    proactive: typeof n.proactive === "boolean" ? n.proactive : true,
  };
}

function sanitizeNotificationPolicy(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const quiet = value.quietHours;
  const validTime = (time) => typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time);
  let validZone = false;
  try {
    if (typeof quiet?.timezone === "string") {
      new Intl.DateTimeFormat("en", { timeZone: quiet.timezone });
      validZone = true;
    }
  } catch {}
  return {
    suppressWhileFocused: value.suppressWhileFocused !== false,
    quietHours:
      quiet &&
      validZone &&
      validTime(quiet.start) &&
      validTime(quiet.end) &&
      quiet.start !== quiet.end
        ? { start: quiet.start, end: quiet.end, timezone: quiet.timezone }
        : null,
  };
}

// 只接受不小于窗口下限的有限数；坏值/缺字段一律回落默认，绝不让窗口开成 0×0。
function sanitizeWindowBounds(raw) {
  const b = raw && typeof raw === "object" ? raw : {};
  const pick = (value, min, fallback) =>
    Number.isFinite(value) && value >= min ? Math.round(value) : fallback;
  return {
    width: pick(b.width, MIN_WINDOW_BOUNDS.width, DEFAULT_WINDOW_BOUNDS.width),
    height: pick(b.height, MIN_WINDOW_BOUNDS.height, DEFAULT_WINDOW_BOUNDS.height),
  };
}

// Omit the height until the first vertical drag so an empty panel can
// still grow automatically when the first message arrives.
const MIN_COMPANION_SIZE = Object.freeze({ width: 280, height: 108 });
function companionPanelSize(size) {
  if (!Number.isSafeInteger(size?.width) || size.width < MIN_COMPANION_SIZE.width) return {};
  const { width, height } = size;
  return {
    panelSize:
      Number.isSafeInteger(height) && height >= MIN_COMPANION_SIZE.height
        ? { width, height }
        : { width },
  };
}

// Normalize any parsed object to the full, defaulted schema. Never throws.
function normalizeGroupRuntimeHosts(value) {
  try {
    return require("../group-runtime-host-protocol").normalizePeers(value);
  } catch {
    return [];
  }
}

const TELEMETRY_POLICY_VERSION = 3;

function normalizeTelemetryPreferences(raw) {
  if (
    raw !== undefined &&
    (!raw ||
      Object.getPrototypeOf(raw) !== Object.prototype ||
      ![undefined, 1, 2, TELEMETRY_POLICY_VERSION].includes(raw.policyVersion) ||
      [raw.enabled, raw.basicEnabled].some(
        (value) => value !== undefined && typeof value !== "boolean",
      ))
  )
    return null;
  return {
    enabled: raw?.enabled !== false && raw?.basicEnabled !== false,
    detailedEnabled: raw?.detailedEnabled === undefined || raw.detailedEnabled === true,
    policyVersion: TELEMETRY_POLICY_VERSION,
  };
}

function normalizeConfig(parsed) {
  const p = parsed && typeof parsed === "object" ? parsed : {};
  const localeRaw = typeof p.locale === "string" ? p.locale : "";
  const native = normalizeNativeRuntimeConfig(p);
  return {
    // Optional operator rollout, read when the Service starts. No persisted
    // setting can authorize remote delivery or override its desktop approval.
    ...(Object.hasOwn(p, "followUpStage") && {
      followUpStage: ["A", "B"].includes(p.followUpStage) ? p.followUpStage : "off",
    }),
    gatewayUrl: typeof p.gatewayUrl === "string" ? p.gatewayUrl : "",
    gatewayAutoDiscover:
      typeof p.gatewayAutoDiscover === "boolean"
        ? p.gatewayAutoDiscover
        : defaultGatewayAddress(p.gatewayUrl) && !p.token,
    token: typeof p.token === "string" ? p.token : "",
    openclawPluginHostMode: p.openclawPluginHostMode === "managed" ? "managed" : "existing",
    hermesPluginHostMode: p.hermesPluginHostMode === "managed" ? "managed" : "existing",
    locale: SUPPORTED_LOCALES.has(localeRaw) ? localeRaw : "",
    theme: p.theme === "dark" || p.theme === "system" ? p.theme : "light",
    appIcon: APP_ICON_IDS.includes(p.appIcon) ? p.appIcon : DEFAULT_APP_ICON,
    autoAppUpdates: p.autoAppUpdates === true,
    stopBackendOnQuit: p.stopBackendOnQuit === true,
    telemetry: normalizeTelemetryPreferences(p.telemetry),
    hermesMode: p.hermesMode === "remote" ? "remote" : "local",
    hermesRemotes: sanitizeRemotes(p.hermesRemotes),
    hermesKeepAlive:
      typeof p.hermesKeepAlive === "boolean"
        ? p.hermesKeepAlive
        : !Object.prototype.hasOwnProperty.call(p, "hermesKeepAlive"),
    groupChatEnabled: true,
    groupRuntimeHosts: normalizeGroupRuntimeHosts(p.groupRuntimeHosts),
    disabledBackends: sanitizeDisabledBackends(p.disabledBackends),
    notifications: sanitizeNotifications(p.notifications),
    notificationPolicy: sanitizeNotificationPolicy(p.notificationPolicy),
    setupCompletedAt:
      Number.isFinite(p.setupCompletedAt) && p.setupCompletedAt > 0 ? p.setupCompletedAt : 0,
    windowBounds: sanitizeWindowBounds(p.windowBounds),
    inspirationShortcut:
      normalizeInspirationShortcut(p.inspirationShortcut) || DEFAULT_INSPIRATION_SHORTCUT,
    companion: {
      enabled: p.companion?.enabled === true,
      ...(require("./companion-actions").validOptions(p.companion?.direct) && {
        direct: p.companion.direct,
      }),
      ...companionPanelSize(p.companion?.panelSize),
      saveScreenshots: p.companion?.saveScreenshots !== false,
      agent:
        typeof p.companion?.agent === "string" && p.companion.agent.length <= 512
          ? p.companion.agent
          : "",
    },
    nativeConcurrency: {
      maxActive: native.maxActive,
      startupConcurrency: native.startupConcurrency,
      revision: native.revision,
    },
    runtimeFrameworkFlags: { ...native.flags },
    browserUse: normalizeBrowserUse(p.browserUse),
    nativeMemory: normalizeNativeMemoryConfig(p.nativeMemory),
    nativeMemorySharing: normalizeNativeMemorySharingConfig(p.nativeMemorySharing),
  };
}

/**
 * Build a config store bound to a file path.
 * @param {string} configPath absolute path to config.json
 * @param {{ defaultGatewayUrl?: string }} [opts]
 */
function createConfigStore(configPath, { defaultGatewayUrl = DEFAULT_GATEWAY_URL } = {}) {
  // Distinguish "no file yet" (normal first run) from "file is there but
  // unparseable". Both yield defaults so callers never have to handle a throw,
  // but only the latter must block a read-merge-write from baking those defaults
  // in on top of a real token / remote list.
  function readParsed() {
    let raw;
    try {
      raw = fs.readFileSync(configPath, "utf8");
    } catch (error) {
      const missing = error?.code === "ENOENT";
      return {
        config: normalizeConfig(
          missing
            ? {}
            : {
                runtimeFrameworkFlags: DEFAULT_RUNTIME_FRAMEWORK_FLAGS,
                browserUse: null,
                nativeMemory: null,
                nativeMemorySharing: null,
              },
        ),
        corrupt: !missing,
      };
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return {
        config: normalizeConfig(parsed),
        telemetry: parsed.telemetry,
        corrupt: false,
        companionVoice: parsed.companionVoice,
      };
    } catch {
      return {
        config: normalizeConfig({
          runtimeFrameworkFlags: DEFAULT_RUNTIME_FRAMEWORK_FLAGS,
          browserUse: null,
          nativeMemory: null,
          nativeMemorySharing: null,
        }),
        corrupt: true,
      };
    }
  }

  function read() {
    return readParsed().config;
  }

  // Use a bounded, no-follow read before deriving any telemetry preference.
  function readTelemetryConfig() {
    let fd;
    try {
      fd = fs.openSync(
        configPath,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
      );
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1) return { status: "read_error" };
      if (before.size > 1024 * 1024) return { status: "invalid" };
      const bytes = Buffer.alloc(before.size + 1);
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
      const after = fs.fstatSync(fd);
      const current = fs.lstatSync(configPath);
      if (
        length !== before.size ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        current.dev !== after.dev ||
        current.ino !== after.ino
      )
        return { status: "read_error" };
      let parsed;
      try {
        parsed = JSON.parse(bytes.subarray(0, length).toString("utf8"));
      } catch {
        return { status: "parse_error" };
      }
      if (!parsed || Object.getPrototypeOf(parsed) !== Object.prototype)
        return { status: "invalid" };
      return { status: "ok", parsed };
    } catch (error) {
      return { status: error?.code === "ENOENT" && fd === undefined ? "missing" : "read_error" };
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* health-only read */
        }
      }
    }
  }

  function getReadStatus() {
    return readTelemetryConfig().status;
  }

  function getTelemetryPreferences() {
    const { status, parsed } = readTelemetryConfig();
    const preferences = status === "ok" ? normalizeTelemetryPreferences(parsed.telemetry) : null;
    const raw = parsed?.telemetry;
    const needsMigration =
      !!preferences &&
      (raw?.policyVersion !== TELEMETRY_POLICY_VERSION ||
        Object.hasOwn(raw, "basicEnabled") ||
        typeof raw.enabled !== "boolean" ||
        typeof raw.detailedEnabled !== "boolean");
    return {
      status: status === "ok" && !preferences ? "invalid" : status,
      preferences,
      needsMigration,
    };
  }

  // The desktop telemetry IPC owns this writer. Ordinary settings saves retain
  // the file's preference, including an unfamiliar future policy version.
  function writeTelemetryPreferences(field, enabled) {
    const { status, parsed } = readTelemetryConfig();
    const preferences = status === "ok" ? normalizeTelemetryPreferences(parsed.telemetry) : null;
    if (
      !preferences ||
      (field !== undefined &&
        (!["enabled", "detailedEnabled"].includes(field) || typeof enabled !== "boolean"))
    ) {
      throw new Error("TELEMETRY_PREFERENCES_UNAVAILABLE");
    }
    if (field !== undefined) preferences[field] = enabled;
    persist({ ...parsed, telemetry: preferences });
    return preferences;
  }

  // Partial update: provided fields override current, everything else persists.
  function write(patch, { discoveredGateway = false, companionVoice } = {}) {
    if (patch && Object.hasOwn(patch, "groupRuntimeHosts"))
      require("../group-runtime-host-protocol").normalizePeers(patch.groupRuntimeHosts);
    const {
      config: current,
      telemetry: storedTelemetry,
      corrupt,
      companionVoice: storedVoice,
    } = readParsed();
    if (corrupt) {
      // The values may still be recoverable by hand; discarding a user's operator
      // token because one byte got truncated is worse than an orphaned backup.
      const backup = `${configPath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(configPath, backup);
        console.warn(`[config] ${configPath} was unreadable; preserved at ${backup}`);
      } catch {
        /* best-effort */
      }
    }
    const telemetry = corrupt
      ? { enabled: false, detailedEnabled: false, policyVersion: TELEMETRY_POLICY_VERSION }
      : storedTelemetry;
    const next = normalizeConfig({ ...current, ...(patch || {}), telemetry });
    next.gatewayUrl = next.gatewayUrl.trim();
    // The host discovery writer preserves automatic tracking. Any ordinary URL
    // save is an explicit choice, including a user-entered default port.
    next.gatewayAutoDiscover = Object.hasOwn(patch || {}, "gatewayUrl")
      ? discoveredGateway
      : current.gatewayAutoDiscover;
    const voice = companionVoice === undefined ? storedVoice : companionVoice;
    persist({ ...next, telemetry, ...(voice ? { companionVoice: voice } : {}) });
    return next;
  }

  function persist(next) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    // Atomic: write-then-rename. A crash or ENOSPC mid-write leaves the previous
    // file intact rather than a truncated one that reads back as "unconfigured"
    // and gets overwritten with defaults on the next save.
    const tmp = `${configPath}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, configPath);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* nothing to clean up */
      }
      throw err;
    }
  }

  function writeNativeRuntimeConfig(input) {
    const { config: current, corrupt } = readParsed();
    if (corrupt) {
      throw Object.assign(
        new Error(NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES.NATIVE_RUNTIME_CONFIG_INVALID),
        {
          code: "NATIVE_RUNTIME_CONFIG_INVALID",
        },
      );
    }
    if (
      !Number.isSafeInteger(input?.expectedRevision) ||
      input.expectedRevision !== current.nativeConcurrency.revision
    ) {
      throw Object.assign(
        new Error(NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES.NATIVE_RUNTIME_CONFIG_STALE),
        {
          code: "NATIVE_RUNTIME_CONFIG_STALE",
        },
      );
    }
    const projection = validateNativeRuntimeConfigProjection({
      revision: current.nativeConcurrency.revision + 1,
      maxActive: input.maxActive,
      startupConcurrency: input.startupConcurrency,
      flags: input.flags,
    });
    return write({
      nativeConcurrency: {
        revision: projection.revision,
        maxActive: projection.maxActive,
        startupConcurrency: projection.startupConcurrency,
      },
      runtimeFrameworkFlags: projection.flags,
    });
  }

  function writeNativeMemoryConfig(input) {
    const { config: current, corrupt } = readParsed();
    if (corrupt || current.nativeMemory === null)
      throw nativeMemoryConfigError("NATIVE_MEMORY_CONFIG_INVALID");
    if (
      !input ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).sort().join(",") !== "config,expectedRevision"
    )
      throw nativeMemoryConfigError("NATIVE_MEMORY_CONFIG_INVALID");
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== current.nativeMemory.revision
    ) {
      throw nativeMemoryConfigError("NATIVE_MEMORY_CONFIG_STALE");
    }
    const next = validateNativeMemoryConfigProjection({
      revision: current.nativeMemory.revision + 1,
      config: input.config,
    });
    return write({ nativeMemory: next });
  }

  function writeNativeMemorySharingConfig(input) {
    const { config: current, corrupt } = readParsed();
    if (corrupt || current.nativeMemorySharing === null)
      throw nativeMemorySharingError("NATIVE_MEMORY_SHARING_INVALID");
    if (
      !input ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== 2 ||
      ["config", "expectedRevision"].some((key) => {
        const field = Object.getOwnPropertyDescriptor(input, key);
        return !field?.enumerable || !Object.hasOwn(field, "value");
      })
    )
      throw nativeMemorySharingError("NATIVE_MEMORY_SHARING_INVALID");
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== current.nativeMemorySharing.revision
    ) {
      throw nativeMemorySharingError("NATIVE_MEMORY_SHARING_STALE");
    }
    const next = validateNativeMemorySharingProjection({
      revision: current.nativeMemorySharing.revision + 1,
      config: input.config,
    });
    return write({ nativeMemorySharing: next });
  }

  // First run: drop an editable file with the default gateway pre-filled.
  function ensure({ telemetryDisabled = false } = {}) {
    if (fs.existsSync(configPath)) return;
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        JSON.stringify(
          normalizeConfig({
            gatewayUrl: defaultGatewayUrl,
            telemetry: telemetryDisabled ? { enabled: false, detailedEnabled: false } : undefined,
          }),
          null,
          2,
        ),
        { mode: 0o600, flag: "wx" },
      );
    } catch {
      /* best-effort */
    }
  }

  return {
    read,
    write,
    writeNativeRuntimeConfig,
    writeNativeMemoryConfig,
    writeNativeMemorySharingConfig,
    // Check companion consent and the selected provider in one file revision.
    readCompanionAccess() {
      const { config, companionVoice } = readParsed();
      const live = companionVoice?.realtime;
      const provider = require("../desktop-companion-providers").findModel(live?.model)?.provider;
      return {
        ...config.companion,
        realtime: live?.enabled === true ? live.model : null,
        share: !!provider && live?.providers?.[provider]?.agentContext === true,
      };
    },
    readCompanionVoice: () => readParsed().companionVoice,
    writeCompanionVoice: (value) => write({}, { companionVoice: value }),
    ensure,
    getReadStatus,
    getTelemetryPreferences,
    writeTelemetryPreferences,
    path: configPath,
  };
}

module.exports = {
  createConfigStore,
  normalizeConfig,
  TELEMETRY_POLICY_VERSION,
  remoteProfileIdentity,
  sanitizeRemotes,
  sanitizeNotifications,
  sanitizeDisabledBackends,
  sanitizeWindowBounds,
  MIN_COMPANION_SIZE,
  SUPPORTED_LOCALES,
  APP_ICON_IDS,
  DEFAULT_APP_ICON,
  DEFAULT_GATEWAY_URL,
  LEGACY_GATEWAY_URL,
  DEFAULT_WINDOW_BOUNDS,
  MIN_WINDOW_BOUNDS,
  DEFAULT_NATIVE_CONCURRENCY,
  projectNativeRuntimeConfig,
  projectNativeMemoryConfig,
  projectNativeMemorySharingConfig,
  validateNativeMemorySharingProjection,
  defaultNativeMemorySharingProjection,
  DEFAULT_BROWSER_USE,
  normalizeBrowserUse,
};
