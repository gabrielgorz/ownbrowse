// Plugins in the main process: quarantine, human review, install with lock, isolated execution.
// The pure rules live in plugins.js (tested). What depends on Electron, git and the disk goes here.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { WebContentsView, ipcMain, session } = require("electron");
const P = require("./plugins.js");
const S = require("./seals.js");

// Is this file: address inside the folder? Compared as real paths (Windows may show the same folder as C:\\Users\\RUNNER~1 or C:\\Users\\runneradmin, in any letter case), never as text.
function fileInside(url, dir) {
  if (!/^file:/i.test(url)) return false;
  try {
    const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
    const fold = p => (process.platform === "win32" ? p.toLowerCase() : p);
    const target = fold(real(require("node:url").fileURLToPath(url.split(/[?#]/)[0]))), root = fold(real(dir));
    const rel = path.relative(root, target); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch { return false; }
}
// Removes a temporary folder. git leaves READ-ONLY files in .git, which Windows refuses to delete: make them writable and try again. Never throws (a leftover temp folder is harmless).
function removeTree(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); return; } catch { /* read-only files, probably */ }
  const unlock = d => { let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) { const p = path.join(d, e.name); try { if (e.isSymbolicLink()) continue; fs.chmodSync(p, e.isDirectory() ? 0o777 : 0o666); } catch { /* skip */ } if (e.isDirectory()) unlock(p); } };
  unlock(dir); try { fs.chmodSync(dir, 0o777); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* leave it */ }
}
module.exports = function createPlugins({ CONFIG, TEST_MODE, resolveUrl, actions, notify, onChanged, key = () => null, createPanelTab = null, automatic = () => false }) {
  const DIR = path.join(CONFIG, "plugins"), LOCK_FILE = path.join(CONFIG, "plugins.lock.json"), REMOVED = path.join(DIR, ".removed");
  let lock = { version: P.LOCK_VERSION, plugins: {} };
  const installed = new Map();    // id -> { manifest, dir, status, css, files(Map), hash }
  const pendingMap = new Map();     // idDaRevisao -> { staging, ... }
  const hosts = new Map();         // id -> { view, timer }
  let nextReview = 1;

  // ------------------------------------------------------------ disk
  // The lock is SEALED with a key kept OUTSIDE this folder (the app's data folder): the AI agent writes here and could edit a plugin, recalculate the hash and
  // rewrite the lock. Without a valid seal, nothing in the lock is accepted: all plugins stay off until the person reviews again.
  let lockInvalid = false;
  const readLock = () => {
    lockInvalid = false;
    let rawValue = null; try { rawValue = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8")); } catch { lock = { version: P.LOCK_VERSION, plugins: {} }; return; }   // no file: empty lock is valid
    lock = P.cleanLock(rawValue);
    lockInvalid = !S.verify(key(), lock, rawValue && rawValue.sealValue);
  };
  const saveLock = () => {
    const k = key(); if (!S.keyOk(k)) throw new Error(tr("without the seal key: I cannot write the approval"));
    fs.mkdirSync(CONFIG, { recursive: true }); fs.writeFileSync(LOCK_FILE + ".tmp", JSON.stringify({ ...lock, sealValue: S.seal(k, lock) }, null, 2)); fs.renameSync(LOCK_FILE + ".tmp", LOCK_FILE);   // writes and swaps: never half-way
    lockInvalid = false;
  };

  // Lists the files of a folder (regular only; symbolic link, socket etc. refuse the whole plugin). Computes the hash of each one.
  function collect(dir, { skipGit = false } = {}) {
    const files = new Map(), content = new Map(); let bytes = 0;
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (skipGit && e.name === ".git" && rel === "") continue;
        const abs = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isSymbolicLink()) throw new Error(tr("the plugin has a symbolic link ({0}): refused", r));
        if (e.isDirectory()) { walk(abs, r); continue; }
        if (!e.isFile()) throw new Error(tr("the plugin has a file that is not a regular one ({0}): refused", r));
        const buf = fs.readFileSync(abs); bytes += buf.length;
        if (files.size + 1 > P.FILE_LIMIT || bytes > P.BYTE_LIMIT) throw new Error(tr("the plugin goes over the limit (200 files or 5 MB): refused"));
        files.set(r, P.hashFile(buf)); content.set(r, buf);
      }
    };
    walk(dir, "");
    return { files, content, bytes };
  }
  const hashOf = files => P.hashContent([...files].map(([rel, sha256]) => ({ rel, sha256 })));
  const runGit = (args, options = {}) => new Promise((ok, failure) => execFile("git", args, { timeout: 60000, maxBuffer: 1 << 20, windowsHide: true, ...options,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: TEST_MODE ? "https:file" : "https", GIT_CONFIG_NOSYSTEM: "1", ...(options.env || {}) } },
    (e, out, err) => e ? failure(new Error(e.code === "ENOENT" ? tr("git is not installed on this computer") : (err || e.message).toString().trim().split("\n").pop())) : ok(out.toString())));

  // ------------------------------------------------------------ load what is already installed (and check the hash of what was approved)
  function loadAll() {
    readLock(); installed.clear();
    for (const [id, l] of Object.entries(lock.plugins)) {
      const dir = P.resolveInside(DIR, id), item = { id, dir, status: "ok", manifest: null, css: "", files: new Map(), hash: "" };
      installed.set(id, item);
      try {
        const { files, content } = collect(dir);
        item.files = files; item.hash = hashOf(files);
        const r = P.validateManifest(JSON.parse(content.get("plugin.json")?.toString("utf8") || "null"));
        if (r.error || r.manifest.id !== id) { item.status = "broken"; item.error = r.error || tr("the manifest id does not match the folder"); continue; }
        item.manifest = r.manifest;
        if (lockInvalid) { item.status = "modified"; item.error = tr("plugins.lock.json was edited outside the browser (without the seal): review the plugin"); continue; }
        if (item.hash !== l.hash) { item.status = "modified"; continue; }   // changed after approval: stays OFF until the person reviews
        if (r.manifest.style && content.has(r.manifest.style)) item.css = content.get(r.manifest.style).toString("utf8").slice(0, 200000);
      } catch (e) { item.status = fs.existsSync(dir || "") ? "broken" : "missing"; item.error = e.message; }
    }
  }
  const isApproved = (id, perm) => !!lock.plugins[id]?.approvedPermissions.includes(perm);
  const isActiveOk = id => { const i = installed.get(id); return !!i && i.status === "ok" && lock.plugins[id]?.enabled !== false; };

  const css = () => [...installed.values()].filter(i => isActiveOk(i.id) && i.css && isApproved(i.id, "interface.style")).sort((a, b) => a.id < b.id ? -1 : 1)
    .map(i => `/* plugin: ${i.id} */\n${i.css}`).join("\n");
  const commands = () => [...installed.values()].filter(i => isActiveOk(i.id) && isApproved(i.id, "commands") && i.manifest?.commands)
    .flatMap(i => i.manifest.commands.map(c => ({ plugin: i.id, pluginName: i.manifest.name, id: c.id, title: c.title })));
  const panels = () => [...installed.values()].filter(i => isActiveOk(i.id) && isApproved(i.id, "panels") && i.manifest?.panels)
    .flatMap(i => i.manifest.panels.map(p => ({ plugin: i.id, pluginName: i.manifest.name, id: p.id, title: p.title })));
  const panelOk = (id, pid) => isActiveOk(id) && isApproved(id, "panels") && !!installed.get(id).manifest?.panels?.some(p => p.id === pid);   // a panel's tab only lives while this is true
  let nextPanel = 1;
  // Panel = an .html page FROM THE PLUGIN ITSELF, in an isolated tab: sandbox, NO network (only the plugin folder's files and data:), no preload (cannot see the browser), no permissions.
  function openPanel(id, pid) {
    if (!createPanelTab) throw new Error(tr("panels unavailable here"));
    if (!panelOk(id, pid)) throw new Error(tr("plugin turned off, modified, or without the \"panels\" permission"));
    const i = installed.get(id), p = i.manifest.panels.find(x => x.id === pid), filePath = P.resolveInside(i.dir, p.file);
    if (!filePath || !fs.existsSync(filePath)) throw new Error(tr("the panel file does not exist"));
    const base = require("node:url").pathToFileURL(i.dir).href.replace(/\/?$/, "/"), part = tr("plugin-panel-{0}-{1}", id, nextPanel++), ses = session.fromPartition(part);   // no "persist:": nothing stays on disk
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith(base) || /^(data|blob|devtools):/.test(d.url) || fileInside(d.url, i.dir)) }));
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: part } });
    const wc = view.webContents;
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.loadFile(filePath);
    createPanelTab(view, { title: `${i.manifest.name}: ${p.title}`, plugin: id, panel: pid });   // the plugin's name ALWAYS comes first: a panel does not pass itself off as the browser
  }
  const permissionsOf = list => list.map(name => ({ name, ...P.PERMISSIONS[name], text: tr(P.PERMISSIONS[name].text) }));   // the permission texts are module constants (English); translated when shown
  const listAll = () => [...installed.values()].map(i => ({ id: i.id, name: i.manifest?.name || i.id, version: i.manifest?.version || lock.plugins[i.id]?.version || "", description: i.manifest?.description || "",
    author: i.manifest?.author || "", enabled: lock.plugins[i.id]?.enabled !== false, status: i.status, error: i.error || "", origin: lock.plugins[i.id]?.origin || "", commit: lock.plugins[i.id]?.commit || null,
    permissions: permissionsOf(lock.plugins[i.id]?.approvedPermissions || []), commands: (i.manifest?.commands || []).map(c => c.title), panels: (i.manifest?.panels || []).map(p => p.title), theme: !!i.manifest?.style, folder: i.dir || "" })).sort((a, b) => a.id < b.id ? -1 : 1);

  // ------------------------------------------------------------ quarantine and review
  async function prepare(input, { updateId = null } = {}) {
    const origin = P.validOrigin(input, { allowFile: TEST_MODE });
    if (!origin) throw new Error(tr("invalid origin: use a folder on your computer (full path) or an https address of a git repository"));
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-quarantine-"));
    const clean = () => removeTree(staging);
    try {
      let source = origin.pathStr, commit = null;
      if (origin.kind === "git") {
        source = path.join(staging, "repo");
        const allowed = ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", ...(TEST_MODE ? ["-c", "protocol.file.allow=always"] : [])];
        await runGit([...allowed, "clone", "--depth", "1", "--no-tags", "--single-branch", "--template=", "--", origin.url, source]);   // "--": the URL never becomes an option
        commit = (await runGit(["-C", source, "rev-parse", "HEAD"])).trim();
        if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(tr("I could not find out which commit was downloaded"));
      } else if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error(tr("the folder does not exist"));
      const { files, content, bytes } = collect(source, { skipGit: true });
      if (!content.has("plugin.json")) throw new Error(tr("I did not find plugin.json at the root"));
      if (content.get("plugin.json").length > 20000) throw new Error(tr("plugin.json too large"));
      let raw; try { raw = JSON.parse(content.get("plugin.json").toString("utf8")); } catch (e) { throw new Error(tr("plugin.json is not a valid JSON: ") + e.message); }
      const v = P.validateManifest(raw); if (v.error) throw new Error(v.error);
      const m = v.manifest;
      for (const f of [m.style, m.code]) if (f && !content.has(f)) throw new Error(tr("the manifest mentions {0}, which does not exist in the plugin", f));
      if (updateId && m.id !== updateId) throw new Error(tr("the downloaded plugin has the id \"{0}\", not \"{1}\"", m.id, updateId));
      const hash = hashOf(files), current = installed.get(m.id), approved = lock.plugins[m.id];
      let kind = "new", diff = null;
      if (current && approved) {
        const before = { manifest: current.manifest || { version: approved.version, permissions: approved.approvedPermissions }, files: new Map(Object.entries(approved.files || {})) };
        diff = P.diffPlugin(before, { manifest: m, files });
        kind = hash === approved.hash ? "same" : "update";
      }
      const id = nextReview++, sourceOrigin = origin.pathStr ?? input.trim();
      pendingMap.set(id, { staging, clean, content, files, manifest: m, hash, commit, origin: sourceOrigin, timer: setTimeout(() => discard(id), 10 * 60000) });
      const js = [...content].filter(([r]) => r.endsWith(".js")).reduce((s, [, b]) => s + b.length, 0);
      const cssRisk = m.style ? tr("the style goes on top of the interface") : null;
      return { id, kind, manifest: m, warnings: v.warnings, permissions: permissionsOf(m.permissions), level: P.highestLevel(m.permissions), commit, origin: sourceOrigin, files: { n: files.size, bytes, js },
        list: [...files.keys()].sort().slice(0, 40), diff, cssRisk };
    } catch (e) { clean(); throw e; }
  }
  function discard(id) { const p = pendingMap.get(id); if (!p) return; clearTimeout(p.timer); p.clean(); pendingMap.delete(id); }

  function install(id) {   // only after the person's "yes"
    const p = pendingMap.get(id); if (!p) throw new Error(tr("review expired: ask again"));
    const m = p.manifest, target = P.resolveInside(DIR, m.id);
    if (!target) throw new Error(tr("invalid id"));
    fs.mkdirSync(DIR, { recursive: true });
    if (fs.existsSync(target)) { fs.mkdirSync(REMOVED, { recursive: true }); fs.renameSync(target, path.join(REMOVED, `${m.id}-${Date.now()}`)); }   // the old version goes aside, it is never deleted
    fs.mkdirSync(target, { recursive: true });
    for (const [rel, buf] of p.content) { const destination = P.resolveInside(target, rel); if (!destination) throw new Error(tr("path outside the plugin: ") + rel); fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, buf); }
    if (lockInvalid) for (const [other, l] of Object.entries(lock.plugins)) if (other !== m.id) lock.plugins[other] = { ...l, hash: "0".repeat(64), approvedPermissions: [], files: {} };   // zeroed hash + no permissions already turns them off; the "enabled" the person chose is not touched   // approving ONE plugin does not bless the others in a lock that was not trusted
    const before = lock.plugins[m.id];
    lock.plugins[m.id] = { origin: p.origin, commit: p.commit, version: m.version, approvedPermissions: [...m.permissions], hash: p.hash, enabled: before ? before.enabled !== false : true, installedAt: Date.now(), files: Object.fromEntries(p.files) };
    saveLock(); discard(id);
    toHost(m.id); loadAll(); onChanged();
    return { id: m.id, name: m.name, version: m.version, commands: (m.commands || []).map(c => c.title), theme: !!m.style, folder: target };   // what the person needs to know: what it was, how to use it and where it is
  }
  // The person reviewed what changed in a plugin they edited themselves (or that was tampered with): accepts the CURRENT content as the new approved one.
  async function reviewChanged(id) {
    const i = installed.get(id); if (!i || !i.dir) throw new Error(tr("unknown plugin"));
    return prepare(i.dir, { updateId: id });
  }
  const action = {
    async uninstall(id) { if (!lock.plugins[id]) throw new Error(tr("unknown plugin")); const dir = P.resolveInside(DIR, id);
      if (dir && fs.existsSync(dir)) { fs.mkdirSync(REMOVED, { recursive: true }); fs.renameSync(dir, path.join(REMOVED, `${id}-${Date.now()}`)); }   // goes to .removed: reversible
      delete lock.plugins[id]; saveLock(); toHost(id); loadAll(); onChanged(); },
    async enable(id, v) { if (!lock.plugins[id]) throw new Error(tr("unknown plugin")); lock.plugins[id].enabled = v; saveLock(); if (!v) toHost(id); loadAll(); onChanged(); },
    async update(id) { const l = lock.plugins[id]; if (!l) throw new Error(tr("unknown plugin")); return prepare(l.origin, { updateId: id }); },
    async reviewPlugin(id) { return reviewChanged(id); },
  };

  // ------------------------------------------------------------ isolated execution (commands only; the code only runs when a command is used)
  function toHost(id) { const h = hosts.get(id); if (!h) return; clearTimeout(h.timer); try { h.view.webContents.close(); } catch { /* ja fechado */ } hosts.delete(id); }
  async function ensureHost(id) {
    const already = hosts.get(id); if (already && !already.view.webContents.isDestroyed()) return already;
    const i = installed.get(id), code = i.manifest.code;
    const ses = session.fromPartition(`plugin-${id}`);   // no "persist:": nothing stays on disk
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(data|blob|devtools):/.test(d.url) }));   // NO NETWORK
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: `plugin-${id}`, preload: path.join(__dirname, "..", "preload", "plugin-preload.js") } });
    const wc = view.webContents;
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("render-process-gone", () => hosts.delete(id));
    const h = { view, timer: null, id };
    hosts.set(id, h);
    await wc.loadURL("about:blank");
    const source = fs.readFileSync(P.resolveInside(i.dir, code), "utf8");
    try { await wc.executeJavaScript(source); } catch (e) { toHost(id); throw new Error(tr("the plugin's code failed to load: ") + String(e.message).slice(0, 150)); }
    return h;
  }
  async function execute(id, cmd) {
    if (!isActiveOk(id) || !isApproved(id, "commands")) throw new Error(tr("plugin turned off or modified"));
    if (!installed.get(id).manifest.commands?.some(c => c.id === cmd)) throw new Error(tr("unknown command"));
    const h = await ensureHost(id);
    h.view.webContents.send("plugin-run", cmd);
    clearTimeout(h.timer); h.timer = setTimeout(() => toHost(id), 60000);   // idle: the context is destroyed
  }
  const hostOf = sender => { for (const [id, h] of hosts) if (!h.view.webContents.isDestroyed() && h.view.webContents.id === sender.id) return id; return null; };
  const nameOf = id => installed.get(id)?.manifest?.name || id;
  // Every plugin call is checked HERE against what the person approved. Denying is also notified: a plugin trying more than it may is information for the person.
  ipcMain.handle("plugin-api", async (e, name, arg) => {
    const id = hostOf(e.sender); if (!id) throw new Error(tr("call from outside a plugin"));
    const requirePerm = perm => { if (!isActiveOk(id) || !isApproved(id, perm)) { notify(nameOf(id), tr("tried to use \"{0}\", which you did not approve", perm)); throw new Error(tr("permission \"{0}\" not approved for this plugin", perm)); } };
    if (name === "message") { requirePerm("commands"); notify(nameOf(id), String(arg ?? "").slice(0, 200)); return true; }
    if (name === "tabs.active") { requirePerm("tabs.read"); return actions.activeTab(); }
    if (name === "tabs.open") { requirePerm("tabs.control"); const u = resolveUrl(String(arg ?? "")); if (!u) throw new Error(tr("only http(s) addresses")); actions.open(u); return true; }
    if (name === "tabs.navigate") { requirePerm("tabs.control"); const u = resolveUrl(String(arg ?? "")); if (!u) throw new Error(tr("only http(s) addresses")); actions.navigate(u); return true; }
    throw new Error(tr("unknown call"));
  });
  ipcMain.on("plugin-error", (e, msg) => { const id = hostOf(e.sender); if (id) notify(nameOf(id), tr("error: ") + String(msg).slice(0, 150)); });

  // ------------------------------------------------------------ interface (IPC with the command bar and the review panel)
  const attempt = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
  // AUTOMATIC approval (default; the person turns on "Require my approval" in the gear): install/update takes effect without the review screen. It is still an ACTION by the person:
  // the agent never installs anything, and `plugins/` only receives what the person ordered installed.
  const reviewOrInstall = async rev => automatic() ? { installedInfo: install(rev.id), automatic: true } : { review: rev };
  async function reviewOrInstallFolder(folder) {
    if (P.validOrigin(folder)?.kind !== "folder") throw new Error(tr("Invalid selection."));
    return reviewOrInstall(await prepare(folder));
  }
  ipcMain.handle("plugin-install", attempt(async (_e, origin) => reviewOrInstall(await prepare(String(origin ?? "")))));
  ipcMain.handle("plugin-decide", attempt(async (_e, id, accept) => { if (accept === true) return install(Number(id)); discard(Number(id)); return {}; }));
  ipcMain.handle("plugin-list", () => listAll());
  ipcMain.handle("plugin-commands", () => commands());
  ipcMain.handle("plugin-panels", () => panels());
  ipcMain.handle("plugin-open-panel", attempt(async (_e, id, pid) => { openPanel(String(id), String(pid)); return {}; }));
  ipcMain.handle("plugin-action", attempt(async (_e, id, name, value) => {
    if (typeof id !== "string" || !P.cleanLock({ plugins: { [id]: { hash: "0".repeat(64) } } }).plugins[id]) throw new Error(tr("invalid id"));
    if (name === "uninstall") return void await action.uninstall(id);
    if (name === "enable" || name === "disable") return void await action.enable(id, name === "enable");
    if (name === "update") return reviewOrInstall(await action.update(id));
    if (name === "review") return reviewOrInstall(await action.reviewPlugin(id));
    throw new Error(tr("unknown action"));
  }));
  ipcMain.handle("plugin-run-command", attempt(async (_e, id, cmd) => { await execute(String(id), String(cmd)); return {}; }));

  // Automatic mode: a plugin edited after install (by you or by the agent) takes effect again by itself, with the current content. With the lock on it stays off until the review.
  async function reapprove() {
    if (!automatic()) return;
    for (const [id, i] of [...installed]) if (i.status === "modified") { try { install((await reviewChanged(id)).id); } catch { /* stays off: the reason shows in the list */ } }
  }
  const cleanAll = () => { for (const id of [...hosts.keys()]) toHost(id); for (const id of [...pendingMap.keys()]) discard(id); };
  return { loadAll, reapprove, css, commands, panels, panelOk, openPanel, listAll, prepare, reviewOrInstallFolder, install, discard, action, execute, cleanAll, installed, get lock() { return lock; }, toHost, DIR, LOCK_FILE, REMOVED };
};
