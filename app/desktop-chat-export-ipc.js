"use strict";

const path = require("node:path");
const { writeDesktopExport } = require("./desktop-export-file");

const CHANNEL = "shoggoth:chat:save-export";
const MAX_CHAT_EXPORT_BYTES = 50 * 1024 * 1024;
const EXTENSION_FILTERS = {
  ".md": { name: "Markdown", extensions: ["md"] },
  ".json": { name: "JSON", extensions: ["json"] },
};

function registerDesktopChatExportIpc({ ipcMain, dialog, getMainWindow, getDesktopWindow = () => null }) {
  const ownerFor = event => [getMainWindow(), getDesktopWindow()].find(window =>
    window && !window.isDestroyed() && !window.webContents.isDestroyed()
      && event?.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
  let saving = false;

  ipcMain.handle(CHANNEL, async (event, input) => {
    const owner = ownerFor(event);
    if (!owner) return { ok: false, error: "PRIVILEGED_RENDERER_REQUIRED" };

    const name = input?.name;
    const ext = typeof name === "string" ? path.extname(name).toLowerCase() : "";
    const filter = EXTENSION_FILTERS[ext];
    const content = input?.content;
    const byteLength = typeof content === "string" ? Buffer.byteLength(content, "utf8") : 0;

    if (saving || !input || typeof name !== "string" || !name.length || name.length > 200
      || path.basename(name) !== name || /[\\\x00-\x1f\x7f]/u.test(name) || !filter
      || typeof content !== "string" || byteLength <= 0 || byteLength > MAX_CHAT_EXPORT_BYTES) {
      return { ok: false, error: "INVALID_EXPORT" };
    }

    saving = true;
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(owner, {
        defaultPath: name,
        filters: [filter],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      });
      if (canceled || !filePath) return { ok: true, canceled: true };
      if (ownerFor(event) !== owner || !path.isAbsolute(filePath)) {
        return { ok: false, error: "PRIVILEGED_RENDERER_REQUIRED" };
      }
      await writeDesktopExport(filePath, Buffer.from(content, "utf8"));
      return { ok: true, canceled: false };
    } catch {
      return { ok: false, error: "EXPORT_SAVE_FAILED" };
    } finally {
      saving = false;
    }
  });

  return () => ipcMain.removeHandler(CHANNEL);
}

module.exports = { CHANNEL, MAX_CHAT_EXPORT_BYTES, registerDesktopChatExportIpc };
