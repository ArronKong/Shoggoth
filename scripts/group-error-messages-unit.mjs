#!/usr/bin/env node
// Verifies natural-language group and direct chat error formatting in both zh-CN and en,
// ensuring raw ALL_CAPS error codes never leak into visible user copy while hover diagnostics stay intact.
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const uiRequire = createRequire(path.join(root, "app/manage-ui/package.json"));
const { load } = require("./fixtures/load-ui-typescript.cjs");
const {
  PUBLIC_MESSAGES: GROUP_PROTOCOL_MESSAGES,
} = require("../app/agent-service/group-chat-protocol");
const catalog = require("../app/agent-service/chat-error-messages.json");

const zhLocale = load("i18n/locales/zh-CN.ts").default;
const enLocale = load("i18n/locales/en.ts").default;
const enChatErrors = load("i18n/chatErrorMessages.en.ts").default;
const { GROUP_ERROR_ZH, GROUP_ERROR_EN } = load("i18n/groupErrorCatalog.ts");
const { formatGroupTurnFailure, formatGroupJournalError, formatGroupError } = load(
  "lib/groupErrorMessages.ts",
);
const { isBareErrorCode, translateGatewayError } = load("lib/gatewayErrors.ts");

const i18n = uiRequire("i18next").createInstance();
await i18n.init({
  lng: "zh-CN",
  fallbackLng: false,
  interpolation: { escapeValue: false },
  resources: {
    "zh-CN": {
      translation: {
        ...zhLocale,
        groupChat: { ...zhLocale.groupChat, errors: GROUP_ERROR_ZH },
      },
      chatErrors: catalog,
    },
    en: {
      translation: {
        ...enLocale,
        groupChat: { ...enLocale.groupChat, errors: GROUP_ERROR_EN },
      },
      chatErrors: enChatErrors,
    },
  },
});
const tZh = i18n.getFixedT("zh-CN");
const tEn = i18n.getFixedT("en");
const RAW_CODE_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/u;

// 1. Every group error resource entry must have English copy with zero Chinese leakage.
function walkStrings(obj, prefix = "") {
  const entries = [];
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") entries.push([next, v]);
    else if (v && typeof v === "object") entries.push(...walkStrings(v, next));
  }
  return entries;
}
for (const [key, value] of walkStrings(GROUP_ERROR_EN)) {
  assert.doesNotMatch(value, /\p{Script=Han}/u, `English group error ${key} contains Han chars`);
  assert.doesNotMatch(value, RAW_CODE_RE, `English group error ${key} leaks raw error code`);
}
for (const [key, value] of walkStrings(GROUP_ERROR_ZH)) {
  assert.doesNotMatch(value, RAW_CODE_RE, `Chinese group error ${key} leaks raw error code`);
}

// 2. Group turn_failed: RUNTIME_TURN_FAILED with & without upstream failure details.
{
  const noDetailZh = formatGroupTurnFailure({ errorCode: "RUNTIME_TURN_FAILED" }, "育儿专家", tZh);
  assert.ok(noDetailZh.text.includes("育儿专家"));
  assert.doesNotMatch(noDetailZh.text, RAW_CODE_RE);
  assert.equal(
    noDetailZh.text.includes("原生会话"),
    false,
    "group chat copy must not reference hidden native sessions",
  );
  assert.match(noDetailZh.title, /RUNTIME_TURN_FAILED/);

  const noDetailEn = formatGroupTurnFailure({ errorCode: "RUNTIME_TURN_FAILED" }, "Parenting", tEn);
  assert.ok(noDetailEn.text.includes("Parenting"));
  assert.doesNotMatch(noDetailEn.text, RAW_CODE_RE);
  assert.doesNotMatch(noDetailEn.text, /\p{Script=Han}/u);

  const balanceZh = formatGroupTurnFailure(
    {
      errorCode: "RUNTIME_TURN_FAILED",
      failure: {
        message: "Insufficient Balance (request_id: r1)",
        httpStatus: 402,
        upstreamCode: "QUOTA",
      },
    },
    "育儿专家",
    tZh,
  );
  assert.match(balanceZh.text, /余额不足/u);
  assert.doesNotMatch(balanceZh.text, RAW_CODE_RE);
  assert.match(balanceZh.title, /Insufficient Balance/);
  assert.match(balanceZh.title, /HTTP 402/);
  assert.match(balanceZh.title, /RUNTIME_TURN_FAILED/);

  const auth401Zh = formatGroupTurnFailure(
    {
      errorCode: "RUNTIME_TURN_FAILED",
      failure: { message: "Invalid API key", httpStatus: 401 },
    },
    "营养专家",
    tZh,
  );
  assert.match(auth401Zh.text, /登录或 API Key 验证失败/u);
  assert.doesNotMatch(auth401Zh.text, RAW_CODE_RE);

  const notFound404En = formatGroupTurnFailure(
    {
      errorCode: "RUNTIME_TURN_FAILED",
      failure: { message: "Not Found", httpStatus: 404 },
    },
    "Nutrition",
    tEn,
  );
  assert.match(notFound404En.text, /endpoint was not found/i);
  assert.doesNotMatch(notFound404En.text, /\p{Script=Han}/u);

  const freeQuotaZh = formatGroupTurnFailure(
    {
      errorCode: "RUNTIME_QUOTA_EXHAUSTED",
      failure: { message: "Free usage limit reached", upstreamCode: "FreeUsageLimitError" },
    },
    "育儿专家",
    tZh,
  );
  assert.match(freeQuotaZh.text, /免费用量已达上限/u);
}

