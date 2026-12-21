"use strict";

const { validRunUsageBreakdown } = require("./run-usage-breakdown");

const plan = require("./follow-up-sequence");
const { serviceError } = require("./security");
const { createHash } = require("node:crypto");
const { validRuntimeBindingId, validRuntimeModelSelection } = require("./runtime-model-selection");

const { HISTORY_KINDS, TASK_ACTIONS, CHANGES, taskGroup } = require("./tracking-tasks");
const GRANTS = new Set(["followUp.sendAccounts", "followUp.prepareGrant", "followUp.setGrant"]);
const DESKTOP = new Set(["followUp.approve", "followUp.reconcile", ...GRANTS]);
const METHODS = new Set([
  "followUp.capabilities",
  "followUp.list",
  "followUp.detail",
  "followUp.command",
  ...DESKTOP,
]);
const errors = Object.freeze({
  WATCH_INVALID: [400, "跟进请求无效"],
  WATCH_TARGET_INVALID: [403, "原对话已不可用"],
  WATCH_REVIEW_UNAVAILABLE: [422, "所选模型暂时无法用于跟进，请更换模型"],
  WATCH_SOURCE_DENIED: [403, "请核对邮箱授权"],
  WATCH_ACCESS_DENIED: [403, "无法访问此跟进"],
  WATCH_NOT_FOUND: [404, "找不到此跟进"],
  REVISION_CONFLICT: [409, "跟进状态已变化，请刷新"],
  FOLLOW_UP_OPERATION_CONFLICT: [409, "操作已变化，请刷新"],
  WATCH_UNAVAILABLE: [503, "跟进暂不可用"],
  APPROVAL_STALE: [409, "此确认已失效，请重新核对"],
  WATCH_ALREADY_REPLIED: [409, "对方已回复，催信已失效"],
});
function publicError(error) {
  const code = Object.hasOwn(errors, error?.code) ? error.code : "WATCH_UNAVAILABLE";
  const [status, message] = errors[code];
  return { code, status, message };
}
const STATES = new Set([
  "setup",
  "waiting",
  "checking",
  "processing",
  "awaiting_user",
  "executing",
  "needs_attention",
  "paused",
  "completed",
  "canceled",
  "failed",
]);
const TERMINAL = new Set(["completed", "canceled", "failed"]);
const LIST_FILTERS = Object.freeze(["state", "cursor", "limit", "view", "sessionKey"]);
const WATCH_SOURCES = [
  "public_json",
  "public_html",
  "product_offer",
  "feed",
  "directory",
  "log_file",
  "heartbeat_file",
  "composio_trigger",
  "connector_event",
  "gmail",
  "github_activity",
];
const WATCH_ACTIONS = [
  "watch_pause",
  "watch_resume",
  "watch_edit",
  "watch_cancel",
  "watch_retry",
  "watch_recheck",
];
const LIST_LIMIT = 50;
const MAIL_SOURCES = ["composio", "native_gmail"];
const GENERAL_SOURCES = ["product_offer", "github_pr", "workspace_file"];
const MAIL_FLAGS = ["deadline", "analyze", "draft", "approve"];
const accountAlias = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,47}$/u.test(value);
const REPLY = ["close_quietly", "notify", "analyze"];
const DEADLINE = ["remind", "draft", "draft_for_approval"];
const ACTIONS = ["pause", "resume", "cancel", "retry", "reschedule", "defer", "check_now", "edit"];
const id = (value) => typeof value === "string" && /^follow-[a-f0-9]{64}$/u.test(value);
const offerId = (value) => typeof value === "string" && /^watch-[a-f0-9]{64}$/u.test(value);
const isListPage = ({ cursor, limit }) => cursor !== undefined || limit !== undefined;
const listCursor = (value) => typeof value === "string" && /^page-[a-f0-9]{64}$/u.test(value);
const actionId = (value) => typeof value === "string" && /^action-[a-f0-9]{64}$/u.test(value);
const hash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const mailId = (value) => typeof value === "string" && /^[a-f0-9]{1,32}$/iu.test(value);
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value);
const key = (value) => typeof value === "string" && /^[a-zA-Z0-9][\w.:-]{0,255}$/u.test(value);
const timestamp = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const revision = (value) => Number.isSafeInteger(value) && value > 0;
const plain = (value, length) =>
  typeof value === "string" &&
  value.isWellFormed() &&
  value.trim().length > 0 &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u001f\u007f]/u.test(value) &&
  Buffer.byteLength(value) <= length;
const validBody = (value) =>
  typeof value === "string" &&
  value.isWellFormed() &&
  value.trim().length > 0 &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) &&
  Buffer.byteLength(value) <= 12_000;
const fields = (value, required, extra = []) =>
  value != null &&
  Object.getPrototypeOf(value) === Object.prototype &&
  required.every((k) => Object.hasOwn(value, k)) &&
  Object.keys(value).every((k) => required.includes(k) || extra.includes(k));
