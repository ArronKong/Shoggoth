"use strict";

const { chatCardOwner } = require("./desktop-chat-card-owner");
const { randomUUID } = require("node:crypto");
const {
  validateParams,
  validateResult,
  publicError,
  approvalKey,
} = require("./agent-service/follow-up-protocol");

const methods = new Map([
  ["shoggoth:follow-up:confirm", "followUp.approve"],
  ["shoggoth:follow-up:reconcile", "followUp.reconcile"],
  ["shoggoth:follow-up:send-accounts", "followUp.sendAccounts"],
  ["shoggoth:follow-up:permission", "followUp.prepareGrant"],
]);
const failure = (code) => ({ ok: false, code });

// Chat consumes its session link and normally stays at #/chat. Cards and the
// detail dialog can coexist. Reject duplicate identities even during a view
// transition, and allow the clicked button to be disabled while IPC is busy.
// This is a stale-view guard. The Service and native dialog own approval.
const readScope = (scope) => `(() => {
  const expected = ${JSON.stringify(scope)};
  const matches = [...document.querySelectorAll("button[data-follow-up-scope]")]
    .filter(button => button.dataset.followUpScope === expected);
  if (matches.length !== 1) return null;
  const button = matches[0];
  if (!button.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) return null;
  const rect = button.getBoundingClientRect();
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
  if (left >= right || top >= bottom) return null;
  // Check the ends too when a scrolling chat clips part of the button.
  const x = (left + right) / 2;
  const visible = [(top + bottom) / 2, top + 1, bottom - 1]
    .some(y => button.contains(document.elementFromPoint(x, y)));
  return visible ? button.dataset.followUpScope : null;
})()`;

function matchesRoute(url, backend, sessionKey) {
  const hash = new URL(url).hash;
  if (hash === "#/chat") return true;
  const query = new URLSearchParams(hash.slice("#/chat?".length));
  return (
    query.getAll("session").length === 1 &&
    query.get("session") === sessionKey &&
    query.getAll("backend").length <= 1 &&
    (!query.has("backend") || query.get("backend") === backend) &&
    !query.has("group") &&
    !query.has("ownerScope")
  );
}

