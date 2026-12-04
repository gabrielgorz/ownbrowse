// Resolve from the Electron application's immutable root, not from the active overlay.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { target, validRuntime } = require("./codeprotocol.js");

function readRuntime() {
  try {
    const identity = app.isPackaged
      ? JSON.parse(fs.readFileSync(path.join(process.resourcesPath, "runtime-identity.json"), "utf8"))
      : require(path.join(app.getAppPath(), "scripts/runtime-identity.js")).identity(app.getAppPath());
    const runtime = { electron: process.versions.electron, abi: process.versions.modules, target, identity };
    return validRuntime(runtime) ? Object.freeze(runtime) : null;
  } catch { return null; }
}
module.exports = readRuntime();
