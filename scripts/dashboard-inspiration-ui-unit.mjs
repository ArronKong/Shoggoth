import assert from "node:assert/strict";
import avatarModule from "./helpers/load-agent-avatar.cjs";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import uiFixture from "./fixtures/load-ui-typescript.cjs";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const React = require("react");
const { create, act } = require("react-test-renderer");
const ts = require("typescript");
const statusModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(
      path.join(root, "app/manage-ui/src/pages/dashboard/activityStatusRows.ts"),
      "utf8",
    ),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText,
  { exports: statusModule.exports },
);
const requests = [],
  opened = [];
const empty = { items: [], hasMore: false, degradedSources: [] };
let fetchPage = async () => empty;
let savedKindFilter;
let translate = (key) => key;
const host = (type) => (props) => React.createElement(type, props, props.children);
const watchModal = { __esModule: true, default: host("watch-dialog") };
const stubs = {
  "react-i18next": { useTranslation: () => ({ t: translate }) },
  "../../lib/gatewayErrors": uiFixture.load("lib/gatewayErrors.ts"),
  "../../api/client": {
    getDashboardActivities: async (params) => {
      requests.push(params);
      return fetchPage(params);
    },
  },
  "../../components/BackendBadge": host("badge"),
  "../../components/BackendTabIcon": {
    __esModule: true,
    default: host("backend-icon"),
    sortBackendTabs: (items) => [...items],
  },
  "../../components/FilterTabs": host("filters"),
  "../../components/FusionLoader": host("loader"),
  "../../components/AgentAvatar": avatarModule,
  "./ApprovalRow": host("approval-row"),
  "./activityStatusRows": statusModule.exports,
  "./DashboardSkeleton": { DashboardActivitySkeleton: host("activity-skeleton") },
  "./WatchActivityModal": watchModal,
  "../dashboard/WatchActivityModal": watchModal,
  "../../lib/useStickyState": {
    useStickyState: (key, initial) =>
      React.useState(key === "dashboard.kindFilter" ? (savedKindFilter ?? initial) : initial),
  },
  "../usage/charts": { fmtMs: String },
};
function loadView(relative, dependencies = {}, globals = {}) {
  const source = fs.readFileSync(path.join(root, "app/manage-ui/src/pages", relative), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(
    `(function(require, module, exports) { ${compiled}\n})(require, module, module.exports);`,
    {
      ...globals,
      module: mod,
      require: (name) => dependencies[name] || stubs[name] || require(name),
    },
  );
  return mod.exports.default;
}
const preview = loadView("dashboard/activityPreview.ts", {
  "../../lib/markdown": {
    md: new (require("markdown-it"))({ html: true, breaks: true, linkify: true }),
  },
  "../../lib/groupReply": uiFixture.load("lib/groupReply.ts"),
});
stubs["./activityPreview"] = stubs["../dashboard/activityPreview"] = preview;
const Feed = loadView("dashboard/ActivityFeed.tsx");
const inspiration = {
  id: "inspiration:run",
  backendId: "native",
  kind: "inspiration",
  agentId: "agent",
  occurredAt: 200,
  title: "灵感动态",
  severity: "info",
  inspiration: { ideaId: "idea", runId: "run", status: "running" },
};
const cron = {
  id: "cron:run",
  backendId: "native",
  kind: "cron",
  occurredAt: 100,
  title: "定时动态",
  severity: "success",
  run: {},
};
const kanban = {
  id: "kanban:card",
  backendId: "native",
  kind: "kanban",
  occurredAt: 300,
  title: "看板任务",
  severity: "success",
  kanban: { taskId: "card", action: "completed" },
};
const heartbeat = [
  "heartbeat wake requested",
  "heartbeat completed",
  "heartbeat task completed",
  "heartbeat failed: agent-runner-failure",
  "heartbeat skipped: active-hours",
].map((message, i) => ({
  ...cron,
  id: `heartbeat:${i}`,
  backendId: "openclaw",
  title: "heartbeat-vincent",
  summary: message,
  run: {
    backendId: "openclaw",
    jobId: "openclaw:hb",
    jobName: "heartbeat-vincent",
    error: message,
  },
}));
const dreaming = {
  ...cron,
  id: "system:dreaming",
  backendId: "openclaw",
  title: "Memory Dreaming Promotion",
  run: {
    backendId: "openclaw",
    jobId: "openclaw:dreaming",
    systemManaged: true,
    summary: "NO_REPLY",
  },
};
const firstPage = { ...empty, items: [kanban, inspiration, cron, dreaming, ...heartbeat] };
const props = {
  status: [
    { id: "native", connected: true },
    { id: "other", connected: true },
    { id: "openclaw", connected: true },
  ],
  firstPage,
  sinceMs: 0,
  running: [],
  getAgentDisplayName: (id) => id,
  onOpenRun: (row) => opened.push(row.kind),
  onOpenInspiration: (row) => opened.push(row.inspiration.ideaId),
};
const textOf = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(textOf).join("")
      : textOf(node?.children || []);
const rows = (renderer) =>
  renderer.root.findAll((node) => node.type === "button" && node.props.className === "dash-run");
const tabs = (renderer) =>
  renderer.root.findAllByType("filters").find((node) => node.props.className === "dash-kind-tabs");
const settle = async (fn) =>
  act(async () => {
    fn?.();
    await new Promise(setImmediate);
  });

let renderer;
// A generated page can open directly on a filter before its server response.
const beforePreset = requests.length;
let failPreset;
fetchPage = () =>
  new Promise((_, reject) => {
    failPreset = reject;
  });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      initialKind: "inspiration",
      firstPage: { ...empty, items: [cron], hasMore: true, nextCursor: "unfiltered" },
    }),
  );
});
assert.equal(
  requests.length - beforePreset,
  1,
  "Do not paginate the unfiltered cursor under a preset filter",
);
assert.equal(requests.at(-1).kind, "inspiration");
assert.equal(rows(renderer).length, 0);
await settle(() => failPreset(new Error("unavailable")));
assert.equal(rows(renderer).length, 0);
assert.match(textOf(renderer.toJSON()), /dashboard.activityFetchFailed/);
assert.doesNotMatch(textOf(renderer.toJSON()), /dashboard.feedEmpty/);
await settle(() => renderer.unmount());
fetchPage = async () => empty;
const report = {
  ...cron,
  summary:
    "📄 [日报文件](/__api/agents/demo/managed-files/report/content)\n\n# 全球 AI 新闻深度日报\n\n**今日重点**",
};
await settle(() => {
  renderer = create(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [report] } }),
  );
});
assert.equal(
  textOf(renderer.root.findByProps({ className: "dash-run-summary" })),
  "📄 日报文件 全球 AI 新闻深度日报 今日重点",
);
await settle(() => renderer.unmount());
// Reproduce the screenshot: two executions of the same monitor, only one report.
const silentCron = {
  ...cron,
  id: "silent-monitor",
  title: "Tibo 额度重置监测",
  run: {
    backendId: "native",
    jobId: "monitor",
    runId: "silent",
    status: "ok",
    outputDisposition: "silent",
  },
};
const monitorReport = {
  ...silentCron,
  id: "monitor-report",
  summary: "额度重置已生效",
  run: { ...silentCron.run, runId: "report", outputDisposition: "deliver" },
};
const skippedCron = {
  ...cron,
  id: "skipped-monitor",
  title: "Tibo 额度重置监测",
  summary: "CRON_MISFIRE_SKIPPED",
  run: { backendId: "native", jobId: "monitor", runId: "skipped", status: "skipped" },
};
const cachedPage = { ...empty, items: [monitorReport, inspiration, silentCron, skippedCron] };
await settle(() => {
  renderer = create(React.createElement(Feed, { ...props, firstPage: cachedPage }));
});
assert.equal(
  rows(renderer).length,
  2,
  "Cached skipped and silent runs leave the same task’s report visible",
);
assert.equal(
  textOf(renderer.root.findByProps({ className: "dash-section-count" })),
  "2",
  "Visible rows and activity count agree",
);
assert.match(textOf(renderer.toJSON()), /额度重置已生效/);
fetchPage = async () => ({ ...empty, items: [silentCron, skippedCron, monitorReport] });
await settle(() => tabs(renderer).props.onChange("cron"));
assert.equal(requests.at(-1).kind, "task");
assert.equal(
  rows(renderer).length,
  1,
  "Task-filter responses from older servers also hide skipped and silent runs",
);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "1");
await settle(() => renderer.unmount());
const watchHit = {
  kind: "condition_watch",
  id: "watch:1",
  backendId: "native",
  title: "库存守望",
  occurredAt: 300,
  severity: "success",
  summary: "商品已补货，请确认数量。",
  agentId: "agent",
};
const otherHit = { ...watchHit, id: "watch:2", title: "未投递守望", summary: undefined };
fetchPage = async () => ({ ...empty, items: [cron, watchHit, otherHit, watchHit] });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [inspiration, cron, watchHit, otherHit] },
    }),
  );
});
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "3");
await settle(() => tabs(renderer).props.onChange("cron"));
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "2");
assert.match(textOf(renderer.toJSON()), /dashboard.watchHit/);
assert.doesNotMatch(textOf(renderer.toJSON()), /未投递守望/);
const watchButton = rows(renderer).find((row) => row.props["aria-haspopup"] === "dialog");
assert.match(textOf(watchButton), /商品已补货/);
await settle(() => watchButton.props.onClick());
const watchDialog = renderer.root.findByType("watch-dialog");
assert.equal(watchDialog.props.activity.summary, watchHit.summary);
await settle(() => watchDialog.props.onClose());
assert.equal(watchDialog.props.activity, null);
await settle(() => renderer.unmount());
fetchPage = async () => ({ ...empty, items: [kanban, silentCron, skippedCron, monitorReport] });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [kanban], hasMore: true, nextCursor: "after-hidden" },
    }),
  );
});
assert.equal(
  rows(renderer).length,
  1,
  "A Kanban-only first page still loads the next page and shows only visible results",
);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "1");
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [kanban, silentCron, skippedCron] },
    }),
  ),
);
assert.equal(rows(renderer).length, 0);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "0");
assert.match(textOf(renderer.toJSON()), /dashboard.feedEmpty/);
await settle(() => renderer.unmount());
fetchPage = async () => empty;

