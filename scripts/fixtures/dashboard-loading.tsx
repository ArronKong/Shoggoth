import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import DashboardPage from "../../app/manage-ui/src/pages/DashboardPage";
import ImmersiveActivityView from "../../app/manage-ui/src/pages/immersive/ImmersiveActivityView";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import { runPageRefresh } from "../../app/manage-ui/src/lib/page-refresh";
import {
  DASHBOARD_CACHE_KEY,
  DASHBOARD_CACHE_VERSION,
} from "../../app/manage-ui/src/lib/dashboardCache";
import i18n from "../../app/manage-ui/src/i18n";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

const state = window as any;
const options = new URLSearchParams(location.search);
const language = options.get("language") || "zh-CN";
const theme = options.get("theme") || "light";
const scenario = options.get("scenario") || "cold";
let mode = scenario;
const now = Date.now();
const pendingSummary: Array<() => void> = [];
const pendingUsage: Array<() => void> = [];
const pendingArtifacts: Array<() => void> = [];
const pendingActivities: Array<() => void> = [];
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const isEmpty = () => mode === "empty" || scenario === "filter";
const watchMessage =
  "**条件守望 · 重要邮件监控**\n\n" +
  "项目筹备组 · 周五评审资料已更新。请在周五 15:00 前确认新版方案和预算表。更新后的文件已放入共享目录，会议时间保持不变。" +
  "如果预算还需要调整，可以先在表格里标注待确认项，再把审批意见发给项目筹备组。 [打开邮件](<https://mail.google.com/mail/u/0/>)\n\n" +
  "后续安排：资料确认完成后，项目筹备组会汇总反馈并更新本周的评审议程。";
const summary = () => ({
  generatedAt: Date.now(),
  sinceMs: new Date(Date.now()).setHours(0, 0, 0, 0),
  status: FALLBACK_BACKEND_DESCRIPTORS.map((backend) => ({
    id: backend.id,
    name: backend.name,
    connected: true,
    info: {},
  })),
  runs: [],
  running: [],
  approvals: [],
  usage: [
    {
      backend: "shoggoth",
      ...(mode === "unavailable"
        ? { error: "offline", availability: "unavailable" }
        : {
            availability: "complete",
            today: { date: "today", totalTokens: 128000, totalCost: 1.25 },
            yesterday: { date: "yesterday", totalTokens: 64000, totalCost: 0.8 },
          }),
    },
  ],
  artifacts: [
    {
      backend: "shoggoth",
      supported: true,
      items: isEmpty()
        ? []
        : Array.from({ length: 3 }, (_, index) => ({
            path: `/tmp/dashboard-fixture-${index}.md`,
            name: `Dashboard report ${index + 1}.md`,
            area: "workspace",
            kind: "doc",
            mtimeMs: now - index * 1000,
            size: 1024,
          })),
    },
  ],
  activityPage: {
    items: isEmpty()
      ? []
      : scenario === "watch-activity"
        ? [
            {
              id: "watch-published",
              kind: "condition_watch",
              backendId: "shoggoth",
              agentId: "writer",
              occurredAt: now,
              severity: "success",
              title: "重要邮件监控",
              summary: watchMessage,
            },
            {
              id: "watch-legacy",
              kind: "condition_watch",
              backendId: "shoggoth",
              agentId: "writer",
              occurredAt: now - 1000,
              severity: "success",
              title: "未发出消息的守望",
            },
            {
              id: "cron-briefing",
              kind: "cron",
              backendId: "shoggoth",
              agentId: "writer",
              occurredAt: now - 2000,
              severity: "success",
              title: "每日项目早报",
              summary: "已整理今天的会议、审批和项目进度。",
              run: {
                backendId: "shoggoth",
                jobId: "daily-briefing",
                status: "ok",
                runId: "run-briefing",
              },
            },
          ]
        : Array.from({ length: 5 }, (_, index) => ({
            id: `fixture-${index}`,
            kind: "cron",
            backendId: "shoggoth",
            agentId: "writer",
            occurredAt: now - index * 1000,
            severity: "ok",
            title: `${mode === "refreshed" ? "Updated" : "Daily"} report ${index + 1}`,
            summary: "Completed dashboard fixture report",
            run: {
              backendId: "shoggoth",
              jobId: `job-${index}`,
              status: "ok",
              runId: `run-${index}`,
            },
          })),
    hasMore: false,
    degradedSources: [],
  },
  taskStats: {
    total: { ok: 12, error: 1 },
    byKind: {
      cron: { ok: 12, error: 1 },
      kanban: { ok: 0, error: 0 },
      inspiration: { ok: 0, error: 0 },
    },
    byAgent: Array.from({ length: 6 }, (_, index) => ({
      backendId: "shoggoth",
      agentId: `writer-${index}`,
      ok: 6 - index,
      error: 0,
    })),
    complete: true,
  },
});

