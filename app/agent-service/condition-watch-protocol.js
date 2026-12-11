const crypto = require("node:crypto");
const path = require("node:path");
const { canonicalJson } = require("./tool-registry");
const { serviceError } = require("./security");
const { publicUrl } = require("./web-service");

function watchSetupCommand(composio = false) {
  const archive = path.resolve(__dirname, "../..");
  if (path.basename(archive) !== "app.asar")
    return "node scripts/configure-" + (composio ? "composio" : "connector") + "-watch.cjs";
  const entry = path
    .join(path.dirname(archive), "configure-connector-watch.command")
    .replaceAll("'", "'\\''");
  return "'" + entry + "'" + (composio ? " --composio" : "");
}

const MIN_INTERVAL = 60_000;
const MAX_INTERVAL = 7 * 86_400_000;
const COMPOSIO_CONNECT_TOOLKITS = Object.freeze(["gmail", "github"]);
function composioWatchContinuation(setupId, alias) {
  return {
    operationId: `watch-connect-${setupId.slice(6)}`,
    prompt: `[Composio watch authorization completed] Continue saved watch setup ${setupId} with account alias ${alias}.`,
  };
}

function isComposioWatchContinuation(content) {
  if (typeof content?.operationId !== "string" || typeof content.text !== "string") return false;
  const match = content.text.match(
    /^\[Composio watch authorization completed\] Continue saved watch setup (setup-[a-f0-9]{64}) with account alias ([a-z][a-z0-9_-]{0,47})\.$/u,
  );
  return (
    !!match && content.operationId === composioWatchContinuation(match[1], match[2]).operationId
  );
}

function isComposioWatchContinuationRun(run) {
  return (
    run?.source === "chat" &&
    typeof run.idempotencyKey === "string" &&
    /^shoggoth:chat-send:watch-connect-[a-f0-9]{64}$/u.test(run.idempotencyKey)
  );
}
const SOURCE_KINDS = [
  "public_json",
  "public_html",
  "product_offer",
  "feed",
  "directory",
  "log_file",
  "heartbeat_file",
  "composio_trigger",
  "connector_event",
];
const ACTIONS = ["agent_review"];
const COMPARISONS = {
  public_json: ["equals", "lt", "lte", "gt", "gte", "changed"],
  public_html: ["equals", "contains", "changed"],
  product_offer: ["lt", "lte", "equals"],
  heartbeat_file: ["stale_for"],
  feed: ["new_item"],
  directory: ["new_entry"],
  log_file: ["new_line"],
  composio_trigger: ["new_event"],
  connector_event: ["new_event"],
};
const MESSAGES = Object.freeze({
  WATCH_INVALID: "「帮你盯」的参数或条件无效",
  WATCH_UNAVAILABLE: "「帮你盯」暂不可用",
  WATCH_NOT_FOUND: "找不到这条「帮你盯」提醒",
  WATCH_CONFLICT: "这条提醒已更新，请读取当前状态后再操作",
  WATCH_CAPACITY: "已达到「帮你盯」的数量或请求限额",
  WATCH_TEST_REQUIRED: "请先通过当前定义的试跑",
  WATCH_ACCESS_DENIED: "当前用户消息或工作区未授权这条提醒",
  WATCH_TARGET_INVALID: "原会话或原成员不可用",
  WATCH_SETUP_STALE:
    "这份待办已变更、已撤回或不属于当前会话。请从原会话读取待办，只核实仍不明确的条件。",
  WATCH_SETUP_AMBIGUOUS:
    "这条用户消息对应多份守望方案。请用 watch_list 查找本次选择对应的待办，带上它的 setupId 继续。",
  WATCH_SETUP_QUOTE:
    "sourceQuote 请填本轮用户的相关原话，或刚刚实际点选的选项原文。较长委托可引用相关一段。跨回合接续待办请带上 setupId。",
  WATCH_SETUP_CRITERIA:
    "reviewInstruction 请沿用待办已保存的条件，或逐字引用用户委托中的筛选条件。用户未指定时可省略该字段。",
  WATCH_SETUP_CONFIRM:
    "请用 watch_prepare 保存完整方案，向用户说明来源和条件。可用返回的 confirmationQuestionId 展示“确认启用”选项，或接收用户在原会话的简短确认。",
  WATCH_SOURCE_INVALID: "来源内容无法解析为所需的值",
  WATCH_SOURCE_DENIED: "来源超出这条提醒的读取范围",
  WATCH_TIMEOUT: "读取来源超时",
  WATCH_SOURCE_UNAVAILABLE: "暂时无法读取来源",
  WATCH_RATE_LIMITED: "来源或本机请求已限流",
  WATCH_CANCELED: "这条提醒已暂停、变更或停止",
  WATCH_DELIVERY_UNAVAILABLE: "无法确认原会话的投递状态",
  WATCH_REVIEW_UNAVAILABLE: "当前助理的默认模型通道无法进行无工具复核",
  WATCH_REVIEW_LIMITED: "这条提醒或所属助理的复核次数已达上限",
  WATCH_REVIEW_INVALID: "模型复核结果无效或引用了其他证据",
  WATCH_REVIEW_USAGE_UNKNOWN: "模型复核的用量未能确认",
  WATCH_REVIEW_UNCERTAIN: "模型复核未能确认完成，需从该命中手动重试",
  WATCH_REVIEW_CONTEXT_CHANGED: "这条提醒引用的对话已变化，可以用当前可见的内容重试",
  WATCH_REVIEW_ROUTE_CHANGED: "模型复核期间助理的模型或通道已变化",
  WATCH_COMPOSIO_SETUP: "请检查当前助理的 Composio 连接器、事件账号和接收通道",
  WATCH_COMPOSIO_PUSH: "Composio 未确认该账号和触发器支持推送，请检查连接和 webhook 配置",
  WATCH_COMPOSIO_PROJECT_CHANGE: "更换项目或项目密钥时，请在配置命令中明确使用 --replace",
  WATCH_CONNECTOR_SETUP: "请先在此助理的连接器中启用事件来源，并完成来源所需的订阅授权",
  WATCH_GMAIL_HISTORY_EXPIRED:
    "Gmail 历史游标已失效，这条提醒有一段收件空档。请在本机重新建立账号订阅，从新基线继续。",
  WATCH_GITHUB_PERMISSION:
    "GitHub 未授权此账号管理该仓库的 webhook，请核对应用的仓库访问权限，或由仓库管理员设置",
  WATCH_CONNECTOR_EVENT: "此连接器或账号尚未确认支持指定事件",
  WATCH_OFFER_UNVERIFIED: "尚不能核实所选规格、卖家或报价，已保留上次可信值",
  WATCH_EVIDENCE_INCOMPLETE: "现有证据不足以判断，已保存待核实记录",
  WATCH_MAIL_PAGE_EXPIRED: "邮件翻页标记已失效，将从已确认的游标恢复",
  WATCH_MAIL_GONE: "这封邮件已不可读取，补收覆盖范围已记录",
  WATCH_MAIL_EVIDENCE: "当前连接无法核实邮件内容，等待补读",
  WATCH_EVENT_ONLY: "「帮你盯」正在等待来源推送，收到后可在提醒记录中查看",
});

