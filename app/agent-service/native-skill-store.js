"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { TextDecoder } = require("node:util");
const { hasSecret } = require("./memory-engine");
const { extractSkillZip } = require("./native-skill-archive");
const { isSkillPackagingArtifact, portableSkillManifest } = require("./skill-package-format");
const {
  atomicWritePrivateFile,
  readPrivateFile,
  recoverInterruptedPrivateFile,
} = require("./private-file");
const { ensurePrivateDirectoryTree, lstatIfExists, serviceError } = require("./security");

const SKILL_REGISTRY_SCHEMA_VERSION = 2;
const SKILL_PROFILE_SCHEMA_VERSION = 1;
const SHARED_BUILTIN_ID = "shoggoth-skill-authoring";
const MAX_PACKAGE_FILES = 256;
const MAX_PACKAGE_BYTES = 16 * 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_DEPTH = 8;
const MAX_REGISTRY_BYTES = 4 * 1024 * 1024;
const MAX_INSTALL_BATCH = 64;
const MAX_SKILL_INSTRUCTION_BYTES = 256 * 1024;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const VERSION_PATTERN =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/u;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const COMPATIBILITY = new Set(["shoggoth", "codex", "openclaw", "hermes"]);
const MANIFEST_FIELDS = Object.freeze([
  "schemaVersion",
  "id",
  "name",
  "version",
  "description",
  "entry",
  "requiredTools",
  "requiredRuntimeCapabilities",
  "sourceCompatibility",
]);
const TEXT_EXTENSIONS = new Set([
  ".md",
  ".json",
  ".txt",
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".tsx",
  ".py",
  ".sh",
  ".bash",
  ".zsh",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".css",
  ".csv",
]);

