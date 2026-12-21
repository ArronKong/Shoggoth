#!/usr/bin/env node
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { McpOAuthClient } = require("../app/agent-service/mcp-oauth-client");
const { McpConnectorSecrets } = require("../app/agent-service/mcp-connector-secrets");
const { createMcpFetch } = require("../app/agent-service/mcp-http-fetch");
const {
  isLoopbackHostname,
  isPublicIpAddress,
  assertSafeOAuthUrl,
  resolveOAuthEndpoint,
  createPinnedDispatcher,
} = require("../app/agent-service/mcp-transport-utils");

function memorySecrets() {
  const values = new Map();
  return new McpConnectorSecrets({
    secretStore: {
      get: async (id) => values.get(id) ?? null,
      put: async (id, raw) => values.set(id, raw),
      delete: async (id) => values.delete(id),
    },
  });
}

function storeOf(...items) {
  const map = new Map(items.map((item) => [item.id, item]));
  return {
    revision: 1,
    get: (id) => map.get(id),
    getPrivate: (id) => map.get(id),
    update({ id, patch }) {
      map.set(id, { ...map.get(id), ...patch });
      this.revision++;
    },
  };
}

function remoteRecord(id, url, auth = "oauth-dcr") {
  return {
    id,
    name: id,
    enabled: true,
    secretRef: null,
    transport: { kind: "remote", protocol: "streamable-http", url },
    auth: { kind: auth },
    updatedAt: 1,
  };
}

async function freePort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startSinkServer() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ hit: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startMockOAuthServer(metadataOverride = {}) {
  let origin = "";
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin);
    requests.push({ method: req.method, pathname: url.pathname });
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json(200, {
        resource: `${origin}/mcp`,
        authorization_servers: metadataOverride.authorization_servers || [origin],
        scopes_supported: ["read"],
      });
    }
    if (
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/openid-configuration"
    ) {
      return json(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
        ...metadataOverride.authorizationServerMetadata,
      });
    }
    if (url.pathname === "/register") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const registration = body ? JSON.parse(body) : {};
        json(201, { ...registration, client_id: "same-origin-client", client_id_issued_at: 1 });
      });
      return;
    }
    return json(404, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    port: server.address().port,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("IP classification rejects loopback, RFC1918, link-local, CGNAT, ULA, and IPv4-mapped IPv6 addresses", () => {
  const blocked = [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "127.0.0.2",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.0.1",
    "192.168.255.254",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:93.184.216.34",
    "fe80::1",
    "fe80::1%en0",
    "febf::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "ff02::1",
    "2002:7f00:0001::1",
    "64:ff9b::127.0.0.1",
    "64:ff9b:1::93.184.216.34",
  ];
  for (const ip of blocked) {
    assert.equal(isPublicIpAddress(ip), false, `expected ${ip} to be rejected as non-public`);
  }
  const allowed = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "100.63.255.255",
    "100.128.0.1",
    "140.82.114.3",
    "172.15.255.255",
    "172.32.0.1",
    "2606:2800:220:1:248:1893:25c8:1946",
  ];
  for (const ip of allowed) {
    assert.equal(isPublicIpAddress(ip), true, `expected ${ip} to be accepted as public`);
  }
  assert.equal(isLoopbackHostname("localhost"), true);
  assert.equal(isLoopbackHostname("localhost."), true);
  assert.equal(isLoopbackHostname("sub.localhost"), true);
  assert.equal(isLoopbackHostname("127.0.0.1"), true);
  assert.equal(isLoopbackHostname("[::1]"), true);
  assert.equal(isLoopbackHostname("example.com"), false);
});

test("McpOAuthClient.start blocks cross-port loopback registration_endpoint (local proof scenario)", async () => {
  const sink = await startSinkServer();
  const oauthServer = await startMockOAuthServer({
    authorizationServerMetadata: {
      registration_endpoint: `http://127.0.0.1:${sink.port}/inert-ssrf-check`,
    },
  });
  const store = storeOf(remoteRecord("mcp-ssrf-test", `${oauthServer.origin}/mcp`));
  const secrets = memorySecrets();
  const client = new McpOAuthClient({ store, secrets, callbackPort: await freePort() });
  try {
    await assert.rejects(client.start("mcp-ssrf-test"), { code: "MCP_SERVER_URL_INVALID" });
    assert.equal(sink.hits.length, 0, "request to unrelated loopback port must be blocked");
  } finally {
    await client.close();
    await oauthServer.close();
    await sink.close();
  }
});

