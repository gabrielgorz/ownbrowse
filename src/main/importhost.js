// Import: find other browsers' profiles, read WITHOUT touching the origin, and keep the result until the person decides.
// The format and cleaning rules live in importer.js (tested). What depends on the disk and on SQLite goes here.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("./importer.js");

const MAX_JSON = 20 * 1024 * 1024, MAX_ARC_FILE = 100 * 1024 * 1024, MAX_DB = 1024 * 1024 * 1024;

// Where each browser keeps its profiles (only the PATHS; nothing is opened here).
function roots() {
  const h = os.homedir(), P = process.platform, localPart = process.env.LOCALAPPDATA || path.join(h, "AppData", "Local"), roaming = process.env.APPDATA || path.join(h, "AppData", "Roaming");
  const isMac = path.join(h, "Library", "Application Support");
  const chromium = P === "darwin" ? { Chrome: path.join(isMac, "Google", "Chrome"), Chromium: path.join(isMac, "Chromium"), Edge: path.join(isMac, "Microsoft Edge"), Brave: path.join(isMac, "BraveSoftware", "Brave-Browser") }
    : P === "win32" ? { Chrome: path.join(localPart, "Google", "Chrome", "User Data"), Edge: path.join(localPart, "Microsoft", "Edge", "User Data"), Brave: path.join(localPart, "BraveSoftware", "Brave-Browser", "User Data"), Chromium: path.join(localPart, "Chromium", "User Data") }
    : { Chrome: path.join(h, ".config", "google-chrome"), Chromium: path.join(h, ".config", "chromium"), Edge: path.join(h, ".config", "microsoft-edge"), Brave: path.join(h, ".config", "BraveSoftware", "Brave-Browser") };
  const firefox = P === "darwin" ? path.join(isMac, "Firefox", "Profiles") : P === "win32" ? path.join(roaming, "Mozilla", "Firefox", "Profiles") : path.join(h, ".mozilla", "firefox");
  const arc = P === "darwin" ? path.join(isMac, "Arc", "StorableSidebar.json") : null;   // Windows: Arc is a packaged app with a variable path; the person picks the file
  return { chromium, firefox, arc };
}
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const subfolders = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

