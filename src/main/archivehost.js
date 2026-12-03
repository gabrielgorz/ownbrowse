// Tab archive: stores in userData/archive.json (only the browser writes; outside the folder the agent edits) what left the sidebar for being idle.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const ARCHIVE_RULES = require("./archive.js");

module.exports = function createArchive({ DATA_DIR, openIt }) {
  const FILE = path.join(DATA_DIR, "archive.json");
  const read = () => { try { return ARCHIVE_RULES.cleanArchive(JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch { return []; } };
  const write = tabs => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify({ version: 1, tabs }, null, 2)); fs.renameSync(FILE + ".tmp", FILE); } catch (e) { console.error(tr("could not save the tab archive:"), e.message); } };
  const store = newItems => { if (newItems.length) write(ARCHIVE_RULES.append(read(), newItems)); };
  ipcMain.handle("archive-list", () => read());
  ipcMain.handle("archive-reopen", (_e, url, at) => {   // by address + date: removes from the archive and opens in a new tab (the address goes through the normal validation of open)
    const all = read(), i = all.findIndex(x => x.url === url && x.at === at); if (i < 0) return { ok: false, error: tr("that tab is no longer in the archive") };
    const [x] = all.splice(i, 1); write(all); openIt(x.url); return { ok: true };
  });
  ipcMain.handle("archive-clear", () => { write([]); return { ok: true }; });
  return { read, store, FILE };
};