// A refreshed first page can overlap retained history and an older next page.
const olderRound = { ...inspiration, summary: "旧轮回复" };
const sameTitleNote = {
  ...olderRound,
  id: "inspiration:distinct",
  occurredAt: 150,
  summary: "同名的另一张便签",
  inspiration: { ...olderRound.inspiration, ideaId: "distinct", runId: "distinct" },
};
const latestRound = {
  ...olderRound,
  id: "inspiration:next",
  occurredAt: 300,
  backendId: "other",
  summary: "最新一轮回复",
  inspiration: { ...olderRound.inspiration, runId: "next", status: "completed" },
};
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [olderRound, sameTitleNote] },
    }),
  );
});
fetchPage = async () => ({ ...empty, items: [olderRound, sameTitleNote] });
let selectedRun;
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [latestRound], hasMore: true, nextCursor: "older-rounds" },
      onOpenInspiration: (row) => {
        selectedRun = row.inspiration.runId;
      },
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  2,
  "A new round replaces the old one even when an older page arrives afterward",
);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "2");
assert.match(textOf(rows(renderer)[0]), /最新一轮回复/);
assert.match(textOf(rows(renderer)[1]), /同名的另一张便签/);
await settle(() => rows(renderer)[0].props.onClick());
assert.equal(selectedRun, "next");
fetchPage = async () => ({ ...empty, items: [latestRound, olderRound] });
await settle(() => tabs(renderer).props.onChange("inspiration"));
assert.equal(
  rows(renderer).length,
  1,
  "Filtered results also collapse duplicate rounds from older servers",
);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "1");
assert.match(textOf(rows(renderer)[0]), /最新一轮回复/);
await settle(() => renderer.unmount());
fetchPage = async () => empty;

