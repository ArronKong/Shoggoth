"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  { EventEmitter } = require("node:events");
const {
  WebService,
  requestPublic,
  isPublicAddress,
  publicUrl,
  extractHtml,
  rpcPayload,
} = require("../app/agent-service/web-service");
const { recordWebSearchFailure } = require("../app/agent-service/web-search-diagnostics");
const { validateWebArguments } = require("../app/agent-service/web-tools");
const {
  DEFAULT_TOOL_REGISTRY,
  validateMcpProductToolArguments,
} = require("../app/agent-service/mcp-product-tool-controller");
test("both web tools have validated read-only open-world contracts", () => {
  for (const name of ["web_search", "web_fetch"]) {
    const definition = DEFAULT_TOOL_REGISTRY.mcpDefinitions().find((t) => t.name === name);
    assert.equal(definition.annotations.readOnlyHint, true);
    assert.equal(definition.annotations.openWorldHint, true);
  }
  assert.equal(validateMcpProductToolArguments("web_search", { query: "news", limit: 5 }), true);
  assert.equal(validateWebArguments("web_search", { query: "", limit: 5 }), false);
  assert.equal(validateWebArguments("web_fetch", { url: "https://example.com", limit: 5 }), false);
  assert.equal(validateWebArguments("web_search", { query: "news", limit: 11 }), false);
  assert.equal(validateWebArguments("web_search", { query: "news", apiKey: "hidden" }), false);
});
test("public URL policy blocks local, literal Fake-IP and other special targets", () => {
  for (const address of [
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "169.254.169.254",
    "100.64.0.1",
    "172.20.0.2",
    "192.168.3.2",
    "198.18.0.1",
    "224.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "2001::1",
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"])
    assert.equal(isPublicAddress(address), true, address);
  for (const value of ["file:///etc/passwd", "http://user:pass@example.com"])
    assert.throws(() => publicUrl(value), { code: "WEB_INVALID" });
  for (const value of [
    "http://localhost",
    "http://x.local",
    "http://2130706433",
    "http://198.18.0.42",
    "http://[::1]",
  ])
    assert.throws(() => publicUrl(value), { code: "WEB_URL_BLOCKED" });
});
function fakeRequest(replies, seen) {
  return (url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = (body) => {
      seen.push({ url: url.href, options, body });
      options.lookup(url.hostname, { all: true }, (error, rows) => {
        assert.equal(error, null);
        assert.equal(rows.length, 1);
      });
      const reply = replies.shift();
      if (reply.failure) {
        const socket = new EventEmitter();
        socket.encrypted = url.protocol === "https:";
        req.emit("socket", socket);
        socket.emit("connect");
        if (reply.afterTls) socket.emit("secureConnect");
        queueMicrotask(() =>
          req.emit("error", Object.assign(Error("fixture private error"), { code: reply.failure })),
        );
        return;
      }
      const res = new EventEmitter();
      res.headers = reply.headers || {};
      res.statusCode = reply.status || 200;
      res.destroy = () => {};
      callback(res);
      queueMicrotask(() => {
        res.emit("data", Buffer.from(reply.body || ""));
        res.emit("end");
      });
    };
    return req;
  };
}
test("web requests retain DNS pinning and TLS with public addresses and Fake-IP", async (t) => {
  const host = "example.com";
  const routes = [
    ["public IPv4", { address: "93.184.216.34", family: 4 }],
    ["public IPv6", { address: "2606:4700:4700::1111", family: 6 }],
    ["Fake-IP", { address: "198.19.42.1", family: 4 }],
  ];
  for (const [name, record] of routes) {
    await t.test(name, async () => {
      const seen = [];
      const result = await requestPublic(`https://${host}/`, {
        lookup: async (hostname) => {
          assert.equal(hostname, host);
          return [record];
        },
        request: fakeRequest([{ body: "fixture" }], seen),
      });
      assert.equal(result.status, 200);
      assert.equal(seen.length, 1);
      const { servername, rejectUnauthorized, lookup } = seen[0].options;
      assert.equal(servername, host);
      assert.equal(rejectUnauthorized, true);
      lookup(host, { all: true }, (error, addresses) => {
        assert.ifError(error);
        assert.deepEqual(addresses, [record]);
      });
    });
  }
});
test("DNS stays pinned and every redirect target retains the public address policy", async () => {
  const seen = [],
    lookup = async (host) => [
      { address: host === "private.example" ? "127.0.0.1" : "8.8.8.8", family: 4 },
    ];
  await assert.rejects(
    requestPublic("https://public.example", {
      lookup,
      request: fakeRequest(
        [{ status: 302, headers: { location: "http://private.example/page" } }],
        seen,
      ),
    }),
    { code: "WEB_URL_BLOCKED" },
  );
  assert.equal(seen.length, 1);
  await assert.rejects(
    requestPublic("https://mixed.example", {
      lookup: async () => [
        { address: "198.18.0.42", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ],
      request: () => assert.fail("mixed private DNS must fail before connecting"),
    }),
    { code: "WEB_URL_BLOCKED" },
  );
});
test("response byte limits and provider rate errors are enforced", async () => {
  const lookup = async () => [{ address: "8.8.8.8", family: 4 }];
  await assert.rejects(
    requestPublic("https://public.example", {
      lookup,
      maxBytes: 4,
      request: fakeRequest([{ body: "12345" }], []),
    }),
    { code: "WEB_TOO_LARGE" },
  );
  await assert.rejects(
    requestPublic("https://public.example", {
      lookup,
      request: fakeRequest([{ status: 429 }], []),
    }),
    { code: "WEB_RATE_LIMITED" },
  );
});
test("only an opt-in GitHub public GET exposes quota responses to the activity reader", async () => {
  const lookup = async () => [{ address: "8.8.8.8", family: 4 }];
  const url = "https://api.github.com/repos/octo/example";
  const options = (status) => ({
    lookup,
    captureGithubQuota: true,
    request: fakeRequest(
      [{ status, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797134841" } }],
      [],
    ),
  });
  for (const status of [403, 429]) {
    const response = await requestPublic(url, options(status));
    assert.equal(response.status, status);
    assert.equal(response.headers["x-ratelimit-remaining"], "0");
    await assert.rejects(requestPublic(url, { ...options(status), captureGithubQuota: false }));
    await assert.rejects(requestPublic("https://public.example", options(status)));
    await assert.rejects(requestPublic(url, { ...options(status), providerRequest: true }));
  }
});
test("HTML is extracted without executing or retaining scripts", async () => {
  const html =
    "<html><head><title>A &amp; B</title><style>HIDDEN</style></head><body><h1>Hello</h1><script>PRIVATE SCRIPT</script><p>world &#x4e2d;</p></body></html>";
  const value = extractHtml(html);
  assert.equal(value.title, "A & B");
  assert.match(value.text, /Hello/);
  assert.match(value.text, /world 中/);
  assert.doesNotMatch(value.text, /HIDDEN|SCRIPT/);
  assert.doesNotMatch(extractHtml("<p>hi</p><script>unterminated").text, /unterminated/);
  const web = new WebService({
    request: async () => ({
      url: "https://example.com/final",
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from(html),
    }),
    now: () => 0,
  });
  const result = await web.call("web_fetch", { url: "https://example.com" });
  assert.equal(result.finalUrl, "https://example.com/final");
  assert.equal(result.untrusted, true);
  assert.equal(result.retrievedAt, "1970-01-01T00:00:00.000Z");
});
test("MCP initialization, SSE, source URLs and cancellation", async () => {
  const seen = [];
  const web = new WebService({
    request: async (_url, options) => {
      const body = JSON.parse(options.body);
      seen.push(body);
      if (body.method === "initialize")
        return {
          headers: {},
          body: Buffer.from(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26" } }),
          ),
        };
      if (body.method === "notifications/initialized")
        return { headers: {}, body: Buffer.alloc(0) };
      return {
        headers: { "content-type": "text/event-stream" },
        body: Buffer.from(
          "event: message\ndata: " +
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              result: {
                content: [
                  {
                    type: "text",
                    text: "Title: Documentation\nURL: https://example.com/docs\nHighlights: Reference.",
                  },
                ],
              },
            }) +
            "\n\n",
        ),
      };
    },
  });
  const result = await web.call("web_search", { query: "docs", limit: 2 });
  assert.equal(seen[2].params.name, "web_search_exa");
  assert.equal(seen[2].params.arguments.numResults, 2);
  assert.equal(result.sources[0].url, "https://example.com/docs");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(web.call("web_search", { query: "docs" }, { signal: controller.signal }), {
    code: "WEB_CANCELED",
  });
  assert.throws(
    () => rpcPayload({ headers: {}, body: Buffer.from('{"id":2,"error":{"message":"oops"}}') }, 2),
    { code: "WEB_RESPONSE_INVALID" },
  );
});

function keylessSearchReplies() {
  return [
    {
      headers: { "mcp-session-id": "fixture-private-session" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26" },
      }),
    },
    { status: 202 },
    {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: {
          content: [
            {
              type: "text",
              text: "Title: Documentation\nURL: https://example.com/docs\nPublic documentation",
            },
          ],
        },
      }),
    },
  ];
}

