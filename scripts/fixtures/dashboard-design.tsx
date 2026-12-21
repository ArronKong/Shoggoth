// Actual Dashboard, design editor, components, API client and storage. Only transport responses are fixtures.
// Two real tool-free Codex replies to synthetic briefs, replayed offline.
import replies from "./dashboard-design-replies.json";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import DashboardPage from "../../app/manage-ui/src/pages/DashboardPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import { NavigationGuardProvider } from "../../app/manage-ui/src/lib/navigation-guard";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import { readDesign } from "../../app/manage-ui/src/pages/dashboard/design/designState";
import i18n from "../../app/manage-ui/src/i18n";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

const state = window as any;
const check = (ok: unknown, label: string) => {
  if (!ok) throw Error(label);
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();
const backend = FALLBACK_BACKEND_DESCRIPTORS.find((b) => b.surfaces.dashboardRuns)!;
const agents = ["小墨", "星野", "白露", "小满", "阿青", "可可"].map((name, index) => ({
  id: "assistant" + index,
  backendId: backend.id,
  name,
  isDefault: index === 0,
}));
const totals = [67400, 93600, 58700, 147500, 108900, 86200, 128400];
const daily = totals.map((totalTokens, i) => ({
  date: "2026-12-" + (13 + i),
  totalTokens,
  totalCost: [2.41, 4.62, 2.17, 5.91, 3.9, 3.24, 4.86][i],
}));
const activity = [
  ["产品设计周报", "整理了本周的设计进展和 3 个待确认问题。"],
  ["检查新版本反馈", "新增 12 条反馈，集中在导航和快捷操作。"],
  ["每日灵感整理", "已将记录按项目分组，整理为一份清单。"],
  ["同步项目进度", "设计评审材料已准备好，等待确认。"],
  ["整理会议纪要", "已归纳关键结论并提取后续行动。"],
];
const summary = {
  generatedAt: now,
  sinceMs: new Date().setHours(0, 0, 0, 0),
  status: [{ id: backend.id, name: backend.name }],
  runs: [],
  usage: [
    { backend: backend.id, availability: "complete", today: daily.at(-1), yesterday: daily.at(-2) },
  ],
  trends: [{ daily }],
  taskStats: {
    total: { ok: 26, error: 1 },
    byKind: {},
    complete: true,
    byAgent: agents.map((a, i) => ({
      backendId: backend.id,
      agentId: a.id,
      ok: [9, 6, 5, 3, 2, 1][i],
      error: 0,
    })),
  },
  activityPage: {
    items: activity.map(([title, summary], i) => ({
      id: "entry-" + i,
      kind: "cron",
      title,
      summary,
      backendId: backend.id,
      occurredAt: now - (i * 37 + 2) * 60000,
      severity: "success",
      agentId: agents[i].id,
      run: {
        backendId: backend.id,
        status: "ok",
        jobName: title,
        summary,
        jobId: "job-" + i,
        runId: "run-" + i,
      },
    })),
    hasMore: false,
    degradedSources: [],
  },
  artifacts: [
    {
      backend: backend.id,
      supported: true,
      items: ["产品设计周报.pdf", "用户反馈整理.xlsx", "版本发布计划.md", "设计评审纪要.txt"].map(
        (name, i) => ({
          path: "/tmp/" + name,
          name,
          area: "workspace",
          kind: "doc",
          mtimeMs: now - (3 + i * 23) * 60000,
          size: 1423720 / (i + 1),
        }),
      ),
    },
  ],
};
const [first, second] = replies;
const request1 = first.request,
  request2 = second.request;
const calls: any[] = [];
let scenario = "generate",
  aborted = false;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
state.fetch = async (input: string, init: RequestInit = {}) => {
  const url = new URL(input, location.href);
  if (url.pathname === "/__api/dashboard/design") {
    const params = JSON.parse(String(init.body));
    calls.push(params);
    check(
      init.method === "POST" &&
        url.searchParams.get("backend") === backend.id &&
        params.agentId === agents[0].id,
      "agent ownership",
    );
    check(
      !String(init.body).includes("产品设计周报") && !String(init.body).includes("128400"),
      "no live rows sent",
    );
    if (scenario === "wait")
      return new Promise((_, reject) =>
        init.signal!.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("canceled"));
        }),
      );
    if (scenario === "bad")
      return json({
        text: JSON.stringify({ reply: "bad", page: { ...first.page, style: "arbitrary" } }),
      });
    if (scenario === "error") return json({ code: "DASHBOARD_DESIGN_BUSY" }, 409);
    const { page, reply } = params.request === request1 ? first : second;
    const answer = { page, reply };
    await pause(80);
    return json({ text: JSON.stringify(answer) });
  }
  if (init.method && init.method !== "GET") throw Error("Unexpected fixture write " + input);
  switch (url.pathname) {
    case "/__api/config":
      return json({ config: { locale: "zh-CN", disabledBackends: [] } });
    case "/__api/backends":
      return json({
        backends: [{ ...backend, surfaces: { ...backend.surfaces, dashboardDesign: true } }],
      });
    case "/__api/agents":
      return json({ agents });
    case "/__api/dashboard/live":
      return json({ generatedAt: now, running: [], approvals: [] });
    case "/__api/dashboard/activities":
      return json(summary.activityPage);
    case "/__api/dashboard":
      return json({ summary });
    default:
      return json({});
  }
};
await i18n.changeLanguage("zh-CN");
document.documentElement.dataset.theme = "light";
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <NavigationGuardProvider>
      <UiProvider>
        <DashboardPage />
      </UiProvider>
    </NavigationGuardProvider>
  </HashRouter>,
);
const query = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
  );
