"use strict";
const { contextBridge, ipcRenderer } = require("electron");

// Only this panel's controls and conversation-bound card actions.
// No desktop capture API or main-window credentials.
contextBridge.exposeInMainWorld("companionPanel", {
  deferredWrite: Object.freeze({
    resolve: (identity) => ipcRenderer.invoke("shoggoth:deferred-write:resolve", identity),
  }),
  followUp: Object.freeze({
    confirm: (identity) => ipcRenderer.invoke("shoggoth:follow-up:confirm", identity),
    reconcile: (identity) => ipcRenderer.invoke("shoggoth:follow-up:reconcile", identity),
  }),
  request: (action, input) => ipcRenderer.invoke("shoggoth:companion:control", action, input),
  onChange(callback) {
    const listener = (_, state) => callback(state);
    ipcRenderer.on("shoggoth:companion:state", listener);
    return () => ipcRenderer.removeListener("shoggoth:companion:state", listener);
  },
});
