"use strict";

const { chatCardOwner } = require("./desktop-chat-card-owner");
const { validateConnectorResult, deferredWriteApprovalKey } = require("./core/connector-dto");
const { connectorPublicError } = require("./core/connector-errors");

const channel = "shoggoth:deferred-write:resolve";
const list = "connector.mcp.approvals.list";
const resolve = "connector.mcp.approvals.resolve";
const failure = (code = "MCP_EXTERNAL_APPROVAL_INVALID") => ({ ok: false, code });

// The renderer provides only the identity, digest and decision. The approved
// bytes are read from the Service again and shown in a native parented dialog.
// A hidden/stale card, background tab or secondary frame cannot authorize it.
function visibleCard(item) {
  const identity = JSON.stringify([item.requestId, item.agentId, item.sessionId]);
  return `(() => {
    const [id, agent, session] = ${identity};
    const cards = [...document.querySelectorAll("[data-deferred-approval]")]
      .filter(el => el.dataset.deferredApproval === id && el.dataset.deferredSession === session
        && el.dataset.deferredAgent === agent);
    if (cards.length !== 1) return false;
    return [...cards[0].querySelectorAll("button")].some(button => {
      if (!button.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) return false;
      const {left,right,top,bottom} = button.getBoundingClientRect();
      const x = (left+right)/2, y = (top+bottom)/2;
      return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && button.contains(document.elementFromPoint(x,y));
    });
  })()`;
}

function onChat(url, item) {
  const hash = new URL(url).hash;
  if (hash === "#/chat") return true;
  if (!hash.startsWith("#/chat?")) return false;
  const query = new URLSearchParams(hash.slice(7));
  return (
    !query.has("group") &&
    !query.has("ownerScope") &&
    query.getAll("backend").length <= 1 &&
    (!query.has("backend") || query.get("backend") === "shoggoth") &&
    query.getAll("session").length === 1 &&
    [item.sessionId, "agent:" + item.agentId + ":" + item.sessionId].includes(query.get("session"))
  );
}

function registerDesktopDeferredWriteIpc({
  ipcMain,
  getMainWindow,
  getCompanionChat,
  getUiOrigin,
  getRegistry,
  getLocale,
  dialog,
}) {
  let disposed = false,
    busy = false,
    pending = null;
  ipcMain.handle(channel, async (event, ...args) => {
    const owner = !disposed && chatCardOwner(event, getMainWindow, getCompanionChat, getUiOrigin);
    if (!owner) return failure("MCP_REQUEST_ACCESS_DENIED");
    if (busy || args.length !== 1) return failure();
    busy = true;
    try {
      const [request] = args;
      const key = deferredWriteApprovalKey(request);
      const { win, url, panel } = owner;
      const registry = getRegistry();
      const backend = registry?.getServiceBackend("shoggoth");
      const current = () =>
        !disposed &&
        registry === getRegistry() &&
        owner.current() &&
        win.isVisible() &&
        win.isFocused();
      if (!backend || !current()) return failure("MCP_REQUEST_ACCESS_DENIED");
      const result = validateConnectorResult(list, await backend.connectorRequest(list, {}), {});
      const item = result.items.find(
        (a) => a.requestId === request.requestId && a.backendId === "shoggoth",
      );
      if (!item || item.argumentDigest !== request.argumentDigest) return failure();
      if (
        panel
          ? item.backendId !== panel.backendId ||
            item.agentId !== panel.agentId ||
            item.sessionId !== panel.sessionId
          : !onChat(url, item)
      )
        return failure();
      const displayed = async () =>
        current() &&
        (await win.webContents.executeJavaScriptInIsolatedWorld(1001, [
          { code: visibleCard(item) },
        ])) === true &&
        current() &&
        item.expiresAt > Date.now();
      if (!(await displayed())) return failure();
      if (request.approved) {
        const file = JSON.parse(item.argumentsPreview);
        if (
          !file?.file_path ||
          !file.content ||
          JSON.stringify({ file_path: file.file_path, content: file.content }, null, 2) !==
            item.argumentsPreview
        )
          return failure();
        const zh = getLocale()?.startsWith("zh");
        const runtime = item.serverId === "opencode" ? "OpenCode" : "Pi";
        const decision = await dialog.showMessageBox(win, {
          type: "question",
          message: zh ? `允许 ${runtime} 新建这个文件？` : `Allow ${runtime} to create this file?`,
          detail: file.file_path + "\n\n" + file.content,
          buttons: zh ? ["取消", "允许新建一次"] : ["Cancel", "Create once"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (decision?.response !== 1) return failure("USER_CANCELED");
        if (!(await displayed())) return failure();
      }
      pending = { key, current, expiresAt: Math.min(item.expiresAt, Date.now() + 45_000) };
      const receipt = validateConnectorResult(
        resolve,
        await backend.connectorRequest(resolve, request),
        request,
      );
      return receipt.approved === request.approved && pending === null ? { ok: true } : failure();
    } catch (error) {
      return failure(connectorPublicError(error).code);
    } finally {
      pending = null;
      busy = false;
    }
  });
  return {
    checkApproval({ key, consume }) {
      if (!pending || pending.key !== key || pending.expiresAt <= Date.now() || !pending.current())
        return false;
      if (consume) pending = null;
      return true;
    },
    dispose() {
      disposed = true;
      pending = null;
      ipcMain.removeHandler(channel);
    },
  };
}

module.exports = { registerDesktopDeferredWriteIpc };