function searchNetwork(replies, options = {}) {
  const requests = [],
    failures = [];
  const transport = fakeRequest(replies, requests);
  const { lookup = async () => [{ address: "198.18.0.42", family: 4 }], ...serviceOptions } =
    options;
  const service = new WebService({
    ...serviceOptions,
    request: (url, input) => requestPublic(url, { ...input, lookup, request: transport }),
    onSearchFailure: (failure) => {
      failures.push(failure);
      serviceOptions.onSearchFailure?.(failure);
    },
  });
  return { service, requests, failures };
}

test("Exa keyless search recovers from a TLS reset before sending the query", async () => {
  const [init, notify, result] = keylessSearchReplies();
  let lookups = 0;
  const { service, requests, failures } = searchNetwork(
    [init, notify, { failure: "ECONNRESET" }, result],
    {
      lookup: async () => [{ address: lookups++ === 2 ? "198.18.0.42" : "198.18.0.43", family: 4 }],
    },
  );
  assert.equal(
    (await service.call("web_search", { query: "Base UI docs" })).sources[0].url,
    "https://example.com/docs",
  );
  assert.deepEqual(
    requests.map((request) => JSON.parse(request.body).method),
    ["initialize", "notifications/initialized", "tools/call", "tools/call"],
  );
  assert.equal(lookups, 4);
  assert.equal(requests[2].options.signal, requests[3].options.signal);
  assert.equal(requests[3].options.headers["Mcp-Session-Id"], "fixture-private-session");
  assert.equal(requests[3].options.rejectUnauthorized, true);
  requests[3].options.lookup("mcp.exa.ai", {}, (error, address) => {
    assert.ifError(error);
    assert.equal(address, "198.18.0.43");
  });
  assert.deepEqual(failures, [{ provider: "exa", phase: "tls", code: "ECONNRESET", retry: true }]);
});

