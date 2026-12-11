"use strict";
const { EnvHttpProxyAgent } = require("undici");
const { normalizeProxyEnvironment, PROXY_ENV_PAIRS } = require("./proxy-environment");
const { isLoopbackHostname } = require("./mcp-transport-utils");
const { serviceError } = require("./security");
const DEFAULT_PORTS = { "http:": 80, "https:": 443 };
function resolveProxyConfig(env) {
  try {
    const proxy = normalizeProxyEnvironment(Object.fromEntries(PROXY_ENV_PAIRS.flat().filter(k => env[k] !== undefined).map(k => [k, env[k]])));
    const httpProxy = proxy.HTTP_PROXY || proxy.ALL_PROXY || "", httpsProxy = proxy.HTTPS_PROXY || proxy.ALL_PROXY || "";
    if (!httpProxy && !httpsProxy) return null;
    if ([httpProxy, httpsProxy].filter(Boolean).some(value => !["http:", "https:"].includes(new URL(value).protocol))) throw Error("Unsupported proxy transport");
    return { httpProxy, httpsProxy, noProxy: proxy.NO_PROXY || "" };
  } catch { throw serviceError("MCP_SERVER_CONNECTION_FAILED", "MCP 网络代理配置不可用"); }
}
function shouldBypassProxy(url, noProxy) {
  if (!noProxy) return false;
  if (noProxy.trim() === "*") return true;
  const hostname = url.hostname.toLowerCase();
  const port = Number.parseInt(url.port, 10) || DEFAULT_PORTS[url.protocol] || 0;
  for (const rawEntry of noProxy.split(/[,\s]+/u)) {
    if (!rawEntry) continue;
    let entry = rawEntry.toLowerCase();
    let entryPort = 0;
    const ipv6End = entry.lastIndexOf("]");
    const colon = entry.lastIndexOf(":");
    if (colon > ipv6End) {
      entryPort = Number.parseInt(entry.slice(colon + 1), 10) || 0;
      entry = entry.slice(0, colon);
    }
    if (entry.startsWith("*.")) entry = entry.slice(2);
    else if (entry.startsWith(".")) entry = entry.slice(1);
    if (!entry) continue;
    if (entryPort && entryPort !== port) continue;
    if (hostname === entry || hostname.endsWith(`.${entry}`)) return true;
  }
  return false;
}
function createMcpFetch({ env = process.env, fetch: fetchImpl = globalThis.fetch, Agent = EnvHttpProxyAgent } = {}) {
  let dispatcher;
  const mcpFetch = async (input, init = {}) => {
    const url = new URL(input instanceof URL ? input.href : input.url || input);
    // Local MCP servers and OAuth callbacks must never leave this machine.
    const local = isLoopbackHostname(url.hostname);
    if (local || init.dispatcher) return fetchImpl(input, init);
    const config = resolveProxyConfig(env);
    if (config) dispatcher ||= new Agent(config);
    return fetchImpl(input, dispatcher ? { ...init, dispatcher } : init);
  };
  mcpFetch.usesProxyFor = (input) => {
    const url = input instanceof URL ? input : new URL(input.url || input);
    if (isLoopbackHostname(url.hostname)) return false;
    const config = resolveProxyConfig(env);
    if (!config) return false;
    if (shouldBypassProxy(url, config.noProxy)) return false;
    return url.protocol === "https:" ? Boolean(config.httpsProxy || config.httpProxy) : Boolean(config.httpProxy);
  };
  return mcpFetch;
}
let shared;
const getMcpFetch = () => shared ||= createMcpFetch();
module.exports = { createMcpFetch, getMcpFetch };
