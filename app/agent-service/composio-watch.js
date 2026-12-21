"use strict";

const http = require("node:http");
const { createHmac, timingSafeEqual } = require("node:crypto");
const {
  fields,
  validText,
  fail,
  digest,
  accountAlias,
  triggerSlug,
  watchSetupCommand,
} = require("./condition-watch-protocol");
const { literalText } = require("./condition-watch-probe");
const { connectStream } = require("./composio-connect-stream");

const { SLUG, isGmail, mailId, normalizeMail, GmailReader } = require("./composio-gmail-watch");
const { gmailResource, MAIL_RESPONSE_BYTES } = require("./watch-mail-resource");

const CONFIG_REF = "condition-watch.composio";
const WEBHOOK_PATH = "/webhooks/composio";
const MAX_BODY = 10 * 1024 * 1024;
const id = (value) => typeof value === "string" && /^[A-Za-z0-9_.:@+-]{1,200}$/u.test(value);
const credential = (value) => typeof value === "string" && /^[!-~]{12,512}$/u.test(value);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const statusError = (status) => Object.assign(new Error("Composio webhook"), { status });
function isComposioConnector(record) {
  const transport = record?.transport;
  return (
    transport?.kind === "remote" &&
    transport.url.replace(/\/$/u, "") === "https://connect.composio.dev/mcp"
  );
}

function authHeaders(config) {
  return config.mode === "connect"
    ? {
        "x-user-api-key": config.userApiKey,
        "x-org-id": config.orgId,
        "x-project-id": config.projectId,
      }
    : { "x-api-key": config.apiKey };
}

function projectScope(config) {
  return config.mode === "connect"
    ? digest(["connect", config.orgId, config.projectId, config.userId])
    : config.apiKey;
}

function validateConfig(config) {
  if (config?.mode === "connect") {
    if (
      !fields(config, ["mode", "userApiKey", "orgId", "projectId", "userId", "accounts"]) ||
      !credential(config.userApiKey) ||
      !config.userApiKey.startsWith("uak_") ||
      !id(config.orgId) ||
      !id(config.projectId) ||
      !validText(config.userId, 200)
    )
      fail();
  } else if (
    !fields(config, ["apiKey", "webhookSecret", "port", "accounts"]) ||
    !credential(config.apiKey) ||
    !credential(config.webhookSecret) ||
    !Number.isInteger(config.port) ||
    config.port < 1024 ||
    config.port > 65535
  )
    fail();
  if (!Array.isArray(config.accounts) || !config.accounts.length || config.accounts.length > 64)
    fail();
  const aliases = new Set();
  for (const account of config.accounts) {
    if (
      !fields(
        account,
        ["profileId", "alias", "toolkit", "userId", "connectedAccountId"],
        ["personalConsent"],
      ) ||
      !id(account.profileId) ||
      !accountAlias(account.alias) ||
      !accountAlias(account.toolkit) ||
      !validText(account.userId, 200) ||
      !id(account.connectedAccountId) ||
      (config.mode === "connect" && account.userId !== config.userId) ||
      (account.personalConsent !== undefined &&
        (account.personalConsent !== true ||
          config.mode !== "connect" ||
          !["gmail", "github"].includes(account.toolkit)))
    )
      fail();
    const key = JSON.stringify([account.profileId, account.alias]);
    if (aliases.has(key)) fail();
    aliases.add(key);
  }
  return config;
}