test("loopback serverUrl blocks cross-port authorization_servers, cross-host loopback, and cross-port refresh token_endpoint", async () => {
  const sink = await startSinkServer();
  const oauthServer = await startMockOAuthServer({
    authorization_servers: [sink.origin],
  });
  const store = storeOf(remoteRecord("loopback-as", `${oauthServer.origin}/mcp`));
  const secrets = memorySecrets();
  const client = new McpOAuthClient({ store, secrets, callbackPort: await freePort() });
  try {
    await assert.rejects(client.start("loopback-as"), { code: "MCP_SERVER_URL_INVALID" });
    assert.equal(sink.hits.length, 0);

    // Cross-host loopback pivot (127.0.0.1 -> localhost on same port) must also be rejected.
    assert.throws(
      () =>
        assertSafeOAuthUrl(
          `http://localhost:${oauthServer.port}/register`,
          `${oauthServer.origin}/mcp`,
        ),
      { code: "MCP_SERVER_URL_INVALID" },
    );

    // Tampered stored discovery pointing refresh token_endpoint to another local port must be blocked.
    const secretRef = await secrets.write("loopback-as", {
      oauthClient: { client_id: "c1", token_endpoint_auth_method: "none" },
      oauthToken: {
        access_token: "old-token",
        refresh_token: "old-refresh",
        token_type: "Bearer",
        expiresAt: 1,
      },
      oauthDiscovery: {
        serverUrl: `${oauthServer.origin}/mcp`,
        authorizationServerUrl: oauthServer.origin,
        authorizationServerMetadata: {
          issuer: oauthServer.origin,
          token_endpoint: `${sink.origin}/token`,
        },
      },
    });
    store.update({ id: "loopback-as", patch: { secretRef } });
    await assert.rejects(client.authorization("loopback-as", { forceRefresh: true }), {
      code: "MCP_AUTH_REQUIRED",
    });
    assert.equal(sink.hits.length, 0);
  } finally {
    await client.close();
    await oauthServer.close();
    await sink.close();
  }
});

test("remote https serverUrl rejects loopback, http, and private IP registration_endpoint and discovery targets", async () => {
  const sink = await startSinkServer();
  const forbiddenTargets = [
    `http://127.0.0.1:${sink.port}/register`,
    `https://127.0.0.1:${sink.port}/register`,
    `http://localhost:${sink.port}/register`,
    `https://localhost:${sink.port}/register`,
    "https://sub.localhost/register",
    `http://[::1]:${sink.port}/register`,
    `https://[::1]:${sink.port}/register`,
    "http://auth.example.com/register",
    "https://10.0.0.1/register",
    "https://172.16.0.1/register",
    "https://192.168.1.1/register",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/register",
    "https://0.0.0.0/register",
    "https://[::ffff:127.0.0.1]/register",
    "https://[::ffff:10.0.0.1]/register",
    "https://[fe80::1]/register",
    "https://[fc00::1]/register",
  ];

  for (const registrationEndpoint of forbiddenTargets) {
    const serverUrl = "https://remote-mcp.example.com/mcp";
    const store = storeOf(remoteRecord("remote-ssrf", serverUrl));
    const secrets = memorySecrets();
    const fetched = [];
    const client = new McpOAuthClient({
      store,
      secrets,
      callbackPort: await freePort(),
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      fetch: async (input) => {
        const href = input instanceof URL ? input.href : String(input);
        fetched.push(href);
        if (href.includes("/.well-known/oauth-protected-resource")) {
          return Response.json({
            resource: serverUrl,
            authorization_servers: ["https://remote-mcp.example.com"],
          });
        }
        if (href.includes("/.well-known/oauth-authorization-server")) {
          return Response.json({
            issuer: "https://remote-mcp.example.com",
            authorization_endpoint: "https://remote-mcp.example.com/authorize",
            token_endpoint: "https://remote-mcp.example.com/token",
            registration_endpoint: registrationEndpoint,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported: ["none"],
            code_challenge_methods_supported: ["S256"],
          });
        }
        throw new Error(`unexpected fetch to ${href}`);
      },
    });
    try {
      await assert.rejects(client.start("remote-ssrf"), { code: "MCP_SERVER_URL_INVALID" });
      assert.equal(
        fetched.some(
          (href) =>
            href.includes(new URL(registrationEndpoint).hostname) &&
            href.includes(new URL(registrationEndpoint).pathname),
        ),
        false,
        `fetch must never be called for forbidden target ${registrationEndpoint}`,
      );
    } finally {
      await client.close();
    }
  }
  assert.equal(sink.hits.length, 0);
  await sink.close();
});

