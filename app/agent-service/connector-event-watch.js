"use strict";

const http = require("node:http");
const { randomBytes, createHmac } = require("node:crypto");
const {
  fields,
  validText,
  digest,
  fail,
  accountAlias,
  triggerSlug,
  eventField,
  watchSetupCommand,
} = require("./condition-watch-protocol");
const { webhookProviders, githubDocs } = require("./connector-watch-providers");
const { decodeWebhook, equal, error } = require("./connector-webhook");

const { GmailWatchHistory } = require("./gmail-watch-history");
const REF = "condition-watch.connectors";
const setupCommand = watchSetupCommand();
const id = (s) => typeof s === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/u.test(s);
const credential = (s) => typeof s === "string" && /^[!-~]{8,512}$/u.test(s);
const randomKey = () => randomBytes(32).toString("hex");
const hookPath = (key) => "/webhooks/connector/" + key;
const socketKinds = ["home-assistant", "mijia", "tessie"];
const directoryKinds = ["filesystem", "obsidian"];
const streamKinds = [...directoryKinds, "lark-cli", "agently-mail", "mcp-resource", ...socketKinds];
const streams = (p) => streamKinds.includes(p);

function validateGrant(row) {
  if (
    !fields(
      row,
      ["provider", "profileId", "serverId", "alias"],
      [
        "events",
        "resource",
        "matchField",
        "principal",
        "audience",
        "secret",
        "expiresAt",
        "gmail",
        "vault",
      ],
    ) ||
    !id(row.profileId) ||
    !id(row.serverId) ||
    !accountAlias(row.alias) ||
    (!Object.hasOwn(webhookProviders, row.provider) && !streams(row.provider)) ||
    (row.resource !== undefined && !validText(row.resource, 1024)) ||
    (row.matchField !== undefined && (!eventField(row.matchField) || !row.resource)) ||
    (row.secret !== undefined && row.secret !== null && !credential(row.secret)) ||
    (row.expiresAt !== undefined && (!Number.isSafeInteger(row.expiresAt) || row.expiresAt <= 0))
  )
    fail();
  const spec = webhookProviders[row.provider];
  if (row.provider === "github") {
    if (
      !/^\d{1,22}$/u.test(row.resource ?? "") ||
      !Array.isArray(row.events) ||
      !row.events.length ||
      row.events.length > 128 ||
      row.events.some((x) => !triggerSlug(x)) ||
      new Set(row.events).size !== row.events.length
    )
      fail();
  } else if (row.events !== undefined) fail();
  if (row.provider === "obsidian" ? !validText(row.vault, 200) : row.vault !== undefined) fail();
  if (directoryKinds.includes(row.provider) && !row.resource) fail();
  if (spec?.auth === "canva" && (!row.matchField || !row.resource)) fail();
  if (
    spec?.auth === "higgsfield" &&
    (!credential(row.secret) ||
      (!/^[a-f0-9-]{36}$/iu.test(row.resource ?? "") && row.resource !== "pending"))
  )
    fail();
  if (
    row.gmail !== undefined &&
    (spec?.auth !== "google" ||
      !row.principal ||
      !fields(row.gmail, ["email", "topic", "clientId", "clientSecret", "refreshToken"]) ||
      !/^[^\s@]+@[^\s@]+$/u.test(row.gmail.email) ||
      !/^projects\/[A-Za-z0-9_.-]+\/topics\/[A-Za-z0-9_.-]+$/u.test(row.gmail.topic) ||
      ![row.gmail.clientId, row.gmail.clientSecret, row.gmail.refreshToken].every(credential))
  )
    fail();
  if (spec?.auth === "private-url" && row.secret) fail();
  if (spec?.auth === "plaid") {
    if (!credential(row.secret) || !id(row.principal) || row.audience !== undefined) fail();
  } else if (row.principal !== undefined || row.audience !== undefined) {
    if (
      spec?.auth !== "google" ||
      !/^[\w.+-]+@[\w.-]+\.gserviceaccount\.com$/u.test(row.principal ?? "") ||
      !validText(row.audience, 512) ||
      !row.audience.startsWith("https://") ||
      !/^projects\/[^/]+\/subscriptions\/[^/]+$/u.test(row.resource ?? "")
    )
      fail();
  }
  if (
    [
      "graph",
      "google",
      "evernote",
      "withings",
      "alert-url",
      "strava",
      "highlevel",
      "fal",
      "plaid",
    ].includes(spec?.auth) &&
    !row.resource
  )
    fail();
  if (["mcp-resource", "agently-mail"].includes(row.provider) && !row.resource) fail();
  if (socketKinds.includes(row.provider)) {
    if (
      !credential(row.secret) ||
      !(row.provider === "tessie" ? /^[A-HJ-NPR-Z0-9]{17}$/u : /^[a-z0-9_]+\.[a-z0-9_]+$/u).test(
        row.resource ?? "",
      )
    )
      fail();
  } else if (streams(row.provider) && row.secret) fail();
  if (streams(row.provider) && (row.matchField || row.principal || row.expiresAt)) fail();
  return row;
}