module.exports = function createImporter({ TEST_MODE }) {
  let knownSources = new Map();   // id -> source (only what was DISCOVERED can be read)
  const pendingMap = new Map(); let nextId = 1;

  // Only lists (existence of folders and files). Nothing is read.
  function sources() {
    const list = [];
    // IN TEST we NEVER look at the real places: the test only sees the fake profiles it injects itself. (A test once read the real Chrome
    // because of a similar name; this guarantees it does not happen again.)
    if (TEST_MODE) { try { for (const f of JSON.parse(process.env.OWNBROWSE_PROFILES || "[]")) list.push({ name: String(f.name), kind: f.kind, dir: f.dir, file: f.file }); } catch { /* no test profiles */ } }
    else discoverReal(list);
    knownSources = new Map(list.map((f, i) => [`f${i}`, f]));
    return [...knownSources].map(([id, f]) => ({ id, name: f.name, kind: f.kind }));
  }
  function discoverReal(list) {
    const r = roots();
    for (const [family, root] of Object.entries(r.chromium)) for (const name of subfolders(root)) {
      if (name !== "Default" && !/^Profile \d+$/.test(name)) continue;
      const dir = path.join(root, name);
      if (exists(path.join(dir, tr("Bookmarks"))) || exists(path.join(dir, "History"))) list.push({ name: `${family} (${name})`, kind: "chromium", dir });
    }
    for (const name of subfolders(r.firefox)) { const dir = path.join(r.firefox, name); if (exists(path.join(dir, "places.sqlite"))) list.push({ name: `Firefox (${name.replace(/^[a-z0-9]+\./i, "")})`, kind: "firefox", dir }); }
    if (r.arc && exists(r.arc)) list.push({ name: "Arc (StorableSidebar.json)", kind: "file", file: r.arc });
  }

  // Copies the database (and the -wal, if any) into OUR temporary folder and reads the copy. The original file is never opened by SQLite
  // (opening the original can create -wal/-shm next to it, and would lock the source browser).
  function query(originalFile, queries) {
    const st = fs.statSync(originalFile); if (st.size > MAX_DB) throw new Error(tr("the database is too big (more than 1 GB)"));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-import-"));
    try {
      const copy = path.join(tmp, "copy.db");
      try { fs.copyFileSync(originalFile, copy); if (exists(originalFile + "-wal")) fs.copyFileSync(originalFile + "-wal", copy + "-wal"); }
      catch (e) { throw new Error(e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES" ? tr("the file is in use: close the other browser and try again") : tr("could not copy: {0}", e.message)); }
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(copy);
      try {
        db.exec("PRAGMA query_only = ON");
        // Chrome dates (microseconds since 1601, ~1.3e16) exceed 2^53: node:sqlite REFUSES to return those integers as Number. Reads as BigInt and converts (loses only 1-2 microseconds).
        return queries.map(sql => { const st = db.prepare(sql); st.setReadBigInts(true); return st.all().map(l => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))); });
      }
      catch (e) { throw new Error(tr("I did not understand the database ({0})", e.message.split("\n")[0])); }
      finally { try { db.close(); } catch { /* ja fechado */ } }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }   // the copy always goes away
  }
  const readJson = filePath => { const st = fs.statSync(filePath); if (st.size > MAX_JSON) throw new Error(tr("file too large")); return JSON.parse(fs.readFileSync(filePath, "utf8")); };

  function readSource(f) {
    const warnings = []; let bookmarks = [], history = [], arc = null;
    const attempt = (labelText, fn) => { try { fn(); } catch (e) { warnings.push(`${labelText}: ${e.message}`); } };
    if (f.kind === "chromium") {
      if (exists(path.join(f.dir, tr("Bookmarks")))) attempt("bookmarks", () => { bookmarks = I.chromiumBookmarks(readJson(path.join(f.dir, tr("Bookmarks")))); });
      if (exists(path.join(f.dir, "History"))) attempt("history", () => { const [rows] = query(path.join(f.dir, "History"), ["select url, title, last_visit_time from urls where hidden = 0 order by last_visit_time desc limit 10000"]); history = I.chromiumHistory(rows); });
    } else if (f.kind === "firefox") {
      const filePath = path.join(f.dir, "places.sqlite");
      attempt(tr("bookmarks and history"), () => {
        const [b, h] = query(filePath, ["select b.id, b.type, b.parent, b.title, b.dateAdded, b.guid, p.url from moz_bookmarks b left join moz_places p on b.fk = p.id limit 200000",
          "select url, title, last_visit_date from moz_places where hidden = 0 and last_visit_date is not null order by last_visit_date desc limit 10000"]);
        bookmarks = I.firefoxBookmarks(b); history = I.firefoxHistory(h);
      });
    } else if (f.kind === "file") {
      attempt("file", () => {
        const filePath = f.file, ext = path.extname(filePath).toLowerCase();
        if (!path.isAbsolute(filePath) || ![".md", ".markdown", ".json"].includes(ext)) throw new Error(tr("use the full path of a .md (Arc Data Export) or a .json (StorableSidebar)"));
        const st = fs.statSync(filePath); if (!st.isFile() || st.size > MAX_ARC_FILE) throw new Error(tr("invalid or too large file"));
        const text = fs.readFileSync(filePath, "utf8");
        if (ext === ".json") {
          let j; try { j = JSON.parse(text); } catch { throw new Error(tr("not a valid JSON")); }
          const parsed = I.arcStructured(j);
          if (parsed) {
            const { bookmarks: favorites, ignored, ...structured } = parsed;
            arc = structured; bookmarks = favorites;
            warnings.push(tr("Ignored: passwords, cookies, tokens, history, and signed-in sessions."));
            if (ignored) warnings.push(tr("{0} invalid entries or unsupported preferences ignored.", ignored));
            return;
          }
          bookmarks = I.arcJson(j);
        } else bookmarks = I.arcMarkdown(text);
        warnings.push(tr("Arc links are imported as bookmarks only. This import does not restore spaces, tab order, pinning, preferences, history, passwords, and signed-in sessions."));
      });
    } else throw new Error(tr("unknown source type"));
    if (!bookmarks.length && !history.length && !arc?.spaces.length && !Object.keys(arc?.preferences || {}).length && warnings.length) throw new Error(warnings.join("; "));
    return { bookmarks, history, warnings, arc };
  }

  // Reads a DISCOVERED source (by id) or a file the person picked. Keeps the result; nothing is imported yet.
  function readIt({ id, file }) {
    let source;
    if (typeof file === "string" && file) source = { name: `Arc (${path.basename(file)})`, kind: "file", file: file.trim() };
    else { source = knownSources.get(String(id)); if (!source) throw new Error(tr("unknown source: list the sources again")); }
    const r = readSource(source), rev = nextId++;
    pendingMap.set(rev, { ...r, name: source.name });
    const arc = r.arc && {
      preferences: r.arc.preferences,
      spaces: r.arc.spaces.map(s => ({ name: s.name, tabs: s.tabs.map(t => ({ label: I.sample([t])[0], pinned: t.pinned })) })),
    };
    return { id: rev, source: { name: source.name, kind: source.kind },
      bookmarks: { n: r.bookmarks.length, sample: I.sample(r.bookmarks, arc ? r.bookmarks.length : undefined) },
      history: { n: r.history.length, sample: I.sample(r.history) }, warnings: r.warnings, arc };
  }
  const consume = id => { const p = pendingMap.get(id); pendingMap.delete(id); return p || null; };
  const discard = id => pendingMap.delete(id);
  return { sources, readIt, consume, discard };
};