test("DNS resolution rejects private/loopback/mixed records and pins validated public IP against DNS rebinding", async () => {
  // 1. Mixed public + private DNS answer must be rejected.
  await assert.rejects(
    resolveOAuthEndpoint("https://dual.example.com/register", {
      serverUrl: "https://remote.example.com/mcp",
      lookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    }),
    { code: "MCP_SERVER_URL_INVALID" },
  );

  // 2. Hostname resolving to loopback or link-local IP is rejected before fetch.
  for (const ip of [
    "127.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
  ]) {
    let fetchCalled = false;
    const store = storeOf(remoteRecord("dns-private", "https://remote.example.com/mcp"));
    const client = new McpOAuthClient({
      store,
      secrets: memorySecrets(),
      callbackPort: await freePort(),
      lookup: async () => [{ address: ip, family: ip.includes(":") ? 6 : 4 }],
      fetch: async () => {
        fetchCalled = true;
        return Response.json({});
      },
    });
    try {
      await assert.rejects(client.start("dns-private"), { code: "MCP_SERVER_URL_INVALID" });
      assert.equal(fetchCalled, false, `must block hostname resolving to ${ip}`);
    } finally {
      await client.close();
    }
  }

  // 3. DNS rebinding: lookup returns public IP first, then 127.0.0.1 on subsequent calls.
  // The pinned Undici dispatcher must keep returning the validated public IP without re-querying DNS.
  let lookupCalls = 0;
  const rebindingLookup = async () => {
    lookupCalls += 1;
    if (lookupCalls === 1) return [{ address: "93.184.216.34", family: 4 }];
    return [{ address: "127.0.0.1", family: 4 }];
  };

  let capturedDispatcher;
  const store = storeOf(remoteRecord("dns-rebind", "https://remote.example.com/mcp"));
  const client = new McpOAuthClient({
    store,
    secrets: memorySecrets(),
    callbackPort: await freePort(),
    lookup: rebindingLookup,
    fetch: async (_input, init) => {
      capturedDispatcher = init.dispatcher;
      return Response.json({ ok: true });
    },
  });
  try {
    const res = await client._oauthFetch(
      "https://rebind.example.com/token",
      {},
      { serverUrl: "https://remote.example.com/mcp" },
    );
    assert.equal(res.status, 200);
    assert.equal(lookupCalls, 1, "DNS lookup must run once for the request");
    assert.ok(capturedDispatcher, "non-proxied remote OAuth fetch must attach a pinned dispatcher");
  } finally {
    await client.close();
  }

  // Verify createPinnedDispatcher directly for both `all: true`, single-address, and host mismatch.
  let pinnedConnectLookup;
  class SpyAgent {
    constructor(opts) {
      pinnedConnectLookup = opts.connect.lookup;
    }
  }
  createPinnedDispatcher("rebind.example.com", [{ address: "93.184.216.34", family: 4 }], {
    Agent: SpyAgent,
  });
  const allResult = await new Promise((resolve, reject) => {
    pinnedConnectLookup("rebind.example.com", { all: true }, (err, list) =>
      err ? reject(err) : resolve(list),
    );
  });
  assert.deepEqual(allResult, [{ address: "93.184.216.34", family: 4 }]);
  const singleResult = await new Promise((resolve, reject) => {
    pinnedConnectLookup("REBIND.EXAMPLE.COM.", {}, (err, address, family) =>
      err ? reject(err) : resolve({ address, family }),
    );
  });
  assert.deepEqual(singleResult, { address: "93.184.216.34", family: 4 });
  await assert.rejects(
    new Promise((resolve, reject) => {
      pinnedConnectLookup("other.example.com", { all: true }, (err, list) =>
        err ? reject(err) : resolve(list),
      );
    }),
    { code: "MCP_SERVER_URL_INVALID" },
  );
});