state.fetch = async (input: unknown, init: RequestInit = {}) => {
  if (init.method && init.method !== "GET")
    throw Error(`Unexpected write: ${init.method} ${String(input)}`);
  const url = new URL(String(input), location.href);
  if (url.pathname === "/__api/dashboard") {
    const section = url.searchParams.get("section");
    const queue =
      section === "usage"
        ? pendingUsage
        : section === "artifacts"
          ? pendingArtifacts
          : pendingSummary;
    return new Promise((resolve) =>
      queue.push(() => {
        if (mode === "failed") {
          resolve(response({ error: "Fixture unavailable" }, 503));
          return;
        }
        const { status, sinceMs, generatedAt, usage, artifacts, activityPage, runs, taskStats } =
          summary();
        const scope = { status, sinceMs, generatedAt };
        resolve(
          response({
            summary:
              section === "usage"
                ? { ...scope, usage }
                : section === "artifacts"
                  ? { ...scope, artifacts }
                  : { ...scope, activityPage, runs, taskStats },
          }),
        );
      }),
    );
  }
  if (url.pathname === "/__api/dashboard/activities") {
    if (scenario === "watch-activity") return response(summary().activityPage);
    return new Promise((resolve) =>
      pendingActivities.push(() =>
        resolve(
          mode === "failed"
            ? response({ error: "Activity unavailable" }, 503)
            : response({ items: [], hasMore: false, degradedSources: [] }),
        ),
      ),
    );
  }
  if (url.pathname === "/__api/usage") throw Error("Dashboard duplicated its usage series request");
  if (url.pathname === "/__api/dashboard/live")
    return response({ generatedAt: now, running: [], approvals: [] });
  if (url.pathname === "/__api/config")
    return response({ config: { disabledBackends: [], locale: language } });
  if (url.pathname === "/__api/backends")
    return response({ backends: FALLBACK_BACKEND_DESCRIPTORS });
  if (url.pathname === "/__api/agents")
    return response({
      agents: [{ id: "writer", name: "Writer", backendId: url.searchParams.get("backend") }],
    });
  return response({});
};
window.addEventListener("error", (event) => {
  state.fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  state.fixtureError = String(event.reason);
});

// This document runs only in a private renderer profile or its dedicated preview origin.
localStorage.clear();
if (scenario === "cache" || scenario === "stale") {
  const data = summary();
  if (scenario === "stale") {
    data.generatedAt = now - 120_000;
    data.activityPage.items[0].title = "Old dashboard report";
  }
  localStorage.setItem(
    DASHBOARD_CACHE_KEY,
    JSON.stringify({ version: DASHBOARD_CACHE_VERSION, savedAt: now, data }),
  );
}
await i18n.changeLanguage(language);
document.documentElement.dataset.theme = theme;
const root = createRoot(document.getElementById("root")!);
const mountDashboard = (key: number) =>
  root.render(
    <HashRouter>
      <UiProvider>
        <DashboardPage key={key} />
      </UiProvider>
    </HashRouter>,
  );
mountDashboard(0);