await settle(() => {
  renderer = create(React.createElement(Feed, props));
});
assert.ok(
  tabs(renderer).props.items.some(
    (item) => item.value === "inspiration" && item.label === "dashboard.filterInspiration",
  ),
);
assert.doesNotMatch(
  textOf(renderer.toJSON()),
  /看板任务/,
  "Cached Kanban tasks must be hidden on the first render",
);
assert.equal(rows(renderer).length, 2);
assert.doesNotMatch(
  textOf(renderer.toJSON()),
  /heartbeat-vincent/,
  "Cached heartbeat rows must be hidden on the first render",
);
assert.doesNotMatch(
  textOf(renderer.toJSON()),
  /Memory Dreaming Promotion/,
  "System memory maintenance must be hidden",
);
assert.equal(
  textOf(renderer.root.findByProps({ className: "dash-section-count" })),
  "2",
  "Feed count excludes hidden activities",
);
const approvals = [
  { id: "pending", backendId: "native", runId: "run", requestId: "request", agentId: "agent" },
];
const onApprovalResponded = async () => {};
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      approvals,
      onApprovalResponded,
      canRespondToApproval: () => true,
      onOpenApprovalRun: (item) => opened.push(item.id),
    }),
  ),
);
const approvalRow = renderer.root.findByType("approval-row");
assert.equal(
  approvalRow.props.item,
  approvals[0],
  "Inline approval retains the full owning request",
);
assert.equal(approvalRow.props.onResponded, onApprovalResponded);
assert.equal(approvalRow.props.canRespond, true);
assert.ok(
  renderer.root.findByProps({ className: "dash-activity-scroll" }).findByType("approval-row"),
  "Approvals share the activity scroll area, so expanded content stays reachable",
);
assert.equal(
  textOf(renderer.root.findByProps({ className: "dash-section-count" })),
  "2",
  "Pending attention does not inflate activity history counts",
);
await settle(() => approvalRow.props.onOpenRun());
assert.equal(opened.pop(), "pending");
const runningTask = {
  id: "native:run",
  backendId: "native",
  runId: "run",
  kind: "inspiration",
  status: "running",
  agentId: "agent",
};
await settle(() =>
  renderer.update(React.createElement(Feed, { ...props, running: [runningTask] })),
);
assert.equal(
  renderer.root.findByType("approval-row"),
  approvalRow,
  "Resolving approval keeps the same run component mounted",
);
assert.equal(approvalRow.props.running, runningTask);
assert.equal(approvalRow.props.item, undefined);
await settle(() =>
  renderer.update(React.createElement(Feed, { ...props, running: [runningTask], approvals })),
);
assert.equal(
  renderer.root.findAllByType("approval-row").length,
  1,
  "A running task awaiting approval must not render a second row",
);
assert.equal(
  renderer.root.findByType("approval-row"),
  approvalRow,
  "A second approval changes the original row in place",
);
await settle(() => renderer.update(React.createElement(Feed, { ...props, running: [] })));
assert.equal(
  renderer.root.findAllByType("approval-row").length,
  0,
  "Finished tasks leave the live status list",
);
await settle(() => rows(renderer)[0].props.onClick());
await settle(() => rows(renderer)[1].props.onClick());
assert.deepEqual(opened, ["idea", "cron"], "Inspiration and Cron retain their detail actions");