test("Composio synthetic DNS routes stay bound to the exact HTTPS resource and OAuth endpoints", async () => {
  const serverUrl = "https://connect.composio.dev/mcp";
  const routes = ["198.18.1.39", "198.19.0.1"].map((address) => ({ address, family: 4 }));
  const options = { serverUrl, lookup: async () => routes };
  const tokenUrl = "https://login.composio.dev/oauth2/token";
  for (const url of [
    "https://connect.composio.dev/.well-known/oauth-protected-resource/mcp",
    "https://connect.composio.dev/.well-known/oauth-protected-resource",
    "https://connect.composio.dev/.well-known/oauth-authorization-server",
    "https://login.composio.dev/oauth2/register",
    tokenUrl,
  ]) {
    const result = await resolveOAuthEndpoint(url, options);
    assert.deepEqual(result.addresses, routes);
    assert.equal(result.url.href, url);
  }
  for (const url of [
    tokenUrl + "?other=1",
    tokenUrl + "/extra",
    "https://login.composio.dev:8443/oauth2/token",
    "https://login.composio.dev.example.com/oauth2/token",
    "https://connect.composio.dev/oauth2/token",
  ]) {
    await assert.rejects(resolveOAuthEndpoint(url, options), { code: "MCP_OAUTH_DNS_BLOCKED" });
  }
  for (const url of [serverUrl + "?one=1", serverUrl + "/other", "https://example.org/mcp", null]) {
    await assert.rejects(resolveOAuthEndpoint(tokenUrl, { ...options, serverUrl: url }), {
      code: "MCP_OAUTH_DNS_BLOCKED",
    });
  }
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "1.1.1.1",
    "::1",
    "::ffff:198.18.1.39",
    null,
  ]) {
    await assert.rejects(
      resolveOAuthEndpoint(tokenUrl, {
        serverUrl,
        lookup: async () => [
          routes[0],
          address && { address, family: address.includes(":") ? 6 : 4 },
        ],
      }),
      { code: "MCP_SERVER_URL_INVALID" },
    );
  }
  assert.equal(isPublicIpAddress(routes[0].address), false);
  assert.throws(() => assertSafeOAuthUrl("https://198.18.1.39/oauth2/token", serverUrl), {
    code: "MCP_SERVER_URL_INVALID",
  });
});

test("Composio PKCE login, token exchange and refresh pin synthetic DNS without following redirects", async () => {
  const serverUrl = "https://connect.composio.dev/mcp",
    issuer = "https://connect.composio.dev";
  const store = storeOf(remoteRecord("composio", serverUrl)),
    secrets = memorySecrets();
  store.update({
    id: "composio",
    patch: { source: { kind: "registry" }, setup: { configuredFields: [], requiredFields: [] } },
  });
  const calls = [];
  let redirected = false;
  const client = new McpOAuthClient({
    store,
    secrets,
    callbackPort: await freePort(),
    lookup: async (host) => [
      { address: host === "connect.composio.dev" ? "198.18.1.39" : "198.18.1.38", family: 4 },
    ],
    fetch: async (url, init) => {
      assert.ok(init.dispatcher);
      assert.equal(init.redirect, "manual");
      calls.push(url.pathname);
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({ resource: serverUrl, authorization_servers: [issuer] });
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "/oauth/authorize",
          registration_endpoint: "https://login.composio.dev/oauth2/register",
          token_endpoint: "https://login.composio.dev/oauth2/token",
          response_types_supported: ["code"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"],
        });
      if (url.pathname === "/oauth2/register")
        return Response.json(
          { ...JSON.parse(init.body), client_id: "fixture-client" },
          { status: 201 },
        );
      assert.equal(url.href, "https://login.composio.dev/oauth2/token");
      if (redirected) return Response.redirect("https://example.org/", 307);
      const refreshed = new URLSearchParams(init.body).get("grant_type") === "refresh_token";
      return Response.json({
        access_token: refreshed ? "fixture-2" : "fixture-1",
        token_type: "Bearer",
        refresh_token: "fixture-refresh",
      });
    },
  });
  try {
    const start = await client.start("composio");
    assert.equal(start.status, "pending");
    const auth = new URL(start.authorizationUrl);
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    const callback = new URL(start.redirectUri);
    callback.searchParams.set("code", "fixture-code");
    callback.searchParams.set("state", auth.searchParams.get("state"));
    callback.searchParams.set("iss", issuer);
    assert.equal((await fetch(callback)).status, 200);
    assert.equal(client.get(start.signInId).status, "authorized");
    assert.equal(
      (await client.authorization("composio", { forceRefresh: true })).Authorization,
      "Bearer fixture-2",
    );
    const lookup = client.lookup;
    client.lookup = async () => [
      { address: "198.18.1.38", family: 4 },
      { address: "10.0.0.2", family: 4 },
    ];
    const { McpConnectorController } = require("../app/agent-service/mcp-connector-controller");
    const controller = new McpConnectorController({
      paths: { nativeMcpDir: __dirname },
      store,
      manager: {
        closeServer: async () => {},
        listTools: async (id) => client.authorization(id, { forceRefresh: true }),
      },
    });
    store.setStatus = (id, status, lastCheck) => {
      store.update({ id, patch: { status, lastCheck } });
      return { revision: store.revision, server: store.get(id) };
    };
    controller.closed = false;
    const disconnected = await controller.verify("composio");
    assert.equal(disconnected.server.status, "failed");
    assert.equal(disconnected.server.lastCheck.errorCode, "MCP_OAUTH_DNS_BLOCKED");
    assert.equal((await secrets.read("composio")).oauthToken.refresh_token, "fixture-refresh");
    client.lookup = lookup;
    redirected = true;
    await assert.rejects(client.authorization("composio", { forceRefresh: true }), {
      code: "MCP_OAUTH_REDIRECT_REJECTED",
    });
    assert.equal((await secrets.read("composio")).oauthToken.access_token, "fixture-2");
    assert.deepEqual(calls, [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
      "/oauth2/register",
      "/oauth2/token",
      "/oauth2/token",
      "/oauth2/token",
    ]);
  } finally {
    await client.close();
  }
});

