// Boot loader (package.json "main"). Tiny and never replaced by a code update: changing it needs the full installer.
// In a packaged app it runs the newest valid code from userData/code/<version>/ (see docs/ARCHITECTURE.md, code updates); otherwise the bundled code.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const runtime = require("./main/bundled-runtime.js");
const { pathToFileURL } = require("node:url");
const CU = require("./main/codeupdate.js");   // always the bundled copy: pure rules, no dependencies

function load(root) {
  if (!process.argv.includes("--probe-copilot")) return require(path.join(root, "src/main/main.js"));
  app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
  const disabled = app.commandLine.getSwitchValue("disable-features");
  app.commandLine.appendSwitch("disable-features", disabled ? disabled + ",GpuPersistentCache" : "GpuPersistentCache");
  return import(pathToFileURL(path.join(root, "src/main/copilot-probe.mjs")).href).catch(error => { console.error(error); app.exit(1); });
}

const ROOT = path.join(__dirname, "..");
const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const write = (f, o) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(o)); fs.renameSync(f + ".tmp", f); return true; } catch { return false; } };

function run() {
  // Only a packaged app uses the data folder; a test-only variable may point a dev run at a temp code folder.
  if (app.isPackaged && process.argv.includes("--runtime-contract")) {
    if (runtime) console.log(JSON.stringify(runtime));
    return app.exit(runtime ? 0 : 1);
  }
  let dir = null;
  if (app.isPackaged) { app.setName("Ownbrowse"); dir = path.join(process.env.OWNBROWSE_DATA || app.getPath("userData"), "code"); }
  else if (process.env.OWNBROWSE_CODE_DIR) dir = path.resolve(process.env.OWNBROWSE_CODE_DIR);
  if (!dir || !fs.existsSync(dir)) return load(ROOT);
  const bundledVersion = read(path.join(ROOT, "package.json"))?.version;
  const inspect = v => {
    try {
      const root = path.join(dir, v), m = CU.readManifest(read(path.join(root, "code-v2-manifest.json")));
      const p = read(path.join(root, "package.json"));
      return { ok: m?.version === v && p?.version === v && CU.REQUIRED.every(f => fs.lstatSync(path.join(root, f)).isFile()), runtime: m?.runtime };
    } catch { return null; }
  };
  const d = CU.chooseCode({ bundledVersion, runtime, current: read(path.join(dir, "current.json")), bootState: read(path.join(dir, "boot-state.json")), inspect });
  // A command-line run (--version, --probe-pty...) never shows the interface, so it must not count as a failed start.
  const headless = process.argv.some(a => /^--(version|code-version|probe-pty|probe-copilot|check|import|clone-interface|measure|test)$/.test(a));
  const saved = write(path.join(dir, "current.json"), d.current);
  if (!saved || (!headless && !write(path.join(dir, "boot-state.json"), d.bootState || {}))) return load(ROOT);
  try { for (const n of fs.readdirSync(dir)) if (!d.keep.includes(n) && n !== "current.json" && n !== "boot-state.json") fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch { /* cleanup only */ }
  if (!d.version) return load(ROOT);
  globalThis.ownbrowseBoot = { dir, version: d.version };
  try { return load(path.join(dir, d.version)); }
  catch (e) {   // it may have half-started (handlers registered): remember the rollback and restart clean
    console.error(`Ownbrowse: code ${d.version} failed to load, going back:`, e);
    if (!write(path.join(dir, "current.json"), CU.rollback(d.current, d.version))) return app.exit(1);
    write(path.join(dir, "boot-state.json"), {});
    app.relaunch(); app.exit(0);
  }
}
run();
