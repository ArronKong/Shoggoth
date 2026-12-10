"use strict";

const { MAX_MEDIA_BYTES } = require("./agent-service/inspiration-media");

const CAPTURE_CHANNEL = "shoggoth:screen-capture:capture";
const OPEN_SETTINGS_CHANNEL = "shoggoth:screen-capture:open-settings";
const SCREEN_RECORDING_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const DEFAULT_HIDE_DELAY_MS = 220;
const DEFAULT_FULLSCREEN_HIDE_DELAY_MS = 400;
const MAX_FALLBACK_WIDTH = 2560;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isUsableWindow(window) {
  return Boolean(
    window && !window.isDestroyed?.() && window.webContents && !window.webContents.isDestroyed?.(),
  );
}

function isVisibleWindow(window) {
  return isUsableWindow(window) && window.isVisible?.() === true && window.isMinimized?.() !== true;
}

function resolveTargetDisplay(screen, owner) {
  try {
    const bounds = owner?.getBounds?.();
    if (
      bounds &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      typeof screen?.getDisplayMatching === "function"
    ) {
      const matched = screen.getDisplayMatching(bounds);
      if (matched) return matched;
    }
  } catch {
    /* fall through to cursor/primary display */
  }
  try {
    if (
      typeof screen?.getCursorScreenPoint === "function" &&
      typeof screen?.getDisplayNearestPoint === "function"
    ) {
      const nearest = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (nearest) return nearest;
    }
  } catch {
    /* fall through to primary display */
  }
  try {
    return typeof screen?.getPrimaryDisplay === "function" ? screen.getPrimaryDisplay() : null;
  } catch {
    return null;
  }
}

function thumbnailSizeForDisplay(display) {
  const scaleFactor = Math.max(1, Number(display?.scaleFactor) || 1);
  const logicalWidth = Number(display?.size?.width || display?.bounds?.width) || 1920;
  const logicalHeight = Number(display?.size?.height || display?.bounds?.height) || 1080;
  return {
    width: Math.max(1, Math.round(logicalWidth * scaleFactor)),
    height: Math.max(1, Math.round(logicalHeight * scaleFactor)),
  };
}

function selectDisplaySource(sources, targetDisplay, screen) {
  if (!Array.isArray(sources) || !sources.length) return null;
  if (targetDisplay?.id !== undefined && targetDisplay?.id !== null) {
    const expectedId = String(targetDisplay.id);
    const byId = sources.find((source) => source && String(source.display_id ?? "") === expectedId);
    if (byId) return byId;
    try {
      const displays = typeof screen?.getAllDisplays === "function" ? screen.getAllDisplays() : [];
      const index = displays.findIndex((item) => item && String(item.id) === expectedId);
      if (index >= 0 && sources[index]) return sources[index];
    } catch {
      /* fall back to first screen source */
    }
  }
  return sources[0];
}

function toUint8Array(buffer) {
  if (!buffer || !buffer.byteLength) return null;
  return new Uint8Array(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  );
}

function encodeThumbnail(thumbnail, maxBytes = MAX_MEDIA_BYTES) {
  if (!thumbnail || thumbnail.isEmpty?.()) return { ok: false, error: "captureFailed" };
  const png = toUint8Array(thumbnail.toPNG?.());
  if (png && png.byteLength <= maxBytes) {
    return { ok: true, bytes: png, mimeType: "image/png", extension: "png" };
  }
  if (typeof thumbnail.toJPEG === "function") {
    for (const quality of [92, 80]) {
      const jpeg = toUint8Array(thumbnail.toJPEG(quality));
      if (jpeg && jpeg.byteLength <= maxBytes) {
        return { ok: true, bytes: jpeg, mimeType: "image/jpeg", extension: "jpg" };
      }
    }
    if (typeof thumbnail.resize === "function") {
      const size = thumbnail.getSize?.();
      const targetWidth =
        size?.width > MAX_FALLBACK_WIDTH
          ? MAX_FALLBACK_WIDTH
          : Math.max(1, Math.round((size?.width || MAX_FALLBACK_WIDTH) * 0.75));
      const resized = thumbnail.resize({ width: targetWidth });
      const jpeg = toUint8Array(resized?.toJPEG?.(82));
      if (jpeg && jpeg.byteLength <= maxBytes) {
        return { ok: true, bytes: jpeg, mimeType: "image/jpeg", extension: "jpg" };
      }
    }
  }
  return png ? { ok: false, error: "tooLarge" } : { ok: false, error: "captureFailed" };
}