const check = (condition: unknown, label: string) => {
  if (!condition) throw Error(label);
};
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = performance.now() + 6000;
  while (!predicate()) {
    if (state.fixtureError) throw Error(state.fixtureError);
    if (performance.now() > deadline) throw Error(label);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
};
const settle = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const release = (queue: Array<() => void>) => {
  for (const done of queue.splice(0)) done();
};
const allRequested = () => pendingSummary.length && pendingUsage.length && pendingArtifacts.length;
const releaseAll = () => {
  release(pendingSummary);
  release(pendingUsage);
  release(pendingArtifacts);
};
const pageSkeleton = () => document.querySelector('[data-dashboard-skeleton="page"]');
const activitySkeleton = () => document.querySelector('[data-dashboard-skeleton="activity"]');
const boxes = () =>
  Array.from(document.querySelectorAll(".kpi, .dash-columns")).map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
const verifyLayout = () => {
  check(document.documentElement.scrollWidth <= innerWidth + 1, "Horizontal overflow");
  for (const element of document.querySelectorAll(".kpi, .dash-section")) {
    const rect = element.getBoundingClientRect();
    check(
      rect.width > 0 && rect.height > 0 && rect.right <= innerWidth + 1,
      "Collapsed or overflowing card",
    );
  }
};

state.prepareScreenshot = async () => {
  if (scenario === "stale") {
    await wait(() => pendingSummary.length > 0, "Initial summary request missing");
    check(
      !document.body.textContent?.includes("Old dashboard report"),
      "Dashboard showed an expired snapshot as current",
    );
  }
  await wait(
    () => allRequested() && (pageSkeleton() || scenario === "cache"),
    "Initial request/loading state missing",
  );
  await wait(
    () => document.querySelector('.kpi [aria-hidden="true"]'),
    "Placeholder did not mount",
  );
  check(
    !document.querySelector(".page-head-actions"),
    "Default Dashboard should hide the editor and its action slot",
  );
  if (scenario !== "cache") {
    await wait(
      () =>
        Array.from(pageSkeleton()!.querySelectorAll("span")).some(
          (element) =>
            getComputedStyle(element).animationName !== "none" &&
            getComputedStyle(element).opacity === "1",
        ) || matchMedia("(prefers-reduced-motion: reduce)").matches,
      "Skeleton did not become visible",
    );
  }
  verifyLayout();
  await settle();
};

