"use strict";
const crypto = require("node:crypto");
const {
  auth,
  refreshAuthorization,
  extractWWWAuthenticateParams,
  RegistrationRejectedError,
  OAuthError,
} = require("@modelcontextprotocol/client");
const { CONNECTOR_PUBLIC_MESSAGES } = require("../core/connector-errors");
const { serviceError } = require("./security");
const { McpOAuthCallback, DEFAULT_CALLBACK_PORT } = require("./mcp-oauth-callback");
const {
  endpointOf,
  boundedHttpResponse,
  validOAuthToken,
  assertSafeOAuthUrl,
  resolveOAuthEndpoint,
  createPinnedDispatcher,
} = require("./mcp-transport-utils");
const { McpDeviceAuthorization, deviceProfile } = require("./mcp-device-authorization");
const {
  GOOGLE_ISSUER,
  isGeminiNotebookOAuth,
  startGeminiNotebookAuthorization,
  exchangeGeminiNotebookCode,
  refreshGeminiNotebookTokens,
} = require("./gemini-notebook-oauth");
const { sameGoogleDesktopClient } = require("./google-desktop-client");
const SESSION_LIFETIME_MS = 5 * 60_000;
function oauthError(code = "MCP_AUTH_REQUIRED") {
  return serviceError(
    code,
    CONNECTOR_PUBLIC_MESSAGES[code] || "MCP 授权未完成，请在连接器页面重新登录",
  );
}
class McpOAuthClient {
  constructor({
    store,
    secrets,
    googleDesktopClient,
    callback,
    callbackPort,
    fetch: fetchImpl = require("./mcp-http-fetch").getMcpFetch(),
    now = Date.now,
    onChange = null,
    deviceSleep,
    lookup,
  } = {}) {
    if (!store || !secrets || typeof fetchImpl !== "function")
      throw new TypeError("McpOAuthClient requires store and encrypted secrets");
    this.store = store;
    this.secrets = secrets;
    this.googleDesktopClient = googleDesktopClient;
    this.fetch = fetchImpl;
    this.now = now;
    this.onChange = onChange;
    this.lookup = lookup;
    const configuredPort =
      callbackPort ?? Number(process.env.SHOGGOTH_MCP_OAUTH_CALLBACK_PORT || DEFAULT_CALLBACK_PORT);
    this.callback = callback || new McpOAuthCallback({ port: configuredPort, now });
    this.sessions = new Map();
    this.refreshing = new Map();
    this.challenges = new Map();
    this.closed = false;
    this.device = new McpDeviceAuthorization({
      fetch: (input, init) => this._oauthFetch(input, init, { preserveTransient: true }),
      now,
      ...(deviceSleep ? { wait: deviceSleep } : {}),
    });
  }
  open() {
    for (const id of this.sessions.keys()) this.cancel(id);
    this.closed = false;
    this.sessions.clear();
    this.refreshing.clear();
    this.challenges.clear();
    this.callback.open?.();
    return this;
  }
  get redirectUri() {
    return this.callback.redirectUri;
  }
  _record(id) {
    const record = this.store.getPrivate?.(id) ?? this.store.get(id);
    if (!record || !record.enabled || record.transport?.kind !== "remote") throw oauthError();
    endpointOf(record.transport.url);
    return record;
  }
  _changed(session) {
    try {
      const result = this.onChange?.({
        id: session.id,
        signInId: session.signInId,
        status: session.status,
        errorCode: session.errorCode || null,
      });
      Promise.resolve(result).catch(() => {});
    } catch {}
  }
  _active(session) {
    return (
      !this.closed &&
      this.sessions.get(session.signInId) === session &&
      ["starting", "pending", "exchanging"].includes(session.status) &&
      this.now() < session.expiresAt
    );
  }
  _oauthFetchFor({ serverUrl, customServer }, { preserveTransient = false } = {}) {
    return (input, init) =>
      this._oauthFetch(input, init, { preserveTransient, serverUrl, customServer });
  }
  async _oauthFetch(input, init = {}, options = false) {
    const {
      preserveTransient = false,
      serverUrl = null,
      customServer = false,
    } = typeof options === "boolean" ? { preserveTransient: options } : options || {};
    const rawUrl = input instanceof URL ? input.href : input.url || input;
    const { url, loopback } = assertSafeOAuthUrl(rawUrl, serverUrl, customServer);
    let pinnedDispatcher = null;
    if (!loopback) {
      const proxied = Boolean(this.fetch.usesProxyFor?.(url));
      const shouldPinDns =
        Boolean(this.lookup) ||
        typeof this.fetch.usesProxyFor === "function" ||
        this.fetch === globalThis.fetch;
      if (!proxied && shouldPinDns) {
        // The URL passed validation above. A blocked DNS answer during a
        // refresh must not be reported as a rejected OAuth grant.
        const { addresses } = await resolveOAuthEndpoint(url, {
          serverUrl,
          customServer,
          lookup: this.lookup,
        }).catch((error) => {
          if (preserveTransient && error.code === "MCP_SERVER_URL_INVALID")
            throw oauthError("MCP_OAUTH_DNS_BLOCKED");
          throw error;
        });
        pinnedDispatcher = createPinnedDispatcher(url.hostname, addresses);
      }
    }
    const signal = init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(90000)])
      : AbortSignal.timeout(90000);
    let raw;
    try {
      raw = await this.fetch(url, {
        ...init,
        dispatcher: pinnedDispatcher || undefined,
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (error?.code === "MCP_SERVER_URL_INVALID") throw error;
      throw oauthError("MCP_SERVER_CONNECTION_FAILED");
    } finally {
      if (pinnedDispatcher) void pinnedDispatcher.close().catch(() => {});
    }
    if (raw.status >= 300 && raw.status < 400) {
      void raw.body?.cancel().catch(() => {});
      throw oauthError("MCP_OAUTH_REDIRECT_REJECTED");
    }
    if (preserveTransient && (raw.status === 408 || raw.status === 429 || raw.status >= 500)) {
      void raw.body?.cancel().catch(() => {});
      throw oauthError("MCP_SERVER_CONNECTION_FAILED");
    }
    const response = boundedHttpResponse(raw);
    // Authorization-server error descriptions may echo secrets. Only the standard code is allowed into SDK errors/logs.
    if (!response.ok) {
      let error = "server_error";
      try {
        const value = await response.json();
        if (typeof value.error === "string" && /^[a-z_]{1,64}$/u.test(value.error))
          error = value.error;
      } catch {}
      return new Response(JSON.stringify({ error }), {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    }
    return response;
  }
  _provider(session) {
    return {
      get redirectUrl() {
        return session.redirectUri;
      },
      get clientMetadata() {
        return {
          client_name: "Shoggoth",
          redirect_uris: [session.redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: session.client?.client_secret
            ? session.client.token_endpoint_auth_method || "client_secret_basic"
            : "none",
        };
      },
      state: () => session.state,
      clientInformation: (context) => {
        // Discovery has already validated the issuer. Without a registration
        // endpoint (or a client metadata URL from us), the user must supply a client.
        if (
          !session.client &&
          session.discovery?.authorizationServerMetadata &&
          !session.discovery.authorizationServerMetadata.registration_endpoint
        )
          throw oauthError("MCP_OAUTH_CLIENT_REQUIRED");
        if (session.client && context?.issuer) {
          if (session.client.issuer && session.client.issuer !== context.issuer)
            throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
          session.client = { ...session.client, issuer: context.issuer };
        }
        return session.client;
      },
      saveClientInformation: (value) => {
        if (!this._active(session)) throw oauthError("MCP_OAUTH_CANCELLED");
        if (session.preRegistered && value.client_id !== session.client.client_id)
          throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
        session.client = value;
      },
      tokens: () => undefined,
      saveTokens: (value) => {
        if (!this._active(session)) throw oauthError("MCP_OAUTH_CANCELLED");
        if (
          !validOAuthToken(value.access_token) ||
          String(value.token_type || "Bearer").toLowerCase() !== "bearer"
        )
          throw oauthError("MCP_SERVER_RESPONSE_INVALID");
        session.tokens = {
          ...value,
          expiresAt: Number.isFinite(value.expires_in)
            ? this.now() + value.expires_in * 1000
            : null,
        };
      },
      redirectToAuthorization: (value) => {
        session.authorizationUrl = assertSafeOAuthUrl(
          value.href,
          session.serverUrl,
          session.customServer,
        ).url.href;
      },
      saveCodeVerifier: (value) => {
        session.verifier = value;
      },
      codeVerifier: () => {
        if (!this._active(session) || !session.verifier) throw oauthError();
        return session.verifier;
      },
      saveDiscoveryState: (value) => {
        session.discovery = value;
      },
      discoveryState: () => session.discovery,
      invalidateCredentials: (scope) => {
        if (scope === "all" || scope === "tokens") session.tokens = undefined;
        if (scope === "all" || scope === "verifier") session.verifier = undefined;
        if (scope === "all" || scope === "discovery") session.discovery = undefined;
        if ((scope === "all" || scope === "client") && !session.preRegistered)
          session.client = undefined;
      },
    };
  }
  async start(id) {
    if (this.closed) throw oauthError("MCP_OAUTH_CANCELLED");
    const record = this._record(id);
    for (const current of this.sessions.values())
      if (current.id === id && this._active(current)) this.cancel(current.signInId);
    await Promise.allSettled(
      [...this.sessions.values()]
        .filter((current) => current.id === id && current.completion)
        .map((current) => current.completion),
    );
    for (const [key, current] of this.sessions)
      if (this.now() >= current.expiresAt && !this._active(current)) this.sessions.delete(key);
    if (this.sessions.size >= 64) throw oauthError("MCP_OAUTH_SESSION_LIMIT");
    const saved = record.secretRef ? await this.secrets.get(record.secretRef) : {};
    if (!saved) throw oauthError("MCP_CREDENTIALS_LOCKED");
    const redirectUri = this.redirectUri;
    const preRegistered = record.auth?.kind === "oauth-client";
    const geminiNotebook = isGeminiNotebookOAuth(record);
    const shared = geminiNotebook ? await this.googleDesktopClient?.get() : null;
    let client = shared || saved.oauthClient;
    if (client?.clientId) {
      client = {
        client_id: client.clientId,
        ...(client.clientSecret
          ? {
              client_secret: client.clientSecret,
              token_endpoint_auth_method: "client_secret_basic",
            }
          : { token_endpoint_auth_method: "none" }),
        ...(client.issuer ? { issuer: client.issuer } : {}),
      };
    }
    if (client?.redirectUri && client.redirectUri !== redirectUri) {
      if (preRegistered) throw oauthError("MCP_OAUTH_REDIRECT_CHANGED");
      client = undefined;
    }
    if (client) {
      client = { ...client };
      delete client.redirectUri;
    }
    const profile = deviceProfile(record, client);
    if (profile) return this._startDevice(record, saved, profile);
    if (client?.shoggothProfileId) throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
    if (preRegistered && !client?.client_id) throw oauthError("MCP_OAUTH_CLIENT_REQUIRED");
    if (
      (saved.oauthClient?.geminiNotebook || saved.oauthDiscovery?.geminiNotebook) &&
      !geminiNotebook
    )
      throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
    if (geminiNotebook) {
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/u.test(client.client_id))
        throw oauthError("MCP_SECRET_INVALID");
      client = {
        ...client,
        issuer: GOOGLE_ISSUER,
        geminiNotebook: true,
        token_endpoint_auth_method: client.client_secret ? "client_secret_post" : "none",
      };
    }
    const session = {
      id,
      signInId: crypto.randomUUID(),
      state: crypto.randomBytes(32).toString("base64url"),
      redirectUri,
      client,
      preRegistered,
      status: "starting",
      createdAt: this.now(),
      expiresAt: this.now() + SESSION_LIFETIME_MS,
      geminiNotebook,
      // Bind discovery to this exact server URL. Saved discovery is only reused for a refresh.
      discovery: undefined,
      serverUrl: record.transport.url,
      customServer: record.source?.kind === "custom",
      verifier: undefined,
      tokens: undefined,
    };
    this.sessions.set(session.signInId, session);
    try {
      await this.callback.register({
        id: session.signInId,
        state: session.state,
        expiresAt: session.expiresAt,
        onCode: (input) => {
          session.completion = this._finish(session, input);
          return session.completion;
        },
        onError: (code) => this._fail(session, code),
      });
      if (geminiNotebook) {
        const { authorizationUrl, codeVerifier } = await startGeminiNotebookAuthorization(
          client,
          redirectUri,
          session.state,
        );
        session.authorizationUrl = authorizationUrl.href;
        session.verifier = codeVerifier;
        session.discovery = { geminiNotebook: true, authorizationServerUrl: GOOGLE_ISSUER };
      } else {
        const result = await auth(this._provider(session), {
          serverUrl: session.serverUrl,
          forceReauthorization: true,
          fetchFn: this._oauthFetchFor(session),
          ...this.challenges.get(id),
        });
        if (result !== "REDIRECT") throw oauthError();
      }
      if (
        !this._active(session) ||
        !session.authorizationUrl ||
        !session.verifier ||
        !session.discovery
      )
        throw oauthError();
      session.status = "pending";
      this._changed(session);
      return this.get(session.signInId);
    } catch (error) {
      const code = [
        "MCP_OAUTH_CALLBACK_UNAVAILABLE",
        "MCP_OAUTH_CLIENT_REQUIRED",
        "MCP_SERVER_CONNECTION_FAILED",
        "MCP_OAUTH_DNS_BLOCKED",
        "MCP_SERVER_URL_INVALID",
        "MCP_OAUTH_REDIRECT_REJECTED",
      ].includes(error?.code)
        ? error.code
        : error instanceof RegistrationRejectedError && [400, 401, 403].includes(error.status)
          ? "MCP_OAUTH_REGISTRATION_DENIED"
          : "MCP_AUTH_REQUIRED";
      this._fail(session, code);
      throw oauthError(session.errorCode);
    }
  }
  _deviceConfiguration(record) {
    return JSON.stringify({
      source: record.source,
      transport: record.transport,
      auth: record.auth,
      secretRef: record.secretRef,
    });
  }
  _deviceCurrent(session) {
    if (
      !this._active(session) ||
      this._deviceConfiguration(this._record(session.id)) !== session.configuration
    )
      throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
  }
  async _startDevice(record, saved, profile) {
    const session = {
      id: record.id,
      signInId: crypto.randomUUID(),
      status: "starting",
      profile,
      redirectUri: null,
      configuration: this._deviceConfiguration(record),
      originalCredentials: JSON.stringify([saved.oauthClient || null, saved.oauthToken || null]),
      expiresAt: this.now() + SESSION_LIFETIME_MS,
      abort: new AbortController(),
    };
    this.sessions.set(session.signInId, session);
    try {
      const grant = await this.device.start(profile, session.abort.signal);
      this._deviceCurrent(session);
      Object.assign(session, {
        grant,
        userCode: grant.userCode,
        expiresAt: grant.expiresAt,
        authorizationUrl: profile.verificationUri,
        status: "pending",
      });
      this._changed(session);
      session.completion = this._finishDevice(session).catch(() =>
        this._fail(session, "MCP_CREDENTIALS_LOCKED"),
      );
      return this.get(session.signInId);
    } catch (error) {
      this._fail(
        session,
        [
          "MCP_OAUTH_CANCELLED",
          "MCP_OAUTH_CLIENT_CHANGED",
          "MCP_SERVER_CONNECTION_FAILED",
        ].includes(error?.code)
          ? error.code
          : "MCP_OAUTH_FAILED",
      );
      throw oauthError(session.errorCode);
    }
  }
  async _finishDevice(session) {
    let committed;
    try {
      const token = await this.device.authorize(
        session.profile,
        session.grant,
        session.abort.signal,
      );
      this._deviceCurrent(session);
      const latest = await this.secrets.read(session.id);
      this._deviceCurrent(session);
      if (
        JSON.stringify([latest?.oauthClient || null, latest?.oauthToken || null]) !==
        session.originalCredentials
      )
        throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
      session.status = "exchanging";
      const p = session.profile;
      const secretRef = await this.secrets.write(session.id, {
        oauthClient: {
          client_id: p.clientId,
          issuer: p.issuer,
          token_endpoint_auth_method: "none",
          shoggothProfileId: p.id,
        },
        oauthToken: token,
        oauthDiscovery: {
          serverUrl: p.serverUrl,
          authorizationServerUrl: p.issuer,
          authorizationServerMetadata: { issuer: p.issuer, token_endpoint: p.tokenEndpoint },
          deviceProfileId: p.id,
        },
        oauthCodeVerifier: null,
      });
      committed = token.access_token;
      this._deviceCurrent(session);
      this.store.update({
        id: session.id,
        patch: { secretRef, auth: { kind: "oauth-client" } },
        expectedRevision: this.store.revision,
      });
      session.status = "authorized";
      session.authorizationUrl = null;
      session.userCode = null;
      session.grant = null;
      this._changed(session);
    } catch (error) {
      if (committed) {
        const latest = await this.secrets.read(session.id);
        if (latest?.oauthToken?.access_token === committed)
          await this.secrets.write(session.id, { oauthToken: null });
      }
      if (error?.code === "MCP_OAUTH_EXPIRED") {
        this.get(session.signInId);
        if (session.status !== "expired") {
          this._fail(session, error.code);
          session.status = "expired";
        }
      } else
        this._fail(
          session,
          ["MCP_OAUTH_DENIED", "MCP_OAUTH_CLIENT_CHANGED", "MCP_SERVER_CONNECTION_FAILED"].includes(
            error?.code,
          )
            ? error.code
            : "MCP_OAUTH_FAILED",
        );
    }
  }
  async _finish(session, { code, iss }) {
    if (!this._active(session) || session.status !== "pending")
      throw oauthError("MCP_OAUTH_CANCELLED");
    session.status = "exchanging";
    try {
      if (session.geminiNotebook) {
        const tokens = await exchangeGeminiNotebookCode(session.client, {
          code,
          iss,
          redirectUri: session.redirectUri,
          codeVerifier: session.verifier,
          fetchFn: this._oauthFetchFor(session, { preserveTransient: true }),
        });
        if (this._active(session))
          session.tokens = { ...tokens, expiresAt: this.now() + tokens.expires_in * 1000 };
      } else {
        const result = await auth(this._provider(session), {
          serverUrl: session.serverUrl,
          authorizationCode: code,
          iss,
          fetchFn: this._oauthFetchFor(session),
        });
        if (result !== "AUTHORIZED") throw oauthError();
      }
      if (!this._active(session) || !session.tokens) throw oauthError();
      const current = this._record(session.id);
      if (
        current.transport.url !== session.serverUrl ||
        (session.geminiNotebook && !isGeminiNotebookOAuth(current))
      )
        throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
      if (session.geminiNotebook) {
        const shared = await this.googleDesktopClient?.get();
        if (shared && !sameGoogleDesktopClient(shared, session.client))
          throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
        if (!this._active(session)) throw oauthError("MCP_OAUTH_CANCELLED");
      }
      // Activate OAuth only after the encrypted token write and the cancellation check.
      const secretRef = await this.secrets.write(
        session.id,
        JSON.parse(
          JSON.stringify({
            oauthClient: { ...session.client, redirectUri: session.redirectUri },
            oauthToken: session.tokens,
            oauthDiscovery: { ...session.discovery, serverUrl: session.serverUrl },
            oauthCodeVerifier: null,
          }),
        ),
      );
      if (!this._active(session)) {
        await this.secrets.write(session.id, { oauthToken: null });
        throw oauthError("MCP_OAUTH_CANCELLED");
      }
      if (current.auth?.kind === "none") {
        this.store.update({
          id: session.id,
          patch: { secretRef, auth: { kind: "oauth-dcr" } },
          expectedRevision: this.store.revision,
        });
      } else if (!current.secretRef) {
        this.store.update?.({
          id: session.id,
          patch: { secretRef },
          expectedRevision: this.store.revision,
        });
      }
      session.status = "authorized";
      session.authorizationUrl = null;
      session.state = null;
      session.verifier = null;
      session.tokens = null;
      this._changed(session);
    } catch (error) {
      const code = [
        "MCP_OAUTH_CLIENT_CHANGED",
        "MCP_OAUTH_CANCELLED",
        "MCP_OAUTH_EXPIRED",
        "MCP_CREDENTIALS_LOCKED",
        "MCP_SERVER_CONNECTION_FAILED",
        "MCP_SERVER_RESPONSE_INVALID",
        "MCP_SERVER_RESPONSE_TOO_LARGE",
        "MCP_OAUTH_REDIRECT_REJECTED",
        "MCP_OAUTH_DNS_BLOCKED",
        "MCP_SERVER_URL_INVALID",
      ].includes(error?.code)
        ? error.code
        : "MCP_OAUTH_FAILED";
      this._fail(session, code);
      throw oauthError(code);
    }
  }
  _fail(session, code) {
    if (["cancelled", "authorized", "expired"].includes(session.status)) return;
    this.callback.cancel(session.signInId);
    session.abort?.abort();
    session.grant = null;
    session.userCode = null;
    session.status = "failed";
    session.errorCode = code;
    session.authorizationUrl = null;
    session.verifier = null;
    session.tokens = null;
    session.state = null;
    this._changed(session);
  }
  get(signInId) {
    const session = this.sessions.get(signInId);
    if (!session) throw oauthError("MCP_OAUTH_SESSION_NOT_FOUND");
    if (
      ["pending", "starting", "exchanging"].includes(session.status) &&
      this.now() >= session.expiresAt
    ) {
      this.callback.cancel(signInId);
      session.abort?.abort();
      session.grant = null;
      session.userCode = null;
      session.status = "expired";
      session.errorCode = "MCP_OAUTH_EXPIRED";
      session.authorizationUrl = null;
      session.verifier = null;
      session.state = null;
      this._changed(session);
    }
    return Object.freeze({
      id: session.id,
      signInId,
      status: session.status,
      authorizationUrl: session.status === "pending" ? session.authorizationUrl : null,
      redirectUri: session.redirectUri,
      expiresAt: session.expiresAt,
      errorCode: session.errorCode || null,
      flow: session.profile ? "device" : "redirect",
      userCode: session.status === "pending" ? session.userCode || null : null,
      installationUrl: session.profile?.installationUrl || null,
    });
  }
  cancel(signInId) {
    const session = this.sessions.get(signInId);
    if (!session || ["authorized", "failed", "cancelled", "expired"].includes(session.status))
      return false;
    this.callback.cancel(signInId);
    session.abort?.abort();
    session.grant = null;
    session.userCode = null;
    session.status = "cancelled";
    session.authorizationUrl = null;
    session.verifier = null;
    session.tokens = null;
    session.state = null;
    this._changed(session);
    return true;
  }
  async noteUnauthorized(id, response) {
    try {
      const challenge = extractWWWAuthenticateParams(response);
      this.challenges.set(id, challenge);
    } catch {}
  }
  async authorization(id, { forceRefresh = false } = {}) {
    const record = this._record(id);
    const saved = record.secretRef ? await this.secrets.get(record.secretRef) : {};
    if (!saved) throw oauthError("MCP_CREDENTIALS_LOCKED");
    if (!saved.oauthToken) throw oauthError();
    if (saved.oauthClient?.geminiNotebook || saved.oauthDiscovery?.geminiNotebook) {
      const discovery = saved.oauthDiscovery;
      if (
        !isGeminiNotebookOAuth(record) ||
        !discovery?.geminiNotebook ||
        discovery.serverUrl !== record.transport.url ||
        discovery.authorizationServerUrl !== GOOGLE_ISSUER ||
        !saved.oauthClient?.geminiNotebook ||
        saved.oauthClient.issuer !== GOOGLE_ISSUER
      )
        throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
      const shared = await this.googleDesktopClient?.get();
      if (shared && !sameGoogleDesktopClient(shared, saved.oauthClient)) {
        this._changed({ id, status: "signedOut" });
        throw oauthError();
      }
    }
    if (saved.oauthClient?.shoggothProfileId || saved.oauthDiscovery?.deviceProfileId) {
      const profile = deviceProfile(record, saved.oauthClient),
        discovery = saved.oauthDiscovery;
      if (
        !profile ||
        discovery?.deviceProfileId !== profile.id ||
        discovery.serverUrl !== profile.serverUrl ||
        discovery.authorizationServerUrl !== profile.issuer ||
        discovery.authorizationServerMetadata?.token_endpoint !== profile.tokenEndpoint
      )
        throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
    }
    const token = saved.oauthToken;
    if (
      !forceRefresh &&
      (token.expiresAt === null ||
        token.expiresAt === undefined ||
        token.expiresAt > this.now() + 30000)
    ) {
      if (
        !validOAuthToken(token.access_token) ||
        String(token.token_type || "Bearer").toLowerCase() !== "bearer"
      )
        throw oauthError();
      return { Authorization: `Bearer ${token.access_token}` };
    }
    if (this.refreshing.has(id)) return this.refreshing.get(id);
    const promise = this._refresh(id, record, saved);
    this.refreshing.set(id, promise);
    try {
      return await promise;
    } finally {
      if (this.refreshing.get(id) === promise) this.refreshing.delete(id);
    }
  }
  async _refresh(id, record, saved) {
    const discovery = saved.oauthDiscovery;
    const configuration = this._deviceConfiguration(record);
    if (
      !saved.oauthToken.refresh_token ||
      !saved.oauthClient ||
      discovery?.serverUrl !== record.transport.url ||
      !discovery.authorizationServerUrl
    )
      throw oauthError();
    try {
      const target = {
        serverUrl: record.transport.url,
        customServer: record.source?.kind === "custom",
      };
      const resource = discovery.resourceMetadata?.resource || record.transport.url;
      const client = { ...saved.oauthClient };
      delete client.redirectUri;
      const profile = discovery.deviceProfileId ? deviceProfile(record, client) : null;
      if (
        discovery.deviceProfileId &&
        (!profile ||
          discovery.authorizationServerUrl !== profile.issuer ||
          discovery.authorizationServerMetadata?.token_endpoint !== profile.tokenEndpoint)
      )
        throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
      let tokens;
      if (discovery.geminiNotebook) {
        tokens = await refreshGeminiNotebookTokens(
          client,
          saved.oauthToken.refresh_token,
          this._oauthFetchFor(target, { preserveTransient: true }),
        );
      } else if (profile) tokens = await this.device.refresh(profile, saved.oauthToken);
      else
        tokens = await refreshAuthorization(discovery.authorizationServerUrl, {
          metadata: discovery.authorizationServerMetadata,
          clientInformation: client,
          refreshToken: saved.oauthToken.refresh_token,
          resource,
          fetchFn: this._oauthFetchFor(target, { preserveTransient: true }),
        });
      // Readiness checks update status/timestamps without changing credentials.
      // Fence the actual resource/client configuration and token generation.
      if (this.closed || this._deviceConfiguration(this._record(id)) !== configuration)
        throw oauthError("MCP_OAUTH_CANCELLED");
      // A header-injection response still quarantines this grant. A truncated
      // or malformed provider response cannot replace the saved credentials.
      if (/[\r\n\0]/u.test(tokens.access_token)) throw oauthError();
      if (
        !validOAuthToken(tokens.access_token) ||
        String(tokens.token_type || "Bearer").toLowerCase() !== "bearer" ||
        (tokens.refresh_token !== undefined && !validOAuthToken(tokens.refresh_token))
      )
        throw oauthError("MCP_SERVER_RESPONSE_INVALID");
      if (discovery.geminiNotebook) {
        const shared = await this.googleDesktopClient?.get();
        if (shared && !sameGoogleDesktopClient(shared, saved.oauthClient))
          throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
      }
      const value = {
        ...tokens,
        issuer: saved.oauthToken.issuer,
        expiresAt: Number.isFinite(tokens.expires_in)
          ? this.now() + tokens.expires_in * 1000
          : null,
      };
      await this.secrets.write(id, JSON.parse(JSON.stringify({ oauthToken: value })), {
        expectedOAuthToken: saved.oauthToken,
      });
      return { Authorization: `Bearer ${value.access_token}` };
    } catch (error) {
      // A failed request does not prove the grant was revoked. Keep the last
      // credentials on DNS, transport, provider and storage failures. Never
      // replay a token POST or invalidate a newer sign-in on a late response.
      const rejected =
        error?.code === "MCP_AUTH_REQUIRED" ||
        (error instanceof OAuthError && ["invalid_grant", "invalid_token"].includes(error.code));
      if (!rejected) {
        if (error?.code === "MCP_SERVER_URL_INVALID") throw oauthError();
        if (
          [
            "MCP_OAUTH_DNS_BLOCKED",
            "MCP_OAUTH_REDIRECT_REJECTED",
            "MCP_OAUTH_CLIENT_CHANGED",
            "MCP_OAUTH_CANCELLED",
            "MCP_CREDENTIALS_LOCKED",
            "MCP_SERVER_RESPONSE_TOO_LARGE",
            "MCP_SERVER_RESPONSE_INVALID",
          ].includes(error?.code)
        )
          throw oauthError(error.code);
        if (
          error instanceof OAuthError &&
          ["invalid_client", "unauthorized_client"].includes(error.code)
        )
          throw oauthError("MCP_OAUTH_CLIENT_CHANGED");
        throw oauthError("MCP_SERVER_CONNECTION_FAILED");
      }
      if (this.closed || this._deviceConfiguration(this._record(id)) !== configuration)
        throw oauthError("MCP_OAUTH_CANCELLED");
      await this.secrets.write(id, { oauthToken: null }, { expectedOAuthToken: saved.oauthToken });
      this._changed({ id, status: "signedOut" });
      throw oauthError();
    }
  }
  async cancelServer(id) {
    const matching = [...this.sessions.values()].filter((session) => session.id === id);
    for (const session of matching) this.cancel(session.signInId);
    await Promise.allSettled(
      matching.filter((session) => session.completion).map((session) => session.completion),
    );
    if (this.refreshing.has(id)) await this.refreshing.get(id).catch(() => {});
  }
  async close() {
    this.closed = true;
    for (const id of this.sessions.keys()) this.cancel(id);
    await this.callback.close();
    await Promise.allSettled([
      ...this.refreshing.values(),
      ...[...this.sessions.values()]
        .filter((session) => session.completion)
        .map((session) => session.completion),
    ]);
  }
}
module.exports = { McpOAuthClient, SESSION_LIFETIME_MS };