fetchPage = async () => ({ ...empty, items: [inspiration] });
await settle(() => tabs(renderer).props.onChange("inspiration"));
assert.equal(requests.at(-1).kind, "inspiration");
assert.equal(rows(renderer).length, 1);
assert.match(textOf(renderer.toJSON()), /inspiration.status.running/);
const completed = {
  ...inspiration,
  summary: "**本轮成果**",
  severity: "success",
  inspiration: { ...inspiration.inspiration, status: "completed" },
};
fetchPage = async () => ({ ...empty, items: [completed] });
await settle(() =>
  renderer.update(React.createElement(Feed, { ...props, firstPage: { ...firstPage } })),
);
assert.equal(rows(renderer).length, 1);
assert.match(textOf(renderer.toJSON()), /inspiration.status.completed · 本轮成果/);
await settle(() =>
  renderer.root
    .findAllByType("filters")
    .find((node) => node.props.className === "dash-backend-tabs")
    .props.onChange("native"),
);
assert.equal(requests.at(-1).backend, "native");
assert.equal(requests.at(-1).kind, "inspiration");
fetchPage = async () => ({ ...empty, items: heartbeat });
await settle(() => tabs(renderer).props.onChange("cron"));
assert.equal(rows(renderer).length, 0);
assert.match(textOf(renderer.toJSON()), /dashboard.feedEmpty/);
await settle(() => renderer.unmount());

const heartbeatReport = {
  ...cron,
  id: "user:heartbeat",
  backendId: "openclaw",
  title: "heartbeat-report",
  run: {
    backendId: "openclaw",
    jobId: "openclaw:user",
    jobName: "heartbeat-report",
    summary: "service is healthy",
  },
};
fetchPage = async () => ({ ...empty, items: [...heartbeat, heartbeatReport] });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...empty,
        items: heartbeat,
        hasMore: true,
        nextCursor: "older-tasks",
      },
    }),
  );
});
assert.equal(
  rows(renderer).length,
  1,
  "Pagination must pass hidden heartbeat rows to reach ordinary tasks",
);
assert.match(
  textOf(renderer.toJSON()),
  /heartbeat-report/,
  "A user task mentioning heartbeat remains visible",
);
await settle(() =>
  renderer.update(React.createElement(Feed, { ...props, firstPage: { ...firstPage } })),
);
assert.equal(
  rows(renderer).length,
  2,
  "A complete refresh replaces superseded rows while continuing to hide heartbeat",
);
assert.doesNotMatch(textOf(renderer.toJSON()), /heartbeat-vincent/);
await settle(() => renderer.unmount());

