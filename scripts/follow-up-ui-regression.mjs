#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--source-cards-only")) process.env.FOLLOW_UP_SOURCE_CARDS_ONLY = "1";
  process.argv.push("--follow-ups");
  await import("./chat-agent-capsule-ui.mjs");
}

// Runs inside the isolated Electron renderer. All mail, chat and Service data
// are fictitious. The clipboard is stubbed to avoid replacing the user's text.
async function* exercise(immersive, sourceCardsOnly) {
  const {
    alpha,
    beta,
    sessions,
    historyRequests,
    header,
    clickPanel,
    switchAgent,
    i18n,
    wait,
    settle,
    check,
  } = window.followUpFixture;
  const t = (key) => i18n.t("chat.followUp." + key);
  const now = Date.now();
  const deadline = new Date();
  deadline.setDate(deadline.getDate() + ((5 - deadline.getDay() + 7) % 7 || 7));
  deadline.setHours(17, 0, 0, 0);
  const make = (session, name, state, number) => ({
    agentId: session.agentId,
    id: "follow-" + number.toString(16).padStart(64, "0"),
    revision: 1,
    name,
    state,
    sessionKey: session.key,
    deadlineAt: deadline.getTime(),
    timeZone: "Asia/Shanghai",
    onReply: "notify",
    ifNoReply: "remind",
    reason: null,
    nextCheckAt: null,
    createdAt: now - 20_000_000,
    updatedAt: now - 3600_000,
    lastVerifiedAt: now - 3600_000,
  });
  const first = make(sessions[2], "供应商的十二月报价", "waiting", 1);
  const second = make(sessions[0], "设计团队的打样确认", "needs_attention", 2);
  const other = make(sessions[1], "客户对交付日期的回复", "waiting", 3);
  const plan = [first, second, other];
  const bindingId = crypto.randomUUID(),
    unavailableId = crypto.randomUUID();
  const modelProviderRef = "@chatgpt";
  const modelTask = {
    ...make(sessions[0], "供应商报价与交货日期", "waiting", 47),
    onReply: "analyze",
    ifNoReply: "draft",
    nextCheckAt: now + 3600_000,
    tracking: {
      group: "active",
      actions: ["pause", "cancel", "reschedule", "set_model"],
      modelSelection: null,
      modelBindingIds: [bindingId],
      access: "bound",
      instruction:
        "帮我跟进供应商的邮件，收到回复后整理报价和交货日期，周五还没回复就帮我拟封催信。",
    },
  };
  window.followUpModels = {
    defaultSelection: { bindingId, model: "gpt-4.1", modelProviderRef },
    runtimes: [
      { bindingId, runtime: "codex", name: "Codex", available: true },
      { bindingId: unavailableId, runtime: "other", name: "Unsupported", available: true },
    ],
    models: [
      { id: "gpt-4.1", name: "GPT-4.1", runtime: "codex", bindingId, modelProviderRef },
      { id: "gpt-4.1-mini", name: "GPT-4.1 mini", runtime: "codex", bindingId, modelProviderRef },
      { id: "unavailable", name: "Unsupported", runtime: "other", bindingId: unavailableId },
    ],
  };
  const observations = [];
  const fileText =
    "构建分析\n<script>window.fixturePreviewExecuted = true</script>\nhttps://example.test/report";
  let delayPreview = false,
    releasePreview;
  const summaryOf = ({
    sequence,
    draft,
    sendReview,
    canReconcile,
    offer,
    investigation,
    progress,
    intervalMs,
    stopAfterDelivery,
    canResume,
    tracking,
    ...summary
  }) =>
    tracking
      ? {
          ...summary,
          tracking: {
            group: tracking.group,
            actions: tracking.actions,
            anchorRunId: tracking.anchorRunId,
            updated: tracking.updated,
            changes: tracking.changes,
            scheduleChange: tracking.scheduleChange,
            ...(tracking.condition?.op === "missing_daily" && {
              condition: { op: "missing_daily" },
            }),
          },
        }
      : summary;
  const offer = {
    kind: "product_offer",
    id: "watch-" + "e".repeat(64),
    revision: 1,
    name: "便携咖啡机 · 深空灰",
    agentId: alpha.id,
    sessionKey: sessions[2].key,
    state: "waiting",
    deadlineAt: null,
    reason: null,
    createdAt: now - 12 * 86400_000,
    updatedAt: now - 3600_000,
    lastVerifiedAt: now - 3600_000,
    nextCheckAt: now + 3600_000,
    offer: {
      sku: "CT-07-GR",
      seller: "远山咖啡旗舰店",
      condition: "NewCondition",
      priceBasis: "coupon",
      eligibility: "店铺满 500 减 30 优惠券",
      currency: "CNY",
      shippingCountry: "CN",
      op: "lte",
      target: 54900,
      history: {
        count: 18,
        firstAt: now - 11 * 86400_000,
        lastAt: now - 3600_000,
        minAmount: 56900,
        maxAmount: 62900,
        lastAmount: 58990,
      },
    },
  };
  const preview = (hex, lifetime = 24 * 60 * 60_000) => ({
    actionId: "action-" + hex.repeat(64),
    threadId: "18aef202612",
    messageId: "18aef202613",
    expiresAt: Date.now() + lifetime,
  });
  const draftProgress = {
    checks: 7,
    analyses: 0,
    drafts: 1,
    notices: 1,
    lastNoticeAt: now - 60000,
    modelCallsToday: 1,
    modelLimit: 30,
  };
  const approval = {
    ...make(sessions[2], "确认样品交付时间", "awaiting_user", 32),
    progress: draftProgress,
    noticeId: "notice-" + "c".repeat(64),
    ifNoReply: "draft_for_approval",
    createdAt: now - 3_580_000,
    deadlineAt: now - 500_000,
    lastVerifiedAt: now - 120_000,
    updatedAt: now - 60_000,
    draft: {
      version: 1,
      digest: "5".repeat(64),
      from: "buyer@example.test",
      recipient: "supplier@example.test",
      subject: "样品交付时间",
      body: "你好，想确认一下本周的样品交付时间，方便时请回复，谢谢！",
    },
    sendReview: preview("a"),
  };
  const ipc = [];
  let outcome = "USER_CANCELED";
  const invoke = async (method, input) => {
    const fields = ["agentId", "backend", "sessionKey", "id", "expectedRevision", "operationId"];
    if (method === "confirm") fields.push("actionId", "draftVersion", "digest");
    const visibleScope = document.querySelector("button[data-follow-up-scope]")?.dataset
      .followUpScope;
    const valid =
      visibleScope ===
        JSON.stringify([
          input.backend,
          input.sessionKey,
          input.id,
          input.expectedRevision,
          method,
        ]) &&
      Object.keys(input).sort().join() === fields.sort().join() &&
      input.backend === alpha.backendId &&
      input.agentId === alpha.id &&
      input.id === approval.id &&
      input.sessionKey === approval.sessionKey &&
      input.expectedRevision === approval.revision &&
      input.operationId &&
      !ipc.some((previous) => previous.input.operationId === input.operationId) &&
      (method === "confirm"
        ? input.actionId === approval.sendReview?.actionId &&
          input.digest === approval.draft?.digest &&
          input.draftVersion === approval.draft?.version
        : approval.canReconcile === true);
    ipc.push({ method, input, valid });
    if (method === "confirm" && outcome === "SEND_UNCERTAIN") {
      approval.state = "executing";
      delete approval.noticeId;
      window.dispatchEvent(new Event("focus"));
    }
    await new Promise((resolve) => setTimeout(resolve, 125));
    if (outcome === "sent" || outcome === "SEND_UNCERTAIN") {
      approval.state = outcome === "sent" ? "completed" : "needs_attention";
      approval.reason = outcome;
      approval.revision++;
      approval.noticeId = "notice-" + (outcome === "sent" ? "f" : "e").repeat(64);
      delete approval.draft;
      delete approval.sendReview;
      if (outcome === "SEND_UNCERTAIN") approval.canReconcile = true;
      else delete approval.canReconcile;
      return { ok: true, item: summaryOf(approval) };
    }
    if (outcome === "WATCH_ALREADY_REPLIED") {
      approval.state = "completed";
      approval.reason = "late";
      approval.revision++;
    }
    return { ok: false, code: outcome };
  };
  const desktop = {
    confirm: (input) => invoke("confirm", input),
    reconcile: (input) => invoke("reconcile", input),
  };
  window.openclawDesktop = { ...window.openclawDesktop, followUp: desktop };
  const commands = [],
    activityCommands = [],
    dailyCommands = [],
    listReads = [];
  let denied = false,
    deniedTask,
    mode = "",
    release,
    copied;
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (value) => {
        copied = value;
      },
    },
  });
  window.followUpFetch = async (url, init) => {
    const input = init?.body ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
    const agent = [alpha, beta].find(
      (a) => input.backend === a.backendId && input.agentId === a.id,
    );
    check(agent, "Each query and command requires a valid backend and agent");
    const result = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
    if (url.pathname === "/__api/follow-ups") {
      listReads.push(input);
      if (mode === "late")
        await new Promise((resolve) => {
          release = resolve;
        });
      if (mode === "failed") return result({ error: "private fixture failure" }, 503);
      if (mode === "unsupported") return result({ supported: false, items: [] });
      if (mode === "denied") return result({ error: "private fixture denial" }, 403);
      const historical = (row) =>
        row.tracking?.group === "history" ||
        ["completed", "canceled", "failed"].includes(row.state);
      const matching =
        mode === "empty"
          ? []
          : plan.filter(
              (row) =>
                row.id !== deniedTask &&
                row.agentId === agent.id &&
                historical(row) === (input.view === "history"),
            );
      const offset = input.cursor ? matching.findIndex((row) => row.id === input.cursor) + 1 : 0;
      check(!input.cursor || offset > 0, "Continuation uses the preceding page's last task");
      const limit = input.view === "history" ? 1 : Number(input.limit ?? 50);
      const items = matching.slice(offset, offset + limit).map((row) => {
        const summary = summaryOf(row);
        if (input.sessionKey === row.sessionKey && row.tracking?.additionalPage) {
          summary.tracking.additionalPage = row.tracking.additionalPage;
        }
        return summary;
      });
      return result({
        supported: true,
        items,
        nextCursor: matching.length > offset + limit ? items.at(-1).id : null,
      });
    }
    if (denied || (deniedTask && input.id === deniedTask))
      return result({ error: "fixture revoked" }, 403);
    const item = [...plan, ...observations].find(
      (row) => row.id === input.id && row.agentId === input.agentId,
    );
    check(item, "Detail and mutation ownership");
    if (url.pathname === "/__api/follow-ups/detail") {
      if (input.sessionKey && item.sessionKey !== input.sessionKey)
        return result({ error: "fixture not found" }, 404);
      if (input.readVersion) {
        check(
          item.kind === "workspace_file" && input.sessionKey === sessions[2].key,
          "Preview uses its original file task and chat",
        );
        if (
          item.state !== "waiting" ||
          item.investigation.version !== input.readVersion ||
          !item.tracking?.actions.includes("view_file")
        ) {
          return result({ error: "stale file version" }, 409);
        }
        if (delayPreview)
          await new Promise((resolve) => {
            releasePreview = resolve;
          });
        return result({ item: { ...item, tracking: { ...item.tracking, filePreview: fileText } } });
      }
      if (!input.sessionKey && item.tracking?.actions.includes("view_file")) {
        return result({
          item: {
            ...item,
            tracking: {
              ...item.tracking,
              actions: item.tracking.actions.filter((action) => action !== "view_file"),
            },
          },
        });
      }
      return result({ item });
    }
    check(
      url.pathname === "/__api/follow-ups/command" && init.method === "POST",
      "Command endpoint",
    );
    check(
      input.expectedRevision === item.revision &&
        input.operationId &&
        ![...commands, ...activityCommands, ...dailyCommands].some(
          (c) => c.operationId === input.operationId,
        ),
      "CAS and fresh operation ID",
    );
    if (input.action === "set_model") {
      const choice = input.modelSelection;
      check(
        item === modelTask &&
          (item.revision === 1
            ? choice?.bindingId === bindingId &&
              choice.model === "gpt-4.1-mini" &&
              choice.modelProviderRef === modelProviderRef
            : choice === null),
        "Pin the scoped follow-up model or restore inheritance",
      );
      item.tracking.modelSelection = choice;
      item.revision++;
      return result({ item: summaryOf(item) });
    }
    if (item.sourceKind === "github_activity") activityCommands.push(input);
    else if (item.tracking?.condition?.op === "missing_daily") dailyCommands.push(input);
    else commands.push(input);
    if (input.action.startsWith("watch_")) {
      check(["watch", "product_offer"].includes(item.kind), "Source task and command agree");
      if (item.tracking?.condition?.op === "missing_daily") {
        check(
          input.action === "watch_resume" &&
            item.state === "needs_attention" &&
            item.reason === "coverage_gap" &&
            item.tracking.actions.includes("watch_resume") &&
            Object.keys(input).sort().join() ===
              "action,agentId,backend,expectedRevision,id,operationId",
          "Resume recurring checks using the existing task and current revision",
        );
        item.state = "waiting";
        item.reason = null;
        item.deadlineAt += 86400_000;
        item.nextCheckAt = Math.min(now + 60_000, item.deadlineAt);
        item.tracking.group = "active";
        item.tracking.actions = ["watch_pause", "watch_cancel"];
        item.tracking.condition.fromAt = now;
      } else if (input.action === "watch_recheck") {
        check(
          item.sourceKind === "github_activity" &&
            item.tracking.actions.includes("watch_recheck") &&
            item.state === "needs_attention" &&
            item.deadlineAt < Date.now() &&
            Object.keys(input).sort().join() ===
              "action,agentId,backend,expectedRevision,id,operationId",
          "Recheck only the same GitHub task and its original time window",
        );
        item.state = "waiting";
        item.reason = "activity_recheck_requested";
        item.nextCheckAt = Date.now();
        item.tracking.group = "active";
        item.tracking.actions = ["watch_pause", "watch_edit", "watch_cancel"];
      } else if (input.action === "watch_retry") {
        check(
          item.retryEventId &&
            item.retryEventId === input.eventId &&
            item.tracking.actions.includes("watch_retry"),
          "Retry only the current eligible receipt",
        );
        item.state = "waiting";
        item.reason = null;
        item.tracking.group = "active";
        item.tracking.actions = item.tracking.actions.filter((action) => action !== "watch_retry");
        delete item.retryEventId;
      } else if (input.action === "watch_edit") {
        if (item.sourceKind === "github_activity") {
          check(
            input.name === "仓库发布核对" &&
              input.intervalMs === null &&
              !("targetAmount" in input),
            "Rename a deadline check without introducing a polling interval",
          );
          item.name = input.name;
        } else if (item.tracking?.condition && ["lt", "lte"].includes(item.tracking.condition.op)) {
          check(input.name === item.name, "Keep the existing name when editing a target");
          if ("targetAmount" in input) {
            check(
              input.intervalMs === item.intervalMs &&
                input.targetAmount === (item.kind === "product_offer" ? 53125 : 21000),
              "Send exact minor units with the price edit",
            );
            item.tracking.condition.value = input.targetAmount;
            if (item.offer) item.offer = { ...item.offer, target: input.targetAmount };
          } else {
            check(
              item.kind === "product_offer" &&
                item.offer.target === 53125 &&
                input.intervalMs === 2100000,
              "Equal price representations do not send a target change",
            );
            item.intervalMs = input.intervalMs;
          }
        } else {
          check(
            input.name === "新品上架" && input.intervalMs === 900000 && !("targetAmount" in input),
            "Change the label and schedule without a price field",
          );
          item.name = input.name;
          item.intervalMs = input.intervalMs;
          item.tracking?.timeline?.unshift({
            at: Date.now(),
            kind: "updated",
            summary: "name,intervalMs",
          });
        }
      } else {
        item.state = { watch_pause: "paused", watch_resume: "waiting", watch_cancel: "completed" }[
          input.action
        ];
        item.canResume = item.state === "paused";
        if (item.tracking) {
          item.tracking.group = { completed: "history", paused: "paused", waiting: "active" }[
            item.state
          ];
          item.tracking.actions =
            item.state === "completed"
              ? []
              : [item.canResume ? "watch_resume" : "watch_pause", "watch_edit", "watch_cancel"];
          if (item.state === "completed") {
            item.tracking.access = "closed";
            item.tracking.timeline.unshift({ at: Date.now(), kind: "ended" });
          }
        }
        check(item.state, "Supported ordinary watch action");
      }
    } else if (input.action === "reschedule") {
      check(
        input.deadlineAt > now &&
          input.timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone,
        "Absolute deadline and IANA zone",
      );
      item.deadlineAt = input.deadlineAt;
    } else if (input.action === "defer") {
      check(
        item.state === "waiting" &&
          (item.reason === null || item.reason === "deferred") &&
          !("deadlineAt" in input) &&
          input.checkAt > Date.now() &&
          input.checkAt < item.deadlineAt &&
          input.timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone,
        "Check time belongs before the original deadline",
      );
      item.nextCheckAt = input.checkAt;
      item.reason = "deferred";
    } else if (input.action === "check_now") {
      check(
        item.state === "waiting" &&
          item.reason === "deferred" &&
          !("deadlineAt" in input) &&
          !("checkAt" in input),
        "Only deferred follow-ups can check now",
      );
      item.reason = null;
      item.nextCheckAt = Date.now();
    } else if (input.action === "edit") {
      item.draft.body = input.body;
      item.draft.version++;
      if (item === approval) item.sendReview = preview("b");
      item.draft.digest = "a".repeat(64);
    } else {
      const state = { pause: "paused", resume: "waiting", retry: "waiting", cancel: "canceled" }[
        input.action
      ];
      check(state, "No mail send action");
      item.state = state;
    }
    item.revision++;
    item.updatedAt = Date.now();
    return result({ item: summaryOf(item) });
  };
  const trigger = () =>
    document.querySelector('button[title="' + i18n.t("chat.panelCron") + '"]:not(.chat-headbtn)');
  const tabs = () =>
    document.querySelector('[role="tab"][value="follow-ups"]')?.closest('[role="tablist"]');
  const panel = () =>
    document.querySelector('[role="tabpanel"]:not([hidden])[aria-label="' + t("tab") + '"]');
  const rows = () => [...document.querySelectorAll("[data-follow-up-id]")];
  const row = (entry) => rows().find((el) => el.dataset.followUpId === entry.id);
  const rowGroup = (entry) => row(entry)?.closest("[data-follow-up-group]")?.dataset.followUpGroup;
  const groups = () =>
    [...panel().querySelectorAll("[data-follow-up-group]")]
      .map((el) => el.dataset.followUpGroup)
      .join();
  const modal = () =>
    [...document.querySelectorAll('[role="dialog"]:not([data-glass-panel])')].find((el) =>
      el.textContent.includes(t("detail")),
    );
  const press = (el, label) => {
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    check(button && !button.disabled, "Expected enabled button: " + label);
    button.focus();
    button.click();
  };
  const showCron = async () => {
    if (!tabs()) immersive ? trigger().click() : clickPanel("cron");
    await wait(tabs, "Open task panel");
    check(
      [...tabs().querySelectorAll("button")].map((b) => b.textContent).join("|") ===
        i18n.t("chat.agentPanelCron") + "|" + t("tab"),
      "Tab order and names",
    );
    check(
      tabs().querySelector('[aria-selected="true"]').value === "cron",
      "Cron tab is the default",
    );
  };
  const show = async () => {
    const count = listReads.length;
    press(tabs(), t("tab"));
    await wait(() => panel() && listReads.length > count, "List only on demand");
  };
  const open = async (entry) => {
    await wait(() => row(entry), "Select row " + entry.name);
    row(entry).focus();
    row(entry).click();
    await wait(() => modal()?.textContent.includes(entry.name), "Verified details");
  };
  const refresh = () => press(panel(), i18n.t("common.refresh"));
  const change = async (entry, label) => {
    const revision = entry.revision;
    press(modal(), label);
    await wait(
      () =>
        entry.revision > revision &&
        !modal() &&
        row(entry)?.textContent.includes(t("state." + entry.state)),
      label,
    );
  };
  const fill = (el, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const pressEscape = (el) =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  await wait(() => header() && (!immersive || trigger()), "Chat ready");
  await settle();
  const url = location.href;
  const fileCard = () =>
    document.querySelector('[data-testid="chat-mcp-approval-target"] [data-mcp-approval]');
  const saved = {
    file_path: "/Users/demo/文稿/供应商跟进.md",
    content: "本周跟进记录\n样品将在周五前寄出，收到后核对尺寸及颜色。\n运费待供应商确认。",
  };
  const refreshApproval = () => window.dispatchEvent(new Event("shoggoth:mcp-connectors-changed"));
  const beforeApprovals = window.requests.length;
  let decisions = 0;
  window.openclawDesktop.deferredWrite = {
    resolve: async (input) => {
      const item = window.deferredApproval,
        card = fileCard()?.dataset;
      check(
        card?.deferredApproval === item.requestId &&
          card.deferredSession === item.sessionId &&
          card.deferredAgent === item.agentId &&
          input.requestId === item.requestId &&
          input.argumentDigest === item.argumentDigest &&
          input.approved === true,
        "Verified file IPC scope",
      );
      if (++decisions === 1) return { ok: false, code: "USER_CANCELED" };
      window.deferredResult = input;
      window.deferredApproval = null;
      return { ok: true };
    },
  };
  window.deferredApproval = {
    requestId: "deferred-00000000-0000-4000-8000-000000000001",
    agentId: alpha.id,
    sessionId: sessions[2].sessionId,
    backendId: "shoggoth",
    toolName: "Write",
    serverId: "pi",
    argumentsPreview: JSON.stringify(saved, null, 2),
    argumentDigest: "d".repeat(64),
    createdAt: now - 60000,
    expiresAt: now + 600000,
    reason: "write",
  };
  refreshApproval();
  await wait(
    () =>
      window.requests
        .slice(beforeApprovals)
        .some((path) => path.startsWith("/__api/connectors/mcp/approvals")),
    "Approval read",
  );
  await settle();
  check(
    !fileCard() && !document.body.textContent.includes(saved.content),
    "No file text in a different private session",
  );
  window.deferredApproval = { ...window.deferredApproval, sessionId: sessions[0].sessionId };
  refreshApproval();
  await wait(
    () => fileCard()?.querySelector("pre")?.textContent === saved.content,
    "File approval inline in original session",
  );
  check(fileCard().textContent.includes(saved.file_path), "Full target visible");
  fileCard().scrollIntoView({ block: "center", behavior: "instant" });
  yield "deferred-write";
  fileCard().querySelector("footer button:last-child").click();
  await settle();
  check(!window.deferredResult && decisions === 0, "Synthetic accept cannot authorize creation");
  yield { action: "file" };
  await wait(
    () => decisions === 1 && !fileCard()?.querySelector("footer button:last-child")?.disabled,
    "Desktop cancellation retains file preview",
  );
  yield { action: "file" };
  await wait(() => window.deferredResult?.approved && !fileCard(), "One scoped desktop approval");
  await showCron();
  await wait(() => document.body.innerText.includes("每天早上的灵感整理"), "Cron jobs");
  const cronPanel = () =>
    document.querySelector('[role="tabpanel"][aria-label="' + i18n.t("chat.agentPanelCron") + '"]');
  const cronRowsUnchanged = () => {
    const panel = cronPanel();
    const text = panel?.innerText ?? "";
    const daily = text.indexOf("每天早上的灵感整理");
    return (
      daily >= 0 &&
      daily < text.indexOf("周末阅读回顾") &&
      text.includes("每天 09:00") &&
      text.includes("每周日 18:00") &&
      ["enabled", "disabled"].every(
        (state) =>
          panel.querySelector('[title="' + i18n.t("cron." + state) + '"]') ||
          text.includes(i18n.t("cron." + state)),
      )
    );
  };
  check(cronRowsUnchanged(), "Cron rows retain their order and enabled states");
  check(
    !listReads.length &&
      !document.body.innerText.includes("其他 Agent 的任务") &&
      !document.body.innerText.includes("其他后端的同名 Agent 任务"),
    "Cron scope and lazy load",
  );
  yield "cron";
  const historyCount = historyRequests.length;
  await show();
  await wait(() => rows().length === 2, "Two private conversations");
  check(
    rows()[0] === row(second) && row(first) && !row(other),
    "Attention first, no foreign agent",
  );
  check(
    location.href === url && historyRequests.length === historyCount,
    "Tab did not navigate or reload history",
  );
  yield "list";
  await open(first);
  check(
    !modal().textContent.includes(t("defer")) && !modal().textContent.includes(t("progress")),
    "Older services cannot offer check scheduling",
  );
  yield "detail";
  pressEscape(modal());
  await wait(() => !modal() && document.activeElement === row(first), "Esc restores row focus");
  check(panel() && location.href === url, "Esc closes only details");
  plan.push(modelTask);
  refresh();
  await open(modelTask);
  const modelButton = () =>
    modal()?.querySelector("[data-follow-up-model] [aria-haspopup=listbox]");
  const miniOption = () => modal()?.querySelector('[role=option][title="gpt-4.1-mini"]');
  const pendingModel = () => modal()?.textContent.includes(t("tracking.modelHint"));
  await wait(() => modelButton()?.textContent.includes("GPT-4.1"), "Inherited model");
  modelButton().click();
  await wait(miniOption, "Show supported models");
  check(!modal().textContent.includes("Unsupported"), "Hide unsupported bindings");
  yield "model-picker";
  miniOption().click();
  await wait(pendingModel, "Preview before saving");
  yield "model-pending";
  press(modal(), i18n.t("common.cancel"));
  await wait(
    () => modelButton() && !pendingModel() && !modelButton().textContent.includes("mini"),
    "Cancel without saving",
  );
  check(modelTask.revision === 1, "Cancel did not write a model choice");
  modelButton().click();
  await wait(miniOption, "Reopen the model selector");
  miniOption().click();
  await wait(pendingModel, "Select another model");
  press(modal(), i18n.t("common.save"));
  await wait(
    () =>
      modelTask.revision === 2 && !pendingModel() && modelButton()?.textContent.includes("mini"),
    "Persist the model",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close saved detail");
  await open(modelTask);
  await wait(() => modelButton()?.textContent.includes("mini"), "Read back saved model");
  yield "model-saved";
  modelButton().click();
  await wait(() => modal()?.textContent.includes(t("tracking.inheritModel")), "Offer reset");
  press(modal(), t("tracking.inheritModel"));
  await wait(pendingModel, "Preview inherited model");
  press(modal(), i18n.t("common.save"));
  await wait(
    () =>
      modelTask.revision === 3 &&
      !pendingModel() &&
      modelButton()?.textContent.includes("GPT-4.1") &&
      !modelButton().textContent.includes("mini"),
    "Restore Agent default",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close restored detail");
  plan.pop();
  const limits = { maxWakes: 192, maxCalls: 512, maxReviews: 32 };
  const pr = {
    ...summaryOf(offer),
    name: "审阅登录流程的改动",
    kind: "github_pr",
    id: "watch-" + "3".repeat(64),
    reason: "waiting_for_checks",
    investigation: {
      ...limits,
      resource: "example/desktop #42 ↔ docs/login.md",
      mode: "review",
      requiredChecks: ["macOS / unit", "renderer / typecheck"],
      version: "79f181b5c491" + "8".repeat(28),
      wakes: 9,
      calls: 24,
      reviews: 1,
    },
  };
  const log = {
    ...summaryOf(offer),
    name: "诊断构建日志",
    kind: "workspace_file",
    id: "watch-" + "7".repeat(64),
    state: "paused",
    reason: "WATCH_BUDGET_EXHAUSTED",
    nextCheckAt: null,
    investigation: {
      ...limits,
      resource: "logs/build.log",
      mode: "diagnose",
      requiredChecks: [],
      version: "84de12b17177" + "1".repeat(52),
      wakes: 192,
      calls: 429,
      reviews: 11,
    },
  };
  plan.push(pr, log);
  refresh();
  await wait(() => rows().length === 4 && row(pr) && row(log), "Scoped review rows");
  check(
    row(pr).textContent.includes(t("investigation.watching")) &&
      !row(pr).textContent.includes(t("state.waiting")),
    "PR review does not wait for an email reply",
  );
  check(
    !row(pr).textContent.includes(pr.investigation.resource) &&
      !row(log).textContent.includes(log.investigation.resource),
    "No resource details in list cache",
  );
  yield "review-list";
  for (const entry of [pr, log]) {
    await open(entry);
    const body = modal().textContent;
    const detail = entry.investigation;
    check(
      [
        detail.resource,
        detail.version.slice(0, 12),
        t("investigation.reason." + entry.reason),
        t("investigation.budget"),
        ...detail.requiredChecks,
      ].every((value) => body.includes(value)),
      "Verified scope, revision and budget",
    );
    check(
      !modal().querySelector(
        "textarea,input,a,[data-follow-up-confirm],[data-follow-up-reconcile]",
      ) &&
        modal().querySelectorAll("footer button").length === 1 &&
        modal().querySelector("footer button").textContent === t("return"),
      "Investigations have only original-chat navigation",
    );
    yield entry === pr ? "review-pr" : "review-log";
    pressEscape(modal());
    await wait(() => !modal() && document.activeElement === row(entry), "Return to review row");
  }
  plan.splice(-2);
  const originalOffer = structuredClone(offer.offer);
  plan.push(offer);
  refresh();
  await wait(
    () => row(offer)?.textContent.includes(t("offer.state.waiting")),
    "Mixed offer and mail list",
  );
  check(
    rows().length === 3 &&
      !row(offer).textContent.includes(offer.offer.seller) &&
      !row(offer).textContent.includes(t("state.waiting")),
    "Product summary excludes details and email language",
  );
  yield "offer-list";
  await open(offer);
  const offerText = () => modal().textContent.replace(/\s+/g, " ");
  const readOnlyOffer = () =>
    modal().querySelectorAll("footer button").length === 1 &&
    modal().querySelector("footer button").textContent === t("return") &&
    !modal().querySelector(
      "textarea, input, a, [data-follow-up-confirm], [data-follow-up-reconcile]",
    );
  check(
    readOnlyOffer() &&
      [
        offer.offer.sku,
        offer.offer.seller,
        offer.offer.eligibility,
        "CNY 549.00",
        "589.90",
        "569.00",
        "629.00",
        t("offer.sampleLimit"),
        "18",
        "中国",
      ].every((value) => offerText().includes(value)) &&
      !offerText().includes(t("deadline")) &&
      !offerText().includes(t("ifNoReply")),
    "Only the declared price basis and observed range",
  );
  yield "offer-history";
  offer.updatedAt = offer.lastVerifiedAt = now - 120000;
  Object.assign(offer.offer.history, {
    count: 19,
    lastAt: offer.lastVerifiedAt,
    lastAmount: 57450,
  });
  refresh();
  await wait(
    () => modal() && offerText().includes("574.50"),
    "Re-read sample with unchanged configuration revision",
  );
  offer.reason = "offer_verification_pending";
  offer.nextCheckAt = now + 60000;
  refresh();
  await wait(
    () => modal()?.textContent.includes(t("offer.reviewHint")),
    "New verification without a configuration change",
  );
  check(
    readOnlyOffer() && offerText().includes("574.50"),
    "Pending prices kept out of verified history",
  );
  yield "offer-pending";
  offer.reason = "offer_anomalous";
  refresh();
  await wait(
    () => modal()?.textContent.includes(t("offer.anomalousHint")),
    "Verification finished with an anomalous price",
  );
  check(
    readOnlyOffer() &&
      !offerText().includes(t("offer.reviewHint")) &&
      offerText().includes("574.50") &&
      row(offer).textContent.includes(t("offer.anomalous")),
    "Anomaly excludes the rejected price and keeps prior observations",
  );
  yield "offer-anomalous";
  offer.reason = "WATCH_OFFER_UNVERIFIED";
  offer.nextCheckAt = now + 1800000;
  refresh();
  const retryTime = new Date(offer.nextCheckAt).toLocaleString(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const retryHint = i18n.t("chat.followUp.offer.retryAt", { time: retryTime });
  await wait(
    () => modal()?.textContent.includes(retryHint),
    "Failed price lookup shows next retry",
  );
  check(
    readOnlyOffer() &&
      row(offer).textContent.includes(retryHint) &&
      !row(offer).textContent.includes(t("offer.state.waiting")),
    "Failed price lookup does not appear healthy",
  );
  yield "offer-retry";
  offer.reason = "WATCH_SOURCE_DENIED";
  offer.nextCheckAt = null;
  refresh();
  await wait(
    () => modal()?.textContent.includes(t("sourcePermission")),
    "A revoked source is explicit and has no retry time",
  );
  offer.reason = "FOLLOW_UP_DISABLED";
  offer.state = "paused";
  refresh();
  await wait(
    () => modal()?.textContent.includes(t("offer.disabledHint")),
    "Disabled price tracking remains read-only",
  );
  check(
    readOnlyOffer() &&
      row(offer).textContent.includes(t("offer.disabled")) &&
      !offerText().includes(t("offer.next.paused")),
    "Disabled service cannot suggest resuming an offer",
  );
  yield "offer-disabled";
  offer.reason = null;
  offer.state = "waiting";
  offer.revision++;
  offer.lastVerifiedAt = null;
  offer.offer.history = {
    count: 0,
    firstAt: null,
    lastAt: null,
    minAmount: null,
    maxAmount: null,
    lastAmount: null,
  };
  refresh();
  await wait(
    () => modal()?.textContent.includes(t("offer.empty")),
    "History has no verified prices",
  );
  check(
    readOnlyOffer() &&
      !offerText().includes("574.50") &&
      !offerText().includes(t("offer.reviewHint")),
    "No stale price in empty history",
  );
  yield "offer-empty";
  offer.lastVerifiedAt = now - 3600_000;
  offer.revision++;
  offer.deadlineAt = deadline.getTime();
  offer.offer = {
    ...offer.offer,
    currency: "JPY",
    target: 10900,
    shippingCountry: null,
    op: "lt",
    priceBasis: "regular",
    eligibility: null,
    history: {
      count: 1,
      firstAt: now - 3600_000,
      lastAt: now - 3600_000,
      minAmount: 11000,
      maxAmount: 11000,
      lastAmount: 11000,
    },
  };
  refresh();
  await wait(() => modal() && offerText().includes("JPY 11,000"), "Zero-decimal currency");
  check(
    readOnlyOffer() &&
      !offerText().includes(t("offer.low")) &&
      offerText().includes(t("offer.excludingShipping")) &&
      offerText().includes(t("deadline")),
    "Single sample and shipping excluded",
  );
  denied = true;
  press(modal(), t("return"));
  await wait(
    () => !modal() && panel()?.textContent.includes(t("unavailable")),
    "Revoked access prevents leaving the offer scope",
  );
  check(location.href === url && !commands.length && !ipc.length, "No mutation for price history");
  denied = false;
  plan.pop();
  offer.offer = originalOffer;
  press(panel(), i18n.t("common.retry"));
  await wait(() => rows().length === 2, "Mail list after offer tests");
  const sequence = {
    ...summaryOf(offer),
    kind: "sequence",
    name: "确认样品后安排下周复核",
    id: "follow-" + "9".repeat(64),
    state: "waiting",
    reason: null,
    timeZone: "Asia/Shanghai",
    deadlineAt: deadline.getTime(),
    stepsDone: 1,
    stepsTotal: 3,
    nextStep: "time",
    nextCheckAt: now + 3600_000,
    sequence: {
      wakes: 2,
      maxWakes: 32,
      steps: [
        { kind: "event", watchId: first.id, name: first.name, completedAt: now - 600_000 },
        { kind: "time", at: now + 3600_000, completedAt: null },
        { kind: "event", watchId: log.id, name: "跟进样品检验报告", completedAt: null },
      ],
    },
  };
  const progressText = (done) => i18n.t("chat.followUp.sequence.progress", { done, total: 3 });
  plan.push(sequence);
  refresh();
  await wait(
    () => row(sequence)?.textContent.includes(progressText(1)),
    "Sequence summary tracks completed steps",
  );
  check(
    !row(sequence).textContent.includes(sequence.sequence.steps[2].name),
    "Step details do not enter the list",
  );
  await open(sequence);
  check(
    modal().querySelectorAll("ol li").length === 3 &&
      modal()
        .querySelector("ol li[aria-current=step]")
        ?.textContent.includes(t("sequence.current")) &&
      modal().textContent.includes(sequence.sequence.steps[2].name) &&
      !modal().querySelector("textarea, [data-follow-up-confirm]") &&
      !modal().textContent.includes(t("reschedule")),
    "Events and timers have no mail controls",
  );
  yield "sequence";
  await change(sequence, t("pause"));
  await open(sequence);
  check(!modal().querySelector("[aria-current=step]"), "Paused sequence has no active step");
  press(modal(), t("resume"));
  await wait(
    () => !modal() && row(sequence)?.textContent.includes(progressText(1)),
    "Resuming preserves completed steps",
  );
  sequence.sequence.steps[1].completedAt = now + 3600_000;
  sequence.stepsDone++;
  sequence.revision++;
  sequence.nextStep = "event";
  sequence.nextCheckAt = null;
  refresh();
  await wait(() => row(sequence)?.textContent.includes(progressText(2)), "Sequence advanced");
  await open(sequence);
  check(
    modal()
      .querySelector("li[aria-current=step]")
      ?.textContent.includes(sequence.sequence.steps[2].name),
    "Next event visible after timed step",
  );
  yield "sequence-advanced";
  pressEscape(modal());
  await wait(() => !modal(), "Return to sequence list");
  sequence.name = "根据先到的回信跟进打样";
  sequence.stepsDone = 1;
  sequence.revision++;
  sequence.sequence.steps = [
    { kind: "event", watchId: first.id, name: "收到十二月报价", completedAt: now - 600_000 },
    {
      kind: "event",
      watchId: second.id,
      name: "① 深圳工厂回信 / ② 苏州工厂回信",
      completedAt: null,
    },
    {
      kind: "event",
      watchId: log.id,
      name: "① 深圳样品检验报告 / ② 苏州样品检验报告",
      completedAt: null,
    },
  ];
  refresh();
  await wait(
    () => row(sequence)?.textContent.includes(progressText(1)),
    "Conditional follow-up ready",
  );
  await open(sequence);
  check(
    modal().querySelector("li[aria-current=step]")?.textContent.includes("② 苏州工厂回信") &&
      modal().textContent.includes("② 苏州样品检验报告"),
    "Both authorized paths visible before publication",
  );
  yield "sequence-branch";
  sequence.sequence.steps[1] = {
    kind: "event",
    watchId: "follow-" + "6".repeat(64),
    name: "苏州工厂回信",
    completedAt: now,
  };
  sequence.sequence.steps[2] = {
    kind: "event",
    watchId: "watch-" + "5".repeat(64),
    name: "苏州样品检验报告",
    completedAt: null,
  };
  sequence.stepsDone++;
  sequence.revision++;
  sequence.sequence.wakes++;
  refresh();
  await wait(
    () =>
      modal()?.querySelector("li[aria-current=step]")?.textContent.includes("苏州样品检验报告") &&
      !modal().textContent.includes("深圳"),
    "Only the selected path remains",
  );
  yield "sequence-selected";
  pressEscape(modal());
  await wait(() => !modal(), "Return after conditional follow-up");
  plan.pop();
  const ordinary = {
    ...summaryOf(offer),
    id: "watch-" + "4".repeat(64),
    kind: "watch",
    sourceKind: "public_html",
    name: "新品上架提醒",
    intervalMs: 600000,
    stopAfterDelivery: false,
    state: "waiting",
    reason: null,
    canResume: false,
  };
  const gmail = {
    ...ordinary,
    id: "watch-" + "5".repeat(64),
    sourceKind: "gmail",
    name: "Gmail 重要邮件提醒",
    deadlineAt: null,
    nextCheckAt: null,
    intervalMs: null,
    tracking: {
      group: "active",
      access: "bound",
      actions: ["watch_pause", "watch_edit", "watch_cancel", "set_model"],
      modelSelection: null,
      modelBindingIds: [bindingId],
      instruction: "帮我盯一下Gmail里的重要邮件",
      condition: { op: "new_event" },
      usage: { checks: 0, modelCalls: 0, tokens: null },
      timeline: [{ at: now - 3600000, kind: "created" }],
    },
  };
  ordinary.tracking = {
    group: "active",
    actions: ["watch_pause", "watch_edit", "watch_cancel"],
    instruction: "关注新品页面，有新款上架时提醒我。",
    access: "bound",
    condition: { op: "contains", value: "新品上架", confirmation: 2 },
    dailyDigest: { at: "17:30", timeZone: "Asia/Shanghai" },
    timeline: [
      { at: now - 600000, kind: "checked" },
      { at: now - 750000, kind: "check_failed" },
      { at: now - 900000, kind: "check_canceled" },
      { at: now - 1050000, kind: "check_interrupted" },
      { at: now - 1200000, kind: "created" },
    ],
    usage: {
      checks: 6,
      modelCalls: 1,
      tokens: 91735,
      timing: { onlineMs: 375, recoveryMs: null, userWaitMs: 8_100_000 },
    },
  };
  const archived = {
    ...make(sessions[2], "四季度合作方案", "completed", 25),
    updatedAt: now - 86400_000,
    tracking: {
      group: "history",
      actions: [],
      timeline: [{ at: now - 86400_000, kind: "notified" }],
    },
  };
  const pausedOffer = {
    ...offer,
    name: "旅行咖啡杯价格提醒",
    id: "watch-" + "8".repeat(64),
    state: "paused",
    intervalMs: 1800000,
    canResume: true,
    tracking: {
      group: "paused",
      actions: ["watch_resume", "watch_edit", "watch_cancel"],
      condition: { op: "lte", value: 54900, unit: "CNY" },
      usage: { checks: 3, modelCalls: 0, tokens: null },
    },
  };
  const currentReads = listReads.length;
  plan.push(ordinary, gmail, archived, pausedOffer);
  refresh();
  await wait(
    () => rows().length === 5 && row(ordinary) && row(gmail) && row(pausedOffer),
    "Refresh shows all current tasks",
  );
  check(
    listReads.length > currentReads && listReads.at(-1).view === "all",
    "Refresh requests the unified current list",
  );
  check(
    !panel().querySelector("[data-follow-up-filter]"),
    "Current tasks have no status filter buttons",
  );
  check(
    groups() === "attention,active,paused" &&
      rowGroup(second) === "attention" &&
      rowGroup(first) === "active" &&
      rowGroup(ordinary) === "active" &&
      rowGroup(gmail) === "active" &&
      rowGroup(pausedOffer) === "paused" &&
      !row(archived) &&
      !row(ordinary).textContent.includes(ordinary.tracking.instruction),
    "Current state groups and summary boundaries",
  );
  yield "tracking-all";
  await open(pausedOffer);
  check(
    modal().textContent.includes(t("resume")) &&
      ![...modal().querySelectorAll("footer button")].some(
        (button) => button.textContent === t("pause"),
      ),
    "Product editor respects the actions advertised by the Service",
  );
  press(modal(), t("watch.edit"));
  await wait(
    () => modal()?.querySelector('input[type="number"]')?.value === "30",
    "Product task uses shared schedule editor",
  );
  const priceField = () => modal()?.querySelector('input[inputmode="decimal"]');
  const saveDisabled = () =>
    [...modal().querySelectorAll("footer button")].find(
      (button) => button.textContent === i18n.t("common.save"),
    )?.disabled;
  check(priceField()?.value === "549.00", "Price input converts CNY minor units");
  fill(priceField(), "0");
  await wait(() => saveDisabled(), "Zero target is invalid");
  fill(priceField(), "531.257");
  await wait(
    () => saveDisabled() && modal().textContent.includes(t("tracking.invalidPrice")),
    "Reject an amount requiring more decimal places",
  );
  fill(priceField(), "531.25");
  await wait(() => saveDisabled() === false, "Exact CNY price is valid");
  yield "tracking-target-price";
  press(modal(), i18n.t("common.save"));
  await wait(() => !modal() && pausedOffer.offer.target === 53125, "Updated product target");
  await open(pausedOffer);
  press(modal(), t("watch.edit"));
  await wait(
    () => priceField()?.value === "531.25",
    "Updated target is reflected when reopening the editor",
  );
  fill(priceField(), "0531.2500");
  fill(modal().querySelector('input[type="number"]'), "35");
  await settle();
  press(modal(), i18n.t("common.save"));
  await wait(
    () => !modal() && pausedOffer.intervalMs === 2100000,
    "Update schedule without posting an unchanged target",
  );
  await open(pausedOffer);
  press(modal(), t("resume"));
  await wait(
    () => !modal() && pausedOffer.state === "waiting" && rowGroup(pausedOffer) === "active",
    "Product resume moves the task into the active group",
  );
  await open(pausedOffer);
  check(
    modal().textContent.includes(t("tracking.usage")) &&
      !modal().textContent.includes(t("tracking.timing.onlineMs")),
    "Legacy usage has no check timing",
  );
  check(!/tokens?/iu.test(modal().textContent), "No placeholder token row in older task details");
  press(modal(), t("pause"));
  await wait(
    () => !modal() && pausedOffer.state === "paused" && rowGroup(pausedOffer) === "paused",
    "Product pause moves the task into the paused group",
  );
  await open(gmail);
  await wait(
    () => modelButton()?.textContent.includes("GPT-4.1"),
    "Push watch uses the inherited model",
  );
  check(
    modal().querySelector('header [data-task-state="waiting"]')?.textContent ===
      t("watch.active") &&
      [gmail.name, t("watch.event")].every((text) =>
        modal().querySelector("header").textContent.includes(text),
      ) &&
      [
        gmail.tracking.instruction,
        t("watch.repeat"),
        t("tracking.conditionOp.new_event"),
        t("tracking.access.bound"),
      ].every((text) => modal().innerText.includes(text)) &&
      [...modal().querySelectorAll("dl dd")].map((el) => el.textContent).join() === "0,0" &&
      !modal().querySelector("details").open,
    "Heading, event rules, authorization and zero usage are visible together",
  );
  yield "gmail-detail";
  modelButton().click();
  await wait(miniOption, "Open the model picker on a compact watch");
  yield "gmail-model-picker";
  const menuBounds = miniOption().closest('[role="listbox"]').getBoundingClientRect();
  const detailBounds = modal().getBoundingClientRect();
  check(
    (menuBounds.top < detailBounds.top || menuBounds.bottom > detailBounds.bottom) &&
      menuBounds.top >= 0 &&
      menuBounds.bottom <= innerHeight,
    "The model picker can extend past the task dialog while staying in the window",
  );
  escape(miniOption());
  await wait(
    () => !miniOption() && modelButton() && document.activeElement === modelButton(),
    "Escape returns focus to the model picker",
  );
  press(modal(), t("watch.edit"));
  await wait(() => modal()?.querySelector("input"), "Edit event watch");
  check(!modal().querySelector('input[type="number"]'), "No polling interval on a push source");
  press(modal(), i18n.t("common.cancel"));
  await wait(() => modal()?.textContent.includes(gmail.name), "Cancel edit");
  pressEscape(modal());
  await wait(() => !modal(), "Close push watch");
  await open(ordinary);
  check(
    [
      ordinary.tracking.instruction,
      t("tracking.usage"),
      t("tracking.access.bound"),
      t("tracking.conditionOp.contains"),
      t("tracking.field.dailyDigest"),
      "17:30",
    ].every((label) => modal().textContent.includes(label)),
    "Detail exposes original request, source access, trigger and usage",
  );
  check(
    !/tokens?|91,?735/iu.test(modal().textContent),
    "Check activity never displays cumulative token consumption",
  );
  const timingTerm = (key) =>
    [...modal().querySelectorAll("dt")].find(
      (term) => term.textContent === t("tracking.timing." + key),
    );
  const usageValue = (key) => timingTerm(key)?.nextElementSibling?.textContent;
  check(
    /^375\s*(ms|毫秒)$/.test(usageValue("onlineMs")) &&
      usageValue("recoveryMs") === t("tracking.notRecorded") &&
      usageValue("userWaitMs") === "2h 15m",
    "Detail shows short, unavailable and long usage times",
  );
  const checkResults = () => {
    const labels =
      i18n.language === "en"
        ? ["Checked", "Check failed", "Check canceled", "Check interrupted"]
        : ["已检查", "检查失败", "已取消检查", "检查中断"];
    const timeline = modal().querySelector("details");
    const entries = [...timeline.querySelectorAll("li")];
    return (
      timeline.open &&
      entries.some((_, index) =>
        labels.every(
          (label, offset) =>
            entries[index + offset]?.querySelector("strong")?.textContent === label,
        ),
      )
    );
  };
  modal().querySelector("details summary").click();
  check(
    checkResults(),
    "The active timeline distinguishes successful, failed, canceled and interrupted checks",
  );
  timingTerm("onlineMs")
    .closest("section")
    .scrollIntoView({ block: "nearest", behavior: "instant" });
  yield "tracking-detail";
  await change(ordinary, t("pause"));
  await open(ordinary);
  check(
    modal().querySelector('header [data-task-state="paused"]')?.textContent === t("state.paused"),
    "Paused watch is marked in the task heading",
  );
  yield "tracking-paused-detail";
  press(modal(), t("resume"));
  await wait(
    () => !modal() && row(ordinary)?.textContent.includes(t("watch.active")),
    "Watch resumed",
  );
  Object.assign(ordinary, {
    state: "needs_attention",
    reason: "WATCH_REVIEW_UNCERTAIN",
    revision: ordinary.revision + 1,
  });
  ordinary.tracking.group = "attention";
  refresh();
  await wait(
    () => row(ordinary)?.textContent.includes(t("reviewUncertain")),
    "The previous analysis is not safe to repeat",
  );
  await open(ordinary);
  check(
    !modal().textContent.includes(i18n.t("common.retry")) ||
      ![...modal().querySelectorAll("button")].some(
        (b) => b.textContent === i18n.t("common.retry"),
      ),
    "Unknown review has no retry command",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close unconfirmed analysis");
  Object.assign(ordinary, {
    reason: "WATCH_DELIVERY_UNAVAILABLE",
    retryEventId: "c".repeat(64),
    revision: ordinary.revision + 1,
  });
  ordinary.tracking.actions.push("watch_retry");
  refresh();
  await wait(
    () => row(ordinary)?.textContent.includes(t("deliveryUnavailable")),
    "A confirmed failure can be retried separately",
  );
  await open(ordinary);
  yield "tracking-retry";
  press(modal(), i18n.t("common.retry"));
  await wait(
    () => !modal() && row(ordinary)?.textContent.includes(t("watch.active")),
    "Requeued a single eligible event",
  );
  await open(ordinary);
  press(modal(), t("watch.edit"));
  await wait(() => modal()?.querySelector('input[type="number"]'), "Edit polling watch");
  fill(modal().querySelector("input"), "新品上架");
  fill(modal().querySelector('input[type="number"]'), "15");
  await settle();
  yield "ordinary-edit";
  press(modal(), i18n.t("common.save"));
  await wait(() => !modal() && ordinary.intervalMs === 900000, "Saved watch");
  await open(ordinary);
  press(modal(), t("watch.end"));
  await wait(() => document.querySelector('[role="alertdialog"]'), "Confirm watch end");
  press(document.querySelector('[role="alertdialog"]'), t("watch.end"));
  await wait(() => !modal() && !row(ordinary) && row(gmail), "Ended watch removed");
  const fallbackOffer = {
    ...ordinary,
    id: "watch-" + "b".repeat(64),
    name: "日元商品价格提醒",
    state: "waiting",
    sourceKind: "product_offer",
    tracking: {
      group: "active",
      actions: ["watch_edit"],
      condition: { op: "lt", value: 20000, unit: "JPY" },
    },
  };
  plan.push(fallbackOffer);
  refresh();
  await open(fallbackOffer);
  press(modal(), t("watch.edit"));
  await wait(() => priceField()?.value === "20000", "Ordinary price watch uses zero-decimal JPY");
  fill(priceField(), "21000.5");
  await wait(() => saveDisabled(), "Reject fractional yen");
  fill(priceField(), "21000");
  await wait(() => saveDisabled() === false, "Accept a whole JPY price");
  press(modal(), i18n.t("common.save"));
  await wait(
    () => !modal() && fallbackOffer.tracking.condition.value === 21000,
    "Saved the ordinary price target",
  );
  plan.pop();
  refresh();
  const changeView = (value) =>
    panel()
      .querySelector('[data-follow-up-view="' + value + '"]')
      .click();
  changeView("history");
  await wait(
    () => rows().length === 2 && row(ordinary) && row(archived),
    "History includes authorized past records from both pages",
  );
  check(
    rows()[0] === row(ordinary) && listReads.at(-1).view === "history" && !!listReads.at(-1).cursor,
    "History pagination and most recent first",
  );
  const historySearch = panel().querySelector('input[placeholder="' + t("filter") + '"]');
  fill(historySearch, archived.name);
  await wait(() => rows().length === 1 && row(archived), "Search across paginated history");
  fill(historySearch, "");
  await wait(() => rows().length === 2, "Clear history search");
  yield "tracking-history";
  await open(ordinary);
  check(
    modal().querySelector("details")?.open &&
      [
        t("tracking.event.ended"),
        t("tracking.field.intervalMs"),
        t("tracking.access.closed"),
      ].every((label) => modal().textContent.includes(label)) &&
      modal().querySelectorAll("footer button").length === 1 &&
      checkResults() &&
      modal().textContent.includes(ordinary.tracking.instruction),
    "History preserves the original request and distinguishes each check result after ending the task",
  );
  modal()
    .querySelector("details li:last-child")
    .scrollIntoView({ block: "nearest", behavior: "instant" });
  yield "tracking-history-detail";
  pressEscape(modal());
  await wait(() => !modal(), "Return to history");
  changeView("all");
  await wait(
    () =>
      rows().length === 4 &&
      groups() === "attention,active,paused" &&
      row(second) &&
      row(first) &&
      row(gmail) &&
      row(pausedOffer),
    "Return from history to all current tasks",
  );
  const activity = {
    ...ordinary,
    id: "watch-" + "6".repeat(64),
    name: "仓库提交核对",
    sourceKind: "github_activity",
    state: "waiting",
    reason: null,
    deadlineAt: now + 3_600_000,
    nextCheckAt: now + 3_600_000,
    intervalMs: null,
    stopAfterDelivery: true,
    lastVerifiedAt: null,
    tracking: {
      group: "active",
      actions: ["watch_pause", "watch_edit", "watch_cancel"],
      condition: {
        op: "no_commits",
        value: "example/desktop · release/v1",
        fromAt: now - 86400_000,
      },
    },
  };
  const activityTime = (value, full = false) =>
    new Date(value).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...(full && { year: "numeric", weekday: "short", timeZoneName: "short" }),
    });
  plan.push(activity);
  refresh();
  await wait(
    () => row(activity)?.textContent.includes(t("githubActivity.waiting")),
    "One-time GitHub verification appeared",
  );
  check(
    [
      t("watch.source.github_activity"),
      i18n.t("chat.followUp.githubActivity.at", { time: activityTime(activity.deadlineAt) }),
    ].every((value) => row(activity).textContent.includes(value)) &&
      !row(activity).textContent.includes(
        i18n.t("chat.followUp.githubActivity.next", { time: activityTime(activity.nextCheckAt) }),
      ),
    "The first verification is scheduled at the deadline",
  );
  await open(activity);
  check(
    [
      t("githubActivity.nextCheck"),
      t("githubActivity.branch"),
      t("githubActivity.range"),
      t("githubActivity.no_commits"),
      activity.tracking.condition.value,
      activityTime(activity.tracking.condition.fromAt, true),
      activityTime(activity.deadlineAt, true),
      activityTime(activity.nextCheckAt, true),
      t("githubActivity.once"),
    ].every((value) => modal().textContent.includes(value)) &&
      !modal().textContent.includes(t("watch.event")) &&
      !modal().textContent.includes(t("watch.frequency")),
    "Commit scope, dates and evidence limits are visible",
  );
  const recheckButton = () =>
    [...modal().querySelectorAll("footer button")].find(
      (button) => button.textContent === t("githubActivity.recheck"),
    );
  check(!recheckButton(), "Recheck appears only when the service offers the action");
  yield "github-activity-detail";
  await change(activity, t("pause"));
  await open(activity);
  press(modal(), t("resume"));
  await wait(
    () =>
      !modal() &&
      activity.state === "waiting" &&
      row(activity)?.textContent.includes(t("githubActivity.waiting")),
    "Resume the scheduled GitHub check",
  );
  await open(activity);
  press(modal(), t("watch.edit"));
  await wait(
    () => modal()?.querySelector("input")?.value === activity.name,
    "Rename the GitHub check",
  );
  check(
    !modal().querySelector('input[type="number"]'),
    "No frequency field for a one-time GitHub check",
  );
  fill(modal().querySelector("input"), "仓库发布核对");
  await wait(() => saveDisabled() === false, "GitHub name is ready to save");
  press(modal(), i18n.t("common.save"));
  await wait(() => !modal() && activity.name === "仓库发布核对", "Saved the GitHub check name");
  Object.assign(activity, {
    state: "needs_attention",
    reason: "WATCH_EVIDENCE_INCOMPLETE",
    revision: activity.revision + 1,
    deadlineAt: now - 3_600_000,
    nextCheckAt: null,
    tracking: {
      group: "attention",
      actions: ["watch_edit", "watch_cancel", "watch_recheck"],
      condition: { ...activity.tracking.condition, op: "no_releases", value: "example/desktop" },
    },
  });
  refresh();
  await wait(
    () => row(activity)?.textContent.includes(t("githubActivity.incomplete")),
    "Incomplete coverage remains unverified",
  );
  await open(activity);
  check(
    [
      t("githubActivity.incomplete"),
      t("githubActivity.repository"),
      t("githubActivity.no_releases"),
      "example/desktop",
    ].every((value) => modal().textContent.includes(value)) &&
      !modal().textContent.includes("release/v1"),
    "Public release scope and incomplete evidence",
  );
  check(
    recheckButton() && modal().textContent.includes(t("githubActivity.recheckWindow")),
    "The service can offer rechecking the original window",
  );
  yield "github-activity-unverified";
  const originalWindow = [activity.tracking.condition.fromAt, activity.deadlineAt];
  press(modal(), t("githubActivity.recheck"));
  await wait(
    () =>
      !modal() &&
      activity.state === "waiting" &&
      row(activity)?.textContent.includes(t("githubActivity.rechecking")),
    "A successful recheck returns to waiting and shows verification in progress",
  );
  check(
    [
      t("githubActivity.recheckWindow"),
      i18n.t("chat.followUp.githubActivity.next", { time: activityTime(activity.nextCheckAt) }),
    ].every((value) => row(activity).textContent.includes(value)) &&
      activity.tracking.condition.fromAt === originalWindow[0] &&
      activity.deadlineAt === originalWindow[1],
    "Recheck updates only the next attempt time",
  );
  await open(activity);
  check(!recheckButton(), "Do not offer a duplicate recheck while waiting");
  check(
    modal().textContent.split(t("githubActivity.recheckWindow")).length === 2 &&
      [activityTime(originalWindow[1], true), activityTime(activity.nextCheckAt, true)].every(
        (value) => modal().textContent.includes(value),
      ),
    "Show the original interval and next verification without duplicating the explanation",
  );
  yield "github-activity-rechecking";
  pressEscape(modal());
  await wait(() => !modal(), "Close the rechecking GitHub task");
  Object.assign(activity, {
    reason: "WATCH_RATE_LIMITED",
    revision: activity.revision + 1,
    nextCheckAt: now + 900_000,
  });
  refresh();
  await wait(
    () => row(activity)?.textContent.includes(t("githubActivity.retrying")),
    "Show delayed verification",
  );
  await open(activity);
  check(
    [
      t("githubActivity.rateLimited"),
      activityTime(activity.nextCheckAt, true),
      activityTime(originalWindow[1], true),
    ].every((value) => modal().textContent.includes(value)) && !recheckButton(),
    "Show the backoff and keep one automatic retry",
  );
  yield "github-activity-limit";
  pressEscape(modal());
  await wait(() => !modal(), "Close the deferred GitHub check");
  Object.assign(activity, {
    state: "completed",
    reason: "activity_found",
    revision: activity.revision + 1,
    nextCheckAt: null,
    tracking: { ...activity.tracking, group: "history", actions: [] },
  });
  changeView("history");
  await wait(
    () => row(activity)?.textContent.includes(t("githubActivity.found")),
    "History explains why a reminder was unnecessary",
  );
  await open(activity);
  check(
    modal().textContent.includes(t("githubActivity.found")) &&
      modal().querySelectorAll("footer button").length === 1,
    "Verified activity is shown without task controls",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close the completed GitHub check");
  check(
    activityCommands.map((command) => command.action).join() ===
      "watch_pause,watch_resume,watch_edit,watch_recheck",
    "Only the selected GitHub check was paused, resumed, edited and rechecked",
  );
  plan.pop();
  changeView("all");
  await wait(() => row(gmail), "Restore current tasks after GitHub verification");
  const reportTestLanguage = i18n.language;
  if (immersive) await i18n.changeLanguage(reportTestLanguage === "en" ? "zh-CN" : "en");
  const reportLog = "logs/report-generator.log";
  const reportZone = "Asia/Shanghai";
  const reportDayMs = 86400_000;
  const shanghaiNine = 3_600_000;
  const latestReportDeadline =
    Math.floor((now - shanghaiNine) / reportDayMs) * reportDayMs + shanghaiNine;
  const nextReportDeadline = latestReportDeadline + reportDayMs;
  const reportTime = (value) =>
    new Date(value).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      year: "numeric",
      weekday: "short",
      timeZoneName: "short",
      timeZone: reportZone,
      hourCycle: "h23",
    });
  const daily = {
    ...ordinary,
    id: "watch-" + "c".repeat(64),
    name: immersive ? "Daily report verification" : "每日九点核对日报",
    sourceKind: "directory",
    state: "waiting",
    reason: "file_present",
    deadlineAt: nextReportDeadline,
    nextCheckAt: Math.min(now + 60_000, nextReportDeadline),
    intervalMs: 60_000,
    lastVerifiedAt: now,
    tracking: {
      group: "active",
      actions: ["watch_pause", "watch_cancel"],
      condition: {
        op: "missing_daily",
        value: "日报-{date}.md",
        localTime: "09:00",
        timeZone: reportZone,
        fromAt: latestReportDeadline,
        confirmation: 1,
      },
      diagnosticLog: { path: reportLog },
    },
  };
  plan.push(daily);
  refresh();
  await wait(
    () => row(daily)?.textContent.includes(t("dailyReport.found")),
    "Recurring report continues quietly in the list",
  );
  check(
    !row(daily).textContent.includes(t("watch.source.directory")) &&
      !panel().textContent.includes(reportLog),
    "The list distinguishes report verification from folder changes and excludes the diagnostic log path",
  );
  await open(daily);
  check(
    [
      "09:00",
      reportZone,
      daily.tracking.condition.value,
      t("dailyReport.datedFileHint"),
      t("dailyReport.found"),
      t("dailyReport.start"),
      reportTime(latestReportDeadline),
      t("dailyReport.deadline"),
      reportTime(daily.deadlineAt),
      t("dailyReport.nextCheck"),
      reportTime(daily.nextCheckAt),
      reportLog,
      t("tracking.diagnosticLogHint"),
    ].every((value) => modal().textContent.includes(value)) &&
      !modal().textContent.includes(t("watch.source.directory")),
    "A report found by the deadline continues quietly",
  );
  yield "tracking-daily-report-found";
  pressEscape(modal());
  await wait(() => !modal(), "Close the recurring report detail");
  Object.assign(daily, {
    state: "needs_attention",
    reason: "coverage_gap",
    deadlineAt: latestReportDeadline,
    nextCheckAt: null,
    revision: daily.revision + 1,
  });
  Object.assign(daily.tracking, { group: "attention", actions: ["watch_cancel"] });
  Object.assign(daily.tracking.condition, {
    value: "日报.md",
    fromAt: latestReportDeadline - reportDayMs,
  });
  refresh();
  await wait(
    () => row(daily)?.textContent.includes(t("dailyReport.insufficient")),
    "Insufficient evidence is visible in the list",
  );
  await open(daily);
  check(
    [t("dailyReport.insufficient"), "日报.md", t("dailyReport.fixedFileHint")].every((value) =>
      modal().textContent.includes(value),
    ) &&
      ![...modal().querySelectorAll("footer button")].some((button) =>
        [t("dailyReport.resume"), t("resume")].includes(button.textContent.trim()),
      ),
    "Evidence gaps and fixed-file scope are visible without a resume action",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close detail with resume unavailable");
  daily.tracking.actions.push("watch_resume");
  daily.revision++;
  refresh();
  await open(daily);
  await wait(
    () => modal()?.textContent.includes(t("dailyReport.resumeHint")),
    "Resume explains the next deadline",
  );
  yield "tracking-daily-report-coverage-gap";
  press(modal(), t("dailyReport.resume"));
  await wait(
    () => !modal() && daily.state === "waiting" && dailyCommands.length === 1,
    "The recurring report task resumed",
  );
  await open(daily);
  check(
    [t("dailyReport.waiting"), reportTime(nextReportDeadline)].every((value) =>
      modal().textContent.includes(value),
    ) && !modal().textContent.includes(t("dailyReport.insufficient")),
    "Resumed task shows the new deadline",
  );
  yield "tracking-daily-report-resumed";
  pressEscape(modal());
  await wait(() => !modal(), "Close the resumed recurring report detail");
  plan.pop();
  const heartbeatLog = "logs/worker.log";
  const heartbeat = {
    ...daily,
    id: "watch-" + "d".repeat(64),
    name: i18n.language === "en" ? "Worker heartbeat" : "后台进程心跳",
    sourceKind: "heartbeat_file",
    deadlineAt: null,
    intervalMs: 60_000,
    tracking: {
      group: "active",
      actions: ["watch_pause", "watch_cancel"],
      access: "bound",
      condition: { op: "stale_for", durationMs: 300_000, confirmation: 1 },
      diagnosticLog: { path: heartbeatLog },
      timeline: [{ at: now, kind: "updated", summary: "diagnosticLog" }],
    },
  };
  plan.push(heartbeat);
  refresh();
  await wait(() => row(heartbeat), "Heartbeat task appeared");
  check(
    !panel().textContent.includes(heartbeatLog),
    "The heartbeat diagnostic path stays out of the list",
  );
  await open(heartbeat);
  const heartbeatDuration = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: "minute",
    unitDisplay: "short",
  }).format(5);
  check(
    [
      t("tracking.field.diagnosticLog"),
      heartbeatLog,
      t("tracking.diagnosticLogHint"),
      t("tracking.heartbeatThreshold"),
      i18n.t("chat.followUp.tracking.heartbeatStaleFor", { duration: heartbeatDuration }),
      t("watch.frequency"),
      i18n.t("chat.followUp.watch.every", { minutes: 1 }),
    ].every((value) => modal().textContent.includes(value)),
    "Heartbeat details explain the authorized diagnostic log scope",
  );
  yield "tracking-diagnostic-log";
  modal().querySelector("details summary").click();
  await wait(() => modal().querySelector("details")?.open, "Heartbeat update history expanded");
  check(
    modal().querySelector("details li").textContent.includes(t("tracking.field.diagnosticLog")),
    "Diagnostic log changes use a translated label in history",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close heartbeat details");
  plan.pop();
  if (immersive) await i18n.changeLanguage(reportTestLanguage);
  plan.splice(-4);
  refresh();
  await wait(() => rows().length === 2 && !row(gmail) && row(first), "Back to original list");
  const many = Array.from({ length: 23 }, (_, index) =>
    make(
      sessions[0],
      index === 22 ? "确认交付明细".repeat(12) : "联合项目 " + (index + 1),
      "paused",
      index + 4,
    ),
  );
  plan.push(...many);
  refresh();
  await wait(() => rows().length === 25 && panel().querySelector("input"), "Search large lists");
  const last = many.at(-1);
  row(last).scrollIntoView({ block: "end" });
  await settle();
  const previousScroll = panel().scrollTop;
  check(
    previousScroll > 100 && panel().scrollWidth <= panel().clientWidth + 1,
    "Long content fits",
  );
  await open(last);
  pressEscape(modal());
  await wait(() => !modal() && document.activeElement === row(last), "Long-list focus");
  check(Math.abs(panel().scrollTop - previousScroll) < 1, "Detail preserves scroll");
  const arrow = (code) =>
    tabs()
      .querySelector('[aria-selected="true"]')
      .dispatchEvent(new KeyboardEvent("keydown", { key: code, bubbles: true, cancelable: true }));
  arrow("ArrowLeft");
  await wait(() => !panel() && document.activeElement?.value === "cron", "Keyboard selects Cron");
  check(
    cronRowsUnchanged(),
    "Switching tabs preserves the order, schedule and status of Cron rows",
  );
  arrow("ArrowRight");
  await wait(
    () => panel() && document.activeElement?.value === "follow-ups",
    "Keyboard returns to follow-ups",
  );
  check(Math.abs(panel().scrollTop - previousScroll) < 1, "Tabs retain independent scroll");
  plan.splice(3);
  refresh();
  await wait(() => rows().length === 2, "Removed summaries");
  second.progress = draftProgress;
  second.reason = "SEND_UNCERTAIN";
  second.revision++;
  refresh();
  await wait(() => row(second)?.textContent.includes(t("uncertain")), "Unknown delivery");
  await open(second);
  check(
    !modal().textContent.includes(i18n.t("common.retry")) &&
      !modal().textContent.includes(t("cancel")) &&
      !modal().textContent.includes(t("progress")),
    "No duplicate action or progress on unknown delivery",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close read-only status");
  second.reason = null;
  second.revision++;
  refresh();
  await wait(() => !row(second)?.textContent.includes(t("uncertain")), "Resolved status");
  const progressFold = () => modal()?.querySelector("details");
  const checkFold = () => {
    const body = progressFold()?.parentElement;
    check(
      body && body.scrollHeight <= body.clientHeight + 1,
      "Collapsed progress fits with the visible draft",
    );
    check(
      progressFold() &&
        !progressFold().open &&
        progressFold().querySelector("summary").textContent === t("progress") &&
        !modal().textContent.includes(t("defer")) &&
        !modal().textContent.includes(t("checkNow")),
      "Progress is collapsed without check scheduling",
    );
  };
  const waitingProgress = {
    checks: 6,
    analyses: 0,
    drafts: 0,
    notices: 0,
    lastNoticeAt: null,
    modelCallsToday: 0,
    modelLimit: 30,
  };
  first.progress = waitingProgress;
  await open(first);
  await change(first, t("pause"));
  await open(first);
  checkFold();
  await change(first, t("resume"));
  await open(second);
  checkFold();
  await change(second, i18n.t("common.retry"));
  await open(second);
  press(modal(), t("reschedule"));
  await wait(() => modal()?.querySelector("input"), "Reschedule input");
  const revised = new Date(deadline);
  revised.setDate(deadline.getDate() + 3);
  const newTime =
    [
      revised.getFullYear(),
      String(revised.getMonth() + 1).padStart(2, "0"),
      String(revised.getDate()).padStart(2, "0"),
    ].join("-") + "T14:35";
  fill(modal().querySelector("input"), newTime);
  await settle();
  await change(second, i18n.t("common.save"));
  check(second.deadlineAt === Date.parse(newTime), "Correct local conversion");

  const originalDeadline = first.deadlineAt;
  first.lastVerifiedAt = now - 120000;
  first.nextCheckAt = now + 180000;
  first.revision++;
  refresh();
  await open(first);
  const mailText = () => modal()?.textContent ?? "";
  await wait(() => mailText().includes(t("progress")), "Waiting mail has progress");
  check(
    mailText().includes(t("nextCheck")) &&
      mailText().includes(t("defer")) &&
      mailText().includes(t("reschedule")) &&
      !mailText().includes(t("checkNow")) &&
      !mailText().includes(t("lastNotice")) &&
      mailText().includes("0 / 30") &&
      mailText().includes("UTC") &&
      [...modal().querySelectorAll("dl dd")].map((el) => el.textContent).join() === "6,0,0,0",
    "Scoped progress, calls, and no invented delivery",
  );
  yield "mail-progress";
  press(modal(), t("defer"));
  await wait(
    () => mailText().includes(t("checkHint")) && modal()?.querySelector("input"),
    "Defer explained separately from deadline",
  );
  const localMinute = (ms) =>
    new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const saveCheck = () =>
    [...modal().querySelectorAll("footer button")].find((b) => b.textContent === t("saveCheck"));
  for (const invalid of [now - 60_000, originalDeadline, originalDeadline + 60_000]) {
    fill(modal().querySelector("input"), localMinute(invalid));
    await wait(
      () => saveCheck()?.disabled && mailText().includes(t("checkRange")),
      "Reject invalid check time",
    );
  }
  const checkTime = localMinute(now + 2 * 3600_000);
  fill(modal().querySelector("input"), checkTime);
  await wait(() => saveCheck() && !saveCheck().disabled, "Valid earlier time");
  yield "mail-defer";
  await change(first, t("saveCheck"));
  const deferredTime = new Date(first.nextCheckAt).toLocaleString(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  check(
    first.deadlineAt === originalDeadline &&
      first.nextCheckAt === Date.parse(checkTime) &&
      first.reason === "deferred" &&
      row(first).textContent.includes(
        i18n.t("chat.followUp.deferredUntil", { time: deferredTime }),
      ),
    "Defer only changes next check",
  );
  await open(first);
  check(
    mailText().includes(t("checkNow")) &&
      mailText().includes(t("moveCheck")) &&
      mailText().includes(t("deferred")),
    "Deferred controls",
  );
  yield "mail-deferred";
  await change(first, t("checkNow"));
  check(
    first.reason === null && first.deadlineAt === originalDeadline,
    "Check now restores normal checks without editing the deadline",
  );
  first.progress = { ...first.progress, checks: 7, notices: 1, lastNoticeAt: now - 60000 };
  first.reason = "WATCH_TIMEOUT";
  first.revision++;
  refresh();
  await open(first);
  await wait(
    () => mailText().includes(t("lastNotice")),
    "Acknowledged notice remains visible during recovery",
  );
  check(
    !mailText().includes(t("defer")) && !mailText().includes(t("checkNow")),
    "Retry and defer cannot compete",
  );
  first.reason = "FOLLOW_UP_DISABLED";
  first.revision++;
  refresh();
  await wait(() => mailText().includes(t("disabled")), "Disabled mail remains readable");
  check(
    !mailText().includes(t("defer")) && !mailText().includes(t("checkNow")),
    "No scheduling for a disabled service",
  );
  pressEscape(modal());
  await wait(() => !modal(), "Close progress");
  first.reason = null;
  first.nextCheckAt = now + 180000;
  first.revision++;
  refresh();
  await wait(
    () =>
      !row(first)?.textContent.includes(t("disabled")) &&
      panel()?.textContent.includes(i18n.t("common.refresh")),
    "Mail scheduling restored",
  );
  mode = "failed";
  refresh();
  await wait(
    () => panel().querySelector('[role="alert"]') && rows().length === 2,
    "Refresh failure retains scoped summaries",
  );
  check(!panel().textContent.includes("private fixture"), "No private errors");
  yield "error";
  mode = "empty";
  press(panel(), i18n.t("common.retry"));
  await wait(() => panel().textContent.includes(t("empty")) && !rows().length, "Empty state");
  yield "empty";
  mode = "unsupported";
  refresh();
  await wait(
    () => panel().textContent.includes(t("unsupported")) && !panel().querySelector("button"),
    "Old service",
  );
  press(tabs(), i18n.t("chat.agentPanelCron"));
  await wait(() => !panel(), "Return to Cron");
  mode = "";
  await show();
  await wait(() => rows().length === 2, "Reopen list");
  denied = true;
  row(first).click();
  await wait(
    () => !modal() && !rows().length && panel().textContent.includes(t("unavailable")),
    "Access revoked on detail",
  );
  denied = false;
  press(panel(), i18n.t("common.retry"));
  await wait(() => rows().length === 2, "Renewed permission");
  // The draft scenario starts after a verified cutoff, unlike the preceding future reschedule.
  second.deadlineAt = now - 3_660_000;
  second.state = "awaiting_user";
  second.ifNoReply = "draft";
  second.revision++;
  second.progress = { ...draftProgress, lastNoticeAt: now - 3540000 };
  second.draft = {
    from: "me@example.test",
    recipient: "team@example.test",
    subject: "Re: 打样确认",
    body: "你好，想确认一下上次发去的打样方案是否合适。谢谢！",
    version: 1,
    digest: "1".repeat(64),
  };
  refresh();
  await wait(() => row(second)?.textContent.includes(t("state.awaiting_user")), "Draft ready");
  await open(second);
  check(
    !modal().textContent.includes("确认发送") && !panel().textContent.includes(second.draft.body),
    "Local draft only",
  );
  checkFold();
  progressFold().querySelector("summary").click();
  await wait(
    () => progressFold()?.open && progressFold().innerText.includes(t("lastNotice")),
    "Reveal draft and notification receipts",
  );
  check(
    [...progressFold().querySelectorAll("dd")].map((el) => el.textContent).join() === "7,0,1,1" &&
      progressFold().innerText.includes("1 / 30") &&
      modal().querySelector("textarea").value === second.draft.body,
    "Non-zero progress and UTC budget leave the draft unchanged",
  );
  yield "mail-draft-progress";
  second.reason = "FOLLOW_UP_DISABLED";
  second.revision++;
  refresh();
  await wait(
    () =>
      modal()?.querySelector("textarea")?.readOnly && modal()?.textContent.includes(t("disabled")),
    "Read-only rollback",
  );
  check(
    modal().textContent.includes(t("copy")) && !modal().textContent.includes(t("saveDraft")),
    "Can export without editing while disabled",
  );
  second.reason = null;
  second.revision++;
  refresh();
  await wait(
    () => modal()?.querySelector("textarea")?.readOnly === false,
    "Editing restored after rollout resumed",
  );
  fill(
    modal().querySelector("textarea"),
    "你好，想确认一下上次发去的打样方案是否合适。方便的话，请在周二前回复，谢谢！",
  );
  await wait(() => modal().textContent.includes(t("saveDraft")), "Dirty draft");
  const unsaved = modal().querySelector("textarea").value;
  pressEscape(modal());
  await wait(
    () => document.querySelector('[role="alertdialog"]')?.textContent.includes(t("discardEdits")),
    "Protect unsaved edits",
  );
  press(document.querySelector('[role="alertdialog"]'), i18n.t("common.cancel"));
  await wait(
    () =>
      !document.querySelector('[role="alertdialog"]') &&
      modal()?.querySelector("textarea")?.value === unsaved,
    "Keep unsaved changes",
  );
  const beforePoll = window.requests.filter((path) =>
    path.includes("/__api/follow-ups/detail"),
  ).length;
  second.revision++;
  window.dispatchEvent(new Event("focus"));
  await wait(
    () =>
      window.requests.filter((path) => path.includes("/__api/follow-ups/detail")).length >
        beforePoll && modal()?.querySelector("textarea")?.value === unsaved,
    "Preserve edits across routine checks of the same draft",
  );
  press(modal(), t("saveDraft"));
  await wait(
    () =>
      second.draft.version === 2 &&
      modal()?.querySelector("textarea")?.value === second.draft.body &&
      modal()?.textContent.includes(t("copy")),
    "Reopen authorized revision",
  );
  yield "draft";
  press(modal(), t("copy"));
  await wait(
    () => copied === second.draft.body && modal()?.querySelector("textarea")?.disabled === false,
    "Copy verified revision",
  );
  mode = "denied";
  window.dispatchEvent(new Event("focus"));
  await wait(
    () => !modal() && !rows().length && !document.body.textContent.includes(second.draft.body),
    "Revocation drops draft",
  );
  mode = "";
  press(panel(), i18n.t("common.retry"));
  await open(second);
  press(modal(), t("discard"));
  await wait(() => document.querySelector('[role="alertdialog"]'), "Confirm discard");
  press(document.querySelector('[role="alertdialog"]'), t("discard"));
  await wait(() => !modal() && !row(second) && rows().length === 1, "Canceled removed");
  mode = "late";
  refresh();
  await wait(() => release, "Delayed response");
  mode = "";
  await switchAgent(beta);
  await showCron();
  await wait(
    () => document.body.innerText.includes(i18n.t("chat.panelCronEmpty")),
    "No Cron needed",
  );
  await show();
  await wait(() => row(other), "Other agent");
  release();
  await settle();
  check(rows().length === 1 && row(other) && !row(first), "Late response cannot cross agents");
  await wait(
    () => !document.querySelector('[role="dialog"][aria-modal="false"][data-type="success"]'),
    "Transient hints dismissed",
  );
  yield "agent";
  pressEscape(document);
  await wait(() => !tabs(), "Close panel");
  await switchAgent(alpha);
  window.failCron = true;
  await showCron();
  await wait(
    () => document.body.innerText.includes(i18n.t("chat.panelCronUnavailable")),
    "Independent Cron failure",
  );
  await show();
  await open(first);
  denied = true;
  press(modal(), t("return"));
  await wait(
    () => !modal() && !rows().length && panel()?.textContent.includes(t("unavailable")),
    "Revalidate before navigating",
  );
  check(location.href === url, "Revoked access cannot navigate");
  denied = false;
  press(panel(), i18n.t("common.retry"));
  await wait(() => row(first), "Restored original session");
  const web = {
    ...summaryOf(offer),
    kind: "watch",
    sourceKind: "public_html",
    id: "watch-" + "1".repeat(64),
    tracking: { group: "active", actions: ["continue_analysis"] },
  };
  offer.tracking = { group: "active", actions: ["adjust_target", "watch_edit"] };
  pr.tracking = { group: "active", actions: [] };
  const originalLogState = { state: log.state, reason: log.reason, tracking: log.tracking };
  Object.assign(log, {
    state: "waiting",
    reason: null,
    tracking: { group: "active", actions: ["continue_processing", "view_file"] },
  });
  const observationStart = window.requests.length;
  const history = offer.offer.history;
  const amounts = [
    62900, 60500, 60500, 59700, 58500, 60500, 61000, 60900, 59900, 58800, 56900, 58300, 59300,
    59500, 58700, 59300, 61000, 58990,
  ];
  history.points = amounts.map((amount, i) => ({
    amount,
    observedAt: Math.round(
      history.firstAt + ((history.lastAt - history.firstAt) * i) / (amounts.length - 1),
    ),
  }));
  observations.push(offer, pr, log, web);
  const mailSource = {
    label: "Gmail · 查看原信",
    href: "https://mail.google.com/mail/u/0/#all/987",
  };
  window.watchSamples = [
    [
      "mail_attention",
      "确认供应商账号",
      "邮箱连接已经过期，重新授权之后我就能继续跟进了。",
      { label: "" },
    ],
    ["mail_reminder", "跟进场地报价", "场地还没回复。再等下去，可能会耽误下周的拍摄。", mailSource],
    [
      "mail_reply",
      "周五下午的场地、器材与进场时间",
      "场地确认了，周五下午两点可以进场。",
      mailSource,
    ],
    ["mail_uncertain", "跟进样品确认", "还没有收到发送回执。", mailSource],
    ["mail_sent", "样品交付时间", "已经把确认信发出去了。", mailSource],
    [
      "product",
      "无线降噪耳机",
      "你关注的雾白色耳机已经补货，目前可以下单。",
      { label: "无线降噪耳机", detail: "当前 ¥899", href: "https://example.test/buds" },
    ],
    ["file", "设计交付目录", "交付目录里新增了三张引导页插图。", { label: "design/exports/" }],
    ["connector", "日程更新", "设计评审调整到明天下午三点。", { label: "Composio · Calendar" }],
    [
      "web",
      "文档更新",
      "开发文档有新版本。",
      { label: "example.test", href: "https://example.test/docs" },
    ],
    [
      "gmail",
      "项目邮箱",
      "收到了新的报价单。",
      { label: "Gmail", href: "https://mail.google.com/mail/u/0/#all/987" },
    ],
    [
      log.kind,
      log.name,
      "这次的构建失败与依赖版本有关。",
      { label: log.investigation.resource },
      log.id,
    ],
    [
      pr.kind,
      pr.name,
      "两项检查都通过了。对照登录规范后，发现登录失败时缺少重试入口。",
      {
        label: "GitHub · example/desktop #42 · 79f181b5c4",
        href: "https://github.com/example/desktop/pull/42",
      },
      pr.id,
    ],
    [
      offer.kind,
      offer.name,
      "刚核对了店铺报价，当前为 589.90 元，暂时还没降到 549 元。",
      {
        label: "便携咖啡机",
        detail: "当前 ¥589.90 · 目标 ≤ ¥549",
        href: "https://example.test/coffee",
      },
      offer.id,
    ],
  ].map(([cardKind, title, content, source, watchId], index) => ({
    id: "sample-" + index,
    role: "assistant",
    content,
    timestamp: now - (15 - index) * 60_000,
    shoggoth: {
      proactiveNotice: {
        kind: "condition_watch",
        cardKind,
        title,
        sources:
          cardKind === "github_pr"
            ? [source, { label: "docs/login.md", detail: "7afd60d80731" }]
            : [source],
        watchId: watchId || "watch-" + (100 + index).toString(16).padStart(64, "0"),
        id: "notice-" + (100 + index).toString(16).padStart(64, "0"),
      },
    },
  }));
  window.approvalNotice = {
    id: "assistant-approval",
    role: "assistant",
    timestamp: now - 60_000,
    content:
      "「确认样品交付时间」截至约定时间，尚未收到对方在原线程中的回复。我拟好了一封跟进邮件，你可以先修改，也可以直接确认发送。",
    shoggoth: {
      proactiveNotice: {
        kind: "condition_watch",
        cardKind: "mail_draft",
        id: approval.noticeId,
        watchId: "watch-" + "d".repeat(64),
        title: approval.name,
        sources: [
          { label: "Gmail · 查看原信", href: "https://mail.google.com/mail/u/0/#all/18aef202613" },
        ],
      },
    },
  };
  plan.push(approval);
  refresh();
  await open(approval);
  check(
    !modal().querySelector("textarea, [data-follow-up-confirm], details") &&
      !modal().textContent.includes(t("progress")) &&
      modal().textContent.includes(t("originalOnly")) &&
      modal().querySelectorAll("footer button").length === 1,
    "Approval unavailable from another chat",
  );
  yield "other-session";
  press(modal(), t("return"));
  await wait(
    () => !tabs() && !modal() && document.body.innerText.includes("我拟好了一封跟进邮件"),
    "Original conversation",
  );
  check(historyRequests.includes(sessions[2].key), "Correct private session");
  const card = () => document.querySelector("[data-follow-up-notice]");
  const send = () => (modal() || card())?.querySelector("[data-follow-up-confirm]");
  const reconcile = () => card()?.querySelector("[data-follow-up-reconcile]");
  const center = async (el) => {
    el.scrollIntoView({ block: "center", behavior: "instant" });
    await settle();
  };
  await wait(card, "Inline card in original session");
  await wait(send, "Draft automatically appears below the message");
  check(
    !modal() &&
      !ipc.length &&
      document.querySelectorAll("[data-follow-up-notice]").length === 1 &&
      card().querySelector("[data-draft-body]")?.textContent === approval.draft.body &&
      [approval.draft.from, approval.draft.recipient, approval.draft.subject].every((label) =>
        card().textContent.includes(label),
      ) &&
      !card().querySelector("textarea") &&
      send().textContent.trim() === t("card.send") &&
      !document.body.innerText.includes("查看待发送草稿"),
    "Exact preview and inline send without a review shortcut",
  );
  await settle();
  const rect = send().getBoundingClientRect();
  check(
    send().contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
    "A short draft's send button is visible on arrival without scrolling: " + JSON.stringify(rect),
  );
  yield "original";
  card().querySelector('button[aria-haspopup="menu"]').click();
  const menuItem = (label) =>
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent.trim() === label,
    );
  await wait(
    () => menuItem(t("discard")) && menuItem(t("copy")),
    "Only separate draft actions in overflow",
  );
  yield "draft-menu";
  menuItem(t("copy")).click();
  await wait(
    () => !menuItem(t("copy")) && copied === approval.draft.body && !ipc.length,
    "Menu copies only a freshly verified draft",
  );
  const activationCopy = i18n.t("chatErrors:runtime.FOLLOW_UP_CREATED_REPLY_INTERRUPTED");
  const activationNotice = [
    ...document.querySelectorAll(
      immersive ? "[data-immersive-message] span" : '[data-notice="followUpCreated"]',
    ),
  ].find((el) => el.textContent === activationCopy && el.getClientRects().length);
  check(
    activationNotice?.textContent.includes("跟进已创建") &&
      !activationNotice.parentElement.querySelector("button") &&
      !document.body.innerText.includes("尚无法确认完整执行结果"),
    "Committed activation has no retry action",
  );
  const viewport = activationNotice.closest("[data-chat-media-viewport]");
  viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -500, bubbles: true }));
  viewport.scrollTop = 0;
  await settle();
  await wait(() => {
    const bounds = activationNotice.getBoundingClientRect();
    return activationNotice.contains(
      document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
    );
  }, "The activation notice is visible in the current layout");
  yield "activation-interrupted";
  const sample = (kind) => viewport.querySelector('[data-watch-card="' + kind + '"]');
  const allKinds = window.watchSamples
    .map((m) => m.shoggoth.proactiveNotice.cardKind)
    .concat("mail_draft");
  check(new Set(allKinds).size === 14, "Every source card kind has its own example");
  for (const kind of allKinds) {
    const root = sample(kind);
    check(
      document.querySelectorAll('[data-watch-card="' + kind + '"]').length === 1,
      "One active card: " + kind,
    );
    const bubble = root?.closest("[data-watch-bubble]");
    check(
      bubble && bubble.textContent.length > root.textContent.length,
      "Source and message share one bubble: " + kind,
    );
    const css = getComputedStyle(bubble);
    check(
      css.paddingLeft === css.paddingBottom &&
        css.paddingRight === css.paddingBottom &&
        css.paddingBottom === (immersive ? "20px" : "24px"),
      "Even bubble insets: " + kind + " " + css.padding,
    );
    check(
      getComputedStyle(root).overflow === "visible" && root.scrollWidth <= root.clientWidth + 1,
      "No clipping wrapper or overflow: " + kind,
    );
    check(
      !root.querySelector("details") &&
        !/复制链接|继续分析|继续处理|调整目标/.test(root.textContent),
      "Only distinct actions: " + kind,
    );
  }
  check(
    !sample("connector").querySelector("a") &&
      sample("web").querySelector("a")?.href === "https://example.test/docs" &&
      sample("gmail").querySelector("a") &&
      !sample(log.kind).querySelector("a") &&
      sample("product").querySelector("a")?.target === "_blank" &&
      !sample("product").querySelector("button"),
    "Native links only for verified HTTPS sources",
  );
  press(sample(log.kind), t("card.copyPath"));
  await wait(() => copied === log.investigation.resource, "Copy only the relative path");
  press(sample("file"), t("card.copyPath"));
  await wait(() => copied === "design/exports/", "Copy the directory path");
  const composer = () =>
    document.querySelector(
      immersive
        ? "[data-chat-composer-dock] [data-chat-composer] textarea"
        : "[data-chat-composer] textarea",
    );
  await wait(composer, "Visible chat composer");
  const switchAction = (root, label) => press(root, t("card." + label));
  const originalKey = pr.sessionKey;
  const review = sample(pr.kind);
  await center(review);
  check(
    review.textContent.includes("docs/login.md") && review.querySelectorAll("a").length === 1,
    "Combined review includes a local document version and only the verified PR link",
  );
  await wait(
    () => review.querySelector('[role="alert"]'),
    "The report requires a current view action",
  );
  pr.tracking.actions = ["view_report"];
  pr.sessionKey = sessions[0].key;
  const retryStart = window.requests.length;
  press(review, i18n.t("common.retry"));
  await wait(
    () => window.requests.length > retryStart && review.querySelector('[role="alert"]'),
    "Decline another conversation's snapshot",
  );
  check(
    !review.textContent.includes(pr.investigation.version.slice(0, 12)),
    "No version disclosure across conversations",
  );
  pr.sessionKey = originalKey;
  press(review, i18n.t("common.retry"));
  await wait(() => review.querySelector("code"), "Reload the review in its own conversation");
  check(
    viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 80,
    "Loading a report while reading history does not jump to the latest message",
  );
  const clearToasts = () =>
    wait(
      () => !document.querySelector('[role="dialog"][aria-modal="false"][data-type]'),
      "Dismiss feedback",
    );
  await clearToasts();
  for (const [entry, value] of [
    [offer, "589.90"],
    [pr, pr.investigation.version.slice(0, 12)],
    [log, log.investigation.version.slice(0, 12)],
  ]) {
    const root = sample(entry.kind);
    await center(root);
    await wait(
      () => root.textContent.includes(value) && root.querySelector("[data-watch-prices], code"),
      "Auto-open scoped observation: " + entry.kind,
    );
    await center(root.closest("[data-watch-bubble]"));
    yield entry.kind;
  }
  const price = sample(offer.kind);
  const slider = price.querySelector('input[type="range"]');
  check(
    slider?.max === "17" && price.querySelectorAll("svg path[stroke-dasharray]").length === 2,
    "Real quotes and target line",
  );
  slider.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      clientX: slider.getBoundingClientRect().left,
    }),
  );
  await wait(
    () => price.querySelector("output")?.textContent.includes("629"),
    "Hover resolves the first actual observation",
  );
  await center(price);
  yield "price-hover";
  document.documentElement.dataset.theme = "dark";
  await settle();
  yield "price-dark";
  document.documentElement.dataset.theme = "light";
  for (const kind of ["mail_reply", "product", "file", "web"]) {
    await center(sample(kind).closest("[data-watch-bubble]"));
    yield "source-" + kind;
  }
  await center(sample(log.kind));
  const versionButton = sample(log.kind).querySelector("button[aria-label]");
  versionButton.click();
  await wait(() => copied === log.investigation.version, "Copy complete checked version");
  const fileResultCard = sample(log.kind);
  const previewFile = () => fileResultCard.querySelector("[data-watch-file-preview]");
  const openFilePreview = async () => {
    await wait(
      () =>
        [...fileResultCard.querySelectorAll("button")].some(
          (button) => button.textContent === t("card.viewFile"),
        ),
      "File preview is ready for an explicit request",
    );
    switchAction(fileResultCard, "viewFile");
  };
  const version = log.investigation.version;
  const previewReads = () =>
    window.requests
      .map((path) => new URL(path, location.origin).searchParams)
      .filter((query) => query.get("id") === log.id && query.has("readVersion"));
  check(!previewReads().length && !previewFile(), "Expanding analysis does not read file text");
  await wait(
    () => fileResultCard.textContent.includes(t("card.viewFile")),
    "Approved version can be previewed",
  );
  check(
    window.requests.slice(observationStart).some((path) => {
      const query = new URL(path, location.origin).searchParams;
      return (
        query.get("id") === log.id &&
        query.get("sessionKey") === sessions[2].key &&
        !query.has("readVersion")
      );
    }),
    "Only the original chat request authorizes the preview button",
  );
  check(
    !sample(pr.kind).textContent.includes(t("card.viewFile")),
    "Only workspace file notices can preview file text",
  );
  await openFilePreview();
  await wait(
    () => previewFile()?.textContent === fileText,
    "Preview displays the checked file version",
  );
  check(
    !previewFile().querySelector("*") &&
      !window.fixturePreviewExecuted &&
      previewReads().length === 1 &&
      previewReads()[0].get("readVersion") === version,
    "File markup and links render as plain text",
  );
  await center(fileResultCard);
  yield "workspace-file-preview";
  composer().focus();
  await wait(() => !previewFile(), "Leaving the preview discards file text");
  log.investigation.version = "1".repeat(version.length);
  await openFilePreview();
  await wait(
    () => fileResultCard.textContent.includes(t("card.filePreviewUnavailable")),
    "A stale checked version is refused",
  );
  check(
    !previewFile() && previewReads().at(-1).get("readVersion") === version,
    "Never read a newer file version implicitly",
  );
  log.investigation.version = version;
  composer().focus();
  await wait(
    () => !fileResultCard.textContent.includes(t("card.filePreviewUnavailable")),
    "Leaving clears the stale preview error",
  );
  const fileSession = log.sessionKey;
  log.sessionKey = sessions[0].key;
  await openFilePreview();
  await wait(
    () => fileResultCard.textContent.includes(t("card.filePreviewUnavailable")),
    "A moved task cannot expose another chat's file",
  );
  check(
    !previewFile() && previewReads().at(-1).get("sessionKey") === fileSession,
    "Preview stays in the original chat scope",
  );
  log.sessionKey = fileSession;
  delayPreview = true;
  await openFilePreview();
  await wait(() => releasePreview, "Preview request in flight");
  switchAction(fileResultCard, "closeFilePreview");
  releasePreview();
  await settle();
  check(!previewFile(), "Canceled preview discards an in-flight reply");
  delete history.points;
  Object.assign(log, originalLogState);
  if (sourceCardsOnly) return { passed: true, immersive, sourceCards: true };
  delete offer.tracking;
  delete pr.tracking;
  delete log.tracking;
  await center(card());
  window.failCron = false;
  await showCron();
  await show();
  await open(approval);
  await wait(send, "Approval available in original chat's follow-up list");
  pressEscape(modal());
  await wait(() => !modal(), "Close detail without action");
  pressEscape(document);
  await wait(() => !tabs(), "Close task panel");
  check(!ipc.length, "Opening an approval never sends");
  await wait(send, "Original inline card restored");
  check(
    document.querySelectorAll("[data-follow-up-confirm]").length === 1,
    "One visible send control",
  );
  send().click();
  await settle();
  check(!ipc.length, "Untrusted scripted click cannot approve");
  press(card(), t("card.edit"));
  await wait(() => card().querySelector("textarea"), "Inline editor");
  fill(card().querySelector("textarea"), "取消修改");
  press(card(), i18n.t("common.cancel"));
  await wait(
    () => card().querySelector("[data-draft-body]")?.textContent === approval.draft.body && send(),
    "Cancel restores original",
  );
  press(card(), t("card.edit"));
  await wait(() => card().querySelector("textarea"), "Inline editor restored");
  fill(card().querySelector("textarea"), approval.draft.body + " 请一并告知物流单号。");
  await wait(
    () => !send() && card().textContent.includes(t("saveDraft")),
    "Dirty draft cannot send",
  );
  await center(card());
  await clearToasts();
  yield "edit-inline";
  press(card(), t("saveDraft"));
  await wait(
    () => approval.draft.version === 2 && send() && !send().disabled,
    "New approval after editing",
  );
  check(
    card().querySelector("[data-draft-body]").textContent.endsWith("请一并告知物流单号。"),
    "Saved body shown in place",
  );
  yield { action: "confirm", twice: true };
  await wait(
    () => ipc.length > 0 && send() && !send().disabled,
    "User cancels native confirmation",
  );
  check(
    ipc.length === 1 && ipc[0].valid && ipc[0].input.actionId === preview("b").actionId,
    "Double click guarded and tied to new version",
  );
  outcome = "APPROVAL_STALE";
  yield { action: "confirm" };
  await wait(() => !send() && card().textContent.includes(t("expired")), "Stale approval blocked");
  yield "expired";
  approval.sendReview = preview("c", 800);
  press(card(), t("refreshPreview"));
  await wait(send, "Fresh approval");
  await wait(() => !send() && card().textContent.includes(t("expired")), "Expiry while viewing");
  approval.sendReview = preview("d");
  press(card(), t("refreshPreview"));
  await wait(send, "Manual refresh after expiry");
  outcome = "WATCH_SOURCE_DENIED";
  yield { action: "confirm" };
  await wait(() => !modal() && !card(), "Source permission loss hides draft");
  check(
    !document.body.textContent.includes(approval.draft.recipient),
    "No private data after revocation",
  );
  const reloadNotice = () => {
    approval.revision++;
    window.dispatchEvent(new Event("focus"));
  };
  delete window.openclawDesktop.followUp;
  reloadNotice();
  await wait(
    () => card()?.textContent.includes(t("unavailableSend")) && !send(),
    "No REST approval fallback",
  );
  window.openclawDesktop.followUp = desktop;
  delete approval.sendReview;
  reloadNotice();
  await wait(
    () =>
      card()?.textContent.includes(t("unavailableSend")) &&
      !send() &&
      card().textContent.includes(t("refreshPreview")),
    "No sending without an active service review",
  );
  approval.ifNoReply = "draft";
  reloadNotice();
  await wait(
    () => card()?.textContent.includes(t("card.local")),
    "Local drafts appear without a send grant",
  );
  check(
    !send() &&
      card().querySelector("[data-draft-edit]") &&
      card().querySelector("[data-draft-body]").textContent === approval.draft.body,
    "Local draft allows editing but never sending",
  );
  press(card(), t("copy"));
  await wait(() => copied === approval.draft.body, "Copy this exact draft");
  await clearToasts();
  yield "local";
  approval.ifNoReply = "draft_for_approval";
  approval.sendReview = preview("e");
  reloadNotice();
  await wait(send, "Restore desktop transport");
  yield { size: [760, 760] };
  await center(send());
  const narrow = card().querySelector("[data-watch-card]");
  check(
    narrow.scrollWidth <= narrow.clientWidth + 1 &&
      send() &&
      card().querySelector("[data-draft-edit]"),
    "Narrow draft fits",
  );
  yield "draft-narrow";
  yield { size: [1180, 820] };
  outcome = "WATCH_ALREADY_REPLIED";
  yield { action: "confirm" };
  await wait(
    () => !modal() && !card() && document.body.innerText.includes(t("alreadyReplied")),
    "Late reply invalidates review",
  );
  await wait(
    () => !document.querySelector('[role="dialog"][aria-modal="false"][data-type]'),
    "Previous messages dismissed",
  );
  approval.revision++;
  approval.state = "awaiting_user";
  approval.reason = null;
  approval.sendReview = preview("f");
  window.dispatchEvent(new Event("focus"));
  await wait(card, "New approval");
  await wait(send, "Review next delivery");
  outcome = "SEND_UNCERTAIN";
  yield { action: "confirm" };
  await wait(reconcile, "Delivery unknown, read-only check available");
  check(
    !modal() &&
      !send() &&
      !card().querySelector("textarea, details") &&
      card().querySelectorAll("footer button").length === 1,
    "Unknown delivery cannot resend",
  );
  yield "uncertain";
  yield { action: "reconcile" };
  await wait(() => ipc.length === 6 && reconcile() && !reconcile().disabled, "No receipt yet");
  check(ipc.at(-1).method === "reconcile" && !send(), "No automatic retry");
  outcome = "sent";
  yield { action: "reconcile" };
  await wait(
    () => !modal() && !card() && document.body.innerText.includes(t("sent")),
    "Confirmed sent, remove shortcut",
  );
  check(
    ipc.length === 7 &&
      ipc.every((call) => call.valid) &&
      ipc.filter((call) => call.method === "confirm").length === 5,
    "Strict desktop requests",
  );
  yield "sent";
  await clearToasts();
  await i18n.changeLanguage("en");
  document.documentElement.dataset.theme = "dark";
  window.failCron = false;
  await showCron();
  await show();
  await wait(() => row(first), "English variant");
  check(panel().scrollWidth <= panel().clientWidth + 1, "Narrow panel fits");
  check(
    panel().querySelector('[data-follow-up-view="history"]')?.textContent.includes("View history"),
    "History entry is localized",
  );
  yield "narrow";
  offer.revision++;
  offer.sessionKey = sessions[0].key;
  offer.reason = "offer_anomalous";
  offer.offer = {
    ...originalOffer,
    currency: "KWD",
    op: "lt",
    target: 54999,
    priceBasis: "member",
    eligibility: "Gold",
    shippingCountry: "KW",
    seller: "Example Coffee",
    history: { ...originalOffer.history, lastAmount: 58999 },
  };
  plan.push(offer);
  refresh();
  await open(offer);
  check(
    readOnlyOffer() &&
      offerText().includes("58.999") &&
      offerText().includes("54.999") &&
      offerText().includes(t("offer.anomalousHint")) &&
      offerText().includes("Kuwait") &&
      offerText().includes("Gold") &&
      modal().scrollWidth <= modal().clientWidth + 1,
    "English narrow layout with a three-decimal currency",
  );
  if (immersive) await i18n.changeLanguage("zh-CN");
  const taskCardData = (digit, name, runId, updated, session = sessions[0]) => ({
    ...ordinary,
    id: "watch-" + digit.repeat(64),
    name,
    intervalMs: 600000,
    state: "waiting",
    revision: 1,
    sessionKey: session.key,
    tracking: {
      anchorRunId: runId,
      updated,
      ...(updated && { changes: ["intervalMs"] }),
      group: "active",
      actions: ["watch_edit", "watch_pause", "watch_cancel"],
      timeline: [{ at: now, kind: updated ? "updated" : "created" }],
    },
  });
  const createdTask = taskCardData("1", "Release notes monitor", "fixture-tracking-create", false);
  const updatedTask = taskCardData(
    "2",
    immersive ? "每日发布日历核对" : "Release calendar monitor",
    "fixture-tracking-update",
    true,
  );
  const scheduleChange = immersive
    ? {
        before: { localTime: "09:00", timeZone: "Asia/Shanghai" },
        after: { localTime: "07:00", timeZone: "Pacific/Honolulu" },
      }
    : {
        before: { at: Date.UTC(2026, 11, 16, 1), timeZone: "Asia/Shanghai" },
        after: { at: Date.UTC(2026, 11, 16, 17), timeZone: "Pacific/Honolulu" },
      };
  updatedTask.sourceKind = "directory";
  updatedTask.intervalMs = 30 * 60000;
  updatedTask.deadlineAt = immersive ? Date.UTC(2026, 11, 14, 17) : scheduleChange.after.at;
  updatedTask.nextCheckAt = null;
  updatedTask.canResume = true;
  updatedTask.stopAfterDelivery = !immersive;
  updatedTask.tracking.condition = immersive
    ? { op: "missing_daily", ...scheduleChange.after, value: "calendar-{date}.md", confirmation: 1 }
    : {
        op: "missing_at",
        timeZone: scheduleChange.after.timeZone,
        value: "calendar.md",
        confirmation: 1,
      };
  updatedTask.state = "paused";
  updatedTask.tracking.group = "paused";
  updatedTask.tracking.actions = ["watch_edit", "watch_resume", "watch_cancel"];
  updatedTask.tracking.changes.push("deadlineAt", "timeZone");
  updatedTask.tracking.scheduleChange = scheduleChange;
  Object.assign(updatedTask.tracking.timeline[0], {
    summary: "intervalMs,deadlineAt,timeZone",
    scheduleChange,
  });
  const otherSessionTask = taskCardData(
    "a",
    "Private supplier monitor",
    createdTask.tracking.anchorRunId,
    false,
    sessions[2],
  );
  const extraTask = taskCardData("f", "Unanchored monitor", "fixture-tracking-absent", false);
  plan.push(createdTask, updatedTask, otherSessionTask, extraTask);
  const originalReleaseRequest = "Tell me when the release notes change.";
  window.trackingMessages = {
    [sessions[0].key]: [createdTask, updatedTask].flatMap((task, index) => [
      {
        id: "tracking-task-request-" + index,
        role: "user",
        content: index
          ? immersive
            ? "每天改成夏威夷时间早上 7 点核对日历，半小时检查一次，先保持暂停。"
            : "Check the calendar every 30 minutes and move the deadline to 7 AM Hawaii time. Keep it paused."
          : originalReleaseRequest,
        timestamp: now + index * 1000,
      },
      {
        id: "tracking-task-reply-" + index,
        role: "assistant",
        content: index
          ? immersive
            ? "已更新核对时间。任务仍处于暂停状态。"
            : "I updated the calendar check schedule."
          : "I’ll monitor the release notes for changes.",
        timestamp: now + index * 1000 + 100,
        shoggoth: { nativeUiVersion: 1, runId: task.tracking.anchorRunId },
      },
    ]),
  };
  const beforeReturn = window.requests.length;
  press(modal(), t("return"));
  await wait(
    () =>
      !modal() &&
      !tabs() &&
      document.body.innerText.includes("整理一下今天的想法。") &&
      window.requests
        .slice(beforeReturn)
        .some(
          (path) =>
            new URL(path, location.origin).searchParams.get("sessionKey") === sessions[0].key,
        ),
    "Return to verified product session",
  );
  const taskCard = (task) => document.querySelector('[data-tracking-card="' + task.id + '"]');
  const taskButton = (task, action) =>
    taskCard(task)?.querySelector('[data-tracking-action="' + action + '"]');
  const menuAction = (task, action) =>
    document.querySelector(
      '[data-tracking-menu="' + task.id + '"] [data-tracking-action="' + action + '"]',
    );
  const taskMenu = async (task, action) => {
    taskButton(task, "more").click();
    await wait(() => menuAction(task, action), "Task menu offers " + action);
    return menuAction(task, action);
  };
  await wait(
    () => taskCard(createdTask) && taskCard(updatedTask),
    "Created and updated tasks are anchored to their assistant messages",
  );
  check(
    !taskCard(otherSessionTask) &&
      !taskCard(extraTask) &&
      document.querySelectorAll("[data-tracking-card]").length === 2,
    "Only cards matching the active conversation and a visible run",
  );
  check(
    taskCard(createdTask).closest("[data-watch-bubble]")?.textContent.includes("I’ll monitor") &&
      taskButton(createdTask, "detail").textContent.includes(createdTask.name) &&
      taskButton(createdTask, "detail").title.includes(t("tracking.createdBadge")) &&
      taskButton(updatedTask, "detail").textContent.includes(updatedTask.name) &&
      taskButton(updatedTask, "detail").title.includes(t("tracking.updatedBadge")) &&
      taskButton(updatedTask, "detail").textContent.includes(t("state.paused")),
    "Inline cards distinguish active, updated and paused tasks",
  );
  check(
    taskCard(updatedTask).textContent.includes(t("tracking.kept")) &&
      taskCard(updatedTask).textContent.includes(
        i18n.t("chat.followUp.tracking.changedFields", {
          fields: ["intervalMs", "deadlineAt", "timeZone"]
            .map((field) => t("tracking.field." + field))
            .join(immersive ? "、" : ", "),
        }),
      ),
    "The updated card shows what changed and what it preserved",
  );
  const scheduleText = (element) =>
    element?.querySelector("[data-tracking-schedule-change]")?.textContent;
  const expectedScheduleText = i18n.t("chat.followUp.tracking.scheduleChange", {
    before: immersive ? "09:00 · Asia/Shanghai" : "Dec 16, 2026, 9:00 AM GMT+8",
    after: immersive ? "07:00 · Pacific/Honolulu" : "Dec 16, 2026, 7:00 AM HST",
  });
  check(
    scheduleText(taskCard(updatedTask)) === expectedScheduleText,
    "The paused update card shows previous and new deadlines in their respective time zones",
  );
  yield { size: [1180, 900] };
  const revealTask = async (task) => {
    const target = taskCard(task);
    target
      .closest("[data-chat-media-viewport]")
      ?.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
    await center(target);
    await wait(() => {
      const bounds = target.getBoundingClientRect();
      return target.contains(
        document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
      );
    }, "Visible task card: " + task.name);
  };
  await revealTask(createdTask);
  yield "tracking-card-created";
  await revealTask(updatedTask);
  yield "tracking-card-updated";
  taskButton(updatedTask, "detail").click();
  await wait(
    () => modal()?.textContent.includes(updatedTask.name) && scheduleText(modal()),
    "Task card opens the existing detail dialog with its update timeline",
  );
  modal().querySelector("[data-tracking-schedule-change]").closest("details").open = true;
  check(
    scheduleText(modal()) === expectedScheduleText,
    "The time line preserves both deadlines from the update",
  );
  modal()
    .querySelector("[data-tracking-schedule-change]")
    .scrollIntoView({ block: "nearest", behavior: "instant" });
  yield "tracking-card-detail";
  pressEscape(modal());
  await wait(() => !modal(), "Close task card details");
  (await taskMenu(createdTask, "watch_pause")).click();
  await wait(
    () =>
      createdTask.state === "paused" &&
      taskButton(createdTask, "detail").textContent.includes(t("state.paused")),
    "A card command updates the task in place",
  );
  await revealTask(createdTask);
  yield "tracking-paused";
  escape(await taskMenu(createdTask, "watch_resume"));
  await wait(() => !menuAction(createdTask, "watch_resume"), "Dismiss resume menu");
  await showCron();
  await show();
  await wait(
    () => row(createdTask)?.closest('[data-follow-up-group="paused"]'),
    "The panel reflects the card action",
  );
  await open(createdTask);
  press(modal(), t("resume"));
  await wait(
    () =>
      !modal() &&
      createdTask.state === "waiting" &&
      taskButton(createdTask, "detail").textContent.includes(t("watch.active")) &&
      row(createdTask)?.closest('[data-follow-up-group="active"]'),
    "A panel action refreshes the group and message card",
  );
  pressEscape(document);
  await wait(() => !tabs(), "Close the panel before checking card access");
  deniedTask = updatedTask.id;
  const detailReads = window.requests.length;
  taskButton(updatedTask, "detail").click();
  await wait(
    () =>
      !modal() &&
      !taskCard(updatedTask) &&
      taskCard(createdTask) &&
      window.requests
        .slice(detailReads)
        .some(
          (path) => path.startsWith("/__api/follow-ups/detail?") && path.includes(updatedTask.id),
        ),
    "Denied detail removes the affected message card and preserves the other task",
  );
  const additionalPage = {
    url: "https://updates.example.test/releases/" + "preview-release-".repeat(9) + "2026",
    elementId: "release-notes",
  };
  const privatePage = "https://supplier.example.test/other-session";
  otherSessionTask.tracking.additionalPage = { url: privatePage, elementId: "suppliers" };
  Object.assign(createdTask.tracking, {
    additionalPage,
    updated: true,
    changes: ["additionalPage"],
    instruction: originalReleaseRequest,
    timeline: [
      { at: now, kind: "updated", summary: "additionalPage" },
      ...ordinary.tracking.timeline.filter((event) =>
        ["checked", "check_failed", "check_canceled", "check_interrupted"].includes(event.kind),
      ),
      { at: createdTask.createdAt, kind: "created" },
    ],
  });
  createdTask.reason = immersive ? "primary_page_unavailable" : "additional_page_unavailable";
  createdTask.revision++;
  window.dispatchEvent(new Event("focus"));
  const pageInfo = (element) => element?.querySelector("[data-tracking-additional-page]");
  const pageLabel = immersive ? "新增独立监控网页" : "Additional monitored page";
  const pageHint = immersive
    ? "此网页在同一任务内独立检查。"
    : "Checked independently as part of this task.";
  const pageIssue = immersive
    ? "暂时无法检查原网页，新增网页仍在监控中。"
    : "The additional page is temporarily unavailable. The original page is still being monitored.";
  const comparisonLabel = immersive ? "命中后对照网页" : "Post-match comparison page";
  await wait(
    () => pageInfo(taskCard(createdTask))?.textContent.includes(additionalPage.url),
    "Existing card receives the additional monitored page",
  );
  check(
    taskButton(createdTask, "detail").title.includes(t("tracking.updatedBadge")) &&
      pageInfo(taskCard(createdTask)).textContent.includes(pageLabel) &&
      pageInfo(taskCard(createdTask)).textContent.includes(pageIssue) &&
      !pageInfo(taskCard(createdTask)).querySelector("a, button") &&
      !document.body.textContent.includes(privatePage) &&
      t("tracking.field.comparePage") === comparisonLabel,
    "The additional page is plain text on the same task card and is distinct from post-match comparison",
  );
  yield { size: [760, 760] };
  await revealTask(createdTask);
  const sourceCard = pageInfo(taskCard(createdTask)).closest("[data-watch-card]");
  check(
    sourceCard.scrollWidth <= sourceCard.clientWidth + 1,
    "The long URL wraps inside the narrow chat card",
  );
  yield "tracking-additional-page-card";
  const pageDetailReads = window.requests.length;
  taskButton(createdTask, "detail").click();
  await wait(
    () => pageInfo(modal())?.textContent.includes(additionalPage.url),
    "The card opens the same task with its independently checked page",
  );
  check(
    modal().textContent.includes(createdTask.name) &&
      modal().textContent.includes(pageLabel) &&
      modal().textContent.includes(originalReleaseRequest) &&
      pageInfo(modal()).textContent.includes(pageHint) &&
      pageInfo(modal()).textContent.includes(pageIssue) &&
      !pageInfo(modal()).querySelector("a, button") &&
      modal().scrollWidth <= modal().clientWidth + 1 &&
      window.requests.slice(pageDetailReads).some((path) => {
        const query = new URL(path, location.origin);
        return (
          query.pathname === "/__api/follow-ups/detail" &&
          query.searchParams.get("id") === createdTask.id &&
          query.searchParams.get("sessionKey") === sessions[0].key
        );
      }),
    "The narrow detail preserves task and conversation scope and presents the source with no added action",
  );
  await center(pageInfo(modal()));
  yield "tracking-additional-page-detail";
  modal().querySelector("details summary").click();
  const timeline = modal().querySelector("details");
  check(
    checkResults() && timeline.scrollWidth <= timeline.clientWidth + 1,
    "Localized check results fit the narrow detail",
  );
  await center(timeline);
  yield "tracking-check-results-narrow";
  pressEscape(modal());
  await wait(() => !modal(), "Close additional page detail");
  check(
    commands.map((c) => c.action).join() ===
      "pause,resume,watch_edit,watch_edit,watch_resume,watch_pause,watch_pause,watch_resume,watch_retry,watch_edit,watch_cancel,watch_edit,pause,resume,retry,reschedule,defer,check_now,edit,cancel,edit,watch_pause,watch_resume" &&
      window.writes.every(
        (value) =>
          value === "POST /__api/follow-ups/command" || value.endsWith(" /__api/chat-read-state"),
      ),
    "Only scoped local commands",
  );
  check(
    decisions === 2 && window.deferredResult?.approved,
    "Exactly one file approval after a cancellation",
  );
  return {
    passed: true,
    immersive,
    commands: commands.length,
    lists: listReads.length,
    ipc: ipc.length,
  };
}