// 3. All known runtime / context / secret / operational / group / host / external / unknown codes produce natural language.
const turnCodes = [
  ...Object.keys(catalog.runtime),
  ...Object.keys(catalog.productContext),
  ...Object.keys(catalog.chatSecrets),
  ...Object.keys(catalog.chatRequests),
  ...Object.keys(catalog.chatOperational),
  "GROUP_TURN_INTERACTION_UNSUPPORTED",
  "GROUP_TURN_NO_ANSWER",
  "GROUP_TURN_TIMEOUT",
  "GROUP_TURN_START_FAILED",
  "GROUP_TURN_FAILED",
  "GROUP_TURN_INTERRUPTED",
  "GROUP_EXTERNAL_START_UNCONFIRMED",
  "GROUP_EXTERNAL_RUN_LOST",
  "GROUP_EXTERNAL_UNAVAILABLE",
  "GROUP_EXTERNAL_SESSION_LOST",
  "GROUP_HOST_AUTH_FAILED",
  "GROUP_HOST_UNAVAILABLE",
  "GROUP_HOST_IDENTITY_MISMATCH",
  "GROUP_HOST_LEASE_EXPIRED",
  "GROUP_HOST_CAPACITY",
  "GROUP_HOST_AGENT_MISSING",
  "GROUP_HOST_UNKNOWN_FUTURE",
  "HERMES_EXECUTION_FAILED",
  "HERMES_EXECUTION_UNCONFIRMED",
  "HERMES_INTERACTION_UNSUPPORTED",
  "OPENCLAW_RUN_FAILED",
  "OPENCLAW_RUN_TIMED_OUT",
  "OPENCLAW_AGENT_UNAVAILABLE",
  "OPENCLAW_RESPONSE_UNCONFIRMED",
  "GROUP_CHAT_MODEL_UNAVAILABLE",
  "GROUP_CHAT_MODEL_CATALOG_UNAVAILABLE",
  "SOME_FUTURE_UNKNOWN_CODE",
];
for (const code of turnCodes) {
  for (const [lang, t] of [
    ["zh-CN", tZh],
    ["en", tEn],
  ]) {
    const out = formatGroupTurnFailure({ errorCode: code }, "Alpha", t);
    assert.ok(out.text.trim().length > 0, `${lang} empty output for ${code}`);
    assert.doesNotMatch(out.text, RAW_CODE_RE, `${lang} leaked raw code for ${code}: ${out.text}`);
    assert.ok(out.title?.includes(code), `${lang} title missing diagnostic code ${code}`);
    if (lang === "en")
      assert.doesNotMatch(
        out.text,
        /\p{Script=Han}/u,
        `en output contains Han for ${code}: ${out.text}`,
      );
  }
}

// 4. All 23 send journal / draft / lookup codes translate cleanly without raw codes.
const journalCodes = [
  "GROUP_DRAFT_CONFLICT",
  "GROUP_JOURNAL_ALREADY_OPEN",
  "GROUP_JOURNAL_BLOCKED",
  "GROUP_JOURNAL_CALLER_REQUIRED",
  "GROUP_JOURNAL_CALLER_RETIRED",
  "GROUP_JOURNAL_COMMIT_UNKNOWN",
  "GROUP_JOURNAL_CORRUPT",
  "GROUP_JOURNAL_FULL",
  "GROUP_JOURNAL_INVALID",
  "GROUP_JOURNAL_MIGRATED",
  "GROUP_JOURNAL_NATIVE_UNAVAILABLE",
  "GROUP_JOURNAL_OWNER_CHANGED",
  "GROUP_JOURNAL_RECOVERY_CHANGED",
  "GROUP_JOURNAL_RECOVERY_UNAVAILABLE",
  "GROUP_JOURNAL_SCOPE_UNAVAILABLE",
  "GROUP_JOURNAL_UNAVAILABLE",
  "GROUP_JOURNAL_UNSAFE_PATH",
  "GROUP_JOURNAL_WRITE_FAILED",
  "GROUP_SEND_LOOKUP_IDENTITY_MISMATCH",
  "GROUP_SEND_LOOKUP_UNKNOWN",
  "GROUP_SEND_LOOKUP_UNVERIFIED",
  "GROUP_SEND_NOT_FOUND",
  "GROUP_SEND_PAYLOAD_CONFLICT",
  "GROUP_JOURNAL_FUTURE_CODE",
];
for (const code of journalCodes) {
  for (const [lang, t] of [
    ["zh-CN", tZh],
    ["en", tEn],
  ]) {
    const out = formatGroupJournalError(code, t);
    assert.doesNotMatch(out.text, RAW_CODE_RE, `${lang} journal error leaked ${code}: ${out.text}`);
    assert.equal(out.title, code);
    if (lang === "en")
      assert.doesNotMatch(
        out.text,
        /\p{Script=Han}/u,
        `en journal error contains Han for ${code}: ${out.text}`,
      );
  }
}