savedKindFilter = "kanban";
const beforeLegacyFilter = requests.length;
await settle(() => {
  renderer = create(React.createElement(Feed, props));
});
assert.equal(tabs(renderer).props.value, "", "A saved hidden filter must return to All");
assert.equal(
  requests.length,
  beforeLegacyFilter,
  "A saved hidden filter must not request an invisible category",
);
assert.equal(rows(renderer).length, 2);
await settle(() => renderer.unmount());
savedKindFilter = undefined;

let resolveOldPage;
const oldPage = new Promise((resolve) => {
  resolveOldPage = resolve;
});
fetchPage = async (params) =>
  params.cursor
    ? oldPage
    : params.kind === "inspiration"
      ? { ...empty, items: [inspiration], hasMore: true, nextCursor: "older-inspiration" }
      : { ...empty, items: [cron] };
await settle(() => {
  renderer = create(React.createElement(Feed, props));
});
await settle(() => tabs(renderer).props.onChange("inspiration"));
assert.equal(requests.at(-1).cursor, "older-inspiration");
await settle(() => tabs(renderer).props.onChange("cron"));
await settle(() => resolveOldPage({ ...empty, items: [{ ...inspiration, id: "older" }] }));
assert.equal(rows(renderer).length, 1);
assert.match(textOf(rows(renderer)[0]), /定时动态/);
await settle(() => renderer.unmount());

const beforeFailure = requests.length;
fetchPage = async (params) => {
  if (params.cursor) throw new Error("Page unavailable");
  return { ...empty, items: [inspiration], hasMore: true, nextCursor: "failed-page" };
};
await settle(() => {
  renderer = create(React.createElement(Feed, props));
});
await settle(() => tabs(renderer).props.onChange("inspiration"));
await settle();
assert.equal(
  requests.length - beforeFailure,
  2,
  "Pagination errors must not cause an automatic retry loop",
);
assert.match(textOf(renderer.toJSON()), /dashboard.activityFetchFailed/);
await settle(() => renderer.unmount());

const disconnectedStatus = props.status.map((row) =>
  row.id === "native" ? row : { ...row, disabled: true, connected: false },
);
const staleFirstPage = { ...empty, items: [inspiration, heartbeatReport] };
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      status: disconnectedStatus,
      firstPage: staleFirstPage,
      running: [{ id: "old-live", backendId: "openclaw" }],
      approvals: [{ id: "old-approval", backendId: "openclaw" }],
    }),
  );
});
assert.equal(
  rows(renderer).length,
  1,
  "Cached activities from disconnected backends are hidden on entry",
);
assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "1");
assert.equal(
  renderer.root.findAllByType("approval-row").length,
  0,
  "Disconnected live work and approvals stay hidden",
);
await settle(() => renderer.unmount());

let resolveDisconnectedPage;
fetchPage = async () =>
  new Promise((resolve) => {
    resolveDisconnectedPage = resolve;
  });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...staleFirstPage,
        hasMore: true,
        nextCursor: "all-backends-page",
      },
    }),
  );
});
assert.equal(rows(renderer).length, 2);
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      status: disconnectedStatus,
      firstPage: { ...empty, items: [inspiration] },
    }),
  ),
);
assert.equal(rows(renderer).length, 1, "Disconnect drops previously merged history");
await settle(() =>
  resolveDisconnectedPage({
    ...empty,
    items: [
      { ...heartbeatReport, id: "late-old-page" },
      { ...cron, id: "stale-native-page", title: "stale scoped pagination" },
    ],
  }),
);
assert.equal(
  rows(renderer).length,
  1,
  "In-flight pages from the previous backend scope are discarded in full",
);
fetchPage = async () => empty;
await settle(() =>
  renderer.update(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [inspiration, cron] } }),
  ),
);
assert.equal(
  rows(renderer).length,
  2,
  "Reconnect uses the fresh first page instead of resurrecting disconnected history",
);
await settle(() =>
  renderer.root
    .findAllByType("filters")
    .find((node) => node.props.className === "dash-backend-tabs")
    .props.onChange("openclaw"),
);
const requestsBeforeDisconnect = requests.length;
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      status: disconnectedStatus,
      firstPage: { ...empty, items: [inspiration] },
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  1,
  "Disconnecting the selected backend resets its hidden filter to All",
);
assert.ok(
  requests.slice(requestsBeforeDisconnect).every((request) => request.backend !== "openclaw"),
);
await settle(() => renderer.unmount());

