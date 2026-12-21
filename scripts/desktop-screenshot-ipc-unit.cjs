"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {
  registerDesktopScreenshotIpc,
  CAPTURE_CHANNEL,
  OPEN_SETTINGS_CHANNEL,
  SCREEN_RECORDING_SETTINGS_URL,
} = require("../app/desktop-screenshot-ipc");

const PNG_HEADER = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_HEADER = Buffer.from("ffd8ffe0", "hex");

function makeWindow(
  name,
  {
    url = "http://127.0.0.1:18799/#/inspirations",
    visible = true,
    minimized = false,
    fullScreen = false,
    bounds = { x: 0, y: 0, width: 1200, height: 800 },
  } = {},
  log = [],
) {
  const wc = {
    mainFrame: {},
    destroyed: false,
    isDestroyed: () => wc.destroyed,
    getURL: () => url,
  };
  return {
    name,
    webContents: wc,
    destroyed: false,
    visible,
    minimized,
    fullScreen,
    focused: visible && !minimized,
    bounds,
    isDestroyed() {
      return this.destroyed;
    },
    isVisible() {
      return this.visible;
    },
    isMinimized() {
      return this.minimized;
    },
    isFullScreen() {
      return this.fullScreen;
    },
    getBounds() {
      return this.bounds;
    },
    hide() {
      this.visible = false;
      this.focused = false;
      log.push(`${name}:hide`);
    },
    show() {
      this.visible = true;
      log.push(`${name}:show`);
    },
    showInactive() {
      this.visible = true;
      log.push(`${name}:showInactive`);
    },
    focus() {
      this.focused = true;
      log.push(`${name}:focus`);
    },
  };
}

function makeThumbnail({
  pngSize = 32,
  jpeg92Size = 24,
  jpeg80Size = 20,
  resizedJpegSize = 16,
  width = 3024,
  height = 1964,
  empty = false,
} = {}) {
  const makeBuf = (head, total) =>
    Buffer.concat([head, Buffer.alloc(Math.max(0, total - head.length))]);
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    toPNG: () => (pngSize > 0 ? makeBuf(PNG_HEADER, pngSize) : Buffer.alloc(0)),
    toJPEG: (quality) => makeBuf(JPEG_HEADER, quality >= 90 ? jpeg92Size : jpeg80Size),
    resize: ({ width: nextWidth }) => ({
      width: nextWidth,
      toJPEG: () => makeBuf(JPEG_HEADER, resizedJpegSize),
    }),
  };
}