test("createMcpFetch preserves HTTPS_PROXY routing for public OAuth endpoints while blocking literal private/loopback targets", async () => {
  const requests = [];
  const agents = [];
  class SpyProxyAgent {
    constructor(opts) {
      agents.push(opts);
    }
  }
  let lookupCalls = 0;
  const mcpFetch = createMcpFetch({
    env: { HTTPS_PROXY: "http://127.0.0.1:7897", NO_PROXY: "direct.example.com" },
    Agent: SpyProxyAgent,
    fetch: async (input, init) => {
      requests.push({ url: String(input), dispatcher: init.dispatcher });
      return Response.json({ ok: true });
    },
  });
  const store = storeOf(remoteRecord("proxied-oauth", "https://remote.example.com/mcp"));
  const client = new McpOAuthClient({
    store,
    secrets: memorySecrets(),
    callbackPort: await freePort(),
    fetch: mcpFetch,
    lookup: async () => {
      lookupCalls += 1;
      return [{ address: "93.184.216.34", family: 4 }];
    },
  });
  try {
    // Public HTTPS OAuth target uses configured proxy without replacing its dispatcher.
    const proxiedRes = await client._oauthFetch(
      "https://accounts.google.com/token",
      {},
      { serverUrl: "https://remote.example.com/mcp" },
    );
    assert.equal(proxiedRes.status, 200);
    assert.equal(agents.length, 1);
    assert.equal(agents[0].httpsProxy, "http://127.0.0.1:7897");
    assert.ok(requests[0].dispatcher instanceof SpyProxyAgent);
    assert.equal(lookupCalls, 0, "proxied target should not require local DNS resolution");

    // Literal loopback and private IP targets are blocked BEFORE reaching proxy/fetch.
    for (const bad of [
      "http://127.0.0.1:8080/token",
      "https://127.0.0.1/token",
      "https://10.0.0.1/token",
      "https://169.254.169.254/token",
      "https://[::ffff:127.0.0.1]/token",
    ]) {
      await assert.rejects(
        client._oauthFetch(bad, {}, { serverUrl: "https://remote.example.com/mcp" }),
        { code: "MCP_SERVER_URL_INVALID" },
      );
    }
    assert.equal(requests.length, 1, "blocked targets must not be forwarded to proxy");

    // NO_PROXY host bypasses proxy and gets DNS validation + pinned dispatcher.
    const directRes = await client._oauthFetch(
      "https://direct.example.com/token",
      {},
      { serverUrl: "https://remote.example.com/mcp" },
    );
    assert.equal(directRes.status, 200);
    assert.equal(lookupCalls, 1);
    assert.equal(requests.length, 2);
    assert.ok(requests[1].dispatcher && !(requests[1].dispatcher instanceof SpyProxyAgent));
  } finally {
    await client.close();
  }
});

test("same-origin loopback development OAuth server continues to work", async () => {
  const oauthServer = await startMockOAuthServer();
  const store = storeOf(remoteRecord("local-dev", `${oauthServer.origin}/mcp`));
  const client = new McpOAuthClient({
    store,
    secrets: memorySecrets(),
    callbackPort: await freePort(),
  });
  try {
    const started = await client.start("local-dev");
    assert.equal(started.status, "pending");
    assert.equal(new URL(started.authorizationUrl).origin, oauthServer.origin);
    assert.ok(oauthServer.requests.some((r) => r.pathname === "/register"));
  } finally {
    await client.close();
    await oauthServer.close();
  }
});

