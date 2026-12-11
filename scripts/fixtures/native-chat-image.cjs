const fs = require("node:fs");
const path = require("node:path");
module.exports = function nativeChatImage(directory) {
  // A 128px image exercises native OCR, which rejects 1px fixtures.
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAA+UlEQVR4nO3RQQ0AIAzAwDnAJGKRhYw9ekkFNLk592mxWT+IBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtPrcixJMUdieDAAAAAElFTkSuQmCC";
  const file = path.join(directory, "中文 图片.png");
  fs.writeFileSync(file, Buffer.from(data, "base64"), { mode: 0o600 });
  return { path: file, mimeType: "image/png", data };
};
