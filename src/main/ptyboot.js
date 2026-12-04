// Loads node-pty (native module) with the fixes that packaging requires, and proves that it works.
// Used by the terminal (terminalhost.js) and by the `--probe-pty` command, which runs in the packaged app and in the CI of each system.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const bundledRequire = require("node:module").createRequire(path.join(require("electron").app.getAppPath(), "package.json"));

// The node-pty package ships `spawn-helper` WITHOUT execute permission (macOS/Linux): without this the terminal fails with "posix_spawnp failed".
// In a packaged app the binary lives in app.asar.unpacked (the asar does not hold executables).
function ensureHelper() {
  if (process.platform === "win32") return [];
  const base = path.dirname(bundledRequire.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked");
  const done = [];
  for (const dir of [path.join(base, "prebuilds", `${process.platform}-${process.arch}`), path.join(base, "build", "Release")]) {
    const h = path.join(dir, "spawn-helper");
    try { if (fs.existsSync(h)) { fs.chmodSync(h, 0o755); done.push(h); } } catch { /* no permission to change: the spawn will say why */ }
  }
  return done;
}
function load() { ensureHelper(); return bundledRequire("node-pty"); }

const starting = new WeakMap();
function spawn(file, args, options, onData) {
  if (process.platform === "win32") {
    const proc = load().spawn(file, args, options);
    proc.onData(onData);
    return proc;
  }
  // macOS spawn-helper acquires the controlling terminal after native spawn returns.
  // The first byte comes from our launcher, before any approved program can emit output.
  const launch = 'printf "\\001" && exec "$@"';
  // Linux node-pty's forkpty leaves older masters inheritable, preventing hangup until the newer shell exits.
  const linux = process.platform === "linux";
  const closeInherited = 'shopt -s failglob; for entry in /proc/self/fd/*; do fd=${entry##*/}; if ((fd > 2)); then exec {fd}>&-; fi; done; ';
  const proc = load().spawn(linux ? "/bin/bash" : "/bin/sh",
    [...(linux ? ["-p"] : []), "-c", (linux ? closeInherited : "") + launch, "ownbrowse-pty", file, ...args], options);
  starting.set(proc, new Promise(resolve => {
    proc.onData(data => {
      if (starting.has(proc) && data.startsWith("\x01")) {
        starting.delete(proc);
        resolve();
        data = data.slice(1);
      }
      if (data) onData(data);
    });
    proc.onExit(() => { starting.delete(proc); resolve(); });
  }));
  return proc;
}

async function hangup(proc, exited) {
  if (starting.has(proc)) {
    let timer;
    try {
      await Promise.race([starting.get(proc), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("PTY did not start")), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }
  if (exited()) return;
  // shortcut: node-pty 1.1 has no public close-master-only API; replace when upstream exposes one.
  // destroy() also signals a numeric PID after close. Close only the owned master stream.
  const { _socket: master, _writeStream: writer } = proc;
  if (!master || !writer?._writeQueue || writer._writeQueue.length) throw new Error("PTY master unavailable or input still pending");
  master.destroy();
}

// End-to-end proof: a command that exits with a known code, and an interactive shell where you write and read.
async function probe() {
  const lines = []; let ok = true;
  const step = (name, cond, extra = "") => { ok = ok && cond; lines.push(`  ${cond ? "ok    " : tr("FAILED")}  ${name}${extra ? " (" + extra + ")" : ""}`); };
  try {
    const t0 = Date.now(), win = process.platform === "win32";
    load();
    step(tr("loads the native module"), true, `${Date.now() - t0} ms, ${process.platform}-${process.arch}`);
    const shell = win ? "cmd.exe" : "/bin/sh", opc = { name: "xterm-256color", cols: 80, rows: 24, cwd: require("node:os").homedir(), env: process.env };
    let output = ""; const p = spawn(shell, win ? ["/c", tr("echo hello-from-pty & exit 3")] : ["-c", tr("echo hello-from-pty; exit 3")], opc, d => { output += d; });
    const code = await Promise.race([new Promise(r => p.onExit(e => r(e.exitCode))), new Promise(r => setTimeout(() => r(tr("timed out")), 10000))]);
    step(tr("runs a command in a pty and returns the exit code (3)"), code === 3 && output.includes("hello-from-pty"), tr("code {0}", code));
    let o2 = ""; const q = spawn(shell, [], opc, d => { o2 += d; });
    await new Promise(r => setTimeout(r, 700)); q.write(win ? tr("echo interactive-ok\r") : tr("echo interactive-ok\n"));
    await new Promise(r => setTimeout(r, 900)); q.resize(120, 30);
    let ended = false; const exited = new Promise(r => q.onExit(() => { ended = true; r(true); }));
    if (win) q.kill();
    else await hangup(q, () => ended);
    await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);   // waits for the terminal to REALLY finish: quitting the app with a pending native operation brought the process down (SIGABRT)
    await new Promise(r => setTimeout(r, 200));
    step(tr("interactive shell: writes, reads, resizes and ends"), (win || ended) && o2.includes("interactive-ok"));
  } catch (e) { step(tr("pty works"), false, e.message.split("\n")[0]); }
  return { ok, lines };
}
module.exports = { load, ensureHelper, spawn, hangup, probe };