// 5. All 43 group-chat-protocol PUBLIC_MESSAGES translate to natural language in both zh-CN and en (by code and by Chinese copy).
for (const [code, zhCopy] of Object.entries(GROUP_PROTOCOL_MESSAGES)) {
  const byCodeZh = formatGroupError(Object.assign(new Error(zhCopy), { code }), tZh);
  const byCodeEn = formatGroupError(Object.assign(new Error(zhCopy), { code }), tEn);
  const byCopyEn = formatGroupError(new Error(zhCopy), tEn);
  assert.doesNotMatch(byCodeZh, RAW_CODE_RE, `protocol zh leaked ${code}`);
  assert.doesNotMatch(
    byCodeEn,
    /\p{Script=Han}/u,
    `protocol en by code contains Han for ${code}: ${byCodeEn}`,
  );
  assert.doesNotMatch(
    byCopyEn,
    /\p{Script=Han}/u,
    `protocol en by copy contains Han for ${code}: ${byCopyEn}`,
  );
}

// 6. Direct chat + group network/HTTP/bare-code errors translate cleanly.
for (const [raw, expectedZhRe, expectedEnRe] of [
  ["Failed to fetch", /网络连接失败/u, /Network connection failed/i],
  ["Load failed", /网络连接失败/u, /Network connection failed/i],
  ["WebSocket is not open", /连接已断开/u, /Lost connection/i],
  ["HTTP 503", /HTTP 503/u, /HTTP 503/i],
  ["HTTP 429", /限流/u, /Too many requests/i],
  ["Shoggoth 任务未完成 (SOME_UNKNOWN_CODE)", /没有完成/u, /could not be completed/i],
  ["Shoggoth 请求失败 (SOME_UNKNOWN_CODE)", /未能完成/u, /could not be completed/i],
  ["SECRET_MODEL_PROJECTION_UNAVAILABLE", /私密信息/u, /private information/i],
  ["MEMORY_FLUSH_FAILED", /记忆/u, /memory/i],
  [
    "Antigravity 未能加载 Shoggoth 工具，本次任务未完成；请重试，若持续失败请重启 App",
    /后台服务/u,
    /background service/i,
  ],
  ["启动 Shoggoth Helper 失败，请重试或重启 App", /后台服务/u, /background service/i],
  ["初始化 Shoggoth 工具失败，请重试或重启 App", /后台服务/u, /background service/i],
]) {
  const zhOut = translateGatewayError(raw, tZh);
  const enOut = translateGatewayError(raw, tEn);
  assert.match(zhOut, expectedZhRe, `zh direct error mismatch for ${raw}: ${zhOut}`);
  assert.match(enOut, expectedEnRe, `en direct error mismatch for ${raw}: ${enOut}`);
  assert.doesNotMatch(zhOut, RAW_CODE_RE, `zh direct error leaked code for ${raw}: ${zhOut}`);
  assert.doesNotMatch(enOut, RAW_CODE_RE, `en direct error leaked code for ${raw}: ${enOut}`);
  assert.doesNotMatch(
    enOut,
    /\p{Script=Han}/u,
    `en direct error contains Han for ${raw}: ${enOut}`,
  );
}
assert.match(
  formatGroupTurnFailure({ errorCode: "ANTIGRAVITY_MCP_UNAVAILABLE" }, "育儿专家", tZh).text,
  /后台服务/u,
);
assert.match(
  formatGroupError(new Error("群聊记录需要恢复，请重新启动 Shoggoth 后核对原消息"), tZh),
  /后台服务/u,
);
assert.match(
  formatGroupError(new Error("群聊记录需要恢复，请重新启动 Shoggoth 后核对原消息"), tEn),
  /background service/i,
);
assert.match(formatGroupJournalError("GROUP_JOURNAL_NATIVE_UNAVAILABLE", tZh).text, /重启 App/u);
// Unknown domain-specific bare codes stay untouched in translateGatewayError (so domain views keep their own maps)
// while ChatPage detects bare codes with isBareErrorCode and renders natural language fallback.
assert.equal(translateGatewayError("UNKNOWN_DOMAIN_CODE", tZh), "UNKNOWN_DOMAIN_CODE");
assert.equal(isBareErrorCode("UNKNOWN_DOMAIN_CODE"), true);
assert.equal(isBareErrorCode("API"), false);

console.log(
  `PASS: verified ${turnCodes.length} group turn codes, ${journalCodes.length} journal codes, ${Object.keys(GROUP_PROTOCOL_MESSAGES).length} protocol codes, and direct chat errors in zh-CN + en`,
);
