// Exercise the actual packaged boot loader with a generated v2 overlay. No credentials
// or model calls. The interface selftest separately covers the download/install path.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const CU = require("../src/main/codeupdate.js");
const { manifestName } = require("../src/main/codeprotocol.js");
const { pack } = require("./pack-code.js");

const root = path.join(__dirname, ".."), dist = path.join(root, "dist");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-overlay-smoke-"));
const data = path.join(temp, "profile"), code = path.join(data, "code");
const config = path.join(temp, "config");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OWNBROWSE_|NODE_|ELECTRON_|COPILOT_|GH_|GITHUB_|.*TOKEN)/i.test(key)));
Object.assign(env, { HOME: temp, USERPROFILE: temp, XDG_CONFIG_HOME: temp, OWNBROWSE_DATA: data, OWNBROWSE_HOME: config });

function executable() {
  const entries = fs.readdirSync(dist);
  const dir = entries.find(name => process.platform === "darwin" ? /^mac(?:-arm64)?$/.test(name)
    : process.platform === "win32" ? /^win(?:-arm64)?-unpacked$/.test(name) : /^linux(?:-arm64)?-unpacked$/.test(name));
  assert.ok(dir, "Missing packaged app in dist");
  return path.join(dist, dir, process.platform === "darwin" ? "Ownbrowse.app/Contents/MacOS/Ownbrowse"
    : process.platform === "win32" ? "Ownbrowse.exe" : "ownbrowse");
}
function run(exe, flag) {
  const { status, stdout, stderr, error } = cp.spawnSync(exe, [flag, "--disable-background-networking",
    ...(process.platform === "linux" ? ["--no-sandbox"] : [])], { cwd: temp, env, encoding: "utf8", timeout: 60000 });
  if (error) throw error;
  assert.equal(status, 0, `${flag}: ${stdout}\n${stderr}`);
  return stdout.trim();
}

try {
  const exe = executable(), runtime = JSON.parse(run(exe, "--runtime-contract")), bundledVersion = require("../package.json").version;
  assert.equal(run(exe, "--version"), bundledVersion);
  const version = "999999.0.0", m = pack(root, temp, runtime, version), overlay = path.join(code, version);
  const pointer = path.join(code, "current.json"), manifest = path.join(overlay, "code-v2-manifest.json");
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  function stage() {
    for (const { name, data } of CU.readTar(CU.gunzip(fs.readFileSync(path.join(temp, m.file))))) {
      const file = path.join(overlay, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    fs.copyFileSync(path.join(temp, manifestName(runtime.target)), manifest);
    write(pointer, { version });
  }
  stage();
  assert.equal(run(exe, "--version"), version);
  const pty = run(exe, "--probe-pty"), copilot = run(exe, "--probe-copilot");
  assert.match(pty, /overlay 999999\.0\.0/);
  assert.match(pty, /^OK$/m);
  assert.match(copilot, /no model call; overlay 999999\.0\.0/);
  console.log(pty);
  console.log(copilot);
  write(manifest, { ...m, runtime: { ...runtime, identity: "0".repeat(64) } });
  function rolledBack() {
    assert.equal(run(exe, "--version"), bundledVersion);
    assert.ok(JSON.parse(fs.readFileSync(pointer, "utf8")).badVersions.includes(version));
    assert.ok(!fs.existsSync(overlay));
  }
  rolledBack();
  stage();
  fs.unlinkSync(path.join(overlay, CU.XTERM[0]));
  rolledBack();
  console.log("Packaged v2 overlay and incompatible/incomplete overlay rollback verified.");
  if (process.argv[2]) pack(root, path.resolve(process.argv[2]), runtime);
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
