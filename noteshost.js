// Notes: one .md per note in userData/notes/ (only the browser writes; private). Remove MOVES to notes/.removed/ (nothing is deleted for good).
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const N = require("./notes.js");

module.exports = function createNotes({ DATA_DIR }) {
  const DIR = path.join(DATA_DIR, "notes"), REM = path.join(DIR, ".removed");
  const exists = n => fs.existsSync(path.join(DIR, n));
  function list() {
    let names; try { names = fs.readdirSync(DIR).filter(N.isValidName).sort().reverse().slice(0, N.MAX_NOTES); } catch { return []; }
    return names.map(name => { try { const p = path.join(DIR, name), st = fs.lstatSync(p); if (!st.isFile() || st.size > N.MAX_TEXT * 4) return null; const text = N.cleanText(fs.readFileSync(p, "utf8")); return { name, title: N.titleOf(text), text }; } catch { return null; } }).filter(Boolean);
  }
  function create(text, page) {
    const body = N.buildNote(text, page); if (!body) throw new Error(tr("the note is empty"));
    fs.mkdirSync(DIR, { recursive: true });
    const name = N.fileName(body, Date.now(), exists); fs.writeFileSync(path.join(DIR, name), body + "\n", { flag: "wx" }); return name;
  }
  function remove(name) {
    if (!N.isValidName(name) || !exists(name)) throw new Error(tr("that note no longer exists"));
    fs.mkdirSync(REM, { recursive: true }); let destination = path.join(REM, name); if (fs.existsSync(destination)) destination = path.join(REM, `${Date.now()}-${name}`);
    fs.renameSync(path.join(DIR, name), destination);
  }
  const attempt = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
  ipcMain.handle("notes-list", () => list());
  ipcMain.handle("notes-create", attempt(async (_e, text, page) => ({ name: create(String(text ?? ""), page && typeof page === "object" ? { url: page.url, title: page.title } : null) })));
  ipcMain.handle("notes-remove", attempt(async (_e, name) => { remove(String(name)); return {}; }));
  return { list, create, remove, DIR, REM };
};
