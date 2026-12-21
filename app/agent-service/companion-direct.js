"use strict";
const { serviceError } = require("./security");
const { setTimeout: delay } = require("node:timers/promises");
const { createHash } = require("node:crypto");
const { localDate, needsCurrentSources, maySearch } = require("../core/companion-search");
const { publicUrl } = require("./web-service");
const { navigation, sameWindow } = require("../core/companion-intent");
const { execFile } = require("node:child_process");
const {
  validPlan,
  validProposal,
  validOptions,
  string,
  application,
  only,
} = require("../core/companion-actions");
const { checkedVoiceText, terms } = require("../desktop-companion-context");

const methods = new Set(["companion.resolve", "companion.execute", "companion.lookup"]);
const states = [
  "dispatched",
  "read",
  "unknown",
  "unavailable",
  "ambiguous",
  "not_found",
  "changed",
  "stopped",
  "denied",
  "permission",
];
const fail = (code = "COMPANION_INVALID") => {
  throw serviceError(code, "Companion action unavailable");
};
const entries = (list) =>
  Array.isArray(list) && list.length <= 30 && list.every((row) => string(row, 380));
function validResponse(method, value) {
  if (method === "companion.resolve") return value === null || application(value);
  if (method === "companion.lookup")
    return (
      (entries(value) && value.length <= 4) ||
      (only(value, ["sources", "excerpt", "untrusted"]) &&
        value.untrusted === true &&
        typeof value.excerpt === "string" &&
        value.excerpt.length <= 3500 &&
        Array.isArray(value.sources) &&
        value.sources.length <= 4 &&
        value.sources.every(
          (s) =>
            only(s, ["title", "url"]) &&
            string(s.title, 160) &&
            string(s.url, 512) &&
            /^https?:\/\//.test(s.url),
        ))
    );
  return (
    method === "companion.execute" &&
    only(value, ["status", "completed", "controls"]) &&
    states.includes(value.status) &&
    Number.isInteger(value.completed) &&
    value.completed >= 0 &&
    value.completed <= 5 &&
    (value.controls === undefined || entries(value.controls))
  );
}
const normalize = (text) => text.normalize("NFKC").trim().toLowerCase();
const homeLabels = ["主页", "首页", "主页面", "回到主页", "返回首页", "home", "go to home page"];
const alternateLabels = (target) =>
  /^(?:主页|首页|home)$/iu.test(target) ? homeLabels : undefined;
async function findApplication(system, name, signal) {
  const catalog = await system.companionApplications();
  signal.throwIfAborted();
  const key = normalize(name);
  const exact = catalog.filter((a) => normalize(a.id) === key || normalize(a.name) === key);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  // Never launch a unique partial match. Accept an exact localized name only.
  const id = await system.companionAlias?.(key);
  return catalog.find((a) => a.id === id) ?? null;
}
function candidates(snapshot, label) {
  if (label === "@close") return snapshot.elements.filter((e) => /^AXCloseButton$/iu.test(e.role));
  let found = snapshot.elements.filter((e) =>
    label === "@input" ? editable(e) : e.label && normalize(e.label) === normalize(label),
  );
  if (!found.length && /^(搜索框|搜索|search field|search box|search)$/iu.test(label)) {
    found = snapshot.elements.filter(
      (e) =>
        editable(e) &&
        (/^(搜索|search)$/iu.test(e.label) || (!e.label && /searchfield/iu.test(e.role))),
    );
  }
  if (!found.length && label !== "@input") {
    const caption = (s) =>
      normalize(s)
        .replace(/(?:\.{3}|\s*[⌘⌥⇧⌃]+\S+)$/u, "")
        .trim();
    found = snapshot.elements.filter(
      (e) => e.label && caption(label) && caption(e.label) === caption(label),
    );
  }
  const aliases = alternateLabels(label);
  if (!found.length && aliases)
    found = snapshot.elements.filter((e) => e.label && aliases.includes(normalize(e.label)));
  return found;
}
function resolveElement(snapshot, label) {
  const found = candidates(snapshot, label);
  return found.length === 1 && !found[0].secure ? found[0] : null;
}
const canLocate = (step) =>
  ["click", "double_click"].includes(step.action) && step.target !== "@input";
