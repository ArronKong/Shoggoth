"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Worker, workerData, parentPort, isMainThread } = require("node:worker_threads");
const { serviceError } = require("./security");

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,255}$/u;
const LOCALIZATION_DIRECTORY = /^[A-Za-z0-9_.@-]{1,64}\.lproj$/u;
const MAX_APPLICATIONS = 4096;
const MAX_SCAN_DEPTH = 4;
const MAX_LOCALIZATIONS = 128;
const MAX_LOCALIZED_PLIST_BYTES = 256 * 1024;
const SEARCH_CATALOG_TTL_MS = 15_000;
const CATALOG_SCAN_LIMIT_MS = 12_000;
const CATALOG_WORKER = "companion-application-catalog";

function hostError(code, message) {
  return serviceError(code, message);
}
function safeText(value, maxBytes) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}
function inside(root, target) {
  return target === root || target.startsWith(`${root}${path.sep}`);
}
function normalizeResult(result) {
  if (typeof result === "string" && result.length > 0) {
    throw hostError("SYSTEM_HOST_FAILED", "macOS 宿主拒绝了操作");
  }
  if (result === false) throw hostError("SYSTEM_HOST_FAILED", "macOS 宿主操作失败");
}
function defaultReadPlist(target) {
  let output;
  try {
    output = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", target], {
      encoding: "utf8",
      timeout: 2_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(output);
  } catch {
    const extract = (key) => {
      try {
        return execFileSync("/usr/bin/plutil", ["-extract", key, "raw", target], {
          encoding: "utf8",
          timeout: 2_000,
          maxBuffer: 64 * 1024,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        return null;
      }
    };
    const bundleId = extract("CFBundleIdentifier");
    const name = extract("CFBundleDisplayName") || extract("CFBundleName");
    if (!bundleId || !name)
      throw hostError("SYSTEM_APPLICATION_INVALID", "应用 Info.plist 无法读取");
    return { CFBundleIdentifier: bundleId, CFBundleDisplayName: name };
  }
}

function plistRevision(stat) {
  if (!stat.isFile() || (stat.nlink !== 1n && stat.nlink !== 1))
    throw hostError("SYSTEM_APPLICATION_INVALID", "应用信息文件无效");
  return [
    stat.dev,
    stat.ino,
    stat.size,
    stat.mtimeNs ?? stat.mtimeMs,
    stat.ctimeNs ?? stat.ctimeMs,
  ].join(":");
}

// A refresh still walks the allowed roots and checks links. Reuse only names
// and identifiers from unchanged files, never a plist or a launch decision.
function catalogReader(previous, next) {
  const pick = (entry) => {
    const row = {};
    for (const key of ["CFBundleIdentifier", "CFBundleDisplayName", "CFBundleName"]) {
      if (entry?.[key]) row[key] = typeof entry[key] === "string" ? entry[key] : true;
    }
    return row;
  };
  let available = 2 * 1024 * 1024;
  return (target) => {
    const revision = plistRevision(fs.lstatSync(target, { bigint: true }));
    const old = previous.get(target);
    let row = old;
    if (old?.revision !== revision) {
      const raw = defaultReadPlist(target);
      const data =
        target.endsWith(".loctable") && raw && typeof raw === "object"
          ? Object.values(raw).slice(0, MAX_LOCALIZATIONS).map(pick)
          : pick(raw);
      row = { revision, data };
    }
    if (available > 0 && next.size < MAX_APPLICATIONS) {
      available -= Buffer.byteLength(target) + Buffer.byteLength(JSON.stringify(row));
      if (available >= 0) next.set(target, row);
    }
    return row.data;
  };
}

class SystemHostController {
  constructor(options = {}) {
    const host = options.host;
    if (
      !host ||
      typeof host.openPath !== "function" ||
      typeof host.openExternal !== "function" ||
      typeof host.showItemInFolder !== "function"
    ) {
      throw new TypeError("SystemHostController 需要 macOS Host Adapter");
    }
    if (options.readPlist !== undefined && typeof options.readPlist !== "function") {
      throw new TypeError("SystemHostController readPlist 必须是函数");
    }
    this.fs = options.fs || fs;
    this.host = host;
    this.readPlist = options.readPlist || defaultReadPlist;
    this.platform = options.platform || process.platform;
    this.homeDirectory = path.resolve(options.homeDirectory || os.homedir());
    this.applicationRoots = (
      options.applicationRoots || [
        "/Applications",
        "/System/Applications",
        "/System/Library/CoreServices",
        "/System/Volumes/Preboot/Cryptexes/App/System/Applications",
        path.join(this.homeDirectory, "Applications"),
      ]
    ).map((root) => path.resolve(root));
    this.folderRoots = (options.folderRoots || [this.homeDirectory]).map((root) =>
      path.resolve(root),
    );
    this.allowedUrlProtocols = new Set(options.allowedUrlProtocols || ["https:", "http:"]);
    this.searchCatalogCache = null;
    this.companionCatalogCache = null;
    this.companionPlists = new Map();
    this.companionScans = new Set();
  }

  #assertPlatform() {
    if (this.platform !== "darwin")
      throw hostError("SYSTEM_HOST_UNSUPPORTED", "System Host 仅支持 macOS");
  }

  #existingRoots(roots) {
    const result = [];
    for (const root of roots) {
      let stat;
      try {
        stat = this.fs.lstatSync(root);
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw hostError("SYSTEM_HOST_PATH_INVALID", "宿主能力根目录无效");
      }
      let canonical;
      try {
        canonical = this.fs.realpathSync(root);
      } catch {
        throw hostError("SYSTEM_HOST_PATH_INVALID", "宿主能力根目录无法规范化");
      }
      if (canonical !== root) throw hostError("SYSTEM_HOST_PATH_INVALID", "宿主能力根目录发生跳转");
      result.push(root);
    }
    return result;
  }

  #validatePath(target, roots, kind) {
    const absolute = path.resolve(target);
    const root = this.#existingRoots(roots).find((candidate) => inside(candidate, absolute));
    if (!root) throw hostError("SYSTEM_HOST_PATH_INVALID", "目标不在允许的宿主目录边界内");
    const relative = path.relative(root, absolute);
    let cursor = root;
    for (const part of relative ? relative.split(path.sep) : []) {
      if (!part || part === "." || part === "..") {
        throw hostError("SYSTEM_HOST_PATH_INVALID", "目标路径无效");
      }
      cursor = path.join(cursor, part);
      let stat;
      try {
        stat = this.fs.lstatSync(cursor);
      } catch {
        throw hostError("SYSTEM_HOST_PATH_INVALID", "目标路径不存在");
      }
      if (stat.isSymbolicLink()) throw hostError("UNSAFE_SYMLINK", "宿主能力拒绝 symlink");
    }
    let stat;
    try {
      stat = this.fs.lstatSync(absolute);
    } catch {
      throw hostError("SYSTEM_HOST_PATH_INVALID", "目标路径不存在");
    }
    if (kind === "directory" && !stat.isDirectory()) {
      throw hostError("SYSTEM_HOST_PATH_INVALID", "目标不是目录");
    }
    if (kind === "application" && (!stat.isDirectory() || !absolute.endsWith(".app"))) {
      throw hostError("SYSTEM_HOST_PATH_INVALID", "目标不是应用包");
    }
    if (kind === "selection" && !stat.isDirectory() && !stat.isFile()) {
      throw hostError("SYSTEM_HOST_PATH_INVALID", "Finder 选择目标类型无效");
    }
    if (stat.isFile() && stat.nlink !== 1)
      throw hostError("UNSAFE_HARDLINK", "宿主能力拒绝 hardlink");
    let canonical;
    try {
      canonical = this.fs.realpathSync(absolute);
    } catch {
      throw hostError("SYSTEM_HOST_PATH_INVALID", "目标无法规范化");
    }
    if (canonical !== absolute) throw hostError("SYSTEM_HOST_PATH_INVALID", "目标路径发生跳转");
    return absolute;
  }

  #applicationInfo(target) {
    const applicationPath = this.#validatePath(target, this.applicationRoots, "application");
    const plistPath = path.join(applicationPath, "Contents", "Info.plist");
    this.#validatePath(plistPath, [applicationPath], "selection");
    let plistStat;
    try {
      plistStat = this.fs.lstatSync(plistPath, { bigint: true });
    } catch {
      throw hostError("SYSTEM_APPLICATION_INVALID", "应用缺少 Info.plist");
    }
    return { applicationPath, plistPath, revision: plistRevision(plistStat) };
  }

  #application(target, rootIndex = 0, withAliases = false) {
    const { applicationPath, plistPath, revision } = this.#applicationInfo(target);
    const plist = this.readPlist(plistPath);
    const bundleId = plist?.CFBundleIdentifier;
    const name =
      plist?.CFBundleDisplayName || plist?.CFBundleName || path.basename(applicationPath, ".app");
    if (typeof bundleId !== "string" || !BUNDLE_ID.test(bundleId) || !safeText(name, 512)) {
      throw hostError("SYSTEM_APPLICATION_INVALID", "应用身份无效");
    }
    // Search and exact localized-name resolution use aliases. Launch always
    // re-resolves the canonical bundle independently.
    const aliases = withAliases ? this.#aliases(applicationPath, name) : [];
    return Object.freeze({
      name,
      bundleId,
      path: applicationPath,
      rootIndex,
      revision,
      aliases: Object.freeze(aliases),
    });
  }

  #aliases(applicationPath, name) {
    return [
      path.basename(applicationPath, ".app"),
      ...this.#localizedNames(applicationPath),
    ].filter((alias, index, values) => alias !== name && values.indexOf(alias) === index);
  }

  #localizedNames(applicationPath) {
    const resourcesPath = path.join(applicationPath, "Contents", "Resources");
    let resourcesStat;
    try {
      resourcesStat = this.fs.lstatSync(resourcesPath);
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      return [];
    }
    if (resourcesStat.isSymbolicLink() || !resourcesStat.isDirectory()) return [];
    try {
      if (this.fs.realpathSync(resourcesPath) !== resourcesPath) return [];
    } catch {
      return [];
    }
    let directories;
    try {
      directories = this.fs
        .readdirSync(resourcesPath, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && LOCALIZATION_DIRECTORY.test(entry.name))
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, MAX_LOCALIZATIONS);
    } catch {
      return [];
    }
    const names = [];
    const collect = (entry) => {
      for (const candidate of [entry?.CFBundleDisplayName, entry?.CFBundleName]) {
        if (safeText(candidate, 512) && !names.includes(candidate)) names.push(candidate);
      }
    };
    // Current macOS apps such as Notes can keep all localized names in one
    // property list instead of individual .lproj/InfoPlist.strings files.
    const readNames = (plistPath) => {
      try {
        const stat = this.fs.lstatSync(plistPath);
        if (
          stat.isSymbolicLink() ||
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > MAX_LOCALIZED_PLIST_BYTES ||
          this.fs.realpathSync(plistPath) !== plistPath
        )
          return;
        return this.readPlist(plistPath);
      } catch {
        return;
      }
    };
    const table = readNames(path.join(resourcesPath, "InfoPlist.loctable"));
    if (table && typeof table === "object") {
      for (const row of Object.values(table).slice(0, MAX_LOCALIZATIONS)) collect(row);
    }
    for (const directory of directories) {
      const localizationPath = path.join(resourcesPath, directory.name);
      try {
        const stat = this.fs.lstatSync(localizationPath);
        if (
          stat.isSymbolicLink() ||
          !stat.isDirectory() ||
          this.fs.realpathSync(localizationPath) !== localizationPath
        )
          continue;
      } catch {
        continue;
      }
      collect(readNames(path.join(localizationPath, "InfoPlist.strings")));
    }
    return names;
  }

  #catalog({ withAliases = false } = {}) {
    this.#assertPlatform();
    const roots = this.#existingRoots(this.applicationRoots);
    const applications = [];
    const seen = new Set();
    let visited = 0;
    const walk = (directory, rootIndex, depth) => {
      let names;
      try {
        names = this.fs.readdirSync(directory).sort((left, right) => left.localeCompare(right));
      } catch {
        return;
      }
      for (const name of names) {
        visited += 1;
        if (visited > MAX_APPLICATIONS * 8) {
          throw hostError("SYSTEM_HOST_CAPACITY", "应用目录超过扫描容量");
        }
        const target = path.join(directory, name);
        let stat;
        try {
          stat = this.fs.lstatSync(target);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
        if (name.endsWith(".app")) {
          if (seen.has(target)) continue;
          try {
            applications.push(this.#application(target, rootIndex, withAliases));
            seen.add(target);
          } catch (error) {
            if (!["SYSTEM_APPLICATION_INVALID", "SYSTEM_HOST_PATH_INVALID"].includes(error?.code))
              throw error;
          }
          if (applications.length > MAX_APPLICATIONS) {
            throw hostError("SYSTEM_HOST_CAPACITY", "应用数量超过扫描容量");
          }
        } else if (depth < MAX_SCAN_DEPTH) {
          walk(target, rootIndex, depth + 1);
        }
      }
    };
    roots.forEach((root, index) => {
      walk(root, index, 0);
    });
    return applications;
  }

  #searchCatalog() {
    const current = Date.now();
    if (this.searchCatalogCache && current < this.searchCatalogCache.expiresAt) {
      return this.searchCatalogCache.applications;
    }
    const applications = Object.freeze(this.#catalog({ withAliases: true }));
    this.searchCatalogCache = Object.freeze({
      applications,
      expiresAt: current + SEARCH_CATALOG_TTL_MS,
    });
    return applications;
  }

  // The worker has neither the desktop adapter nor permission to dispatch an
  // operation. Return canonical identities first so @current and @browser do
  // not wait for localization. No application metadata leaves the Service.
  static {
    if (!isMainThread && workerData?.kind === CATALOG_WORKER) {
      const deny = () => {
        throw hostError("SYSTEM_HOST_FAILED", "应用目录只读");
      };
      const next = new Map();
      const reader = new SystemHostController({
        host: { openPath: deny, openExternal: deny, showItemInFolder: deny },
        applicationRoots: workerData.roots,
        readPlist: catalogReader(workerData.previous, next),
      });
      try {
        const rows = reader.#catalog();
        if (workerData.localized) {
          parentPort.postMessage({
            primary: rows.map(({ name, bundleId }) => ({ name, bundleId })),
            plists: next,
          });
          const localized = rows.map((row) => ({
            bundleId: row.bundleId,
            aliases: reader.#aliases(row.path, row.name),
          }));
          parentPort.postMessage({ rows: localized, plists: next });
        } else
          parentPort.postMessage({
            rows: rows.filter((row) => row.bundleId === workerData.bundleId),
          });
      } catch (error) {
        parentPort.postMessage({ error: error.code || "SYSTEM_HOST_FAILED" });
      }
    }
  }

  async #scanApplications(onPrimary, bundleId, signal) {
    this.#assertPlatform();
    signal?.throwIfAborted();
    // Synthetic filesystems and plist decoders are process-local test adapters.
    if (this.fs !== fs || this.readPlist !== defaultReadPlist) {
      const rows = this.#catalog();
      if (!onPrimary) return rows;
      onPrimary(rows);
      return rows.map((row) => ({ ...row, aliases: this.#aliases(row.path, row.name) }));
    }
    return new Promise((resolve, reject) => {
      const worker = new Worker(__filename, {
        workerData: {
          kind: CATALOG_WORKER,
          roots: this.applicationRoots,
          previous: this.companionPlists,
          localized: !!onPrimary,
          bundleId,
        },
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
        execArgv: [],
      });
      const done = (error, rows) => {
        clearTimeout(timer);
        this.companionScans.delete(cancel);
        signal?.removeEventListener("abort", cancel);
        worker.off("message", receive);
        worker.off("exit", failed);
        if (error) reject(hostError(error, "应用目录暂时无法读取"));
        else resolve(rows);
      };
      const failed = () => done("SYSTEM_HOST_FAILED");
      const cancel = () => {
        failed();
        void worker.terminate().catch(() => {});
      };
      this.companionScans.add(cancel);
      const timer = setTimeout(cancel, CATALOG_SCAN_LIMIT_MS);
      const receive = ({ primary, plists, rows, error }) => {
        if (error) return done(error);
        if (plists) this.companionPlists = plists;
        if (primary) return onPrimary(primary);
        done(null, rows);
      };
      worker.once("error", failed);
      worker.once("exit", failed);
      worker.on("message", receive);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  needsCompanionCatalog() {
    return !this.companionCatalogCache || this.companionCatalogCache.expiresAt <= Date.now();
  }

  closeCompanionCatalog() {
    for (const cancel of this.companionScans) cancel();
    this.companionCatalogCache = null;
    this.companionPlists.clear();
  }

  #companionCatalog() {
    const now = Date.now();
    if (this.companionCatalogCache?.expiresAt > now) return this.companionCatalogCache;
    const primary = Promise.withResolvers();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const cache = (this.companionCatalogCache = { expiresAt: now + SEARCH_CATALOG_TTL_MS });
    cache.applications = primary.promise.then((rows) => this.#uniqueApplications(rows));
    cache.localized = this.#scanApplications(primary.resolve);
    cache.localized.catch((error) => {
      if (this.companionCatalogCache === cache) this.companionCatalogCache = null;
      primary.reject(error);
    });
    return cache;
  }

  #uniqueApplications(rows) {
    const { application } = require("../core/companion-actions");
    const apps = new Map();
    for (const { bundleId: id, name } of rows) {
      if (apps.has(id)) apps.set(id, null);
      else apps.set(id, application({ id, name }) ? Object.freeze({ id, name }) : null);
    }
    return Object.freeze(
      [...apps.values()].filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  companionApplications() {
    return this.#companionCatalog().applications;
  }

  async companionAlias(key) {
    const catalog = this.#companionCatalog();
    await catalog.applications;
    const matches = (await catalog.localized).filter((app) =>
      app.aliases.some((alias) => alias.normalize("NFKC").trim().toLowerCase() === key),
    );
    return matches.length === 1 ? matches[0].bundleId : null;
  }

  search(input) {
    if (
      !input ||
      !safeText(input.query, 512) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 20
    ) {
      throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "应用搜索参数无效");
    }
    const query = input.query.normalize("NFKC").toLocaleLowerCase("en-US");
    const score = (application) => {
      const values = [application.name, application.bundleId, ...application.aliases].map((value) =>
        value.normalize("NFKC").toLocaleLowerCase("en-US"),
      );
      if (values.some((value) => value === query)) return 0;
      if (values.some((value) => value.startsWith(query))) return 1;
      if (values.some((value) => value.includes(query))) return 2;
      return null;
    };
    const applications = this.#searchCatalog()
      .map((application) => ({ application, score: score(application) }))
      .filter((item) => item.score !== null)
      .sort(
        (left, right) =>
          left.score - right.score ||
          left.application.rootIndex - right.application.rootIndex ||
          left.application.name.localeCompare(right.application.name) ||
          left.application.path.localeCompare(right.application.path),
      )
      .slice(0, input.limit)
      .map(({ application }) => ({
        name: application.name,
        bundleId: application.bundleId,
        path: application.path,
      }));
    return Object.freeze({ applications: Object.freeze(applications) });
  }

  async launch(input, beforeOpen, signal) {
    this.#assertPlatform();
    if (!input || Boolean(input.bundleId) === Boolean(input.applicationPath)) {
      throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "应用启动参数必须二选一");
    }
    let application;
    if (input.bundleId) {
      if (!BUNDLE_ID.test(input.bundleId))
        throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "Bundle ID 无效");
      // Companion holds a short-lived grant and must recheck it after the
      // asynchronous walk, just before dispatch. Always check uniqueness anew.
      const rows = beforeOpen
        ? await this.#scanApplications(null, input.bundleId, signal)
        : this.#catalog();
      const matches = rows.filter((item) => item.bundleId === input.bundleId);
      if (matches.length === 0) throw hostError("SYSTEM_APPLICATION_NOT_FOUND", "找不到目标应用");
      if (matches.length > 1)
        throw hostError("SYSTEM_APPLICATION_AMBIGUOUS", "Bundle ID 对应多个应用");
      [application] = matches;
      // Recheck the actual bundle path, links and the exact file read off
      // thread. A replacement must be resolved anew, never opened on trust.
      if (beforeOpen && this.#applicationInfo(application.path).revision !== application.revision) {
        throw hostError("SYSTEM_APPLICATION_INVALID", "应用身份已改变");
      }
    } else {
      if (!safeText(input.applicationPath, 4096) || !path.isAbsolute(input.applicationPath)) {
        throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "应用路径无效");
      }
      application = this.#application(path.resolve(input.applicationPath));
    }
    signal?.throwIfAborted();
    beforeOpen?.();
    normalizeResult(await this.host.openPath(application.path));
    return Object.freeze({
      application: Object.freeze({
        name: application.name,
        bundleId: application.bundleId,
        path: application.path,
      }),
      launched: true,
    });
  }

  async openUrl(input) {
    this.#assertPlatform();
    if (!input || !safeText(input.url, 4096)) {
      throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "URL 参数无效");
    }
    let parsed;
    try {
      parsed = new URL(input.url);
    } catch {
      throw hostError("SYSTEM_URL_FORBIDDEN", "URL 无效");
    }
    if (!this.allowedUrlProtocols.has(parsed.protocol) || parsed.username || parsed.password) {
      throw hostError("SYSTEM_URL_FORBIDDEN", "URL 协议或凭据不允许");
    }
    const normalized = parsed.href;
    normalizeResult(await this.host.openExternal(normalized));
    return Object.freeze({ url: normalized, opened: true });
  }

  async openFolder(input) {
    this.#assertPlatform();
    if (
      !input ||
      !safeText(input.path, 4096) ||
      (input.select !== null && input.select !== undefined && !safeText(input.select, 1024))
    ) {
      throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "Finder 参数无效");
    }
    const expanded =
      input.path === "~"
        ? this.homeDirectory
        : input.path.startsWith("~/")
          ? path.join(this.homeDirectory, input.path.slice(2))
          : input.path;
    if (!path.isAbsolute(expanded))
      throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "Finder 路径必须是绝对路径");
    const folder = this.#validatePath(path.resolve(expanded), this.folderRoots, "directory");
    let selected = null;
    if (input.select !== null && input.select !== undefined) {
      if (
        path.basename(input.select) !== input.select ||
        input.select === "." ||
        input.select === ".."
      ) {
        throw hostError("SYSTEM_HOST_INVALID_ARGUMENTS", "Finder select 必须是目录内单个名称");
      }
      selected = this.#validatePath(path.join(folder, input.select), [folder], "selection");
    }
    normalizeResult(await this.host.openPath(folder));
    if (selected !== null) normalizeResult(await this.host.showItemInFolder(selected));
    return Object.freeze({ path: folder, selected, opened: true });
  }
}

module.exports = { SystemHostController };