test("Exa initialization can recover from HTTP 503 within the single search retry budget", async () => {
  const [init, notify, result] = keylessSearchReplies();
  const recovered = searchNetwork([{ status: 503 }, init, notify, result]);
  assert.equal(
    (await recovered.service.call("web_search", { query: "Base UI docs" })).sources.length,
    1,
  );
  assert.deepEqual(recovered.failures, [
    { provider: "exa", phase: "http", code: "HTTP_STATUS", status: 503, retry: true },
  ]);
  const exhausted = searchNetwork([{ status: 503 }, init, { failure: "ECONNRESET" }]);
  await assert.rejects(exhausted.service.call("web_search", { query: "Base UI docs" }), {
    code: "WEB_UNAVAILABLE",
  });
  assert.equal(exhausted.requests.length, 3);
  assert.deepEqual(
    exhausted.failures.map((failure) => failure.retry),
    [true, false],
  );
});

test("search does not replay a submitted query, failed certificate, or rate-limited request", async () => {
  const [init, notify] = keylessSearchReplies();
  for (const [failure, code] of [
    [{ failure: "ECONNRESET", afterTls: true }, "WEB_UNAVAILABLE"],
    [{ failure: "ERR_TLS_CERT_ALTNAME_INVALID" }, "WEB_UNAVAILABLE"],
    [{ status: 429 }, "WEB_RATE_LIMITED"],
  ]) {
    const { service, requests } = searchNetwork([init, notify, failure]);
    await assert.rejects(service.call("web_search", { query: "Base UI docs" }), { code });
    assert.equal(requests.length, 3);
  }
});

test("authenticated search retries temporary DNS failures and still checks every resolved address", async () => {
  const settings = {
    resolve: async () => ({ provider: "exa", apiKey: "fixture-private-key" }),
    assertSafe() {},
  };
  for (const blocked of [false, true]) {
    let lookups = 0;
    const { service, requests, failures } = searchNetwork([{ body: '{"results":[]}' }], {
      settings,
      lookup: async () => {
        if (++lookups === 1)
          throw Object.assign(Error("fixture private error"), { code: "EAI_AGAIN" });
        return [{ address: blocked ? "127.0.0.1" : "8.8.8.8", family: 4 }];
      },
    });
    const operation = service.call("web_search", { query: "Base UI docs" });
    if (blocked) await assert.rejects(operation, { code: "WEB_URL_BLOCKED" });
    else assert.deepEqual((await operation).sources, []);
    assert.equal(lookups, 2);
    assert.equal(requests.length, blocked ? 0 : 1);
    assert.deepEqual(failures, [{ provider: "exa", phase: "dns", code: "EAI_AGAIN", retry: true }]);
  }
});