const wait = async (predicate: () => unknown, label: string) => {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > 4000) throw Error("Timeout: " + label);
    await pause(20);
  }
};
const click = async (name: string) => {
  await wait(() => button(name) && !button(name)!.disabled, name);
  button(name)!.click();
  await pause(45);
};
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
async function submit(prompt: string) {
  type(query<HTMLTextAreaElement>("textarea")!, prompt);
  await click("发送");
}
const checked = () => query<HTMLInputElement>('input[type="checkbox"]')?.checked;
const heading = () => query("h1")?.textContent;
const canvas = () => query("[data-dashboard-design]");
const trend = () => query('[data-ds="UsageTrend"]');
state.designScene = async (name: string) => {
  switch (name) {
    case "default":
      await wait(() => query(".dash-art") && button("自定义"), "default Dashboard");
      break;
    case "editor":
      await click("自定义");
      await wait(() => canvas() && button("选择助理"), "editor");
      break;
    case "first":
      await submit(request1);
      await wait(() => !!query('[data-ds="Checklist"]'), "checklist");
      query('input[type="checkbox"]')!.click();
      await pause(50);
      check(checked(), "interactive check");
      break;
    case "refined": {
      const input = query<HTMLTextAreaElement>("textarea")!;
      type(input, request2);
      await pause(20);
      const enter = (extra: KeyboardEventInit = {}) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...extra }),
        );
      enter({ isComposing: true });
      enter({ shiftKey: true });
      check(calls.length === 1, "IME and Shift+Enter do not submit");
      enter();
      await wait(trend, "trend");
      check(checked(), "check survived revision");
      check(
        calls[1].current.title === first.page.title && calls[1].history[0].request === request1,
        "follow-up context",
      );
      await click("撤销");
      check(!trend(), "undo");
      await click("重做");
      check(trend(), "redo");
      break;
    }
    case "layout":
      await click("调整布局");
      await wait(() => query("input.field-input"), "layout name");
      break;
    case "applied":
      type(query<HTMLInputElement>("input.field-input")!, "今日工作台 · 产品");
      await click("更新预览");
      await wait(() => !query('[role="dialog"]'), "dialog close");
      await click("应用到总览");
      await wait(() => heading() === "今日工作台 · 产品" && trend(), "apply");
      check(checked(), "checks applied");
      break;
    case "reopened":
      await wait(() => trend() && query(".dash-run"), "persisted page");
      check(checked() && calls.length === 0, "reload without generation");
      await click("默认");
      check(!trend(), "default switch");
      await click("我的页面");
      check(trend() && checked(), "custom switch");
      break;
    case "manual": {
      await click("编辑页面");
      await click("调整布局");
      await wait(() => query('[role="dialog"] [value="cost"]'), "layout controls");
      query('[role="dialog"] [value="cost"]')!.click();
      query('[role="dialog"] [value="cron"]')!.click();
      await wait(
        () =>
          query('[role="dialog"] [value="cost"][aria-selected="true"]') &&
          query('[role="dialog"] [value="cron"][aria-selected="true"]'),
        "both selected in layout",
      );
      await click("添加卡片");
      const findNote = () =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
          (el) => el.textContent === "便签",
        );
      await wait(findNote, "note option");
      findNote()!.click();
      await wait(() => button("移除 便签"), "added note to row");
      await click("更新预览");
      await wait(() => !query('[role="dialog"]'), "manual settings");
      const draft = readDesign()!.versions.at(-1)!.page;
      check(
        draft.sections[0].components.length === 3 && query('[data-ds="Note"]'),
        "same row addition",
      );
      check(
        query('[data-ds="UsageTrend"] [value="cost"][aria-selected="true"]') &&
          query('[data-ds="ActivityFeed"] [value="cron"][aria-selected="true"]'),
        "selected defaults",
      );
      check(calls.length === 0, "no model needed for layout");
      await click("撤销");
      await click("退出编辑");
      break;
    }
    case "restore": {
      await click("编辑页面");
      await wait(() => button("选择助理"), "editing saved version");
      check(checked(), "latest checked state");
      await click("从布局开始 +");
      const usageLayout = Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.startsWith("用量分析"),
      );
      usageLayout!.click();
      await pause(80);
      check(!checked() && query('[data-ds="Shortcuts"]'), "layout replaces checklist");
      await click("撤销");
      check(checked(), "undo restores checks");
      await click("重做");
      await click("调整布局");
      await click("恢复已应用版本");
      await wait(() => !query('[role="dialog"]'), "restore closes dialog");
      check(checked(), "restore applied version preserves checks");
      await click("退出编辑");
      query('input[type="checkbox"]')!.click();
      await pause(50);
      check(!checked(), "check cleared");
      break;
    }
    case "errors":
      await click("编辑页面");
      await wait(() => button("选择助理"), "editing saved version");
      check(!checked(), "latest checked state");
      scenario = "bad";
      await submit("非法返回");
      await wait(() => button("重试"), "invalid response");
      check(
        trend() && readDesign()?.applied?.title === "今日工作台 · 产品",
        "bad spec did not overwrite active",
      );
      scenario = "wait";
      await click("重试");
      await click("停止生成");
      await wait(() => aborted, "abort transport");
      scenario = "error";
      await submit("失败演示");
      await wait(() => button("重试"), "service unavailable");
      break;
    case "narrow":
      document.documentElement.dataset.theme = "dark";
      await i18n.changeLanguage("en");
      await click("Preview");
      await pause(80);
      check(trend()!.offsetWidth > 0, "visible compact screen");
      break;
    case "compact":
      await click("Edit layout");
      await wait(() => query("input.field-input"), "compact layout");
      type(query<HTMLInputElement>("input.field-input")!, "Working".repeat(6));
      await click("Update preview");
      await wait(() => !query('[role="dialog"]'), "compact preview");
      await click("Apply dashboard");
      await wait(() => heading() === "Working".repeat(6), "long title");
      check(query("h1")!.scrollWidth <= query("h1")!.clientWidth, "long title wrapped");
      break;
    case "reset":
      await i18n.changeLanguage("zh-CN");
      await click("编辑页面");
      await click("预览");
      await click("调整布局");
      await click("清除自定义页面");
      await click("清除");
      await wait(() => button("自定义") && !canvas(), "reset");
      check(readDesign()?.versions.length === 0, "local state cleared");
      break;
    default:
      throw Error(name);
  }
  await pause(425);
  for (const el of document.querySelectorAll<HTMLElement>(
    ".dashboard-page,[data-dashboard-design],[data-section]",
  )) {
    check(el.scrollWidth <= el.clientWidth + 1, name + " overflow " + el.className);
  }
};