function fail(code = "WATCH_INVALID") {
  throw serviceError(code, MESSAGES[code]);
}
function digest(value) {
  return crypto.createHash("sha256").update(canonicalJson(value)).digest("hex");
}
function isObject(value) {
  return value && Object.getPrototypeOf(value) === Object.prototype;
}
function fields(value, required, optional = []) {
  return (
    isObject(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  );
}
function validText(value, max) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= max &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}
// User requests can span lines. Names, identifiers and evidence remain single-line.
function validWatchQuote(value, max = 2048) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= max &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  );
}
const validWatchActivityText = (value) => validWatchQuote(value, 64 * 1024);
// Sources shown beside a delivered notice: a label, an optional https link and an optional detail line.
const validActivitySource = (source) =>
  source !== null &&
  typeof source === "object" &&
  fields(source, ["label"], ["href", "detail"]) &&
  validText(source.label, 1024) &&
  (source.href === undefined ||
    (validText(source.href, 4096) && /^https:\/\//iu.test(source.href))) &&
  (source.detail === undefined || validText(source.detail, 2048));
const validActivityConversation = (value) =>
  value !== null &&
  typeof value === "object" &&
  (value.kind === "chat"
    ? fields(value, ["kind", "sessionKey"]) && opaqueId(value.sessionKey)
    : value.kind === "group" &&
      fields(value, ["kind", "groupId", "ownerScope"]) &&
      opaqueId(value.groupId) &&
      opaqueId(value.ownerScope));
const isSetupId = (value) => typeof value === "string" && /^setup-[a-f0-9]{64}$/u.test(value);
const opaqueId = (value) => typeof value === "string" && /^[\w.:-]{1,256}$/u.test(value);
const isWatchId = (value) => typeof value === "string" && /^watch-[a-f0-9]{64}$/u.test(value);
const isEventId = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const at = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const revision = (value) => Number.isSafeInteger(value) && value > 0;
const scalar = (value) =>
  typeof value === "boolean" || Number.isSafeInteger(value) || validText(value, 512);
const secretName =
  /token|secret|pass(?:word|wd)?|api[-_]?key|auth(?:orization)?|signature|credential|session|^sig$|^key$/iu;

function watchUrl(value) {
  if (!validText(value, 2048)) fail("WATCH_SOURCE_DENIED");
  let url;
  try {
    url = publicUrl(value);
  } catch {
    fail("WATCH_SOURCE_DENIED");
  }
  if (
    url.protocol !== "https:" ||
    url.port ||
    !url.hostname.includes(".") ||
    [...url.searchParams.keys()].some((key) => secretName.test(key))
  )
    fail("WATCH_SOURCE_DENIED");
  return url;
}

const isLocalSource = (source) => ["directory", "log_file", "heartbeat_file"].includes(source.kind);
const isEventSource = (source) => ["composio_trigger", "connector_event"].includes(source?.kind);
function literalText(value, limit = 512) {
  const text = value
    .replace(/\s+/gu, " ")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    .replace(/[\u0000-\u001f\u007f\p{Bidi_Control}]/gu, "")
    .trim();
  return text.length <= limit ? text : text.slice(0, limit).toWellFormed();
}
const accountAlias = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,47}$/u.test(value);
const triggerSlug = (value) => typeof value === "string" && /^[A-Z][A-Z0-9_]{1,119}$/u.test(value);
const safeKey = (key) =>
  /^[A-Za-z0-9_-]{1,80}$/u.test(key) &&
  !["__proto__", "constructor", "prototype"].includes(key) &&
  !/token|secret|password|api[-_]?key|private[-_]?key|authorization|^auth$|signature|credential|cookie/iu.test(
    key,
  );
const eventField = (field) =>
  typeof field === "string" &&
  field.length <= 128 &&
  field.split(".").length <= 6 &&
  field.split(".").every(safeKey);
function safeConfig(value, depth = 0) {
  if (depth > 5) return false;
  if (isObject(value))
    return (
      Object.keys(value).length <= 32 &&
      Object.entries(value).every(
        ([key, child]) =>
          safeKey(key) && !/webhook|callback|egress/iu.test(key) && safeConfig(child, depth + 1),
      )
    );
  if (Array.isArray(value))
    return value.length <= 32 && value.every((child) => safeConfig(child, depth + 1));
  return value === null || scalar(value);
}

function normalizeSource(source) {
  if (!isObject(source) || !SOURCE_KINDS.includes(source.kind)) fail();
  if (source.kind === "product_offer")
    return require("./condition-watch-offer").offerSource(source);
  if (isEventSource(source)) {
    if (
      !fields(source, ["kind", "account", "slug"], ["config", "select", "mail"]) ||
      !accountAlias(source.account) ||
      !triggerSlug(source.slug) ||
      (source.kind === "connector_event" &&
        source.config !== undefined &&
        (!isObject(source.config) || Object.keys(source.config).length)) ||
      (source.config !== undefined &&
        (!isObject(source.config) ||
          !safeConfig(source.config) ||
          Buffer.byteLength(JSON.stringify(source.config)) > 4096)) ||
      (source.select !== undefined &&
        (!Array.isArray(source.select) ||
          !source.select.length ||
          source.select.length > 6 ||
          !source.select.every(eventField) ||
          new Set(source.select).size !== source.select.length))
    )
      fail();
    if (source.mail !== undefined) {
      const m = source.mail;
      if (
        source.kind !== "composio_trigger" ||
        source.slug !== "GMAIL_NEW_GMAIL_MESSAGE" ||
        !fields(
          m,
          [],
          [
            "senders",
            "subjectKeywords",
            "excludeKeywords",
            "repliesOnly",
            "excludeMarketing",
            "readBody",
            "delivery",
          ],
        ) ||
        (m.delivery !== undefined && !["digest", "immediate"].includes(m.delivery)) ||
        ["repliesOnly", "excludeMarketing", "readBody"].some(
          (key) => key in m && typeof m[key] !== "boolean",
        ) ||
        ["senders", "subjectKeywords", "excludeKeywords"].some(
          (key) =>
            key in m &&
            (!Array.isArray(m[key]) ||
              !m[key].length ||
              m[key].length > 12 ||
              m[key].some(
                (value) =>
                  !validText(value, 160) ||
                  (key === "senders" && !/^[^\s@<>]+@[^\s@<>]+$/u.test(value)),
              )),
        )
      )
        fail();
    }
    return {
      kind: source.kind,
      account: source.account,
      slug: source.slug,
      config: source.config ?? {},
      ...(source.select ? { select: [...source.select] } : {}),
      ...(source.mail && {
        mail: {
          ...source.mail,
          ...(source.mail.senders && { senders: source.mail.senders.map((s) => s.toLowerCase()) }),
        },
      }),
    };
  }
  if (isLocalSource(source)) {
    if (
      !fields(source, ["kind", "path"]) ||
      !validText(source.path, 1024) ||
      ((source.kind !== "directory" || source.path !== ".") &&
        source.path.split("/").some((part) => !part || part.startsWith(".") || /[\\:]/u.test(part)))
    )
      fail();
    return { kind: source.kind, path: source.path };
  }
  const extra =
    source.kind === "public_json" ? ["path"] : source.kind === "public_html" ? ["elementId"] : [];
  if (!fields(source, ["kind", "url", ...extra])) fail();
  const result = { kind: source.kind, url: watchUrl(source.url).href };
  if (source.kind === "public_json") {
    if (
      !Array.isArray(source.path) ||
      source.path.length > 16 ||
      source.path.some(
        (part) => !validText(part, 100) || ["__proto__", "constructor", "prototype"].includes(part),
      )
    )
      fail();
    result.path = [...source.path];
  }
  if (source.kind === "public_html") {
    if (typeof source.elementId !== "string" || !/^[\w:.-]{1,128}$/u.test(source.elementId)) fail();
    result.elementId = source.elementId;
  }
  return result;
}

function normalizeDefinition(input) {
  if (
    !fields(
      input,
      ["name", "source", "predicate"],
      [
        "intervalMs",
        "confirmation",
        "notifyIfInitiallyMatched",
        "stopAfterDelivery",
        "deadlineAt",
        "action",
        "reviewInstruction",
      ],
    ) ||
    !validText(input.name, 160)
  )
    fail();
  const source = normalizeSource(input.source);
  const { predicate } = input;
  if (!isObject(predicate) || !COMPARISONS[source.kind].includes(predicate.op)) fail();
  const { op } = predicate;
  const numeric = ["lt", "lte", "gt", "gte"].includes(op);
  const additions = ["new_item", "new_entry", "new_line", "new_event"].includes(op);
  const valueRequired = !additions && !["changed", "stale_for"].includes(op);
  const filterFields =
    op === "new_item"
      ? ["titleContains"]
      : op === "new_entry"
        ? ["prefix", "extension"]
        : op === "new_event"
          ? ["field", "contains", "equals"]
          : numeric
            ? ["unit"]
            : [];
  const required =
    op === "stale_for"
      ? ["durationMs"]
      : op === "new_line"
        ? ["contains"]
        : valueRequired
          ? ["value"]
          : [];
  if (
    !fields(predicate, ["op", ...required], filterFields) ||
    (op === "new_event" &&
      (Number(Object.hasOwn(predicate, "contains")) + Number(Object.hasOwn(predicate, "equals")) !==
        Number(Object.hasOwn(predicate, "field")) ||
        (predicate.field !== undefined && !eventField(predicate.field)))) ||
    (op === "stale_for" &&
      (!Number.isSafeInteger(predicate.durationMs) ||
        predicate.durationMs < MIN_INTERVAL ||
        predicate.durationMs > MAX_INTERVAL)) ||
    (source.kind === "product_offer" &&
      (op === "equals"
        ? predicate.value !== true
        : predicate.unit !== source.currency || predicate.value < 0)) ||
    (valueRequired && !scalar(predicate.value)) ||
    (op === "new_line" && !validText(predicate.contains, 128)) ||
    (numeric && (!Number.isSafeInteger(predicate.value) || !validText(predicate.unit, 40))) ||
    (source.kind === "public_html" && valueRequired && !validText(predicate.value, 512)) ||
    filterFields.some((key) => Object.hasOwn(predicate, key) && !validText(predicate[key], 128))
  )
    fail();
  const intervalMs = isEventSource(source)
    ? null
    : (input.intervalMs ?? (isLocalSource(source) ? MIN_INTERVAL : 5 * MIN_INTERVAL));
  const confirmation = input.confirmation ?? 1;
  const notifyIfInitiallyMatched =
    input.notifyIfInitiallyMatched ??
    (source.kind === "product_offer" || source.kind === "heartbeat_file");
  const stopAfterDelivery = input.stopAfterDelivery ?? false;
  const deadlineAt = input.deadlineAt ?? null;
  // Older clients may still request notify. Every accepted definition uses Agent review.
  const action = input.action === "notify" ? "agent_review" : (input.action ?? "agent_review");
  if (
    (isEventSource(source)
      ? input.intervalMs != null
      : !Number.isSafeInteger(intervalMs) ||
        intervalMs < MIN_INTERVAL ||
        intervalMs > MAX_INTERVAL) ||
    ![1, 2].includes(confirmation) ||
    ((additions || op === "stale_for") && confirmation !== 1) ||
    typeof notifyIfInitiallyMatched !== "boolean" ||
    ((additions || op === "changed") && notifyIfInitiallyMatched) ||
    typeof stopAfterDelivery !== "boolean" ||
    (deadlineAt !== null && !at(deadlineAt)) ||
    !ACTIONS.includes(action) ||
    (input.reviewInstruction !== undefined && !validWatchQuote(input.reviewInstruction, 512))
  )
    fail();
  return {
    name: input.name.trim(),
    source,
    predicate: { ...predicate },
    intervalMs,
    confirmation,
    notifyIfInitiallyMatched,
    stopAfterDelivery,
    deadlineAt,
    action,
    ...(input.reviewInstruction ? { reviewInstruction: input.reviewInstruction } : {}),
  };
}

function explainDefinitionArguments({ source, predicate, intervalMs }) {
  const problems = [];
  const supported =
    typeof source.kind === "string" && Object.hasOwn(COMPARISONS, source.kind)
      ? COMPARISONS[source.kind]
      : null;
  if (supported && typeof predicate.op === "string" && !supported.includes(predicate.op)) {
    problems.push(
      `definition.source.kind 为 ${source.kind} 时，definition.predicate.op 可用 ${supported.join("、")}`,
    );
  }
  if (isEventSource(source) && intervalMs != null) {
    problems.push("事件来源由连接器推送，请省略 definition.intervalMs");
  }
  return problems;
}

const METHODS = Object.freeze({
  "watch.capabilities": [],
  "watch.list": [],
  "watch.get": ["watchId"],
  "watch.activities": ["sinceMs", "cursor", "limit"],
  "watch.create": ["operationId", "definition", "target"],
  "watch.update": ["operationId", "watchId", "expectedRevision", "definition"],
  "watch.replay": ["watchId", "scenario"],
  "watch.test": ["watchId", "expectedRevision"],
  "watch.setEnabled": ["operationId", "watchId", "expectedRevision", "enabled"],
  "watch.checkNow": ["operationId", "watchId", "expectedRevision"],
  "watch.history": ["watchId"],
  "watch.delete": ["operationId", "watchId", "expectedRevision"],
  "watch.retryEvent": ["operationId", "watchId", "expectedRevision", "eventId"],
});
const optionalParams = {
  "watch.list": ["profileId", "agentId", "cursor", "limit"],
  "watch.history": ["cursor", "limit"],
};

function validateParams(method, args) {
  if (
    !Object.hasOwn(METHODS, method) ||
    !fields(args, METHODS[method], optionalParams[method] || [])
  )
    fail();
  if (method === "watch.activities") {
    if (
      !at(args.sinceMs) ||
      !(args.cursor === null || validActivityCursor(args.cursor)) ||
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > 50
    )
      fail();
    return args;
  }
  if (
    (Object.hasOwn(args, "watchId") && !isWatchId(args.watchId)) ||
    (Object.hasOwn(args, "operationId") && !opaqueId(args.operationId)) ||
    (Object.hasOwn(args, "expectedRevision") && !revision(args.expectedRevision)) ||
    (Object.hasOwn(args, "eventId") && !isEventId(args.eventId)) ||
    (args.scenario !== undefined && !["silent", "hit", "error"].includes(args.scenario)) ||
    (Object.hasOwn(args, "enabled") && typeof args.enabled !== "boolean") ||
    (args.profileId != null && !opaqueId(args.profileId)) ||
    (args.agentId != null && (!opaqueId(args.agentId) || args.profileId != null)) ||
    (args.cursor != null &&
      !(method === "watch.list" ? isWatchId(args.cursor) : revision(args.cursor))) ||
    (args.limit !== undefined &&
      (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 15))
  )
    fail();
  if (
    method === "watch.create" &&
    (!fields(args.target, ["sessionKey"]) || !opaqueId(args.target.sessionKey))
  )
    fail();
  return {
    ...args,
    ...(Object.hasOwn(args, "definition")
      ? { definition: normalizeDefinition(args.definition) }
      : {}),
  };
}

function validateWatch(watch) {
  if (
    !fields(
      watch,
      [
        "id",
        "profileId",
        "agentId",
        "definition",
        "state",
        "revision",
        "version",
        "nextDueAt",
        "reason",
        "target",
        "failure",
        "lastSuccessAt",
        "value",
        "preview",
      ],
      ["reviewAvailable", "eventDelivery", "mailboxStatus", "lastObservation"],
    ) ||
    !isWatchId(watch.id) ||
    !opaqueId(watch.profileId) ||
    (watch.agentId !== null && !opaqueId(watch.agentId)) ||
    !revision(watch.revision) ||
    !revision(watch.version) ||
    !["draft", "enabled", "paused", "finishing", "completed", "blocked"].includes(watch.state) ||
    (watch.nextDueAt !== null && !at(watch.nextDueAt)) ||
    (watch.lastSuccessAt !== null && !at(watch.lastSuccessAt)) ||
    (watch.value !== null && !scalar(watch.value)) ||
    (watch.reviewAvailable !== undefined && typeof watch.reviewAvailable !== "boolean") ||
    (watch.eventDelivery !== undefined &&
      (!isEventSource(watch.definition.source) ||
        !fields(watch.eventDelivery, ["mode", "status"]) ||
        !["webhook", "event_stream", "long_poll"].includes(watch.eventDelivery.mode) ||
        !["received", "waiting_for_first_event", "receiver_unavailable"].includes(
          watch.eventDelivery.status,
        )))
  )
    fail("WATCH_UNAVAILABLE");
  if (
    watch.lastObservation != null &&
    (!fields(watch.lastObservation, ["at", "outcome", "reason", "reviewState", "decision"]) ||
      !at(watch.lastObservation.at) ||
      !validText(watch.lastObservation.outcome, 64))
  )
    fail("WATCH_UNAVAILABLE");
  if (
    watch.mailboxStatus &&
    (!fields(watch.mailboxStatus, [
      "mode",
      "lastSyncedAt",
      "reason",
      "gap",
      "delivery",
      "retryAt",
    ]) ||
      !["ready", "recovering", "attention"].includes(watch.mailboxStatus.mode))
  )
    fail("WATCH_UNAVAILABLE");
  normalizeDefinition(watch.definition);
  const { target } = watch;
  const targetKey = target?.kind === "chat" ? "sessionKey" : "groupId";
  if (
    !fields(target, ["kind", "name", targetKey], ["unavailable"]) ||
    !["chat", "group"].includes(target.kind) ||
    !opaqueId(target[targetKey]) ||
    (target.name !== null && typeof target.name !== "string") ||
    (target.unavailable !== undefined && target.unavailable !== true)
  )
    fail("WATCH_UNAVAILABLE");
  return watch;
}

const validActivityCursor = (cursor) =>
  fields(cursor, ["at", "id"]) && at(cursor.at) && isEventId(cursor.id);

function validateResult(method, result) {
  if (method === "watch.capabilities") {
    if (
      !fields(
        result,
        ["available", "sourceKinds", "minIntervalMs", "maxIntervalMs"],
        ["actions"],
      ) ||
      result.available !== true ||
      !Array.isArray(result.sourceKinds) ||
      result.sourceKinds.some((kind) => !SOURCE_KINDS.includes(kind)) ||
      (result.actions !== undefined &&
        (!Array.isArray(result.actions) ||
          result.actions.some((action) => !ACTIONS.includes(action))))
    )
      fail("WATCH_UNAVAILABLE");
  } else if (method === "watch.activities") {
    if (
      !fields(result, ["items", "nextCursor"]) ||
      !Array.isArray(result.items) ||
      result.items.length > 50 ||
      result.items.some(
        (row) =>
          !fields(
            row,
            ["id", "occurredAt", "agentId", "title"],
            ["summary", "sources", "conversation"],
          ) ||
          !isEventId(row.id) ||
          !at(row.occurredAt) ||
          !validText(row.title, 160) ||
          (row.agentId !== null && !opaqueId(row.agentId)) ||
          (row.summary !== undefined && !validWatchActivityText(row.summary)) ||
          (row.sources !== undefined &&
            (row.summary === undefined ||
              !Array.isArray(row.sources) ||
              row.sources.length > 50 ||
              !row.sources.every(validActivitySource))) ||
          (row.conversation !== undefined &&
            (row.summary === undefined || !validActivityConversation(row.conversation))),
      ) ||
      (result.nextCursor !== null &&
        (!validActivityCursor(result.nextCursor) ||
          result.items.at(-1)?.id !== result.nextCursor.id ||
          result.items.at(-1)?.occurredAt !== result.nextCursor.at))
    )
      fail("WATCH_UNAVAILABLE");
  } else if (method === "watch.list") {
    if (
      !fields(result, ["watches", "nextCursor"]) ||
      !Array.isArray(result.watches) ||
      result.watches.length > 15 ||
      (result.nextCursor !== null && !isWatchId(result.nextCursor))
    )
      fail("WATCH_UNAVAILABLE");
    result.watches.forEach(validateWatch);
  } else if (method === "watch.replay") {
    if (
      !fields(result, ["scenario", "outcome", "reason", "next", "simulated"]) ||
      result.simulated !== true ||
      !["hit", "silent", "error"].includes(result.outcome) ||
      !["agent_review", "wait", "retry"].includes(result.next)
    )
      fail("WATCH_UNAVAILABLE");
  } else if (method === "watch.history") {
    if (
      !fields(result, ["checks", "nextCursor"]) ||
      !Array.isArray(result.checks) ||
      result.checks.length > 15 ||
      (result.nextCursor !== null && !revision(result.nextCursor)) ||
      result.checks.some(
        (item) =>
          !isEventId(item?.id) ||
          !isWatchId(item.watchId) ||
          !at(item.startedAt) ||
          (item.finishedAt !== null && !at(item.finishedAt)) ||
          (item.event !== null && !isEventId(item.event?.id)),
      )
    )
      fail("WATCH_UNAVAILABLE");
  } else if (method === "watch.delete") {
    if (
      !fields(result, ["watchId", "deleted"]) ||
      !isWatchId(result.watchId) ||
      result.deleted !== true
    )
      fail("WATCH_UNAVAILABLE");
  } else if (method === "watch.checkNow") {
    if (!fields(result, ["checkId"]) || !isEventId(result.checkId)) fail("WATCH_UNAVAILABLE");
  } else {
    if (!fields(result, ["watch"], ["watchId", "eventId"])) fail("WATCH_UNAVAILABLE");
    validateWatch(result.watch);
  }
  return result;
}

const toolMethods = Object.freeze({
  watch_prepare: "prepare",
  watch_create: "setup",
  watch_list: "watch.list",
  watch_get: "watch.get",
  watch_test: "watch.test",
  watch_replay: "watch.replay",
  watch_set_enabled: "watch.setEnabled",
  watch_update: "watch.update",
  watch_check_now: "watch.checkNow",
  watch_history: "watch.history",
  watch_delete: "watch.delete",
  watch_retry_event: "watch.retryEvent",
  watch_composio_triggers: "catalog",
  watch_connector_events: "connectorCatalog",
});
const releaseWatchExample = {
  sourceQuote: "Watch OWNER/REPO for new stable releases and tell me here.",
  definition: {
    name: "Stable GitHub releases",
    source: {
      kind: "public_json",
      url: "https://api.github.com/repos/OWNER/REPO/releases/latest",
      path: ["tag_name"],
    },
    predicate: { op: "changed" },
  },
};
const watchRevisionExample = {
  watchId: `watch-${"0".repeat(64)}`,
  expectedRevision: 1,
  sourceQuote: releaseWatchExample.sourceQuote,
};
const toolDescriptions = {
  watch_prepare:
    "Save an unfinished Watching alert before asking for connector setup or clarification. Use the user's own words in sourceQuote. Copy their review criteria verbatim into reviewInstruction, or omit it. After a choice in this turn, use the original request or the exact selected option as sourceQuote. The Service resolves the selection to the author’s request. Pin the known source identity in source (kind, and known account, slug, URL, SKU or path). For an understood Gmail or supported GitHub Composio push watch needing a personal account, pass connectToolkit=gmail or github and source.kind=composio_trigger. This shows a secure browser authorization card in this direct chat. Finish the turn. The original chat continues automatically after the user authorizes it. To amend, pass setupId and the latest reply, with the complete revised reviewInstruction if it changed. To discard a canceled request pass setupId and cancel=true. To finish use watch_create with setupId and the short current reply. An unstaged direct-chat discussion can be recovered with earlierUserQuotes and its complete definition. If needsDefinition is true, supply the resolved definition on this setupId before asking the user. If needsConfirmation is true, show the exact proposal. For a choice in this chat, use the returned confirmationQuestionId as the question id and offer Confirm and Cancel in the user’s language. A short affirmative chat reply also works.",
  watch_create: [
    'Create, preview and enable a Watching alert in this conversation. In replies call the feature 帮你盯 in Chinese and Watching in English. Pass sourceQuote and definition at the top level. Put name, source and predicate inside definition. Use predicate.op. For public_json, source.path is an array of JSON keys, such as ["tag_name"]. For public_html, source.elementId is the literal HTML id.',
    `For stable releases on a public GitHub repository use this argument shape: ${JSON.stringify(releaseWatchExample)}. Replace OWNER/REPO and use the current user's exact words. The first successful check establishes a baseline. This polling source needs no event connector.`,
    "For a pending watch, pass setupId and quote the current follow-up. After a choice in this turn, follow it and pass either the exact selected option or the original user-written excerpt as sourceQuote. The Service keeps the author’s request as evidence. Preserve the saved criteria. Copy additional user criteria verbatim into definition.reviewInstruction. An assistant's wording or an attachment cannot authorize creation.",
    "For event watches, discover the account and slug via watch_connector_events or watch_composio_triggers. Use connector_event or composio_trigger with new_event and omit intervalMs. To filter before review, supply field with exactly one of equals or contains. Composio Gmail uses source.mail for senders, repliesOnly, subjectKeywords, excludeKeywords, excludeMarketing and readBody. Continuous Gmail watches digest over 60 seconds by default. Use immediate delivery if requested.",
    "Use product_offer for a specific SKU and currency with lt/lte in minor units or equals true for availability. Supply verified jsonFields for a merchant JSON API. Use heartbeat_file with stale_for and durationMs for a workspace heartbeat, or log_file with a relative path and new_line with a literal contains filter.",
    "Check watch.state and watch.preview. A draft with a failed preview is inactive. Report preview.reason and keep the draft for correction. Use watch_update with the existing watchId to fix the definition. Every hit goes to this Agent for a report or dismiss decision. Use preview.offer for the verified price and variant. If a hit is already queued, report that in the reply.",
  ].join(" "),
  watch_connector_events:
    "List authorized direct connector event sources in this chat. Pass {} to list account aliases. Pass {account: \"alias from the list\"} to read the account's event types and fields. Verify a GitHub account's repositoryId against the requested repository. For Gmail look for GMAIL_NEW_MESSAGE on a configured Google Workspace account. Use the exact alias and slug with watch_create.",
  watch_composio_triggers:
    "Discover push events for this direct chat. Pass toolkit=gmail or github to check this Agent's matching accounts, receiver status and setup steps. No arguments lists every authorized alias. Supply an account to list its trigger types, and an optional slug to see configuration and payload fields. Use nextCursor for another page.",
  watch_list:
    "List this Agent's Watching alerts in the current conversation. The first page includes brief pendingSetups. Pass a setupId by itself to read that request's full source, criteria and proposal. Follow nextCursor for more watches.",
  watch_get:
    "Read a Watching alert in this conversation. Pass watchId from watch_list. The result includes the revision used as expectedRevision for updates, previews and enabling.",
  watch_replay:
    "Simulate a matching, quiet or failed probe using a synthetic sample for this watch. No source, model, delivery, or live state is touched.",
  watch_test:
    "Preview a saved watch. Pass watchId, expectedRevision from the latest watch receipt, and sourceQuote from the current user message. Check watch.preview.ok and watch.preview.reason. The preview leaves the live baseline and notifications alone.",
  watch_set_enabled:
    "Enable or pause a saved watch. Pass watchId, expectedRevision from the latest receipt, sourceQuote from the current user message and enabled as a boolean. Enable only after a successful preview for the current definition.",
  watch_update:
    "Edit a saved watch. Pass watchId, expectedRevision from watch_get, sourceQuote from the current user message and the complete definition shaped like watch_create. Keep existing criteria or copy the user's revised criteria verbatim. After a source or condition change, use the returned revision in watch_test, then use the preview receipt's revision in watch_set_enabled.",
  watch_check_now:
    "Perform a real check for an enabled watch. A hit requires an Agent decision before any message can appear.",
  watch_history:
    "Read checks, hits, model review outcomes and delivery receipts for a watch in the current conversation. Follow nextCursor for older checks.",
  watch_delete: "Delete a Watching alert after the user explicitly asks to remove it.",
  watch_retry_event:
    "Retry the specified existing hit when the user requests it. A failed or unconfirmed model review can use another model call. A delivery retry reconciles the receipt in the original conversation.",
};
const readTools = new Set([
  "watch_replay",
  "watch_list",
  "watch_get",
  "watch_history",
  "watch_composio_triggers",
  "watch_connector_events",
]);
const schemaObject = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const string = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const setupSourceSchema = schemaObject(
  {
    kind: { enum: SOURCE_KINDS },
    account: string(48),
    slug: string(120),
    url: string(2048),
    path: string(1024),
    sku: string(120),
  },
  ["kind"],
);
const definitionSchema = schemaObject(
  {
    name: string(160),
    intervalMs: { type: ["integer", "null"], minimum: MIN_INTERVAL, maximum: MAX_INTERVAL },
    source: {
      oneOf: [
        schemaObject(
          {
            kind: { const: "public_json" },
            url: string(2048),
            path: {
              type: "array",
              maxItems: 16,
              items: string(100),
              description: 'Ordered JSON keys, e.g. ["tag_name"] or ["data","status"].',
            },
          },
          ["kind", "url", "path"],
        ),
        schemaObject(
          {
            kind: { const: "public_html" },
            url: string(2048),
            elementId: {
              ...string(128),
              description: 'Literal HTML id attribute, e.g. "release-tag" for id="release-tag".',
            },
          },
          ["kind", "url", "elementId"],
        ),
        schemaObject({ kind: { const: "feed" }, url: string(2048) }, ["kind", "url"]),
        schemaObject(
          {
            kind: { const: "product_offer" },
            url: string(2048),
            sku: string(120),
            seller: string(120),
            currency: string(3),
            jsonFields: schemaObject(
              Object.fromEntries(
                [
                  "rows",
                  "sku",
                  "price",
                  "currency",
                  "name",
                  "seller",
                  "condition",
                  "availability",
                  "url",
                  "priceBasis",
                  "eligibility",
                  "shippingDetails",
                ].map((key) => [key, { type: "array", maxItems: 12, items: string(80) }]),
              ),
              ["rows", "sku", "price", "currency"],
            ),
            amountUnit: { enum: ["major", "minor"] },
            condition: { enum: ["NewCondition", "UsedCondition", "RefurbishedCondition"] },
            priceBasis: { enum: ["regular", "member", "coupon", "trade_in"] },
            eligibility: string(120),
            shippingCountry: string(2),
            requireInStock: { type: "boolean" },
            confirmedOnly: { type: "boolean" },
          },
          ["kind", "url", "sku", "currency"],
        ),
        schemaObject({ kind: { const: "heartbeat_file" }, path: string(1024) }, ["kind", "path"]),
        schemaObject({ kind: { const: "directory" }, path: string(1024) }, ["kind", "path"]),
        schemaObject({ kind: { const: "log_file" }, path: string(1024) }, ["kind", "path"]),
        schemaObject(
          {
            kind: { enum: ["composio_trigger", "connector_event"] },
            account: string(48),
            slug: string(120),
            mail: schemaObject(
              {
                senders: { type: "array", items: string(160) },
                subjectKeywords: { type: "array", items: string(160) },
                excludeKeywords: { type: "array", items: string(160) },
                repliesOnly: { type: "boolean" },
                excludeMarketing: { type: "boolean" },
                readBody: { type: "boolean" },
                delivery: { enum: ["digest", "immediate"] },
              },
              [],
            ),
            config: { type: "object", additionalProperties: true },
            select: { type: "array", minItems: 1, maxItems: 6, items: string(128) },
          },
          ["kind", "account", "slug"],
        ),
      ],
    },
    predicate: schemaObject(
      {
        op: { enum: [...new Set(Object.values(COMPARISONS).flat())] },
        value: { type: ["boolean", "integer", "string"] },
        unit: string(40),
        durationMs: { type: "integer", minimum: MIN_INTERVAL, maximum: MAX_INTERVAL },
        titleContains: string(128),
        prefix: string(128),
        extension: string(128),
        contains: string(128),
        equals: string(128),
        field: string(128),
      },
      ["op"],
    ),
    confirmation: { type: "integer", enum: [1, 2] },
    notifyIfInitiallyMatched: { type: "boolean" },
    stopAfterDelivery: { type: "boolean" },
    deadlineAt: { type: ["integer", "null"] },
    action: { enum: ACTIONS },
    reviewInstruction: string(512),
  },
  ["name", "source", "predicate"],
);
const argumentSchema = {
  scenario: { enum: ["hit", "silent", "error"] },
  watchId: string(70),
  expectedRevision: { type: "integer", minimum: 1 },
  definition: definitionSchema,
  sourceQuote: string(2048),
  enabled: { type: "boolean" },
  eventId: string(64),
};
const toolPagination = Object.freeze({
  watch_list: { cursor: { type: ["string", "null"], pattern: "^watch-[a-f0-9]{64}$" } },
  watch_history: { cursor: { type: ["integer", "null"], minimum: 1 } },
});
const toolExamples = {
  watch_create: releaseWatchExample,
  watch_update: { ...watchRevisionExample, definition: releaseWatchExample.definition },
  watch_get: { watchId: watchRevisionExample.watchId },
  watch_test: watchRevisionExample,
  watch_set_enabled: { ...watchRevisionExample, enabled: true },
};
const toolDefinitions = Object.entries(toolMethods).map(([name, method]) => {
  if (method === "connectorCatalog")
    return { name, inputSchema: schemaObject({ account: string(48) }, []) };
  if (method === "catalog")
    return {
      name,
      inputSchema: schemaObject(
        {
          account: string(48),
          slug: string(120),
          cursor: string(512),
          toolkit: {
            type: "string",
            enum: COMPOSIO_CONNECT_TOOLKITS,
            description:
              "Filter account discovery and get setup steps for this toolkit. Omit account, slug and cursor.",
          },
        },
        [],
      ),
    };
  const setupId = { type: "string", pattern: "^setup-[a-f0-9]{64}$" };
  if (method === "prepare")
    return {
      name,
      inputSchema: schemaObject(
        {
          sourceQuote: argumentSchema.sourceQuote,
          setupId,
          source: setupSourceSchema,
          definition: definitionSchema,
          reviewInstruction: string(512),
          cancel: { type: "boolean" },
          connectToolkit: {
            type: "string",
            enum: COMPOSIO_CONNECT_TOOLKITS,
            description:
              "Show the Composio personal authorization card in this direct chat for the pending event watch.",
          },
          earlierUserQuotes: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: string(2048),
            description:
              "Only to recover an unstaged direct-chat discussion. One authentic excerpt for each consecutive prior user turn, oldest first. Present the resulting proposal and get a short follow-up before enabling.",
          },
        },
        ["sourceQuote"],
      ),
    };
  const keys =
    method === "setup" ? ["definition"] : METHODS[method].filter((key) => key !== "operationId");
  if (!readTools.has(name)) keys.push("sourceQuote");
  const pagination = toolPagination[name];
  const properties = Object.fromEntries(keys.map((key) => [key, argumentSchema[key]]));
  if (method === "setup" || name === "watch_list") properties.setupId = setupId;
  if (pagination)
    Object.assign(properties, pagination, { limit: { type: "integer", minimum: 1, maximum: 15 } });
  const inputSchema = schemaObject(properties, keys);
  if (toolExamples[name]) inputSchema.examples = [toolExamples[name]];
  return { name, inputSchema };
});
function toolArguments(name, args) {
  if (name === "watch_list" && args?.setupId !== undefined) {
    if (!fields(args, ["setupId"]) || !isSetupId(args.setupId)) fail();
    return { setupId: args.setupId };
  }
  if (name === "watch_prepare") {
    if (
      !fields(
        args,
        ["sourceQuote"],
        [
          "setupId",
          "source",
          "definition",
          "reviewInstruction",
          "cancel",
          "earlierUserQuotes",
          "connectToolkit",
        ],
      ) ||
      !validWatchQuote(args.sourceQuote) ||
      (args.setupId !== undefined && !isSetupId(args.setupId)) ||
      (args.connectToolkit !== undefined &&
        (!COMPOSIO_CONNECT_TOOLKITS.includes(args.connectToolkit) ||
          args.cancel ||
          args.source?.kind !== "composio_trigger" ||
          (args.source.slug !== undefined &&
            (args.connectToolkit === "gmail"
              ? args.source.slug !== "GMAIL_NEW_GMAIL_MESSAGE"
              : !/^GITHUB_(?:COMMIT|ISSUE_ADDED|PULL_REQUEST|LABEL_ADDED|STAR_ADDED)_EVENT$/u.test(
                  args.source.slug,
                ))))) ||
      (args.earlierUserQuotes !== undefined &&
        (args.setupId ||
          !args.definition ||
          !Array.isArray(args.earlierUserQuotes) ||
          !args.earlierUserQuotes.length ||
          args.earlierUserQuotes.length > 8 ||
          !args.earlierUserQuotes.every((quote) => validWatchQuote(quote)))) ||
      (args.reviewInstruction !== undefined && !validWatchQuote(args.reviewInstruction, 512)) ||
      (args.cancel !== undefined &&
        (typeof args.cancel !== "boolean" ||
          (args.cancel &&
            (!args.setupId ||
              args.reviewInstruction !== undefined ||
              args.source !== undefined ||
              args.definition !== undefined))))
    )
      fail();
    const prepared = {
      ...args,
      ...(args.definition !== undefined && { definition: normalizeDefinition(args.definition) }),
    };
    if (args.source !== undefined) {
      const source = args.source;
      if (!isObject(source) || !SOURCE_KINDS.includes(source.kind)) fail();
      const keys = isEventSource(source)
        ? ["account", "slug"]
        : isLocalSource(source)
          ? ["path"]
          : ["url", ...(source.kind === "product_offer" ? ["sku"] : [])];
      if (
        !fields(source, ["kind"], keys) ||
        keys.some(
          (key) =>
            source[key] !== undefined &&
            !validText(source[key], setupSourceSchema.properties[key].maxLength),
        ) ||
        (source.account !== undefined && !accountAlias(source.account)) ||
        (source.slug !== undefined && !triggerSlug(source.slug))
      )
        fail();
      if (source.url !== undefined) prepared.source = { ...source, url: watchUrl(source.url).href };
    }
    return prepared;
  }
  if (name === "watch_connector_events") {
    if (
      !fields(args, [], ["account"]) ||
      (args.account !== undefined && !accountAlias(args.account))
    )
      fail();
    return { ...args };
  }
  if (name === "watch_composio_triggers") {
    if (
      !fields(args, [], ["account", "slug", "cursor", "toolkit"]) ||
      (args.account !== undefined && !accountAlias(args.account)) ||
      (args.toolkit !== undefined &&
        (args.account !== undefined || !COMPOSIO_CONNECT_TOOLKITS.includes(args.toolkit))) ||
      (args.slug !== undefined && (!args.account || !triggerSlug(args.slug))) ||
      (args.cursor !== undefined && (!args.account || args.slug || !validText(args.cursor, 512)))
    )
      fail();
    return { ...args };
  }
  const spec = toolDefinitions.find((tool) => tool.name === name);
  const optional =
    name === "watch_create"
      ? ["setupId"]
      : Object.hasOwn(toolPagination, name)
        ? ["cursor", "limit"]
        : [];
  if (
    !spec ||
    !fields(args, spec.inputSchema.required, optional) ||
    (args.sourceQuote !== undefined && !validWatchQuote(args.sourceQuote)) ||
    (args.setupId !== undefined && !isSetupId(args.setupId))
  )
    fail();
  const { sourceQuote, ...input } = args;
  if (name === "watch_create")
    return {
      sourceQuote,
      definition: normalizeDefinition(input.definition),
      ...(input.setupId && { setupId: input.setupId }),
    };
  const method = toolMethods[name];
  const params = validateParams(method, {
    ...input,
    ...(METHODS[method].includes("operationId") ? { operationId: "pending" } : {}),
  });
  delete params.operationId;
  return { ...params, ...(sourceQuote === undefined ? {} : { sourceQuote }) };
}

module.exports = {
  MIN_INTERVAL,
  MAX_INTERVAL,
  SOURCE_KINDS,
  ACTIONS,
  MESSAGES,
  METHODS,
  digest,
  fail,
  fields,
  validText,
  validWatchQuote,
  validWatchActivityText,
  validActivitySource,
  isLocalSource,
  isWatchId,
  isEventId,
  at,
  scalar,
  watchUrl,
  normalizeDefinition,
  explainDefinitionArguments,
  validateParams,
  validateResult,
  toolMethods,
  toolDescriptions,
  toolDefinitions,
  toolArguments,
  readTools,
  isEventSource,
  accountAlias,
  triggerSlug,
  eventField,
  watchSetupCommand,
  literalText,
  composioWatchContinuation,
  isComposioWatchContinuation,
  isComposioWatchContinuationRun,
};