// Older snapshots can contain a result row for the execution that is still live.
const pendingCron = {
  ...cron,
  id: "cron:native:daily:100:execution",
  occurredAt: 100,
  title: "每日示例摘要",
  run: {
    backendId: "native",
    jobId: "daily",
    runId: "execution",
    startedAt: 100,
    status: "running",
  },
};
const startedCron = {
  ...pendingCron,
  id: "cron:native:daily:150:execution",
  occurredAt: 150,
  run: { ...pendingCron.run, startedAt: 150, status: undefined, outputDisposition: "pending" },
};
const completedCron = {
  ...startedCron,
  id: "cron:native:daily:run:execution",
  occurredAt: 200,
  summary: "current result",
  severity: "success",
  run: { ...startedCron.run, finishedAt: 200, status: "ok", outputDisposition: "deliver" },
};
const liveCron = {
  id: "native:execution",
  backendId: "native",
  runId: "execution",
  kind: "cron",
  title: pendingCron.title,
  status: "running",
  agentId: "agent",
};
fetchPage = async () => ({ ...empty, items: [startedCron] });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [pendingCron] },
      running: [liveCron],
    }),
  );
});
assert.equal(
  rows(renderer).length,
  0,
  "A legacy active Cron row must not appear in the result list",
);
assert.equal(renderer.root.findByType("approval-row").props.running, liveCron);
assert.doesNotMatch(textOf(renderer.toJSON()), /dashboard.feedEmpty/);
await settle(() => tabs(renderer).props.onChange("cron"));
assert.equal(rows(renderer).length, 0, "Filtered results also hide pending output");
await settle(() => tabs(renderer).props.onChange(""));
const olderCron = {
  ...completedCron,
  id: "previous",
  occurredAt: 90,
  summary: "previous result",
  run: { ...completedCron.run, startedAt: 50, finishedAt: 90, runId: "previous" },
};
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...empty,
        items: [startedCron, olderCron],
        degradedSources: [{ backend: "other", source: "cron", reason: "error" }],
      },
      running: [liveCron],
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  1,
  "A pending execution does not hide an older result from the same task",
);
assert.match(textOf(rows(renderer)[0]), /previous result/);
await settle(() =>
  renderer.update(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [completedCron] } }),
  ),
);
assert.equal(renderer.root.findAllByType("approval-row").length, 0);
assert.equal(rows(renderer).length, 1, "A current canonical id replaces legacy cached ids");
assert.match(textOf(rows(renderer)[0]), /current result/);
const secondExecution = {
  ...completedCron,
  id: "second",
  run: { ...completedCron.run, runId: "execution-2" },
};
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [completedCron, secondExecution] },
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  2,
  "Identical titles, results and times do not merge distinct executions",
);
await settle(() => renderer.unmount());

