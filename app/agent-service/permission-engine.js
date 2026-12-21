"use strict";

const { atomicWritePrivateFile, readPrivateFile } = require("./private-file");
const { modelVisible } = require("./tool-registry");
const { lstatIfExists, serviceError } = require("./security");

function permissionError(code, message) { return serviceError(code, message); }
// Exact historical names only. These entries remain read-only restrictions;
// they never grant a connector or another replacement tool.
const RETIRED_PLATFORM_TOOL_NAMES = new Set(["plugin_create", "plugin_install", "plugin_status", "plugin_setup_get",
  "plugin_secret_request", "plugin_activate", "plugin_resource_read",
  "render_ui", "update_ui", "get_ui_state"]);

class PermissionEngine {
  constructor(options = {}) {
    if (!options.toolRegistry || typeof options.toolRegistry.get !== "function") {
      throw new TypeError("PermissionEngine 需要 ToolRegistry");
    }
    this.toolRegistry = options.toolRegistry;
    this.paths = options.paths || null;
    this.profileOverrides = new Map();
    this.revision = 1;
    this.opened = this.paths === null;
  }
  open(profileIds = []) {
    if (this.opened) return;
    const knownProfiles = new Set(profileIds);
    if (lstatIfExists(this.paths.toolPolicyPath)) {
      let state;
      try {
        state = JSON.parse(readPrivateFile(this.paths.toolPolicyPath, {
          maxBytes: 4 * 1024 * 1024,
        }).toString("utf8"));
      } catch {
        throw permissionError("TOOL_PERMISSION_STORE_INVALID", "工具权限状态无效");
      }
      if (!state || state.schemaVersion !== 1 || !Number.isSafeInteger(state.revision)
        || state.revision < 1 || !state.profiles || typeof state.profiles !== "object"
        || Array.isArray(state.profiles) || Object.getPrototypeOf(state.profiles) !== Object.prototype) {
        throw permissionError("TOOL_PERMISSION_STORE_INVALID", "工具权限状态无效");
      }
      const restored = new Map();
      let droppedLegacyBrowserPermission = false;
      for (const [profileId, entries] of Object.entries(state.profiles)) {
        if (!knownProfiles.has(profileId) || !entries || typeof entries !== "object"
          || Array.isArray(entries) || Object.getPrototypeOf(entries) !== Object.prototype) {
          throw permissionError("TOOL_PERMISSION_STORE_INVALID", "工具权限 Profile 无效");
        }
        const values = new Map();
        for (const [toolName, effect] of Object.entries(entries)) {
          if (!["allow", "deny"].includes(effect)) {
            throw permissionError("TOOL_PERMISSION_STORE_INVALID", "工具权限条目无效");
          }
          if (toolName === "browser_navigate" && !this.toolRegistry.get(toolName)) {
            droppedLegacyBrowserPermission = true; continue;
          }
          if (!this.toolRegistry.get(toolName) && !RETIRED_PLATFORM_TOOL_NAMES.has(toolName)) {
            throw permissionError("TOOL_PERMISSION_STORE_INVALID", "工具权限条目无效");
          }
          values.set(toolName, effect);
        }
        restored.set(profileId, values);
      }
      this.profileOverrides = restored;
      this.revision = state.revision;
      this.opened = true;
      if (droppedLegacyBrowserPermission) { this.revision += 1; this._persist(); }
    }
    this.opened = true;
  }
  close() { if (this.paths) this.opened = false; }
  _assertOpen() {
    if (!this.opened) throw permissionError("TOOL_PERMISSION_STORE_CLOSED", "工具权限状态未打开");
  }
  _persist() {
    if (!this.paths) return;
    const profiles = Object.fromEntries([...this.profileOverrides].map(([profileId, entries]) => (
      [profileId, Object.fromEntries(entries)]
    )));
    atomicWritePrivateFile(this.paths.toolPolicyPath, `${JSON.stringify({
      schemaVersion: 1, revision: this.revision, profiles,
    })}\n`, { trustedRoot: this.paths.trustedRoot });
  }
  setProfileOverride(profileId, toolName, effect, expectedRevision = this.revision) {
    this._assertOpen();
    if (typeof profileId !== "string" || typeof toolName !== "string"
      || !["allow", "deny"].includes(effect) || !this.toolRegistry.get(toolName)) {
      throw permissionError("TOOL_PERMISSION_INVALID", "工具权限修改无效");
    }
    if (expectedRevision !== this.revision) {
      throw permissionError("TOOL_PERMISSION_REVISION_CONFLICT", "工具权限 revision 已变化");
    }
    const current = new Map(this.profileOverrides.get(profileId) || []);
    current.set(toolName, effect);
    this.profileOverrides.set(profileId, current);
    this.revision += 1;
    this._persist();
    return this.revision;
  }
  profileProjection(profileId, source) {
    this._assertOpen();
    const overrides = this.profileOverrides.get(profileId) || new Map();
    return {
      registryRevision: this.toolRegistry.revision,
      revision: this.revision,
      tools: (this.toolRegistry.permissionMetadata?.() ?? this.toolRegistry.list())
        .filter((tool) => modelVisible(tool, source)).map((tool) => ({
        name: tool.tool,
        domain: tool.domain,
        description: tool.description,
        risk: tool.risk,
        enabled: tool.enabled,
        effect: overrides.get(tool.tool) || "allow",
      })),
    };
  }
  purgeProfile(profileId) {
    this._assertOpen();
    if (!this.profileOverrides.has(profileId)) return;
    const previous = this.profileOverrides.get(profileId);
    this.profileOverrides.delete(profileId);
    this.revision += 1;
    try { this._persist(); } catch (error) {
      this.profileOverrides.set(profileId, previous);
      this.revision -= 1;
      throw error;
    }
  }
  authorize(input) {
    this._assertOpen();
    const tool = this.toolRegistry.get(input.name);
    if (!tool || !tool.enabled || (tool.domain === "kanban" && !modelVisible(tool, input.run?.source))) {
      throw permissionError("MCP_TOOL_FORBIDDEN", "工具已撤销或不存在");
    }
    if (input.profile !== undefined
      && (!input.profile || input.profile.id !== input.profileId || input.profile.enabled !== true)) {
      throw permissionError("MCP_TOOL_FORBIDDEN", "Profile 无权调用工具");
    }
    if (this.profileOverrides.get(input.profileId)?.get(input.name) === "deny") {
      throw permissionError("MCP_TOOL_FORBIDDEN", "工具权限已撤销");
    }
    if (["confirm", "destructive"].includes(tool.risk) && input.confirmed !== true) {
      throw permissionError("MCP_TOOL_CONFIRMATION_REQUIRED", "工具需要本次用户确认");
    }
    if (input.run !== null && input.run !== undefined) {
      if (input.run.profileId !== input.profileId) {
        throw permissionError("MCP_TOOL_FORBIDDEN", "WorkRun 不属于当前 Profile");
      }
      if (input.workspace !== undefined && input.workspace !== input.run.workspace) {
        throw permissionError("MCP_TOOL_FORBIDDEN", "工具 workspace 超出 WorkRun 范围");
      }
    }
    return Object.freeze({
      toolRevision: this.toolRegistry.revision,
      permissionRevision: this.revision,
      risk: tool.risk,
    });
  }

