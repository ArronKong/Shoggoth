"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse: parseToml } = require("smol-toml");
const { executableRealpath, systemCliCommand } = require("./system-cli-discovery");
const { version } = require("./runtime-cli-version-protocol");

const packages = {
  codex: ["@openai/codex"],
  "grok-build": [],
  pi: ["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"],
  "claude-code": ["@anthropic-ai/claude-code"],
  opencode: ["opencode-ai", "@opencode/cli"],
  "deepseek-harness": ["@deepseek-ai/dsh"],
};
const brewNames = {
  codex: ["codex"],
  "grok-build": ["grok-build"],
  pi: ["pi-coding-agent"],
  "claude-code": ["claude-code", "claude-code@latest"],
  opencode: ["opencode", "opencode-v2"],
};
const needsInstallScript = (pkg) =>
  ["opencode-ai", "@opencode/cli", "@anthropic-ai/claude-code"].includes(pkg);

function readSmall(file, limit = 512 * 1024) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= limit ? fs.readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}
function command(name, env, preferred = []) {
  for (const dir of [...preferred, ...env.PATH.split(path.delimiter)].filter(path.isAbsolute)) {
    const file = path.join(dir, name);
    if (executableRealpath(file)) return file;
  }
  return null;
}
function packageBin(root, pkg, name) {
  try {
    const manifest = JSON.parse(readSmall(path.join(root, "package.json")));
    const bin = typeof manifest?.bin === "string" ? manifest.bin : manifest?.bin?.[name];
    if (manifest?.name !== pkg || typeof bin !== "string") return null;
    const entry = path.resolve(root, bin);
    return entry.startsWith(path.resolve(root) + path.sep) ? executableRealpath(entry) : null;
  } catch {
    return null;
  }
}
const npmLatest = (pkg) => ({
  url: `https://registry.npmjs.org/${pkg.replace("/", "%2f")}/latest`,
  field: "version",
});

function lstat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
}
const sameFile = (left, right) =>
  !!left && !!right && left.dev === right.dev && left.ino === right.ino;
function retiredNpmEntry(file, original) {
  const parent = path.dirname(file);
  const name = fs
    .readdirSync(parent)
    .find(
      (entry) =>
        entry.startsWith(`.${path.basename(file)}-`) &&
        sameFile(lstat(path.join(parent, entry)), original),
    );
  return name && path.join(parent, name);
}

function ownedNpmLinks(scope, pkg, root) {
  const manifest = JSON.parse(readSmall(path.join(root, "package.json")));
  if (manifest?.name !== pkg) throw new Error("The npm installation changed");
  const bins =
    typeof manifest.bin === "string" ? [path.basename(pkg)] : Object.keys(manifest.bin || {});
  const links = [];
  for (const name of bins) {
    if (!name || path.basename(name) !== name || name === "." || name === "..") continue;
    const file = path.join(scope, "bin", name);
    const stat = lstat(file);
    const entry = packageBin(root, pkg, name);
    if (entry && stat?.isSymbolicLink() && executableRealpath(file) === entry)
      links.push({ file, stat, target: fs.readlinkSync(file) });
  }
  return links;
}

// npm retires the previous tree and its global links separately. If extraction
// fills the volume, npm's own rollback can fail after either rename.
function restoreNpmPackage(root, original, pkg, target, links, incomplete) {
  const current = lstat(root);
  if (!sameFile(current, original)) {
    const retired = retiredNpmEntry(root, original);
    if (!retired || (current && !current.isDirectory())) return;
    let replacement;
    try {
      replacement = JSON.parse(readSmall(path.join(root, "package.json")));
    } catch {
      /* partial manifest */
    }
    if (replacement && (replacement.name !== pkg || replacement.version !== target)) return;
    if (current) fs.renameSync(root, incomplete);
    fs.renameSync(retired, root);
  }
  for (const link of links) {
    if (lstat(link.file)) continue;
    const retired = retiredNpmEntry(link.file, link.stat);
    if (retired) fs.renameSync(retired, link.file);
    else fs.symlinkSync(link.target, link.file);
  }
}

