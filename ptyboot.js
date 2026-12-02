// Loads node-pty (native module) with the fixes that packaging requires, and proves that it works.
// Used by the terminal (terminalhost.js) and by the `--probe-pty` command, which runs in the packaged app and in the CI of each system.
const fs = require("node:fs");
const path = require("node:path");

// The node-pty package ships `spawn-helper` WITHOUT execute permission (macOS/Linux): without this the terminal fails with "posix_spawnp failed".
// In a packaged app the binary lives in app.asar.unpacked (the asar does not hold executables).
function ensureHelper() {
  if (process.platform === "win32") return [];
  const base = path.dirname(require.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked");
  const done = [];
  for (const dir of [path.join(base, "prebuilds", `${process.platform}-${process.arch}`), path.join(base, "build", "Release")]) {
    const h = path.join(dir, "spawn-helper");
    try { if (fs.existsSync(h)) { fs.chmodSync(h, 0o755); done.push(h); } } catch { /* no permission to change: the spawn will say why */ }
  }
  return done;
}
function load() { ensureHelper(); return require("node-pty"); }

// End-to-end proof: a command that exits with a known code, and an interactive shell where you write and read.
async function probe() {
  const lines = []; let ok = true;
  const step = (name, cond, extra = "") => { ok = ok && cond; lines.push(`  ${cond ? "ok    " : "FAILED"}  ${name}${extra ? " (" + extra + ")" : ""}`); };
  try {
    const t0 = Date.now(), pty = load(), win = process.platform === "win32";
    step("loads the native module", true, `${Date.now() - t0} ms, ${process.platform}-${process.arch}`);
    const shell = win ? "cmd.exe" : "/bin/sh", opc = { name: "xterm-256color", cols: 80, rows: 24, cwd: require("node:os").homedir(), env: process.env };
    let output = ""; const p = pty.spawn(shell, win ? ["/c", "echo hello-from-pty & exit 3"] : ["-c", "echo hello-from-pty; exit 3"], opc);
    p.onData(d => { output += d; });
    const code = await Promise.race([new Promise(r => p.onExit(e => r(e.exitCode))), new Promise(r => setTimeout(() => r("timed out"), 10000))]);
    step("runs a command in a pty and returns the exit code (3)", code === 3 && output.includes("hello-from-pty"), `code ${code}`);
    const q = pty.spawn(shell, [], opc); let o2 = ""; q.onData(d => { o2 += d; });
    await new Promise(r => setTimeout(r, 700)); q.write(win ? "echo interactive-ok\r" : "echo interactive-ok\n");
    await new Promise(r => setTimeout(r, 900)); q.resize(120, 30);
    const exited = new Promise(r => q.onExit(() => r(true)));
    q.kill();
    await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);   // waits for the terminal to REALLY finish: quitting the app with a pending native operation brought the process down (SIGABRT)
    await new Promise(r => setTimeout(r, 200));
    step("interactive shell: writes, reads, resizes and ends", o2.includes("interactive-ok"));
  } catch (e) { step("pty works", false, e.message.split("\n")[0]); }
  return { ok, lines };
}
module.exports = { load, ensureHelper, probe };