function confirmation(item, locale) {
  const { from, recipient, subject, body } = item.draft;
  const { messageId, threadId } = item.sendReview;
  const zh = locale?.startsWith("zh");
  return {
    type: "question",
    message: zh ? "确认发送这封回复？" : "Send this reply?",
    detail: [
      (zh ? "发件人　" : "From  ") + from,
      (zh ? "收件人　" : "To  ") + recipient,
      (zh ? "原线程　" : "Thread  ") + threadId,
      (zh ? "原信　" : "Original message  ") + messageId,
      (zh ? "主题　" : "Subject  ") + subject,
      "",
      body,
    ].join("\n"),
    buttons: zh ? ["取消", "确认发送"] : ["Cancel", "Send reply"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

function permissionDialog({ agentId, enable }, { account, email, expiresAt }, locale) {
  const zh = locale?.startsWith("zh");
  const expiry = new Date(expiresAt).toLocaleString(zh ? "zh-CN" : "en");
  return {
    type: "question",
    message: zh
      ? enable
        ? "允许此助理在你确认后回复 Gmail 邮件？"
        : "撤销此助理的 Gmail 回复权限？"
      : enable
        ? "Allow this agent to reply in Gmail after you confirm?"
        : "Revoke this agent’s Gmail reply permission?",
    detail: [
      (zh ? "助理　" : "Agent  ") + agentId,
      (zh ? "连接　" : "Connection  ") + account,
      (zh ? "邮箱　" : "Mailbox  ") + email,
      "",
      enable
        ? zh
          ? "有效期至 " + expiry + "。每封纯文本回复都需要你在原聊天逐封确认。此次授权不会发信。"
          : "Valid until " +
            expiry +
            ". Every plain-text reply needs your confirmation in the original chat. This step sends no email."
        : zh
          ? "现有草稿将无法发送。已提交的邮件无法撤回。"
          : "Existing drafts will no longer be sendable. Submitted messages cannot be recalled.",
    ].join("\n"),
    buttons: zh ? ["取消", enable ? "允许" : "撤销"] : ["Cancel", enable ? "Allow" : "Revoke"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

// Renderer supplies only identities. A separate, native gesture confirms what
// the Service just read. A notification, URL or chat message cannot approve.
function registerDesktopFollowUpIpc({
  ipcMain,
  getMainWindow,
  getCompanionChat,
  getUiOrigin,
  getRegistry,
  getLocale,
  dialog,
}) {
  let disposed = false,
    confirming = false,
    pending = null;
  for (const [channel, method] of methods) {
    ipcMain.handle(channel, async (event, ...args) => {
      const owner = !disposed && chatCardOwner(event, getMainWindow, getCompanionChat, getUiOrigin);
      if (!owner) return failure("WATCH_ACCESS_DENIED");
      const approve = method === "followUp.approve";
      const permission = method === "followUp.sendAccounts" || method === "followUp.prepareGrant";
      const { win, url, panel } = owner;
      if (panel ? permission : !/^#\/chat(?:\?|$)/u.test(new URL(url).hash))
        return failure("WATCH_ACCESS_DENIED");
      const registry = getRegistry();
      const current = () => !disposed && registry === getRegistry() && owner.current();
      if (
        !registry ||
        args.length !== 1 ||
        !args[0] ||
        Object.getPrototypeOf(args[0]) !== Object.prototype
      )
        return failure("WATCH_INVALID");
      if ((approve || permission) && confirming) return failure("APPROVAL_STALE");
      if (approve || permission) confirming = true;
      try {
        const { backend, ...params } = args[0];
        if (typeof backend !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/u.test(backend))
          return failure("WATCH_INVALID");
        if (permission) {
          if (Object.hasOwn(params, "operationId")) return failure("WATCH_INVALID");
          params.operationId = randomUUID();
        }
        validateParams(method, params);
        const sessionKey = permission
          ? new URLSearchParams(new URL(url).hash.split("?")[1]).get("session")
          : params.sessionKey;
        if (panel) {
          if (
            backend !== panel.backendId ||
            params.agentId !== panel.agentId ||
            sessionKey !== panel.sessionKey
          )
            return failure("APPROVAL_STALE");
        } else if (
          (permission && sessionKey && !sessionKey.startsWith("agent:" + params.agentId + ":")) ||
          !matchesRoute(url, backend, sessionKey)
        )
          return failure("APPROVAL_STALE");
        const scope = permission
          ? JSON.stringify([
              backend,
              params.agentId,
              "gmail",
              params.account,
              params.enable,
              params.revision,
            ])
          : JSON.stringify([
              backend,
              params.sessionKey,
              params.id,
              params.expectedRevision,
              approve ? "confirm" : "reconcile",
            ]);
        const code = readScope(scope);
        const displayed = async () => {
          try {
            return (
              current() &&
              (await win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }])) ===
                scope &&
              current()
            );
          } catch {
            return false;
          }
        };
        if (!(await displayed())) return failure("APPROVAL_STALE");
        if (permission) {
          const request = async (rpc, input) => {
            pending = { key: approvalKey(input, rpc), current, expiresAt: Date.now() + 30_000 };
            return validateResult(rpc, await registry.followUp(backend, rpc, input), input);
          };
          const result = await request(method, params);
          if (!(await displayed())) return failure("APPROVAL_STALE");
          if (method === "followUp.sendAccounts") return { ok: true, ...result };
          const decision = await dialog.showMessageBox(
            win,
            permissionDialog(params, result, getLocale()),
          );
          if (decision?.response !== 1) return failure("USER_CANCELED");
          if (!(await displayed())) return failure("APPROVAL_STALE");
          const updated = await request("followUp.setGrant", {
            ...params,
            revision: result.revision,
          });
          return current() ? { ok: true, ...updated } : failure("WATCH_ACCESS_DENIED");
        }
        const key = { agentId: params.agentId, id: params.id };
        const detail = await registry.followUp(backend, "followUp.detail", key);
        if (!current()) return failure("WATCH_ACCESS_DENIED");
        const { item } = validateResult("followUp.detail", detail, key);
        if (item.sessionKey !== params.sessionKey || item.revision !== params.expectedRevision)
          return failure("APPROVAL_STALE");
        if (approve) {
          const { sendReview, draft } = item;
          if (
            !sendReview ||
            sendReview.expiresAt <= Date.now() ||
            sendReview.actionId !== params.actionId ||
            draft.version !== params.draftVersion ||
            draft.digest !== params.digest
          )
            return failure("APPROVAL_STALE");
          if (!(await displayed())) return failure("APPROVAL_STALE");
          const decision = await dialog.showMessageBox(win, confirmation(item, getLocale()));
          if (decision?.response !== 1) return failure("USER_CANCELED");
          if (!(await displayed()) || sendReview.expiresAt <= Date.now())
            return failure("APPROVAL_STALE");
          pending = {
            key: approvalKey(params),
            current,
            expiresAt: Math.min(sendReview.expiresAt, Date.now() + 80_000),
          };
        } else if (item.canReconcile !== true || !(await displayed()))
          return failure("APPROVAL_STALE");
        const result = await registry.followUp(backend, method, params);
        if (!current()) return failure("WATCH_ACCESS_DENIED");
        const receipt = validateResult(method, result, params).item;
        if (receipt.sessionKey !== params.sessionKey) return failure("WATCH_ACCESS_DENIED");
        return { ok: true, item: receipt };
      } catch (error) {
        return failure(publicError(error).code);
      } finally {
        if (approve || permission) {
          pending = null;
          confirming = false;
        }
      }
    });
  }
  function checkApproval({ key, consume }) {
    if (!pending || pending.key !== key || !pending.current() || pending.expiresAt <= Date.now())
      return false;
    if (consume) pending = null;
    return true;
  }
  return {
    checkApproval,
    dispose() {
      if (disposed) return;
      pending = null;
      disposed = true;
      for (const channel of methods.keys()) ipcMain.removeHandler(channel);
    },
  };
}

module.exports = { registerDesktopFollowUpIpc };