function verifyEvent(secret, headers, raw, now) {
  const delivery = headers["webhook-id"],
    timestamp = headers["webhook-timestamp"],
    signatures = headers["webhook-signature"];
  if (
    !id(delivery) ||
    typeof timestamp !== "string" ||
    !/^\d{1,12}$/u.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    typeof signatures !== "string" ||
    signatures.length > 1024
  )
    throw statusError(401);
  const mac = createHmac("sha256", secret)
    .update(delivery + "." + timestamp + ".")
    .update(raw)
    .digest();
  const verified = signatures.split(/\s+/u).some((signature) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/u.test(signature)) return false;
    return timingSafeEqual(Buffer.from(signature.slice(3), "base64"), mac);
  });
  if (!verified) throw statusError(401);
  let envelope;
  try {
    envelope = JSON.parse(raw.toString("utf8"));
  } catch {
    throw statusError(400);
  }
  if (!isRecord(envelope) || typeof envelope.type !== "string") throw statusError(400);
  if (envelope.type === "shoggoth.watch.probe" && id(envelope.id)) return { probe: envelope.id };
  return parseEvent(envelope, now);
}

function parseEvent(envelope, now) {
  if (!isRecord(envelope)) return null;
  if (envelope.type !== "composio.trigger.message") return null;
  const meta = envelope.metadata;
  const occurredAt = typeof envelope.timestamp === "string" ? Date.parse(envelope.timestamp) : NaN;
  if (
    !id(envelope.id) ||
    !isRecord(meta) ||
    !triggerSlug(meta.trigger_slug) ||
    !id(meta.trigger_id) ||
    !id(meta.connected_account_id) ||
    !validText(meta.user_id, 200) ||
    !isRecord(envelope.data) ||
    !Number.isFinite(occurredAt) ||
    occurredAt > now + 300_000
  )
    throw statusError(400);
  let data = envelope.data;
  if (meta.trigger_slug === SLUG) data = normalizeMail(data);
  return {
    id: envelope.id,
    triggerId: meta.trigger_id,
    slug: meta.trigger_slug,
    accountId: meta.connected_account_id,
    userId: meta.user_id,
    occurredAt,
    data,
  };
}

// Personal realtime channels may use the V2 envelope for the same subscription.
// Normalize its delivery ID and account metadata before applying the V3 checks.
function parseConnectEvent(envelope, now) {
  if (
    !isRecord(envelope?.data) ||
    !id(envelope.log_id) ||
    !triggerSlug(envelope.type?.toUpperCase?.())
  )
    return parseEvent(envelope, now);
  const { trigger_nano_id, connection_nano_id, user_id, trigger_id, connection_id, ...data } =
    envelope.data;
  return parseEvent(
    {
      type: "composio.trigger.message",
      id: envelope.log_id,
      timestamp: envelope.timestamp,
      metadata: {
        trigger_slug: envelope.type.toUpperCase(),
        trigger_id: trigger_nano_id,
        connected_account_id: connection_nano_id,
        user_id,
      },
      data,
    },
    now,
  );
}

class ComposioWatch {
  constructor({
    secretStore,
    allowed,
    allowPersonal = () => false,
    receive,
    now = Date.now,
    fetchImpl = fetch,
    openStream = connectStream,
  }) {
    Object.assign(this, {
      secretStore,
      allowed,
      allowPersonal,
      receive,
      now,
      fetchImpl,
      openStream,
    });
    this.toolVersions = new Map();
    this.config = null;
    this.server = null;
    this.change = Promise.resolve();
    this.closed = true;
  }

  async open() {
    this.closed = false;
    this.lifetime = new AbortController();
    // Failure to unlock optional sending permissions must not break reads.
    try {
      await this.sendGrants?.open();
    } catch {
      /* closed until next open */
    }
    const raw = await this.secretStore.get(CONFIG_REF);
    if (raw && !this.closed) await this.#listen(validateConfig(JSON.parse(raw)));
  }

  // Connection replacement and the final desktop permission change share a
  // queue so neither can commit evidence for an already replaced connection.
  serializeChange(apply) {
    const operation = this.change.then(apply);
    this.change = operation.catch(() => {});
    return operation;
  }

