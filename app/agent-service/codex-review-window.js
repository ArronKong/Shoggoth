"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validWindow } = require("./conversation-context-budget");

// Codex model/list omits context_window. Only use the native OpenAI catalog
// of this actual, already isolated thread. Never read a global fallback Home,
// a custom provider's catalog, or the optional max_context_window.
function codexReviewWindow(host, started, config) {
  const env = host.runtimeEnvironment;
  // The managed ChatGPT gateway forwards the same model. Only the host's
  // verified bundled route can make this assertion; a provider alias alone
  // (including one from a native user's configuration) is insufficient.
  const projected =
    host.modelProviderKind === "chatgpt" &&
    env?.installationKind === "bundled" &&
    host.options?.modelSecretProviderKind === "chatgpt" &&
    started.modelProvider === "shoggoth_local_projection" &&
    config?.model_provider === started.modelProvider;
  if (
    !config ||
    !started.model ||
    (!projected && started.modelProvider !== "openai") ||
    host.modelCatalog ||
    !["native", "chatgpt"].includes(host.modelProviderKind) ||
    env?.runtime !== "codex" ||
    env.runtimeAccountId !== host.runtimeAccountId ||
    env.home !== env.spawnEnv?.CODEX_HOME ||
    typeof env.home !== "string" ||
    !path.isAbsolute(env.home) ||
    (!projected && (config.model_provider ?? "openai") !== "openai") ||
    config.model_catalog_json != null ||
    config.openai_base_url != null ||
    config.model_providers?.openai != null
  )
    return null;
  let fd;
  try {
    const target = path.join(env.home, "models_cache.json");
    if (fs.realpathSync(target) !== target) return null;
    fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.mode & 0o022 ||
      stat.size > 4 * 1024 * 1024 ||
      (typeof process.getuid === "function" && stat.uid !== process.getuid())
    )
      return null;
    const data = JSON.parse(fs.readFileSync(fd, "utf8"));
    const age = Date.now() - Date.parse(data.fetched_at);
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > 5 * 60_000 ||
      !host.runtimeVersion ||
      data.client_version !== host.runtimeVersion ||
      !Array.isArray(data.models)
    )
      return null;
    const matches = data.models.filter((row) => row?.slug === started.model);
    if (matches.length !== 1) return null;
    const { context_window: window, effective_context_window_percent: percent } = matches[0];
    const configured = config.model_context_window ?? window;
    if (!validWindow(window) || !validWindow(configured) || !validWindow(percent) || percent > 100)
      return null;
    const scaled = Math.min(window, configured) * percent;
    return validWindow(scaled) ? Math.floor(scaled / 100) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { codexReviewWindow };