function timeZone(zone) {
  if (!plain(zone, 80) || !/^[a-zA-Z][\w/+-]*$/u.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
function invalid() {
  throw serviceError("WATCH_INVALID", "跟进请求无效");
}

// A pending gesture lives only in the desktop main process. The reverse
// channel sees a digest, never a recipient, subject, body or raw action ID.
function approvalKey(params, method = "followUp.approve") {
  if (GRANTS.has(method)) {
    const { agentId, account, enable, revision, operationId } = validateParams(method, params);
    return createHash("sha256")
      .update(
        JSON.stringify([
          "gmail-permission-v1",
          method,
          agentId,
          account,
          enable,
          revision,
          operationId,
        ]),
      )
      .digest("hex");
  }
  const { agentId, id, sessionKey, expectedRevision, operationId, actionId, draftVersion, digest } =
    validateParams("followUp.approve", params);
  return createHash("sha256")
    .update(
      JSON.stringify([
        "follow-up-v1",
        agentId,
        id,
        sessionKey,
        expectedRevision,
        operationId,
        actionId,
        draftVersion,
        digest,
      ]),
    )
    .digest("hex");
}

function validateParams(method, input) {
  if (!METHODS.has(method) || !key(input?.agentId)) invalid();
  if (GRANTS.has(method)) {
    if (
      !uuid(input.operationId) ||
      (method === "followUp.sendAccounts"
        ? !fields(input, ["agentId", "operationId"])
        : !fields(input, ["agentId", "operationId", "account", "enable", "revision"]) ||
          !accountAlias(input.account) ||
          typeof input.enable !== "boolean" ||
          !hash(input.revision))
    )
      invalid();
  } else if (method === "followUp.capabilities") {
    if (
      !fields(input, ["agentId"], ["account", "source"]) ||
      (Object.hasOwn(input, "account") && !accountAlias(input.account)) ||
      (Object.hasOwn(input, "source") &&
        (!Object.hasOwn(input, "account") || !MAIL_SOURCES.includes(input.source)))
    )
      invalid();
  } else if (method === "followUp.list") {
    if (
      !fields(input, ["agentId"], LIST_FILTERS) ||
      (Object.hasOwn(input, "sessionKey") && !key(input.sessionKey)) ||
      (Object.hasOwn(input, "view") && !["all", "history"].includes(input.view)) ||
      (input.view === "history" && Object.hasOwn(input, "state")) ||
      (Object.hasOwn(input, "state") && (!STATES.has(input.state) || TERMINAL.has(input.state))) ||
      (Object.hasOwn(input, "cursor") && !listCursor(input.cursor)) ||
      (Object.hasOwn(input, "limit") && (!revision(input.limit) || input.limit > LIST_LIMIT))
    )
      invalid();
  } else if (method === "followUp.detail") {
    if (
      !fields(input, ["agentId", "id"], ["sessionKey", "readVersion", "includeUsage"]) ||
      (!id(input.id) && !offerId(input.id)) ||
      (Object.hasOwn(input, "includeUsage") &&
        (input.includeUsage !== true || !offerId(input.id))) ||
      (Object.hasOwn(input, "readVersion") &&
        (!offerId(input.id) || !key(input.sessionKey) || !hash(input.readVersion))) ||
      (Object.hasOwn(input, "sessionKey") && !key(input.sessionKey))
    )
      invalid();
  } else if (DESKTOP.has(method)) {
    const approve = method === "followUp.approve";
    const extra = approve ? ["actionId", "draftVersion", "digest"] : [];
    if (
      !fields(input, [
        "agentId",
        "id",
        "sessionKey",
        "expectedRevision",
        "operationId",
        ...extra,
      ]) ||
      !id(input.id) ||
      !revision(input.expectedRevision) ||
      !uuid(input.operationId) ||
      !key(input.sessionKey) ||
      !input.sessionKey.startsWith("agent:" + input.agentId + ":") ||
      (approve &&
        (!actionId(input.actionId) || !revision(input.draftVersion) || !hash(input.digest)))
    )
      invalid();
  } else if (method === "followUp.command" && input.action === "set_model") {
    if (
      !fields(input, [
        "agentId",
        "id",
        "expectedRevision",
        "operationId",
        "action",
        "modelSelection",
      ]) ||
      (!id(input.id) && !offerId(input.id)) ||
      !uuid(input.operationId) ||
      !revision(input.expectedRevision) ||
      (input.modelSelection !== null && !validRuntimeModelSelection(input.modelSelection))
    )
      invalid();
  } else if (method === "followUp.command" && offerId(input.id)) {
    const edit = input.action === "watch_edit";
    const retry = input.action === "watch_retry";
    if (
      !WATCH_ACTIONS.includes(input.action) ||
      !uuid(input.operationId) ||
      !revision(input.expectedRevision) ||
      !fields(
        input,
        [
          "agentId",
          "id",
          "expectedRevision",
          "operationId",
          "action",
          ...(edit ? ["name", "intervalMs"] : retry ? ["eventId"] : []),
        ],
        edit ? ["targetAmount"] : [],
      ) ||
      (retry && !hash(input.eventId)) ||
      (Object.hasOwn(input, "targetAmount") && !revision(input.targetAmount)) ||
      (edit &&
        (!plain(input.name, 160) ||
          (input.intervalMs !== null &&
            (!Number.isSafeInteger(input.intervalMs) ||
              input.intervalMs < 60000 ||
              input.intervalMs > 604800000))))
    )
      invalid();
  } else {
    const extra =
      input.action === "reschedule"
        ? ["deadlineAt", "timeZone"]
        : input.action === "defer"
          ? ["checkAt", "timeZone"]
          : input.action === "edit"
            ? ["body"]
            : [];
    if (
      !fields(input, ["agentId", "id", "expectedRevision", "operationId", "action", ...extra]) ||
      !id(input.id) ||
      !key(input.operationId) ||
      !revision(input.expectedRevision) ||
      !ACTIONS.includes(input.action) ||
      (input.action === "reschedule" &&
        (!timestamp(input.deadlineAt) || !timeZone(input.timeZone))) ||
      (input.action === "defer" && (!timestamp(input.checkAt) || !timeZone(input.timeZone))) ||
      (input.action === "edit" && !validBody(input.body))
    )
      invalid();
  }
  return input;
}

const summaryFields = [
  "agentId",
  "id",
  "revision",
  "sessionKey",
  "name",
  "state",
  "deadlineAt",
  "createdAt",
  "updatedAt",
  "lastVerifiedAt",
  "nextCheckAt",
  "reason",
];
const currencies = new Set(Intl.supportedValuesOf("currency"));
const amount = (value) => Number.isSafeInteger(value) && value >= 0;

function validHistory(history, allowPoints = false) {
  if (
    !fields(
      history,
      ["count", "firstAt", "lastAt", "minAmount", "maxAmount", "lastAmount"],
      allowPoints ? ["points"] : [],
    )
  )
    return false;
  const { count, firstAt, lastAt, minAmount, maxAmount, lastAmount, points } = history;
  if (Object.hasOwn(history, "points")) {
    if (
      !Array.isArray(points) ||
      points.length !== count ||
      count > 60 ||
      !points.every(
        (point, index) =>
          fields(point, ["observedAt", "amount"]) &&
          timestamp(point.observedAt) &&
          (!index || points[index - 1].observedAt < point.observedAt) &&
          revision(point.amount),
      )
    )
      return false;
    const amounts = points.map((point) => point.amount);
    if (
      count &&
      (points[0].observedAt !== firstAt ||
        points.at(-1).observedAt !== lastAt ||
        amounts.at(-1) !== lastAmount ||
        Math.min(...amounts) !== minAmount ||
        Math.max(...amounts) !== maxAmount)
    )
      return false;
  }
  if (!count)
    return (
      count === 0 && [firstAt, lastAt, minAmount, maxAmount, lastAmount].every((v) => v === null)
    );
  return (
    revision(count) &&
    count <= 60 &&
    timestamp(firstAt) &&
    timestamp(lastAt) &&
    firstAt <= lastAt &&
    [minAmount, maxAmount, lastAmount].every(amount) &&
    minAmount <= lastAmount &&
    lastAmount <= maxAmount &&
    (count !== 1 || (firstAt === lastAt && minAmount === maxAmount))
  );
}

function validOffer(offer, allowPoints) {
  return (
    fields(offer, [
      "sku",
      "seller",
      "condition",
      "priceBasis",
      "eligibility",
      "currency",
      "shippingCountry",
      "op",
      "target",
      "history",
    ]) &&
    plain(offer.sku, 120) &&
    plain(offer.seller, 120) &&
    ["NewCondition", "UsedCondition", "RefurbishedCondition"].includes(offer.condition) &&
    ["regular", "member", "coupon", "trade_in"].includes(offer.priceBasis) &&
    (offer.priceBasis === "regular" ? offer.eligibility === null : plain(offer.eligibility, 120)) &&
    currencies.has(offer.currency) &&
    (offer.shippingCountry === null ||
      (typeof offer.shippingCountry === "string" && /^[A-Z]{2}$/u.test(offer.shippingCountry))) &&
    ["lt", "lte"].includes(offer.op) &&
    amount(offer.target) &&
    validHistory(offer.history, allowPoints)
  );
}

function validProgress(progress) {
  return (
    fields(progress, [
      "checks",
      "analyses",
      "drafts",
      "notices",
      "lastNoticeAt",
      "modelCallsToday",
      "modelLimit",
    ]) &&
    [
      progress.checks,
      progress.analyses,
      progress.drafts,
      progress.notices,
      progress.modelCallsToday,
    ].every(amount) &&
    revision(progress.modelLimit) &&
    (progress.notices === 0 ? progress.lastNoticeAt === null : timestamp(progress.lastNoticeAt))
  );
}

function validInvestigation(value, kind) {
  if (
    !fields(value, [
      "resource",
      "mode",
      "requiredChecks",
      "version",
      "wakes",
      "calls",
      "reviews",
      "maxWakes",
      "maxCalls",
      "maxReviews",
    ]) ||
    !plain(value.resource, 4096) ||
    !Array.isArray(value.requiredChecks) ||
    ![
      ["wakes", "maxWakes"],
      ["calls", "maxCalls"],
      ["reviews", "maxReviews"],
    ].every(
      ([used, limit]) =>
        amount(value[used]) && revision(value[limit]) && value[used] <= value[limit],
    )
  )
    return false;
  return kind === "github_pr"
    ? value.mode === "review" &&
        value.requiredChecks.length >= 1 &&
        value.requiredChecks.length <= 16 &&
        value.requiredChecks.every((name) => plain(name, 128)) &&
        (value.version === null || /^[a-f0-9]{40}$/u.test(value.version))
    : ["extract", "diagnose"].includes(value.mode) &&
        !value.requiredChecks.length &&
        (value.version === null || hash(value.version));
}

const sequenceStates = ["waiting", "needs_attention", "paused", "completed", "canceled", "failed"];
const sequenceReasons = [
  null,
  "deadline",
  "WATCH_BUDGET_EXHAUSTED",
  "WATCH_TARGET_INVALID",
  "WATCH_SOURCE_DENIED",
  "WATCH_DELIVERY_UNAVAILABLE",
  "FOLLOW_UP_DISABLED",
  "authority_restored",
  "paused",
];
const eventId = (value) => id(value) || offerId(value);
const boundOption = (value, group) =>
  fields(value, ["watchId", "name", "epoch", ...(group ? ["proof"] : [])]) &&
  (group ? offerId(value.watchId) && hash(value.proof) : eventId(value.watchId)) &&
  plain(value.name, 320) &&
  revision(value.epoch);

function validSteps(steps, deadlineAt, mode, group = false) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > plan.MAX_STEPS) return false;
  let lastTime = 0,
    lastDone = 0,
    remaining = false;
  const receipts = new Set();
  for (const [index, step] of steps.entries()) {
    const extra = mode === "request" ? [] : ["completedAt"];
    if (mode !== "request") {
      if (step?.completedAt === null) remaining = true;
      else if (remaining || !timestamp(step?.completedAt) || step.completedAt < lastDone)
        return false;
      else lastDone = step.completedAt;
    }
    if (step?.kind === "time") {
      if (
        !fields(step, ["kind", "at", ...extra]) ||
        !timestamp(step.at) ||
        step.at <= lastTime ||
        step.at >= deadlineAt ||
        (mode !== "request" && !remaining && step.completedAt < step.at)
      )
        return false;
      lastTime = step.at;
    } else {
      const branchKeys =
        mode === "request" ? ["orWatchId", "orNextWatchId"] : ["orWatch", "orNext"];
      if (step && Object.hasOwn(step, branchKeys[0])) {
        const next = steps[index + 1];
        if (mode === "detail" || next?.kind !== "event" || Object.hasOwn(next, branchKeys[0]))
          return false;
        if (
          mode === "store" &&
          (!remaining || !boundOption(step.orWatch, group) || !boundOption(step.orNext, group))
        )
          return false;
        const other = mode === "request" ? step.orWatchId : step.orWatch.watchId;
        const otherNext = mode === "request" ? step.orNextWatchId : step.orNext.watchId;
        if (
          !eventId(other) ||
          !eventId(otherNext) ||
          other === step.watchId ||
          otherNext === next.watchId
        )
          return false;
        extra.push(...branchKeys);
      }
      if (group) {
        if (!offerId(step?.watchId) || !hash(step.proof)) return false;
        extra.push("proof");
      }
      if (
        step?.kind !== "event" ||
        !fields(step, [
          "kind",
          "watchId",
          ...extra,
          ...(mode !== "request" ? ["name"] : []),
          ...(mode === "store" ? ["epoch", ...(!remaining ? ["noticeId"] : [])] : []),
        ]) ||
        !eventId(step.watchId) ||
        (mode !== "request" && !plain(step.name, 320))
      )
        return false;
      if (mode === "store") {
        if (!revision(step.epoch)) return false;
        if (!remaining) {
          if (
            typeof step.noticeId !== "string" ||
            !/^notice-[0-9a-f]{64}$/u.test(step.noticeId) ||
            receipts.has(step.noticeId)
          )
            return false;
          receipts.add(step.noticeId);
        }
      }
    }
  }
  return true;
}

