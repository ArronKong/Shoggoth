#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createConfigStore } = require("../app/core/config-store");
const { watchConversation } = require("../app/agent-service/condition-watch-conversation");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { until } = require("./mcp-connector-agent-lanes-e2e.cjs");

const USER_KEY = "uak_fixture_no_real_account";
const scopes = {
  org_id: "org_fixture",
  project_nano_id: "proj_fixture",
  consumer_user_id: "owner_fixture",
};
const slugs = { gmail: "GMAIL_NEW_GMAIL_MESSAGE", github: "GITHUB_COMMIT_EVENT" };
const prompts = {
  gmail: "通过 Composio 盯我的 Gmail，新邮件发到这个私聊。",
  github: "通过 Composio 盯 demo/notes 的 GitHub 新提交，提醒我。",
};

function platform() {
  let linked = false;
  const authorized = new Set();
  const subscriptions = [];
  let signInRequests = 0;
  const shape = (toolkit, id = `ca_${toolkit}`) => ({
    id,
    user_id: scopes.consumer_user_id,
    status: "ACTIVE",
    toolkit: { slug: toolkit },
  });
  async function fetchImpl(raw, init) {
    const url = new URL(raw);
    assert.equal(url.origin, "https://backend.composio.dev");
    const route = url.pathname.slice("/api/v3.1/".length);
    const params = init.body === undefined ? {} : JSON.parse(init.body);
    if (route === "cli/create-session") {
      assert.deepEqual(params, { scope: "user" });
      signInRequests++;
      return Response.json({
        id: "z-fixture-login",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (route === "cli/get-session") {
      assert.equal(url.searchParams.get("id"), "z-fixture-login");
      return Response.json({
        id: "z-fixture-login",
        status: linked ? "linked" : "pending",
        api_key: linked ? USER_KEY : null,
      });
    }
    assert.equal(init.headers["x-user-api-key"], USER_KEY);
    if (route === "auth/session/info")
      return Response.json({ project: { org: { id: scopes.org_id } } });
    assert.equal(init.headers["x-org-id"], scopes.org_id);
    if (route === "org/consumer/project/resolve") return Response.json(scopes);
    assert.equal(init.headers["x-project-id"], scopes.project_nano_id);
    if (route === "connected_accounts") {
      const toolkit = url.searchParams.get("toolkit_slugs");
      assert.equal(url.searchParams.get("user_ids"), scopes.consumer_user_id);
      const id = url.searchParams.get("connected_account_ids");
      const real = shape(toolkit);
      return Response.json({
        items: [
          // Wrong owners and accounts must never complete an authorization.
          { ...shape(toolkit, `ca_wrong_${toolkit}`), user_id: "different-user" },
          ...(authorized.has(toolkit) && (!id || id === real.id) ? [real] : []),
        ],
      });
    }
    if (route === "tool_router/session") {
      assert.equal(params.user_id, scopes.consumer_user_id);
      assert.ok(["gmail", "github"].includes(params.toolkits.enable[0]));
      return Response.json({ session_id: "trs_fixture" });
    }
    if (route === "tool_router/session/trs_fixture/link")
      return Response.json({
        connected_account_id: `ca_${params.toolkit}`,
        redirect_url: `https://app.composio.dev/link/fixture-${params.toolkit}`,
      });
    if (route.startsWith("triggers_types/")) {
      const slug = route.split("/").at(-1);
      const toolkit = Object.keys(slugs).find((key) => slugs[key] === slug);
      assert.ok(toolkit);
      return Response.json({ slug, toolkit: { slug: toolkit }, type: "webhook" });
    }
    if (route.startsWith("trigger_instances/")) {
      assert.equal(params.type, "webhook");
      subscriptions.push(params.connected_account_id);
      return Response.json({ type: "webhook", trigger_id: `ti_${params.connected_account_id}` });
    }
    if (route === "tools/execute/GMAIL_GET_PROFILE")
      return Response.json({
        successful: true,
        data: { historyId: "11", emailAddress: "owner@example.org" },
      });
    if (route === "tools/execute/GMAIL_LIST_HISTORY")
      return Response.json({ successful: true, data: { historyId: "11" } });
    if (route.startsWith("tools/GMAIL_"))
      return Response.json({
        slug: route.split("/").at(-1),
        version: "fixture",
        toolkit: { slug: "gmail" },
      });
    assert.fail(`Unexpected Composio request: ${route}`);
  }
  return {
    fetchImpl,
    subscriptions,
    authorize: (toolkit) => authorized.add(toolkit),
    signIn: () => {
      linked = true;
    },
    signInRequests: () => signInRequests,
    openStream: () => ({ online: true, ready: Promise.resolve(), close: async () => {} }),
  };
}

async function start({ preview = false } = {}) {
  const remote = platform();
  let fixture;
  let configRoot;
  let controlServer;
  try {
    configRoot = fs.mkdtempSync("/private/tmp/shg-watch-ui-");
    const configStore = createConfigStore(path.join(configRoot, "config.json"));
    configStore.ensure();
    configStore.write({ theme: "light", locale: "zh-CN", setupCompletedAt: Date.now() });
    fixture = await startInspirationFixture({
      isolatedHome: true,
      groupControlledRuntime: true,
      configStore,
      serviceOptions: {
        prewarmMcpAuth: false,
        autoSparkNotes: false,
        setCronTimer: () => 1,
        clearCronTimer() {},
        composioWatchConnectFetch: remote.fetchImpl,
        composioWatchFetch: remote.fetchImpl,
        composioWatchOpenStream: remote.openStream,
      },
    });
    const { ipc, service } = fixture,
      uuid = () => crypto.randomUUID();
    const historyChanges = new Set();
    fixture.registry.on("backend.sessionActivity", ({ activity }) => {
      if (activity.kind === "session.message") historyChanges.add(activity.sessionKey);
    });
    const created = await ipc("agent.create", {
      operationId: uuid(),
      backendId: "shoggoth",
      name: preview ? "小助理" : "Watch Connect fixture",
      defaultCwd: null,
      createdAt: Date.now(),
    });
    const profile = service.productStore.getAgentProfile(created.profile.id);
    const sessionFor = async () =>
      (
        await ipc("chat.session.create", {
          operationId: uuid(),
          profileId: profile.id,
          workspace: null,
          createdAt: Date.now(),
        })
      ).session;
    const gmailSession = await sessionFor();
    const githubSession = await sessionFor();
    const bound = (id) =>
      until(
        () => service.workDispatcher.getRun(id),
        (run) => run?.status === "running" && !!run.runtimeTurnRef,
        "bound watch chat run",
      );
    const control = async (run, text) => {
      const context = service.workRunCoordinator.runContexts.get(run.id);
      const controlId = uuid(),
        dir = path.join(fixture.root, "group-control");
      fs.writeFileSync(
        path.join(dir, controlId + ".request.json"),
        JSON.stringify({
          id: controlId,
          action: "complete",
          threadId: context.threadId,
          turnId: context.turnId,
          text,
        }),
        { mode: 0o600 },
      );
      const response = await until(
        () => {
          try {
            return JSON.parse(
              fs.readFileSync(path.join(dir, controlId + ".response.json"), "utf8"),
            );
          } catch {
            return null;
          }
        },
        Boolean,
        "controlled turn completion",
      );
      assert.equal(response.error, undefined);
      await service.workRunCoordinator.waitForTerminal(run.id);
    };
    const tool = (run, name, args) =>
      service.workRunCoordinator.invokeRuntimeCapability(
        {
          ...run.runtimeTurnRef,
          runId: run.id,
        },
        (scope) =>
          service.mcpProductToolController.handle(
            name,
            args,
            { profileId: profile.id, callId: uuid() },
            scope,
          ),
      );
    const prepare = async (toolkit, session) => {
      const sourceQuote = prompts[toolkit];
      const { run } = await ipc("chat.send", {
        operationId: uuid(),
        sessionKey: session.sessionKey,
        prompt: sourceQuote,
        createdAt: Date.now(),
      });
      const active = await bound(run.id);
      const draft = await tool(active, "watch_prepare", {
        sourceQuote,
        connectToolkit: toolkit,
        source: { kind: "composio_trigger", slug: slugs[toolkit] },
      });
      assert.deepEqual(draft.connectionCard, { provider: "composio", toolkit });
      const resumed = await tool(active, "watch_prepare", { setupId: draft.setupId, sourceQuote });
      assert.deepEqual(resumed.connectionCard, draft.connectionCard);
      await control(active, "点一下下方的授权卡。浏览器中完成授权后，我会继续设置这条守望。");
      return { draft, run };
    };
    const owner = (session) => ({
      backendId: "shoggoth",
      agentId: profile.agentId || profile.id,
      sessionKey: session.sessionKey,
    });
    const httpApi = async (name, session, data, expected = 200) => {
      const url = new URL(`/__api/connectors/mcp/${name}`, fixture.url);
      if (!data) url.search = new URLSearchParams(owner(session)).toString();
      const response = await fetch(
        url,
        data
          ? {
              method: "POST",
              headers: { Origin: fixture.url, "Content-Type": "application/json" },
              body: JSON.stringify({ ...owner(session), ...data }),
            }
          : {},
      );
      const value = await response.json();
      assert.equal(response.status, expected, JSON.stringify(value));
      assert.doesNotMatch(JSON.stringify(value), /uak_|owner_fixture|proj_fixture/u);
      return value;
    };
    const list = (session) => httpApi("watch-connect", session);
    const runtimeForContinuation = (session, setupId) =>
      until(
        () =>
          service.productStore
            .listWorkRuns()
            .find(
              (run) =>
                run.idempotencyKey === `shoggoth:chat-send:watch-connect-${setupId.slice(6)}` &&
                service.workRunCoordinator.getRunSessionKey(run) === session.sessionKey &&
                run.status === "running" &&
                run.runtimeTurnRef,
            ),
        Boolean,
        "automatic watch continuation",
      );
    const finishWatch = async (toolkit, session, { draft }) => {
      const after = await runtimeForContinuation(session, draft.setupId);
      const sourceMessage = service.transcriptStore
        .eventsView(profile.id, session.id)
        .find(
          (event) =>
            event.kind === "user" &&
            event.content.text.includes("Composio watch authorization completed"),
        );
      assert.ok(sourceMessage);
      assert.match(sourceMessage.content.text, new RegExp(draft.setupId));
      const catalog = await tool(after, "watch_composio_triggers", { toolkit });
      assert.equal(catalog.receiving, true);
      assert.equal(catalog.accounts.length, 1);
      const saved = await tool(after, "watch_list", { setupId: draft.setupId });
      assert.equal(saved.pendingSetup.request, prompts[toolkit]);
      const result = await tool(after, "watch_create", {
        setupId: draft.setupId,
        sourceQuote: sourceMessage.content.text,
        definition: {
          name: toolkit === "gmail" ? "新邮件" : "新提交",
          source: {
            kind: "composio_trigger",
            account: catalog.accounts[0].alias,
            slug: slugs[toolkit],
            ...(toolkit === "github" && { config: { owner: "demo", repo: "notes" } }),
          },
          predicate: { op: "new_event" },
        },
      });
      assert.equal(result.watch.state, "enabled");
      assert.equal(result.watch.target.sessionKey, session.sessionKey);
      const context = watchConversation(
        service.conditionWatchStore.require(result.watch.id),
        service.conditionWatchService,
        { createdAt: Date.now() },
      );
      assert.deepEqual(context.requests, [prompts[toolkit]]);
      assert(
        !JSON.stringify(context.dialogue).includes("[Composio watch authorization completed]"),
      );
      assert.deepEqual((await list(session)).items, []);
      await control(
        after,
        toolkit === "gmail"
          ? "Gmail 守望已启用。有新邮件时，我会提醒你这条私聊。"
          : "GitHub 新提交守望已启用。",
      );
      await until(
        () => [...historyChanges].some((key) => key.endsWith(`:${session.sessionKey}`)),
        Boolean,
        "live chat history refresh",
      );
      const history = await ipc("chat.history", {
        sessionKey: session.sessionKey,
        cursor: null,
        limit: 30,
      });
      assert.doesNotMatch(JSON.stringify(history), /Composio watch authorization completed/u);
      return result.watch.state;
    };
    const gmail = await prepare("gmail", gmailSession);
    const gmailSetup = { setupId: gmail.draft.setupId };
    if (preview) {
      const state = {
        appUrl: fixture.url,
        profileId: profile.id,
        sessionKey: gmailSession.sessionKey,
        setupId: gmailSetup.setupId,
      };
      controlServer = http.createServer(async (req, res) => {
        try {
          if (req.method === "POST" && req.url === "/start")
            state.card = await httpApi("watch-connect-start", gmailSession, gmailSetup);
          if (req.method === "POST" && req.url === "/sign-in") remote.signIn();
          if (req.method === "POST" && req.url === "/authorize") {
            remote.authorize("gmail");
            state.watch = await finishWatch("gmail", gmailSession, gmail);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(state));
        } catch (error) {
          res.writeHead(500);
          res.end(JSON.stringify({ error: error.message }));
        }
      });
      await new Promise((resolve) => controlServer.listen(0, "127.0.0.1", resolve));
      state.controlUrl = `http://127.0.0.1:${controlServer.address().port}`;
      console.log(JSON.stringify(state));
      await new Promise((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      return;
    }
    assert.equal((await list(gmailSession)).items[0].status, "ready");
    assert.deepEqual((await list(githubSession)).items, []);
    await httpApi("watch-connect-start", githubSession, gmailSetup, 503);
    const signIn = await httpApi("watch-connect-start", gmailSession, gmailSetup);
    assert.equal(signIn.status, "signIn");
    assert.equal(
      (await httpApi("watch-connect-start", gmailSession, gmailSetup)).authorizationUrl,
      signIn.authorizationUrl,
    );
    remote.signIn();
    await until(
      () => list(gmailSession),
      (value) => value.items[0]?.status === "authorize",
      "Gmail consent",
    );
    assert.deepEqual(remote.subscriptions, []);
    remote.authorize("gmail");
    await finishWatch("gmail", gmailSession, gmail);
    const github = await prepare("github", githubSession);
    const githubSetup = { setupId: github.draft.setupId };
    assert.equal(
      (await httpApi("watch-connect-start", githubSession, githubSetup)).status,
      "authorize",
    );
    await httpApi("watch-connect-cancel", githubSession, githubSetup);
    assert.deepEqual((await list(githubSession)).items, []);
    const retry = await prepare("github", githubSession);
    remote.authorize("github");
    assert.ok(
      ["continuing", "continued"].includes(
        (await httpApi("watch-connect-start", githubSession, { setupId: retry.draft.setupId }))
          .status,
      ),
    );
    await finishWatch("github", githubSession, retry);
    assert.equal(remote.signInRequests(), 1, "GitHub reuses the verified personal project");
    assert.deepEqual(remote.subscriptions, ["ca_gmail", "ca_github"]);
    console.log(
      "PASS native chat -> app consent -> authenticated Composio account -> one continuation -> enabled Gmail and GitHub watches",
    );
  } finally {
    if (controlServer) {
      controlServer.closeAllConnections();
      await new Promise((resolve) => controlServer.close(resolve));
    }
    await fixture?.close();
    if (configRoot) fs.rmSync(configRoot, { recursive: true, force: true });
  }
}

start({ preview: process.argv.includes("--preview") }).catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
