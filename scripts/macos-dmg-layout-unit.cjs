"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { layout, assertDmgBackgrounds, dmgBuildSettings } = require("./macos-dmg-layout.cjs");

const root = path.resolve(__dirname, "..");

test("approved backgrounds have complementary 1x/2x resolutions", () => {
  assertDmgBackgrounds(path.join(root, "build/dmg"));
});

test("both architectures open a single installer with no direct drag-to-replace path", () => {
  const installer = path.join(os.tmpdir(), "DMG fixture with spaces", "Install Shoggoth.app");
  const resources = path.join(root, "build/dmg");
  const settings = ["arm64", "x64"].map((arch) =>
    dmgBuildSettings({ resources, installer, arch, version: "0.8.10" }),
  );
  assert.notEqual(settings[0].title, settings[1].title);
  assert.notEqual(
    settings[0].title,
    dmgBuildSettings({ resources, installer, arch: "arm64", version: "0.8.9" }).title,
  );
  for (const config of settings) {
    assert.equal(config.window.size.width, layout.width);
    assert.equal(
      config.window.size.height - layout.titleBarHeight,
      layout.height,
      "Finder title bar must not crop the artwork",
    );
    assert.deepEqual(
      config.contents.filter((item) => item.type !== "position"),
      [
        {
          x: 320,
          y: 82,
          type: "file",
          path: path.join(resources, "Double-click to install.localized"),
          name: "Double-click to install.localized",
        },
        { x: 320, y: 264, type: "file", path: installer, name: "Install Shoggoth.app" },
      ],
    );
    assert.ok(
      config.contents.find((item) => item.path === ".background.tiff").x >
        layout.width + layout.iconSize / 2,
    );
  }
  assert.throws(
    () => dmgBuildSettings({ resources, arch: "universal" }),
    /Unsupported DMG architecture/u,
  );
  assert.throws(() => dmgBuildSettings({ resources, arch: "arm64", installer: "Shoggoth.app" }));
});

test("missing, invalid or incorrectly sized artwork stops the image build", () => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-dmg-artwork-"));
  try {
    assert.throws(() => assertDmgBackgrounds(resources), /ENOENT/u);
    fs.writeFileSync(path.join(resources, "background.png"), "not an image");
    assert.throws(() => assertDmgBackgrounds(resources), /must be a PNG/u);
    for (const name of ["background.png", "background@2x.png"]) {
      fs.copyFileSync(path.join(root, "build/dmg", name), path.join(resources, name));
    }
    const retina = fs.readFileSync(path.join(resources, "background@2x.png"));
    retina.writeUInt32BE(640, 16);
    fs.writeFileSync(path.join(resources, "background@2x.png"), retina);
    assert.throws(() => assertDmgBackgrounds(resources), /wrong width/u);
  } finally {
    fs.rmSync(resources, { recursive: true, force: true });
  }
});
