"use strict";
const dns = require("node:dns");
const http = require("node:http");
const net = require("node:net");
const { Agent: UndiciAgent } = require("undici");
const { serviceError } = require("./security");
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_STREAM_BYTES = 1024 * 1024;
function stripBrackets(hostname) {
  return typeof hostname === "string" && hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : String(hostname || "");
}
function normalizeHost(hostname) {
  return stripBrackets(hostname).toLowerCase().replace(/\.+$/u, "");
}
function parseIpv4(ip) {
  if (net.isIP(ip) !== 4) return null;
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null;
}
function isProxyFakeIp(address) {
  const bytes = parseIpv4(address);
  return bytes?.[0] === 198 && (bytes[1] === 18 || bytes[1] === 19);
}
// A TUN resolver may give these HTTPS names a synthetic route. Bind that
// exception to the exact MCP resource and the provider's OAuth endpoints.
// The pinned connection still uses the original hostname for SNI and TLS.
const COMPOSIO_OAUTH_ENDPOINTS = new Set([
  "https://connect.composio.dev/.well-known/oauth-protected-resource/mcp",
  "https://connect.composio.dev/.well-known/oauth-protected-resource",
  "https://connect.composio.dev/.well-known/oauth-authorization-server",
  "https://login.composio.dev/oauth2/register",
  "https://login.composio.dev/oauth2/token",
]);
function isPublicIpv4Bytes(bytes) {
  const [a, b, c] = bytes;
  if (a === 0) return false; // 0.0.0.0/8 unspecified
  if (a === 10) return false; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return true;
}
function parseIpv6(ip) {
  const raw = stripBrackets(ip);
  if (raw.includes("%") || net.isIP(raw) !== 6) return null;
  let text = raw.toLowerCase();
  const lastColon = text.lastIndexOf(":");
  if (lastColon !== -1 && text.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4(text.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    text = `${text.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right].map((part) =>
    Number.parseInt(part, 16),
  );
  return groups.length === 8 && groups.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff)
    ? groups
    : null;
}
function isPublicIpAddress(ip) {
  const raw = stripBrackets(ip);
  if (!raw || raw.includes("%")) return false;
  const family = net.isIP(raw);
  if (family === 4) {
    const bytes = parseIpv4(raw);
    return Boolean(bytes && isPublicIpv4Bytes(bytes));
  }
  if (family === 6) {
    const g = parseIpv6(raw);
    if (!g) return false;
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return false; // 64:ff9b:1::/48 local-use NAT64
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0
    ) {
      return isPublicIpv4Bytes([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
    }
    // Outside the well-known NAT64 prefix, only global unicast is eligible.
    if ((g[0] & 0xe000) !== 0x2000) return false;
    if (g[0] === 0x2001 && (g[1] < 0x0200 || g[1] === 0x0db8)) return false;
    if (g[0] === 0x3fff && g[1] < 0x1000) return false;
    if (g[0] === 0x2002) {
      return isPublicIpv4Bytes([g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff]); // 2002::/16 6to4
    }
    return true;
  }
  return false;
}
function isLoopbackHostname(hostname) {
  const host = normalizeHost(hostname);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = parseIpv4(host);
  if (v4) return v4[0] === 127;
  const v6 = parseIpv6(host);
  if (v6)
    return (
      v6[0] === 0 &&
      v6[1] === 0 &&
      v6[2] === 0 &&
      v6[3] === 0 &&
      v6[4] === 0 &&
      v6[5] === 0 &&
      v6[6] === 0 &&
      v6[7] === 1
    );
  return false;
}
// A manually configured enterprise MCP server may host OAuth at its own
// HTTPS origin. Discovery cannot delegate that exception to a different origin.
function isEnterpriseAddress(address) {
  const v4 = parseIpv4(address);
  if (v4)
    return (
      v4[0] === 10 ||
      (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) ||
      (v4[0] === 192 && v4[1] === 168)
    );
  const v6 = parseIpv6(address);
  return Boolean(v6 && (v6[0] & 0xfe00) === 0xfc00);
}
function assertSafeOAuthUrl(rawUrl, serverUrl = null, customServer = false) {
  const url = endpointOf(rawUrl);
  const server = serverUrl ? endpointOf(serverUrl) : null;
  if (server && isLoopbackHostname(server.hostname)) {
    if (
      url.protocol !== server.protocol ||
      url.hostname !== server.hostname ||
      url.port !== server.port
    ) {
      throw serviceError("MCP_SERVER_URL_INVALID", "MCP OAuth 地址必须与本机回环服务同源");
    }
    return { url, loopback: true };
  }
  if (url.protocol !== "https:") {
    throw serviceError("MCP_SERVER_URL_INVALID", "远程 MCP OAuth 仅允许 HTTPS 地址");
  }
  const host = normalizeHost(url.hostname);
  if (!host || isLoopbackHostname(host)) {
    throw serviceError("MCP_SERVER_URL_INVALID", "远程 MCP OAuth 拒绝访问本机回环地址");
  }
  const allowPrivate = customServer === true && server?.origin === url.origin;
  if (net.isIP(host) && !isPublicIpAddress(host) && !(allowPrivate && isEnterpriseAddress(host))) {
    throw serviceError("MCP_SERVER_URL_INVALID", "远程 MCP OAuth 拒绝访问私有或保留网络地址");
  }
  return { url, loopback: false, allowPrivate };
}
async function resolveOAuthEndpoint(
  rawUrl,
  { serverUrl = null, customServer = false, lookup = dns.promises.lookup } = {},
) {
  const { url, loopback, allowPrivate } = assertSafeOAuthUrl(rawUrl, serverUrl, customServer);
  if (loopback) return { url, loopback: true, addresses: [] };
  const host = normalizeHost(url.hostname);
  const literalFamily = net.isIP(host);
  if (literalFamily)
    return { url, loopback: false, addresses: [{ address: host, family: literalFamily }] };
  let resolved;
  try {
    resolved = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw serviceError("MCP_SERVER_CONNECTION_FAILED", "MCP OAuth 域名解析失败");
  }
  const answers = Array.isArray(resolved) ? resolved : [resolved];
  const list = answers
    .filter((entry) => entry && typeof entry.address === "string")
    .map((entry) => ({
      address: stripBrackets(entry.address),
      family: entry.family || net.isIP(stripBrackets(entry.address)),
    }));
  if (
    !list.length ||
    list.length !== answers.length ||
    list.some((entry) => net.isIP(entry.address) !== entry.family)
  ) {
    throw serviceError("MCP_SERVER_URL_INVALID", "MCP OAuth 域名解析结果无效");
  }
  const allPublic = list.every((entry) => isPublicIpAddress(entry.address));
  const allPrivate = allowPrivate && list.every((entry) => isEnterpriseAddress(entry.address));
  if (list.every((entry) => isProxyFakeIp(entry.address))) {
    const resource = serverUrl && endpointOf(serverUrl).href;
    if (
      (resource !== "https://connect.composio.dev/mcp" &&
        resource !== "https://connect.composio.dev/mcp/") ||
      !COMPOSIO_OAUTH_ENDPOINTS.has(url.href)
    ) {
      throw serviceError(
        "MCP_OAUTH_DNS_BLOCKED",
        "授权域名解析到代理虚拟地址，请检查 DNS 或代理设置",
      );
    }
  } else if (!(allPublic || allPrivate)) {
    throw serviceError("MCP_SERVER_URL_INVALID", "MCP OAuth 域名解析到非公网地址");
  }
  return { url, loopback: false, addresses: list };
}
function createPinnedDispatcher(hostname, addresses, { Agent = UndiciAgent } = {}) {
  const expected = normalizeHost(hostname);
  const pinned = addresses.map(({ address, family }) => ({ address, family }));
  return new Agent({
    connect: {
      lookup(requestedHost, options, callback) {
        const cb = typeof options === "function" ? options : callback;
        const opts = typeof options === "function" ? {} : options || {};
        if (normalizeHost(requestedHost) !== expected || !pinned.length) {
          cb(serviceError("MCP_SERVER_URL_INVALID", "MCP OAuth 连接目标主机不匹配"));
          return;
        }
        const matches = opts.family
          ? pinned.filter((entry) => entry.family === opts.family)
          : pinned;
        if (!matches.length)
          return cb(serviceError("MCP_SERVER_CONNECTION_FAILED", "MCP OAuth 域名解析失败"));
        const selected = matches;
        if (opts.all)
          cb(
            null,
            selected.map((entry) => ({ address: entry.address, family: entry.family })),
          );
        else cb(null, selected[0].address, selected[0].family);
      },
    },
  });
}
function validOAuthToken(value) {
  // Tokens are opaque: Workers OAuth Provider, for example, uses user:grant:secret.
  // Preserve visible ASCII verbatim while rejecting whitespace, controls and oversized headers.
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 16384 &&
    /^[\x21-\x7e]+$/u.test(value)
  );
}
function validatedQuerySecrets(value = {}) {
  if (
    !value ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((key) => key !== "key") ||
    Object.values(value).some((entry) => !validOAuthToken(entry))
  )
    throw serviceError("MCP_SECRET_INVALID", "MCP Query 凭据无效");
  return { ...value };
}
function validatedQueryCredentials(transport, value = {}) {
  const query = validatedQuerySecrets(value);
  if (!Object.keys(query).length) return query;
  // This provider documents only query authentication. Keep the credential out
  // of the stored endpoint and bind injection to its reviewed HTTPS paths.
  if (
    transport?.kind !== "remote" ||
    transport.protocol !== "streamable-http" ||
    ![
      "https://mcp.didichuxing.com/mcp-servers",
      "https://mcp.didichuxing.com/mcp-servers-sandbox",
    ].includes(transport.url)
  ) {
    throw serviceError("MCP_SERVER_URL_INVALID", "MCP Query 凭据与服务地址不匹配");
  }
  return query;
}
function querySecretVariants(query = {}) {
  return [
    ...new Set(
      Object.values(query || {})
        .filter((value) => typeof value === "string" && value.length)
        .flatMap((value) => {
          const encoded = [
            encodeURIComponent(value),
            new URLSearchParams({ key: value }).toString().slice(4),
          ];
          return [
            value,
            ...encoded,
            ...encoded.map((text) => text.replace(/%[A-F0-9]{2}/gu, (part) => part.toLowerCase())),
          ];
        }),
    ),
  ];
}
function endpointOf(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw serviceError("MCP_SERVER_URL_INVALID", "MCP URL 无效");
  }
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw serviceError("MCP_SERVER_URL_INVALID", "MCP 连接需要 HTTPS 或本机回环地址");
  return url;
}
function boundedJson(value, maxBytes = MAX_RESPONSE_BYTES) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch {}
  if (typeof json !== "string")
    throw serviceError("MCP_SERVER_RESPONSE_INVALID", "MCP 响应不是有效 JSON");
  if (Buffer.byteLength(json) > maxBytes)
    throw serviceError("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP 响应超过容量上限");
  return JSON.parse(json);
}
function boundedHttpResponse(response) {
  if (!response || !Number.isInteger(response.status) || !response.headers)
    throw serviceError("MCP_SERVER_RESPONSE_INVALID", "MCP HTTP 响应无效");
  const limit = (response.headers.get("content-type") || "")
    .toLowerCase()
    .startsWith("text/event-stream")
    ? MAX_STREAM_BYTES
    : MAX_RESPONSE_BYTES;
  const length = response.headers.get("content-length");
  if (length && /^\d+$/u.test(length) && Number(length) > limit) {
    void response.body?.cancel().catch(() => {});
    throw serviceError("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP HTTP 响应超过容量上限");
  }
  if (!response.body) return response;
  let bytes = 0;
  return new Response(
    response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          bytes += chunk.byteLength;
          if (bytes > limit)
            throw serviceError("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP HTTP 响应超过容量上限");
          controller.enqueue(chunk);
        },
      }),
    ),
    { status: response.status, statusText: response.statusText, headers: response.headers },
  );
}
function validatedHeaders(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 64)
    throw serviceError("MCP_SECRET_INVALID", "MCP Header 无效");
  for (const [name, entry] of Object.entries(value)) {
    try {
      http.validateHeaderName(name);
      http.validateHeaderValue(name, entry);
    } catch {
      throw serviceError("MCP_SECRET_INVALID", "MCP Header 无效");
    }
    if (
      typeof entry !== "string" ||
      entry.length > 16384 ||
      ["host", "content-length", "connection", "transfer-encoding"].includes(name.toLowerCase())
    )
      throw serviceError("MCP_SECRET_INVALID", "MCP Header 无效");
  }
  return value;
}
module.exports = {
  endpointOf,
  boundedJson,
  boundedHttpResponse,
  validatedHeaders,
  validOAuthToken,
  validatedQuerySecrets,
  validatedQueryCredentials,
  querySecretVariants,
  isLoopbackHostname,
  isPublicIpAddress,
  assertSafeOAuthUrl,
  resolveOAuthEndpoint,
  createPinnedDispatcher,
  MAX_RESPONSE_BYTES,
  MAX_STREAM_BYTES,
};