async function updateNpmPackage(scope, pkg, target, install) {
  const root = path.join(scope, "lib/node_modules", pkg),
    parent = path.dirname(root);
  const original = lstat(root),
    links = ownedNpmLinks(scope, pkg, root);
  const work = fs.mkdtempSync(path.join(parent, ".shoggoth-cli-"));
  const reserve = path.join(work, "reserve"),
    incomplete = path.join(work, "incomplete");
  try {
    // Release these allocated blocks before rollback so even a full filesystem
    // has room for the directory entries and symlinks needed by the old CLI.
    fs.writeFileSync(reserve, Buffer.alloc(256 * 1024), { flag: "wx", mode: 0o600 });
    try {
      return await install();
    } catch (error) {
      fs.unlinkSync(reserve);
      restoreNpmPackage(root, original, pkg, target, links, incomplete);
      throw error;
    }
  } finally {
    // Keep the displaced tree if restoring npm's original unexpectedly failed.
    if (!lstat(incomplete) || sameFile(lstat(root), original))
      await fs.promises.rm(work, { recursive: true, force: true });
  }
}

function packagePlan(source, manager, scope, pkg, env) {
  const binDir = path.dirname(manager);
  return {
    source,
    owner: `${source}:${scope}:${pkg}`,
    scope,
    latest: npmLatest(pkg),
    async update(target, run) {
      const args =
        source === "npm" ? ["install", "--global", "--prefix", scope] : ["add", "--global"];
      if (needsInstallScript(pkg)) {
        if (source === "bun") args.push("--trust");
        else {
          const major = Number.parseInt(await run(manager, ["--version"], { env }), 10);
          if (source === "npm" && major >= 12) args.push(`--allow-scripts=${pkg}`);
          if (source === "pnpm" && major >= 10) args.push(`--allow-build=${pkg}`);
        }
      }
      const first = source === "npm" ? path.join(scope, "bin") : binDir;
      const install = () =>
        run(manager, [...args, `${pkg}@${target}`], {
          update: true,
          env: { ...env, PATH: [first, binDir, env.PATH].join(path.delimiter) },
        });
      if (source === "npm") await updateNpmPackage(scope, pkg, target, install);
      else await install();
    },
  };
}

