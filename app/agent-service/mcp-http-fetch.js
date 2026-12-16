"use strict";
const { EnvHttpProxyAgent } = require("undici");
const { normalizeProxyEnvironment, PROXY_ENV_PAIRS } = require("./proxy-environment");
const { isLoopbackHostname } = require("./mcp-transport-utils");
const { serviceError } = require("./security");
const DEFAULT_PORTS = { "http:": 80, "https:": 443 };
function resolveProxyConfig(env) {
  try {
    const proxy = normalizeProxyEnvironment(
      Object.fromEntries(
        PROXY_ENV_PAIRS.flat()
          .filter((k) => env[k] !== undefined)
          .map((k) => [k, env[k]]),
      ),
    );
    const httpProxy = proxy.HTTP_PROXY || proxy.ALL_PROXY || "",
      httpsProxy = proxy.HTTPS_PROXY || proxy.ALL_PROXY || "";
    if (!httpProxy && !httpsProxy) return null;
    if (
      [httpProxy, httpsProxy]
        .filter(Boolean)
        .some((value) => !["http:", "https:"].includes(new URL(value).protocol))
    )
      throw Error("Unsupported proxy transport");
    return { httpProxy, httpsProxy, noProxy: proxy.NO_PROXY || "" };
  } catch {
    throw serviceError("MCP_SERVER_CONNECTION_FAILED", "MCP 网络代理配置不可用");
  }
}
function shouldBypassProxy(url, noProxy) {
  if (!noProxy) return false;
  // Match the installed EnvHttpProxyAgent, including bracketed IPv6 and
  // port-specific exclusions. A false override would bypass the system proxy.
  if (noProxy === "*") return true;
  const hostname = url.hostname.toLowerCase();
  const port = Number(url.port) || DEFAULT_PORTS[url.protocol];
  for (const raw of noProxy.split(/[,\s]+/u)) {
    const parsed = raw.match(/^(.+):(\d+)$/u);
    if (parsed && Number(parsed[2]) && Number(parsed[2]) !== port) continue;
    const name = (parsed ? parsed[1] : raw).replace(/^\*?\./u, "").toLowerCase();
    if (name && (hostname === name || hostname.endsWith(`.${name}`))) return true;
  }
  return false;
}
function createMcpFetch({
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  Agent = EnvHttpProxyAgent,
} = {}) {
  let dispatcher, lastConfig;
  const mcpFetch = async (input, init = {}) => {
    const url = new URL(input instanceof URL ? input.href : input.url || input);
    // Local MCP servers and OAuth callbacks must never leave this machine.
    const local = isLoopbackHostname(url.hostname);
    if (local || init.dispatcher) return fetchImpl(input, init);
    const config = resolveProxyConfig(env);
    if (!config) return fetchImpl(input, init);
    if (!dispatcher || Object.keys(config).some((key) => config[key] !== lastConfig[key])) {
      const next = new Agent(config);
      void dispatcher?.close?.()?.catch?.(() => {});
      dispatcher = next;
      lastConfig = config;
    }
    return fetchImpl(input, { ...init, dispatcher });
  };
  mcpFetch.usesProxyFor = (input) => {
    const url = input instanceof URL ? input : new URL(input.url || input);
    if (isLoopbackHostname(url.hostname)) return false;
    const config = resolveProxyConfig(env);
    if (!config) return false;
    if (shouldBypassProxy(url, config.noProxy)) return false;
    return url.protocol === "https:"
      ? Boolean(config.httpsProxy || config.httpProxy)
      : Boolean(config.httpProxy);
  };
  return mcpFetch;
}
let shared;
const getMcpFetch = () => (shared ||= createMcpFetch());
module.exports = { createMcpFetch, getMcpFetch };