// Hermes can switch between the durable ledger and its session-backed fallback.
// Both describe the same run, with different start stamps and optional runId.
const sessionCron = {
  ...cron,
  id: "cron:native:daily:150:",
  occurredAt: 200,
  run: {
    backendId: "native",
    jobId: "daily",
    sessionKey: "cron-daily-session",
    startedAt: 150,
    finishedAt: 200,
    status: "ok",
  },
};
const ledgerCron = {
  ...sessionCron,
  id: "cron:native:daily:run:ledger-run",
  run: {
    ...sessionCron.run,
    runId: "ledger-run",
    runIdAliases: [sessionCron.run.sessionKey],
    startedAt: 100,
  },
};
const partialPage = (items) => ({
  ...empty,
  items,
  degradedSources: [{ backend: "native", source: "cron", reason: "latest-only" }],
});
for (const [before, after] of [
  [ledgerCron, sessionCron],
  [sessionCron, ledgerCron],
]) {
  await settle(() => {
    renderer = create(React.createElement(Feed, { ...props, firstPage: partialPage([before]) }));
  });
  await settle(() =>
    renderer.update(React.createElement(Feed, { ...props, firstPage: partialPage([after]) })),
  );
  assert.equal(
    rows(renderer).length,
    1,
    "Ledger/session fallback switching must update one activity in either direction",
  );
  assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "1");
  await settle(() =>
    renderer.update(
      React.createElement(Feed, {
        ...props,
        firstPage: partialPage([
          { ...after, id: `${after.id}:refresh`, run: { ...after.run, startedAt: 175 } },
        ]),
      }),
    ),
  );
  assert.equal(
    rows(renderer).length,
    1,
    "A later legacy refresh retains the previously proven identity and aliases",
  );
  await settle(() => renderer.unmount());
}
const identifiedSessionCron = {
  ...sessionCron,
  id: "cron:native:daily:run:cron-daily-session",
  run: {
    ...sessionCron.run,
    runId: sessionCron.run.sessionKey,
    runIdAliases: [sessionCron.run.sessionKey],
  },
};
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: partialPage([ledgerCron, sessionCron, identifiedSessionCron]),
    }),
  );
});
assert.equal(
  rows(renderer).length,
  1,
  "Cached session aliases and the durable execution collapse on the first render",
);
const sharedSessionRun = {
  ...ledgerCron,
  id: "second-ledger-run",
  run: { ...ledgerCron.run, runId: "second-ledger-run" },
};
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [ledgerCron, sharedSessionRun] },
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  2,
  "Two durable executions in the same session remain distinct",
);
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: partialPage([ledgerCron, sharedSessionRun, sessionCron]),
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  3,
  "An ambiguous legacy session cannot be assigned to an arbitrary execution",
);
const otherJobSession = {
  ...identifiedSessionCron,
  id: "other-job",
  run: { ...identifiedSessionCron.run, jobId: "other-job" },
};
const otherBackendSession = {
  ...identifiedSessionCron,
  id: "other-backend",
  backendId: "other",
  run: { ...identifiedSessionCron.run, backendId: "other" },
};
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: { ...empty, items: [identifiedSessionCron, otherJobSession, otherBackendSession] },
    }),
  ),
);
assert.equal(rows(renderer).length, 3, "Session aliases are scoped to their backend and job");
await settle(() => renderer.unmount());

const sharedConversation = { ...ledgerCron, run: { ...ledgerCron.run, runIdAliases: undefined } };
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: partialPage([
        sharedConversation,
        sessionCron,
        { ...sessionCron, id: "another-legacy-run", run: { ...sessionCron.run, startedAt: 50 } },
      ]),
    }),
  );
});
assert.equal(
  rows(renderer).length,
  3,
  "A shared conversation is not an execution alias without backend proof",
);
await settle(() => renderer.unmount());

const dailyTasks = Array.from({ length: 4 }, (_, i) => ({
  ...ledgerCron,
  id: `daily-${i}`,
  run: {
    ...ledgerCron.run,
    jobId: `daily-${i}`,
    runId: `execution-${i}`,
    sessionKey: `session-${i}`,
    runIdAliases: [`session-${i}`],
  },
}));
await settle(() => {
  renderer = create(React.createElement(Feed, { ...props, firstPage: partialPage(dailyTasks) }));
});
for (let refresh = 0; refresh < 6; refresh++) {
  const items =
    refresh % 2
      ? dailyTasks
      : dailyTasks.map((task) => ({
          ...task,
          id: `${task.id}-fallback-${refresh}`,
          run: { ...task.run, runId: undefined, startedAt: 150 + refresh / 10 },
        }));
  await settle(() =>
    renderer.update(React.createElement(Feed, { ...props, firstPage: partialPage(items) })),
  );
  assert.equal(
    rows(renderer).length,
    4,
    "Repeated partial refreshes cannot double multiple daily tasks",
  );
  assert.equal(textOf(renderer.root.findByProps({ className: "dash-section-count" })), "4");
}
await settle(() => renderer.unmount());

// Session-backed fallbacks may be superseded without a shared run id. The
// authoritative snapshot removes obsolete rows; it must not guess by title.
const provisional = { ...cron, id: "fallback", occurredAt: 300 };
const canonical = { ...cron, id: "canonical", occurredAt: 350 };
await settle(() => {
  renderer = create(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [provisional] } }),
  );
});
await settle(() =>
  renderer.update(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [canonical] } }),
  ),
);
assert.equal(
  rows(renderer).length,
  1,
  "A full snapshot removes a superseded fallback without a route change",
);
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...empty,
        degradedSources: [{ backend: "native", source: "cron", reason: "error" }],
      },
    }),
  ),
);
assert.equal(rows(renderer).length, 1, "A failed source is not evidence that history was deleted");
await settle(() =>
  renderer.update(React.createElement(Feed, { ...props, firstPage: { ...empty } })),
);
assert.equal(rows(renderer).length, 0, "An authoritative empty snapshot clears stale history");
await settle(() => renderer.unmount());