test("search cancellation during retry backoff prevents another request", async () => {
  const controller = new AbortController();
  const { service, requests } = searchNetwork([{ failure: "ECONNRESET" }], {
    onSearchFailure: () => setImmediate(() => controller.abort()),
  });
  await assert.rejects(
    service.call("web_search", { query: "Base UI docs" }, { signal: controller.signal }),
    { code: "WEB_CANCELED" },
  );
  assert.equal(requests.length, 1);
  assert.equal(service.active, 0);
});

test("search diagnostics retain 32 private, allowlisted failure records", (t) => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-web-diagnostics-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = { runtimeDir: path.join(root, "run"), trustedRoot: root };
  const file = path.join(paths.runtimeDir, "web-search-diagnostics.json");
  const failure = {
    provider: "exa",
    phase: "http",
    code: "HTTP_STATUS",
    status: 503,
    query: "private query",
    url: "https://private.example",
    headers: { Authorization: "fixture-private-key" },
    retry: true,
  };
  for (let i = 0; i < 34; i++)
    assert.equal(recordWebSearchFailure(paths, { ...failure, status: 500 + i }), true);
  assert.equal(
    recordWebSearchFailure(paths, {
      ...failure,
      phase: "tls",
      code: "FIXTURE_PRIVATE_CODE",
      retry: false,
    }),
    true,
  );
  const serialized = fs.readFileSync(file, "utf8");
  const { records } = JSON.parse(serialized);
  assert.equal(records.length, 32);
  assert.equal(records[0].status, 503);
  assert.deepEqual(
    { ...records.at(-1), timeMs: 0 },
    { timeMs: 0, provider: "exa", phase: "tls", code: "OTHER", retry: false },
  );
  assert.doesNotMatch(serialized, /private|FIXTURE/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("malformed HTML and escaped text stay bounded without retaining executable content", async () => {
  assert.equal(extractHtml("<a".repeat(10000)).text, "a".repeat(10000));
  const web = new WebService({
    request: async () => ({
      url: "https://example.com",
      headers: { "content-type": "text/plain" },
      body: Buffer.from("\u0001".repeat(16000)),
    }),
  });
  const value = await web.call("web_fetch", { url: "https://example.com", maxChars: 16000 });
  assert.equal(value.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 28 * 1024);
});
test("concurrent requests are bounded and released after completion", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const web = new WebService({
    request: async () => {
      await gate;
      return {
        url: "https://example.com",
        headers: { "content-type": "text/plain" },
        body: Buffer.from("ok"),
      };
    },
  });
  const pending = Array.from({ length: 8 }, () =>
    web.call("web_fetch", { url: "https://example.com" }),
  );
  await assert.rejects(web.call("web_fetch", { url: "https://example.com" }), { code: "WEB_BUSY" });
  release();
  await Promise.all(pending);
  assert.equal((await web.call("web_fetch", { url: "https://example.com" })).text, "ok");
});

test("Exa keyless quota text is a rate-limit error even in a successful MCP envelope", async () => {
  const quota =
    "You've hit Exa's free MCP rate limit. To continue using without limits, create your own Exa API key.\n\nFix: Create API key at https://dashboard.exa.ai/api-keys";
  for (const isError of [false, true]) {
    const web = new WebService({
      request: async (_url, options) => {
        const request = JSON.parse(options.body);
        const result =
          request.method === "initialize"
            ? { protocolVersion: "2025-03-26" }
            : { isError, content: [{ type: "text", text: quota }] };
        return {
          headers: {},
          body: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, result })),
        };
      },
    });
    await assert.rejects(web.call("web_search", { query: "docs" }), (error) => {
      assert.equal(error.code, "WEB_RATE_LIMITED");
      assert.doesNotMatch(error.message, /dashboard|api-keys/);
      return true;
    });
    assert.equal(web.active, 0);
  }
});
test("search snippets that quote rate-limit wording remain valid results", async () => {
  const web = new WebService({
    request: async (_url, options) => {
      const request = JSON.parse(options.body);
      const result =
        request.method === "initialize"
          ? { protocolVersion: "2025-03-26" }
          : {
              content: [
                {
                  type: "text",
                  text: "Title: Search documentation\nURL: https://example.com/docs\nHighlights: You've hit Exa's free MCP rate limit is an example error.",
                },
              ],
            };
      return {
        headers: {},
        body: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, result })),
      };
    },
  });
  assert.equal((await web.call("web_search", { query: "docs" })).sources.length, 1);
});
