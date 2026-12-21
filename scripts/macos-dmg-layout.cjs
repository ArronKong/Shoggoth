"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Finder draws the localized installer icon. No drag target bypasses shutdown.
const layout = Object.freeze({
  width: 640,
  height: 400,
  titleBarHeight: 31,
  iconSize: 128,
  textSize: 13,
});
const guideName = "Double-click to install.localized";

function assertDmgBackgrounds(resources) {
  for (const [name, scale] of [
    ["background.png", 1],
    ["background@2x.png", 2],
  ]) {
    const data = fs.readFileSync(path.join(resources, name));
    assert.ok(
      data.length >= 33 &&
        data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
        data.toString("ascii", 12, 16) === "IHDR",
      `${name} must be a PNG image`,
    );
    assert.equal(data.readUInt32BE(16), layout.width * scale, `${name} has the wrong width`);
    assert.equal(data.readUInt32BE(20), layout.height * scale, `${name} has the wrong height`);
  }
}

function dmgBuildSettings({ resources, installer, arch, version }) {
  assert.ok(["arm64", "x64"].includes(arch), "Unsupported DMG architecture");
  assert.equal(path.basename(installer), "Install Shoggoth.app");
  assert.match(version, /^\d+\.\d+\.\d+$/u);
  assertDmgBackgrounds(resources);
  return {
    // Finder can resolve the background alias against an older mounted DMG
    // with the same volume name, showing its baked-in instructions.
    title: `Shoggoth ${version} ${arch}`,
    format: "UDZO",
    filesystem: "HFS+",
    background: path.join(resources, "background.png"),
    // dmgbuild combines the original 1x/2x PNGs into a 72/144 dpi TIFF.
    // Finder's saved bounds include its title bar. Reserve 31 points (verified
    // in Finder on macOS 26) so none of the 400-point artwork is cropped.
    window: {
      position: { x: 200, y: 200 },
      size: { width: layout.width, height: layout.height + layout.titleBarHeight },
    },
    "icon-size": layout.iconSize,
    "text-size": layout.textSize,
    contents: [
      // Finder places the caption beneath each icon. The guide's clear icon
      // leaves the background logo visible and its own text on a separate row.
      { x: 320, y: 82, type: "file", path: path.join(resources, guideName), name: guideName },
      { x: 320, y: 264, type: "file", path: installer, name: "Install Shoggoth.app" },
      // Keep Finder's own background resource away from the instructions
      // even for users who have enabled Show Hidden Files.
      { x: 820, y: 223, type: "position", path: ".background.tiff" },
    ],
  };
}

module.exports = { layout, guideName, assertDmgBackgrounds, dmgBuildSettings };
