"use strict";
const { scrolled } = require("./desktop-companion-vision");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const {
  sameWindow,
  preferredPlan,
  followClick,
  navigation,
  wantsPoint,
  namedControl,
  failureReport,
} = require("./core/companion-intent");
function visiblePoint(image) {
  const [x, y, w, h] = image.frame;
  const [px, py] = image.labelPoint ?? [];
  return px >= x && py >= y && px < x + w && py < y + h;
}
const { validOptions, validProposal, providers } = require("./core/companion-actions");

const agentKey = (agent) => JSON.stringify([agent.backendId, agent.profileId]);
const fail = () => {
  throw Object.assign(new Error("Companion action expired"), { code: "COMPANION_STALE" });
};
function createActions({
  BrowserWindow,
  configStore,
  registry,
  current,
  zh,
  notify,
  trace = () => {},
}) {
  let marker, timer;
  function options(agent, model) {
    if (!agent || !providers.includes(model)) return undefined;
    const { direct } = configStore.read().companion;
    const key = agentKey(agent);
    return {
      agent: key,
      model,
      enabled:
        validOptions(direct) && direct.agent === key && direct.model === model && direct.enabled,
    };
  }
  function clearMarker() {
    clearTimeout(timer);
    if (marker && !marker.isDestroyed()) marker.destroy();
    marker = null;
  }
  async function point(coords, frame, signal) {
    const [x, y, w, h] = frame;
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) fail();
    clearMarker();
    const label = [coords.step && String(coords.step), coords.label].filter(Boolean).join(" · ");
    const extra = label && w > 340 ? Math.min(150, 42 + Array.from(label).length * 14) : 0;
    const left = coords.x > 500;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const view = (marker = new BrowserWindow({
      show: false,
      transparent: true,
      frame: false,
      width: 60 + extra,
      height: 60,
      x: Math.round(x + (w * coords.x) / 1000 - 30 - (left ? extra : 0)),
      y: Math.round(y + (h * coords.y) / 1000 - 30),
      focusable: false,
      resizable: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "companion-pointer",
      },
    }));
    view.setIgnoreMouseEvents(true);
    view.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    const html =
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
      "<style>body{margin:0;display:flex;align-items:center;height:60px;flex-direction:" +
      (left ? "row-reverse" : "row") +
      "}" +
      "i{flex:none;margin:10px;border-radius:50%;width:34px;height:34px;border:3px solid #00ac88;box-shadow:0 0 0 2px white,0 2px 8px #0005;background:#13c5ac1a}" +
      "b{background:#142730;color:white;padding:6px 9px;font:600 13px system-ui;border-radius:8px;position:relative;max-width:calc(100% - 88px)}" +
      "span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      'b:before{content:"";width:9px;height:9px;position:absolute;top:calc(50% - 4.5px);background:inherit;transform:rotate(45deg);' +
      (left ? "right" : "left") +
      ":-4px}</style><i></i>" +
      (extra
        ? "<b><span>" +
          label.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
          "</span></b>"
        : "");
    try {
      await view.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
      if (marker !== view || signal.aborted) fail();
      view.showInactive();
      timer = setTimeout(clearMarker, 5200);
      return { status: "pointed" };
    } catch (error) {
      if (marker === view) clearMarker();
      throw error;
    }
  }
  function bind(chat, turn, direct) {
    if (!direct?.enabled) return;
    const binding = { ...chat.target, sessionKey: chat.sessionKey };
    return async (name, args, question, signal, step) => {
      const readOnly = [
        "observe_screen",
        "recall_memory",
        "search_companion",
        "web_search",
      ].includes(name);
      const check = () => {
        if (
          signal.aborted ||
          !current(chat, turn) ||
          (!turn.captured && !(turn.skippedFrame && readOnly)) ||
          turn.delegated ||
          chat.realtime !== direct.model ||
          direct.agent !== agentKey(chat.target) ||
          !options(chat.target, chat.realtime)?.enabled
        )
          fail();
      };
      check();
      const request = { question, model: direct.model };
      if (name === "observe_screen") {
        if (!turn.refreshScreen) fail();
        const image = await turn.refreshScreen();
        check();
        return { ...image.context, refreshed: true };
      }
      if (name === "point_on_screen") {
        const { focus } = turn.captured;
        const previous = chat.lastControl;
        const target =
          namedControl(question) ||
          (previous &&
            previous.expires > Date.now() &&
            sameWindow(focus, previous.focus) &&
            wantsPoint(question) &&
            previous.target);
        let frame = turn.captured;
        if (target && turn.refreshScreen && focus) {
          const fresh = await turn.refreshScreen(target, { guide: true });
          check();
          if (!sameWindow(focus, fresh.focus)) return { status: "changed" };
          if (visiblePoint(fresh)) {
            frame = fresh;
            const [left, top, w, h] = frame.frame;
            args = {
              ...args,
              x: Math.round((1000 * (frame.labelPoint[0] - left)) / w),
              y: Math.round((1000 * (frame.labelPoint[1] - top)) / h),
            };
            trace({ turnId: turn.id, stage: "marker", status: "unique_label" });
          }
        }
        if (!args) return { status: "not_found" };
        if (focus && turn.verifyFocus && !(await turn.verifyFocus(focus))) {
          trace({ turnId: turn.id, stage: "marker", status: "changed" });
          return { status: "changed" };
        }
        check();
        const label = target || (args.label && question.includes(args.label) ? args.label : "");
        const result = await point({ ...args, label }, frame.frame, signal);
        trace({ turnId: turn.id, stage: "marker", status: result.status });
        // Remember a user-named control, never model-supplied coordinates.
        if (focus && target) chat.lastControl = { focus, target, expires: Date.now() + 60000 };
        return {
          ...result,
          region:
            (args.y < 333 ? "upper" : args.y > 667 ? "lower" : "middle") +
            " " +
            (args.x < 333 ? "left" : args.x > 667 ? "right" : "center"),
          instruction:
            "The marker is visible in this region. Explain the next step at the circle. Do not guess another location.",
        };
      }
      if (name === "web_search") {
        const result = await registry.companionAction(
          binding,
          { method: "lookup", request: { ...request, source: "web" } },
          signal,
        );
        check();
        return result;
      }
      if (name === "recall_memory" || name === "search_companion") {
        if (!chat.agentContext) fail();
        const result = await registry.companionAction(
          binding,
          {
            method: "lookup",
            request: { ...request, source: name === "recall_memory" ? "memory" : "history" },
          },
          signal,
        );
        check();
        return result;
      }
      if (name !== "desktop" || !validProposal(args)) fail();
      const { focus, browser } = turn.captured;
      const operationId = randomUUID();
      const start = performance.now();
      const log = (stage, status, completed, verification, id = operationId) =>
        trace({
          turnId: turn.id,
          operationId: id,
          stage,
          status,
          completed,
          verification,
          steps: args.steps.map((s) => s.action),
          elapsedMs: performance.now() - start,
        });
      const previous = step?.number > 1 && turn.receipt ? turn.receipt + "\n" : "";
      const stop = (status, cn, en) => {
        turn.incomplete = true;
        turn.receipt = previous + (zh() ? cn : en);
        turn.showReceipt?.();
        log("target", status, 0);
        return { status, completed: 0 };
      };
      if (step && !sameWindow(step.focus, focus))
        return stop(
          "changed",
          "窗口已切换，后续步骤已停止。",
          "Window changed. Remaining steps stopped.",
        );
      if (chat.job)
        return stop(
          "busy",
          "助理正在后台执行任务，未同时操作电脑。",
          "A task is using the desktop. No additional input sent.",
        );
      const writes = args.steps.some((s) => s.action !== "inspect");
      if (writes) {
        if (wantsPoint(question) || failureReport(question)) fail();
        const preferred = preferredPlan(question, turn.captured, chat.lastControl);
        if (followClick(question) && !preferred)
          return stop(
            "changed",
            "没有可复用的同窗口目标，请指出要点的控件。",
            "No matching control in this window.",
          );
        if (preferred) args = preferred;
      }
      const first = args.steps[0];
      const destination =
        first.action === "navigate" && navigation(question, !!browser && browser === focus?.id);
      if (
        first.action === "navigate" &&
        !destination &&
        namedControl(question) &&
        namedControl(question) === chat.lastControl?.target &&
        sameWindow(focus, chat.lastControl.focus) &&
        chat.lastControl.expires > Date.now()
      ) {
        return stop(
          "unavailable",
          "没听清前半句。你是说刚才窗口里的「" + chat.lastControl.target + "」吗？",
          "Did you mean the same control in this window?",
        );
      }
      if (first.action === "navigate" && (!destination || !browser))
        return stop(
          "unavailable",
          "未识别到明确的网址或浏览器搜索词。",
          "No explicit browser destination.",
        );
      if (
        chat.windowSource &&
        (!focus ||
          first.action === "launch" ||
          destination ||
          !["@current", focus.id].includes(args.app))
      ) {
        return stop(
          "changed",
          "当前只共享一个窗口，未操作其他应用。",
          "Only the shared window can receive input.",
        );
      }
      const target = destination
        ? browser
        : args.app === "@current"
          ? focus?.id
          : args.app === "@browser"
            ? browser
            : args.app;
      if (
        turn.captured.ownWindow &&
        writes &&
        !destination &&
        first.action !== "launch" &&
        (args.app === "@current" || !question.toLowerCase().includes(args.app.toLowerCase()))
      ) {
        return stop(
          "changed",
          "当前是助理自己的窗口，未操作后面的应用。",
          "The assistant window is in front. No input sent.",
        );
      }
      // The service also resolves localized app names. Only it can tell
      // whether a named app and the captured window have the same owner.
      const pin = first.action !== "launch" ? focus : undefined;
      log("resolve", "started", 0);
      const app =
        target &&
        (await registry.companionAction(
          binding,
          {
            method: "resolve",
            request: {
              ...request,
              plan: { ...args, app: target },
              operationId,
              ...(pin && { focus: pin }),
              ...(destination && { browser }),
            },
          },
          signal,
        ));
      check();
      if (!app) {
        return stop(
          "unavailable",
          "未能确定目标应用，请说出具体应用名。",
          "I couldn't identify the app. Please name it.",
        );
      }
      const pinned = pin && pin.id === app.id;
      if (
        writes &&
        !destination &&
        first.action !== "launch" &&
        !pinned &&
        !question.toLowerCase().includes(app.name.toLowerCase()) &&
        !question.toLowerCase().includes(args.app.toLowerCase())
      ) {
        return stop(
          "changed",
          "画面和操作目标不一致，已停止。",
          "The requested window does not match the display.",
        );
      }
      if (writes) {
        if (first.key !== "cmd+z" || !sameWindow(pin, chat.lastControl?.focus))
          delete chat.lastControl;
        if (
          pinned &&
          first.action === "click" &&
          (first.target === "@close" || question.includes(first.target) || followClick(question))
        )
          chat.lastControl = { focus: pin, target: first.target, expires: Date.now() + 60000 };
      }
      const plan = { ...args, app: app.id };
      turn.executing = app.name;
      turn.receipt =
        previous +
        app.name +
        (zh() ? " · 操作已中断，请核对结果。" : " · Interrupted, check the result.");
      notify();
      try {
        const execute = async (id) => {
          if (pinned && turn.verifyFocus && !(await turn.verifyFocus(pin)))
            return { status: "changed", completed: 0 };
          check();
          const result = await registry.companionAction(
            binding,
            { method: "execute", request: { ...request, plan, operationId: id } },
            signal,
          );
          log("execute", result.status, result.completed, undefined, id);
          return result;
        };
        let outcome = await execute(operationId);
        check();
        // Only an absent first label, with zero attempted inputs, can fall
        // back to local OCR. Never repeat a partial or uncertain operation.
        if (
          outcome.status === "not_found" &&
          outcome.completed === 0 &&
          turn.refreshScreen &&
          pin?.id === app.id
        ) {
          const fresh = await turn.refreshScreen(plan.steps[0].target);
          check();
          if (!sameWindow(pin, fresh.focus)) outcome = { status: "changed", completed: 0 };
          else if (visiblePoint(fresh)) {
            const id = randomUUID();
            log(
              "recheck",
              first.target === "@close" ? "window_button" : "unique_label",
              0,
              undefined,
              id,
            );
            const bound = await registry.companionAction(
              binding,
              {
                method: "resolve",
                request: {
                  ...request,
                  plan,
                  operationId: id,
                  focus: pin,
                  labelPoint: fresh.labelPoint,
                },
              },
              signal,
            );
            check();
            if (bound?.id !== app.id) fail();
            outcome = await execute(id);
            check();
          }
        }
        let detail = "";
        if (outcome.status === "dispatched" && turn.refreshScreen) {
          turn.receipt =
            previous +
            app.name +
            (zh() ? " · 已发出操作，结果待核实" : " · Input dispatched, result unverified");
          const before = turn.captured,
            last = plan.steps.at(-1);
          const closing = last.target === "@close";
          let after,
            result = "unverified";
          // Re-observe delayed transitions, never replay the input.
          const waits =
            destination || closing || last.action === "launch"
              ? [180, 450, 850]
              : last.action === "scroll"
                ? [120, 240]
                : [180];
          for (const wait of waits) {
            await delay(wait, undefined, { signal });
            check();
            const label = destination
              ? destination.label
              : last.action === "type"
                ? last.text
                : undefined;
            after = await turn.refreshScreen(label, {
              ...(pin && { watch: pin }),
              ...(destination && { expectURL: destination.url }),
            });
            check();
            const front = after.focus?.id === app.id;
            const same = sameWindow(pin, after.focus);
            if (closing && after.windowVisible === false) result = "window_gone";
            else if (
              last.action === "scroll" &&
              same &&
              front &&
              scrolled(before, after, last.direction)
            )
              result = "scroll_observed";
            else if (destination && front && after.urlMatched) result = "url_matched";
            else if (
              destination &&
              front &&
              after.windows?.[0]?.title?.toLowerCase().includes(destination.label.toLowerCase()) &&
              after.windows[0].title !== before.windows?.[0]?.title
            )
              result = "title_matched";
            else if (last.action === "launch" && front) result = "app_frontmost";
            else if (last.action === "type" && front && (!pin || same) && visiblePoint(after))
              result = "text_visible";
            else if (
              last.action === "click" &&
              !closing &&
              same &&
              after.windows?.[0]?.title &&
              before.windows?.[0]?.title &&
              after.windows[0].title !== before.windows[0].title
            )
              result = "title_changed";
            if (result !== "unverified") break;
          }
          const changed = after.data !== before.data;
          outcome = { ...outcome, observation: { ...after.context, changed, result } };
          detail =
            result === "app_frontmost"
              ? zh()
                ? "，应用已在前台"
                : ", app in front"
              : result === "scroll_observed"
                ? zh()
                  ? "，已核对滚动方向"
                  : ", scrolling direction verified"
                : result === "window_gone"
                  ? zh()
                    ? "，原窗口已不在屏幕上"
                    : ", original window no longer visible"
                  : result === "url_matched"
                    ? zh()
                      ? "，已核对目标网址"
                      : ", destination URL verified"
                    : result === "title_matched"
                      ? zh()
                        ? "，新页面标题与请求相符"
                        : ", new title matches the request"
                      : result === "title_changed"
                        ? zh()
                          ? "，当前窗口标题已变化"
                          : ", window title changed"
                        : result === "text_visible"
                          ? zh()
                            ? "，画面上已看到输入文字"
                            : ", text visible"
                          : destination
                            ? zh()
                              ? "，未能核实目标网页"
                              : ", destination page unverified"
                            : changed
                              ? zh()
                                ? "，画面有变化，结果待核实"
                                : ", screen changed, result unverified"
                              : zh()
                                ? "，结果待核实"
                                : ", result unverified";
        }
        const count = outcome.completed;
        turn.incomplete =
          !["read", "dispatched"].includes(outcome.status) ||
          outcome.observation?.result === "unverified";
        const status =
          outcome.status === "dispatched"
            ? (zh() ? "已发出操作" : "Input dispatched") + detail
            : outcome.status === "read"
              ? zh()
                ? "已查看控件"
                : "Controls inspected"
              : outcome.status === "not_found"
                ? zh()
                  ? "当前窗口未找到目标控件"
                  : "Control not found in this window"
                : outcome.status === "ambiguous"
                  ? zh()
                    ? "未找到唯一目标，已停止"
                    : "Stopped, no unique target"
                  : outcome.status === "unknown"
                    ? zh()
                      ? "第 " + (count + 1) + " 步可能已发出，未重复执行"
                      : "Step " + (count + 1) + " may have run. No retry"
                    : outcome.status === "stopped"
                      ? zh()
                        ? "执行第 " + (count + 1) + " 步前已停止"
                        : "Stopped before step " + (count + 1)
                      : outcome.status === "permission"
                        ? zh()
                          ? "请在系统设置中允许辅助功能和屏幕录制"
                          : "Allow Accessibility and Screen Recording in System Settings"
                        : outcome.status === "denied"
                          ? zh()
                            ? "请检查当前助理的电脑操作权限"
                            : "Check the agent’s desktop permissions"
                          : outcome.status === "changed"
                            ? zh()
                              ? "目标窗口已变化，已停止"
                              : "Stopped, window changed"
                            : outcome.status === "unavailable"
                              ? zh()
                                ? "应用或窗口不可用"
                                : "App or window unavailable"
                              : zh()
                                ? "已停止，请核对结果"
                                : "Stopped, check the result";
        const task =
          first.target === "@close"
            ? zh()
              ? "关闭窗口"
              : "Close window"
            : first.key === "cmd+z"
              ? zh()
                ? "撤销"
                : "Undo"
              : first.key === "cmd+r"
                ? zh()
                  ? "刷新"
                  : "Refresh"
                : first.action === "scroll"
                  ? zh()
                    ? "滚动"
                    : "Scroll"
                  : destination
                    ? zh()
                      ? "网页导航"
                      : "Navigate"
                    : "";
        const detailLine = [app.name, task, status].filter(Boolean).join(" · ");
        turn.receipt = step
          ? previous + step.number + " · " + detailLine
          : detailLine + " (" + count + "/" + args.steps.length + ")";
        log("result", outcome.status, count, outcome.observation?.result);
        turn.showReceipt?.();
        return outcome;
      } catch (error) {
        log("result", signal.aborted ? "canceled" : "interrupted");
        throw error;
      } finally {
        turn.executing = null;
        notify();
      }
    };
  }
  return { bind, options, clearMarker };
}
module.exports = { createActions };
