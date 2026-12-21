"use strict";

const { authHeaders } = require("./composio-watch");
const { digest } = require("./condition-watch-protocol");
const { serviceError } = require("./security");

const API = "https://backend.composio.dev/api/v3.1/";
const DASHBOARD = "https://dashboard.composio.dev/";
const LOGIN_TTL = 10 * 60_000;
const POLL_MS = 3000;
const validId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/u.test(value);
const validKey = (value) => typeof value === "string" && /^uak_[A-Za-z0-9_-]{8,508}$/u.test(value);
const fail = (code) => {
  throw serviceError(code, code);
};

function linkUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail("MCP_OAUTH_FAILED");
  }
  if (
    ![
      "https://app.composio.dev",
      "https://connect.composio.dev",
      "https://dashboard.composio.dev",
    ].includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    url.href.length > 4096
  )
    fail("MCP_OAUTH_FAILED");
  return url.href;
}

function publicAccount(account) {
  const name =
    typeof account.alias === "string" &&
    account.alias.trim() &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    !/[\u0000-\u001f\u007f]/u.test(account.alias)
      ? account.alias.trim().slice(0, 96)
      : account.id;
  return { id: account.id, name };
}

class ComposioWatchConnect {
  constructor({ watches, receiver, runStatus, resume, now = Date.now, fetchImpl = fetch }) {
    Object.assign(this, { watches, receiver, runStatus, resume, now, fetchImpl });
    this.flows = new Map();
  }

