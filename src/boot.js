// Boot loader (package.json "main"). Tiny and never replaced by a code update: changing it needs the full installer.
// In a packaged app it runs the newest valid code from userData/code/<version>/ (see docs/ARCHITECTURE.md, code updates); otherwise the bundled code.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const CU = require("./main/codeupdate.js");   // always the bundled copy: pure rules, no dependencies

const ROOT = path.join(__dirname, "..");
const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const write = (f, o) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); } catch { /* best effort: without it the bundled code still runs */ } };

function run() {
  // Only a packaged app uses the data folder; a test-only variable may point a dev run at a temp code folder.
  let dir = null;
  if (app.isPackaged) { app.setName("Ownbrowse"); dir = path.join(process.env.OWNBROWSE_DATA || app.getPath("userData"), "code"); }
  else if (process.env.OWNBROWSE_CODE_DIR) dir = path.resolve(process.env.OWNBROWSE_CODE_DIR);
  if (!dir || !fs.existsSync(dir)) return require("./main/main.js");
  const bundledVersion = read(path.join(ROOT, "package.json"))?.version;
  const inspect = v => {
    const m = read(path.join(dir, v, "code-manifest.json")), p = read(path.join(dir, v, "package.json"));
    return { ok: !!m && p?.version === v && CU.REQUIRED.every(f => fs.existsSync(path.join(dir, v, f))), electron: m?.electron };
  };
  const d = CU.chooseCode({ bundledVersion, electron: process.versions.electron, current: read(path.join(dir, "current.json")), bootState: read(path.join(dir, "boot-state.json")), inspect });
  // A command-line run (--version, --probe-pty...) never shows the interface, so it must not count as a failed start.
  const headless = process.argv.some(a => /^--(version|code-version|probe-pty|check|import|clone-interface|measure|test)$/.test(a));
  write(path.join(dir, "current.json"), d.current); if (!headless) write(path.join(dir, "boot-state.json"), d.bootState || {});
  try { for (const n of fs.readdirSync(dir)) if (!d.keep.includes(n) && n !== "current.json" && n !== "boot-state.json") fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch { /* cleanup only */ }
  if (!d.version) return require("./main/main.js");
  // The updated code has no node_modules: resolve modules (node-pty, in app.asar.unpacked too) from the bundle.
  process.env.NODE_PATH = [path.join(ROOT, "node_modules"), path.join(ROOT, "..", "app.asar.unpacked", "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
  Module._initPaths();
  globalThis.ownbrowseBoot = { dir, version: d.version };
  try { return require(path.join(dir, d.version, "src", "main", "main.js")); }
  catch (e) {   // it may have half-started (handlers registered): remember the rollback and restart clean
    console.error(`Ownbrowse: code ${d.version} failed to load, going back:`, e);
    write(path.join(dir, "current.json"), CU.rollback(d.current, d.version)); write(path.join(dir, "boot-state.json"), {});
    app.relaunch(); app.exit(0);
  }
}
if (process.argv.includes("--probe-copilot")) {
  // Chromium can keep GPU cache files in the probe's temporary profile open until exit.
  app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
  const disabled = app.commandLine.getSwitchValue("disable-features");
  app.commandLine.appendSwitch("disable-features", disabled ? disabled + ",GpuPersistentCache" : "GpuPersistentCache");
  import("./main/copilot-probe.mjs").catch(error => { console.error(error); app.exit(1); });
} else run();
