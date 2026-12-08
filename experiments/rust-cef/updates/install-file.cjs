const { constants } = require("node:fs");
const { link, lstat, mkdtemp, open, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { matchesFormat } = require("./rules.cjs");
const { maxPackageBytes } = require("./packages.cjs");

function destination(directory, name) {
  if (!path.isAbsolute(directory) || !name || name !== path.basename(name)) throw Error("Invalid installer destination");
  return path.join(directory, name);
}

async function readInstaller(file, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxPackageBytes || !(await lstat(file)).isFile()) throw Error("Invalid installer");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== size) throw Error("Installer size changed");
    const bytes = Buffer.allocUnsafe(size);
    let position = 0;
    while (position < size) {
      const { bytesRead } = await handle.read(bytes, position, size - position, position);
      if (!bytesRead) throw Error("Incomplete installer");
      position += bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

async function saveVerified(directory, name, bytes) {
  const final = destination(directory, name);
  const staging = await mkdtemp(path.join(directory, ".download-"));
  try {
    const file = path.join(staging, "verified");
    await writeFile(file, bytes, { flag: "wx", mode: 0o600, flush: true });
    try { await link(file, final); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = await readInstaller(final, bytes.length).catch(() => null);
      if (!existing?.equals(bytes)) throw error;
    }
  } finally { await rm(staging, { recursive: true, force: true }); }
}

function launch(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

async function verifiedHandoff(directory, candidate, mode, start = launch) {
  const { file, size, type, sha256, platform } = candidate;
  if (platform !== process.platform || !["open", "reveal"].includes(mode) ||
      !(await lstat(directory)).isDirectory()) throw Error("Unexpected installer target");
  const bytes = await readInstaller(destination(directory, file), size);
  if (!matchesFormat(type, bytes) || createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error("Installer changed");
  if (mode === "reveal" || platform === "linux") {
    const program = { darwin: "/usr/bin/open", linux: "/usr/bin/xdg-open" }[platform] ??
      path.join(process.env.SystemRoot, "explorer.exe");
    return start(program, [directory]);
  }
  // Give the OS a private copy of the verified bytes, independent of the retained download.
  const staging = await mkdtemp(path.join(tmpdir(), "ownbrowse-installer-"));
  try {
    const copy = destination(staging, file);
    await writeFile(copy, bytes, { flag: "wx", mode: 0o600, flush: true });
    if (platform === "darwin" && type === "dmg") return await start("/usr/bin/open", [copy]);
    if (platform === "win32" && type === "exe") return await start(copy, []);
    throw Error("Unsupported installer");
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { saveVerified, verifiedHandoff };