function within([x, y], bounds) {
  return (
    bounds &&
    x >= bounds.x &&
    y >= bounds.y &&
    x < bounds.x + (bounds.width ?? bounds.w) &&
    y < bounds.y + (bounds.height ?? bounds.h)
  );
}
function locateControl(binary, focus, label, signal) {
  return new Promise((resolve) => {
    const child = execFile(
      binary,
      ["--companion"],
      {
        signal,
        timeout: 2200,
        maxBuffer: 4096,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
      },
      (error, output) => {
        try {
          if (error) return resolve();
          const result = JSON.parse(output);
          const p = result.labelPoint;
          resolve(
            sameWindow(focus, result.focus) &&
              Array.isArray(p) &&
              p.length === 2 &&
              p.every((v) => Number.isFinite(v) && v >= 0 && v <= 20000)
              ? p
              : undefined,
          );
        } catch {
          resolve();
        }
      },
    );
    child.stdin.on("error", () => resolve());
    child.stdin.end(
      JSON.stringify({
        action: "capture",
        id: "window:" + focus.windowId + ":" + focus.pid,
        resolveTarget: true,
        locate: label,
        pointOnly: true,
        metadataOnly: label === "@close",
      }) + "\n",
    );
  });
}
const editable = (element) =>
  /textfield|textarea|searchfield|combobox|textbox|editabletext/i.test(
    (element.role || "").replace(/[ _-]/g, ""),
  );
function center(element, bounds) {
  const f = element?.frame;
  if (!f || !bounds) return null;
  const w = f.width ?? f.w,
    h = f.height ?? f.h;
  const x = f.x + w / 2,
    y = f.y + h / 2;
  if (
    ![x, y, w, h, bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) ||
    w <= 0 ||
    h <= 0 ||
    x < bounds.x ||
    y < bounds.y ||
    x >= bounds.x + bounds.width ||
    y >= bounds.y + bounds.height ||
    x < 0 ||
    y < 0
  )
    return null;
  return { x, y };
}
function resolveStep(step, snapshot, bounds) {
  const target = step.target && resolveElement(snapshot, step.target);
  if (step.target && !target) return null;
  const { action } = step;
  if (action === "drag") {
    const from = center(target, bounds),
      to = center(resolveElement(snapshot, step.destination), bounds);
    return (
      from && to && { action, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, durationMs: 350 }
    );
  }
  if (action === "type") {
    if (!editable(target)) return null;
    return { action, ref: target.ref, text: step.text };
  }
  if (action === "key") {
    const modifiers = step.key.split("+"),
      key = modifiers.pop();
    return { action, key, modifiers };
  }
  if (action === "scroll")
    return {
      action,
      ref: target?.ref,
      by: "line",
      direction: step.direction,
      amount: step.lines ?? 5,
    };
  return { action, ref: target.ref };
}

