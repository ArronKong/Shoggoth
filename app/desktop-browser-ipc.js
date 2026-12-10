"use strict";

const {
  BROWSER_PUBLIC_MESSAGES,
  validateBrowserServiceParams,
  validateBrowserServiceResult,
} = require("./agent-service/browser-use-protocol");
const BROWSER_STATE_CHANNEL = "shoggoth:browser:state";
const BROWSER_IPC_CHANNELS = Object.freeze({
  state: BROWSER_STATE_CHANNEL,
  close: "shoggoth:browser:close",
  takeover: "shoggoth:browser:takeover",
  resume: "shoggoth:browser:resume",
  reopenHeaded: "shoggoth:browser:reopen-headed",
  preview: "shoggoth:browser:preview",
});

function registerDesktopBrowserIpc({ ipcMain, getMainWindow, serviceRequest }) {
  if (!ipcMain || typeof ipcMain.handle !== "function" || typeof getMainWindow !== "function"
    || typeof serviceRequest !== "function") throw new TypeError("Browser Use desktop dependencies are invalid");
  const handlers = [
    [BROWSER_IPC_CHANNELS.state, "browser.status", false],
    [BROWSER_IPC_CHANNELS.close, "browser.close", true],
    [BROWSER_IPC_CHANNELS.takeover, "browser.takeover", true],
    [BROWSER_IPC_CHANNELS.resume, "browser.resume", true],
    [BROWSER_IPC_CHANNELS.reopenHeaded, "browser.reopen_headed", true],
    [BROWSER_IPC_CHANNELS.preview, "browser.preview", true],
  ];
  for (const [channel, method, hasPayload] of handlers) {
    ipcMain.handle(channel, async (event, ...args) => {
      const window = getMainWindow();
      if (!window || window.isDestroyed?.() === true || event?.sender !== window.webContents
        || event.senderFrame !== window.webContents.mainFrame) return { ok: false,
        error: { code: "PRIVILEGED_RENDERER_REQUIRED", message: "仅桌面应用可管理 Browser Use 会话" } };
      let params;
      if (!hasPayload) {
        if (args.length) return { ok: false, error: { code: "INVALID_PARAMS", message: "请求参数无效" } };
        params = {};
      } else {
        if (args.length !== 1) return { ok: false, error: { code: "INVALID_PARAMS", message: "请求参数无效" } };
        try { params = validateBrowserServiceParams(method, args[0]); }
        catch { return { ok: false, error: { code: "INVALID_PARAMS", message: "请求参数无效" } }; }
      }
      try { return { ok: true, value: validateBrowserServiceResult(method, await serviceRequest(method, params)) }; }
      catch (error) {
        const code = Object.hasOwn(BROWSER_PUBLIC_MESSAGES, error?.code || "") ? error.code : "BROWSER_SERVICE_UNAVAILABLE";
        return { ok: false, error: { code, message: BROWSER_PUBLIC_MESSAGES[code] } };
      }
    });
  }
  return () => {
    for (const [channel] of handlers) ipcMain.removeHandler(channel);
  };
}

module.exports = { BROWSER_STATE_CHANNEL, BROWSER_IPC_CHANNELS, registerDesktopBrowserIpc };