function validSequenceRow(row) {
  const { followUp, sequence } = row;
  const group = row.target.kind === "group";
  return (
    fields(followUp, ["kind", "name", "deadlineAt", "timeZone", "maxWakes"]) &&
    followUp.kind === "sequence" &&
    plain(followUp.name, 320) &&
    timestamp(followUp.deadlineAt) &&
    timeZone(followUp.timeZone) &&
    fields(row.definition, ["source"]) &&
    fields(row.definition.source, ["kind"]) &&
    row.definition.source.kind === "sequence" &&
    fields(sequence, [
      "fromAt",
      "afterEventSeq",
      "reportDue",
      "steps",
      "wakes",
      "edits",
      ...(group ? ["proof"] : []),
    ]) &&
    (!group || hash(sequence.proof)) &&
    timestamp(sequence.fromAt) &&
    amount(sequence.afterEventSeq) &&
    revision(followUp.maxWakes) &&
    followUp.maxWakes <= plan.MAX_WAKES &&
    typeof sequence.reportDue === "boolean" &&
    amount(sequence.wakes) &&
    sequence.wakes <= followUp.maxWakes &&
    Array.isArray(sequence.edits) &&
    sequence.edits.length <= 32 &&
    sequence.edits.every((entry) => key(entry)) &&
    validSteps(sequence.steps, followUp.deadlineAt, "store", group) &&
    sequenceStates.includes(row.state) &&
    sequenceReasons.includes(row.reason) &&
    (row.state === "waiting") === (row.nextDueAt !== null) &&
    !row.binding &&
    !row.source &&
    !row.fact &&
    !row.draft &&
    !row.action &&
    (!row.outbox || row.outbox.kind === "sequence")
  );
}