export async function runFollowUps(win, reviewDir, url) {
  const watch =
    process.env.FOLLOW_UP_WATCH_PREVIEW === "1" ? await import("./watch-execution-ui.mjs") : null;
  if (watch) await watch.prepare(win);
  const scenario = watch
    ? watch.exercise
    : process.env.FOLLOW_UP_PERMISSIONS_PREVIEW === "1"
      ? (await import("./follow-up-permissions-ui.mjs")).exercisePermissions
      : exercise;
  for (const immersive of [false, true]) {
    win.setSize(1180, 820);
    if (immersive) await win.loadURL(url.replace("#", "&immersive#"));
    const run = (code) => win.webContents.executeJavaScript(code, true);
    await run(
      "window.steps = (" +
        scenario.toString() +
        ")(" +
        immersive +
        "," +
        (process.env.FOLLOW_UP_SOURCE_CARDS_ONLY === "1") +
        "); true",
    );
    for (;;) {
      const step = await run("window.steps.next()").catch(async (error) => {
        writeFileSync(
          join(reviewDir, (immersive ? "immersive" : "chat") + "-failure.png"),
          (await win.webContents.capturePage()).toPNG(),
        );
        throw error;
      });
      if (step.done) {
        console.log(JSON.stringify(step.value));
        break;
      }
      if (step.value.size) {
        win.setSize(...step.value.size);
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      if (step.value.action) {
        const selector =
          step.value.action === "file"
            ? "[data-mcp-approval] footer button:last-child"
            : "[data-follow-up-" + step.value.action + "]";
        await run(
          "document.querySelector('" +
            selector +
            "').scrollIntoView({block:'center',behavior:'instant'})",
        );
        await new Promise((resolve) => setTimeout(resolve, 240));
        const point = await run(
          "(() => { const r = document.querySelector('" +
            selector +
            "').getBoundingClientRect(); return { x: r.x+r.width/2, y: r.y+r.height/2 }; })()",
        );
        for (let i = 0; i < (step.value.twice ? 2 : 1); i++) {
          for (const type of ["mousePressed", "mouseReleased"])
            await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
              type,
              ...point,
              button: "left",
              clickCount: i + 1,
            });
        }
        continue;
      }
      // Assertions above establish the expected state. Wait for layout and
      // short transitions before capture, without sleeping on static screens.
      await run(`(async () => {
        const paint = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
        await paint();
        const animations = document.getAnimations().filter(animation => {
          const end = animation.effect?.getComputedTiming().endTime;
          return animation.playState === "running" && Number.isFinite(end) && end <= 400;
        });
        await Promise.allSettled(animations.map(animation => animation.finished));
        await paint();
        const detail = document.querySelector('[data-task-state]')?.closest('[role="dialog"]');
        if (detail) {
          const actions = [...detail.querySelectorAll(':scope > footer > button')];
          const filled = actions.filter(b => getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)');
          if (detail.querySelector('.btn-primary') || actions.some(b => getComputedStyle(b).backgroundImage !== 'none'))
            throw new Error('Unexpected primary color in follow-up details');
          if (filled.length > 1 || filled.some(b => b !== actions.at(-1) ||
              actions.some(other => other.getBoundingClientRect().right > b.getBoundingClientRect().right + 1)))
            throw new Error('The filled follow-up action must be last and rightmost');
        }
      })()`);
      const image = await win.webContents.capturePage();
      const filename = (immersive ? "immersive-" : "chat-") + step.value + ".png";
      writeFileSync(
        join(reviewDir, filename),
        image.resize({ width: Math.min(win.getSize()[0], image.getSize().width) }).toPNG(),
      );
      console.log(filename);
      if (step.value === "sent") win.setSize(760, 760);
    }
  }
}