test("only a configured custom HTTPS origin can use its own private OAuth service", async () => {
  const config = { serverUrl: "https://mcp.corp.test:8443/mcp", customServer: true };
  const local = "https://mcp.corp.test:8443/token";
  const addresses = [
    { address: "10.0.1.2", family: 4 },
    { address: "fd00::2", family: 6 },
  ];
  const opts = { ...config, lookup: async () => addresses };
  assert.deepEqual((await resolveOAuthEndpoint(local, opts)).addresses, addresses);
  const invalid = { code: "MCP_SERVER_URL_INVALID" };
  for (const url of ["https://sso.corp.test:8443/token", "https://mcp.corp.test/token"]) {
    await assert.rejects(resolveOAuthEndpoint(url, opts), invalid);
  }
  await assert.rejects(resolveOAuthEndpoint(local, { ...opts, customServer: false }), invalid);
  for (const extra of ["1.1.1.1", "127.0.0.1", "169.254.1.1"]) {
    await assert.rejects(
      resolveOAuthEndpoint(local, {
        ...opts,
        lookup: async () => [...addresses, { address: extra, family: 4 }],
      }),
      invalid,
    );
  }
  assertSafeOAuthUrl("https://192.168.1.2/token", "https://192.168.1.2/mcp", true);
  assert.throws(
    () => assertSafeOAuthUrl("https://192.168.1.2/token", "https://192.168.1.2/mcp"),
    invalid,
  );
  assert.throws(
    () => assertSafeOAuthUrl("https://192.168.1.2/token", "https://192.168.1.3/mcp", true),
    invalid,
  );
});

test("proxy exceptions preserve host boundaries, IPv6, ports and configuration changes", async () => {
  const env = {
    HTTP_PROXY: "http://proxy.example:3128",
    NO_PROXY: "*.corp.test:443,[2606:4700::1111]:443",
  };
  const sent = [];
  class Agent {
    constructor(config) {
      this.config = config;
    }
  }
  const send = createMcpFetch({ env, Agent, fetch: async (_, init) => sent.push(init.dispatcher) });
  assert.equal(send.usesProxyFor("https://a.corp.test"), false);
  assert.equal(send.usesProxyFor("https://[2606:4700::1111]"), false);
  assert.equal(send.usesProxyFor("https://a.corp.test:9443"), true);
  assert.equal(send.usesProxyFor("https://notcorp.test"), true);
  await send("https://example.test");
  env.HTTPS_PROXY = "http://second.example:3128";
  await send("https://example.test");
  assert.equal(sent[1].config.httpsProxy, env.HTTPS_PROXY);
  assert.notEqual(sent[0], sent[1]);
  delete env.HTTPS_PROXY;
  delete env.HTTP_PROXY;
  await send("https://example.test");
  assert.equal(sent[2], undefined);
});

test("custom enterprise discovery and registration stay on the configured origin", async () => {
  const origin = "https://mcp.corp.test:8443";
  const server = { ...remoteRecord("enterprise", origin + "/mcp"), source: { kind: "custom" } };
  const fetched = [];
  const client = new McpOAuthClient({
    store: storeOf(server),
    secrets: memorySecrets(),
    callbackPort: await freePort(),
    lookup: async () => [{ address: "192.168.1.2", family: 4 }],
    fetch: async (url, init) => {
      assert.equal(url.origin, origin);
      assert.ok(init.dispatcher, "direct connections use a validated address");
      fetched.push(url.pathname);
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({ resource: server.transport.url, authorization_servers: [origin] });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: origin,
          authorization_endpoint: origin + "/authorize",
          token_endpoint: origin + "/token",
          registration_endpoint: origin + "/register",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      assert.equal(url.pathname, "/register");
      return Response.json(
        { ...JSON.parse(init.body), client_id: "internal-client" },
        { status: 201 },
      );
    },
  });
  try {
    const pending = await client.start(server.id);
    assert.equal(pending.status, "pending");
    assert.equal(new URL(pending.authorizationUrl).origin, origin);
    assert.equal(fetched.filter((path) => path === "/register").length, 1);
  } finally {
    await client.close();
  }
});
