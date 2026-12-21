"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { stripVTControlCharacters } = require("node:util");
const semver = require("semver");
const { createMcpFetch } = require("./mcp-http-fetch");
const { PROXY_ENV_PAIRS } = require("./proxy-environment");
const {
  executableRealpath,
  resolveSystemCli,
  systemCliCommand,
} = require("./system-cli-discovery");
const { executableFileStamp } = require("./runtime-executable-identity");
const acpDistribution = require("./antigravity-acp-distribution");
const { DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME } = require("./runtime-account");
const { resolveInstallation } = require("./runtime-cli-installation");
const {
  READ,
  failure,
  version,
  validateParams,
  validateResult,
} = require("./runtime-cli-version-protocol");

const UPDATE_TIMEOUT = 10 * 60_000;
const empty = (state) => ({ current: null, latest: null, source: "unknown", state, offer: null });
const hash = (parts) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const diskFullOutput = /\b(?:ENOSPC|EDQUOT)\b|no space left on device|disk quota exceeded/iu;
const isDiskFull = (error) =>
  [error?.code, error?.cause?.code].some(
    (code) => code === "STORAGE_FULL" || code === "ENOSPC" || code === "EDQUOT",
  );

function runCommand(file, args, { env, update = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: env.HOME,
      env,
      detached: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let canceled = false,
      diskFull = false,
      bytes = 0;
    const stdout = [],
      stderr = [];
    const stop = () => {
      canceled = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(stop, update ? UPDATE_TIMEOUT : 8_000);
    const commandFailure = () => {
      if (!update) return failure("CLI_VERSION_UNAVAILABLE");
      return failure(diskFull ? "STORAGE_FULL" : "CLI_UPDATE_FAILED");
    };
    const consume = (chunks) => {
      // Recognize split diagnostics without retaining private installer logs.
      let tail = "";
      return (chunk) => {
        if (canceled) return;
        if (update) {
          if (!diskFull) {
            const text = tail + stripVTControlCharacters(chunk.toString("utf8"));
            diskFull = diskFullOutput.test(text);
            tail = text.slice(-48);
          }
          return;
        }
        bytes += chunk.length;
        if (bytes > 512 * 1024) stop();
        else chunks.push(chunk);
      };
    };
    child.stdout.on("data", consume(stdout));
    child.stderr.on("data", consume(stderr));
    child.once("error", (error) => {
      clearTimeout(timer);
      diskFull ||= isDiskFull(error);
      reject(commandFailure());
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || canceled) reject(commandFailure());
      else
        resolve(
          Buffer.concat(stdout.length ? stdout : stderr)
            .toString("utf8")
            .trim(),
        );
    });
  });
}

function bannerVersion(output) {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/u)) {
    // A warning about a Node version is not a CLI version.
    const match =
      /^(?:(?:codex(?:-cli)?|grok(?: build)?|claude(?: code)?|pi|opencode|dsh)\s+(?:version\s+)?)?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?:\s|$)/iu.exec(
        line.trim(),
      );
    if (match && version(match[1])) return match[1];
  }
  return null;
}