state.runFixture = async () => {
  const before = boxes();
  const feedHeaderHeight = document
    .querySelector(".dash-feed-head")
    ?.getBoundingClientRect().height;
  if (scenario === "cache") {
    check(
      !pageSkeleton() && document.querySelectorAll(".dash-art").length === 3,
      "Cached data was replaced by skeletons",
    );
  } else {
    check(
      pageSkeleton()!.getAttribute("aria-busy") === "true",
      "Initial loading is not accessible",
    );
    check(
      pageSkeleton()!.querySelectorAll("button, a, input, [tabindex]").length === 0,
      "Placeholder is focusable",
    );
    check(!document.querySelector(".dash-empty"), "Loading falsely reports empty content");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const shape = pageSkeleton()!.querySelector<HTMLElement>(".kpi-val span")!;
      check(
        getComputedStyle(shape).animationName === "none" &&
          getComputedStyle(shape, "::after").animationName === "none",
        "Reduced motion still animates",
      );
    }
  }

  if (scenario === "failure") {
    mode = "failed";
    releaseAll();
    await wait(() => document.querySelector('[role="alert"]'), "Initial failure missing");
    check(!pageSkeleton(), "Failed request left an endless skeleton");
    document.querySelector<HTMLButtonElement>(".dash-error button")!.click();
    await wait(() => pageSkeleton() && allRequested(), "Retry did not restore loading skeleton");
    mode = "empty";
    releaseAll();
    await wait(
      () => document.querySelectorAll(".dash-empty").length === 2,
      "Successful empty response missing",
    );
    check(!pageSkeleton(), "Empty response kept loading skeleton");
  } else {
    if (scenario === "pending") {
      release(pendingSummary);
      await wait(
        () => document.querySelector(".dash-run-name")?.textContent === "Daily report 1",
        "Ready activity waited for the usage and file reads",
      );
      check(
        document.querySelectorAll('.kpi[aria-busy="true"]').length === 2,
        "Pending usage needs two metric placeholders",
      );
      check(
        document.querySelector('.dash-artifacts[aria-busy="true"]'),
        "Pending files lack a placeholder",
      );
      release(pendingUsage);
      await wait(
        () => !document.querySelector('.kpi[aria-busy="true"]'),
        "Usage metric skeleton did not settle",
      );
      check(
        document.querySelector(".kpi-val")?.textContent === "128.0K",
        "Usage did not show the fresh total immediately",
      );
      check(
        document.querySelector('.dash-artifacts[aria-busy="true"]'),
        "Files settled before their request completed",
      );
      release(pendingArtifacts);
      await wait(
        () => document.querySelectorAll("button.dash-art").length === 3,
        "Files did not replace their placeholder",
      );
    } else if (scenario === "usage-first") {
      release(pendingUsage);
      await wait(
        () => document.querySelector(".kpi-val")?.textContent === "128.0K",
        "Ready usage waited for activity",
      );
      check(
        activitySkeleton() && document.querySelector('.kpi-taskboard[aria-busy="true"]'),
        "Pending activity or task board lacks a placeholder",
      );
      release(pendingSummary);
      release(pendingArtifacts);
      await wait(
        () => document.querySelector(".dash-run-name") && document.querySelector("button.dash-art"),
        "Activity or files did not settle",
      );
    } else {
      releaseAll();
      await wait(
        () => !pageSkeleton() && document.querySelectorAll(".kpi").length === 3,
        "Summary did not replace the skeleton",
      );
    }
    if (scenario === "stale") {
      await wait(
        () => document.querySelector(".dash-run-name")?.textContent === "Daily report 1",
        "New snapshot did not replace expired disk data",
      );
      const realNow = Date.now;
      Date.now = () => realNow() + 120_000;
      mode = "refreshed";
      mountDashboard(1);
      await wait(
        () => allRequested() && pageSkeleton(),
        "Re-entry did not expire the in-memory snapshot",
      );
      check(
        !document.querySelector("button.dash-run"),
        "Re-entry rendered old activity before the new read",
      );
      releaseAll();
      await wait(
        () => document.querySelector(".dash-run-name")?.textContent === "Updated report 1",
        "Re-entry did not reveal new activity",
      );
    }
    if (scenario === "unavailable")
      check(
        !document.querySelector('.kpi[aria-busy="true"]'),
        "Unavailable usage is not an in-flight load",
      );
    if (scenario === "filter") {
      const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (element) => element.textContent === i18n.t("dashboard.filterCron"),
      )!;
      tab.click();
      await wait(
        () => activitySkeleton() && pendingActivities.length > 0,
        "Empty filtered request needs activity skeleton",
      );
      check(
        getComputedStyle(activitySkeleton()!).pointerEvents === "none",
        "Loading rows must not imply click actions",
      );
      check(
        !document.querySelector(".dash-activity-scroll .dash-empty"),
        "Filter load falsely reports empty",
      );
      release(pendingActivities);
      await wait(
        () => !activitySkeleton() && document.querySelector(".dash-activity-scroll .dash-empty"),
        "Filter empty state did not settle",
      );
    }
    if (["cold", "cache"].includes(scenario)) {
      await settle();
      const after = boxes();
      check(
        Math.abs(
          (document.querySelector(".dash-feed-head")?.getBoundingClientRect().height || 0) -
            (feedHeaderHeight || 0),
        ) <= 1,
        "Activity filters changed the header height on reveal",
      );
      // The grid and three metric cards reserve their final space at every breakpoint.
      for (let index = 0; index < 3; index++)
        for (const key of ["x", "y", "width", "height"] as const) {
          check(
            Math.abs(before[index][key] - after[index][key]) <= 1,
            `Metric card moved on reveal: ${index} ${key}`,
          );
        }
      if (innerWidth > 900)
        check(Math.abs(before[3].height - after[3].height) <= 1, "Two-column area moved on reveal");
      const refresh = runPageRefresh("/dashboard");
      await wait(allRequested, "Refresh did not request each section");
      check(
        !pageSkeleton() && document.querySelectorAll(".dash-art").length === 3,
        "Background refresh hid existing data",
      );
      mode = "failed";
      releaseAll();
      await refresh;
      await wait(() => document.querySelector(".dash-error"), "Refresh error missing");
      check(
        !pageSkeleton() && document.querySelectorAll(".dash-art").length === 3,
        "Refresh error discarded existing data",
      );
    }
  }
  await settle();
  verifyLayout();
  check(!state.fixtureError, state.fixtureError);
  return {
    scenario,
    language,
    theme,
    width: innerWidth,
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    loadingSettled: !pageSkeleton(),
    preservedLayout: true,
    noWrites: true,
  };
};

