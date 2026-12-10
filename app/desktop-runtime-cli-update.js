"use strict";

const protocol = require("./agent-service/runtime-cli-version-protocol");
const { trustedRenderer } = require("./desktop-model-operation-recovery-ipc");

function registerRuntimeCliUpdate({ ipcMain, getRegistry, getMainWindow, getUiOrigin }) {
  ipcMain.handle("shoggoth:runtime-cli:update", async (event, backend, runtime, offer) => {
    const registry = getRegistry();
    const isCurrent = () =>
      registry && registry === getRegistry() && trustedRenderer(event, getMainWindow, getUiOrigin);
    if (!isCurrent() || typeof backend !== "string") return { error: "CLI_VERSION_UNAVAILABLE" };
    try {
      const input = protocol.validateParams(protocol.UPDATE, { runtime, offer });
      const result = await registry.updateRuntimeCli(backend, input);
      return isCurrent()
        ? { result: protocol.validateResult(result) }
        : { error: "CLI_VERSION_UNAVAILABLE" };
    } catch (error) {
      return {
        error: Object.hasOwn(protocol.ERRORS, error?.code) ? error.code : "CLI_VERSION_UNAVAILABLE",
      };
    }
  });
}

module.exports = { registerRuntimeCliUpdate };
