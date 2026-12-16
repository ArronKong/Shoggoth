"use strict";
// Run manually with Electron after build-secret-media.cjs. No permission
// requests, window inventory, desktop capture, model, or image files.
const assert = require("node:assert/strict");
const { app, BrowserWindow, systemPreferences, nativeImage } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { requestFrame } = require("../app/desktop-companion-controller");
const { SecretMediaMediator } = require("../app/agent-service/secret-media-mediator");

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "sg-companion-native-")));
app.setName("Companion local test");
app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(async () => {
    // A separate process owns the fixture because the native picker excludes
    // the calling Electron application's own windows.
    if (process.argv.includes("--fixture-source")) {
      const view = new BrowserWindow({
        frame: false,
        show: false,
        width: 460,
        height: 240,
        backgroundColor: "#288459",
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
      });
      await view.loadURL(
        "data:text/html;charset=utf-8," +
          encodeURIComponent(
            "<title>旅行清单</title><style>body{background:#288459;color:white;font:32px system-ui;text-align:center;padding-top:60px}</style>Companion local test<p>杭州</p>",
          ),
      );
      view.showInactive();
      setTimeout(
        () =>
          process.send({
            id: "window:" + view.getMediaSourceId().split(":")[1] + ":" + process.pid,
          }),
        500,
      );
      process.on("disconnect", () => app.exit(0));
      setTimeout(() => app.exit(0), 30_000);
      return;
    }
    if (systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      console.log("SKIP ScreenCaptureKit test: no pre-existing screen access");
      app.exit(0);
      return;
    }
    const probe = spawn(process.execPath, [__filename, "--fixture-source"], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    try {
      const { id } = await new Promise((resolve, reject) => {
        probe.once("message", resolve);
        probe.once("error", reject);
        probe.once("exit", () => reject(new Error("Test window closed")));
      });
      assert.match(id, /^window:\d+:\d+$/);
      assert.equal(id.split(":")[2], String(probe.pid));
      const binary = path.resolve(__dirname, "../.vendor/local-media/shoggoth-secret-media");
      const frame = await requestFrame(binary, {
        action: "capture",
        id,
        resolveTarget: true,
        locate: "杭州",
      });
      assert.equal(frame.focus?.pid, probe.pid);
      assert.equal(frame.focus?.windowId, Number(id.split(":")[1]));
      assert.equal(frame.windows?.length, 1);
      assert.equal(frame.windows[0].title, "旅行清单");
      assert.ok(
        frame.labelPoint &&
          Math.abs(frame.labelPoint[0] - frame.frame[0] - 230) < 35 &&
          Math.abs(frame.labelPoint[1] - frame.frame[1] - 158) < 35,
        "Expected local OCR at the input text",
      );
      assert.deepEqual(frame.frame.slice(2), [460, 240]);
      const image = nativeImage.createFromBuffer(Buffer.from(frame.data, "base64"));
      const { width, height } = image.getSize();
      const offset = 4 * (Math.floor(height / 4) * width + Math.floor(width / 4));
      const [b, g, r] = image.toBitmap().slice(offset, offset + 3);
      assert.ok(g > r + 30 && g > b + 15);
      const media = new SecretMediaMediator({
        binary,
        secrets: { projectText: (_, text) => text },
      });
      const safe = await media.projectInline(
        { profileId: "fixture", sessionId: "screen_companion:test" },
        { mimeType: "image/jpeg", data: frame.data },
        { maxImageBytes: 768 * 1024 },
      );
      assert.match(safe.text, /Companion/i);
      assert.ok(safe.data.length <= 768 * 1024);
      const missing = await requestFrame(binary, {
        action: "capture",
        id,
        resolveTarget: true,
        locate: "上海",
      });
      assert.equal(missing.labelPoint, undefined);
      console.log(
        "PASS ScreenCaptureKit single fixture, visible title, Vision match and absent label",
        width,
        height,
        safe.mimeType,
      );
    } finally {
      if (probe.connected) probe.disconnect();
    }
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