  #pending(target, id) {
    const setup = this.watches.store.getSetup(target, id);
    const consent = setup?.composioConnect;
    if (
      setup?.state !== "pending" ||
      !consent ||
      consent.continued ||
      this.watches.setupRequests.latestUser(target)?.id !== consent.messageId
    )
      return null;
    try {
      this.watches.setupRequests.read(target, id);
    } catch (error) {
      if (error.code === "WATCH_SETUP_STALE" || error.code === "WATCH_SETUP_QUOTE") return null;
      throw error;
    }
    return setup;
  }

  #view(setup, flow) {
    return {
      setupId: setup.id,
      toolkit: setup.composioConnect.toolkit,
      status: flow?.status ?? "ready",
      ...(flow?.authorizationUrl && { authorizationUrl: flow.authorizationUrl }),
      ...(flow?.options && { accounts: flow.options }),
      ...(flow?.errorCode && { errorCode: flow.errorCode }),
    };
  }

  list(target) {
    const items = this.watches.store
      .pendingSetups(target)
      .filter((row) => row.composioConnect && this.#pending(target, row.id));
    return { items: items.map((setup) => this.#view(setup, this.flows.get(setup.id))) };
  }

  async listWithAccounts(target) {
    const result = this.list(target);
    for (const item of result.items) {
      if (item.toolkit !== "agently-mail" || item.status !== "ready") continue;
      Object.assign(item, await this.start(target, item.setupId));
    }
    return result;
  }

  #current(flow) {
    const setup = this.#pending(flow.target, flow.setupId);
    if (flow.controller.signal.aborted || !setup || digest(setup) !== flow.fingerprint)
      fail("MCP_REQUEST_EXPIRED");
    return setup;
  }

  async start(target, setupId, accountId) {
    const setup = this.#pending(target, setupId);
    if (!setup) fail("MCP_REQUEST_EXPIRED");
    let flow = this.flows.get(setupId);
    if (flow && flow.fingerprint !== digest(setup)) {
      this.#remove(flow);
      flow = null;
    }
    if (accountId !== undefined) {
      if (
        flow?.status !== "chooseAccount" ||
        !flow.options.some((account) => account.id === accountId)
      )
        fail("MCP_REQUEST_TARGET_MISMATCH");
      flow.accountId = accountId;
      if (flow.toolkit === "agently-mail")
        flow.email = flow.options.find((account) => account.id === accountId).name;
      flow.options = null;
      flow.status = "connecting";
      await this.#step(flow, () => this.#bind(flow));
      return this.#view(setup, flow);
    }
    if (flow && flow.status !== "failed") return this.#view(setup, flow);
    if (flow) this.#remove(flow);
    for (const pending of this.flows.values()) {
      if (!pending.inFlight || pending.status === "failed" || this.now() >= pending.expiresAt)
        this.#remove(pending);
    }
    if (this.flows.size >= 32) fail("MCP_REQUEST_CAPACITY");
    flow = {
      setupId,
      target,
      toolkit: setup.composioConnect.toolkit,
      runId: setup.composioConnect.runId,
      fingerprint: digest(setup),
      controller: new AbortController(),
      expiresAt: this.now() + LOGIN_TTL,
      status: "connecting",
    };
    this.flows.set(setupId, flow);
    await this.#step(flow, () => this.#begin(flow));
    return this.#view(setup, flow);
  }

  cancel(target, setupId) {
    const setup = this.#pending(target, setupId);
    if (!setup) fail("MCP_REQUEST_EXPIRED");
    const flow = this.flows.get(setupId);
    if (flow?.status === "continuing") fail("MCP_REQUEST_TARGET_MISMATCH");
    if (flow) this.#remove(flow);
    this.watches.store.saveSetup(target, { ...setup, state: "canceled" });
    return { canceled: true };
  }

  #remove(flow) {
    clearTimeout(flow.timer);
    flow.controller.abort();
    if (this.flows.get(flow.setupId) === flow) this.flows.delete(flow.setupId);
  }

  async close() {
    const flows = [...this.flows.values()];
    for (const flow of flows) this.#remove(flow);
    await Promise.allSettled(flows.map((flow) => flow.inFlight));
  }

  async #request(flow, route, { body, headers = {} } = {}) {
    this.#current(flow);
    const result = await this.fetchImpl(API + route, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
        ...(body && { "content-type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.any([flow.controller.signal, AbortSignal.timeout(10_000)]),
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw Object.assign(serviceError("MCP_OAUTH_FAILED", "Composio authorization failed"), {
        status: result.status,
      });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of result.body ?? []) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) fail("MCP_OAUTH_FAILED");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  }

  async #begin(flow) {
    if (flow.toolkit === "agently-mail") {
      const accounts = await this.watches.connectors.agentlyMailAccounts(
        flow.target.profileId,
        flow.controller.signal,
      );
      this.#current(flow);
      if (!accounts.length) fail("MCP_REQUEST_ACCESS_DENIED");
      flow.options = accounts.map(({ alias, email }) => ({ id: alias, name: email }));
      flow.status = "chooseAccount";
      return;
    }
    try {
      flow.context = this.receiver.personalContext();
    } catch (error) {
      if (error.code === "WATCH_COMPOSIO_PROJECT_CHANGE") fail("MCP_COMPOSIO_PROJECT_IN_USE");
      throw error;
    }
    if (flow.context) {
      try {
        await this.#findAccount(flow);
        return;
      } catch (error) {
        if (error.status !== 401) throw error;
      }
    }
    const login = await this.#request(flow, "cli/create-session", { body: { scope: "user" } });
    if (!validId(login.id)) fail("MCP_OAUTH_FAILED");
    const expiresAt = Date.parse(login.expires_at);
    if (Number.isFinite(expiresAt)) flow.expiresAt = Math.min(expiresAt, flow.expiresAt);
    flow.loginId = login.id;
    flow.status = "signIn";
    flow.authorizationUrl = new URL(`?cliKey=${encodeURIComponent(login.id)}`, DASHBOARD).href;
  }

  async #checkLogin(flow) {
    const login = await this.#request(
      flow,
      `cli/get-session?id=${encodeURIComponent(flow.loginId)}`,
    );
    if (login.id !== flow.loginId) fail("MCP_OAUTH_FAILED");
    if (login.status === "pending") return;
    if (login.status !== "linked" || !validKey(login.api_key)) fail("MCP_OAUTH_FAILED");
    const headers = { "x-user-api-key": login.api_key };
    const info = await this.#request(flow, "auth/session/info", { headers });
    const orgId = info.project?.org?.id;
    if (!validId(orgId) || (flow.context && orgId !== flow.context.orgId))
      fail("MCP_COMPOSIO_PROJECT_IN_USE");
    const project = await this.#request(flow, "org/consumer/project/resolve", {
      headers: { ...headers, "x-org-id": orgId },
      body: {},
    });
    if (
      project.org_id !== orgId ||
      !validId(project.project_nano_id) ||
      typeof project.consumer_user_id !== "string" ||
      !project.consumer_user_id.length ||
      project.consumer_user_id.length > 200 ||
      (flow.context &&
        (flow.context.projectId !== project.project_nano_id ||
          flow.context.userId !== project.consumer_user_id))
    )
      fail("MCP_OAUTH_FAILED");
    flow.context = {
      mode: "connect",
      userApiKey: login.api_key,
      orgId,
      projectId: project.project_nano_id,
      userId: project.consumer_user_id,
    };
    flow.loginId = null;
    flow.authorizationUrl = null;
    await this.#findAccount(flow);
  }

  async #accounts(flow, accountId) {
    const query = new URLSearchParams({
      user_ids: flow.context.userId,
      toolkit_slugs: flow.toolkit,
      statuses: "ACTIVE",
      limit: "50",
    });
    if (accountId) query.set("connected_account_ids", accountId);
    const page = await this.#request(flow, "connected_accounts?" + query, {
      headers: authHeaders(flow.context),
    });
    if (!Array.isArray(page.items) || page.next_cursor) fail("MCP_OAUTH_FAILED");
    return page.items.filter(
      (item) =>
        validId(item.id) &&
        item.user_id === flow.context.userId &&
        item.status === "ACTIVE" &&
        item.toolkit?.slug === flow.toolkit &&
        item.account_type !== "SHARED" &&
        (!accountId || item.id === accountId),
    );
  }

  async #findAccount(flow) {
    const accounts = await this.#accounts(flow);
    if (accounts.length > 1) {
      flow.status = "chooseAccount";
      flow.options = accounts.map(publicAccount);
      return;
    }
    if (accounts.length === 1) {
      flow.accountId = accounts[0].id;
      return this.#bind(flow);
    }
    const headers = authHeaders(flow.context);
    const session = await this.#request(flow, "tool_router/session", {
      headers,
      body: {
        user_id: flow.context.userId,
        toolkits: { enable: [flow.toolkit] },
      },
    });
    const sessionId = session.session_id;
    if (!validId(sessionId)) fail("MCP_OAUTH_FAILED");
    const link = await this.#request(flow, `tool_router/session/${sessionId}/link`, {
      headers,
      body: { toolkit: flow.toolkit },
    });
    if (!validId(link.connected_account_id)) fail("MCP_OAUTH_FAILED");
    flow.accountId = link.connected_account_id;
    flow.authorizationUrl = linkUrl(link.redirect_url);
    flow.expiresAt = this.now() + LOGIN_TTL;
    flow.status = "authorize";
  }

  async #bind(flow) {
    if (flow.toolkit === "agently-mail") {
      const account = await this.watches.connectors.authorizeAgentlyMail(
        flow.target.profileId,
        flow.accountId,
        flow.email,
        () => this.#current(flow),
        flow.controller.signal,
      );
      this.#current(flow);
      if (account.alias !== flow.accountId || account.email !== flow.email || !account.configured)
        fail("MCP_REQUEST_ACCESS_DENIED");
      flow.alias = account.alias;
      flow.status = "continuing";
      return this.#continue(flow);
    }
    flow.status = "connecting";
    flow.authorizationUrl = null;
    if (!(await this.#accounts(flow, flow.accountId)).length) fail("MCP_OAUTH_FAILED");
    this.#current(flow);
    flow.alias = await this.receiver.authorizePersonal(
      flow.context,
      flow.target.profileId,
      flow.toolkit,
      flow.accountId,
      () => this.#current(flow),
    );
    this.#current(flow);
    flow.context = null;
    flow.status = "continuing";
    await this.#continue(flow);
  }

  async #continue(flow) {
    const setup = this.#current(flow);
    const status = this.runStatus(flow.runId);
    if (status && !["completed", "failed", "canceled", "interrupted", "skipped"].includes(status))
      return;
    if (status !== "completed") fail("MCP_REQUEST_EXPIRED");
    // Bind the chosen account before the continuation can start. A retry
    // still requires the same pending setup, user turn and connector grant.
    const bound = {
      ...setup,
      composioConnect: { ...setup.composioConnect, authorizedAlias: flow.alias },
    };
    this.watches.store.saveSetup(flow.target, bound);
    flow.fingerprint = digest(bound);
    await this.resume({
      target: flow.target,
      setupId: flow.setupId,
      alias: flow.alias,
      ...(flow.toolkit === "agently-mail" && { toolkit: flow.toolkit }),
    });
    // The follow-up can start immediately. Preserve any concurrent draft update.
    const saved = this.watches.store.getSetup(flow.target, setup.id);
    if (saved?.state === "pending" && digest(saved) === flow.fingerprint) {
      this.watches.store.saveSetup(flow.target, {
        ...saved,
        composioConnect: { ...saved.composioConnect, continued: true },
      });
    }
    flow.status = "continued";
    this.#remove(flow);
  }

  async #step(flow, advance) {
    flow.inFlight = Promise.resolve()
      .then(async () => {
        this.#current(flow);
        if (this.now() >= flow.expiresAt) fail("MCP_OAUTH_EXPIRED");
        await advance();
        if (
          this.flows.get(flow.setupId) !== flow ||
          !["signIn", "authorize", "continuing"].includes(flow.status)
        )
          return;
        flow.timer = setTimeout(
          () =>
            void this.#step(flow, async () => {
              if (flow.status === "signIn") return this.#checkLogin(flow);
              if (
                flow.status === "authorize" &&
                (await this.#accounts(flow, flow.accountId)).length
              )
                return this.#bind(flow);
              if (flow.status === "continuing") return this.#continue(flow);
            }),
          POLL_MS,
        );
        flow.timer.unref?.();
      })
      .catch((error) => {
        if (this.flows.get(flow.setupId) !== flow) return;
        if (error.code === "MCP_REQUEST_EXPIRED") {
          this.#remove(flow);
          return;
        }
        flow.status = "failed";
        flow.errorCode =
          flow.toolkit === "agently-mail"
            ? "MCP_REQUEST_ACCESS_DENIED"
            : ["MCP_OAUTH_EXPIRED", "MCP_COMPOSIO_PROJECT_IN_USE"].includes(error.code)
              ? error.code
              : "MCP_COMPOSIO_AUTH_FAILED";
        flow.context = null;
        flow.loginId = null;
        flow.authorizationUrl = null;
        flow.options = null;
      });
    await flow.inFlight;
  }
}

module.exports = { ComposioWatchConnect };