  listStandingGrants({ limit = 100 } = {}) {
    this._assertOpen();
    const maxItems = Math.min(Math.max(Math.floor(Number(limit) || 100), 1), 500);
    const grants = [];
    for (const [profileId, entries] of this.profileOverrides.entries()) {
      for (const [toolName, effect] of entries.entries()) {
        if (effect !== "allow") continue;
        const grantId = `shoggoth-perm:${profileId}:${toolName}`;
        const meta = this._grantMeta?.get(grantId);
        grants.push({
          grantId,
          mintedByApprovalId: meta?.mintedByApprovalId || `tool-policy:${toolName}`,
          agentId: profileId,
          cronJobId: toolName,
          cronJobName: this.toolRegistry.get(toolName)?.description || toolName,
          createdAtMs: meta?.createdAtMs || 0,
          expiresAtMs: null,
          revokedAtMs: null,
          revokedBy: null,
          lastUsedAtMs: meta?.lastUsedAtMs || null,
          useCount: meta?.useCount || 0,
        });
        if (grants.length >= maxItems) return grants;
      }
    }
    return grants;
  }

  revokeStandingGrant(grantId) {
    this._assertOpen();
    const raw = typeof grantId === "string" ? grantId.trim() : "";
    if (!raw.startsWith("shoggoth-perm:")) return { outcome: "not-found" };
    const rest = raw.slice("shoggoth-perm:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0 || sep === rest.length - 1) return { outcome: "not-found" };
    const profileId = rest.slice(0, sep);
    const toolName = rest.slice(sep + 1);
    const entries = this.profileOverrides.get(profileId);
    if (!entries || !entries.has(toolName)) return { outcome: "not-found" };
    const current = entries.get(toolName);
    if (current === "deny") return { outcome: "already-revoked" };
    if (!this.toolRegistry.get(toolName)) return { outcome: "not-found" };
    this.setProfileOverride(profileId, toolName, "deny", this.revision);
    return { outcome: "revoked" };
  }

}

module.exports = { PermissionEngine };