function validSequenceItem(item, detail) {
  const { stepsDone, stepsTotal, nextStep, sequence } = item;
  if (
    !fields(item, [
      ...summaryFields,
      "kind",
      "timeZone",
      "stepsDone",
      "stepsTotal",
      "nextStep",
      ...(detail ? ["sequence"] : []),
    ]) ||
    !id(item.id) ||
    !timestamp(item.deadlineAt) ||
    !timeZone(item.timeZone) ||
    !sequenceStates.includes(item.state) ||
    !sequenceReasons.includes(item.reason) ||
    !revision(stepsTotal) ||
    stepsTotal > plan.MAX_STEPS ||
    !amount(stepsDone) ||
    stepsDone > stepsTotal ||
    (stepsDone === stepsTotal ? nextStep !== null : !["time", "event"].includes(nextStep))
  )
    return false;
  return (
    !detail ||
    (fields(sequence, ["steps", "wakes", "maxWakes"]) &&
      amount(sequence.wakes) &&
      revision(sequence.maxWakes) &&
      sequence.maxWakes <= plan.MAX_WAKES &&
      sequence.wakes <= sequence.maxWakes &&
      validSteps(sequence.steps, item.deadlineAt, "detail") &&
      sequence.steps.length === stepsTotal &&
      plan.completed(sequence.steps).length === stepsDone &&
      (plan.pending(sequence.steps)?.kind ?? null) === nextStep)
  );
}

function validTrigger(trigger, item) {
  if (
    !fields(trigger, ["op", "intervalMs", "confirmation"], ["target", "currency", "provider"]) ||
    (Object.hasOwn(trigger, "provider") &&
      (trigger.provider !== "agently-mail" ||
        item.kind !== "watch" ||
        item.sourceKind !== "connector_event" ||
        trigger.op !== "new_event")) ||
    !key(trigger.op) ||
    ![1, 2, 3].includes(trigger.confirmation) ||
    (trigger.intervalMs !== null &&
      (!Number.isSafeInteger(trigger.intervalMs) ||
        trigger.intervalMs < 60000 ||
        trigger.intervalMs > 604800000))
  )
    return false;
  if (!Object.hasOwn(trigger, "target") && !Object.hasOwn(trigger, "currency")) return true;
  return (
    (item.kind === "product_offer" ||
      (item.kind === "watch" && item.sourceKind === "product_offer")) &&
    ["lt", "lte"].includes(trigger.op) &&
    amount(trigger.target) &&
    typeof trigger.currency === "string" &&
    /^[A-Z]{3}$/u.test(trigger.currency)
  );
}
function validScheduleChange(change, changes, item) {
  if (!fields(change, ["before", "after"]) || !Array.isArray(changes)) return false;
  const { before, after } = change;
  const moment = (value) =>
    fields(value, ["at"], ["timeZone"]) &&
    timestamp(value.at) &&
    (!Object.hasOwn(value, "timeZone") || timeZone(value.timeZone));
  const daily = (value) =>
    fields(value, ["localTime", "timeZone"]) &&
    timeZone(value.timeZone) &&
    typeof value.localTime === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value.localTime);
  if (
    !(moment(before) && moment(after)) &&
    !(item.kind === "watch" && item.sourceKind === "directory" && daily(before) && daily(after))
  )
    return false;
  const clockChanged = before.at !== after.at || before.localTime !== after.localTime;
  const zoneChanged = before.timeZone !== after.timeZone;
  return (
    (clockChanged || zoneChanged) &&
    (!clockChanged || changes.includes("deadlineAt")) &&
    (!zoneChanged || changes.includes("timeZone"))
  );
}

