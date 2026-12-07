// Asking the AI agent for a change: approve the command, take the snapshot, run, compare and undo.
// The pure rules (prompt, command, diff) live in agent.js (tested). What depends on disk and processes goes here.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const A = require("./agent.js");
const TM = require("./terminals.js");
const S = require("./seals.js");

const MAX_FILES = 5000, MAX_BYTES = 50 * 1024 * 1024, MAX_TIME_MS = 5 * 60 * 1000, MAX_OUTPUT = 200 * 1024, KEEP = 20;

module.exports = function createAgent({ CONFIG, DATA_DIR, TEST_MODE, key, cloneInterface, preferred, fromShell, ipcMain = fromShell && require("electron").ipcMain }) {
  const AGENT_APPROVAL_FILE = path.join(DATA_DIR, "agent.json"), CHANGES_DIR = path.join(DATA_DIR, "changes");   // OUTSIDE the config folder, where the agent writes
  const pendingMap = new Map(); let nextPending = 1, running = null;

  // ------------------------------------------------------------ find the agent
  function isExecutable(filePath) { try { const st = fs.statSync(filePath); return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0); } catch { return false; } }
  function findAgent() {
    const pref = typeof preferred === "function" ? preferred() : "auto";
    if (TEST_MODE) {
      if (pref === "copilot") return process.env.OWNBROWSE_FAKE_COPILOT ? { agent: "copilot", pathStr: process.env.OWNBROWSE_FAKE_COPILOT } : null;
      return process.env.OWNBROWSE_FAKE_AGENT ? { agent: "fake", pathStr: process.env.OWNBROWSE_FAKE_AGENT } : null;
    }
    const ids = A.AGENT_IDS.includes(pref) ? [pref] : A.AUTO_AGENT_IDS;
    for (const id of ids) {
      if (id === "copilot" && process.platform === "win32") {
        const pathStr = TM.resolveWindowsProgram("copilot", { arch: process.arch, env: process.env, exists: isExecutable });
        if (pathStr) return { agent: id, pathStr };
        continue;
      }
      const names = A.AGENTS[id].names.map(n => process.platform === "win32" ? n + ".exe" : n);   // .cmd/.bat would need a shell: refused on purpose
      for (const dir of (process.env.PATH || "").split(path.delimiter)) for (const n of names) { const c = path.join(dir, n); if (path.isAbsolute(c) && isExecutable(c)) return { agent: id, pathStr: c }; }
      if (process.platform !== "win32") {   // an app opened from Finder does not inherit the terminal's PATH (nvm, global npm): ask the login shell
        try {
          const name = A.AGENTS[id].names[0];
          const command = id === "copilot" ? `command -v ${name} && printf '%s\\n' "$PATH"` : `command -v ${name}`;
          const lines = execFileSync(process.env.SHELL || "/bin/zsh", ["-lic", command], { timeout: 6000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd().split("\n");
          const loginPath = id === "copilot" ? lines.pop() : undefined, pathStr = lines.pop();
          if (path.isAbsolute(pathStr || "") && isExecutable(pathStr)) return { agent: id, pathStr, ...(loginPath ? { loginPath } : {}) };
        } catch { /* no login shell or not installed */ }
      }
    }
    return null;
  }
  const labelOf = agent => agent === "fake" ? tr("test agent") : A.AGENTS[agent]?.label || agent;
  // What will be run: the program and its arguments. The fake agent (test only) runs as a Node script inside Electron itself.
  const howToRun = approvedEntries => TEST_MODE && approvedEntries.agent === "copilot"
    ? { cmd: process.execPath, args: [approvedEntries.pathStr, ...A.argvFor("copilot", CONFIG)], env: { ELECTRON_RUN_AS_NODE: "1" } }
    : approvedEntries.agent === "fake" ? { cmd: process.execPath, args: [approvedEntries.pathStr], env: { ELECTRON_RUN_AS_NODE: "1" } } : { cmd: approvedEntries.pathStr, args: A.argvFor(approvedEntries.agent, CONFIG), env: approvedEntries.agent === "copilot" && approvedEntries.loginPath ? { PATH: approvedEntries.loginPath } : {} };
  const visible = approvedEntries => approvedEntries.agent === "fake" ? tr("{0} {1}   (test agent)", process.execPath, approvedEntries.pathStr) : A.visibleCommand(approvedEntries.pathStr, approvedEntries.agent, CONFIG);

  // ------------------------------------------------------------ approval (sealed: the agent cannot forge it)
  const approvalBody = a => ({ version: 1, agent: a.agent, pathStr: a.pathStr, argv: a.agent === "fake" ? [] : A.argvFor(a.agent, CONFIG), ...(a.agent === "copilot" ? { cwd: CONFIG, env: A.COPILOT_ENV, ...(a.loginPath ? { loginPath: a.loginPath } : {}) } : {}) });
  function readApproval() {
    try {
      const r = JSON.parse(fs.readFileSync(AGENT_APPROVAL_FILE, "utf8"));
      if (!r || typeof r.pathStr !== "string" || ![...A.AGENT_IDS, "fake"].includes(r.agent)) return null;
      if (!S.verify(key(), approvalBody(r), r.sealValue)) return null;                        // edited outside the browser, or the command changed (argv)
      if (!isExecutable(r.pathStr) && r.agent !== "fake") return null;
      if (r.agent === "fake" && !TEST_MODE) return null;
      const pref = typeof preferred === "function" ? preferred() : "auto"; if (A.AGENT_IDS.includes(pref) && r.agent !== pref) return null;   // the person chose another program: it needs its own approval
      if (r.agent === "copilot" && (pref !== "copilot" || (TEST_MODE && r.pathStr !== process.env.OWNBROWSE_FAKE_COPILOT))) return null;
      return r;
    } catch { return null; }
  }
  function state() {
    const approvedEntries = readApproval(); if (approvedEntries) return { approved: true, agent: labelOf(approvedEntries.agent), command: visible(approvedEntries) };
    const found = findAgent(); return { approved: false, available: !!found, agent: found ? labelOf(found.agent) : null };
  }
  function prepare() {
    const found = findAgent(); if (!found) throw new Error(tr("I could not find a supported AI program on this computer. Install one and sign in; then try again"));
    if (/\.(cmd|bat)$/i.test(found.pathStr)) throw new Error(tr("this program needs a shell to run; use claude.exe"));
    const id = nextPending++; pendingMap.set(id, found);
    return { id, agent: labelOf(found.agent), copilot: found.agent === "copilot", experimental: !!A.AGENTS[found.agent]?.experimental, command: visible(found), folder: CONFIG };
  }
  function approve(id) {
    const p = pendingMap.get(id); pendingMap.delete(id); if (!p) throw new Error(tr("the approval expired: ask again"));
    const now = findAgent(); if (!now || now.pathStr !== p.pathStr || now.agent !== p.agent || now.loginPath !== p.loginPath) throw new Error(tr("the program moved since you read it: ask again"));   // no race between reading and approving
    const body = approvalBody(p), k = key(); if (!S.keyOk(k)) throw new Error(tr("no seal key"));
    fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(AGENT_APPROVAL_FILE, JSON.stringify({ ...body, approvedAt: Date.now(), sealValue: S.seal(k, body) }, null, 2));
  }

  // ------------------------------------------------------------ snapshot of the user layer (files + hash), kept OUTSIDE the config folder
  function takeSnapshot() {
    const list = {}; let n = 0, bytes = 0;
    const walk = (abs) => {
      let st; try { st = fs.lstatSync(abs); } catch { return; }
      if (st.isSymbolicLink()) return;                                                   // symbolic link: neither follows nor keeps
      if (st.isDirectory()) { for (const e of fs.readdirSync(abs)) if (!A.IGNORED.includes(e)) walk(path.join(abs, e)); return; }
      if (!st.isFile()) return;
      if (++n > MAX_FILES || (bytes += st.size) > MAX_BYTES) throw new Error(tr("your customization folder is too big for the undo (more than 5000 files or 50 MB)"));
      const rel = A.safeRel(CONFIG, abs); if (rel) list[rel] = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
    };
    for (const name of A.USER_LAYER) walk(path.join(CONFIG, name));
    return list;
  }
  function copySnapshot(list, destination) {
    for (const rel of Object.keys(list)) { const from = path.join(CONFIG, rel), to = path.join(destination, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); }
  }
  function prune() {
    try { const ids = fs.readdirSync(CHANGES_DIR).filter(n => /^\d+$/.test(n)).sort(); for (const oldOne of ids.slice(0, Math.max(0, ids.length - KEEP))) fs.rmSync(path.join(CHANGES_DIR, oldOne), { recursive: true, force: true }); } catch { /* nothing to prune */ }
  }

  // ------------------------------------------------------------ ask
  async function askFor(text, opts = {}) {
    if (running) throw new Error(tr("a request is already running: wait or cancel"));
    const v = A.validateRequest(text); if (v.error) throw new Error(v.error);
    const approvedEntries = readApproval(); if (!approvedEntries) return { needsApproval: true };
    fs.mkdirSync(CONFIG, { recursive: true });
    const followUps = A.cleanFollowUps(opts.followUps);
    const id = String(Date.now()), dir = path.join(CHANGES_DIR, id), before = takeSnapshot();
    fs.mkdirSync(path.join(dir, "before"), { recursive: true }); copySnapshot(before, path.join(dir, "before"));
    if (opts.cloneFirst && typeof cloneInterface === "function") { try { fs.rmdirSync(path.join(CONFIG, "interface")); } catch { /* absent, or not empty: then it is not ours to touch */ } try { cloneInterface(); } catch (e) { if (!/already exists/.test(e.message)) throw e; } }   // the person agreed in the box; it is inside the snapshot window, so Undo takes the copy away
    const r = howToRun(approvedEntries), runState = { cancelled: false, overflowed: false, proc: null }; running = runState;
    try {
      const output = await new Promise((ok, failure) => {
        const proc = spawn(r.cmd, r.args, { cwd: CONFIG, env: { ...(approvedEntries.agent === "copilot" ? A.copilotEnv(process.env) : process.env), ...r.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }); runState.proc = proc;
        let out = "", err = "";
        const accumulate = (target, d) => (target + d.toString("utf8")).slice(-MAX_OUTPUT);
        proc.stdout.on("data", d => { out = accumulate(out, d); }); proc.stderr.on("data", d => { err = accumulate(err, d); });
        const clock = setTimeout(() => { runState.overflowed = true; kill(proc); }, MAX_TIME_MS);
        proc.on("error", e => { clearTimeout(clock); failure(new Error(tr("I could not start the agent: {0}", e.message))); });
        proc.on("close", code => { clearTimeout(clock); ok({ out, err, code }); });
        proc.stdin.on("error", () => { /* the agent closed the input before reading everything */ });
        proc.stdin.end(A.buildPrompt(v.request, followUps));                                       // the request goes through standard input, never as an argument
      });
      const after = takeSnapshot(), diff = A.diffSnapshots(before, after);
      fs.mkdirSync(path.join(dir, "after"), { recursive: true }); copySnapshot(after, path.join(dir, "after"));
      const onChanged = A.onChanged(diff), failed = output.code !== 0 || runState.overflowed || runState.cancelled;
      const result = { id, request: v.request, when: Date.now(), code: output.code, cancelled: runState.cancelled, overflowed: runState.overflowed, diff, undone: false };
      fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2)); prune();
      const reason = runState.cancelled ? "cancelled" : runState.overflowed ? tr("went over 5 minutes and was stopped") : output.code !== 0 ? (output.err.trim().split("\n").pop() || tr("the agent finished with an error ({0})", output.code)) : null;
      const signal = !failed && !onChanged ? A.parseSignal(output.out) : { text: output.out.trim() };   // a question / a clone request only counts when nothing was changed
      return { id, ok: !failed || onChanged, failed, reason, output: signal.text.slice(0, 4000), question: signal.question || null, needsClone: signal.needsClone || null, diff, plugins: A.newPlugins(diff).map(pid => ({ id: pid, pathStr: path.join(CONFIG, "my-plugins", pid) })), canUndo: onChanged };
    } finally { running = null; }
  }
  function kill(proc) { try { proc.kill("SIGTERM"); } catch { /* already exited */ } setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* already exited */ } }, 3000); }
  function cancel() { if (!running?.proc) return false; running.cancelled = true; kill(running.proc); return true; }

  // ------------------------------------------------------------ undo: puts the user layer back to what it was BEFORE, deleting nothing (what is left over goes to a folder next to it)
  function undo(id) {
    if (typeof id !== "string" || !/^\d{10,16}$/.test(id)) throw new Error(tr("unknown change"));
    if (running) throw new Error(tr("wait for the request to finish"));
    const dir = path.join(CHANGES_DIR, id), dirBefore = path.join(dir, "before");
    if (!fs.existsSync(dirBefore)) throw new Error(tr("I do not have the snapshot of that change (it may be old and was discarded)"));
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")); if (meta.undone) throw new Error(tr("that change was already undone"));
    const before = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : (before[A.safeRel(dirBefore, p)] = true); } }; walk(dirBefore);
    const now = takeSnapshot(), aside = path.join(dir, "removed-on-undo");
    for (const rel of Object.keys(now)) if (!(rel in before)) {   // what the agent created is set aside
      const to = path.join(aside, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(path.join(CONFIG, rel), to);
      for (let d = path.dirname(path.join(CONFIG, rel)); A.safeRel(CONFIG, d) && !A.USER_LAYER.includes(A.safeRel(CONFIG, d)); d = path.dirname(d)) { try { fs.rmdirSync(d); } catch { break; } }   // folders left EMPTY by this disappear (rmdir only removes an empty folder)
    }
    for (const rel of Object.keys(before)) { const destination = path.join(CONFIG, rel); if (!A.safeRel(CONFIG, destination)) continue; fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.copyFileSync(path.join(dirBefore, rel), destination); }
    meta.undone = true; fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(meta, null, 2));
    return { restored: Object.keys(before).length, keptAside: Object.keys(now).filter(r => !(r in before)).length };
  }

  // ------------------------------------------------------------ IPC (the interface only sees these commands)
  if (ipcMain) {
    const attempt = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) =>
      fromShell(event) ? fn(event, ...args) : { ok: false });
    handle("agent-state", () => state());
    handle("agent-prepare", attempt(async () => ({ review: prepare() })));
    handle("agent-approve", attempt(async (_e, id) => { approve(id); return {}; }));
    handle("agent-ask", async (_e, text, opts) => { try { const r = await askFor(text, { followUps: opts?.followUps, cloneFirst: opts?.cloneFirst === true }); return r.needsApproval ? { ok: false, needsApproval: true } : { ok: true, ...r }; } catch (e) { return { ok: false, error: e.message }; } });
    handle("agent-cancel", () => cancel());
    handle("agent-undo", attempt(async (_e, id) => ({ result: undo(id) })));
  }
  return { state, prepare, approve, askFor, cancel, undo, readApproval, get running() { return !!running; }, AGENT_APPROVAL_FILE, CHANGES_DIR };
};
