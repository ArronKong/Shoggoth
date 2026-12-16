"use strict";
// The bridge weak-links macOS 26's NSGlassEffectView. Earlier systems keep
// the same panel and controls, with a light fallback surface in the renderer.
require("./build-companion-bridge.cjs").buildBridge("companion-glass");