  configure(config, replace = false, assertConsent = null) {
    if (config !== null) validateConfig(config);
    return this.serializeChange(async () => {
      if (this.closed) fail("WATCH_UNAVAILABLE");
      if (config === null) {
        await this.sendGrants?.retain([]);
        await this.secretStore.delete(CONFIG_REF);
        await this.#stop();
        return { configured: false };
      }
      if (this.config && !replace) {
        if (projectScope(this.config) !== projectScope(config))
          fail("WATCH_COMPOSIO_PROJECT_CHANGE");
        const replaced = new Set(
          config.accounts.map((row) => JSON.stringify([row.profileId, row.alias])),
        );
        config = validateConfig({
          ...config,
          accounts: this.config.accounts
            .filter((row) => !replaced.has(JSON.stringify([row.profileId, row.alias])))
            .concat(config.accounts),
        });
      }
      // Bind before committing credentials so a port collision leaves the previous working configuration intact.
      const oldServer = this.server,
        oldStream = this.stream;
      let candidate, stream;
      try {
        if (config.mode === "connect") {
          stream = this.#newStream(config);
          await stream.ready;
        } else if (oldServer?.address()?.port !== config.port)
          candidate = await this.#newServer(config.port);
        if (this.closed) fail("WATCH_CANCELED");
        await this.sendGrants?.retain(
          config.accounts
            .filter((row) => row.toolkit === "gmail")
            .map((row) => ({
              profileId: row.profileId,
              account: row.alias,
              scope: this.#route(row, config).scope,
            })),
        );
        assertConsent?.();
        await this.secretStore.put(CONFIG_REF, JSON.stringify(config), { kind: "composio-watch" });
      } catch (error) {
        if (candidate) await this.#closeServer(candidate);
        await stream?.close();
        throw error;
      }
      this.config = config;
      this.stream = stream;
      this.server = stream ? null : (candidate ?? oldServer);
      if (oldServer && oldServer !== this.server) await this.#closeServer(oldServer);
      await oldStream?.close();
      if (stream) return { configured: true, mode: "connect", receiving: stream.online };
      return { configured: true, port: config.port };
    });
  }

