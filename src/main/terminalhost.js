// Embedded terminal: approved profiles, pty, and the tab. The pure rules (validate, compare, build the command) live in terminals.js (tested).
// SECURITY: what shows up in terminals.json is only a PROPOSAL (the AI agent writes there). Nothing runs without the person approving the exact command,
// and the approval is SEALED with a key kept outside the configuration folder. Sites and plugins have no way to open a terminal: only the interface, by the person's action.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { WebContentsView, ipcMain, session } = require("electron");
const TM = require("./terminals.js");
const S = require("./seals.js");
const PTY = require("./ptyboot.js");

const MAX_BUFFER = 200 * 1024, MAX_INPUT = 64 * 1024;

module.exports = function createTerminals({ CONFIG, DATA_DIR, TEST_MODE, key, createTab, notify, automatic = () => false }) {
  const APPROVED_FILE = path.join(DATA_DIR, "terminals-approved.json"), PROPOSALS_FILE = path.join(CONFIG, "terminals.json");
  const sessions = new Map();   // webContents id -> session
  const pendingMap = new Map(); let nextPending = 1, nextTerm = 1;
  const isExecutable = a => { try { const st = fs.statSync(a); return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0); } catch { return false; } };

  // ------------------------------------------------------------ find the program (IN TEST only a full path: never the claude nor the person's real shell)
  function resolveProgram(name) {
    if (process.platform === "win32") return TM.resolveWindowsProgram(name, { arch: process.arch, env: process.env, exists: isExecutable, fullPathOnly: TEST_MODE });
    if (path.isAbsolute(name)) return isExecutable(name) ? name : null;
    if (TEST_MODE) return null;
    for (const dir of (process.env.PATH || "").split(path.delimiter)) { const c = path.join(dir, name); if (dir && isExecutable(c)) return c; }
    // An app opened from Finder does not have the terminal's PATH (nvm, global npm).
    try { const r = execFileSync(process.env.SHELL || "/bin/zsh", ["-lic", `command -v ${name.replace(/[^A-Za-z0-9_.-]/g, "")}`], { timeout: 6000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").pop();
      if (path.isAbsolute(r) && isExecutable(r)) return r; } catch { /* did not find it */ }
    return null;
  }
  const systemShell = () => TEST_MODE ? (process.env.OWNBROWSE_TEST_SHELL || "/bin/sh") : TM.systemShell({ platform: process.platform, env: process.env, exists: isExecutable });

  // ------------------------------------------------------------ proposals (terminals.json) and approved ones (sealed, outside the config folder)
  function proposals() {
    let json; try { json = JSON.parse(fs.readFileSync(PROPOSALS_FILE, "utf8")); } catch (e) { json = e.code === "ENOENT" ? undefined : "invalid"; }
    const parsed = TM.cleanProposals(json);
    const builtin = TM.builtins({ shell: systemShell(), hasClaude: !TEST_MODE && !!resolveProgram("claude"), hasCopilot: !TEST_MODE && process.platform === "win32" && !!resolveProgram("copilot") }).map(p => ({ ...p, origin: "builtin", key: `builtin:${p.name}` }));
    return { items: [...builtin, ...parsed.valid.map(p => ({ ...p, origin: "terminals.json", key: `file:${p.name}` }))], refused: parsed.refused };
  }
  const body = profiles => ({ version: 1, profiles });
  function readApproved() {
    try {
      const r = JSON.parse(fs.readFileSync(APPROVED_FILE, "utf8"));
      if (!Array.isArray(r.profiles) || !S.verify(key(), body(r.profiles), r.sealValue)) return [];   // edited outside the browser: nothing is valid
      return r.profiles;
    } catch { return []; }
  }
  function saveApproved(profiles) {
    const k = key(); if (!S.keyOk(k)) throw new Error(tr("no seal key"));
    fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(APPROVED_FILE + ".tmp", JSON.stringify({ ...body(profiles), sealValue: S.seal(k, body(profiles)) }, null, 2)); fs.renameSync(APPROVED_FILE + ".tmp", APPROVED_FILE);
  }
  function list() {   // what the interface shows: each terminal, and whether it is approved
    const approvedEntries = readApproved(), { items, refused } = proposals();
    return { automatic: automatic(), items: items.map(p => { const e = TM.proposalState(approvedEntries, p); return { key: p.key, name: p.name, origin: p.origin, state: e.state, profileId: e.profile?.id || null, isShell: !!p.isShell, openCount: [...sessions.values()].filter(s => s.profileId === e.profile?.id).length }; }), refused };
  }

  // ------------------------------------------------------------ approve the EXACT command
  function prepare(itemKey) {
    const p = proposals().items.find(x => x.key === itemKey); if (!p) throw new Error(tr("unknown terminal"));
    const program = p.isShell ? p.command : resolveProgram(p.command);
    if (!program) throw new Error(tr("I did not find the program «{0}» on this computer", p.command) + (TEST_MODE ? tr(" (in test only a full path counts)") : ""));
    const id = nextPending++; pendingMap.set(id, { p, program });
    const cwd = TM.expandCwd(p.cwd, os.homedir());
    return { id, name: p.name, program, args: p.args, cwd, origin: p.origin, command: [program, ...p.args].join(" "), viaLoginShell: process.platform !== "win32" && !p.isShell };
  }
  function approve(id) {
    const pending = pendingMap.get(id); pendingMap.delete(id); if (!pending) throw new Error(tr("the approval expired: ask again"));
    const { p, program } = pending, now = p.isShell ? p.command : resolveProgram(p.command);
    if (now !== program) throw new Error(tr("the program moved since you read it: ask again"));
    const real = { command: program, args: p.args, cwd: p.cwd };
    const profile = { id: TM.idOf(real), name: p.name, ...real, proposed: { command: p.command, args: p.args, cwd: p.cwd }, isShell: !!p.isShell, approvedAt: Date.now() };
    saveApproved([...readApproved().filter(a => a.name.toLowerCase() !== p.name.toLowerCase()), profile]);   // approving the same name again replaces the old one
    return profile.id;
  }
  function revoke(profileId) { const approvedEntries = readApproved(); if (approvedEntries.some(a => a.id === profileId)) saveApproved(approvedEntries.filter(a => a.id !== profileId)); }

  // ------------------------------------------------------------ open: only an APPROVED profile (by id), never a command coming from the interface
  function open(profileId) {
    const profile = readApproved().find(a => a.id === profileId); if (!profile) throw new Error(tr("terminal not approved: approve the command first"));
    if (sessions.size >= TM.MAX_OPEN) throw new Error(tr("there are already {0} terminals open: close one", TM.MAX_OPEN));
    if (!isExecutable(profile.command)) throw new Error(tr("the approved program no longer exists: approve again"));
    const home = os.homedir();
    let cwd = TM.expandCwd(profile.cwd, home); try { if (!fs.statSync(cwd).isDirectory()) cwd = home; } catch { cwd = home; }
    const ini = TM.howToStart({ platform: process.platform, shell: systemShell(), program: profile.command, args: profile.args, isShell: profile.isShell });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_|OWNBROWSE_)/.test(k)));   // nothing from the app's environment leaks to the program
    const proc = PTY.spawn(ini.file, ini.args, { name: "xterm-256color", cols: 100, rows: 30, cwd, env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Ownbrowse" } }, onData);
    // The terminal page: isolated, no network, with its own preload. It is not a site page and never navigates.
    const part = `terminal-${nextTerm++}`, ses = session.fromPartition(part);
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|devtools):/.test(d.url) })); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: part, preload: path.join(__dirname, "..", "preload", "terminal-preload.js") } });
    const wc = view.webContents, s = { id: wc.id, profileId: profile.id, name: profile.name, pty: proc, wc, buffer: "", ready: false, exited: null, pendingItem: "", timer: null };
    const send = () => { s.timer = null; if (s.pendingItem && !wc.isDestroyed()) { wc.send("terminal-data", s.pendingItem); } s.pendingItem = ""; };
    function onData(d) {
      if (!s.ready) { s.buffer = (s.buffer + d).slice(-MAX_BUFFER); return; }
      s.pendingItem += d;
      if (!s.timer) s.timer = setTimeout(send, 8); // Group output so it does not drown the screen.
    }
    sessions.set(wc.id, s);
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    proc.onExit(({ exitCode }) => { s.exited = exitCode ?? 0; if (s.timer) { clearTimeout(s.timer); send(); } if (!wc.isDestroyed()) wc.send("terminal-exited", s.exited); s.end?.(); });
    wc.loadFile(path.join(__dirname, "..", "terminal", "terminal.html"));
    const tab = createTab(view, { title: profile.name, termId: wc.id });
    return { tab, name: profile.name };
  }
  // Automatic mode (default): choosing a terminal from the list opens without the review screen. It is still a click by the person; the record of what ran is sealed as always.
  function openDirect(itemKey) {
    if (!automatic()) throw new Error(tr("with the lock on, review and approve the command first"));
    const rev = prepare(itemKey); return open(approve(rev.id));
  }
  const sessionOf = e => sessions.get(e.sender.id);

  function stop(wcId) {
    const s = sessions.get(wcId); if (!s) return Promise.resolve();
    if (s.stopping) return s.stopping;
    s.stopping = Promise.resolve().then(async () => {
      if (s.exited === null) {
        let timeout;
        try {
          const exited = new Promise(resolve => { s.end = resolve; });
          if (process.platform !== "win32" && !s.hungUp) {
            await PTY.hangup(s.pty, () => s.exited !== null);
            s.hungUp = true;
          }
          // Bounds the wait for the exit event, not a synchronous native call.
          await Promise.race([exited, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error("PTY did not exit")), 5000);
            if (process.platform === "win32") s.pty.kill(); // Preserve the existing node-pty backend and shutdown path.
          })]);
        } finally { clearTimeout(timeout); s.end = null; }
      }
      sessions.delete(wcId);
    }).finally(() => { s.stopping = null; });
    return s.stopping;
  }
  const stopAll = () => Promise.all([...sessions.keys()].map(stop));
  const alive = wcId => { const s = sessions.get(wcId); return !!s && s.exited === null; };

  // ------------------------------------------------------------ IPC from the terminal PAGE (only its own session) and from the INTERFACE (only the person)
  ipcMain.handle("terminal-ready", e => { const s = sessionOf(e); if (!s) return { title: "", buffer: "", exited: null }; const b = s.buffer; s.buffer = ""; s.ready = true; return { title: s.name, buffer: b, exited: s.exited }; });
  ipcMain.on("terminal-input", (e, payload) => { const s = sessionOf(e); if (s && !s.stopping && !s.hungUp && s.exited === null && typeof payload === "string" && payload.length <= MAX_INPUT) { try { s.pty.write(payload); } catch { /* already exited */ } } });
  ipcMain.on("terminal-size", (e, c, l) => { const s = sessionOf(e); if (s && !s.stopping && !s.hungUp && s.exited === null && Number.isInteger(c) && Number.isInteger(l) && c >= 2 && c <= 500 && l >= 1 && l <= 300) { try { s.pty.resize(c, l); } catch { /* already exited */ } } });
  const attempt = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
  ipcMain.handle("terminal-list", () => list());
  ipcMain.handle("terminal-prepare", attempt(async (_e, itemKey) => ({ review: prepare(String(itemKey)) })));
  ipcMain.handle("terminal-approve", attempt(async (_e, id) => ({ profileId: approve(Number(id)) })));
  ipcMain.handle("terminal-open-direct", attempt(async (_e, itemKey) => { openDirect(String(itemKey)); return {}; }));
  ipcMain.handle("terminal-open", attempt(async (_e, profileId) => { open(String(profileId)); return {}; }));
  ipcMain.handle("terminal-revoke", attempt(async (_e, profileId) => { revoke(String(profileId)); return {}; }));
  return { list, prepare, approve, open, revoke, stop, stopAll, alive, sessions, readApproved, APPROVED_FILE, PROPOSALS_FILE };
};
