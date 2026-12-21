"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { BG_STATES } = require("../app/desktop-assets");

const dist = "app/manage-ui/dist";
const background = "glass-bg.mp4";

// The eight URLs are independent fallback/blacklist keys in immersiveBg.ts.
// Turn only byte-identical placeholders into internal ASAR links. A replacement
// video automatically stays in the regular Vite file set on the next build.
function sharedVideos(root) {
  const read = (name) => {
    const file = path.join(root, dist, name);
    if (!fs.lstatSync(file).isFile()) throw new Error(`Expected a regular video: ${name}`);
    return fs.readFileSync(file);
  };
  const original = read(background);
  return Array.from(BG_STATES, (phase) => `immersive/${phase}.mp4`).filter((name) =>
    original.equals(read(name)),
  );
}

// Run before ASAR integrity and signing. Keep the build output untouched so
// source parity still checks every URL against its original Vite bytes.
exports.default = async function packageBackgrounds({ packager }) {
  const { files } = packager.config;
  // Builder can reuse this normalized configuration for both architectures.
  if (files.some((set) => set.to === dist)) return;
  const aliases = sharedVideos(packager.projectDir);
  if (!aliases.length) return;
  const root = files.find((set) => !set.from && !set.to && set.filter?.includes("app/**/*"));
  if (!root) throw new Error("Missing application file set for immersive backgrounds");
  const stage = await packager.info.tempDirManager.createTempDir({ prefix: "immersive" });
  fs.mkdirSync(path.join(stage, "immersive"));
  fs.copyFileSync(path.join(packager.projectDir, dist, background), path.join(stage, background));
  for (const name of aliases) fs.symlinkSync(`../${background}`, path.join(stage, name));
  root.filter.push(...[background, ...aliases].map((name) => `!${dist}/${name}`));
  files.push({ from: stage, to: dist, filter: [background, ...aliases] });
};

// Check the physical layout as well as the logical files. Source parity alone
// cannot distinguish the original nine copies from eight links and one file.
exports.verifyPackagedBackgrounds = function verifyPackagedBackgrounds(archive) {
  const asar = require("@electron/asar");
  const target = `${dist}/${background}`;
  const original = asar.statFile(archive, target, false);
  if (!original.integrity?.hash || original.unpacked) throw new Error(`Missing packed ${target}`);
  for (const phase of BG_STATES) {
    const name = `${dist}/immersive/${phase}.mp4`;
    const video = asar.statFile(archive, name, false);
    if (video.link === target) continue;
    if (!video.integrity?.hash || video.integrity.hash === original.integrity.hash) {
      throw new Error(`Invalid or duplicate packaged background: ${name}`);
    }
  }
};
