"use strict";
/**
 * Re-sync the vendored Jarvis package from its source of truth
 * (~/workspace/jarvis/jarvis) into jarvis-core/jarvis. The vendored
 * copy is never edited by hand — change Jarvis in its own repo, run
 * its tests there, then run this. See jarvis-core/README.md.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const source = path.join(os.homedir(), "workspace", "jarvis", "jarvis");
const target = path.join(__dirname, "..", "jarvis-core", "jarvis");

if (!fs.existsSync(source)) {
  console.error(`sync-jarvis-core: source package not found: ${source}`);
  process.exit(1);
}

fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(source, target, {
  recursive: true,
  filter: (src) => !src.includes("__pycache__") && !src.endsWith(".pyc"),
});
const files = fs.readdirSync(target).filter((f) => f.endsWith(".py"));
console.log(`sync-jarvis-core: vendored ${files.length} python files from ${source}`);