function setup(overrides = {}) {
  const handlers = new Map();
  const ipcMain = {
    handle: (key, fn) => handlers.set(key, fn),
    removeHandler: (key) => handlers.delete(key),
  };
  const log = [];
  const main = makeWindow("main", overrides.main, log);
  const desktop =
    overrides.desktop === null
      ? null
      : makeWindow("desktop", { visible: false, ...(overrides.desktop || {}) }, log);
  const displays = overrides.displays || [
    {
      id: 101,
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      size: { width: 1512, height: 982 },
      scaleFactor: 2,
    },
    {
      id: 202,
      bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
      size: { width: 2560, height: 1440 },
      scaleFactor: 2,
    },
  ];
  const state = {
    permission: overrides.permission ?? "granted",
    permissionAfterProbe: overrides.permissionAfterProbe,
    sourcesCalls: [],
    delays: [],
    openedUrls: [],
    appHidden: false,
    sources: overrides.sources,
    sourcesError: overrides.sourcesError || null,
  };
  const app = {
    hide() {
      state.appHidden = true;
      main.visible = false;
      log.push("app:hide");
    },
    show() {
      state.appHidden = false;
      log.push("app:show");
    },
  };
  const screen = {
    getDisplayMatching: (bounds) =>
      displays.find((d) => bounds.x >= d.bounds.x && bounds.x < d.bounds.x + d.bounds.width) ||
      displays[0],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getDisplayNearestPoint: () => displays[0],
    getPrimaryDisplay: () => displays[0],
    getAllDisplays: () => displays,
  };
  const desktopCapturer = {
    async getSources(opts) {
      state.sourcesCalls.push({
        opts,
        mainVisible: main.isVisible(),
        desktopVisible: desktop ? desktop.isVisible() : false,
        appHidden: state.appHidden,
      });
      if (state.permissionAfterProbe !== undefined && opts.thumbnailSize?.width === 1) {
        state.permission = state.permissionAfterProbe;
      }
      if (state.sourcesError) throw state.sourcesError;
      if (typeof state.sources === "function") return state.sources(opts);
      return (
        state.sources || [
          { id: "screen:101", display_id: "101", thumbnail: makeThumbnail({ pngSize: 40 }) },
          { id: "screen:202", display_id: "202", thumbnail: makeThumbnail({ pngSize: 64 }) },
        ]
      );
    },
  };
  const systemPreferences = {
    getMediaAccessStatus: (kind) => {
      assert.equal(kind, "screen");
      return state.permission;
    },
  };
  const shell = {
    async openExternal(url) {
      state.openedUrls.push(url);
    },
  };
  const dispose = registerDesktopScreenshotIpc({
    app,
    ipcMain,
    desktopCapturer,
    screen,
    systemPreferences,
    shell,
    getMainWindow: () => main,
    getDesktopWindow: () => desktop,
    suspendDesktopWindow: desktop
      ? () => {
          if (!desktop.isVisible()) return false;
          desktop.hide();
          log.push("desktop:suspend");
          return true;
        }
      : undefined,
    restoreDesktopWindow: desktop
      ? (focus) => {
          desktop.showInactive();
          if (focus) desktop.focus();
          log.push(`desktop:restore:${focus}`);
          return true;
        }
      : undefined,
    getUiOrigin: () => "http://127.0.0.1:18799",
    platform: overrides.platform ?? "darwin",
    maxBytes: overrides.maxBytes ?? 10 * 1024 * 1024,
    hideDelayMs: overrides.hideDelayMs ?? 220,
    fullscreenHideDelayMs: overrides.fullscreenHideDelayMs ?? 400,
    delay: async (ms) => {
      state.delays.push(ms);
      if (overrides.onDelay) await overrides.onDelay();
    },
  });
  const call = (channel, win, ...args) =>
    handlers.get(channel)(
      { sender: win.webContents, senderFrame: win.webContents.mainFrame },
      ...args,
    );
  return { handlers, log, main, desktop, state, call, dispose };
}