function validAdditionalPage(page) {
  if (
    !fields(page, ["url", "elementId"]) ||
    typeof page.elementId !== "string" ||
    !/^[\w:.-]{1,128}$/u.test(page.elementId)
  )
    return false;
  try {
    return require("./condition-watch-protocol").watchUrl(page.url).href === page.url;
  } catch {
    return false;
  }
}

function validExecution(run) {
  return (
    fields(
      run,
      ["state", "triggeredAt"],
      ["model", "usage", "usageBreakdown", "delivered", "pending", "reason", "noticeId"],
    ) &&
    [
      "queued",
      "running",
      "waiting_approval",
      "waiting_input",
      "delivered",
      "partial",
      "silent",
      "uncertain",
      "failed",
      "canceled",
    ].includes(run.state) &&
    timestamp(run.triggeredAt) &&
    (run.model === undefined || plain(run.model, 512)) &&
    (run.noticeId === undefined || /^notice-[a-f0-9]{64}$/u.test(run.noticeId)) &&
    (run.reason === undefined || key(run.reason)) &&
    (run.usage === undefined ||
      (fields(run.usage, ["inputTokens", "outputTokens"]) &&
        Object.values(run.usage).every((n) => n === null || amount(n)))) &&
    (run.usageBreakdown === undefined ||
      ((run.usage || ["running", "waiting_approval", "waiting_input"].includes(run.state)) &&
        validRunUsageBreakdown(run.usageBreakdown, run.usage))) &&
    [run.delivered, run.pending].every(
      (parts) =>
        parts === undefined || (Array.isArray(parts) && parts.every((part) => plain(part, 320))),
    )
  );
}

function validTracking(value, item, detail, { sessionKey, readVersion }) {
  if (
    !fields(
      value,
      ["group", "actions"],
      [
        "action",
        "updated",
        "anchorRunId",
        "changes",
        "condition",
        "scheduleChange",
        "additionalPage",
        ...(detail
          ? [
              "assignment",
              "lastRun",
              "usage",
              "timeline",
              "instruction",
              "access",
              "dailyDigest",
              "diagnosticLog",
              "filePreview",
              "modelSelection",
              "modelBindingIds",
            ]
          : ["trigger"]),
      ],
    ) ||
    (Object.hasOwn(value, "additionalPage") &&
      (item.kind !== "watch" ||
        item.sourceKind !== "public_html" ||
        (detail
          ? value.access !== "bound"
          : !sessionKey || sessionKey !== item.sessionKey || !value.anchorRunId) ||
        !validAdditionalPage(value.additionalPage))) ||
    (Object.hasOwn(value, "scheduleChange") &&
      (detail ||
        !sessionKey ||
        sessionKey !== item.sessionKey ||
        !value.updated ||
        !value.anchorRunId ||
        !validScheduleChange(value.scheduleChange, value.changes, item))) ||
    (Object.hasOwn(value, "trigger") &&
      (!sessionKey ||
        sessionKey !== item.sessionKey ||
        !value.anchorRunId ||
        !offerId(item.id) ||
        !validTrigger(value.trigger, item))) ||
    (value.action !== undefined && (value.action !== "agent_run" || !offerId(item.id))) ||
    (value.assignment !== undefined &&
      (value.action !== "agent_run" ||
        value.access !== "bound" ||
        !fields(value.assignment, ["text", "messageId"], ["updates"]) ||
        !key(value.assignment.messageId) ||
        !plain(value.assignment.text, 1600) ||
        (value.assignment.updates !== undefined &&
          (!Array.isArray(value.assignment.updates) ||
            !value.assignment.updates.every((text) => plain(text, 1600)))))) ||
    (value.lastRun !== undefined &&
      (value.action !== "agent_run" || !validExecution(value.lastRun))) ||
    value.group !== taskGroup(item) ||
    !Array.isArray(value.actions) ||
    new Set(value.actions).size !== value.actions.length ||
    value.actions.some((action) => !TASK_ACTIONS.has(action)) ||
    (value.group === "history" && value.actions.some((action) => action !== "view_report")) ||
    value.actions.includes("set_model") !== Object.hasOwn(value, "modelBindingIds") ||
    value.actions.includes("set_model") !== Object.hasOwn(value, "modelSelection") ||
    (value.actions.includes("set_model") &&
      (!detail ||
        !Array.isArray(value.modelBindingIds) ||
        value.modelBindingIds.length > 128 ||
        !value.modelBindingIds.every(validRuntimeBindingId) ||
        (value.modelSelection !== null && !validRuntimeModelSelection(value.modelSelection)))) ||
    (value.actions.includes("watch_recheck") &&
      (item.kind !== "watch" ||
        item.sourceKind !== "github_activity" ||
        item.state !== "needs_attention" ||
        item.reason === "WATCH_SOURCE_DENIED")) ||
    (value.actions.includes("view_file") &&
      (!detail ||
        !sessionKey ||
        item.sessionKey !== sessionKey ||
        item.kind !== "workspace_file" ||
        !hash(item.investigation?.version) ||
        value.access !== "bound")) ||
    Object.hasOwn(value, "filePreview") !== !!readVersion ||
    (readVersion &&
      (!value.actions.includes("view_file") ||
        item.investigation?.version !== readVersion ||
        !validBody(value.filePreview) ||
        Buffer.byteLength(JSON.stringify(value.filePreview)) > 6144)) ||
    (value.actions.includes("view_report") &&
      (!detail || item.kind !== "github_pr" || !(item.investigation?.reviews > 0))) ||
    (value.changes !== undefined &&
      (!value.updated ||
        !Array.isArray(value.changes) ||
        value.changes.length > CHANGES.size ||
        !value.changes.every((field) => CHANGES.has(field)))) ||
    ((value.anchorRunId !== undefined || value.updated !== undefined) &&
      (!key(value.anchorRunId) || typeof value.updated !== "boolean"))
  )
    return false;
  if (!detail)
    return (
      !Object.hasOwn(value, "condition") ||
      (item.kind === "watch" &&
        item.sourceKind === "directory" &&
        fields(value.condition, ["op"]) &&
        value.condition.op === "missing_daily")
    );
  const { usage, timeline, condition, instruction, access } = value;
  if (
    !fields(usage, ["checks", "modelCalls", "tokens"], ["timing"]) ||
    !amount(usage.checks) ||
    !amount(usage.modelCalls) ||
    (Object.hasOwn(usage, "timing") &&
      (!fields(usage.timing, ["onlineMs", "recoveryMs", "userWaitMs"]) ||
        !Object.values(usage.timing).every((ms) => ms === null || amount(ms)))) ||
    (usage.tokens !== null && !amount(usage.tokens)) ||
    !["bound", "required", "closed"].includes(access) ||
    (instruction !== undefined && !plain(instruction, 1600)) ||
    !Array.isArray(timeline) ||
    timeline.length > 64 ||
    !timeline.every(
      (event) =>
        fields(event, ["kind", "at"], ["summary", "scheduleChange"]) &&
        (!Object.hasOwn(event, "scheduleChange") ||
          (event.kind === "updated" &&
            typeof event.summary === "string" &&
            validScheduleChange(event.scheduleChange, event.summary.split(","), item))) &&
        timestamp(event.at) &&
        HISTORY_KINDS.has(event.kind) &&
        (event.summary === undefined ||
          (plain(event.summary, 512) && event.summary.split(",").every((k) => CHANGES.has(k)))),
    )
  )
    return false;
  if (
    Object.hasOwn(value, "diagnosticLog") &&
    (access !== "bound" ||
      item.kind !== "watch" ||
      !(
        (item.sourceKind === "heartbeat_file" && condition?.op === "stale_for") ||
        (item.sourceKind === "directory" && ["missing_at", "missing_daily"].includes(condition?.op))
      ) ||
      !fields(value.diagnosticLog, ["path"]) ||
      !plain(value.diagnosticLog.path, 1024))
  )
    return false;
  if (
    Object.hasOwn(value, "dailyDigest") &&
    (!fields(value.dailyDigest, ["at", "timeZone"]) ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value.dailyDigest.at) ||
      !timeZone(value.dailyDigest.timeZone))
  )
    return false;
  if (condition?.op === "stale_for" && condition.durationMs !== undefined)
    return (
      item.kind === "watch" &&
      item.sourceKind === "heartbeat_file" &&
      fields(condition, ["op", "durationMs"], ["confirmation"]) &&
      Number.isSafeInteger(condition.durationMs) &&
      condition.durationMs >= 60000 &&
      condition.durationMs <= 604800000 &&
      (condition.confirmation ?? 1) === 1
    );
  if (condition?.op === "missing_daily")
    return (
      item.kind === "watch" &&
      item.sourceKind === "directory" &&
      fields(condition, ["op", "localTime", "timeZone"], ["value", "confirmation", "fromAt"]) &&
      typeof condition.localTime === "string" &&
      /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(condition.localTime) &&
      timeZone(condition.timeZone) &&
      (condition.value === undefined || plain(condition.value, 480)) &&
      (condition.fromAt === undefined ||
        (timestamp(condition.fromAt) &&
          timestamp(item.deadlineAt) &&
          condition.fromAt < item.deadlineAt)) &&
      !item.stopAfterDelivery &&
      (condition.confirmation ?? 1) === 1 &&
      item.intervalMs >= 60_000 &&
      item.intervalMs <= 3600_000
    );
  if (item.kind === "watch" && item.sourceKind === "github_activity")
    return (
      fields(condition, ["op", "fromAt"], ["value", "confirmation", "timeZone"]) &&
      (condition.timeZone === undefined || timeZone(condition.timeZone)) &&
      ["no_commits", "no_releases"].includes(condition.op) &&
      timestamp(condition.fromAt) &&
      timestamp(item.deadlineAt) &&
      item.deadlineAt - condition.fromAt >= 60000 &&
      item.deadlineAt - condition.fromAt <= 604800000 &&
      item.stopAfterDelivery &&
      item.intervalMs === null &&
      (condition.confirmation ?? 1) === 1 &&
      (condition.value === undefined || plain(condition.value, 480))
    );
  return (
    !Object.hasOwn(value, "condition") ||
    (fields(condition, ["op"], ["unit", "confirmation", "value", "timeZone"]) &&
      (!Object.hasOwn(condition, "timeZone") ||
        (item.kind === "watch" &&
          item.sourceKind === "directory" &&
          condition.op === "missing_at" &&
          timeZone(condition.timeZone))) &&
      key(condition.op) &&
      (condition.value === undefined ||
        Number.isFinite(condition.value) ||
        plain(condition.value, 480)) &&
      (condition.unit === undefined || plain(condition.unit, 16)) &&
      (condition.confirmation === undefined || [1, 2, 3].includes(condition.confirmation)))
  );
}