function createRuntimeCliVersions(options) {
  const parent = options.parentEnv || process.env;
  const home =
    (typeof options.homedir === "function" ? options.homedir() : options.homedir) || os.homedir();
  const env = {
    HOME: home,
    PATH: [
      ...new Set([
        ...(parent.PATH || "").split(path.delimiter).filter(path.isAbsolute),
        path.join(home, ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ]),
    ].join(path.delimiter),
    LANG: "en_US.UTF-8",
    NO_COLOR: "1",
    CI: "1",
  };
  for (const key of [
    ...PROXY_ENV_PAIRS.flat(),
    "PNPM_HOME",
    "BUN_INSTALL",
    "BUN_INSTALL_GLOBAL_DIR",
    "BUN_INSTALL_BIN",
    "CODEX_HOME",
    "GROK_HOME",
    "CLAUDE_CONFIG_DIR",
    "PI_CODING_AGENT_DIR",
    "DSH_HOME",
    "DISABLE_UPDATES",
    "NPM_CONFIG_USERCONFIG",
    "NPM_CONFIG_REGISTRY",
    "NODE_EXTRA_CA_CERTS",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
  ]) {
    if (parent[key]) env[key] = parent[key];
  }
  const run = (file, args, overrides) =>
    (options.run || runCommand)(file, args, { env, ...overrides });
  const fetch = options.fetch || createMcpFetch({ env });
  const ctx = { home, env, run },
    acp = options.acp || acpDistribution;
  const local = new Map(),
    channels = new Map(),
    updates = new Map(),
    scopes = new Set(),
    changingAccounts = new Set();
  const now = options.now || Date.now;

  async function inspect(runtime, fresh) {
    const selectionOptions = {
      paths: options.paths,
      parentEnv: parent,
      homedir: home,
      binaryPath: options.binaryPaths?.[runtime],
    };
    let selection, managed;
    try {
      if (runtime === "antigravity") {
        managed = await acp.verifyAntigravityAcpServer({
          ...selectionOptions,
          serverPath: selectionOptions.binaryPath,
        });
        selection = { binaryPath: managed.serverPath, candidatePath: managed.serverPath };
      } else selection = resolveSystemCli(runtime, selectionOptions);
    } catch (error) {
      return {
        row: empty(/(?:NOT_FOUND|NOT_INSTALLED)$/u.test(error.code) ? "missing" : "unknown"),
      };
    }
    // Verified ACP releases use versioned directories under one managed install root.
    const candidate =
      managed && !selectionOptions.binaryPath
        ? path.dirname(path.dirname(managed.serverPath))
        : selection.candidatePath;
    // Ask a recognized version-manager shim which executable its launcher dispatches.
    if (path.basename(path.dirname(candidate)) === "shims") {
      const manager =
        path.basename(selection.binaryPath) === "mise"
          ? selection.binaryPath
          : path.dirname(candidate) ===
              path.join(parent.ASDF_DATA_DIR || path.join(home, ".asdf"), "shims")
            ? env.PATH.split(path.delimiter)
                .map((dir) => executableRealpath(path.join(dir, "asdf")))
                .find(Boolean)
            : null;
      if (!manager) return { row: empty("unknown") };
      const target = (await run(manager, ["which", systemCliCommand(runtime)])).trim();
      const real = executableRealpath(target);
      if (!real || real === selection.binaryPath) return { row: empty("unknown") };
      selection = { candidatePath: target, binaryPath: real };
    }
    const stamp = hash([
      candidate,
      selection.candidatePath,
      executableFileStamp(selection.binaryPath),
    ]);
    const cached = local.get(runtime);
    if (!fresh && cached?.stamp === stamp && cached.expires > now()) return cached.work;
    const work = (async () => {
      let current = managed?.version;
      if (!managed) {
        // A package manager may provide a launcher itself. Its local version can
        // still be read when an adapter doesn't support that interpreter for chat.
        let launch = { command: selection.binaryPath, argsPrefix: [] };
        try {
          if (runtime === "pi")
            launch = require("./pi-runtime-paths").resolvePiLaunch(
              selection.binaryPath,
              selectionOptions,
            );
          if (runtime === "deepseek-harness")
            launch = require("./deepseek-harness-runtime-paths").resolveDeepSeekHarnessLaunch(
              selection.binaryPath,
              selectionOptions,
            );
        } catch {
          /* Probe the selected CLI launcher below. */
        }
        // OpenCode initializes its XDG directories even for --version.
        const scratch =
          runtime === "opencode"
            ? fs.mkdtempSync(path.join(os.tmpdir(), "shg-cli-version-"))
            : null;
        try {
          const probeEnv = scratch
            ? {
                ...env,
                XDG_DATA_HOME: scratch,
                XDG_STATE_HOME: scratch,
                XDG_CONFIG_HOME: scratch,
                XDG_CACHE_HOME: scratch,
              }
            : env;
          current = bannerVersion(
            await run(launch.command, [...launch.argsPrefix, "--version"], { env: probeEnv }),
          );
        } finally {
          if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
        }
      }
      if (!current) return { row: empty("unknown") };
      let plan;
      if (
        managed &&
        (!selectionOptions.binaryPath || managed.version === acp.ANTIGRAVITY_ACP_SERVER_VERSION)
      ) {
        plan = {
          source: "acp",
          owner: "antigravity-acp",
          scope: "antigravity-acp",
          latest: { pinned: acp.ANTIGRAVITY_ACP_SERVER_VERSION },
          update: () =>
            acp.installAntigravityAcpServer({
              ...selectionOptions,
              signal: AbortSignal.timeout(UPDATE_TIMEOUT),
            }),
        };
      } else if (!managed) {
        try {
          plan = await resolveInstallation(runtime, selection, current, ctx);
        } catch {
          /* unproven owner */
        }
      }
      return {
        stamp,
        candidate,
        plan,
        row: {
          ...empty(plan ? "unchecked" : "manual"),
          current,
          source: plan?.source || (managed ? "acp" : "unknown"),
        },
      };
    })().catch(() => ({ row: empty("unknown") }));
    local.set(runtime, { stamp, work, expires: now() + 30_000 });
    return work;
  }

  async function lookup(channel) {
    if (channel.pinned) return channel.pinned;
    if (channel.brew) {
      const data = JSON.parse(
        await run(channel.brew, ["info", "--json=v2", channel.kind, channel.token]),
      );
      return channel.kind === "--cask"
        ? data.casks?.[0]?.version
        : data.formulae?.[0]?.versions?.stable;
    }
    const response = await fetch(channel.url, { signal: AbortSignal.timeout(7_000) });
    if (!response.ok) throw failure("CLI_VERSION_UNAVAILABLE");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) throw failure("CLI_VERSION_UNAVAILABLE");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    return channel.field ? JSON.parse(text)?.[channel.field] : text.replace(/^v/u, "");
  }
  function latest(channel, force) {
    const key = JSON.stringify(channel),
      previous = channels.get(key);
    if (previous && (previous.pending || (!force && previous.expires > now())))
      return previous.work;
    const entry = { pending: true, expires: 0 };
    entry.work = lookup(channel)
      .then(
        (v) => (version(v) ? v : null),
        () => null,
      )
      .then((v) => {
        entry.pending = false;
        entry.expires = now() + (v ? 6 * 60 * 60_000 : 2 * 60_000);
        return v;
      });
    channels.set(key, entry);
    return entry.work;
  }
  async function check(runtime, mode, fresh = false) {
    const install = await inspect(runtime, fresh || mode === "refresh");
    const { row, plan } = install;
    if (!plan || mode === "installed") return install;
    const target = await latest(plan.latest, mode === "refresh");
    const order = target && semver.compare(target, row.current);
    const available = order === 1;
    return {
      ...install,
      row: {
        ...row,
        latest: target,
        state: available
          ? "available"
          : order === -1
            ? "ahead"
            : target
              ? "current"
              : "check-failed",
        offer: available ? hash([runtime, install.stamp, plan.owner, row.current, target]) : null,
      },
    };
  }
  async function update(params, pending) {
    const { runtime, offer } = params;
    const install = await check(runtime, "refresh");
    const { plan, row } = install;
    if (!plan || row.offer !== offer) throw failure("CLI_UPDATE_CHANGED");
    pending.row = { ...row, state: "updating", offer: null };
    if (scopes.has(plan.scope)) throw failure("CLI_UPDATE_BUSY");
    scopes.add(plan.scope);
    const runtimeAccountId = DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME[runtime];
    const mutation = { runtimeAccountId, operationId: crypto.randomUUID() };
    let locked = false,
      attempted = false;
    try {
      try {
        options.assertIdle?.(runtime, runtimeAccountId);
        options.admission.beginMutation(mutation);
        changingAccounts.add(runtimeAccountId);
        locked = true;
      } catch {
        throw failure("CLI_UPDATE_BUSY");
      }
      await options.retireIdle?.(runtime, runtimeAccountId);
      const before = await check(runtime, "latest", true);
      if (before.row.offer !== offer) throw failure("CLI_UPDATE_CHANGED");
      attempted = true;
      try {
        await before.plan.update(row.latest, run);
      } catch (error) {
        throw failure(isDiskFull(error) ? "STORAGE_FULL" : "CLI_UPDATE_FAILED");
      }
      const after = await check(runtime, "latest", true);
      if (
        !after.row.current ||
        after.plan?.owner !== plan.owner ||
        after.candidate !== install.candidate ||
        semver.lt(after.row.current, row.latest)
      )
        throw failure("CLI_UPDATE_UNVERIFIED");
      return after.row;
    } finally {
      if (attempted) local.delete(runtime);
      scopes.delete(plan.scope);
      if (locked) {
        changingAccounts.delete(runtimeAccountId);
        if (attempted) options.admission.finishMutation(mutation, { preserveBackoff: true });
        else options.admission.cancelMutation(mutation);
        options.onReleased?.();
      }
    }
  }
  return {
    isChanging: (runtimeAccountId) => changingAccounts.has(runtimeAccountId),
    drain: () => Promise.allSettled([...updates.values()].map((p) => p.work)),
    async handle(method, input) {
      const params = validateParams(method, input);
      const pending = updates.get(params.runtime);
      if (method === READ)
        return validateResult(pending?.row || (await check(params.runtime, params.check)).row);
      if (pending) throw failure("CLI_UPDATE_BUSY");
      const entry = { row: empty("updating") };
      entry.work = update(params, entry).finally(() => updates.delete(params.runtime));
      updates.set(params.runtime, entry);
      return validateResult(await entry.work);
    },
  };
}

module.exports = { createRuntimeCliVersions };