async function packageInstallation(runtime, selection, ctx) {
  const { home, env, run } = ctx;
  const { binaryPath: real, candidatePath: candidate } = selection;
  const name = systemCliCommand(runtime),
    dir = path.dirname(candidate);
  for (const pkg of packages[runtime]) {
    // npm's global links can live under a custom prefix or an individual nvm/mise Node.
    const marker = `/lib/node_modules/${pkg}/`;
    const pos = real.lastIndexOf(marker);
    if (pos > 0) {
      const prefix = real.slice(0, pos);
      if (
        packageBin(path.join(prefix, "lib/node_modules", pkg), pkg, name) === real &&
        executableRealpath(path.join(prefix, "bin", name)) === real
      ) {
        const npm = command("npm", env, [path.join(prefix, "bin")]);
        if (npm) return packagePlan("npm", npm, prefix, pkg, env);
      }
    }
    const bunRoot = env.BUN_INSTALL || path.join(home, ".bun");
    const bunGlobal = env.BUN_INSTALL_GLOBAL_DIR || path.join(bunRoot, "install/global");
    if (packageBin(path.join(bunGlobal, "node_modules", pkg), pkg, name) === real) {
      const bun = command("bun", env, [path.join(bunRoot, "bin")]);
      if (
        bun &&
        executableRealpath(
          path.join((await run(bun, ["pm", "bin", "-g"], { env })).trim(), name),
        ) === real
      )
        return packagePlan("bun", bun, bunGlobal, pkg, env);
    }
  }
  // pnpm's global entry is usually a generated shell launcher. Match the installed
  // package entry and the manager's actual global bin before letting it mutate anything.
  if (
    packages[runtime].length &&
    (real.includes("/.pnpm/") ||
      dir === env.PNPM_HOME ||
      [path.join(home, "Library/pnpm"), path.join(home, ".local/share/pnpm")].includes(dir))
  ) {
    const pnpm = command("pnpm", env, [dir]);
    if (!pnpm) return null;
    const binDir = (await run(pnpm, ["bin", "-g"], { env })).trim();
    const root = (await run(pnpm, ["root", "-g"], { env })).trim();
    if (
      !path.isAbsolute(root) ||
      !path.isAbsolute(binDir) ||
      executableRealpath(path.join(binDir, name)) !== real
    )
      return null;
    const wrapper = readSmall(real, 16 * 1024);
    for (const pkg of packages[runtime]) {
      const entry = packageBin(path.join(root, pkg), pkg, name);
      if (
        entry &&
        (entry === real ||
          wrapper
            ?.split(/\r?\n/u)
            .some(
              (line) =>
                /^\s*exec /u.test(line) &&
                [...line.matchAll(/"([^"]+)"/gu)].some(
                  ([, arg]) =>
                    executableRealpath(arg.replace(/^\$basedir\//u, binDir + "/")) === entry,
                ),
            ))
      ) {
        return packagePlan("pnpm", pnpm, root, pkg, env);
      }
    }
  }
  return null;
}

function brewInstallation(runtime, real) {
  const match = /^(.*)\/(Cellar|Caskroom)\/([^/]+)\/([^/]+)\//u.exec(real);
  if (!match || !brewNames[runtime]?.includes(match[3])) return null;
  const [, prefix, location, name, release] = match;
  const brew = path.join(prefix, "bin/brew");
  if (
    !executableRealpath(brew) ||
    executableRealpath(path.join(prefix, "bin", systemCliCommand(runtime))) !== real
  )
    return null;
  const cask = location === "Caskroom";
  let token = name;
  if (!cask) {
    try {
      const receipt = JSON.parse(
        readSmall(path.join(prefix, location, name, release, "INSTALL_RECEIPT.json")),
      );
      const tap = receipt.source.tap;
      if (!/^[\w-]+\/[\w-]+$/u.test(tap)) return null;
      if (tap !== "homebrew/core") token = `${tap}/${name}`;
    } catch {
      return null;
    }
  }
  const kind = cask ? "--cask" : "--formula";
  return {
    source: "brew",
    scope: prefix,
    owner: `brew:${prefix}:${kind}:${token}`,
    latest: { brew, kind, token },
    update: (_, run) => run(brew, ["upgrade", kind, token], { update: true }),
  };
}

function vendorInstallation(runtime, real, current, { home, env }) {
  let latest,
    args = ["update"];
  if (
    runtime === "grok-build" &&
    path.dirname(real) === path.join(env.GROK_HOME || path.join(home, ".grok"), "downloads") &&
    /^grok-[\w.+-]+$/u.test(path.basename(real))
  ) {
    const config = readSmall(path.join(path.dirname(path.dirname(real)), "config.toml"));
    const channel = (config && parseToml(config)?.cli?.channel) || "stable";
    if (!["alpha", "enterprise", "stable"].includes(channel)) return null;
    latest = { url: `https://storage.googleapis.com/grok-build-public-artifacts/cli/${channel}` };
  } else if (
    runtime === "claude-code" &&
    path.dirname(real) === path.join(home, ".local/share/claude/versions") &&
    version(path.basename(real)) &&
    executableRealpath(path.join(home, ".local/bin/claude")) === real
  ) {
    const config = readSmall(
      path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "settings.json"),
    );
    const channel = (config && JSON.parse(config)?.autoUpdatesChannel) || "latest";
    if (!["stable", "latest"].includes(channel)) return null;
    latest = { url: `https://downloads.claude.ai/claude-code-releases/${channel}` };
  } else if (runtime === "opencode" && real === path.join(home, ".opencode/bin/opencode")) {
    latest = npmLatest(Number(current.split(".")[0]) < 2 ? "opencode-ai" : "@opencode/cli");
    args = ["upgrade"];
  } else if (
    runtime === "codex" &&
    real.startsWith(
      path.join(env.CODEX_HOME || path.join(home, ".codex"), "packages/standalone/releases") + "/",
    )
  ) {
    latest = npmLatest("@openai/codex");
  } else return null;
  return {
    source: "vendor",
    owner: `vendor:${runtime}:${latest.url}`,
    scope: `vendor:${runtime}`,
    latest,
    update: (target, run) =>
      run(real, runtime === "opencode" ? [...args, target] : args, { update: true }),
  };
}

async function resolveInstallation(runtime, selection, current, ctx) {
  return (
    brewInstallation(runtime, selection.binaryPath) ||
    (await packageInstallation(runtime, selection, ctx)) ||
    vendorInstallation(runtime, selection.binaryPath, current, ctx)
  );
}

module.exports = { resolveInstallation };