function validItem(item, params, detail) {
  if (Object.hasOwn(item ?? {}, "tracking")) {
    if (!validTracking(item.tracking, item, detail, params)) return false;
    const { tracking, retryEventId, ...payload } = item;
    if (
      tracking.actions.includes("watch_retry") !== Object.hasOwn(item, "retryEventId") ||
      (tracking.actions.includes("watch_retry") &&
        (!hash(retryEventId) || !offerId(item.id) || item.state !== "needs_attention"))
    )
      return false;
    item = payload;
  }
  if (
    !item ||
    !key(item.agentId) ||
    item.agentId !== params.agentId ||
    (params.id && params.id !== item.id) ||
    !revision(item.revision) ||
    !key(item.sessionKey) ||
    !plain(item.name, 320) ||
    !timestamp(item.createdAt) ||
    !timestamp(item.updatedAt) ||
    (item.lastVerifiedAt !== null && !timestamp(item.lastVerifiedAt)) ||
    (item.nextCheckAt !== null && !timestamp(item.nextCheckAt)) ||
    (item.reason !== null && !key(item.reason))
  )
    return false;
  if (item.kind === "sequence") return validSequenceItem(item, detail);
  if (item.kind === "watch") {
    return (
      offerId(item.id) &&
      WATCH_SOURCES.includes(item.sourceKind) &&
      fields(item, [
        ...summaryFields,
        "kind",
        "sourceKind",
        ...(detail ? ["intervalMs", "stopAfterDelivery", "canResume"] : []),
      ]) &&
      ["waiting", "paused", "needs_attention", "processing", "completed"].includes(item.state) &&
      (item.deadlineAt === null || timestamp(item.deadlineAt)) &&
      (!detail ||
        (typeof item.canResume === "boolean" &&
          typeof item.stopAfterDelivery === "boolean" &&
          (item.intervalMs === null ||
            (Number.isSafeInteger(item.intervalMs) &&
              item.intervalMs >= 60000 &&
              item.intervalMs <= 604800000))))
    );
  }
  if (["product_offer", "github_pr", "workspace_file"].includes(item.kind)) {
    const price = item.kind === "product_offer";
    return (
      offerId(item.id) &&
      fields(
        item,
        [...summaryFields, "kind", ...(detail ? [price ? "offer" : "investigation"] : [])],
        detail ? ["intervalMs", "canResume"] : [],
      ) &&
      ((item.intervalMs === undefined && item.canResume === undefined) ||
        (typeof item.canResume === "boolean" &&
          Number.isSafeInteger(item.intervalMs) &&
          item.intervalMs >= 60000 &&
          item.intervalMs <= 604800000)) &&
      ["waiting", "paused", "needs_attention", "processing", "completed"].includes(item.state) &&
      (item.deadlineAt === null || timestamp(item.deadlineAt)) &&
      (!detail ||
        (price
          ? validOffer(item.offer, params.sessionKey === item.sessionKey)
          : validInvestigation(item.investigation, item.kind)))
    );
  }
  if (
    !fields(
      item,
      [...summaryFields, "timeZone", "onReply", "ifNoReply"],
      detail ? ["noticeId", "draft", "sendReview", "canReconcile", "progress"] : ["noticeId"],
    )
  )
    return false;
  const { draft, sendReview, canReconcile } = item;
  return (
    id(item.id) &&
    STATES.has(item.state) &&
    (item.progress === undefined || validProgress(item.progress)) &&
    (item.reason !== "deferred" ||
      (item.state === "waiting" &&
        timestamp(item.nextCheckAt) &&
        item.nextCheckAt <= item.deadlineAt)) &&
    REPLY.includes(item.onReply) &&
    DEADLINE.includes(item.ifNoReply) &&
    timestamp(item.deadlineAt) &&
    timeZone(item.timeZone) &&
    (item.noticeId === undefined ||
      (typeof item.noticeId === "string" && /^notice-[0-9a-f]{64}$/u.test(item.noticeId))) &&
    (sendReview === undefined ||
      (item.ifNoReply === "draft_for_approval" &&
        !!draft &&
        fields(sendReview, ["actionId", "expiresAt", "threadId", "messageId"]) &&
        actionId(sendReview.actionId) &&
        timestamp(sendReview.expiresAt) &&
        mailId(sendReview.threadId) &&
        mailId(sendReview.messageId))) &&
    (canReconcile === undefined ||
      (canReconcile === true &&
        item.ifNoReply === "draft_for_approval" &&
        item.reason === "SEND_UNCERTAIN" &&
        item.state === "needs_attention")) &&
    (draft === undefined ||
      (item.state === "awaiting_user" &&
        fields(draft, ["version", "body", "recipient", "from", "subject", "digest"]) &&
        revision(draft.version) &&
        validBody(draft.body) &&
        plain(draft.recipient, 320) &&
        plain(draft.from, 320) &&
        typeof draft.subject === "string" &&
        (!draft.subject || plain(draft.subject, 1024)) &&
        hash(draft.digest)))
  );
}