function skillError(code, message) {
  return serviceError(code, message);
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
function own(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every((key) => typeof key === "string")
  );
}
function exact(value, fields) {
  return (
    own(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
function safeText(value, maxBytes, empty = false) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    (empty || value.length > 0) &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}
function uniqueStrings(value, predicate, maxItems = 128) {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && predicate(item)) &&
    new Set(value).size === value.length
  );
}
function validateManifest(value) {
  if (
    !exact(value, MANIFEST_FIELDS) ||
    value.schemaVersion !== 1 ||
    !ID_PATTERN.test(value.id) ||
    !NAME_PATTERN.test(value.name) ||
    !VERSION_PATTERN.test(value.version) ||
    !safeText(value.description, 4096) ||
    value.entry !== "SKILL.md" ||
    !uniqueStrings(value.requiredTools, (item) => ID_PATTERN.test(item)) ||
    !uniqueStrings(value.requiredRuntimeCapabilities, (item) => ID_PATTERN.test(item)) ||
    !uniqueStrings(value.sourceCompatibility, (item) => COMPATIBILITY.has(item), 4) ||
    !value.sourceCompatibility.includes("shoggoth")
  ) {
    throw skillError("SKILL_MANIFEST_INVALID", "Skill manifest 无效");
  }
  return Object.freeze(structuredClone(value));
}
function decodeText(bytes, label, required = false) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (!required) return null;
    throw skillError("SKILL_TEXT_INVALID", `${label} 不是有效 UTF-8`);
  }
}
function assertOwned(stat, target, enforceOwner) {
  if (enforceOwner && typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw skillError("UNSAFE_OWNER", `Skill 路径不属于当前用户: ${target}`);
  }
}
function assertSafeDirectory(stat, target, enforceOwner) {
  if (stat?.isSymbolicLink?.()) throw skillError("UNSAFE_SYMLINK", `Skill 拒绝 symlink: ${target}`);
  if (!stat?.isDirectory?.()) throw skillError("UNSAFE_PATH", `Skill 路径不是目录: ${target}`);
  assertOwned(stat, target, enforceOwner);
}
function assertSafeFile(stat, target, enforceOwner) {
  if (stat?.isSymbolicLink?.()) throw skillError("UNSAFE_SYMLINK", `Skill 拒绝 symlink: ${target}`);
  if (!stat?.isFile?.()) throw skillError("UNSAFE_PATH", `Skill 路径不是普通文件: ${target}`);
  assertOwned(stat, target, enforceOwner);
  if (stat.nlink !== 1) throw skillError("UNSAFE_HARDLINK", `Skill 拒绝 hardlink: ${target}`);
  if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_FILE_BYTES) {
    throw skillError("SKILL_PACKAGE_TOO_LARGE", "Skill 单文件超过容量上限");
  }
}
function validateRelativePath(relativePath) {
  if (!safeText(relativePath, 1024) || path.isAbsolute(relativePath)) {
    throw skillError("SKILL_PATH_INVALID", "Skill 包路径无效");
  }
  const parts = relativePath.split(path.sep);
  if (
    parts.some((part) => part === "" || part === "." || part === "..") ||
    parts.length > MAX_PACKAGE_DEPTH ||
    relativePath.includes("\\") ||
    /^[A-Za-z]:/u.test(relativePath)
  ) {
    throw skillError("SKILL_PATH_INVALID", "Skill 包路径越界或嵌套过深");
  }
  return parts;
}
function scanPackage(sourcePath, options = {}) {
  const root = path.resolve(sourcePath);
  let rootStat;
  try {
    rootStat = fs.lstatSync(root);
  } catch {
    throw skillError("SKILL_PACKAGE_NOT_FOUND", "Skill 包目录不存在");
  }
  assertSafeDirectory(rootStat, root, options.enforceOwner !== false);
  // Existing versioned Shoggoth packages retain their exact file/hash contract.
  const hasManifest = lstatIfExists(path.join(root, "skill.json")) !== null;
  const entries = [];
  let totalBytes = 0;
  const walk = (directory, relativeDirectory = "") => {
    const names = fs.readdirSync(directory).sort((left, right) => left.localeCompare(right));
    for (const name of names) {
      if (!safeText(name, 255) || name === "." || name === "..") {
        throw skillError("SKILL_PATH_INVALID", "Skill 包含无效文件名");
      }
      const relativePath = relativeDirectory ? path.join(relativeDirectory, name) : name;
      const parts = validateRelativePath(relativePath);
      const target = path.join(directory, name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink())
        throw skillError("UNSAFE_SYMLINK", `Skill 拒绝 symlink: ${target}`);
      if (!hasManifest && isSkillPackagingArtifact(parts)) continue;
      if (stat.isDirectory()) {
        assertSafeDirectory(stat, target, options.enforceOwner !== false);
        walk(target, relativePath);
        continue;
      }
      assertSafeFile(stat, target, options.enforceOwner !== false);
      entries.push({
        path: relativePath.split(path.sep).join("/"),
        sourcePath: target,
        size: stat.size,
      });
      totalBytes += stat.size;
      if (entries.length > MAX_PACKAGE_FILES || totalBytes > MAX_PACKAGE_BYTES) {
        throw skillError("SKILL_PACKAGE_TOO_LARGE", "Skill 包超过容量上限");
      }
    }
  };
  walk(root);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  if (!byPath.has("SKILL.md")) {
    throw skillError("SKILL_MANIFEST_INVALID", "Skill 包缺少根级 SKILL.md");
  }
  for (const entry of entries) {
    const bytes = fs.readFileSync(entry.sourcePath);
    if (bytes.length !== entry.size) throw skillError("UNSAFE_PATH", "Skill 文件读取期间发生变化");
    entry.sha256 = sha256(bytes);
    const extension = path.extname(entry.path).toLowerCase();
    const requiredText = entry.path === "skill.json" || entry.path === "SKILL.md";
    const text = decodeText(bytes, entry.path, requiredText || TEXT_EXTENSIONS.has(extension));
    if (text !== null && hasSecret(text)) {
      throw skillError("SKILL_SECRET_REJECTED", `Skill 文件包含敏感信息: ${entry.path}`);
    }
    if (entry.path === "skill.json") entry.text = text;
    if (entry.path === "SKILL.md") {
      if (bytes.length > MAX_SKILL_INSTRUCTION_BYTES || !text.trim()) {
        throw skillError("SKILL_INSTRUCTIONS_INVALID", "SKILL.md 无效或超过容量");
      }
      entry.text = text;
    }
  }
  const files = entries.map(({ path: relativePath, size, sha256: fileHash }) => ({
    path: relativePath,
    size,
    sha256: fileHash,
  }));
  let parsed;
  if (hasManifest) {
    try {
      parsed = JSON.parse(byPath.get("skill.json").text);
    } catch {
      throw skillError("SKILL_MANIFEST_INVALID", "Skill manifest 不是有效 JSON");
    }
  } else {
    parsed = portableSkillManifest(byPath.get("SKILL.md").text, sha256(stable(files)));
  }
  const manifest = validateManifest(parsed);
  const contentHash = sha256(stable({ manifest, files }));
  return Object.freeze({ root, manifest, files: Object.freeze(files), contentHash });
}
function fsyncDirectory(target) {
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function createPrivateFile(target, bytes) {
  const fd = fs.openSync(
    target,
    fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_WRONLY |
      (fs.constants.O_NOFOLLOW || 0),
    0o600,
  );
  try {
    fs.writeFileSync(fd, bytes);
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function readStableOwnedFile(target) {
  const before = fs.lstatSync(target);
  assertSafeFile(before, target, true);
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.nlink !== 1
    ) {
      throw skillError("SKILL_PACKAGE_CHANGED", "Skill 文件 identity 发生变化");
    }
    const bytes = fs.readFileSync(fd);
    const after = fs.lstatSync(target);
    if (
      !after.isFile() ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      bytes.length !== before.size
    ) {
      throw skillError("SKILL_PACKAGE_CHANGED", "Skill 文件读取期间发生变化");
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}
function materializePackage(scan, stagingRoot) {
  fs.mkdirSync(stagingRoot, { mode: 0o700 });
  for (const file of scan.files) {
    const source = path.join(scan.root, ...file.path.split("/"));
    const target = path.join(stagingRoot, ...file.path.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(target), 0o700);
    const bytes = fs.readFileSync(source);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256) {
      throw skillError("SKILL_PACKAGE_CHANGED", "Skill 包在安装期间发生变化");
    }
    createPrivateFile(target, bytes);
  }
  const directories = new Set([stagingRoot]);
  for (const file of scan.files) {
    let cursor = path.dirname(path.join(stagingRoot, ...file.path.split("/")));
    while (cursor.startsWith(stagingRoot)) {
      directories.add(cursor);
      if (cursor === stagingRoot) break;
      cursor = path.dirname(cursor);
    }
  }
  [...directories].sort((left, right) => right.length - left.length).forEach(fsyncDirectory);
}
function safeRemoveTree(target) {
  const stat = lstatIfExists(target);
  if (!stat) return;
  if (stat.isSymbolicLink()) throw skillError("UNSAFE_SYMLINK", `拒绝删除 symlink: ${target}`);
  if (stat.isFile()) {
    if (stat.nlink !== 1) throw skillError("UNSAFE_HARDLINK", `拒绝删除 hardlink: ${target}`);
    fs.unlinkSync(target);
    return;
  }
  if (!stat.isDirectory()) throw skillError("UNSAFE_PATH", `拒绝删除特殊文件: ${target}`);
  for (const name of fs.readdirSync(target)) safeRemoveTree(path.join(target, name));
  fs.rmdirSync(target);
}
function prepareInstallSource(sourcePath, stagingDirectory) {
  const source = path.resolve(String(sourcePath || ""));
  let stat;
  try {
    stat = fs.lstatSync(source);
  } catch {
    throw skillError("SKILL_PACKAGE_NOT_FOUND", "Skill 包不存在");
  }
  if (stat.isSymbolicLink()) throw skillError("UNSAFE_SYMLINK", "Skill 安装源不能是 symlink");
  assertOwned(stat, source, true);
  if (stat.isDirectory()) return { scan: scanPackage(source), extracted: null };
  const markdown = path.basename(source) === "SKILL.md";
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (!markdown && path.extname(source).toLowerCase() !== ".zip")
  ) {
    throw skillError("SKILL_INSTALL_INVALID", "Skill 安装源必须是目录、ZIP 或 SKILL.md");
  }
  const extracted = path.join(stagingDirectory, `archive-${crypto.randomBytes(8).toString("hex")}`);
  try {
    if (markdown) {
      assertSafeFile(stat, source, true);
      fs.mkdirSync(extracted, { mode: 0o700 });
      createPrivateFile(path.join(extracted, "SKILL.md"), readStableOwnedFile(source));
    } else {
      extractSkillZip(source, extracted);
    }
    return { scan: scanPackage(extracted), extracted };
  } catch (error) {
    if (lstatIfExists(extracted)) safeRemoveTree(extracted);
    throw error;
  }
}
function publicPackage(record, enabled = false, eligibility = null) {
  return Object.freeze({
    id: record.id,
    name: record.name,
    version: record.version,
    description: record.description,
    source: record.source,
    contentHash: record.contentHash,
    requiredTools: [...record.requiredTools],
    requiredRuntimeCapabilities: [...record.requiredRuntimeCapabilities],
    sourceCompatibility: [...record.sourceCompatibility],
    globalEnabled: record.globalEnabled === true,
    ...(record.globalSettingRevision === undefined
      ? {}
      : { globalSettingRevision: record.globalSettingRevision }),
    enabled,
    eligible: eligibility ? eligibility.eligible : true,
    ineligibleReason: eligibility?.reason || null,
  });
}

class NativeSkillStore {
  constructor(options = {}) {
    if (
      !options.paths?.skillsDir ||
      !options.paths?.skillPackagesDir ||
      !options.paths?.skillRegistryPath ||
      !options.paths?.agentsDir ||
      !options.paths?.trustedRoot
    ) {
      throw new TypeError("NativeSkillStore 需要 Service skill paths");
    }
    if (options.profileExists !== undefined && typeof options.profileExists !== "function") {
      throw new TypeError("NativeSkillStore profileExists 必须是函数");
    }
    this.paths = options.paths;
    this.builtinSettingsPath = path.join(this.paths.skillsDir, "builtin-authoring.json");
    this.builtinRoot = options.builtinRoot ? path.resolve(options.builtinRoot) : null;
    this.profileExists = options.profileExists || (() => true);
    this.now = options.now || Date.now;
    this.opened = false;
    this.commitUncertain = false;
    this.registry = null;
    this.builtins = [];
    this.profileManifests = new Map();
  }
  get revision() {
    this._assertOpen();
    return this.registry.revision;
  }
  get registryRevision() {
    this._assertOpen();
    return sha256(
      stable({
        registryRevision: this.registry.revision,
        packages: this._allPackages().map((item) => ({
          id: item.id,
          version: item.version,
          source: item.source,
          contentHash: item.contentHash,
          globalEnabled: item.globalEnabled === true,
          ...(item.globalSettingRevision === undefined
            ? {}
            : { globalSettingRevision: item.globalSettingRevision }),
        })),
      }),
    );
  }
  _assertOpen() {
    if (!this.opened) throw skillError("SKILL_STORE_CLOSED", "Skill Store 未打开");
    if (this.commitUncertain) {
      throw skillError(
        "SKILL_REGISTRY_COMMIT_UNCERTAIN",
        "Skill Registry 上次提交状态不确定，须重新打开并校验",
      );
    }
  }
  _profilePath(profileId) {
    if (!ID_PATTERN.test(profileId))
      throw skillError("SKILL_PROFILE_INVALID", "Skill Profile id 无效");
    return path.join(this.paths.agentsDir, profileId, "skills", "manifest.json");
  }
  _usagePath(profileId) {
    return path.join(path.dirname(this._profilePath(profileId)), "usage.json");
  }
  _recordFromScan(scan, source, globalEnabled = false) {
    return Object.freeze({
      id: scan.manifest.id,
      name: scan.manifest.name,
      version: scan.manifest.version,
      description: scan.manifest.description,
      entry: scan.manifest.entry,
      requiredTools: [...scan.manifest.requiredTools],
      requiredRuntimeCapabilities: [...scan.manifest.requiredRuntimeCapabilities],
      sourceCompatibility: [...scan.manifest.sourceCompatibility],
      source,
      contentHash: scan.contentHash,
      files: scan.files.map((file) => ({ ...file })),
      globalEnabled: source === "user" && globalEnabled === true,
    });
  }
  _scanBuiltins() {
    if (!this.builtinRoot || !lstatIfExists(this.builtinRoot)) return [];
    const rootStat = fs.lstatSync(this.builtinRoot);
    assertSafeDirectory(rootStat, this.builtinRoot, false);
    return fs
      .readdirSync(this.builtinRoot)
      .sort((left, right) => left.localeCompare(right))
      .map((name) => {
        if (!NAME_PATTERN.test(name))
          throw skillError("SKILL_BUILTIN_INVALID", "内置 Skill 目录名无效");
        const scan = scanPackage(path.join(this.builtinRoot, name), { enforceOwner: false });
        if (scan.manifest.name !== name)
          throw skillError("SKILL_BUILTIN_INVALID", "内置 Skill 名称与目录不一致");
        const record = this._recordFromScan(scan, "builtin");
        if (record.id !== SHARED_BUILTIN_ID) return record;
        const { enabled, revision } = this._loadBuiltinSettings();
        return Object.freeze({
          ...record,
          globalEnabled: enabled,
          globalSettingRevision: revision,
        });
      });
  }
  _loadBuiltinSettings() {
    const recovery = recoverInterruptedPrivateFile(this.builtinSettingsPath, {
      trustedRoot: this.paths.trustedRoot,
    });
    if (recovery === "uncertain") {
      throw skillError("SKILL_REGISTRY_COMMIT_UNCERTAIN", "内置 Skill 开关上次提交状态不确定");
    }
    if (!lstatIfExists(this.builtinSettingsPath)) return { enabled: true, revision: 1 };
    let value;
    try {
      value = JSON.parse(
        readPrivateFile(this.builtinSettingsPath, { maxBytes: 1024 }).toString("utf8"),
      );
    } catch {
      throw skillError("SKILL_REGISTRY_CORRUPT", "内置 Skill 开关无法读取");
    }
    if (
      !exact(value, ["schemaVersion", "revision", "enabled"]) ||
      value.schemaVersion !== 1 ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 1 ||
      typeof value.enabled !== "boolean"
    ) {
      throw skillError("SKILL_REGISTRY_CORRUPT", "内置 Skill 开关无效");
    }
    return value;
  }
  _validateRegistry(value) {
    if (
      !exact(value, ["schemaVersion", "revision", "updatedAt", "packages"]) ||
      value.schemaVersion !== SKILL_REGISTRY_SCHEMA_VERSION ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 1 ||
      !Number.isSafeInteger(value.updatedAt) ||
      value.updatedAt < 0 ||
      !Array.isArray(value.packages)
    ) {
      throw skillError("SKILL_REGISTRY_CORRUPT", "Skill Registry 无效");
    }
    const packages = value.packages.map((record) => {
      if (
        !own(record) ||
        record.source !== "user" ||
        !ID_PATTERN.test(record.id) ||
        !NAME_PATTERN.test(record.name) ||
        !VERSION_PATTERN.test(record.version) ||
        !safeText(record.description, 4096) ||
        record.entry !== "SKILL.md" ||
        !HASH_PATTERN.test(record.contentHash) ||
        !Array.isArray(record.files) ||
        !uniqueStrings(record.requiredTools, (item) => ID_PATTERN.test(item)) ||
        !uniqueStrings(record.requiredRuntimeCapabilities, (item) => ID_PATTERN.test(item)) ||
        !uniqueStrings(record.sourceCompatibility, (item) => COMPATIBILITY.has(item), 4) ||
        typeof record.globalEnabled !== "boolean"
      ) {
        throw skillError("SKILL_REGISTRY_CORRUPT", "Skill Registry package 无效");
      }
      const packageRoot = path.join(this.paths.skillPackagesDir, record.id, record.version);
      const scan = scanPackage(packageRoot);
      const actual = this._recordFromScan(scan, "user", record.globalEnabled);
      if (stable(actual) !== stable(record)) {
        throw skillError("SKILL_REGISTRY_CORRUPT", "Skill Registry package hash 不一致");
      }
      return actual;
    });
    const keys = packages.map((item) => `${item.id}\0${item.version}`);
    if (new Set(keys).size !== keys.length)
      throw skillError("SKILL_REGISTRY_CORRUPT", "Skill Registry 包重复");
    const globalIds = packages.filter((item) => item.globalEnabled).map((item) => item.id);
    if (new Set(globalIds).size !== globalIds.length) {
      throw skillError("SKILL_REGISTRY_CORRUPT", "同一 Skill 存在多个全局版本");
    }
    return { ...value, packages };
  }
  _cleanupOrphanPackages() {
    const referenced = new Set(this.registry.packages.map((item) => `${item.id}\0${item.version}`));
    for (const id of fs.readdirSync(this.paths.skillPackagesDir)) {
      const idRoot = path.join(this.paths.skillPackagesDir, id);
      const idStat = fs.lstatSync(idRoot);
      assertSafeDirectory(idStat, idRoot, true);
      for (const version of fs.readdirSync(idRoot)) {
        if (!referenced.has(`${id}\0${version}`)) safeRemoveTree(path.join(idRoot, version));
      }
      if (fs.readdirSync(idRoot).length === 0) fs.rmdirSync(idRoot);
    }
    for (const name of fs.readdirSync(this.paths.skillStagingDir)) {
      safeRemoveTree(path.join(this.paths.skillStagingDir, name));
    }
  }
  _loadProfile(profileId) {
    if (!this.profileExists(profileId))
      throw skillError("SKILL_PROFILE_NOT_FOUND", "Shoggoth Agent Profile 不存在");
    const target = this._profilePath(profileId);
    ensurePrivateDirectoryTree(path.dirname(target), this.paths.trustedRoot);
    if (!lstatIfExists(target)) {
      const created = {
        schemaVersion: SKILL_PROFILE_SCHEMA_VERSION,
        revision: 1,
        updatedAt: this.now(),
        selections: [],
      };
      atomicWritePrivateFile(target, `${JSON.stringify(created)}\n`, {
        trustedRoot: this.paths.trustedRoot,
      });
    }
    let value;
    try {
      value = JSON.parse(
        readPrivateFile(target, { maxBytes: MAX_REGISTRY_BYTES }).toString("utf8"),
      );
    } catch {
      throw skillError("SKILL_PROFILE_CORRUPT", "Skill Profile manifest 无法读取");
    }
    if (
      !exact(value, ["schemaVersion", "revision", "updatedAt", "selections"]) ||
      value.schemaVersion !== SKILL_PROFILE_SCHEMA_VERSION ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 1 ||
      !Number.isSafeInteger(value.updatedAt) ||
      value.updatedAt < 0 ||
      !Array.isArray(value.selections) ||
      value.selections.some(
        (selection) =>
          !exact(selection, ["skillId", "source", "version", "enabled"]) ||
          !ID_PATTERN.test(selection.skillId) ||
          !["builtin", "user"].includes(selection.source) ||
          !VERSION_PATTERN.test(selection.version) ||
          typeof selection.enabled !== "boolean",
      )
    ) {
      throw skillError("SKILL_PROFILE_CORRUPT", "Skill Profile manifest 无效");
    }
    const keys = value.selections.map((item) => item.skillId);
    if (new Set(keys).size !== keys.length)
      throw skillError("SKILL_PROFILE_CORRUPT", "Skill Profile 选择重复");
    for (const selection of value.selections) {
      // Preserve old per-Agent selections on disk for rollback, but the shared setting owns this Skill now.
      if (selection.source === "builtin" && this._sharedBuiltin(selection.skillId)) continue;
      if (!this._findPackage(selection.skillId, selection.source, selection.version)) {
        throw skillError("SKILL_PROFILE_CORRUPT", "Skill Profile 引用了不存在的包");
      }
    }
    this.profileManifests.set(profileId, structuredClone(value));
    return structuredClone(value);
  }
  open(profileIds = []) {
    ensurePrivateDirectoryTree(this.paths.skillsDir, this.paths.trustedRoot);
    ensurePrivateDirectoryTree(this.paths.skillPackagesDir, this.paths.trustedRoot);
    ensurePrivateDirectoryTree(this.paths.skillStagingDir, this.paths.trustedRoot);
    ensurePrivateDirectoryTree(this.paths.agentsDir, this.paths.trustedRoot);
    this.builtins = this._scanBuiltins();
    const recovery = recoverInterruptedPrivateFile(this.paths.skillRegistryPath, {
      trustedRoot: this.paths.trustedRoot,
    });
    if (recovery === "uncertain") {
      throw skillError("SKILL_REGISTRY_COMMIT_UNCERTAIN", "Skill Registry 上次提交状态不确定");
    }
    if (!lstatIfExists(this.paths.skillRegistryPath)) {
      const created = {
        schemaVersion: SKILL_REGISTRY_SCHEMA_VERSION,
        revision: 1,
        updatedAt: this.now(),
        packages: [],
      };
      atomicWritePrivateFile(this.paths.skillRegistryPath, `${JSON.stringify(created)}\n`, {
        trustedRoot: this.paths.trustedRoot,
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(
        readPrivateFile(this.paths.skillRegistryPath, {
          maxBytes: MAX_REGISTRY_BYTES,
        }).toString("utf8"),
      );
    } catch {
      throw skillError("SKILL_REGISTRY_CORRUPT", "Skill Registry 无法读取");
    }
    this.registry = this._validateRegistry(parsed);
    this._cleanupOrphanPackages();
    this.commitUncertain = false;
    this.opened = true;
    try {
      for (const profileId of profileIds) this._loadProfile(profileId);
    } catch (error) {
      this.close();
      throw error;
    }
    return this;
  }
  close() {
    this.opened = false;
    this.commitUncertain = false;
    this.registry = null;
    this.builtins = [];
    this.profileManifests.clear();
  }
  ensureProfile(profileId) {
    this._assertOpen();
    return this.profileManifests.get(profileId) || this._loadProfile(profileId);
  }
  _allPackages() {
    return [...this.builtins, ...this.registry.packages].sort(
      (left, right) =>
        left.name.localeCompare(right.name) ||
        left.version.localeCompare(right.version) ||
        left.source.localeCompare(right.source),
    );
  }
  _findPackage(id, source, version) {
    return (
      [...this.builtins, ...(this.registry?.packages || [])].find(
        (item) => item.id === id && item.source === source && item.version === version,
      ) || null
    );
  }
  _sharedBuiltin(id) {
    return this.builtins.find(
      (record) => record.id === id && record.globalSettingRevision !== undefined,
    );
  }
  _packageRoot(record) {
    if (record.source === "builtin") return path.join(this.builtinRoot, record.name);
    return path.join(this.paths.skillPackagesDir, record.id, record.version);
  }
  _commitRegistry(packages) {
    const next = {
      schemaVersion: SKILL_REGISTRY_SCHEMA_VERSION,
      revision: this.registry.revision + 1,
      updatedAt: this.now(),
      packages: packages.map((item) => structuredClone(item)),
    };
    // A failed package validation must leave both the durable revision and the
    // in-memory revision unchanged. In particular, an older package may have
    // been altered since open() even when this commit only adds a new package.
    const serialized = `${JSON.stringify(next)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > MAX_REGISTRY_BYTES) {
      throw skillError("SKILL_REGISTRY_TOO_LARGE", "Skill Registry 超过容量上限");
    }
    const validated = this._validateRegistry(next);
    try {
      atomicWritePrivateFile(this.paths.skillRegistryPath, serialized, {
        trustedRoot: this.paths.trustedRoot,
      });
    } catch (error) {
      if (error?.committed) this.registry = validated;
      if (error?.committedUncertain) this.commitUncertain = true;
      throw error;
    }
    this.registry = validated;
    return this.registry.revision;
  }
  installFromDirectory(input) {
    this._assertOpen();
    if (
      !input ||
      !safeText(input.operationId, 128) ||
      !ID_PATTERN.test(input.operationId) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== this.registry.revision
    ) {
      if (input?.expectedRevision !== this.registry.revision) {
        throw skillError("SKILL_REGISTRY_REVISION_CONFLICT", "Skill Registry revision 已变化");
      }
      throw skillError("SKILL_INSTALL_INVALID", "Skill 安装参数无效");
    }
    const prepared = prepareInstallSource(input.sourcePath, this.paths.skillStagingDir);
    try {
      const { scan } = prepared;
      const globalEnabled = input.globalEnabled === true;
      const record = this._recordFromScan(scan, "user", globalEnabled);
      const existing = this.registry.packages.find(
        (item) => item.id === record.id && item.version === record.version,
      );
      if (existing) {
        if (existing.contentHash !== record.contentHash) {
          throw skillError("SKILL_VERSION_CONFLICT", "同一 Skill 版本内容冲突");
        }
        if (
          globalEnabled &&
          (!existing.globalEnabled ||
            this.registry.packages.some(
              (item) =>
                item.id === existing.id && item.version !== existing.version && item.globalEnabled,
            ))
        ) {
          const promoted = Object.freeze({ ...existing, globalEnabled: true });
          const revision = this._commitRegistry(
            this.registry.packages.map((item) =>
              item.id === promoted.id && item.version === promoted.version
                ? promoted
                : item.id === promoted.id && item.globalEnabled
                  ? Object.freeze({ ...item, globalEnabled: false })
                  : item,
            ),
          );
          return { revision, package: publicPackage(promoted) };
        }
        return { revision: this.registry.revision, package: publicPackage(existing) };
      }
      const idRoot = path.join(this.paths.skillPackagesDir, record.id);
      ensurePrivateDirectoryTree(idRoot, this.paths.trustedRoot);
      const destination = path.join(idRoot, record.version);
      const staging = path.join(
        this.paths.skillStagingDir,
        `${record.id}-${record.version}-${crypto.randomBytes(8).toString("hex")}`,
      );
      if (lstatIfExists(destination)) {
        const recovered = this._recordFromScan(scanPackage(destination), "user", globalEnabled);
        if (recovered.contentHash !== record.contentHash) {
          throw skillError("SKILL_VERSION_CONFLICT", "Skill 目标版本目录已存在且内容不同");
        }
      } else {
        try {
          materializePackage(scan, staging);
          fs.renameSync(staging, destination);
          fsyncDirectory(idRoot);
        } finally {
          if (lstatIfExists(staging)) safeRemoveTree(staging);
        }
      }
      const existingPackages = globalEnabled
        ? this.registry.packages.map((item) =>
            item.id === record.id && item.globalEnabled
              ? Object.freeze({ ...item, globalEnabled: false })
              : item,
          )
        : this.registry.packages;
      const revision = this._commitRegistry(
        [...existingPackages, record].sort(
          (left, right) =>
            left.id.localeCompare(right.id) || left.version.localeCompare(right.version),
        ),
      );
      return { revision, package: publicPackage(record) };
    } finally {
      if (prepared.extracted && lstatIfExists(prepared.extracted))
        safeRemoveTree(prepared.extracted);
    }
  }
  // A caller that intentionally installs many independent Skills can amortize
  // the full-package integrity scan and durable Registry rewrite. This is an
  // explicit transaction: existing single-item revision/CAS semantics do not
  // change, and no more than MAX_INSTALL_BATCH sources are processed at once.
  installBatchFromDirectories(input) {
    this._assertOpen();
    if (
      !input ||
      !safeText(input.operationId, 128) ||
      !ID_PATTERN.test(input.operationId) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision !== this.registry.revision
    ) {
      if (input?.expectedRevision !== this.registry.revision) {
        throw skillError("SKILL_REGISTRY_REVISION_CONFLICT", "Skill Registry revision 已变化");
      }
      throw skillError("SKILL_INSTALL_INVALID", "批量 Skill 安装参数无效");
    }
    if (
      !Array.isArray(input.items) ||
      input.items.length < 1 ||
      input.items.length > MAX_INSTALL_BATCH ||
      input.items.some(
        (item) =>
          !own(item) ||
          !safeText(item.sourcePath, 4096) ||
          Object.keys(item).some((key) => !["sourcePath", "globalEnabled"].includes(key)) ||
          (item.globalEnabled !== undefined && typeof item.globalEnabled !== "boolean"),
      )
    ) {
      throw skillError("SKILL_INSTALL_INVALID", "批量 Skill 安装数量或条目无效");
    }
    const sources = input.items.map((item) => path.resolve(item.sourcePath));
    if (new Set(sources).size !== sources.length) {
      throw skillError("SKILL_BATCH_DUPLICATE", "批量 Skill 安装包含重复来源");
    }
    const keyOf = (record) => `${record.id}\0${record.version}`;
    const nextByKey = new Map(this.registry.packages.map((record) => [keyOf(record), record]));
    const seen = new Set();
    const requestedGlobal = new Map();
    const requested = [];
    const createdTargets = [];
    let changed = false;
    try {
      for (const item of input.items) {
        const prepared = prepareInstallSource(item.sourcePath, this.paths.skillStagingDir);
        try {
          const { scan } = prepared;
          const globalEnabled = item.globalEnabled === true;
          const record = this._recordFromScan(scan, "user", globalEnabled);
          const key = keyOf(record);
          if (seen.has(key)) {
            throw skillError("SKILL_BATCH_DUPLICATE", "批量 Skill 安装包含重复版本");
          }
          seen.add(key);
          if (globalEnabled) {
            const priorVersion = requestedGlobal.get(record.id);
            if (priorVersion && priorVersion !== record.version) {
              throw skillError(
                "SKILL_BATCH_GLOBAL_CONFLICT",
                "同一 Skill 不能同时全局启用多个版本",
              );
            }
            requestedGlobal.set(record.id, record.version);
          }
          const existing = nextByKey.get(key);
          if (existing && existing.contentHash !== record.contentHash) {
            throw skillError("SKILL_VERSION_CONFLICT", "同一 Skill 版本内容冲突");
          }
          if (!existing) {
            const idRoot = path.join(this.paths.skillPackagesDir, record.id);
            ensurePrivateDirectoryTree(idRoot, this.paths.trustedRoot);
            const destination = path.join(idRoot, record.version);
            const staging = path.join(
              this.paths.skillStagingDir,
              `${record.id}-${record.version}-${crypto.randomBytes(8).toString("hex")}`,
            );
            if (lstatIfExists(destination)) {
              const recovered = this._recordFromScan(
                scanPackage(destination),
                "user",
                globalEnabled,
              );
              if (recovered.contentHash !== record.contentHash) {
                throw skillError("SKILL_VERSION_CONFLICT", "Skill 目标版本目录已存在且内容不同");
              }
            } else {
              try {
                materializePackage(scan, staging);
                const staged = fs.lstatSync(staging);
                fs.renameSync(staging, destination);
                createdTargets.push({ destination, idRoot, dev: staged.dev, ino: staged.ino });
                fsyncDirectory(idRoot);
              } finally {
                if (lstatIfExists(staging)) safeRemoveTree(staging);
              }
            }
            nextByKey.set(key, record);
            changed = true;
          }
          if (globalEnabled) {
            for (const [otherKey, other] of nextByKey) {
              if (
                other.id === record.id &&
                other.version !== record.version &&
                other.globalEnabled
              ) {
                nextByKey.set(otherKey, Object.freeze({ ...other, globalEnabled: false }));
                changed = true;
              }
            }
            const selected = nextByKey.get(key);
            if (!selected.globalEnabled) {
              nextByKey.set(key, Object.freeze({ ...selected, globalEnabled: true }));
              changed = true;
            }
          }
          requested.push(key);
        } finally {
          if (prepared.extracted && lstatIfExists(prepared.extracted))
            safeRemoveTree(prepared.extracted);
        }
      }
      const revision = changed
        ? this._commitRegistry(
            [...nextByKey.values()].sort(
              (left, right) =>
                left.id.localeCompare(right.id) || left.version.localeCompare(right.version),
            ),
          )
        : this.registry.revision;
      return { revision, packages: requested.map((key) => publicPackage(nextByKey.get(key))) };
    } catch (error) {
      // Atomic Registry writes may report a committed or uncertain result. Keep
      // their package directories intact so startup validation can reconcile
      // the durable Registry; only a definite pre-commit failure is rolled back.
      if (error?.committed || error?.committedUncertain) throw error;
      const rollbackErrors = [];
      for (const target of createdTargets.reverse()) {
        try {
          const stat = lstatIfExists(target.destination);
          if (!stat) continue;
          if (
            !stat.isDirectory() ||
            stat.isSymbolicLink() ||
            stat.dev !== target.dev ||
            stat.ino !== target.ino
          ) {
            throw skillError("SKILL_BATCH_ROLLBACK_UNSAFE", "批量 Skill 目标身份已变化，拒绝清理");
          }
          safeRemoveTree(target.destination);
          fsyncDirectory(target.idRoot);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        const combined = new AggregateError([error, ...rollbackErrors], "批量 Skill 安装回滚失败");
        combined.code = "SKILL_BATCH_ROLLBACK_FAILED";
        throw combined;
      }
      throw error;
    }
  }
  installGlobalFromDirectory(input) {
    this._assertOpen();
    if (
      !input ||
      !Array.isArray(input.profileIds) ||
      input.profileIds.some((profileId) => !ID_PATTERN.test(profileId))
    ) {
      throw skillError("SKILL_INSTALL_INVALID", "全局 Skill 安装参数无效");
    }
    const installed = this.installFromDirectory({
      operationId: input.operationId,
      sourcePath: input.sourcePath,
      expectedRevision: input.expectedRevision,
      globalEnabled: true,
    });
    const enabledProfiles = [];
    const failedProfiles = [];
    for (const profileId of [...new Set(input.profileIds)].sort()) {
      try {
        const profile = this.list(profileId);
        const selected = profile.items.find(
          (item) =>
            item.id === installed.package.id &&
            item.version === installed.package.version &&
            item.source === "user",
        );
        if (!selected?.enabled) throw skillError("SKILL_NOT_FOUND", "Skill 未进入 Profile catalog");
        enabledProfiles.push(profileId);
      } catch {
        failedProfiles.push(profileId);
      }
    }
    return {
      revision: this.registry.revision,
      package: publicPackage(
        this._findPackage(
          installed.package.id,
          installed.package.source,
          installed.package.version,
        ),
        true,
      ),
      enabledProfiles,
      failedProfiles,
      availableToFutureProfiles: true,
      complete: failedProfiles.length === 0,
    };
  }
  uninstall(input) {
    this._assertOpen();
    if (
      !input ||
      input.source !== "user" ||
      !ID_PATTERN.test(input.skillId) ||
      !VERSION_PATTERN.test(input.version)
    ) {
      throw skillError("SKILL_UNINSTALL_INVALID", "Skill 卸载参数无效");
    }
    if (input.expectedRevision !== this.registry.revision) {
      throw skillError("SKILL_REGISTRY_REVISION_CONFLICT", "Skill Registry revision 已变化");
    }
    const record = this._findPackage(input.skillId, "user", input.version);
    if (!record) throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
    for (const [profileId, manifest] of this.profileManifests) {
      if (
        manifest.selections.some(
          (selection) =>
            selection.skillId === input.skillId &&
            selection.source === "user" &&
            selection.version === input.version,
        )
      ) {
        throw skillError("SKILL_PACKAGE_IN_USE", `Skill 仍被 Profile 引用: ${profileId}`);
      }
    }
    const revision = this._commitRegistry(
      this.registry.packages.filter(
        (item) => !(item.id === input.skillId && item.version === input.version),
      ),
    );
    safeRemoveTree(this._packageRoot(record));
    const idRoot = path.dirname(this._packageRoot(record));
    if (lstatIfExists(idRoot) && fs.readdirSync(idRoot).length === 0) fs.rmdirSync(idRoot);
    return { revision, removed: publicPackage(record) };
  }
  _manifest(profileId) {
    return this.profileManifests.get(profileId) || this._loadProfile(profileId);
  }
  setProfileSkill(input) {
    this._assertOpen();
    if (input.source === "builtin" && this._sharedBuiltin(input.skillId)) {
      throw skillError("INVALID_PARAMS", "此内置 Skill 只能全局启停");
    }
    const manifest = this._manifest(input.profileId);
    if (manifest.revision !== input.expectedRevision) {
      throw skillError("SKILL_PROFILE_REVISION_CONFLICT", "Skill Profile revision 已变化");
    }
    const selectedPackage = this._findPackage(input.skillId, input.source, input.version);
    if (!selectedPackage || typeof input.enabled !== "boolean") {
      throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
    }
    // Enabling replaces this Skill's version lock. Disabling only releases the
    // requested package, never a different version currently selected by the Profile.
    const selections = manifest.selections.filter(
      (item) =>
        item.skillId !== input.skillId ||
        (!input.enabled && (item.source !== input.source || item.version !== input.version)),
    );
    if (input.enabled) {
      selections.push({
        skillId: input.skillId,
        source: input.source,
        version: input.version,
        enabled: true,
      });
    }
    selections.sort((left, right) => left.skillId.localeCompare(right.skillId));
    const next = {
      schemaVersion: SKILL_PROFILE_SCHEMA_VERSION,
      revision: manifest.revision + 1,
      updatedAt: this.now(),
      selections,
    };
    atomicWritePrivateFile(this._profilePath(input.profileId), `${JSON.stringify(next)}\n`, {
      trustedRoot: this.paths.trustedRoot,
    });
    this.profileManifests.set(input.profileId, next);
    return { revision: next.revision, skill: publicPackage(selectedPackage, input.enabled) };
  }
  setGlobalSkill(input) {
    this._assertOpen();
    if (
      !input ||
      !["builtin", "user"].includes(input.source) ||
      !ID_PATTERN.test(input.skillId) ||
      !VERSION_PATTERN.test(input.version) ||
      typeof input.enabled !== "boolean"
    ) {
      throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
    }
    if (input.source === "builtin") {
      const record = this._sharedBuiltin(input.skillId);
      if (!record || record.version !== input.version)
        throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
      return this._setBuiltinSettings(record, input);
    }
    if (input.expectedRevision !== this.registry.revision) {
      throw skillError("SKILL_REGISTRY_REVISION_CONFLICT", "Skill Registry revision 已变化");
    }
    const selected = this._findPackage(input.skillId, "user", input.version);
    if (!selected) throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
    const packages = this.registry.packages.map((item) =>
      item.id === input.skillId && (input.enabled || item.version === input.version)
        ? Object.freeze({ ...item, globalEnabled: input.enabled && item.version === input.version })
        : item,
    );
    const revision = this._commitRegistry(packages);
    return {
      revision,
      skill: publicPackage(this._findPackage(input.skillId, "user", input.version), input.enabled),
    };
  }
  _setBuiltinSettings(record, { expectedRevision, enabled }) {
    if (expectedRevision !== record.globalSettingRevision) {
      throw skillError("SKILL_REGISTRY_REVISION_CONFLICT", "内置 Skill 开关已变化");
    }
    if (enabled === record.globalEnabled) {
      return { revision: this.registry.revision, skill: publicPackage(record, enabled) };
    }
    const revision = record.globalSettingRevision + 1;
    if (!Number.isSafeInteger(revision))
      throw skillError("SKILL_REGISTRY_CORRUPT", "内置 Skill 开关版本无效");
    const next = Object.freeze({
      ...record,
      globalEnabled: enabled,
      globalSettingRevision: revision,
    });
    let committed = false;
    try {
      atomicWritePrivateFile(
        this.builtinSettingsPath,
        `${JSON.stringify({ schemaVersion: 1, revision, enabled })}\n`,
        {
          trustedRoot: this.paths.trustedRoot,
        },
      );
      committed = true;
    } catch (error) {
      if (error?.committedUncertain) this.commitUncertain = true;
      committed = error?.committed === true;
      throw error;
    } finally {
      if (committed) this.builtins = this.builtins.map((item) => (item === record ? next : item));
    }
    return { revision: this.registry.revision, skill: publicPackage(next, enabled) };
  }
  list(profileId) {
    this._assertOpen();
    const manifest = this._manifest(profileId);
    const selections = new Map(manifest.selections.map((item) => [item.skillId, item]));
    const globalIds = new Set(
      this.registry.packages.filter((item) => item.globalEnabled).map((item) => item.id),
    );
    return {
      registryRevision: this.registryRevision,
      registryVersion: this.registry.revision,
      profileRevision: manifest.revision,
      items: this._allPackages().map((record) => {
        const selected = selections.get(record.id);
        const enabled =
          record.globalEnabled === true ||
          (record.globalSettingRevision === undefined &&
            !globalIds.has(record.id) &&
            selected?.enabled === true &&
            selected.source === record.source &&
            selected.version === record.version);
        return publicPackage(record, enabled);
      }),
    };
  }
  // External host adapters never inherit a native Profile's legacy selection.
  // Only an explicitly installed and globally enabled user Skill is projected.
  listGlobalEnabled() {
    this._assertOpen();
    return this.registry.packages
      .filter((record) => record.globalEnabled)
      .map((record) =>
        Object.freeze({
          id: record.id,
          name: record.name,
          version: record.version,
          description: record.description,
          contentHash: record.contentHash,
          registryRevision: this.registry.revision,
          requiredTools: [...record.requiredTools],
          requiredRuntimeCapabilities: [...record.requiredRuntimeCapabilities],
        }),
      );
  }
  readGlobalEnabled({ skillId, version, contentHash, registryRevision } = {}) {
    this._assertOpen();
    if (
      !ID_PATTERN.test(skillId || "") ||
      !VERSION_PATTERN.test(version || "") ||
      !HASH_PATTERN.test(contentHash || "") ||
      registryRevision !== this.registry.revision
    ) {
      throw skillError("SKILL_REVISION_CHANGED", "全局 Skill 已变化");
    }
    const record = this.registry.packages.find(
      (item) =>
        item.globalEnabled &&
        item.id === skillId &&
        item.version === version &&
        item.contentHash === contentHash,
    );
    if (!record) throw skillError("SKILL_NOT_ENABLED", "全局 Skill 未启用");
    const root = this._packageRoot(record);
    const scanned = scanPackage(root);
    if (scanned.contentHash !== contentHash) {
      throw skillError("SKILL_PACKAGE_CHANGED", "全局 Skill 文件已变化");
    }
    const bytes = readStableOwnedFile(path.join(root, "SKILL.md"));
    const content = decodeText(bytes, "SKILL.md", true);
    if (
      sha256(bytes) !== record.files.find((file) => file.path === "SKILL.md")?.sha256 ||
      hasSecret(content)
    ) {
      throw skillError("SKILL_PACKAGE_CHANGED", "全局 Skill 内容校验失败");
    }
    return { name: record.name, contentHash, content };
  }
  readGlobalEnabledFile({ skillId, version, contentHash, registryRevision, relativePath } = {}) {
    this._assertOpen();
    if (
      !ID_PATTERN.test(skillId || "") ||
      !VERSION_PATTERN.test(version || "") ||
      !HASH_PATTERN.test(contentHash || "") ||
      registryRevision !== this.registry.revision
    ) {
      throw skillError("SKILL_REVISION_CHANGED", "全局 Skill 已变化");
    }
    const record = this.registry.packages.find(
      (item) =>
        item.globalEnabled &&
        item.id === skillId &&
        item.version === version &&
        item.contentHash === contentHash,
    );
    if (!record) throw skillError("SKILL_NOT_ENABLED", "全局 Skill 未启用");
    return this._readVerifiedFile(record, relativePath);
  }
  readEnabledFile({ profileId, name, contentHash, relativePath } = {}) {
    this._assertOpen();
    const record = this._selected(profileId).find((item) => item.name === name);
    if (!record) throw skillError("SKILL_NOT_ENABLED", "Skill 未为当前 Agent 启用");
    if (record.contentHash !== contentHash) {
      throw skillError("SKILL_REVISION_CHANGED", "Skill 内容版本已变化");
    }
    return this._readVerifiedFile(record, relativePath);
  }
  _readVerifiedFile(record, relativePath) {
    if (
      typeof relativePath !== "string" ||
      relativePath.includes("\\") ||
      ["SKILL.md", "skill.json"].includes(relativePath)
    ) {
      throw skillError("SKILL_PATH_INVALID", "Skill 附属文件路径无效");
    }
    const parts = validateRelativePath(relativePath);
    const expected = record.files.find((file) => file.path === relativePath);
    if (!expected || expected.size > MAX_SKILL_INSTRUCTION_BYTES) {
      throw skillError("SKILL_PATH_INVALID", "Skill 附属文件不存在或超过读取上限");
    }
    const root = this._packageRoot(record);
    if (scanPackage(root).contentHash !== record.contentHash) {
      throw skillError("SKILL_PACKAGE_CHANGED", "全局 Skill 文件已变化");
    }
    const bytes = readStableOwnedFile(path.join(root, ...parts));
    const content = decodeText(bytes, relativePath, true);
    if (sha256(bytes) !== expected.sha256 || hasSecret(content)) {
      throw skillError("SKILL_PACKAGE_CHANGED", "全局 Skill 附属文件校验失败");
    }
    return {
      name: record.name,
      version: record.version,
      source: record.source,
      contentHash: record.contentHash,
      relativePath,
      fileHash: expected.sha256,
      content,
    };
  }
  _eligibility(record, options) {
    const available = new Set(options.availableTools || []);
    const allowed = new Set(options.allowedTools || []);
    const capabilities = new Set(options.runtimeCapabilities || []);
    const missingTool = record.requiredTools.find((tool) => !available.has(tool));
    if (missingTool) return { eligible: false, reason: "tool_missing", dependency: missingTool };
    const forbidden = record.requiredTools.find((tool) => !allowed.has(tool));
    if (forbidden) return { eligible: false, reason: "tool_forbidden", dependency: forbidden };
    const missingCapability = record.requiredRuntimeCapabilities.find(
      (item) => !capabilities.has(item),
    );
    if (missingCapability)
      return {
        eligible: false,
        reason: "runtime_capability_missing",
        dependency: missingCapability,
      };
    return { eligible: true, reason: null, dependency: null };
  }
  _selected(profileId) {
    const manifest = this._manifest(profileId);
    const byId = new Map(
      this.builtins.filter((record) => record.globalEnabled).map((record) => [record.id, record]),
    );
    for (const selection of manifest.selections) {
      if (
        !selection.enabled ||
        (selection.source === "builtin" && this._sharedBuiltin(selection.skillId))
      )
        continue;
      const record = this._findPackage(selection.skillId, selection.source, selection.version);
      if (!record) throw skillError("SKILL_PROFILE_CORRUPT", "Skill Profile 引用丢失");
      byId.set(record.id, record);
    }
    for (const record of this.registry.packages) {
      if (record.globalEnabled) byId.set(record.id, record);
    }
    return [...byId.values()];
  }
  catalog(profileId, options = {}) {
    this._assertOpen();
    const items = [];
    const ineligible = [];
    for (const record of this._selected(profileId)) {
      const eligibility = this._eligibility(record, options);
      const projected = publicPackage(record, true, eligibility);
      if (eligibility.eligible) items.push(projected);
      else
        ineligible.push({
          ...projected,
          reason: eligibility.reason,
          dependency: eligibility.dependency,
        });
    }
    return {
      registryRevision: this.registryRevision,
      registryVersion: this.registry.revision,
      profileRevision: this._manifest(profileId).revision,
      items,
      ineligible,
    };
  }
  select(profileId, query, options = {}) {
    this._assertOpen();
    const catalog = this.catalog(profileId, options);
    const mentions = [...String(query || "").matchAll(/\$([a-z0-9][a-z0-9-]{0,63})(?![a-z0-9-])/gu)]
      // Dollar amounts (including ranges and comma-separated prices) are
      // ordinary prose. Keep digit-prefixed names such as $3d-review valid.
      .map((match) => match[1])
      .filter((name) => /[a-z]/u.test(name));
    if (new Set(mentions).size > 4) {
      throw skillError("SKILL_SELECTION_LIMIT", "单次 Run 最多显式选择四个 Skill");
    }
    const selected = [];
    for (const name of [...new Set(mentions)]) {
      const item = catalog.items.find((candidate) => candidate.name === name);
      if (item) {
        selected.push(item);
        continue;
      }
      if (catalog.ineligible.some((candidate) => candidate.name === name)) {
        throw skillError("SKILL_INELIGIBLE", `Skill 当前依赖不可用: ${name}`);
      }
      if (this._allPackages().some((candidate) => candidate.name === name)) {
        throw skillError("SKILL_NOT_ENABLED", `Skill 未为当前 Agent 启用: ${name}`);
      }
      throw skillError("SKILL_NOT_FOUND", `Skill 不存在: ${name}`);
    }
    return { ...catalog, selected };
  }
  read(input) {
    this._assertOpen();
    const record = this._selected(input.profileId).find((item) => item.name === input.name);
    if (!record) throw skillError("SKILL_NOT_ENABLED", "Skill 未为当前 Agent 启用");
    if (input.contentHash !== undefined && input.contentHash !== record.contentHash) {
      throw skillError("SKILL_REVISION_CHANGED", "Skill 内容版本已变化");
    }
    const target = path.join(this._packageRoot(record), "SKILL.md");
    const stat = fs.lstatSync(target);
    assertSafeFile(stat, target, record.source === "user");
    const bytes = fs.readFileSync(target);
    const content = decodeText(bytes, "SKILL.md", true);
    if (
      sha256(bytes) !== record.files.find((file) => file.path === "SKILL.md")?.sha256 ||
      hasSecret(content)
    ) {
      throw skillError("SKILL_PACKAGE_CHANGED", "Skill 内容校验失败");
    }
    if (input.recordUsage === true) this._recordUsage(input.profileId, record.name);
    return { ...publicPackage(record, true), content };
  }
  preview(input) {
    this._assertOpen();
    const record = this._findPackage(input.skillId, input.source, input.version);
    if (!record) throw skillError("SKILL_NOT_FOUND", "Skill 包不存在");
    const target = path.join(this._packageRoot(record), "SKILL.md");
    const bytes = fs.readFileSync(target);
    const content = decodeText(bytes, "SKILL.md", true);
    if (
      sha256(bytes) !== record.files.find((file) => file.path === "SKILL.md")?.sha256 ||
      hasSecret(content)
    )
      throw skillError("SKILL_PACKAGE_CHANGED", "Skill 内容校验失败");
    return { ...publicPackage(record), content };
  }
  _recordUsage(profileId, name) {
    const target = this._usagePath(profileId);
    let usage = { schemaVersion: 1, revision: 0, updatedAt: 0, counts: {} };
    if (lstatIfExists(target)) {
      try {
        usage = JSON.parse(
          readPrivateFile(target, { maxBytes: MAX_REGISTRY_BYTES }).toString("utf8"),
        );
      } catch {
        throw skillError("SKILL_USAGE_CORRUPT", "Skill 使用记录无法读取");
      }
    }
    if (
      !exact(usage, ["schemaVersion", "revision", "updatedAt", "counts"]) ||
      usage.schemaVersion !== 1 ||
      !Number.isSafeInteger(usage.revision) ||
      usage.revision < 0 ||
      !own(usage.counts)
    )
      throw skillError("SKILL_USAGE_CORRUPT", "Skill 使用记录无效");
    usage.counts[name] = (usage.counts[name] || 0) + 1;
    usage.revision += 1;
    usage.updatedAt = this.now();
    atomicWritePrivateFile(target, `${JSON.stringify(usage)}\n`, {
      trustedRoot: this.paths.trustedRoot,
    });
  }
  usage(profileId) {
    this._assertOpen();
    this._manifest(profileId);
    const target = this._usagePath(profileId);
    if (!lstatIfExists(target)) return { supported: true, skills: {} };
    let usage;
    try {
      usage = JSON.parse(
        readPrivateFile(target, { maxBytes: MAX_REGISTRY_BYTES }).toString("utf8"),
      );
    } catch {
      throw skillError("SKILL_USAGE_CORRUPT", "Skill 使用记录无法读取");
    }
    if (!own(usage.counts)) throw skillError("SKILL_USAGE_CORRUPT", "Skill 使用记录无效");
    return {
      supported: true,
      skills: Object.fromEntries(
        Object.entries(usage.counts).map(([name, count]) => [name, { [profileId]: count }]),
      ),
    };
  }
  materialization(profileId) {
    this._assertOpen();
    return this._selected(profileId).map((record) => ({
      package: publicPackage(record, true),
      root: this._packageRoot(record),
      files: record.files.map((file) => ({ ...file })),
    }));
  }
}

module.exports = {
  MAX_INSTALL_BATCH,
  MAX_FILE_BYTES,
  MAX_PACKAGE_BYTES,
  MAX_PACKAGE_DEPTH,
  MAX_PACKAGE_FILES,
  NativeSkillStore,
  SKILL_PROFILE_SCHEMA_VERSION,
  SKILL_REGISTRY_SCHEMA_VERSION,
  scanPackage,
  validateManifest,
};
