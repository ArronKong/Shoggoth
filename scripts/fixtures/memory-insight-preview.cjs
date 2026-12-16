"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const quotes = ["这个官网我更喜欢大留白。", "周报我喜欢先看结论。", "海报我偏好暖色调。"];
async function seed(f, id, key) {
  const { memoryEngine, chatSessionStore, workDispatcher, transcriptStore } = f.service;
  const workspace = chatSessionStore.getSession(key).workspace;
  for (const age of [3, 2, 1]) {
    const at = Date.now() - age * 86400000;
    const session = chatSessionStore.createSession({
      profileId: id,
      workspace,
      operationId: randomUUID(),
      createdAt: at,
    });
    const binding = randomUUID();
    chatSessionStore.requestBinding(session.sessionKey, binding, at);
    chatSessionStore.completeBinding(session.sessionKey, binding, randomUUID());
    for (const text of quotes) {
      const runId = randomUUID();
      workDispatcher.enqueue({
        id: runId,
        profileId: id,
        source: "chat",
        sourceId: session.sessionKey,
        idempotencyKey: runId,
        workspace,
      });
      workDispatcher.admit(runId);
      workDispatcher.transition(runId, "running");
      transcriptStore.appendEvent({
        profileId: id,
        sessionId: session.id,
        id: randomUUID(),
        runId,
        kind: "user",
        content: { text },
        occurredAt: at,
      });
      workDispatcher.transition(runId, "completed");
      await memoryEngine.finishActiveMemoryRun(workDispatcher.getRun(runId));
    }
  }
  assert.equal((await memoryEngine.insights.list({ profileId: id })).items.length, 3);
}
async function verifyAutoSave(f, profileId, until) {
  const memory = f.service.memoryEngine,
    engine = memory.insights;
  const read = () =>
    memory.store
      .list(profileId, { status: "active" })
      .filter((item) => item.id.startsWith("memory-preference-"));
  const db = engine.db(profileId);
  assert.equal(engine.idleMs, 60000);
  await until(
    () =>
      !engine.jobs.has(profileId) &&
      db.prepare("SELECT count(*) n FROM preference_decisions WHERE action='automatic'").get().n ===
        quotes.length,
    "automatic preference writes after the real idle interval",
    90000,
  );
  const saved = read();
  assert.deepEqual(saved.map((r) => r.content).sort(), [...quotes].sort());
  assert.ok(saved.every((r) => r.scope === "workspace" && r.sourceRefs.length === 7));
  assert.equal(db.prepare("SELECT count(*) n FROM insight_calls").get().n, 0);
  assert.deepEqual((await engine.list({ profileId })).items, []);
  const source = db
    .prepare("SELECT session FROM insight_input WHERE event=?")
    .get(saved[0].sourceRefs[0]);
  await memory.forgetSession(profileId, source.session);
  await memory.host(profileId).searchIndex.sync();
  assert.deepEqual(read(), []);
  assert.deepEqual((await engine.list({ profileId })).items, []);
  console.log(
    "PASS real idle timer, three automatic workspace preferences, zero extra model calls, source withdrawal",
  );
}
function preview({ window, evaluate, output, until }) {
  const snap = async (name) => {
    await new Promise((resolve) => setTimeout(resolve, 450));
    await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    fs.writeFileSync(
      path.join(output, name + ".png"),
      (await window.webContents.capturePage()).toPNG(),
    );
  };
  const has = (text) => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const click = async (label, sel = "button") => {
    const js = `[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.textContent.trim()===${JSON.stringify(label)}&&x.checkVisibility())`;
    await until(() => evaluate(`!!(${js})`), label, 8000);
    await evaluate(`(${js}).click()`);
  };
  const choose = async (label, choice) => {
    const selector = JSON.stringify(`#settings-memory button[title="${label}"]`);
    await until(() => evaluate(`!!document.querySelector(${selector})`), label);
    await evaluate(`document.querySelector(${selector}).click()`);
    await click(choice, "[role=option]");
    await until(
      () => evaluate(`document.querySelector(${selector}).getAttribute('aria-expanded')==='false'`),
      choice,
    );
  };
  const center = (selector) =>
    evaluate(
      `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`,
    );
  const save = async () => {
    await evaluate("document.querySelector('#settings-memory form').requestSubmit()");
    await until(() => has("记忆设置已保存并由后台服务确认"), "setting saved");
  };
  return {
    async settings() {
      // Keep exercising the editor's writes and conflict handling without
      // adding a route, flag or test hook to the shipped Settings page.
      const ui = path.resolve(__dirname, "../../app/manage-ui");
      const { outputFiles } = require(path.join(ui, "node_modules/esbuild")).buildSync({
        absWorkingDir: ui,
        bundle: true,
        write: false,
        outfile: "memory-editor.js",
        jsx: "automatic",
        define: { "process.env.NODE_ENV": '"production"' },
        stdin: {
          resolveDir: ui,
          loader: "tsx",
          contents: `
          import { createRoot } from "react-dom/client";
          import { MemoryRouter } from "react-router-dom";
          import { NavigationGuardProvider } from "./src/lib/navigation-guard";
          import { applyConfiguredLocale } from "./src/i18n";
          import SettingsMemory from "./src/pages/settings/SettingsMemory";
          const root = document.createElement("div");
          document.querySelector("#settings-telemetry").before(root);
          applyConfiguredLocale("zh-CN").then(() => createRoot(root).render(
            <MemoryRouter><NavigationGuardProvider><SettingsMemory /></NavigationGuardProvider></MemoryRouter>
          ));`,
        },
      });
      await window.webContents.insertCSS(outputFiles.find((f) => f.path.endsWith(".css")).text);
      await evaluate(outputFiles.find((f) => f.path.endsWith(".js")).text);
      await until(
        () => evaluate("!!document.querySelector('#settings-memory')"),
        "isolated memory editor",
      );
      await evaluate("document.querySelector('#settings-memory').open=true");
      await choose("应用于", "Shoggoth");
      for (const label of ["短期提炼", "自动保存偏好"]) {
        assert.equal(
          await evaluate(
            `document.querySelector('#settings-memory button[title="${label}"]').firstElementChild.textContent.trim()`,
          ),
          "开启",
        );
      }
      await choose("短期提炼", "关闭");
      await save();
      await choose("短期提炼", "开启");
      await save();
      await center("#settings-memory h4");
      await snap("01-enabled");
      await choose("模型路线", "仅本地检索，不调用辅助模型");
      await save();
      await until(() => has("短期提炼已暂停"), "local-only pause");
      await center("#settings-memory h4");
      await snap("02-paused");
      await choose("模型路线", "当前助理的默认模型");
      await save();
    },
    async agent() {
      await until(
        () =>
          evaluate(
            "!!document.querySelector('[class*=ovPane]') && !document.querySelector('[class*=panelMorphing]')",
          ),
        "Agent overview",
      );
      assert.equal(
        await evaluate(`[...document.querySelectorAll('[role=tab][aria-selected=true]')]
        .some(t => t.innerText.trim() === '概览')`),
        true,
      );
      assert.equal(
        await evaluate(`[...document.querySelectorAll('[role=tab]')].some(t => t.innerText.trim() === '记忆')
        || !!document.querySelector('[aria-label="长期记忆编辑器"], [aria-label="偏好建议"]')`),
        false,
      );
      await snap("agent-overview");
    },
  };
}
module.exports = { seed, preview, verifyAutoSave };
