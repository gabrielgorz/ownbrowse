// Password manager: userData/passwords.json (outside the folder the AI agent edits). Only the origin is plain; username, password and note are sealed with the OS keychain (safeStorage).
// A page never talks to this file: its preload only reports a submitted login form and a fillable form; the interface (not the page) asks for save, fill, reveal.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ipcMain, safeStorage, clipboard, dialog, systemPreferences, BrowserWindow } = require("electron");
const P = require("./passwords.js");

module.exports = function createPasswords({ DATA_DIR, TEST_MODE, enabled, shell, isPage, activeWC }) {
  const FILE = path.join(DATA_DIR, "passwords.json"), CLIP_MS = TEST_MODE ? 400 : 30000;
  // The test double exists only under --test (the real keychain would ask the person for access); it still hides the text.
  let noKeychain = false;
  // On Linux without a keyring Electron still "encrypts", with a key that is public (backend "basic_text"): that is not protection, so it counts as unavailable.
  const weakBackend = () => process.platform === "linux" && ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend?.() || "");
  const real = { ok: () => safeStorage.isEncryptionAvailable() && !weakBackend(), enc: s => safeStorage.encryptString(s).toString("base64"), dec: b => safeStorage.decryptString(Buffer.from(b, "base64")) };
  const fake = { ok: () => !noKeychain, enc: s => Buffer.from(s).map(b => b ^ 0x5a).toString("base64"), dec: b => Buffer.from(b, "base64").map(x => x ^ 0x5a).toString() };
  const crypt = TEST_MODE ? fake : real;
  const NO_KEYCHAIN = () => tr("Passwords cannot be saved: this computer has no system keychain available, and they are never stored as plain text.");

  // ---- storage
  const aside = () => { try { fs.renameSync(FILE, `${FILE}.corrupt-${Date.now()}`); } catch {} };   // never deleted: kept aside, the manager starts empty
  function load() {
    let raw; try { raw = fs.readFileSync(FILE, "utf8"); } catch { return { entries: [], never: [] }; }
    try {
      const d = JSON.parse(raw); if (!d || d.version !== 1 || !Array.isArray(d.entries)) throw new Error("format");
      const ids = new Set();
      const entries = d.entries.filter(e => e && typeof e.id === "string" && !ids.has(e.id) && ids.add(e.id) && P.originOf(e.origin) === e.origin && typeof e.sealed === "string" && Number.isFinite(e.createdAt) && Number.isFinite(e.updatedAt)).slice(0, P.MAX_ENTRIES);
      return { entries, never: [...new Set((Array.isArray(d.never) ? d.never : []).filter(o => typeof o === "string" && P.originOf(o) === o))].slice(0, P.MAX_ENTRIES) };
    } catch { aside(); return { entries: [], never: [] }; }
  }
  let db = load(), cache = new Map();
  function save(next = db) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...next }), { mode: 0o600 }); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, FILE);
    db = next; cache = new Map(); refresh();
  }
  const open = e => { try { return P.cleanSecret(JSON.parse(crypt.dec(e.sealed))); } catch { return null; } };   // a bad entry is skipped; the error is never printed (it could quote the text)
  const seal = s => crypt.enc(JSON.stringify(s));
  const find = id => db.entries.find(e => e.id === id);
  function entry(origin, secret) {
    const now = Date.now(); return { id: crypto.randomUUID(), origin, createdAt: now, updatedAt: now, sealed: seal(secret) };
  }
  function add(origin, secret) {
    if (!crypt.ok()) throw new Error(NO_KEYCHAIN());
    if (db.entries.length >= P.MAX_ENTRIES) throw new Error(tr("too many saved logins"));
    db.entries.push(entry(origin, secret));
  }
  const logins = origin => P.forOrigin(db.entries, origin).map(e => ({ e, s: open(e) })).filter(x => x.s);
  const fillable = origin => { if (!cache.has(origin)) cache.set(origin, logins(origin).map(({ e, s }) => ({ id: e.id, username: s.username }))); return cache.get(origin); };

  // ---- what the page tells us, and the bar in the interface
  const forms = new Set();   // ids of tabs whose TOP frame reported a login form
  let pending = null, last = "";   // pending = { wc, origin, secret, id } : a submitted login waiting for the person's answer (never leaves the main process)
  const hostOf = o => new URL(o).host;
  function refresh() {
    const wc = activeWC(); let bar = null;
    if (pending && (pending.wc.isDestroyed() || P.originOf(pending.wc.getURL()) !== pending.origin)) pending = null;   // another origin: the question is gone
    if (wc && !wc.isDestroyed() && enabled(wc)) {
      const origin = P.originOf(wc.getURL());
      if (pending && pending.wc === wc) bar = { kind: pending.id ? "update" : "save", host: hostOf(origin) };
      else if (origin && forms.has(wc.id)) { const users = fillable(origin); if (users.length) bar = { kind: "fill", host: hostOf(origin), users }; }
    }
    const s = JSON.stringify(bar); if (s !== last) { last = s; shell()?.send("passwords-bar", bar); }
  }
  // The origin comes from the frame Chromium says sent the message, never from its content; every ancestor must have that same origin.
  function frameOrigin(e) {
    const f = e.senderFrame; if (!f || !isPage(e.sender)) return "";
    const origin = P.originOf(f.url); if (!origin) return "";
    for (let p = f.parent; p; p = p.parent) if (P.originOf(p.url) !== origin) return "";
    return origin;
  }
  ipcMain.on("pw-submit", (e, msg) => {
    if (!enabled(e.sender)) return;
    const origin = frameOrigin(e), secret = P.cleanCapture(msg); if (!origin || !secret || db.never.includes(origin)) return;
    const same = logins(origin).find(x => x.s.username === secret.username);
    if (same && same.s.password === secret.password) return;
    pending = { wc: e.sender, origin, secret, id: same?.e.id }; refresh();
  });
  ipcMain.on("pw-form", (e, present) => {
    if (!enabled(e.sender) || !frameOrigin(e) || e.senderFrame.parent) return;   // only the top frame
    if (present === true) forms.add(e.sender.id); else forms.delete(e.sender.id);
    refresh();
  });
  const navigated = wc => { forms.delete(wc.id); refresh(); };

  // ---- the interface only (the page has no way to send these)
  // Showing, copying or exporting a password needs the person at the keyboard: Touch ID on macOS when available, otherwise a NATIVE dialog (drawn by the system, not by the interface).
  // The interface can be a copy the AI agent edited, so its own "are you sure" button proves nothing.
  const confirmOwner = async why => {
    if (TEST_MODE) return;
    if (process.platform === "darwin" && systemPreferences.canPromptTouchID?.()) { await systemPreferences.promptTouchID(why); return; }
    const r = await dialog.showMessageBox(BrowserWindow.getFocusedWindow() || undefined, { type: "warning", buttons: [tr("Cancel"), tr("Continue")], defaultId: 0, cancelId: 0, title: tr("Passwords"), message: tr("Do you want to {0}?", why), detail: tr("Only continue if you asked for this just now.") });
    if (r.response !== 1) throw new Error(tr("cancelled"));
  };
  const fromShell = e => { const s = shell(); return !!s && e.sender === s && e.senderFrame === s.mainFrame; };
  const attempt = fn => async (e, ...a) => { try { if (!fromShell(e)) throw new Error("not allowed"); return { ok: true, ...(await fn(e, ...a)) }; } catch (x) { return { ok: false, error: x.message }; } };
  const str = v => typeof v === "string" ? v : "";
  const secretOf = id => { const e = find(str(id)), s = e && open(e); if (!s) throw new Error(tr("that login no longer exists")); return { e, s }; };

  function answer(what, id) {
    const wc = activeWC();
    if (what === "fill") {
      const origin = wc && P.originOf(wc.getURL()); if (!enabled(wc) || !origin || !fillable(origin).some(x => x.id === id)) throw new Error(tr("that login cannot be filled here"));
      const { s } = secretOf(id); wc.mainFrame.send("pw-fill", { username: s.username, password: s.password }); return {};
    }
    if (!pending || pending.wc !== wc) throw new Error(tr("there is nothing to save"));
    const p = pending;
    if (what === "never") { db.never = P.addNever(db.never, p.origin); pending = null; save(); return {}; }
    if (what === "later") { pending = null; refresh(); return {}; }
    if (what !== "save") throw new Error("unknown answer");
    const cur = p.id && find(p.id);
    if (cur) { if (!crypt.ok()) throw new Error(NO_KEYCHAIN()); const old = open(cur); cur.sealed = seal({ ...(old || {}), ...p.secret }); cur.updatedAt = Date.now(); } else add(p.origin, p.secret);
    pending = null; save(); return {};
  }

  const list = q => {
    const s = str(q).toLowerCase().trim();
    const entries = db.entries.map(e => ({ id: e.id, origin: e.origin, username: open(e)?.username ?? "" })).filter(x => !s || `${x.origin} ${x.username}`.toLowerCase().includes(s)).sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username));
    return { available: crypt.ok(), enabled: enabled(), entries, never: db.never };
  };
  async function reveal(id) { await confirmOwner(tr("show a saved password")); return secretOf(id).s; }
  async function copy(id) {
    await confirmOwner(tr("copy a saved password")); const { password } = secretOf(id).s;
    await clipboard.writeText(password); setTimeout(async () => { try { if ((await clipboard.readText()) === password) clipboard.clear(); } catch {} }, CLIP_MS).unref();   // only if nothing else was copied meanwhile
  }
  function update(id, patch) {
    const { e, s } = secretOf(id); if (!patch || typeof patch !== "object" || !crypt.ok()) throw new Error(crypt.ok() ? tr("invalid login") : NO_KEYCHAIN());
    const next = P.cleanSecret({ username: patch.username ?? s.username, password: patch.password ? patch.password : s.password, note: patch.note ?? s.note });
    if (!next) throw new Error(tr("invalid login (empty or too long)"));
    if (logins(e.origin).some(x => x.e.id !== e.id && x.s.username === next.username)) throw new Error(tr("there is already a login with that username for this site"));
    e.sealed = seal(next); e.updatedAt = Date.now(); save();
  }
  const remove = id => { const e = secretOf(id).e; db.entries = db.entries.filter(x => x !== e); save(); };
  const unNever = origin => { db.never = db.never.filter(o => o !== str(origin)); save(); };
  function exportTo(file) {
    const all = db.entries.map(e => { const s = open(e); return s && { origin: e.origin, ...s }; }).filter(Boolean);
    fs.writeFileSync(file, P.formatCsv(all), { mode: 0o600 }); return all.length;
  }
  const savedKeys = () => db.entries.map(e => ({ origin: e.origin, username: open(e)?.username }));
  let importing = null;
  function importPreview(text) {
    importing = null;
    const { rows, invalid } = P.parseLogins(text), fresh = [], seen = savedKeys();
    for (const r of rows) if (!P.isDuplicate(seen, r)) { fresh.push(r); seen.push(r); }
    importing = { id: crypto.randomUUID(), rows: fresh };
    return { id: importing.id, fresh: fresh.length, duplicates: rows.length - fresh.length, invalid };
  }
  function importCancel(id) { if (importing?.id === id) importing = null; }
  function importApply(id) {
    if (!importing || importing.id !== id) throw new Error(tr("nothing to import"));
    if (!crypt.ok()) throw new Error(NO_KEYCHAIN());
    const seen = savedKeys(), rows = importing.rows.filter(r => !P.isDuplicate(seen, r));
    if (db.entries.length + rows.length > P.MAX_ENTRIES) throw new Error(tr("too many saved logins"));
    importing = null;
    if (rows.length) save({ ...db, entries: db.entries.concat(rows.map(({ origin, ...secret }) => entry(origin, secret))) });
    return { added: rows.length };
  }
  const pick = async (e, opts, kind) => { const r = await dialog[kind](BrowserWindow.fromWebContents(e.sender), opts); return r.canceled ? null : kind === "showSaveDialog" ? r.filePath : r.filePaths[0]; };
  const CSV = [{ name: "CSV", extensions: ["csv"] }];

  ipcMain.handle("passwords-bar", attempt((_e, what, id) => answer(str(what), str(id))));
  ipcMain.handle("passwords-list", attempt((_e, q) => list(q)));
  ipcMain.handle("passwords-reveal", attempt(async (_e, id) => ({ secret: await reveal(id) })));
  ipcMain.handle("passwords-copy", attempt(async (_e, id) => { await copy(id); return {}; }));
  ipcMain.handle("passwords-update", attempt((_e, id, patch) => { update(id, patch); return {}; }));
  ipcMain.handle("passwords-remove", attempt((_e, id) => { remove(id); return {}; }));
  ipcMain.handle("passwords-never-remove", attempt((_e, origin) => { unNever(origin); return {}; }));
  ipcMain.handle("passwords-export", attempt(async e => { await confirmOwner(tr("export the saved passwords")); const f = await pick(e, { defaultPath: "ownbrowse-passwords.csv", filters: CSV }, "showSaveDialog"); return f ? { count: exportTo(f) } : { count: 0 }; }));
  ipcMain.handle("passwords-import-pick", attempt(async e => {
    importing = null;
    const f = await pick(e, { properties: ["openFile"], filters: CSV }, "showOpenDialog"); if (!f) return { preview: null };
    if (fs.statSync(f).size > P.MAX_CSV) throw new Error(tr("that file is too large"));
    return { preview: importPreview(fs.readFileSync(f, "utf8")) };
  }));
  ipcMain.handle("passwords-import-cancel", attempt((_e, id) => importCancel(str(id))));
  ipcMain.handle("passwords-import-apply", attempt((_e, id) => importApply(str(id))));
  return { reload: () => { db = load(); cache = new Map(); refresh(); }, refresh, navigated, list, exportTo, importPreview, importApply, answer, reveal, copy, update, remove, FILE, noKeychain: v => { if (TEST_MODE) noKeychain = !!v; }, hasForm: id => forms.has(id) };
};