function validList(result, params) {
  const paged = isListPage(params);
  const required = paged ? ["supported", "items", "nextCursor"] : ["supported", "items"];
  if (
    !fields(result, required) ||
    typeof result.supported !== "boolean" ||
    !Array.isArray(result.items) ||
    (!result.supported && result.items.length !== 0)
  )
    return false;
  const { items, nextCursor } = result;
  for (const item of items) {
    if (
      !validItem(item, params, false) ||
      (params.sessionKey && item.sessionKey !== params.sessionKey) ||
      TERMINAL.has(item.state) !== (params.view === "history") ||
      (params.state && item.state !== params.state)
    )
      return false;
  }
  if (!paged) return true;
  const limit = params.limit ?? LIST_LIMIT;
  return (
    items.length <= limit &&
    new Set(items.map((item) => item.id)).size === items.length &&
    (nextCursor === null ||
      (items.length === limit && listCursor(nextCursor) && nextCursor !== params.cursor))
  );
}

function disabledCapabilities() {
  return {
    supported: false,
    sources: [],
    deadline: false,
    analyze: false,
    draft: false,
    approve: false,
  };
}
function unsupportedCapabilitiesError(error) {
  try {
    const code = Object.getOwnPropertyDescriptor(error, "code")?.value;
    return code === "UNKNOWN_METHOD" || code === "PROTOCOL_VERSION_MISMATCH";
  } catch {
    return false;
  }
}
function validCapabilities(result, params) {
  if (
    !fields(result, ["supported", "sources", ...MAIL_FLAGS]) ||
    typeof result.supported !== "boolean" ||
    !MAIL_FLAGS.every((key) => typeof result[key] === "boolean") ||
    !Array.isArray(result.sources)
  )
    return false;
  const { sources, supported, deadline, analyze, draft, approve } = result;
  const noMail = !deadline && !analyze && !draft && !approve;
  if (!supported) return sources.length === 0 && noMail;
  if (!params.account)
    return (
      noMail &&
      sources.length > 0 &&
      sources.length <= GENERAL_SOURCES.length &&
      new Set(sources).size === sources.length &&
      [...sources].every((source) => GENERAL_SOURCES.includes(source))
    );
  const source = params.source ?? "composio";
  return (
    sources.length === 1 &&
    sources[0] === source &&
    deadline &&
    (!approve || draft) &&
    (source !== "native_gmail" || !approve)
  );
}