  async #listen(config) {
    // Pending local receipts retain their account authority even if the ingress port is temporarily busy.
    this.config = config;
    if (config.mode === "connect") {
      this.stream = this.#newStream(config);
      return;
    }
    const server = await this.#newServer(config.port);
    if (this.closed) {
      await this.#closeServer(server);
      return;
    }
    this.server = server;
  }

  get receiving() {
    return !this.closed && (this.stream?.online === true || this.server?.listening === true);
  }

  get deliveryMode() {
    return this.config?.mode === "connect" ? "event_stream" : "webhook";
  }

  personalContext() {
    if (!this.config) return null;
    if (this.config.mode !== "connect") fail("WATCH_COMPOSIO_PROJECT_CHANGE");
    const { mode, orgId, projectId, userId, userApiKey } = this.config;
    return { mode, orgId, projectId, userId, userApiKey };
  }

  async authorizePersonal(context, profileId, toolkit, connectedAccountId, assertConsent) {
    if (!this.allowPersonal(profileId)) fail("WATCH_ACCESS_DENIED");
    const existing = this.#accounts(profileId).find(
      (account) => account.toolkit === toolkit && account.connectedAccountId === connectedAccountId,
    );
    const alias = existing?.alias ?? `${toolkit}-${digest(connectedAccountId).slice(0, 16)}`;
    const result = await this.configure(
      {
        ...context,
        accounts: [
          {
            profileId,
            alias,
            toolkit,
            userId: context.userId,
            connectedAccountId,
            personalConsent: true,
          },
        ],
      },
      false,
      assertConsent,
    );
    if (!result.receiving || !this.allowPersonal(profileId)) fail("WATCH_COMPOSIO_SETUP");
    return alias;
  }

  #permitted(account) {
    return account.personalConsent
      ? this.allowPersonal(account.profileId)
      : this.allowed(account.profileId);
  }

  #newStream(config) {
    return this.openStream({
      onOnline: () => {
        if (!this.closed && this.config === config) this.onReconnect?.();
      },
      projectId: config.projectId,
      request: (path, options) => this.#request(config, path, options),
      receive: (envelope) => {
        if (this.closed || this.config !== config) return;
        let event;
        try {
          event = parseConnectEvent(envelope, this.now());
        } catch {
          return;
        }
        if (
          event &&
          event.userId === config.userId &&
          config.accounts.some(
            (account) => account.connectedAccountId === event.accountId && this.#permitted(account),
          )
        )
          this.receive(event);
      },
    });
  }

  #newServer(port) {
    const server = http.createServer(
      { maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 10_000 },
      (req, res) => {
        void this.#handle(server, req, res).then(
          (status) => res.writeHead(status).end(),
          (error) => {
            res.writeHead(error.status ?? 503, { Connection: "close" }).end();
          },
        );
      },
    );
    server.maxConnections = 16;
    server.setTimeout(15_000, (socket) => socket.destroy());
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve(server);
      });
    });
  }

  async #handle(server, req, res) {
    if (req.method !== "POST" || req.url !== WEBHOOK_PATH) throw statusError(404);
    const config = this.config;
    if (!config || this.closed || server !== this.server) throw statusError(503);
    if (Number(req.headers["content-length"]) > MAX_BODY) throw statusError(413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw statusError(413);
      chunks.push(chunk);
    }
    if (this.closed || config !== this.config || server !== this.server) throw statusError(503);
    const event = verifyEvent(
      config.webhookSecret,
      req.headers,
      Buffer.concat(chunks, size),
      this.now(),
    );
    if (event?.probe) {
      res.setHeader(
        "x-shoggoth-watch-proof",
        createHmac("sha256", config.webhookSecret)
          .update("received:" + event.probe)
          .digest("hex"),
      );
    } else if (event) this.receive(event);
    return 204;
  }

  #closeServer(server) {
    return new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  async #stop() {
    const server = this.server;
    this.config = null;
    this.server = null;
    const stream = this.stream;
    this.stream = null;
    await stream?.close();
    if (server) await this.#closeServer(server);
  }
  async close() {
    this.closed = true;
    this.lifetime?.abort();
    await this.change;
    await this.#stop();
  }

  #accounts(profileId) {
    if (!this.config || this.closed) return [];
    return this.config.accounts.filter(
      (account) => account.profileId === profileId && this.#permitted(account),
    );
  }
  #account(profileId, alias) {
    const account = this.#accounts(profileId).find((item) => item.alias === alias);
    if (!account) fail("WATCH_COMPOSIO_SETUP");
    return account;
  }
  #route(account, config = this.config) {
    return {
      accountId: account.connectedAccountId,
      userId: account.userId,
      scope: digest([
        projectScope(config),
        account.profileId,
        account.toolkit,
        account.userId,
        account.connectedAccountId,
      ]),
    };
  }
  authorized(watch, binding = watch.binding) {
    const account = this.#accounts(watch.target.profileId).find(
      (item) => item.alias === watch.definition.source.account,
    );
    return !!account && this.#route(account).scope === binding?.scope;
  }

  async #api(path, options = {}) {
    const config = this.config;
    if (!config || this.closed) fail("WATCH_COMPOSIO_SETUP");
    const result = await this.#request(config, path, options);
    if (config !== this.config || this.closed) fail("WATCH_CANCELED");
    return result;
  }

  async #request(config, path, { body, signal, responseLimit = 2 * 1024 * 1024 } = {}) {
    const signals = [AbortSignal.timeout(8000), this.lifetime.signal];
    if (signal) signals.push(signal);
    let response;
    try {
      response = await this.fetchImpl("https://backend.composio.dev/api/v3.1/" + path, {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: { ...authHeaders(config), "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any(signals),
      });
      const toolError =
        !response.ok &&
        path.startsWith("tools/execute/GMAIL_") &&
        [400, 404, 409, 422].includes(response.status);
      if (!response.ok && !toolError) {
        await response.body?.cancel();
        if ([401, 403].includes(response.status)) fail("WATCH_COMPOSIO_SETUP");
        if ([400, 404, 409, 422].includes(response.status)) fail("WATCH_COMPOSIO_PUSH");
        fail("WATCH_SOURCE_UNAVAILABLE");
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > responseLimit) fail("WATCH_SOURCE_INVALID");
        chunks.push(chunk);
      }
      const json = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
      return toolError ? { successful: false, error: json?.error ?? json, data: json?.data } : json;
    } catch (error) {
      if (error.code?.startsWith?.("WATCH_")) throw error;
      fail(signal?.aborted ? "WATCH_CANCELED" : "WATCH_SOURCE_UNAVAILABLE");
    }
  }

  followUpBinding(profileId, alias) {
    if (!this.receiving) return null;
    const account = this.#account(profileId, alias);
    return account.toolkit === "gmail" ? this.#route(account) : null;
  }

  gmailConnections(profileId) {
    return this.#accounts(profileId)
      .filter((row) => row.toolkit === "gmail")
      .map((row) => ({ account: row.alias, scope: this.#route(row).scope }));
  }

  async verifyGmailSendScope(profileId, alias, scope) {
    const account = this.#account(profileId, alias);
    const check = () => {
      if (account.toolkit !== "gmail" || this.followUpBinding(profileId, alias)?.scope !== scope)
        fail("WATCH_SOURCE_DENIED");
    };
    check();
    const signal = AbortSignal.timeout(18_000);
    await this.#checkAccount(account, signal, true);
    check();
    const result = await this.#api("tools/execute/proxy", {
      signal,
      body: {
        connected_account_id: account.connectedAccountId,
        user_id: account.userId,
        method: "GET",
        endpoint: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      },
    });
    check();
    const email = result?.data?.emailAddress;
    if (
      result?.status !== 200 ||
      result.error != null ||
      result.successful === false ||
      result.data?.error != null ||
      typeof email !== "string" ||
      !email ||
      require("./follow-up-gmail").mailbox(email) !== email.toLowerCase()
    )
      fail("WATCH_SOURCE_DENIED");
    return email.toLowerCase();
  }

  createFollowUpSender({ proofKey, verifiedGrant, readOnly, acceptance }) {
    return require("./follow-up-composio").createComposioSender({
      proofKey,
      verifiedGrant,
      readOnly,
      acceptance,
      now: this.now,
      resolve: (profileId, alias) => {
        const account = this.#account(profileId, alias);
        if (account.toolkit !== "gmail") fail("WATCH_SOURCE_DENIED");
        return this.#route(account);
      },
      request: (options) => this.#api("tools/execute/proxy", options),
    });
  }

  // Paths are built only by the metadata reader or the MIME reader. This
  // remains a private, account-bound GET, never a general model tool.
  #gmailProxy(watch, signal, assertCurrent, responseLimit) {
    const config = this.config;
    const { accountId, userId, scope } = watch.binding;
    const verify = () => {
      assertCurrent?.();
      if (signal?.aborted || config !== this.config || this.closed) fail("WATCH_CANCELED");
      const account = this.#account(watch.target.profileId, watch.definition.source.account);
      if (
        !isGmail(watch.definition.source) ||
        account.toolkit !== "gmail" ||
        this.#route(account).scope !== scope ||
        account.connectedAccountId !== accountId ||
        account.userId !== userId
      )
        fail("WATCH_SOURCE_DENIED");
    };
    verify();
    return async (path) => {
      verify();
      const result = await this.#api("tools/execute/proxy", {
        signal,
        responseLimit,
        body: {
          connected_account_id: accountId,
          user_id: userId,
          method: "GET",
          endpoint: "https://gmail.googleapis.com/gmail/v1/users/me/" + path,
        },
      });
      verify();
      if ([401, 403].includes(result?.status)) fail("WATCH_COMPOSIO_SETUP");
      if (result?.status === 404) fail("WATCH_MAIL_GONE");
      if (result?.status === 429 || result?.status >= 500) fail("WATCH_SOURCE_UNAVAILABLE");
      if (
        result?.status !== 200 ||
        result.successful === false ||
        result.error != null ||
        !isRecord(result.data) ||
        result.data.error != null
      )
        fail("WATCH_MAIL_EVIDENCE");
      return result.data;
    };
  }

  followUpMetadataReader(watch, signal, reader, originalId) {
    const request = this.#gmailProxy(watch, signal);
    const get = async (resource, id) => {
      if (!["messages", "threads"].includes(resource) || !mailId(id)) fail("WATCH_SOURCE_DENIED");
      const messageFields = "id,threadId,labelIds,historyId,internalDate,payload(headers)";
      const selection =
        resource === "messages" ? messageFields : "id,messages(" + messageFields + ")";
      return request(resource + "/" + id + "?format=metadata&fields=" + selection);
    };
    return require("./follow-up-gmail-evidence").createMetadataReader({
      reader,
      get,
      originalId,
      mail: watch.mailSync,
    });
  }

  async verifyGmailAccess(watch, signal) {
    if (!this.authorized(watch)) fail("WATCH_SOURCE_DENIED");
    const account = this.#account(watch.target.profileId, watch.definition.source.account);
    if (
      watch.binding.accountId !== account.connectedAccountId ||
      watch.binding.userId !== account.userId
    )
      fail("WATCH_SOURCE_DENIED");
    await this.#checkAccount(account, signal);
    const mailbox = await this.gmail(watch, signal).profile();
    if (watch.mailSync?.email && mailbox.email !== watch.mailSync.email)
      fail("WATCH_SOURCE_DENIED");
    if (!this.authorized(watch)) fail("WATCH_SOURCE_DENIED");
    return mailbox;
  }

  async readWatchMail(watch, id, signal, verify) {
    const get = this.#gmailProxy(watch, signal, verify, MAIL_RESPONSE_BYTES);
    await this.verifyGmailAccess(watch, signal);
    return gmailResource(id, get, verify, watch.definition.source.mail?.readBody !== false);
  }

  gmail(watch, signal, route = watch.binding) {
    const account = this.#account(watch.target.profileId, watch.definition.source.account);
    if (
      !isGmail(watch.definition.source) ||
      account.toolkit !== "gmail" ||
      !this.authorized(watch, route)
    )
      fail("WATCH_SOURCE_DENIED");
    return new GmailReader(async (slug, args) => {
      if (!this.authorized(watch, route)) fail("WATCH_SOURCE_DENIED");
      if (!this.toolVersions.has(slug)) {
        const info = await this.#api("tools/" + slug, { signal });
        if (info.slug !== slug || !validText(info.version, 64)) fail("WATCH_MAIL_EVIDENCE");
        this.toolVersions.set(slug, info.version);
      }
      if (!this.authorized(watch, route)) fail("WATCH_SOURCE_DENIED");
      const result = await this.#api("tools/execute/" + slug, {
        signal,
        body: {
          connected_account_id: account.connectedAccountId,
          user_id: account.userId,
          arguments: args,
          version: this.toolVersions.get(slug),
        },
      });
      if (!this.authorized(watch, route)) fail("WATCH_SOURCE_DENIED");
      if (result?.successful !== true || !isRecord(result.data)) {
        const details = JSON.stringify([
          result?.error,
          result?.data?.error,
          result?.data?.status_code,
        ]).slice(0, 3000);
        if (
          /UNAUTHENTICATED|invalid_grant|insufficient.*scope|permission.denied|\b401\b|\b403\b/iu.test(
            details,
          )
        )
          fail("WATCH_COMPOSIO_SETUP");
        if (
          args.page_token &&
          /(?:invalid|expired).{0,40}page.?token|page.?token.{0,40}(?:invalid|expired)/iu.test(
            details,
          )
        )
          fail("WATCH_MAIL_PAGE_EXPIRED");
        if (
          slug === "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID" &&
          /\b404\b|notFound|requested entity was not found/iu.test(details)
        )
          fail("WATCH_MAIL_GONE");
        if (
          slug === "GMAIL_LIST_HISTORY" &&
          /\b404\b|history.*(?:expired|invalid)|invalid.{0,24}history.?id|notFound/iu.test(details)
        )
          fail("WATCH_GMAIL_HISTORY_EXPIRED");
        if (
          /\b(?:429|5\d\d)\b|rate.limit|service.unavailable|temporarily unavailable/iu.test(details)
        )
          fail("WATCH_SOURCE_UNAVAILABLE");
        fail("WATCH_MAIL_EVIDENCE");
      }
      return result.data;
    });
  }
  async #type(account, slug, signal) {
    const type = await this.#api("triggers_types/" + slug, { signal });
    if (
      type?.slug !== slug ||
      type.toolkit?.slug !== account.toolkit ||
      !(type.types ?? [type.type]).includes("webhook")
    )
      fail("WATCH_COMPOSIO_PUSH");
    return type;
  }
  async #checkAccount(account, signal, send = false) {
    const query = new URLSearchParams({
      connected_account_ids: account.connectedAccountId,
      user_ids: account.userId,
      toolkit_slugs: account.toolkit,
      statuses: "ACTIVE",
      limit: "1",
    });
    const page = await this.#api("connected_accounts?" + query, { signal });
    const item = page?.items?.find(
      (item) =>
        item.id === account.connectedAccountId &&
        item.user_id === account.userId &&
        item.toolkit?.slug === account.toolkit &&
        item.status === "ACTIVE",
    );
    if (!item) fail("WATCH_COMPOSIO_SETUP");
    if (send) {
      // Use only granted scopes on this specific connection. Toolkit defaults
      // and requested auth-config scopes say nothing about an existing token.
      const raw = item.granted_scopes ?? item.state?.val?.scope ?? item.data?.scope;
      const scopes = new Set(
        typeof raw === "string" ? raw.split(/[\s,]+/u) : Array.isArray(raw) ? raw : [],
      );
      const gmail = (name) => scopes.has("https://www.googleapis.com/auth/gmail." + name);
      if (
        !scopes.has("https://mail.google.com/") &&
        !gmail("modify") &&
        !(gmail("readonly") && (gmail("send") || gmail("compose")))
      )
        fail("WATCH_SOURCE_DENIED");
    }
    return item;
  }
  async catalog(profileId, { account: alias, slug, cursor, toolkit }, signal) {
    if (!alias) {
      const accounts = this.#accounts(profileId)
        .filter((account) => !toolkit || account.toolkit === toolkit)
        .map((account) => ({ alias: account.alias, toolkit: account.toolkit }));
      if (!toolkit)
        return accounts.length ? { accounts } : { accounts, setupCommand: watchSetupCommand(true) };
      const mode = !this.config || this.config.mode === "connect" ? "connect" : "project";
      const connectorAvailable = !this.closed && (accounts.length > 0 || this.allowed(profileId));
      const result = {
        toolkit,
        accounts,
        mode,
        connectorAvailable,
        receiving: connectorAvailable && this.receiving,
      };
      if (accounts.length) return result;
      const command = watchSetupCommand(true);
      return {
        ...result,
        ...(mode === "connect"
          ? {
              accountListCommand: `composio link ${toolkit} --list`,
              accountLinkCommand: `composio link ${toolkit}`,
              setupCommand: `${command} --connect --toolkit ${toolkit}`,
            }
          : { setupCommand: `${command} --project` }),
      };
    }
    const account = this.#account(profileId, alias);
    if (slug) {
      const type = await this.#type(account, slug, signal);
      const result = { slug, config: type.config ?? {}, payload: type.payload ?? {} };
      if (slug === "GMAIL_NEW_GMAIL_MESSAGE" && isRecord(result.payload.properties)) {
        result.payload.properties = {
          ...result.payload.properties,
          sender_address: { type: "string", description: "Exact lowercase sender email address." },
          reply_sender: {
            type: "string",
            description:
              "Exact lowercase sender email address for replies with In-Reply-To or References. Empty for new threads.",
          },
        };
      }
      if (Buffer.byteLength(JSON.stringify(result)) > 20_000) fail("WATCH_SOURCE_INVALID");
      return result;
    }
    const params = new URLSearchParams({ toolkit_slugs: account.toolkit, limit: "15" });
    if (cursor) params.set("cursor", cursor);
    const page = await this.#api("triggers_types?" + params, { signal });
    if (!Array.isArray(page.items)) fail("WATCH_SOURCE_INVALID");
    return {
      triggers: page.items
        .filter(
          (type) =>
            type.toolkit?.slug === account.toolkit &&
            triggerSlug(type.slug) &&
            (type.types ?? [type.type]).includes("webhook"),
        )
        .map((type) => ({ slug: type.slug, name: literalText(type.name ?? type.slug, 128) })),
      nextCursor: page.next_cursor ?? null,
    };
  }
  async preview(watch, signal) {
    if (!this.receiving) fail("WATCH_COMPOSIO_SETUP");
    const { account: alias, slug } = watch.definition.source;
    const account = this.#account(watch.target.profileId, alias);
    await Promise.all([this.#type(account, slug, signal), this.#checkAccount(account, signal)]);
    return this.#route(account);
  }
  async subscribe(watch, signal, assertCurrent, findActive) {
    if (!this.receiving) fail("WATCH_COMPOSIO_SETUP");
    const { account: alias, slug, config } = watch.definition.source;
    const account = this.#account(watch.target.profileId, alias);
    const route = this.#route(account);
    const fresh =
      watch.test?.ok && watch.test.epoch === watch.epoch && watch.test.expiresAt > this.now();
    const prior = fresh ? watch.test.binding : watch.binding;
    if (route.scope !== prior?.scope) fail("WATCH_TEST_REQUIRED");
    await this.#checkAccount(account, signal);
    assertCurrent();
    if (!this.authorized(watch, route)) fail("WATCH_COMPOSIO_SETUP");
    const mailbox = isGmail(watch.definition.source)
      ? await this.gmail(watch, signal, route).profile()
      : null;
    if (
      mailbox &&
      (Object.keys(config).some(
        (key) => !["interval", "labelIds", "query", "userId"].includes(key),
      ) ||
        (config.userId &&
          config.userId !== "me" &&
          String(config.userId).toLowerCase() !== mailbox.email) ||
        (config.labelIds !== undefined && !validText(config.labelIds, 160)) ||
        (config.query && !validText(config.query, 2048)))
    )
      fail("WATCH_SOURCE_DENIED");
    assertCurrent();
    if (!this.authorized(watch, route)) fail("WATCH_COMPOSIO_SETUP");
    const existing = findActive?.(route, mailbox);
    if (existing) return { ...route, triggerId: existing, ...(mailbox && { mailbox }) };
    const result = await this.#api("trigger_instances/" + slug + "/upsert", {
      signal,
      body: {
        connected_account_id: account.connectedAccountId,
        user_id: account.userId,
        trigger_config: config,
        type: "webhook",
      },
    });
    if (result?.type !== "webhook" || !id(result.trigger_id)) fail("WATCH_COMPOSIO_PUSH");
    if (!this.authorized(watch, route)) fail("WATCH_COMPOSIO_SETUP");
    return { ...route, triggerId: result.trigger_id, ...(mailbox && { mailbox }) };
  }
}

module.exports = {
  ComposioWatch,
  isComposioConnector,
  validateConfig,
  authHeaders,
  eventEvidence: require("./condition-watch-event-evidence").eventEvidence,
  verifyEvent,
};