function registerDesktopScreenshotIpc({
  app,
  ipcMain,
  desktopCapturer,
  screen,
  systemPreferences,
  shell,
  getMainWindow,
  getDesktopWindow = () => null,
  suspendDesktopWindow,
  restoreDesktopWindow,
  getUiOrigin,
  platform = process.platform,
  maxBytes = MAX_MEDIA_BYTES,
  hideDelayMs = DEFAULT_HIDE_DELAY_MS,
  fullscreenHideDelayMs = DEFAULT_FULLSCREEN_HIDE_DELAY_MS,
  delay = sleep,
}) {
  let capturing = false;
  let disposed = false;

  const trustedWindow = (event) => {
    const wc = event?.sender;
    if (!wc || wc.isDestroyed?.() || event.senderFrame !== wc.mainFrame) return null;
    const windows = [getMainWindow?.(), getDesktopWindow?.()].filter(isUsableWindow);
    const owner = windows.find((window) => window.webContents === wc);
    if (!owner) return null;
    try {
      return new URL(wc.getURL()).origin === new URL(getUiOrigin()).origin ? owner : null;
    } catch {
      return null;
    }
  };

  const ensureScreenPermission = async () => {
    if (platform !== "darwin" || typeof systemPreferences?.getMediaAccessStatus !== "function")
      return true;
    const status = systemPreferences.getMediaAccessStatus("screen");
    if (status === "granted") return true;
    // On macOS, CGPreflightScreenCaptureAccess maps both first-run and denied to
    // "denied". Triggering a tiny screen source probe registers the app in System
    // Settings and displays macOS's prompt when still undetermined.
    if (status !== "restricted" && typeof desktopCapturer?.getSources === "function") {
      try {
        await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 1, height: 1 },
        });
      } catch {
        /* fall through to re-check status */
      }
    }
    return systemPreferences.getMediaAccessStatus("screen") === "granted";
  };

  ipcMain.handle(CAPTURE_CHANNEL, async (event, ...args) => {
    const owner = trustedWindow(event);
    if (!owner) throw new Error("Untrusted screen capture request");
    if (args.length) return { ok: false, error: "captureFailed" };
    if (disposed || capturing) return { ok: false, error: "busy" };
    if (typeof desktopCapturer?.getSources !== "function")
      return { ok: false, error: "unsupported" };

    capturing = true;
    let hiddenMain = false;
    let hiddenDesktop = false;
    let usedAppHide = false;
    const mainWindow = getMainWindow?.() ?? null;
    const desktopWindow = getDesktopWindow?.() ?? null;
    const ownerIsDesktop = owner === desktopWindow;
    const ownerFrame = event.senderFrame;

    try {
      const allowed = await ensureScreenPermission();
      if (!allowed) return { ok: false, error: "permissionDenied" };
      if (
        disposed ||
        trustedWindow(event) !== owner ||
        owner.webContents.mainFrame !== ownerFrame
      ) {
        return { ok: false, error: "canceled" };
      }

      const targetDisplay = resolveTargetDisplay(screen, owner);
      const thumbnailSize = thumbnailSizeForDisplay(targetDisplay);

      const mainVisible = isVisibleWindow(mainWindow);
      const desktopVisible = isVisibleWindow(desktopWindow);
      const ownerFullScreen =
        platform === "darwin" && !ownerIsDesktop && owner.isFullScreen?.() === true;

      if (desktopVisible) {
        if (typeof suspendDesktopWindow === "function") {
          hiddenDesktop = suspendDesktopWindow() === true;
        } else {
          desktopWindow.hide();
          hiddenDesktop = true;
        }
      }
      if (ownerFullScreen && typeof app?.hide === "function") {
        app.hide();
        usedAppHide = true;
        hiddenMain = mainVisible;
      } else if (mainVisible) {
        mainWindow.hide();
        hiddenMain = true;
      }

      const waitMs = usedAppHide
        ? fullscreenHideDelayMs
        : hiddenMain || hiddenDesktop
          ? hideDelayMs
          : 0;
      if (waitMs > 0) await delay(waitMs);

      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize });
      const source = selectDisplaySource(sources, targetDisplay, screen);
      const encoded = encodeThumbnail(source?.thumbnail, maxBytes);
      if (
        disposed ||
        trustedWindow(event) !== owner ||
        owner.webContents.mainFrame !== ownerFrame
      ) {
        return { ok: false, error: "canceled" };
      }
      return encoded;
    } catch {
      return { ok: false, error: "captureFailed" };
    } finally {
      try {
        if (usedAppHide && typeof app?.show === "function") app.show();
      } catch {
        /* best-effort restore */
      }
      // Restore background Shoggoth windows first, then restore and focus the caller.
      if (ownerIsDesktop) {
        if (hiddenMain && isUsableWindow(mainWindow)) {
          try {
            if (typeof mainWindow.showInactive === "function") mainWindow.showInactive();
            else mainWindow.show();
          } catch {
            /* best-effort restore */
          }
        }
        if (hiddenDesktop) {
          try {
            if (typeof restoreDesktopWindow === "function") restoreDesktopWindow(true);
            else if (isUsableWindow(desktopWindow)) {
              desktopWindow.showInactive?.();
              desktopWindow.focus?.();
            }
          } catch {
            /* best-effort restore */
          }
        }
      } else {
        if (hiddenDesktop) {
          try {
            if (typeof restoreDesktopWindow === "function") restoreDesktopWindow(false);
            else if (isUsableWindow(desktopWindow)) desktopWindow.showInactive?.();
          } catch {
            /* best-effort restore */
          }
        }
        if (hiddenMain && isUsableWindow(mainWindow)) {
          try {
            mainWindow.show();
            mainWindow.focus();
          } catch {
            /* best-effort restore */
          }
        }
      }
      capturing = false;
    }
  });

  ipcMain.handle(OPEN_SETTINGS_CHANNEL, async (event, ...args) => {
    const owner = trustedWindow(event);
    if (!owner) throw new Error("Untrusted screen settings request");
    if (args.length || platform !== "darwin" || typeof shell?.openExternal !== "function")
      return false;
    try {
      await shell.openExternal(SCREEN_RECORDING_SETTINGS_URL);
      return true;
    } catch {
      return false;
    }
  });

  return () => {
    disposed = true;
    ipcMain.removeHandler(CAPTURE_CHANNEL);
    ipcMain.removeHandler(OPEN_SETTINGS_CHANNEL);
  };
}

module.exports = {
  registerDesktopScreenshotIpc,
  CAPTURE_CHANNEL,
  OPEN_SETTINGS_CHANNEL,
  SCREEN_RECORDING_SETTINGS_URL,
};