const older = { ...cron, id: "older-history", occurredAt: 50 };
const boundary = { ...cron, id: "page-boundary", occurredAt: 100 };
fetchPage = async () => ({ ...empty, items: [older] });
await settle(() => {
  renderer = create(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...empty,
        items: [provisional, boundary],
        hasMore: true,
        nextCursor: "first-page",
      },
    }),
  );
});
assert.equal(rows(renderer).length, 3);
let resolveStalePage;
fetchPage = async () =>
  new Promise((resolve) => {
    resolveStalePage = resolve;
  });
await settle(() =>
  renderer.update(
    React.createElement(Feed, {
      ...props,
      firstPage: {
        ...empty,
        items: [canonical, boundary],
        hasMore: true,
        nextCursor: "updated-page",
      },
    }),
  ),
);
assert.equal(
  rows(renderer).length,
  3,
  "Refresh retains already-loaded rows older than the current page boundary",
);
assert.equal(
  requests.at(-1).cursor,
  "updated-page",
  "Pagination continues from the current snapshot",
);
await settle(() =>
  renderer.update(
    React.createElement(Feed, { ...props, firstPage: { ...empty, items: [canonical] } }),
  ),
);
await settle(() => resolveStalePage({ ...empty, items: [provisional] }));
assert.equal(
  rows(renderer).length,
  1,
  "Late pagination cannot restore a row removed by a newer complete snapshot",
);
await settle(() => renderer.unmount());

const providerReason = "User location is not supported for the API use.";
const regionCode = "ANTIGRAVITY_REGION_UNSUPPORTED";
const regionFailure = {
  ...cron,
  id: "failed-cron",
  backendId: "shoggoth",
  severity: "error",
  summary: regionCode,
  run: {
    backendId: "shoggoth",
    jobId: "shoggoth:fixture-job",
    status: "error",
    error: `Google 模型接口不支持当前请求所在地区\n上游原因：${providerReason}\nHTTP 400 · FAILED_PRECONDITION\n错误码：${regionCode}`,
  },
};
const legacyError = {
  ...regionFailure,
  id: "failed-cron-legacy",
  run: { ...regionFailure.run, error: regionCode },
};
const failurePage = { ...empty, items: [regionFailure, legacyError] };
const ImmersiveActivity = loadView(
  "immersive/ImmersiveActivityView.tsx",
  {
    "../../lib/usePageCache": { usePageCache: () => ({ data: failurePage.items }) },
    "./ImmersiveActivityView.module.css": { rowSub: "immersive-run-summary" },
  },
  {
    setInterval: () => 1,
    clearInterval() {},
    document: { addEventListener() {}, removeEventListener() {} },
  },
);
const i18n = require("i18next").createInstance();
await i18n.init({
  fallbackLng: false,
  interpolation: { escapeValue: false },
  resources: {
    "zh-CN": { translation: uiFixture.load("i18n/locales/zh-CN.ts").default },
    en: { translation: uiFixture.load("i18n/locales/en.ts").default },
  },
});

for (const [language, localizedReason] of [
  ["zh-CN", /Google 模型接口不支持当前请求所在地区/],
  ["en", /Google's model API does not support the region of this request/],
]) {
  translate = i18n.getFixedT(language);
  for (const element of [
    React.createElement(Feed, {
      ...props,
      firstPage: failurePage,
      status: [...props.status, { id: "shoggoth", connected: true }],
    }),
    React.createElement(ImmersiveActivity),
  ]) {
    await settle(() => {
      renderer = create(element);
    });
    const entries = renderer.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        /dash-run-summary|immersive-run-summary/.test(node.props.className || ""),
    );
    assert.equal(entries.length, 2);
    const detailed = entries.find((node) => textOf(node).includes(providerReason));
    assert.match(textOf(detailed), localizedReason);
    assert.match(textOf(detailed), /HTTP 400 · FAILED_PRECONDITION/);
    assert.ok(detailed.props.title.includes(regionCode));
    assert.match(textOf(entries.find((node) => node !== detailed)), localizedReason);
    await settle(() => renderer.unmount());
  }
}
console.log(
  "PASS Dashboard activity identity, authoritative refresh, pagination races, filters and bilingual Cron failures in both views",
);