class ConnectorEventWatch {
  constructor({
    secretStore,
    authority,
    receive,
    receiveNativeGmailHint,
    receivePullHint,
    streamDriver,
    hasWatch,
    candidates,
    now = Date.now,
    fetchImpl = fetch,
  }) {
    Object.assign(this, {
      secretStore,
      authority,
      receive,
      receiveNativeGmailHint,
      receivePullHint,
      streamDriver,
      hasWatch,
      candidates,
      now,
      fetchImpl,
    });
    this.gmail = new GmailWatchHistory({ now, fetchImpl });
    this.retryAt = new Map();
    this.config = { port: 18819, routes: [] };
    this.closed = true;
    this.server = null;
    this.change = Promise.resolve();
  }
  async open() {
    this.closed = false;
    this.lifetime = new AbortController();
    const raw = await this.secretStore.get(REF);
    if (this.closed || !raw) return;
    const config = JSON.parse(raw);
    if (!Array.isArray(config.routes) || config.routes.some((r) => !/^[a-f0-9]{64}$/u.test(r.key)))
      fail("WATCH_UNAVAILABLE");
    this.config = config;
    this.#armGmail();
    if (config.routes.some((r) => !streams(r.provider)))
      this.server = await this.#listen(config.port);
  }
  #write(action) {
    const next = this.change.then(async () => {
      if (this.closed) fail("WATCH_UNAVAILABLE");
      return action();
    });
    this.change = next.catch(() => {});
    return next;
  }
  async #persist(config) {
    await this.secretStore.put(REF, JSON.stringify(config), { kind: "connector-watch" });
    this.config = config;
    this.#armGmail();
  }
  #armGmail() {
    clearTimeout(this.renewTimer);
    if (this.closed) return;
    const rows = this.config.routes.filter(
      (r) => r.gmail && !r.historyExpired && this.#permitted(r),
    );
    if (!rows.length) return;
    const due = (r) => Math.max(this.gmail.nextRenewal(r), this.retryAt.get(r.key) || 0);
    const row = rows.reduce((a, b) => (due(a) < due(b) ? a : b));
    this.renewTimer = setTimeout(
      () => {
        void this.#write(async () => {
          const current = this.config.routes.find((r) => r.key === row.key);
          if (!current || !this.#permitted(current)) return;
          try {
            const metadata = await this.gmail.renew(current, this.lifetime.signal);
            this.retryAt.delete(row.key);
            await this.#persist({
              ...this.config,
              routes: this.config.routes.map((r) => (r === current ? { ...r, ...metadata } : r)),
            });
          } catch {
            this.retryAt.set(row.key, this.now() + 300_000);
          }
        })
          .catch(() => {})
          .finally(() => this.#armGmail());
      },
      Math.max(1000, Math.min(2_147_000_000, due(row) - this.now())),
    );
    this.renewTimer.unref();
  }
  configure(input, assertConsent) {
    return this.#write(async () => {
      assertConsent?.();
      const { port = this.config.port, grant, remove, inspect } = input;
      if (
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535 ||
        Number(!!grant) + Number(!!remove) + Number(!!inspect) !== 1
      )
        fail();
      const selected = grant ?? remove ?? inspect;
      if (
        !grant &&
        (!fields(selected, ["profileId", "alias"]) ||
          !id(selected.profileId) ||
          !accountAlias(selected.alias))
      )
        fail();
      const same = (row) => row.profileId === selected.profileId && row.alias === selected.alias;
      const existing = this.config.routes.find(same);
      if (inspect) {
        if (!existing) fail("WATCH_CONNECTOR_SETUP");
        return {
          provider: existing.provider,
          path: hookPath(existing.key),
          port: this.config.port,
          ...(existing.provider === "notion" && existing.secret
            ? { verificationToken: existing.secret }
            : {}),
        };
      }
      if (remove) {
        if (existing)
          await this.#persist({
            ...this.config,
            routes: this.config.routes.filter((row) => !same(row)),
          });
        if (!this.config.routes.some((row) => !streams(row.provider))) await this.#stopHttp();
        return { removed: !!existing };
      }
      validateGrant(grant);
      const authority = this.authority(grant);
      if (!authority) fail("WATCH_CONNECTOR_SETUP");
      if (existing?.historyExpired) fail("WATCH_GMAIL_HISTORY_EXPIRED");
      const next = this.config.routes.filter((row) => !same(row));
      if (next.length >= 128) fail("WATCH_CAPACITY");
      if (
        existing &&
        (existing.provider !== grant.provider ||
          existing.serverId !== grant.serverId ||
          existing.authority !== authority ||
          (existing.resource !== grant.resource &&
            !(
              ["graph", "higgsfield"].includes(webhookProviders[grant.provider]?.auth) &&
              existing.resource === "pending"
            )) ||
          existing.matchField !== grant.matchField ||
          existing.principal !== grant.principal ||
          existing.audience !== grant.audience ||
          existing.gmail?.email !== grant.gmail?.email ||
          existing.gmail?.topic !== grant.gmail?.topic ||
          (grant.provider === "github" && grant.secret && !equal(existing.secret, grant.secret)))
      )
        fail("WATCH_CONFLICT");
      if (this.server && port !== this.config.port) fail("WATCH_CONFLICT");
      const autoSecret =
        !streams(grant.provider) &&
        ![
          "notion",
          "asana",
          "challenge-url",
          "evernote",
          "withings",
          "alert-url",
          "highlevel",
          "fal",
          "canva",
          "private-url",
        ].includes(webhookProviders[grant.provider]?.auth);
      const secret = grant.secret ?? existing?.secret ?? (autoSecret ? randomKey() : null);
      const row = { ...grant, authority, key: existing?.key ?? randomKey(), secret };
      const candidate = !streams(row.provider) && !this.server ? await this.#listen(port) : null;
      try {
        if (directoryKinds.includes(row.provider))
          row.dirIdentity = await this.streamDriver.directoryIdentity(row, this.lifetime.signal);
        if (row.gmail)
          Object.assign(
            row,
            await this.gmail.renew({ ...row, cursor: existing?.cursor }, this.lifetime.signal),
          );
        assertConsent?.();
        await this.#persist({ port, routes: [...next, row] });
      } catch (e) {
        if (candidate) await this.#closeHttp(candidate);
        throw e;
      }
      if (candidate) this.server = candidate;
      return {
        configured: true,
        port,
        ...(streams(row.provider) ? {} : { path: hookPath(row.key), secret }),
      };
    });
  }
  revokeServer(serverId) {
    if (this.closed || !this.config.routes.some((r) => r.serverId === serverId))
      return Promise.resolve();
    return this.#write(async () => {
      await this.#persist({
        ...this.config,
        routes: this.config.routes.filter((r) => r.serverId !== serverId),
      });
      if (!this.config.routes.some((r) => !streams(r.provider))) await this.#stopHttp();
    });
  }
  async #saveSecret(row, value) {
    await this.#write(async () => {
      const current = this.config.routes.find((r) => r.key === row.key);
      if (
        !current ||
        (current !== row && !equal(current.secret, value)) ||
        (current.secret && !equal(current.secret, value))
      )
        throw error(401);
      if (!current.secret)
        await this.#persist({
          ...this.config,
          routes: this.config.routes.map((r) => (r === current ? { ...r, secret: value } : r)),
        });
    });
  }
  #listen(port) {
    const server = http.createServer(
      { maxHeaderSize: 12_288, headersTimeout: 10_000, requestTimeout: 20_000 },
      (req, res) => {
        void this.#handle(server, req).then(
          (result) => {
            res.writeHead(result.status, {
              "content-type": result.type ?? "text/plain",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              ...result.headers,
            });
            res.end(result.body ?? "");
          },
          (cause) => {
            res.writeHead(cause.status ?? 503, { connection: "close" }).end();
          },
        );
      },
    );
    server.maxConnections = 32;
    server.setTimeout(20_000, (socket) => socket.destroy());
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve(server);
      });
    });
  }
  async #handle(server, req) {
    if (this.closed || server !== this.server) throw error(503);
    const u = new URL(req.url, "http://localhost");
    const key = /^\/webhooks\/connector\/([a-f0-9]{64})$/u.exec(u.pathname)?.[1];
    const row = key && this.config.routes.find((r) => equal(r.key, key) && !streams(r.provider));
    if (!row || !this.#permitted(row)) throw error(404);
    if (Number(req.headers["content-length"]) > 25 * 1024 * 1024) throw error(413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 25 * 1024 * 1024) throw error(413);
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks, size);
    if (req.method === "POST" && req.headers["x-shoggoth-probe"]) {
      const nonce = req.headers["x-shoggoth-probe"];
      if (!/^[a-f0-9]{32}$/u.test(nonce) || raw.length) throw error(400);
      return {
        status: 204,
        headers: {
          "x-shoggoth-watch-proof": createHmac("sha256", row.key).update(nonce).digest("hex"),
        },
      };
    }
    const result = await decodeWebhook(
      row,
      { method: req.method, query: u.searchParams, headers: req.headers, raw },
      this.now(),
      { saveSecret: (value) => this.#saveSecret(row, value), fetchImpl: this.fetchImpl },
    );
    if (result.events?.length) {
      if (this.closed || !this.config.routes.includes(row) || !this.#permitted(row))
        throw error(503);
      for (const event of result.events) {
        if (row.gmail) await this.#gmailEvent(row, event);
        else this.#deliver(row, event);
      }
    }
    return result;
  }
  async #gmailEvent(row, event) {
    await this.#write(async () => {
      const current = this.config.routes.find((r) => r.key === row.key);
      if (!current || !this.#permitted(current) || current.historyExpired) throw error(503);
      if (event.data?.emailAddress !== current.gmail.email) throw error(401);
      const b = this.#binding(current, "GMAIL_NEW_MESSAGE");
      let cursor;
      try {
        const value = event.data.historyId;
        if (
          (typeof value !== "string" && !Number.isSafeInteger(value)) ||
          !/^[1-9]\d{0,29}$/u.test(value)
        )
          throw error(400);
        const historyId = String(value);
        if (this.hasWatch && !this.hasWatch(b.triggerId)) {
          // A private thread follow-up never authorizes an inbox sweep.
          // Persist its wake-up first. If cursor persistence fails, a replay
          // hits the same event key and cannot claim a second action.
          if (BigInt(historyId) <= BigInt(current.cursor)) return;
          cursor = historyId;
          await this.receiveNativeGmailHint?.({
            slug: "GMAIL_NEW_MESSAGE",
            historyId: cursor,
            triggerId: b.triggerId,
            accountId: b.accountId,
            userId: b.userId,
          });
        } else
          cursor = await this.gmail.receive(
            current,
            { ...event.data, historyId },
            (incoming) => {
              if (!this.#permitted(current) || this.closed) throw error(503);
              this.#deliver(current, incoming);
            },
            this.lifetime.signal,
          );
      } catch (e) {
        if (e.code === "WATCH_GMAIL_HISTORY_EXPIRED")
          await this.#persist({
            ...this.config,
            routes: this.config.routes.map((r) =>
              r === current ? { ...r, historyExpired: true } : r,
            ),
          });
        throw e;
      }
      if (cursor !== current.cursor)
        await this.#persist({
          ...this.config,
          routes: this.config.routes.map((r) => (r === current ? { ...r, cursor } : r)),
        });
    });
  }
  #deliver(row, event) {
    const b = this.#binding(row, event.slug);
    if (
      row.provider === "github" &&
      event.data?.repository?.private === false &&
      String(event.data.repository.id) === row.resource
    )
      this.receivePullHint?.(row.profileId, event);
    this.receive({
      id: event.id,
      slug: event.slug,
      occurredAt: event.occurredAt ?? this.now(),
      data: event.data,
      accountId: b.accountId,
      userId: b.userId,
      triggerId: b.triggerId,
    });
  }
  #permitted(row) {
    return (
      !this.closed &&
      this.authority(row) === row.authority &&
      (row.expiresAt ?? Infinity) > this.now()
    );
  }
  #binding(row, slug) {
    const scope = digest([
      row.key,
      row.authority,
      row.provider,
      row.profileId,
      row.alias,
      row.resource ?? null,
      ...(row.dirIdentity ? [row.dirIdentity] : []),
    ]);
    return {
      scope,
      accountId: row.serverId,
      userId: row.profileId,
      triggerId: digest([scope, slug]),
      provider: row.provider,
      mode:
        row.provider === "agently-mail"
          ? "long_poll"
          : streams(row.provider)
            ? "event_stream"
            : "webhook",
    };
  }
  #account(profileId, alias) {
    const row = this.config.routes.find(
      (r) => r.profileId === profileId && r.alias === alias && this.#permitted(r),
    );
    if (!row) fail("WATCH_CONNECTOR_SETUP");
    return row;
  }
  async #agentlyCandidates(profileId, signal) {
    if (this.closed || !id(profileId) || !this.streamDriver?.agentlyMailAccounts)
      fail("WATCH_CONNECTOR_SETUP");
    const available = await this.streamDriver.agentlyMailAccounts(profileId, signal);
    if (this.closed || signal?.aborted) fail("WATCH_CANCELED");
    return available.flatMap(({ serverId, email }) => {
      const grant = { profileId, serverId, provider: "agently-mail", resource: email };
      const authority = this.authority(grant);
      if (!authority) return [];
      const existing = this.config.routes.find(
        (row) =>
          row.serverId === serverId &&
          row.provider === grant.provider &&
          row.resource === email &&
          row.profileId === profileId &&
          this.#permitted(row),
      );
      const alias =
        existing?.alias ??
        "agent-mail-" + digest([profileId, serverId, authority, email]).slice(0, 16);
      return [
        {
          account: { alias, email, configured: !!existing },
          grant: { ...grant, alias },
          authority,
        },
      ];
    });
  }
  async agentlyMailAccounts(profileId, signal) {
    return (await this.#agentlyCandidates(profileId, signal)).map((row) => row.account);
  }
  async authorizeAgentlyMail(profileId, alias, email, assertConsent, signal) {
    if (typeof assertConsent !== "function" || assertConsent() === false)
      fail("WATCH_ACCESS_DENIED");
    const candidates = await this.#agentlyCandidates(profileId, signal);
    const selected = candidates.find(
      ({ account }) => account.alias === alias && account.email === email,
    );
    if (!selected) fail("WATCH_CONNECTOR_SETUP");
    const { grant, authority, account } = selected;
    const check = () => {
      if (signal?.aborted || this.closed) fail("WATCH_CANCELED");
      if (this.authority(grant) !== authority || assertConsent() === false)
        fail("WATCH_ACCESS_DENIED");
    };
    check();
    if (!account.configured) await this.configure({ grant }, check);
    check();
    const row = this.#account(profileId, alias);
    if (row.resource !== email || row.serverId !== grant.serverId || row.authority !== authority)
      fail("WATCH_CONFLICT");
    return { ...account, configured: true };
  }
  async readWatchMail(watch, id, signal, verify) {
    const { kind, slug, account } = watch.definition.source;
    const row = this.#account(watch.target.profileId, account);
    const check = () => {
      verify();
      const current = this.#account(watch.target.profileId, account);
      const binding = this.#binding(current, slug);
      if (
        kind !== "connector_event" ||
        current.provider !== watch.binding?.provider ||
        ["scope", "triggerId", "accountId", "userId"].some(
          (key) => binding[key] !== watch.binding?.[key],
        )
      )
        fail("WATCH_SOURCE_DENIED");
    };
    check();
    if (row.provider === "agently-mail" && slug === "NEW_MAIL")
      return this.streamDriver.readWatchMail(row, id, signal, check);
    if (row.provider === "google-workspace" && row.gmail && slug === "GMAIL_NEW_MESSAGE") {
      const route = this.nativeGmailRoute(watch);
      return this.gmail.readWatchMail(
        row.gmail,
        id,
        signal,
        () => {
          check();
          route.verify();
        },
        watch.definition.source.mail?.readBody !== false,
      );
    }
    fail("WATCH_SOURCE_DENIED");
  }
  #events(row, signal) {
    if (row.gmail)
      return [
        {
          slug: "GMAIL_NEW_MESSAGE",
          fields: ["id", "threadId", "sender", "subject", "date", "snippet"],
        },
      ];
    if (streams(row.provider)) return this.streamDriver.catalog(row, signal);
    return (row.events ?? ["NEW_EVENT"]).map((slug) => ({
      slug,
      ...(row.provider === "github" ? { payloadDocs: githubDocs } : {}),
    }));
  }
  async catalog(profileId, { account }, signal) {
    if (!account) {
      const rows = this.config.routes.filter(
        (row) => row.profileId === profileId && this.#permitted(row),
      );
      return {
        availableConnectors: this.candidates?.(profileId) ?? [],
        accounts: rows.map((r) => ({
          alias: r.alias,
          provider: r.provider,
          mode: this.#binding(r, "").mode,
          ...(r.expiresAt ? { expiresAt: r.expiresAt } : {}),
        })),
        setupCommand,
      };
    }
    const row = this.#account(profileId, account);
    const triggers = await this.#events(row, signal);
    this.#account(profileId, account);
    return {
      account,
      provider: row.provider,
      triggers,
      ...(row.provider === "github" ? { repositoryId: row.resource } : {}),
      ...(webhookProviders[row.provider] ? { docs: webhookProviders[row.provider].docs } : {}),
    };
  }
  authorized(watch, binding = watch.binding) {
    try {
      const { account, slug } = watch.definition.source;
      const row = this.#account(watch.target.profileId, account);
      return (
        this.#binding(row, slug).scope === binding?.scope &&
        (!row.events || row.events.includes(slug))
      );
    } catch {
      return false;
    }
  }
  isReceiving(watch) {
    if (!this.authorized(watch)) return false;
    const row = this.#account(watch.target.profileId, watch.definition.source.account);
    if (row.gmail && (row.historyExpired || row.gmailExpiresAt <= this.now())) return false;
    return streams(watch.binding.provider)
      ? this.streamDriver.receiving(watch.binding.triggerId)
      : this.server?.listening === true;
  }
  // Reuse the already configured, authenticated Pub/Sub listener. The
  // private grant and its callback URL never leave this controller.
  nativeGmailRoute(watch) {
    const { kind, slug, account } = watch.definition.source;
    if (kind !== "connector_event" || slug !== "GMAIL_NEW_MESSAGE") fail("WATCH_SOURCE_DENIED");
    const row = this.#account(watch.target.profileId, account);
    if (
      row.provider !== "google-workspace" ||
      !row.gmail ||
      !row.principal ||
      !row.audience ||
      !row.authority ||
      !/^\d{1,30}$/u.test(row.cursor) ||
      !Number.isSafeInteger(row.gmailExpiresAt)
    )
      fail("WATCH_CONNECTOR_SETUP");
    if (row.historyExpired) fail("WATCH_GMAIL_HISTORY_EXPIRED");
    const route = this.#binding(row, slug);
    if (!this.isReceiving({ ...watch, binding: route })) fail("WATCH_CONNECTOR_SETUP");
    // Renewal and inbox cursor advancement do not change the grant.
    const scope = digest(["native-gmail-v1", route.scope, row.principal, row.audience, row.gmail]);
    const binding = { ...route, scope };
    const verify = () => {
      if (this.nativeGmailRoute(watch).binding.scope !== scope) fail("WATCH_SOURCE_DENIED");
    };
    return {
      binding,
      email: row.gmail.email,
      cursor: row.cursor,
      verify,
      reader: (signal, options) =>
        this.gmail.followUpReader(
          row.gmail,
          signal,
          () => {
            if (signal?.aborted) fail("WATCH_CANCELED");
            verify();
          },
          options,
        ),
    };
  }
  async preview(watch, signal) {
    const { account, slug } = watch.definition.source,
      row = this.#account(watch.target.profileId, account);
    if (
      !streams(row.provider) &&
      (!this.server?.listening || (["notion", "asana"].includes(row.provider) && !row.secret))
    )
      fail("WATCH_CONNECTOR_SETUP");
    if (row.historyExpired) fail("WATCH_GMAIL_HISTORY_EXPIRED");
    if (row.gmail && row.gmailExpiresAt <= this.now()) fail("WATCH_CONNECTOR_SETUP");
    if (
      ["graph", "higgsfield"].includes(webhookProviders[row.provider]?.auth) &&
      row.resource === "pending"
    )
      fail("WATCH_CONNECTOR_SETUP");
    if (!(await this.#events(row, signal)).some((event) => event.slug === slug))
      fail("WATCH_CONNECTOR_EVENT");
    if (!this.#permitted(row)) fail("WATCH_CONNECTOR_SETUP");
    return this.#binding(row, slug);
  }
  async subscribe(watch, signal, assertCurrent) {
    const next = await this.preview(watch, signal);
    const prior =
      watch.test?.ok && watch.test.epoch === watch.epoch && watch.test.expiresAt > this.now()
        ? watch.test.binding
        : watch.binding;
    if (prior?.scope !== next.scope) fail("WATCH_TEST_REQUIRED");
    assertCurrent();
    return next;
  }
  get hasStreams() {
    return (
      this.config.routes.some((row) => streams(row.provider)) || this.streamDriver?.active?.size > 0
    );
  }
  sync(watches) {
    if (this.closed || !this.streamDriver) return;
    const targets = new Map();
    for (const w of watches) {
      if (w.state !== "enabled" || !streams(w.binding?.provider) || !this.authorized(w)) continue;
      const slug = w.definition.source.slug,
        row = this.#account(w.target.profileId, w.definition.source.account);
      targets.set(w.binding.triggerId, {
        row,
        slug,
        deliver: (event) => {
          if (!this.#permitted(row) || !this.config.routes.includes(row))
            fail("WATCH_SOURCE_DENIED");
          this.#deliver(row, { ...event, slug });
        },
      });
    }
    this.streamDriver.sync(targets);
  }
  #closeHttp(server) {
    return new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  async #stopHttp() {
    const server = this.server;
    this.server = null;
    if (server) await this.#closeHttp(server);
  }
  async close() {
    this.closed = true;
    clearTimeout(this.renewTimer);
    this.lifetime?.abort();
    this.retryAt.clear();
    await this.change;
    await this.#stopHttp();
    await this.streamDriver?.close();
    this.config = { port: 18819, routes: [] };
  }
}
module.exports = {
  ConnectorEventWatch,
  validateGrant,
  setupCommand,
  streamKinds,
  socketKinds,
  directoryKinds,
};