// The enabled desktop session authorizes one batch at a time. The model
// cannot choose a window ID, permission, operation ID or driver session.
function createDirect({
  products,
  sessions,
  transcripts,
  target,
  config,
  memory,
  permissions,
  secrets,
  computer,
  system,
  webService,
  secretMediaBinary,
}) {
  let resolved, resolving;
  const grants = new Map(),
    seen = new Map();
  const authorize = (profileId, name) =>
    permissions.authorize({ name, profileId, profile: products.getAgentProfile(profileId) });
  function access(profileId) {
    const pref = config.readCompanionAccess(),
      direct = pref.direct;
    if (
      !pref.enabled ||
      !validOptions(direct) ||
      !direct.enabled ||
      direct.agent !== pref.agent ||
      JSON.parse(pref.agent)?.[1] !== profileId ||
      pref.realtime !== direct.model
    )
      fail("COMPANION_STALE");
    return pref;
  }
  function warm(profileId) {
    // A read-only hint from an existing voice session or a validated frame.
    // Neither a failed scan nor a denied optional permission may delay speech.
    if (!system?.needsCompanionCatalog?.()) return;
    try {
      access(profileId);
      authorize(profileId, "system_application_search");
      void system.companionApplications().catch(() => {});
    } catch {
      /* A direct request checks consent again. */
    }
  }
  function authorized(record) {
    const grant = grants.get(record.workRunId);
    if (
      !grant ||
      record.profileId !== grant.profileId ||
      record.allowedApplications.length !== 1 ||
      record.allowedApplications[0] !== grant.app
    )
      return false;
    try {
      grant.check();
      return true;
    } catch {
      return false;
    }
  }
  async function handle(method, params, { signal, assertCurrent }) {
    const { profileId, sessionKey, fingerprint, agentId, model, question, plan, operationId } =
      params;
    if (!string(profileId, 256)) fail();
    assertCurrent();
    if (!methods.has(method)) fail();
    const resolve = method === "companion.resolve",
      lookup = method === "companion.lookup";
    const online = lookup && params.source === "web";
    if (
      !only(params, [
        "profileId",
        "sessionKey",
        "agentId",
        "fingerprint",
        "model",
        "question",
        ...(lookup
          ? ["source"]
          : resolve
            ? ["plan", "operationId", "focus", "labelPoint", "browser"]
            : ["plan", "operationId"]),
      ]) ||
      !string(sessionKey, 128) ||
      !string(agentId, 256) ||
      !string(model, 64) ||
      !string(fingerprint, 64) ||
      typeof question !== "string" ||
      question.length > 8000 ||
      !checkedVoiceText(question)
    )
      fail();
    const scope = { profileId, sessionId: sessionKey };
    if (secrets.projectText(scope, question) !== question) fail("COMPANION_SENSITIVE");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(44_000)]);
    const check = () => {
      assertCurrent();
      deadline.throwIfAborted();
      const session = sessions.getCompanionSession(profileId);
      if (!session || session.sessionKey !== sessionKey) fail("COMPANION_STALE");
      const binding = target(profileId, sessionKey);
      if (binding.agentId !== agentId || binding.fingerprint !== fingerprint)
        fail("COMPANION_STALE");
      const pref = access(profileId);
      if (pref.realtime !== model || (lookup && !online && !pref.share)) {
        fail("COMPANION_STALE");
      }
      return session;
    };
    const publicText = (value, limit) => {
      const s = checkedVoiceText(value);
      if (!s || secrets.projectText(scope, s) !== s) return "";
      const text = Array.from(s.replace(/\s+/g, " ")).slice(0, limit).join("");
      return string(text, 380) ? text : "";
    };
    if (lookup) {
      const session = check();
      const source = params.source;
      if (online) {
        if (!webService || !maySearch(question)) fail();
        authorize(profileId, "web_search");
        const query = (needsCurrentSources(question) ? localDate() + " " : "") + question.trim();
        const result = await webService.call(
          "web_search",
          { query, limit: 4, maxChars: 3200 },
          { profileId, signal: AbortSignal.any([deadline, AbortSignal.timeout(12000)]) },
        );
        check();
        authorize(profileId, "web_search");
        const sources = [];
        for (const entry of result.sources ?? []) {
          let url;
          try {
            url = publicUrl(entry.url);
          } catch {
            continue;
          }
          if (
            !string(url.href, 512) ||
            !checkedVoiceText(url.href) ||
            secrets.projectText(scope, url.href) !== url.href
          )
            continue;
          const title = publicText(entry.title, 120) || url.hostname;
          if (string(title, 160)) sources.push({ title, url: url.href });
          if (sources.length === 4) break;
        }
        const text = checkedVoiceText(result.text);
        return {
          sources,
          excerpt:
            sources.length && text && secrets.projectText(scope, text) === text
              ? text.slice(0, 3200).toWellFormed()
              : "",
          untrusted: true,
        };
      }
      if (!["memory", "history"].includes(source)) fail();
      const tool = source === "memory" ? "memory_search" : "conversation_search";
      authorize(profileId, tool);
      if (source === "history") {
        // Only messages already visible in this conversation. Cross-session
        // retrieval goes through the Agent's original conversation search.
        const rows = transcripts
          .eventsView(profileId, session.id)
          .filter((e) => !e.contextExcluded && ["user", "assistant"].includes(e.kind))
          .slice(-128);
        const query = terms(question);
        return rows
          .reverse()
          .map((e) => {
            const item = transcripts.displayEvent(profileId, session.id, e);
            if (!item || item.content?.phase === "commentary") return null;
            const text = publicText(item.content?.text, 170);
            if (!text) return null;
            const hits = [...terms(text)].filter((term) => query.has(term)).length;
            return hits ? { hits, text: e.kind + " · " + text } : null;
          })
          .filter(Boolean)
          .sort((a, b) => b.hits - a.hits)
          .slice(0, 4)
          .map((row) => row.text);
      }
      const input = {
        profileId,
        workspace: session.workspace,
        query: Array.from(question).slice(0, 1024).join(""),
        memoryScope: "own",
        sources: ["memory"],
        lexicalOnly: true,
        record: false,
        maxSensitivity: "private",
        maxResults: 4,
        limit: 4,
        statuses: ["active"],
        signal: AbortSignal.any([deadline, AbortSignal.timeout(4000)]),
      };
      const found = memory.searchMemory
        ? await memory.searchMemory(input)
        : await memory.search(input);
      check();
      authorize(profileId, tool);
      return (found.items ?? found.results ?? [])
        .filter((r) => !r.borrowed && (!r.status || r.status === "active"))
        .map((r) => publicText(r.content ?? r.snippet, 180))
        .filter(Boolean)
        .slice(0, 4);
    }
    if (
      !(resolve ? validProposal(plan) : validPlan(plan)) ||
      typeof operationId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(operationId)
    )
      fail();
    const raw = JSON.stringify(plan);
    if (
      !checkedVoiceText(raw) ||
      secrets.projectText(scope, raw) !== raw ||
      plan.steps.some((s) => s.text && !checkedVoiceText(s.text))
    )
      fail("COMPANION_SENSITIVE");
    check();
    const now = Date.now();
    for (const [key, at] of seen) if (now - at > 600_000) seen.delete(key);
    if (
      seen.has(operationId) ||
      seen.size >= 1024 ||
      grants.size ||
      (resolving && !resolving.aborted)
    )
      fail("COMPANION_BUSY");
    // Bind the local resolution to the exact request and window.
    const digest = (batch) =>
      createHash("sha256")
        .update(
          JSON.stringify([profileId, agentId, sessionKey, fingerprint, model, question, batch]),
        )
        .digest("hex");
    if (resolve) {
      authorize(profileId, "system_application_search");
      if (!system?.companionApplications) fail("COMPANION_UNAVAILABLE");
      // Never allow a late catalog result to replace a newer grant. The
      // underlying read can be shared, but each request has its own lifetime.
      resolving = deadline;
      resolved = undefined;
      const cancelled = Promise.withResolvers();
      const abort = () =>
        cancelled.reject(serviceError("COMPANION_CANCELED", "Companion action canceled"));
      deadline.addEventListener("abort", abort, { once: true });
      let app;
      try {
        app = await Promise.race([findApplication(system, plan.app, deadline), cancelled.promise]);
        check();
        authorize(profileId, "system_application_search");
      } finally {
        deadline.removeEventListener("abort", abort);
        if (resolving === deadline) resolving = undefined;
      }
      if (!app || !application(app)) return null;
      const captured = params.focus;
      if (
        captured !== undefined &&
        (!only(captured, ["id", "pid", "windowId"]) ||
          !string(captured.id, 256) ||
          ![captured.pid, captured.windowId].every((x) => Number.isSafeInteger(x) && x > 0))
      )
        fail();
      const focus = captured?.id === app.id ? captured : undefined;
      let destination;
      if (plan.steps[0].action === "navigate") {
        if (
          params.browser !== app.id ||
          plan.window !== undefined ||
          params.labelPoint !== undefined
        )
          fail();
        const intent = navigation(question, !!focus);
        if (
          !intent ||
          !checkedVoiceText(intent.url) ||
          secrets.projectText(scope, intent.url) !== intent.url
        )
          fail();
        try {
          destination = publicUrl(intent.url).href;
        } catch {
          fail();
        }
      } else if (params.browser !== undefined) fail();
      // An optional local Vision match belongs to this exact captured window.
      // Coordinates are never part of a provider proposal.
      const point = params.labelPoint;
      if (
        point !== undefined &&
        (!focus ||
          !canLocate(plan.steps[0]) ||
          !Array.isArray(point) ||
          point.length !== 2 ||
          !point.every((v) => Number.isFinite(v) && v >= 0 && v <= 20000))
      )
        fail();
      // Some providers repeat the app label as a window title. Only accept
      // that shorthand for the actual captured window, never another window.
      const appLabel =
        focus &&
        plan.window &&
        !/窗口|window/iu.test(question) &&
        [plan.app, app.name].some((label) => normalize(label) === normalize(plan.window));
      check();
      resolved = {
        operationId,
        digest: digest({ ...plan, app: app.id }),
        focus,
        appLabel,
        point,
        destination,
        expires: Date.now() + (point ? 2500 : 10000),
      };
      return app;
    }
    if (
      !resolved ||
      resolved.operationId !== operationId ||
      resolved.expires < now ||
      resolved.digest !== digest(plan)
    )
      fail("COMPANION_STALE");
    const { focus, appLabel, point, destination, expires } = resolved;
    resolved = undefined;
    seen.set(operationId, now);
    const workRunId = "companion:" + operationId;
    const needed = new Set();
    if (plan.steps.some((s) => !["launch", "navigate"].includes(s.action))) {
      for (const name of ["computer_session_open", "computer_window_list", "computer_snapshot"])
        needed.add(name);
    }
    for (const { action } of plan.steps)
      if (action !== "inspect")
        needed.add(
          action === "launch"
            ? "system_application_launch"
            : action === "navigate"
              ? "system_open_url"
              : "computer_" + action,
        );
    let idle = computer?.getSystemIdleTime?.();
    function checkDriver() {
      assertCurrent();
      deadline.throwIfAborted();
      if (computer?.isScreenLocked?.()) fail("COMPANION_CANCELED");
      const nextIdle = computer?.getSystemIdleTime?.();
      if (Number.isFinite(idle) && Number.isFinite(nextIdle) && nextIdle + 2 < idle)
        fail("COMPANION_CANCELED");
      idle = nextIdle;
      const profile = products.getAgentProfile(profileId);
      for (const name of needed)
        permissions.authorize({
          name,
          profileId,
          profile,
          confirmed: name === "computer_session_open",
        });
    }
    // The driver checks liveness for each internal call. Also re-resolve the
    // conversation, model and saved consent before every operation.
    const checkGrant = () => {
      check();
      checkDriver();
    };
    try {
      checkDriver();
    } catch (error) {
      if (error.code === "MCP_TOOL_FORBIDDEN") return { status: "denied", completed: 0 };
      throw error;
    }
    grants.set(workRunId, { profileId, app: plan.app, check: checkDriver });
    let common,
      window,
      controls,
      completed = 0,
      pending = false,
      changed = false;
    const result = (status) => ({ status, completed, ...(controls ? { controls } : {}) });
    try {
      for (const step of plan.steps) {
        checkGrant();
        if (step.action === "navigate") {
          if (!destination || !system?.openUrl) return result("unavailable");
          pending = true;
          const opened = await system.openUrl({ url: destination });
          if (opened?.opened !== true || opened.url !== destination) return result("unknown");
          pending = false;
          completed++;
          changed = true;
          continue;
        }
        if (step.action === "launch") {
          if (!system) return result("unavailable");
          await system.launch(
            { bundleId: plan.app },
            () => {
              checkGrant();
              if (Date.now() > expires) fail("COMPANION_STALE");
              pending = true;
            },
            deadline,
          );
          pending = false;
          completed++;
          changed = true;
          continue;
        }
        if (!computer) return result("unavailable");
        if (!common) {
          const session = await computer.create({
            profileId,
            workRunId,
            allowedApplications: [plan.app],
          });
          common = { profileId, workRunId, sessionId: session.id };
        }
        checkGrant();
        let input, snap;
        if (
          focus &&
          !point &&
          plan.steps.length === 1 &&
          computer.companionPress &&
          ["click", "key"].includes(step.action)
        ) {
          const status = await computer.companionPress(
            { ...common, pid: focus.pid, windowId: focus.windowId },
            {
              step,
              title: appLabel ? undefined : plan.window,
              aliases: alternateLabels(step.target),
              sessionKey,
              checkGrant,
              beforePress() {
                pending = true;
              },
            },
          );
          if (status === "dispatched") {
            pending = false;
            changed = true;
            completed++;
            continue;
          }
          // Only a read-only miss can enter CUA. Even a timeout from AXPress
          // can mean the app already handled the request.
          if (status !== "unsupported" || pending)
            return result(status === "unsupported" ? "unknown" : status);
          checkGrant();
        }
        if (focus && computer.companionSnapshot) {
          input = { ...common, pid: focus.pid, windowId: focus.windowId };
          const verified = await computer.companionSnapshot(
            input,
            appLabel ? undefined : plan.window,
          );
          window = { ...focus, bounds: verified.bounds };
          snap = verified.snapshot;
        } else {
          // A launch can finish before its first window exists. Retry only
          // the read. Never repeat a key, relax the owner or switch windows.
          let choices;
          const waits =
            completed === 1 && plan.steps[0].action === "launch" && !window
              ? [0, 80, 160, 320, 600]
              : [0];
          for (const ms of waits) {
            if (ms) await delay(ms, undefined, { signal: deadline });
            checkGrant();
            const { windows } = await computer.windowList({ ...common, onScreenOnly: true });
            choices = windows.filter(
              (w) =>
                w.onScreen &&
                (!plan.window || appLabel || w.title === plan.window) &&
                (!focus || (w.windowId === focus.windowId && w.pid === focus.pid)),
            );
            if (choices.length) break;
          }
          if (focus && !choices.length) return result("changed");
          if (choices.length !== 1) return result(choices.length ? "ambiguous" : "unavailable");
          const next = choices[0];
          if (window && (next.pid !== window.pid || next.windowId !== window.windowId))
            return result("changed");
          window = next;
          input = { ...common, pid: window.pid, windowId: window.windowId };
          checkGrant();
          snap = await computer.snapshot(input, { textOnly: true });
        }
        checkGrant();
        if (snap.degraded) return result("unavailable");
        if (step.action === "inspect") {
          const field = resolveElement(snap, "@input");
          controls = [
            ...new Set(
              snap.elements
                .filter((e) => !e.secure && (e.label || e === field))
                .map((e) => publicText((e.role || "") + " · " + (e.label || "@input"), 96))
                .filter(Boolean),
            ),
          ].slice(0, 30);
        } else {
          let action = resolveStep(step, snap, window.bounds);
          if (
            !action &&
            !completed &&
            focus &&
            canLocate(step) &&
            !candidates(snap, step.target).length
          ) {
            let fresh = point;
            if (
              secretMediaBinary &&
              (step.target === "@close" || (point && Date.now() > expires))
            ) {
              fresh = await locateControl(secretMediaBinary, focus, step.target, deadline);
              checkGrant();
              if (!fresh || (point && Math.hypot(point[0] - fresh[0], point[1] - fresh[1]) > 3))
                return result("changed");
            } else if (point && Date.now() > expires) return result("changed");
            if (!fresh) return result("not_found");
            if (!within(fresh, window.bounds)) return result("changed");
            if (snap.elements.some((e) => e.secure && (!e.frame || within(fresh, e.frame))))
              return result("ambiguous");
            const buttons = snap.elements.filter(
              (e) => e.role === "AXButton" && within(fresh, e.frame),
            );
            if (step.target === "@close" && buttons.length !== 1) return result("ambiguous");
            action =
              buttons.length === 1
                ? { action: step.action, ref: buttons[0].ref }
                : { action: step.action, x: fresh[0], y: fresh[1] };
          }
          if (!action) return result("ambiguous");
          pending = true;
          const outcome = await computer.action({
            ...input,
            ...action,
            snapshotRevision: snap.snapshotRevision,
          });
          if (!outcome?.attempted || outcome.degraded || outcome.result?.success === false)
            return result("unknown");
          pending = false;
          changed = true;
        }
        completed++;
      }
      checkGrant();
      return result(changed ? "dispatched" : "read");
    } catch (err) {
      if (pending) return result("unknown");
      if (err.code === "COMPUTER_TARGET_FORBIDDEN") return result("changed");
      if (err.code === "COMPUTER_PERMISSION_REQUIRED") return result("permission");
      return result(err.code === "MCP_TOOL_FORBIDDEN" ? "denied" : "stopped");
    } finally {
      grants.delete(workRunId);
      if (common) await computer.closeSession(common).catch(() => {});
    }
  }
  return {
    handle,
    authorized,
    warm,
    close() {
      system?.closeCompanionCatalog?.();
    },
  };
}

module.exports = { createDirect, validResponse, methods };