state.showWatchActivity = async () => {
  await wait(allRequested, "Dashboard did not request its data");
  releaseAll();
  const button = () =>
    document.querySelector<HTMLButtonElement>('button.dash-run[aria-haspopup="dialog"]');
  await wait(button, "Published watch message is missing");
  const summary = button()!.querySelector<HTMLElement>(".dash-run-summary")!;
  const styles = getComputedStyle(summary);
  const lineHeight = Number.parseFloat(styles.lineHeight);
  check(
    styles.webkitLineClamp === "2" &&
      summary.scrollHeight > summary.clientHeight &&
      summary.clientHeight <= lineHeight * 2 + 1,
    "The watch preview must clamp to two lines",
  );
  check(
    summary.textContent?.startsWith("项目筹备组") && !summary.textContent.includes("https://"),
    "Watch preview must show readable message text",
  );
  check(button()?.textContent?.includes("帮你盯"), "The watch uses its Chinese product name");
  check(
    document.querySelector(".dash-section-count")?.textContent === "2",
    "Activity count must exclude the undelivered watch",
  );
  check(
    !document.body.textContent?.includes("未发出消息的守望"),
    "An older hit-only row was displayed",
  );
  await settle();
};

state.openWatchActivity = async () => {
  document.querySelector<HTMLButtonElement>('button.dash-run[aria-haspopup="dialog"]')!.click();
  const dialog = () => document.querySelector('[role="dialog"]');
  await wait(
    () => dialog()?.textContent?.includes("后续安排"),
    "The watch popup must show the full delivered message",
  );
  check(
    dialog()
      ?.querySelector('a[href="https://mail.google.com/mail/u/0/"]')
      ?.textContent?.includes("打开邮件"),
    "The delivered message link must render in the popup",
  );
  check(
    !dialog()?.textContent?.includes("条件守望"),
    "Legacy delivery headings must not leak into the activity view",
  );
  checkWatchReportCard(dialog()!);
  await wait(
    () => getComputedStyle(dialog()!).opacity === "1",
    "Watch popup did not finish opening",
  );
  await settle();
};

function checkWatchReportCard(dialog: Element) {
  const card = dialog.querySelector(".cron-delivery-md")?.closest("section");
  check(
    card && getComputedStyle(card).backgroundColor === "rgb(255, 255, 255)",
    "Watch text must sit inside the same white card as a scheduled task report",
  );
}

state.showImmersiveWatchActivity = async () => {
  root.render(
    <div style={{ position: "relative", flex: 1, background: "#25282d" }}>
      <ImmersiveActivityView />
    </div>,
  );
  const button = () =>
    document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]:not(.dash-run)');
  await wait(button, "Published watch message is missing from immersive activity");
  check(
    button()?.textContent?.includes("项目筹备组") &&
      !document.body.textContent?.includes("未发出消息的守望"),
    "Immersive activity must show only the delivered watch message",
  );
  button()!.click();
  const dialog = () => document.querySelector('[role="dialog"]');
  await wait(
    () =>
      dialog()?.textContent?.includes("后续安排") && getComputedStyle(dialog()!).opacity === "1",
    "Immersive watch popup must show the full delivered message",
  );
  checkWatchReportCard(dialog()!);
  await settle();
};