function validGrantResult(method, result, params) {
  const email = (value) => plain(value, 254) && /^[a-z0-9._%+'-]+@[a-z0-9.-]+$/u.test(value);
  if (method === "followUp.prepareGrant")
    return (
      fields(result, ["account", "revision", "email", "expiresAt"]) &&
      result.account === params.account &&
      hash(result.revision) &&
      email(result.email) &&
      timestamp(result.expiresAt)
    );
  return (
    fields(result, ["accounts", "canGrant"]) &&
    typeof result.canGrant === "boolean" &&
    Array.isArray(result.accounts) &&
    result.accounts.length <= 64 &&
    result.accounts.every(
      (row) =>
        fields(row, ["account", "revision", "email", "expiresAt"]) &&
        accountAlias(row.account) &&
        hash(row.revision) &&
        ((row.email === null && row.expiresAt === null) ||
          (email(row.email) && timestamp(row.expiresAt))),
    ) &&
    new Set(result.accounts.map((row) => row.account)).size === result.accounts.length
  );
}

function validateResult(method, result, params) {
  if (
    !METHODS.has(method) ||
    (GRANTS.has(method)
      ? !validGrantResult(method, result, params)
      : method === "followUp.capabilities"
        ? !validCapabilities(result, params)
        : method === "followUp.list"
          ? !validList(result, params)
          : !fields(result, ["item"]) ||
            !validItem(result.item, params, method === "followUp.detail") ||
            (method === "followUp.detail" &&
              params.sessionKey &&
              result.item.sessionKey !== params.sessionKey) ||
            (params.readVersion && !result.item.tracking?.filePreview))
  ) {
    throw serviceError("WATCH_UNAVAILABLE", "跟进暂不可用");
  }
  return result;
}

const ruleSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "account", "messageId", "deadlineAt", "timeZone", "onReply", "ifNoReply"],
  properties: {
    name: { type: "string", maxLength: 80 },
    account: { type: "string", maxLength: 48 },
    source: {
      const: "native_gmail",
      description:
        "Only for explicitly requested native Gmail with an existing subscription. Analysis and local drafts need explicit user instructions and body read access. Never request draft_for_approval. Omit for Composio.",
    },
    messageId: {
      type: "string",
      pattern: "^[a-fA-F0-9]{1,32}$",
      description: "Verified Gmail SENT message ID, not a thread ID.",
    },
    recipient: {
      type: "string",
      maxLength: 254,
      description: "Exact address of the expected correspondent.",
    },
    deadlineAt: {
      type: "integer",
      minimum: 1,
      description: "Absolute Unix milliseconds, inclusive.",
    },
    timeZone: {
      type: "string",
      maxLength: 80,
      description: "IANA time zone confirmed by the user.",
    },
    fromNow: {
      type: "boolean",
      description: "Only when the user explicitly agrees to coverage from activation.",
    },
    onReply: { type: "string", enum: REPLY },
    ifNoReply: {
      type: "string",
      enum: DEADLINE,
      description:
        "draft is local only. draft_for_approval requires an explicit recipient and an eligible connection. Only the desktop user may approve a specific draft.",
    },
  },
};
const eventRef = { type: "string", pattern: "^(watch|follow)-[a-f0-9]{64}$" };
const stepsSchema = {
  type: "array",
  minItems: 1,
  maxItems: plan.MAX_STEPS,
  items: {
    oneOf: [
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "watchId"],
        properties: {
          kind: { const: "event" },
          watchId: eventRef,
          orWatchId: eventRef,
          orNextWatchId: eventRef,
        },
      },
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "at"],
        properties: {
          kind: { const: "time" },
          at: {
            type: "integer",
            minimum: 1,
            description: "Absolute Unix milliseconds before deadlineAt.",
          },
        },
      },
    ],
  },
};
const sequenceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "name", "timeZone", "deadlineAt", "steps"],
  properties: {
    kind: { const: "sequence" },
    name: ruleSchema.properties.name,
    timeZone: ruleSchema.properties.timeZone,
    maxWakes: { type: "integer", minimum: 1, maximum: plan.MAX_WAKES },
    deadlineAt: ruleSchema.properties.deadlineAt,
    steps: { ...stepsSchema, minItems: 2 },
  },
};
function rule(input) {
  if (input?.kind === "sequence") {
    if (
      !fields(input, sequenceSchema.required, ["maxWakes"]) ||
      (Object.hasOwn(input, "maxWakes") &&
        (!revision(input.maxWakes) || input.maxWakes > plan.MAX_WAKES)) ||
      !plain(input.name, 320) ||
      input.name.length > 80 ||
      !timeZone(input.timeZone) ||
      !timestamp(input.deadlineAt) ||
      !validSteps(input.steps, input.deadlineAt, "request") ||
      input.steps.length < 2
    )
      invalid();
    return { ...input, maxWakes: input.maxWakes ?? plan.MAX_WAKES };
  }
  if (
    !fields(input, ruleSchema.required, ["recipient", "fromNow", "source"]) ||
    !plain(input.name, 160) ||
    input.name.length > 80 ||
    (input.source !== undefined &&
      (input.source !== "native_gmail" || input.ifNoReply === "draft_for_approval")) ||
    !accountAlias(input.account) ||
    typeof input.messageId !== "string" ||
    !/^[a-fA-F0-9]{1,32}$/u.test(input.messageId) ||
    (input.recipient !== undefined &&
      (!plain(input.recipient, 254) || !/^[^\s@<>,;]+@[^\s@<>,;]+$/u.test(input.recipient))) ||
    (input.ifNoReply === "draft_for_approval" && !input.recipient) ||
    !timestamp(input.deadlineAt) ||
    !timeZone(input.timeZone) ||
    (input.fromNow !== undefined && typeof input.fromNow !== "boolean") ||
    !REPLY.includes(input.onReply) ||
    !ruleSchema.properties.ifNoReply.enum.includes(input.ifNoReply)
  )
    invalid();
  return { ...input, messageId: input.messageId.toLowerCase(), fromNow: input.fromNow === true };
}

module.exports = {
  METHODS,
  DESKTOP,
  GRANTS,
  TERMINAL,
  LIST_FILTERS,
  LIST_LIMIT,
  isListPage,
  disabledCapabilities,
  unsupportedCapabilitiesError,
  validateParams,
  validateResult,
  ruleSchema,
  sequenceSchema,
  stepsSchema,
  validSequenceRow,
  validSteps,
  rule,
  validBody,
  validHistory,
  id,
  offerId,
  errors,
  publicError,
  approvalKey,
};
