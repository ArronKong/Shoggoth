"use strict";

const { trustedRenderer } = require("./desktop-model-operation-recovery-ipc");

// Card actions originate in either the main Chat or a panel bound by the host
// to one conversation. Never take a window, route or panel scope from a card.
function chatCardOwner(event, getMainWindow, getCompanionChat, getUiOrigin) {
  const panel = getCompanionChat?.(event);
  const getOwner = panel
    ? () => {
        const live = getCompanionChat(event);
        if (
          live &&
          live.backendId === panel.backendId &&
          live.agentId === panel.agentId &&
          live.sessionKey === panel.sessionKey &&
          live.sessionId === panel.sessionId
        )
          return live.window;
        return null;
      }
    : getMainWindow;
  if (!trustedRenderer(event, getOwner, getUiOrigin)) return null;
  const win = getOwner(),
    url = event.senderFrame.url;
  if (!win || (panel && new URL(url).hash !== "#/desktop-companion")) return null;
  return {
    win,
    url,
    panel,
    current: () =>
      getOwner() === win &&
      trustedRenderer(event, getOwner, getUiOrigin) &&
      event.senderFrame.url === url,
  };
}

module.exports = { chatCardOwner };