(async () => {
  // 1. Untrusted callers & arguments
  {
    const f = setup();
    try {
      await assert.rejects(
        f.handlers.get(CAPTURE_CHANNEL)({ sender: f.main.webContents, senderFrame: {} }),
        /Untrusted/,
      );
      await assert.rejects(
        f.handlers.get(OPEN_SETTINGS_CHANNEL)({ sender: f.main.webContents, senderFrame: {} }),
        /Untrusted/,
      );
      const foreign = makeWindow("foreign", { url: "https://example.com" });
      await assert.rejects(f.call(CAPTURE_CHANNEL, foreign), /Untrusted/);
      assert.deepEqual(await f.call(CAPTURE_CHANNEL, f.main, "unexpected"), {
        ok: false,
        error: "captureFailed",
      });
      assert.equal(f.state.sourcesCalls.length, 0);
    } finally {
      f.dispose();
    }
    assert.equal(f.handlers.size, 0);
  }

  // 2. macOS permission denied triggers 1x1 probe once, never hides window, and opens settings via IPC
  {
    const f = setup({ permission: "denied" });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.main);
      assert.deepEqual(result, { ok: false, error: "permissionDenied" });
      assert.equal(f.state.sourcesCalls.length, 1);
      assert.deepEqual(f.state.sourcesCalls[0].opts.thumbnailSize, { width: 1, height: 1 });
      assert.deepEqual(f.log, [], "denied permission must not hide or flash windows");
      assert.equal(f.main.isVisible(), true);
      assert.equal(await f.call(OPEN_SETTINGS_CHANNEL, f.main), true);
      assert.deepEqual(f.state.openedUrls, [SCREEN_RECORDING_SETTINGS_URL]);
    } finally {
      f.dispose();
    }
  }

  // 3. macOS permission granted after probe proceeds to hide & capture
  {
    const f = setup({ permission: "not-determined", permissionAfterProbe: "granted" });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.main);
      assert.equal(result.ok, true);
      assert.equal(result.mimeType, "image/png");
      assert.equal(result.bytes.byteLength, 40);
      assert.equal(f.state.sourcesCalls.length, 2);
      assert.equal(
        f.state.sourcesCalls[1].mainVisible,
        false,
        "main window is hidden during capture",
      );
      assert.equal(f.main.isVisible(), true);
      assert.equal(f.main.focused, true);
    } finally {
      f.dispose();
    }
  }

  // 4. Multi-monitor mainWindow capture hides main, uses exact Retina physical size & display_id, restores focus
  {
    const f = setup({ main: { bounds: { x: 1600, y: 100, width: 1200, height: 800 } } });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.main);
      assert.equal(result.ok, true);
      assert.equal(result.mimeType, "image/png");
      assert.equal(result.extension, "png");
      assert.equal(result.bytes.byteLength, 64, "selects secondary display matching window bounds");
      assert.equal(
        result.bytes.byteOffset,
        0,
        "transferred bytes use an isolated ArrayBuffer without Buffer pool slab bytes",
      );
      assert.equal(result.bytes.buffer.byteLength, 64);
      assert.deepEqual(f.state.sourcesCalls[0].opts.thumbnailSize, { width: 5120, height: 2880 });
      assert.equal(f.state.sourcesCalls[0].mainVisible, false);
      assert.deepEqual(f.state.delays, [220]);
      assert.deepEqual(f.log, ["main:hide", "main:show", "main:focus"]);
    } finally {
      f.dispose();
    }
  }

  // 5. Fullscreen mainWindow on macOS uses app.hide()/app.show() and longer Space delay
  {
    const f = setup({ main: { fullScreen: true } });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.main);
      assert.equal(result.ok, true);
      assert.equal(f.state.sourcesCalls[0].appHidden, true);
      assert.deepEqual(f.state.delays, [400]);
      assert.deepEqual(f.log, ["app:hide", "app:show", "main:show", "main:focus"]);
    } finally {
      f.dispose();
    }
  }

  // 6. Floating desktop inspiration window hides only itself and never wakes hidden/minimized mainWindow
  {
    const f = setup({ main: { visible: false, minimized: true }, desktop: { visible: true } });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.desktop);
      assert.equal(result.ok, true);
      assert.equal(f.state.sourcesCalls[0].desktopVisible, false);
      assert.equal(f.main.isVisible(), false, "hidden main window must remain hidden");
      assert.equal(f.desktop.isVisible(), true);
      assert.equal(f.desktop.focused, true);
      assert.deepEqual(f.log, [
        "desktop:hide",
        "desktop:suspend",
        "desktop:showInactive",
        "desktop:focus",
        "desktop:restore:true",
      ]);
    } finally {
      f.dispose();
    }
  }

  // 7. Both windows visible: hides both, restores non-owner without stealing focus, focuses owner
  {
    const f = setup({ main: { visible: true }, desktop: { visible: true } });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.desktop);
      assert.equal(result.ok, true);
      assert.equal(f.state.sourcesCalls[0].mainVisible, false);
      assert.equal(f.state.sourcesCalls[0].desktopVisible, false);
      assert.deepEqual(f.log, [
        "desktop:hide",
        "desktop:suspend",
        "main:hide",
        "main:showInactive",
        "desktop:showInactive",
        "desktop:focus",
        "desktop:restore:true",
      ]);
    } finally {
      f.dispose();
    }
  }

  // 8. Oversized PNG automatically falls back to JPEG (92 -> 80 -> resize -> tooLarge)
  {
    const f = setup({
      maxBytes: 100,
      sources: [
        {
          id: "screen:101",
          display_id: "101",
          thumbnail: makeThumbnail({ pngSize: 150, jpeg92Size: 80 }),
        },
      ],
    });
    try {
      const result = await f.call(CAPTURE_CHANNEL, f.main);
      assert.equal(result.ok, true);
      assert.equal(result.mimeType, "image/jpeg");
      assert.equal(result.extension, "jpg");
      assert.equal(result.bytes.byteLength, 80);
    } finally {
      f.dispose();
    }

    const fResize = setup({
      maxBytes: 100,
      sources: [
        {
          id: "screen:101",
          display_id: "101",
          thumbnail: makeThumbnail({
            pngSize: 200,
            jpeg92Size: 150,
            jpeg80Size: 120,
            resizedJpegSize: 60,
          }),
        },
      ],
    });
    try {
      const result = await fResize.call(CAPTURE_CHANNEL, fResize.main);
      assert.equal(result.ok, true);
      assert.equal(result.mimeType, "image/jpeg");
      assert.equal(result.bytes.byteLength, 60);
    } finally {
      fResize.dispose();
    }

    const fTooLarge = setup({
      maxBytes: 100,
      sources: [
        {
          id: "screen:101",
          display_id: "101",
          thumbnail: makeThumbnail({
            pngSize: 200,
            jpeg92Size: 150,
            jpeg80Size: 120,
            resizedJpegSize: 110,
          }),
        },
      ],
    });
    try {
      assert.deepEqual(await fTooLarge.call(CAPTURE_CHANNEL, fTooLarge.main), {
        ok: false,
        error: "tooLarge",
      });
    } finally {
      fTooLarge.dispose();
    }
  }

  // 9. Capture failure / empty thumbnail still restores hidden windows
  {
    const f = setup({ sourcesError: new Error("ScreenCaptureKit failure") });
    try {
      assert.deepEqual(await f.call(CAPTURE_CHANNEL, f.main), {
        ok: false,
        error: "captureFailed",
      });
      assert.equal(f.main.isVisible(), true);
      assert.equal(f.main.focused, true);
    } finally {
      f.dispose();
    }

    const fEmpty = setup({
      sources: [{ id: "screen:101", display_id: "101", thumbnail: makeThumbnail({ empty: true }) }],
    });
    try {
      assert.deepEqual(await fEmpty.call(CAPTURE_CHANNEL, fEmpty.main), {
        ok: false,
        error: "captureFailed",
      });
      assert.equal(fEmpty.main.isVisible(), true);
    } finally {
      fEmpty.dispose();
    }
  }

  // 10. Navigation during capture cancels safely while still restoring window; overlapping capture returns busy
  {
    let releaseDelay;
    const f = setup({
      onDelay: () =>
        new Promise((resolve) => {
          releaseDelay = resolve;
        }),
    });
    try {
      const first = f.call(CAPTURE_CHANNEL, f.main);
      await new Promise(setImmediate);
      assert.deepEqual(await f.call(CAPTURE_CHANNEL, f.main), { ok: false, error: "busy" });
      f.main.webContents.mainFrame = {};
      releaseDelay();
      assert.deepEqual(await first, { ok: false, error: "canceled" });
      assert.equal(f.main.isVisible(), true);
    } finally {
      f.dispose();
    }
  }

  // 11. Both preload scripts expose captureScreen and openScreenRecordingSettings over the expected IPC channels
  for (const preloadFile of ["../app/preload.js", "../app/desktop-inspiration-preload.js"]) {
    let bridge;
    const invoked = [];
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, preloadFile), "utf8"), {
      require(name) {
        assert.equal(name, "electron");
        return {
          contextBridge: {
            exposeInMainWorld(_name, api) {
              bridge = api;
            },
          },
          ipcRenderer: {
            sendSync: () => ({}),
            send() {},
            on() {},
            removeListener() {},
            invoke: (...args) => {
              invoked.push(args);
              return Promise.resolve();
            },
          },
          webUtils: { getPathForFile: () => "" },
        };
      },
      process: { platform: "darwin" },
      localStorage: {
        removeItem() {},
        setItem() {},
        getItem() {
          return null;
        },
      },
      sessionStorage: { setItem() {} },
      document: { readyState: "complete", documentElement: { classList: { add() {} } } },
    });
    assert.equal(typeof bridge.captureScreen, "function", `${preloadFile} exposes captureScreen`);
    assert.equal(
      typeof bridge.openScreenRecordingSettings,
      "function",
      `${preloadFile} exposes openScreenRecordingSettings`,
    );
    await bridge.captureScreen();
    await bridge.openScreenRecordingSettings();
    assert.deepEqual(invoked, [[CAPTURE_CHANNEL], [OPEN_SETTINGS_CHANNEL]]);
  }

  console.log(
    "PASS desktop screenshot IPC: trusted callers, macOS permission probe/denial/settings, multi-display Retina capture, window hide/restore, fullscreen app.hide, desktop printer isolation, JPEG/resize fallback, error restore, navigation cancel, concurrency guard and preloads",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
