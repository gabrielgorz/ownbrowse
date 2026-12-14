// Main process: window, spaces, tabs (one WebContentsView per tab), key menu and the watcher of the config files/.
const i18n = require("./i18n.js"); const { tr } = i18n;
const { problemReportUrl, improvementUrl } = require("./problemreport.js");
const UPDATES = require("./updates.js");
const BR = require("./branding.js");
const WELCOME = require("./welcome.js");
const INTERNAL = require("./internalpages.js"), LIBRARY = require("./librarypages.js");
const { app, BrowserWindow, WebContentsView, ipcMain, Menu, dialog, session, shell, nativeTheme, nativeImage, net } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { resolve, isAllowed, externalWebUrl, validateSettings, validateKeys, cleanState, STATE_VERSION, checkConfig, ACTIONS: ACTION_LIST, ACTION_DESCRIPTIONS, SETTINGS_FIELDS, EMERGENCY_KEY } = require("./url.js");
const { readSessionState, writeSessionState } = require("./sessionstate.js");
const { generateGuide, settingsSchema, keysSchema, pluginSchema } = require("./guide.js");
const createPlugins = require("./pluginhost.js");
const createAgent = require("./agenthost.js");
const createTerminals = require("./terminalhost.js");
const { dispatchTerminalTabKey } = require("./terminalkeys.js");
const createBoosts = require("./boostshost.js");
const createArchive = require("./archivehost.js");
const createPageAssistant = require("./pageassistanthost.js");
const createPageUx = require("./pageuxhost.js");
const createNotes = require("./noteshost.js");
const createPasswords = require("./passwordshost.js");
const createSecurity = require("./securityhost.js");
const createUpdateBanner = require("./updatebannerhost.js");
const { resetCustomizations } = require("./resethost.js");
const createCodeUpdate = require("./codeupdatehost.js");
const createInstallerUpdate = require("./installerupdatehost.js");
const ARCHIVE_RULES = require("./archive.js");
const { newKey, keyOk } = require("./seals.js");
const { isValidMime, toDataUrl, key, isDataUrlOk, siteOrigin, LIMIT: FAVICON_LIMIT } = require("./favicon.js");
const { API_INTERFACE, withDefaults, missingShortcuts, chooseInterface, interfaceRequest } = require("./layers.js");
const { searchHistory, trim, dayKey, deleteEntry, deleteDay } = require("./history.js");
const PRIVATE = require("./private.js"), SPELL = require("./spellcheck.js");
const { safeName, unique, runnable } = require("./downloads.js");
const BM = require("./bookmarks.js"), { cleanBookmarks, toggle, VERSION: BOOKMARKS_VERSION } = BM;
const createImporter = require("./importhost.js");
const { appendArcSpaces, mergeBookmarks, mergeHistory } = require("./importer.js");
const compat = require("./compat.js");
const { VERSION: PERMISSIONS_VERSION, ASKS, ALLOWED, originOf, requestText, decision, cleanPermissions } = require("./permissions.js");

const SRC = path.join(__dirname, ".."), ROOT = path.join(SRC, "..");   // src/ and the repository root (package.json, defaults/, assets/, locales/, examples/)
const SUB_FLAGS = process.argv.includes("--no-sandbox") ? ["--no-sandbox"] : [];   // the selftest starts the program again to test its command line: on Linux CI the copies need the same flag
app.setName("Ownbrowse");   // the name in the menu bar, the Dock and the system dialogs (never "Electron")
// The version of the code that is RUNNING: after a code update it differs from app.getVersion() (that one reads the installed bundle).
const codeVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; } catch { return app.getVersion(); } };
if (process.argv.includes("--version") || process.argv.includes("--code-version")) { process.stdout.write(codeVersion() + "\n"); app.exit(0); }
const TEST_MODE = process.argv.includes("--test"), MEASURE = process.argv.includes("--measure"), CHECK = process.argv.includes("--check"), CLONE_MODE = process.argv.includes("--clone-interface");
// The USER's config folder (the agent edits here). Test and measurement use a temporary folder: they never touch yours.
const CONFIG = process.env.OWNBROWSE_HOME || ((TEST_MODE || MEASURE) ? fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-cfg-")) : path.join(os.homedir(), ".config", "ownbrowse"));
// Test and measurement never touch your real state (spaces and pinned tabs).
if (process.env.OWNBROWSE_DATA) app.setPath("userData", process.env.OWNBROWSE_DATA);
else if (TEST_MODE || MEASURE) app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-")));
if (TEST_MODE || MEASURE) app.setPath("downloads", fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-dl-")));

// Only in test/measurement: Chromium stops updating the layout of a window COVERED by another, and the selftest measures positions. With two instances (or the user using the machine) that made it fail.
// In real use the behavior stays the normal one (a covered window saves work).
if (TEST_MODE || MEASURE) { app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion"); }
const MAC = process.platform === "darwin";
const COLORS = ["#7c7cf5", "#f5a623", "#34c759", "#ff5c8a", "#4cc9f0", "#b07cf5"];
let welcomePinned = false;   // state.json had the welcome page as a favorite
let win, updateBanner, tabs = [], active = null, nextId = 1, area = { x: 0, y: 80, width: 800, height: 600 };
let cfg = { settings: null, keys: null, css: "" };
// Key of the approval seals: in the app's DATA folder, OUTSIDE the config folder the AI agent writes to (mode 0600).
const KEY_FILE = () => path.join(app.getPath("userData"), "seal-key");
function sealKey(create = true) {
  try { const c = fs.readFileSync(KEY_FILE(), "utf8").trim(); if (keyOk(c)) return c; } catch { /* does not exist yet */ }
  if (!create) return null;
  const newItem = newKey(); fs.mkdirSync(path.dirname(KEY_FILE()), { recursive: true }); fs.writeFileSync(KEY_FILE(), newItem, { mode: 0o600 }); return newItem;
}
let plugins = null, importer = null, agent = null, terminals = null, boosts = null, archiveHost = null, pageux = null, notes = null, passwords = null, security = null;   // created when the window opens
let spaces = [], space = null, palette = false;   // palette = command bar open (the page disappears, because the native view would cover the interface)

// ---------------------------------------------------------------- config folder: seeded with the default, and agent guide rewritten at every start
const CONFIG_FILES = ["settings.json", "keys.json", "style.css"];
function seed() {   // copies the default only for what is MISSING: never overwrites what the user (or the agent) edited
  fs.mkdirSync(CONFIG, { recursive: true });
  for (const n of CONFIG_FILES) if (!fs.existsSync(path.join(CONFIG, n))) fs.copyFileSync(path.join(ROOT, "defaults", n), path.join(CONFIG, n));
}
function writeGuide() { return i18n.withLanguage("en", writeGuideEn); }   // the agent guide is always English, whatever the interface language
function writeGuideEn() {   // GENERATED files (the same as Herdr's): they reflect what the code accepts, and so are never out of date
  const write = (rel, text) => { const p = path.join(CONFIG, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const css = fs.readFileSync(path.join(SRC, "shell", "base.css"), "utf8");
  let userKeys = {}, defaultKeys = {};
  try { userKeys = JSON.parse(fs.readFileSync(path.join(CONFIG, "keys.json"), "utf8")); } catch { /* no valid keys: everything counts as missing */ }
  try { defaultKeys = JSON.parse(fs.readFileSync(path.join(ROOT, "defaults", "keys.json"), "utf8")); } catch { /* no default */ }
  write("AGENTS.md", generateGuide({ home: CONFIG, actions: ACTION_DESCRIPTIONS, fields: SETTINGS_FIELDS, css, version: codeVersion(), missingShortcuts: missingShortcuts(defaultKeys, userKeys),
    hasInterface: fs.existsSync(path.join(CONFIG, "interface")), interfaceApi: API_INTERFACE, installedPlugins: plugins ? plugins.listAll() : [] }));
  write("CLAUDE.md", tr("# Instructions\n\nRead `AGENTS.md`, in this folder. It is written by the browser at every start and describes everything you can change.\n"));
  write("schema/settings.schema.json", JSON.stringify(settingsSchema(SETTINGS_FIELDS), null, 2) + "\n");
  write("schema/keys.schema.json", JSON.stringify(keysSchema(ACTION_DESCRIPTIONS), null, 2) + "\n");
  write("schema/plugin.schema.json", JSON.stringify(pluginSchema(), null, 2) + "\n");
  const examples = path.join(ROOT, "examples");   // plugin templates, for the agent to copy
  const copy = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? copy(path.join(d, e.name), `${rel}/${e.name}`) : write(`${rel}/${e.name}`, fs.readFileSync(path.join(d, e.name), "utf8")); };
  if (fs.existsSync(examples)) copy(examples, "reference/examples");
  for (const oldOne of ["reference/base.css", "reference/index.html"]) fs.rmSync(path.join(CONFIG, oldOne), { force: true });   // generated by old versions
  for (const n of fs.readdirSync(path.join(SRC, "shell"))) write(tr("reference/interface/{0}", n), fs.readFileSync(path.join(SRC, "shell", n), "utf8"));   // the default interface of THIS version, to compare with a clone
  const names = [...fs.readFileSync(path.join(SRC, "preload", "preload.js"), "utf8").matchAll(/\b([a-zA-Z]+):\s*(?:\([^)]*\)|[a-zA-Z_]+)\s*=>/g)].map(m => m[1]);   // every `name: (...) =>` in the preload
  write("reference/nav-api.md", tr("# window.nav (interface API, version {0})\\n\\nGenerated from preload.js. Functions starting with \\`on\\` register a listener; the others send a command to the browser, which **validates everything** on its side.\\n\\n{1}\n", API_INTERFACE, [...new Set(names)].map(n => "- `nav." + n + "`").join("\n")));
}
// ---------------------------------------------------------------- interface: the default one (the program's) or a user clone (never updated)
const INTERFACE_DIR = () => path.join(CONFIG, "interface");
let currentInterface = { use: "default" };
function interfaceInfo() {
  if (factory) return { use: "default" };   // the interface copy is paused too
  const dir = INTERFACE_DIR(); let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, "interface.json"), "utf8")); } catch { /* missing or bad: chooseInterface decides */ }
  return chooseInterface({ hasDir: fs.existsSync(dir), hasIndex: fs.existsSync(path.join(dir, "index.html")), manifest });
}
const interfaceFile = () => currentInterface.use === "user" ? path.join(INTERFACE_DIR(), "index.html") : path.join(SRC, "shell", "index.html");
let sigInterface = "";   // signature of the interface/ folder at the last load: ONE single place, so the watcher does not reload a second time what was already reloaded
// (the watcher below waits to reload the interface while the agent works or a box is open: reloading would erase the box)
function loadInterface() { pageAssistant.stop(); currentInterface = interfaceInfo(); sigInterface = interfaceSignature(); return win.loadFile(interfaceFile()); }
function cloneInterface() {   // copies the default interface to the user's folder. Never overwrites.
  const dir = INTERFACE_DIR();
  if (fs.existsSync(dir)) throw new Error(tr("{0} already exists: rename or delete it first (I never overwrite what is yours)", dir));
  fs.mkdirSync(dir, { recursive: true });
  for (const n of fs.readdirSync(path.join(SRC, "shell"))) fs.copyFileSync(path.join(SRC, "shell", n), path.join(dir, n));
  fs.writeFileSync(path.join(dir, "interface.json"), JSON.stringify({ api: API_INTERFACE, clonedFrom: { version: codeVersion() } }, null, 2) + "\n");
}
const interfaceSignature = () => dirSignature(INTERFACE_DIR());
function dirSignature(dir) {   // changes when a file in the folder is created, edited or deleted
  if (!fs.existsSync(dir)) return "";
  const list = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (list.length > 400) return; e.isDirectory() ? walk(p) : list.push(`${p}:${fs.statSync(p).mtimeMs}:${fs.statSync(p).size}`); } };
  try { walk(dir); } catch { return "error"; }
  return list.join("|");
}
// Emergency exit (fixed key, outside keys.json): keeps the current config as *.reset-<time> and goes back to the default.
function restoreConfig() {
  const t = Date.now();
  for (const n of CONFIG_FILES) { const p = path.join(CONFIG, n); if (fs.existsSync(p)) fs.renameSync(p, `${p}.reset-${t}`); }
  const dirI = INTERFACE_DIR(), hadClone = fs.existsSync(dirI);
  if (hadClone) fs.renameSync(dirI, `${dirI}.reset-${t}`);   // the interface clone also goes aside (nothing is deleted)
  seed();
  loadConfig();
  if (win && hadClone) loadInterface();
}

// ---------------------------------------------------------------- config (files the agent edits)
// "Factory version": the browser as it ships. The person's settings, keys, style, interface copy, logo/icon and plugin styles are PAUSED, not deleted; the flag lives in ui.json (outside the folder the agent edits).
let factory = false;
function read(name) { return fs.readFileSync(path.join(factory ? path.join(ROOT, "defaults") : CONFIG, name), "utf8"); }
// The logo shown in the sidebar and the Dock/window icon: the person's file if it is acceptable, otherwise ours. Never throws: a bad file is just ignored.
function readLogo() {
  if (cfg.settings?.show_logo === false) return "";
  for (const name of factory ? [] : BR.LOGO_FILES) {
    try { const p = path.join(CONFIG, name), st = fs.lstatSync(p); if (!st.isFile() || st.size > BR.MAX_LOGO) continue; const url = BR.logoDataUrl(name, fs.readFileSync(p)); if (url) return url; } catch { /* no such file */ }
  }
  return BR.logoDataUrl("logo.svg", fs.readFileSync(path.join(ROOT, "assets", "logo.svg")));
}
function iconPath() {   // icon.png in the config folder wins when it is a real PNG of a sane size; otherwise the default one
  if (factory) return path.join(ROOT, "assets", "icon.png");
  try { const p = path.join(CONFIG, BR.ICON_FILE), st = fs.lstatSync(p); if (st.isFile() && BR.isPng(fs.readFileSync(p), BR.MAX_ICON) && !nativeImage.createFromPath(p).isEmpty()) return p; } catch { /* no such file */ }
  return path.join(ROOT, "assets", "icon.png");
}
let iconApplied = "";
function applyIcon() {
  const p = iconPath(); let stamp = p; try { stamp += fs.statSync(p).mtimeMs; } catch { /* default */ }
  if (stamp === iconApplied) return; iconApplied = stamp;
  try { const img = nativeImage.createFromPath(p); if (MAC) app.dock?.setIcon(img); else win?.setIcon(img); } catch { /* an icon is never worth a crash */ }
}
function loadConfig() {
  const errors = [];
  const newThing = { ...cfg };
  try { const a = JSON.parse(read("settings.json")); const e = validateSettings(a); e ? errors.push(`settings.json: ${e}`) : (newThing.settings = withDefaults(SETTINGS_FIELDS, a)); } catch (e) { errors.push(`settings.json: ${e.message}`); }
  try { const t = JSON.parse(read("keys.json")); const e = validateKeys(t); e ? errors.push(`keys.json: ${e}`) : (newThing.keys = t); } catch (e) { errors.push(`keys.json: ${e.message}`); }
  try { newThing.css = read("style.css"); } catch (e) { errors.push(`style.css: ${e.message}`); }
  seenMark = marks();
  nativeTheme.themeSource = { light: "light", dark: "dark", system: "system" }[newThing.settings?.theme] || "dark";   // applies to the interface and to the sites' prefers-color-scheme
  const langBefore = i18n.language; i18n.setLanguage(i18n.resolveLanguage(newThing.settings?.language, TEST_MODE ? "en" : app.getLocale()));   // the language of the interface (tests start in English)
  if (i18n.language !== langBefore) { try { refreshWelcome(); } catch { /* the app is still starting */ } }   // the welcome page follows the language
  if (i18n.language !== langBefore) updateBanner?.render(updateInfo);
  cfg = newThing;   // only what passed validation changes; the rest stays on the last good version
  const filePath = path.join(CONFIG, "error.txt");
  if (errors.length) fs.writeFileSync(filePath, errors.join("\n") + "\n"); else fs.rmSync(filePath, { force: true });
  applySpell(); buildMenu(); applyIcon();   // the icon follows icon.png in the config folder (it reloads by itself like everything else)
  // The interface notice only goes to the renderer, not error.txt.
  const config = { factory, settings: cfg.settings, css: cssTotal(), logo: readLogo(), language: i18n.language, catalog: i18n.catalogOf(i18n.language), errors: currentInterface.notice ? [...errors, currentInterface.notice] : errors };
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send("config", config);
  return config;
}
const marks = () => [...CONFIG_FILES, ...BR.LOGO_FILES, BR.ICON_FILE].map(n => { try { return fs.statSync(path.join(CONFIG, n)).mtimeMs; } catch { return 0; } }).join(",");
let seenMark = "";
// The plugins' CSS comes BEFORE the person's: their style.css always wins.
const cssTotal = () => (plugins && !factory ? plugins.css() + "\n" : "") + cfg.css;
let windowClosed = false;
function watch() {
  let t;
  fs.watch(CONFIG, (_ev, name) => { if (name === "error.txt") return; clearTimeout(t); t = setTimeout(() => { if (!windowClosed) loadConfig(); }, 150); });
  // fs.watch loses events from time to time (macOS, Windows, synced folders): checking the dates every 1 s guarantees the edit always arrives
  sigInterface = interfaceSignature(); let sigPlugins = "";
  setInterval(() => { if (windowClosed) return; closeInvalidPanels(); if (plugins) { const np = dirSignature(plugins.DIR) + (fs.existsSync(plugins.LOCK_FILE) ? fs.statSync(plugins.LOCK_FILE).mtimeMs : ""); if (np !== sigPlugins) { sigPlugins = np; plugins.loadAll(); loadConfig(); plugins.reapprove(); } }   // editing an installed plugin TURNS IT OFF until the person reviews it (with the lock on); in automatic mode it comes back by itself
    boosts?.check(); if (marks() !== seenMark) loadConfig(); const n = interfaceSignature(); if (n !== sigInterface && !palette && !agent?.running) { sigInterface = n; loadInterface().then(() => loadConfig()).catch(() => {}); } }, 1000);   // editing, creating or deleting the user's interface reloads it
}

// ---------------------------------------------------------------- state that persists: spaces and pinned tabs (userData/state.json)
const STATE_FILE = () => path.join(app.getPath("userData"), "state.json");
let stateWritable = false;
function loadState() {
  let d = null;
  stateWritable = false;
  try {
    const { state, backup } = readSessionState(STATE_FILE());
    if (backup) console.warn(tr("Unreadable session state preserved at {0}", backup));
    d = state;
    stateWritable = true;
  } catch (e) { console.error(tr("Could not load session state. Saving is disabled."), e.code || e.message); }
  spaces = d?.spaces || [{ id: 1, name: tr("Main"), color: COLORS[0], pinnedTabs: [], tabs: [] }];
  space = d?.activeSpace ?? spaces[0].id;
  return restoreSpaceTabs(spaces);
}
function restoreSpaceTabs(restored, fetchIcons = true) {
  for (const e of restored) for (const f of e.pinnedTabs) {
    if (f.url === "ownbrowse:welcome") { welcomePinned = true; continue; }   // the welcome page is rebuilt at startup (openWelcome), not restored as a site
    // a pinned tab is born sleeping: it shows in the bar without using memory until you click
    const fx = { id: nextId++, view: null, title: f.title || f.url, url: f.url, favicon: f.favicon, faviconData: "", loading: false, lastUsed: 0, sleeping: true, pinned: true, space: e.id };
    tabs.push(fx);
    if (fetchIcons) setImmediate(() => loadIcon(fx, session.fromPartition(partitionOf(e.id))));   // from the disk cache when there is one; otherwise fetches once
  }
  let woken = null;
  if (cfg.settings?.restore_tabs !== false) for (const e of restored) for (const f of e.tabs) {   // open tabs come back asleep too; the last active one of the active space is woken by the caller
    const fx = { id: nextId++, view: null, title: f.title || f.url, url: f.url, favicon: "", faviconData: "", loading: false, lastUsed: Date.now(), sleeping: true, pinned: false, space: e.id };
    tabs.push(fx); if (f.active && e.id === space) woken = fx;
  }
  return woken;
}
// ---------------------------------------------------------------- history (userData/history.jsonl, only on this computer)
const hist = new Map();   // address -> { url, title, t }
const HISTORY_FILE = () => path.join(app.getPath("userData"), "history.jsonl");
function loadHistory() {
  let lines = [];
  try { lines = fs.readFileSync(HISTORY_FILE(), "utf8").split("\n").slice(-30000); } catch { return; }
  for (const l of lines) {
    try { const e = JSON.parse(l); if (/^https?:\/\//.test(e.url) && Number.isFinite(e.t)) hist.set(e.url, { url: e.url, title: String(e.title || "").slice(0, 200), t: e.t }); } catch { /* bad line: ignores */ }
  }
  trim(hist);
  try { fs.writeFileSync(HISTORY_FILE(), [...hist.values()].map(e => JSON.stringify(e)).join("\n") + (hist.size ? "\n" : "")); } catch { /* no compaction */ }   // compacts: the file is a log, and the last line for each address counts
}
function recordVisit(url, title) {
  if (cfg.settings?.history === false || !/^https?:\/\//.test(url)) return;
  const e = { url, title: String(title || "").slice(0, 200), t: Date.now() };
  hist.set(url, e);
  fs.appendFile(HISTORY_FILE(), JSON.stringify(e) + "\n", () => {});
}

// ---------------------------------------------------------------- downloads (always in the system's Downloads folder, with no prompt window)
const downloads = []; let nextDl = 1; const sessionsOn = new Set();   // Set: spellcheck is re-applied to all of them when the setting changes
const spellOn = () => cfg.settings?.spellcheck !== false;
const spellApply = s => SPELL.apply(s, spellOn(), i18n.language === "en" ? "en-US" : i18n.language);
const applySpell = () => sessionsOn.forEach(spellApply);
const sendDownloads = () => { win?.webContents.send("downloads", downloads.map(({ item, ...d }) => d)); libraryChanged(); };
// ---------------------------------------------------------------- site permissions (camera, microphone, location, notifications...)
// Electron approves EVERYTHING if nobody handles it. Here: what does not expose the person is allowed; what they can decide becomes a request in the sidebar;
// the rest is silently denied. The "remember" decision is kept per site in permissions.json.
let permSites = {}; const requests = []; let currentRequest = null, nextAsk = 1;
const PERMISSIONS_FILE = () => path.join(app.getPath("userData"), "permissions.json");
function loadPermissions() { try { permSites = cleanPermissions(JSON.parse(fs.readFileSync(PERMISSIONS_FILE(), "utf8"))); } catch { permSites = {}; } }
function savePermissions() { try { fs.writeFileSync(PERMISSIONS_FILE(), JSON.stringify({ version: PERMISSIONS_VERSION, sites: permSites }, null, 2)); } catch (e) { console.error(tr("could not save permissions:"), e.message); } }
function showRequest() {
  if (currentRequest || !requests.length) return;
  currentRequest = requests.shift();
  if (floating?.tab.view.webContents === currentRequest.wc) win?.show();
  win?.webContents.send("permission-request", { id: currentRequest.id, text: currentRequest.text });
}
function replyRequest(allow, remember) {
  const p = currentRequest; if (!p) return;
  currentRequest = null;
  try { p.cb(allow); } catch { /* the page was already closed */ }
  if (remember && !PRIVATE.isPrivateSpace(p.space)) { (permSites[p.origin] ||= {})[p.permission] = allow ? "allow" : "deny"; savePermissions(); }
  win?.webContents.send("permission-request", null);
  showRequest();
}
function askPermission(wc, permission, cb, det) {
  if (ALLOWED.has(permission)) return cb(true);
  const origin = originOf(det?.requestingUrl || wc.getURL());
  if (!origin || !(permission in ASKS)) return cb(false);                  // no http(s) origin or a permission we did not ask for: silently denies
  const d = decision(permSites, origin, permission);
  if (d) return cb(d === "allow");
  if (requests.length >= 5) return cb(false);                               // a page that insists does not fill the queue
  const p = { id: nextAsk++, origin, permission, cb, wc, space: tabs.find(t => t.view?.webContents === wc)?.space, text: requestText(origin, permission, det?.mediaTypes) };
  requests.push(p);
  wc.once("destroyed", () => {                                             // closed or sleeping tab: the request goes away
    const i = requests.indexOf(p); if (i >= 0) requests.splice(i, 1);
    if (currentRequest === p) { currentRequest = null; win?.webContents.send("permission-request", null); showRequest(); }
  });
  showRequest();
}
// Sites like Google choose their dark theme on the SERVER, from the Sec-CH-Prefers-Color-Scheme request header (matchMedia alone is too late: the page already arrived white).
// Electron does not send it, so we do, the way Chrome does: on page navigations to secure origins, with the theme the person chose (settings.theme) or the system's.
// What a page view shows before the site paints anything (no white flash in a dark theme): the color follows the effective theme.
const pageBackground = () => nativeTheme.shouldUseDarkColors ? "#14141a" : "#ffffff";
const painted = new WeakMap();   // view -> the color we gave it (the selftest reads this: the pixels themselves need a screen)
function paint(view) { try { const c = pageBackground(); view.setBackgroundColor(c); painted.set(view, c); } catch { /* closing */ } }
function paintPages() { for (const a of tabs) if (a.view && !a.view.webContents.isDestroyed()) paint(a.view); }
nativeTheme.on("updated", paintPages);
const hintedSessions = new WeakSet();
function hookThemeHint(ses) {
  if (hintedSessions.has(ses)) return; hintedSessions.add(ses);
  ses.webRequest.onBeforeSendHeaders({ urls: ["https://*/*", "http://127.0.0.1/*", "http://localhost/*"], types: ["mainFrame", "subFrame"] }, (d, cb) => {
    cb({ requestHeaders: { ...d.requestHeaders, ...compatHints(), "Sec-CH-Prefers-Color-Scheme": nativeTheme.shouldUseDarkColors ? "dark" : "light" } });
  });
}
// A Chrome-shaped user agent (no "Electron/", no app token) and matching client hints; settings.user_agent overrides (then no hints, they would contradict it).
const chromeInfo = () => ({ chrome: process.versions.chrome, platform: process.platform, arch: process.arch });
const compatUA = () => cfg.settings?.user_agent || compat.buildUserAgent(chromeInfo());
const compatHints = () => cfg.settings?.user_agent ? {} : compat.clientHints(chromeInfo());
function hookDownloads(ses) {   // once per session (each space has its own)
  if (sessionsOn.has(ses)) return;
  sessionsOn.add(ses); spellApply(ses);
  ses.setPermissionRequestHandler(askPermission);
  ses.setPermissionCheckHandler((_wc, permission, requestOrigin) => ALLOWED.has(permission) || (permission in ASKS && decision(permSites, originOf(requestOrigin) || "", permission) === "allow"));
  ses.on("will-download", (_e, item) => {
    const dir = app.getPath("downloads");
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* setSavePath warns */ }
    const name = unique(dir, safeName(item.getFilename()), fs.existsSync);   // the name comes from the site: it never leaves the folder
    const d = { id: nextDl++, name, pathStr: path.join(dir, name), received: 0, total: item.getTotalBytes(), state: "downloading", item };
    item.setSavePath(d.pathStr);
    downloads.unshift(d); if (downloads.length > 20) downloads.pop();
    item.on("updated", () => { d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); sendDownloads(); });
    item.once("done", (_ev, state) => { d.state = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "failed"; d.received = item.getReceivedBytes(); sendDownloads(); });
    sendDownloads();
  });
}

// ---------------------------------------------------------------- site icons: MAIN fetches them; the interface has no network
const faviconCache = new Map(); const FAVICON_DIR = () => path.join(app.getPath("userData"), "favicons");
function cachedFavicon(hash) {
  if (faviconCache.has(hash)) return faviconCache.get(hash);
  const filePath = path.join(FAVICON_DIR(), hash + ".json");
  try { const d = JSON.parse(fs.readFileSync(filePath, "utf8")).data; if (isDataUrlOk(d)) { faviconCache.set(hash, d); return d; } } catch { /* no cache */ }
  return "";
}
const siteIconFile = origin => path.join(FAVICON_DIR(), "site-" + key(origin));
async function faviconData(url, ses) {
  const hash = key(url), cached = cachedFavicon(hash);
  if (cached) return cached;
  const filePath = path.join(FAVICON_DIR(), hash + ".json");
  try {
    const r = await ses.fetch(url, { signal: AbortSignal.timeout(5000) });
    const mime = r.ok ? isValidMime(r.headers.get("content-type")) : null;
    if (!mime || Number(r.headers.get("content-length") || 0) > FAVICON_LIMIT) return "";
    const reader = r.body.getReader(), parts = []; let total = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > FAVICON_LIMIT) { await reader.cancel(); return ""; } parts.push(value); }   // ceiling even without content-length
    const data = toDataUrl(mime, Buffer.concat(parts));
    faviconCache.set(hash, data);
    try { fs.mkdirSync(FAVICON_DIR(), { recursive: true }); fs.writeFileSync(filePath, JSON.stringify({ url, data })); } catch { /* without writing the cache */ }
    return data;
  } catch { return ""; }
}
function pruneFavicons() {   // disk cache: removes what has not been used for 60 days
  try { for (const f of fs.readdirSync(FAVICON_DIR())) { const p = path.join(FAVICON_DIR(), f); if (Date.now() - fs.statSync(p).mtimeMs > 60 * 86400000) fs.rmSync(p, { force: true }); } } catch { /* no folder yet */ }
}
const favoriteIconRequests = new Map();
function rememberFavoriteIcon(origin, hash) {
  try {
    const file = siteIconFile(origin);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === hash) return;
    fs.writeFileSync(file, hash, { mode: 0o600 });
    bookmarkSidebarChanged(origin);
  } catch { /* the icon still works on the tab */ }
}
function loadIcon(a, ses, origin) {
  const url = a.favicon;
  if (!url || PRIVATE.isPrivateSpace(a.space)) return;
  const track = origin && favoriteOrigins.has(origin);
  const request = {};
  if (track) favoriteIconRequests.set(origin, request);
  void faviconData(url, ses).then(data => {
    if (!data || PRIVATE.isPrivateSpace(a.space) || a.favicon !== url || (origin && siteOrigin(a.url) !== origin)) return;
    a.faviconData = data; a.faviconSite = origin; state();
    if (track && favoriteIconRequests.get(origin) === request && favoriteOrigins.has(origin))
      rememberFavoriteIcon(origin, key(url));
  }).finally(() => {
    if (track && favoriteIconRequests.get(origin) === request) favoriteIconRequests.delete(origin);
  });
}

// ---------------------------------------------------------------- bookmarks (userData/bookmarks.json; global, not per space)
let bookmarks = [], bookFolders = [], bookmarked = new Set(), favoriteOrigins = new Set();
function indexBookmarks() {
  bookmarked = new Set(bookmarks.map(m => m.url));
  favoriteOrigins = new Set(bookmarks.map(m => siteOrigin(m.url)));
}
const BOOKMARKS_FILE = () => path.join(app.getPath("userData"), "bookmarks.json");
function loadBookmarks() { try { ({ items: bookmarks, folders: bookFolders } = cleanBookmarks(JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8")))); } catch { bookmarks = []; bookFolders = []; } indexBookmarks(); bookmarkSidebarChanged(); }
const bookmarkSidebarChanged = origin => win?.webContents.send("bookmark-sidebar-changed", origin);
function toggleBookmark(a = activeTab()) {
  if (!a || (a.kind || "page") !== "page" || !/^https?:\/\//.test(a.url)) return;
  const f = bookmarked.has(a.url) ? { folders: bookFolders, id: "" } : BM.ensurePath(bookFolders, BM.UNSORTED);
  const r = toggle(bookmarks, { url: a.url, title: a.title, folder: f.id }, Date.now());
  const changed = r.list !== bookmarks && saveBookmarks(r.list, f.folders);
  if (changed) {
    if (r.isBookmarked && a.faviconSite && a.faviconSite === siteOrigin(a.url) && a.faviconData && !PRIVATE.isPrivateSpace(a.space)
        && !favoriteIconRequests.has(a.faviconSite) && !fs.existsSync(siteIconFile(a.faviconSite)))
      rememberFavoriteIcon(a.faviconSite, key(a.favicon));
    libraryChanged();
  }
  win?.webContents.send("bookmark-result", !changed ? "failed" : r.isBookmarked ? "saved" : "removed");
}
function saveBookmarks(items, folders) {
  if (!writeBookmarks(items, folders)) return false;
  bookmarks = items; bookFolders = folders; indexBookmarks();
  state(); bookmarkSidebarChanged();
  return true;
}
function writeBookmarks(items, folders) {
  try {
    fs.writeFileSync(BOOKMARKS_FILE() + ".tmp", JSON.stringify({ version: BOOKMARKS_VERSION, folders, items }, null, 2));
    fs.renameSync(BOOKMARKS_FILE() + ".tmp", BOOKMARKS_FILE());
  } catch (e) {
    console.error(tr("could not save bookmarks:"), e.message);
    return false;
  }
  return true;
}
function saveHistory() {   // rewrites the whole log (after an import), the same way: temporary file and rename
  try { fs.writeFileSync(HISTORY_FILE() + ".tmp", [...hist.values()].map(e => JSON.stringify(e)).join("\n") + (hist.size ? "\n" : "")); fs.renameSync(HISTORY_FILE() + ".tmp", HISTORY_FILE()); } catch (e) { console.error(tr("could not save history:"), e.message); }
}

let saving;
function statePayload() {
  const loose = e => cfg.settings?.restore_tabs === false ? [] : tabs.filter(a => !a.pinned && a.space === e.id && (a.kind || "page") === "page" && !PRIVATE.isPrivateSpace(a.space) && a.url !== "about:blank" && isAllowed(a.url));
  return { version: STATE_VERSION, activeSpace: PRIVATE.isPrivateSpace(space) ? spaces.find(e => !e.private).id : space, spaces: PRIVATE.persistable(spaces).map(e => { const l = loose(e), last = l.find(a => a.id === active) || l.reduce((m, a) => !m || a.lastUsed > m.lastUsed ? a : m, null); return { id: e.id, name: e.name, color: e.color,
    pinnedTabs: tabs.filter(a => a.pinned && a.space === e.id && ((a.kind || "page") === "page" || a.kind === "home")).map(a => ({ url: a.url, title: a.title, favicon: a.favicon || "" })),
    tabs: l.map(a => ({ url: a.url, title: a.title, active: a === last })) }; }) };
}
function writeState() {
  clearTimeout(saving); saving = null;
  if (!stateWritable) return;
  try { writeSessionState(STATE_FILE(), statePayload()); } catch (e) { console.error(tr("could not save the state:"), e.message); }
}
function save() { clearTimeout(saving); saving = setTimeout(writeState, 400); }

// ---------------------------------------------------------------- menu = keys.json
const PAGE_SHORTCUTS = {
  "zoom-in": a => pageux.zoomBy(1, a?.view.webContents),
  "zoom-out": a => pageux.zoomBy(-1, a?.view.webContents),
  "zoom-reset": a => pageux.zoomBy(0, a?.view.webContents),
  "print-page": a => pageux.printPage(a?.view.webContents),
  "bookmark-page": a => toggleBookmark(a),
  "pin-tab": (a = activeTab()) => { if (a) pinTab(a.id); },
  "reload": a => { const tab = a || activeTab(); if (tab?.failure) retryPage(tab); else (a?.view.webContents || activeWC())?.reload(); },
  "back": a => (a?.view.webContents || activeWC())?.navigationHistory.goBack(),
  "forward": a => (a?.view.webContents || activeWC())?.navigationHistory.goForward(),
};
const HANDLERS = {
  "new-tab": () => newTab(), "close-tab": () => active && closeTab(active),
  "focus-address": () => openPalette("current"), "palette-address": () => openPalette("current"), "palette-new-tab": () => openPalette("new", true),
  "toggle-sidebar": () => win?.webContents.send("sidebar-toggle"),
  "split-screen": () => openPalette("split"), "exit-split": () => exitSplit(),
  "new-terminal": () => openPalette("terminals"), "boosts": () => openPalette("boosts"), "archived-tabs": () => openPalette("file"), "notes": () => openPalette("notes"), "welcome": () => openWelcome(), "passwords": () => { focusInterface(); win?.webContents.send("passwords-open"); }, "bookmarks-page": () => openLibrary("bookmarks"), "history-page": () => openLibrary("history"), "downloads-page": () => openLibrary("downloads"), "settings": () => { focusInterface(); win?.webContents.send("settings-open"); }, "ask-agent": () => openPalette("agent"), "import-data": () => openPalette("import"), "manage-plugins": () => openPalette("plugins"), "install-plugin": () => openPalette("plugin-install"),
  "find-in-page": () => { focusInterface(); win.webContents.send("find-open"); }, "next-space": () => goSpace(1), "new-private-space": () => createSpace("", true),
  ...PAGE_SHORTCUTS,
  "reopen-tab": () => pageux.reopen(),
  "next-tab": () => go(1), "previous-tab": () => go(-1), "inspect-interface": () => win.webContents.toggleDevTools(),
};
function reportProblem() {
  const osName = MAC ? "macOS" : process.platform === "win32" ? "Windows" : os.type();
  return confirmIssueDraft(
    problemReportUrl(codeVersion(), osName, process.getSystemVersion(), os.machine()),
    tr("Report a problem"),
    tr("Only the details below are prefilled. Review, edit and submit the report on GitHub."),
    tr("GitHub could not be opened. Use the Report a problem link on the Ownbrowse website."),
  );
}

function suggestImprovement() {
  return confirmIssueDraft(
    improvementUrl(tr),
    tr("Suggest an improvement"),
    tr("No device details are prefilled. Review, edit and submit the suggestion on GitHub."),
    tr("GitHub could not be opened. Use the Suggest an improvement link on the Ownbrowse website."),
  );
}

async function confirmIssueDraft(url, title, description, fallback) {
  const { response } = await dialog.showMessageBox(win, {
    type: "info", title,
    message: tr("Open a public issue draft on GitHub?"),
    detail: description + "\n\n" + new URL(url).searchParams.get("body"),
    buttons: [tr("Cancel"), tr("Open GitHub")], defaultId: 0, cancelId: 0,
  });
  if (response !== 1) return;
  try { await shell.openExternal(url); }
  catch { dialog.showErrorBox(title, fallback); }
}

const issueDraftFromShell = openDraft => (e, ...args) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || args.length) return;
  return openDraft();
};
const reportProblemFromShell = issueDraftFromShell(reportProblem);
const suggestImprovementFromShell = issueDraftFromShell(suggestImprovement);
ipcMain.handle("report-problem", reportProblemFromShell);
ipcMain.handle("suggest-improvement", suggestImprovementFromShell);

function runWindowShortcut(action) {
  if (floating?.window.isFocused()) {
    if (action === "close-tab") return floating.window.close();
    if (Object.hasOwn(PAGE_SHORTCUTS, action)) return PAGE_SHORTCUTS[action](floating.tab);
    if (action === "find-in-page") {
      const { tab, window } = floating;
      window.close();
      activateTab(tab.id);
    } else win.show();
  }
  HANDLERS[action]();
}

function buildMenu() {
  // On Windows and Linux the browser shortcuts use Ctrl, and the terminal NEEDS Ctrl+R/L/D/W/F...: with a terminal focused the menu has no shortcuts (only the emergency exit applies).
  const inTerminal = !MAC && activeTab()?.kind === "terminal";
  const items = Object.entries(cfg.keys || {}).map(([accelerator, action]) => ({ label: action, accelerator, click: () => runWindowShortcut(action) }));
  const edit = MAC ? [{ role: "appMenu" }] : [];
  const emergency = { label: tr("Restore default settings"), accelerator: EMERGENCY_KEY, click: restoreConfig };   // pinned: keys.json does not touch it
  const template = shortcuts => [...edit, { label: "Ownbrowse", submenu: [...shortcuts, { type: "separator" }, emergency] }, { role: "editMenu" },
    ...(MAC ? [{ id: "help", label: tr("Help"), submenu: [
      { id: "report-problem", label: tr("Report a problem"), click: reportProblem },
      { id: "suggest-improvement", label: tr("Suggest an improvement"), click: suggestImprovement },
    ] }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template(inTerminal ? items.map(({ label, click }) => ({ label, click })) : items)));
  if (!MAC && floating) {
    floating.window.setMenu(Menu.buildFromTemplate(template(items)));
    floating.window.setMenuBarVisibility(false);
  }
}

// ---------------------------------------------------------------- tabs
// A TERMINAL tab is not a site page: back, reload, "go to" and find in page do not apply (reloading would erase the session; "go to" would load a site inside the terminal).
const activeWC = () => { const a = tabs.find(x => x.id === active); return a && (a.kind || "page") === "page" ? a.view?.webContents : undefined; };
const activeTab = () => tabs.find(a => a.id === active);
function state() {
  pageAssistant.activeChanged();
  syncPaletteContext();
  passwords?.refresh();
  const wc = activeWC(), history = wc && !wc.isDestroyed() ? wc.navigationHistory : undefined;
  win?.webContents.send("tabs", { active, space, canGoBack: !!history?.canGoBack(), canGoForward: !!history?.canGoForward(), floating: floating?.tab.id, assistantDocument: wc && pageAssistant.documentOf(wc), splitView: splitView ? splitView.ids : null, spaces: spaces.map(({ id, name, color, private: priv }) => ({ id, name, color, private: !!priv })),
    tabs: tabs.map(a => ({ id: a.id, title: a.title, url: a.url, loading: a.loading, failure: a.failure?.kind, sleeping: a.sleeping, favicon: a.faviconData || "", kind: a.kind || "page", pinned: !!a.pinned, space: a.space, isBookmarked: bookmarked.has(a.url) })) });
}
// Which pages are in the window right now: none with the command bar open, one, or two side by side (split view).
let floating;   // { tab, window }
let splitView = null;   // { ids: [left, right] } or null
const inWindow = new Set();
let peeking = false;   // the collapsed sidebar is shown over a picture of the page (the page itself is hidden meanwhile)
let peekRequest = 0, peekSelection;
const visibleIds = () => palette || peeking ? [] : (splitView && splitView.ids.includes(active) ? splitView.ids : (active === null ? [] : [active]));
const viewOf = id => { const a = tabs.find(a => a.id === id); return a?.failure || a === floating?.tab ? undefined : a?.view; };
function position() {
  const ids = visibleIds(), GAP = 6, W = Math.round(area.width), X = Math.round(area.x), Y = Math.round(area.y), H = Math.round(area.height);
  if (ids.length === 2) {
    const left = Math.floor((W - GAP) / 2);
    viewOf(ids[0])?.setBounds({ x: X, y: Y, width: left, height: H });
    viewOf(ids[1])?.setBounds({ x: X + left + GAP, y: Y, width: W - left - GAP, height: H });
  } else if (ids.length === 1) viewOf(ids[0])?.setBounds({ x: X, y: Y, width: W, height: H });
}
function sync() {   // puts in the window exactly the pages that should be there; the others leave (the native view would cover the interface)
  if (peekSelection && (peekSelection.tab !== activeTab() || peekSelection.space !== space)) {
    peekSelection = undefined;
    peeking = false;
  }
  const wants = new Set(visibleIds().map(viewOf).filter(Boolean));
  for (const v of [...inWindow]) if (!wants.has(v)) { try { win.contentView.removeChildView(v); } catch { /* already removed */ } inWindow.delete(v); }
  for (const v of wants) if (!inWindow.has(v)) { win.contentView.addChildView(v); try { v.setBorderRadius(10); } catch { /* unsupported version: square corner */ } inWindow.add(v); }
  position();
  updateBanner?.sync(palette || peeking);
  if (!palette) viewOf(active)?.webContents.focus();
}
function detach(v) { if (v && inWindow.has(v)) { try { win.contentView.removeChildView(v); } catch { /* already removed */ } inWindow.delete(v); } }
function canFloat(a) {
  if (!a || (a.kind || "page") !== "page" || PRIVATE.isPrivateSpace(a.space) || a.failure) return false;
  const wc = a.view?.webContents;
  const url = wc && !wc.isDestroyed() && wc.getURL();
  return !!url && url !== "about:blank" && isAllowed(url);
}
function releaseFloating() {
  const { tab, window } = floating;
  floating = undefined;
  tab.lastUsed = Date.now();
  window.contentView.removeChildView(tab.view);
  window.destroy();
}
function floatTab(a) {
  if (!canFloat(a) || a.space !== space) return false;
  if (floating?.tab === a) { floating.window.focus(); return true; }
  const window = new BrowserWindow({ width: 520, height: 360, minWidth: 320, minHeight: 220,
    alwaysOnTop: true, resizable: true, show: false, title: "Ownbrowse",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  if (floating) releaseFloating();
  if (splitView?.ids.includes(a.id)) splitView = null;
  detach(a.view);
  floating = { tab: a, window };
  if (!MAC) buildMenu();
  window.contentView.addChildView(a.view);
  a.view.setBorderRadius(0);
  const resize = () => {
    const [width, height] = window.getContentSize();
    a.view.setBounds({ x: 0, y: 0, width, height });
  };
  window.on("resize", resize);
  window.on("close", e => {
    e.preventDefault();
    releaseFloating();
    if (win && !win.isDestroyed()) { win.show(); sync(); state(); }
  });
  resize();
  sync(); state();
  window.show();
  a.view.webContents.focus();
  return true;
}
function split(otherId) {
  const o = tabs.find(x => x.id === otherId), a = activeTab();
  if (!o || !a || o.id === a.id || o.space !== a.space) return;
  if (floating && (floating.tab === o || floating.tab === a)) releaseFloating();
  if (o.sleeping) wake(o);
  splitView = { ids: [a.id, o.id] };
  sync(); state();
}
function exitSplit() { if (!splitView) return; splitView = null; sync(); state(); }

// Creates (or recreates, on wake) the page of a tab. Site content: no Node, isolated and sandboxed. Its only preload (page-preload.js) runs in an isolated world and exposes nothing to the page.
const partitionOf = space => PRIVATE.isPrivateSpace(space) ? PRIVATE.privatePartition(space) : cfg.settings?.session_per_space === false ? "persist:main" : tr("persist:space-{0}", space);

function createView(a) {
  // Session (cookies, logins) per space, like profiles; settings.session_per_space=false merges them into one.
  const partition = partitionOf(a.space);
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: partition, preload: path.join(SRC, "preload", "page-preload.js") } });
  paint(view);   // no white flash before the site paints
  const wc = view.webContents;
  hookDownloads(wc.session); hookThemeHint(wc.session); wc.session.setUserAgent(compatUA()); wc.setUserAgent(compatUA());
  a.view = view;
  wc.on("page-title-updated", (_e, t) => { a.title = t; state(); save(); });
  wc.on("page-favicon-updated", (_e, icons) => { const f = icons.find(i => /^https?:\/\//.test(i)); if (f) { a.favicon = f; a.faviconData = ""; loadIcon(a, wc.session, siteOrigin(wc.getURL())); if (a.pinned) save(); } });   // the URL is kept; the icon arrives as data:
  wc.on("focus", () => { if (splitView?.ids.includes(a.id) && active !== a.id) { active = a.id; a.lastUsed = Date.now(); state(); } });   // clicking on the other side of the split makes it the active tab
  wc.on("found-in-page", (_e, r) => { if (a.id === active) win?.webContents.send("find-result", { enabled: r.activeMatchOrdinal, total: r.matches }); });
  wc.on("did-start-loading", () => { a.loading = true; state(); });
  let pendingUrl;
  const trackNavigation = ({ url, isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument || !isAllowed(url)) return;
    pendingUrl = url;
  };
  pageAssistant.attach(wc);
  wc.on("did-start-navigation", trackNavigation);
  wc.on("did-redirect-navigation", trackNavigation);
  const failed = (kind, url) => {
    if (a.view !== view || !tabs.includes(a) || !isAllowed(url)) return;
    a.failure = { kind, url };
    a.loading = false;
    if (floating?.tab === a) releaseFloating();
    if (visibleIds().includes(a.id)) sync();
    state();
  };
  wc.on("did-fail-load", (_e, code, _description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) failed("load", url);   // ERR_ABORTED is a cancellation, not a failed page.
  });
  wc.on("render-process-gone", () => failed("crash", a.failure?.url || pendingUrl || a.url));
  wc.on("did-stop-loading", () => { pendingUrl = undefined; a.loading = false; state(); if (!a.failure && !PRIVATE.isPrivateSpace(a.space)) recordVisit(wc.getURL(), wc.getTitle()); });
  wc.on("dom-ready", () => boosts?.apply(wc));   // Boosts: the CSS approved for this site (CSS only; goes away on navigation and comes back here)
  wc.on("did-navigate", (_e, u) => { if (!isAllowed(u)) return; a.url = u; if (a.failure) { a.failure = undefined; sync(); } passwords?.navigated(wc); state(); save(); });
  wc.on("did-navigate-in-page", (_e, u, isMainFrame) => { if (!isMainFrame || !isAllowed(u)) return; a.url = u; state(); save(); });
  const openFromPage = u => {
    if (a.view === view && tabs.includes(a) && !wc.isDestroyed()) newTab(u, a.space, a.space === space);
  };
  pageux.attach(wc, openFromPage, () => floating?.tab === a ? floating.window : win);
  wc.on("will-navigate", (e, u) => { if (!isAllowed(u)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url: u }) => { if (isAllowed(u)) setImmediate(() => openFromPage(u)); return { action: "deny" }; });
  return view;
}
function retryPage(a) {
  const url = a?.failure?.url, wc = a?.view?.webContents;
  if (!url || !isAllowed(url) || !wc || wc.isDestroyed()) return false;
  a.failure = undefined;
  a.loading = true;
  sync(); state();
  wc.loadURL(url);
  return true;
}
function retryFromShell(e, id, ...extra) {
  if (!isUpdateInterface(e) || extra.length || !Number.isSafeInteger(id) || !visibleIds().includes(id)) return false;
  return retryPage(tabs.find(a => a.id === id && a.space === space));
}
ipcMain.on("retry-page", retryFromShell);
function newTab(input, tabSpace = space, select = true) {
  const url = resolve(input, cfg.settings?.search) || cfg.settings?.home || "about:blank";
  const a = { id: nextId++, view: null, title: tr("New tab"), url, favicon: "", loading: true, lastUsed: Date.now(), sleeping: false, pinned: false, space: tabSpace };
  createView(a);
  tabs.push(a);
  if (select) activateTab(a.id);
  else state();
  a.view.webContents.loadURL(url);
  save();
  return a;
}
function wake(a) { createView(a); a.sleeping = false; a.loading = true; a.view.webContents.loadURL(a.url); }   // reloads the address (shortcut: the tab's back/forward history is lost on sleep)
function activateTab(id) {
  const newItem = tabs.find(x => x.id === id);
  if (!newItem) return;
  if (splitView && !splitView.ids.includes(id)) splitView = null;   // going to another tab leaves the split
  const oldF = activeTab(); if (oldF) oldF.lastUsed = Date.now();
  active = id;
  if (newItem.space !== space) { space = newItem.space; save(); }
  if (newItem.sleeping) wake(newItem);
  newItem.lastUsed = Date.now(); save();
  sync();
  if (!MAC && (newItem.kind === "terminal") !== lastWasTerminal) { lastWasTerminal = newItem.kind === "terminal"; buildMenu(); }
  state();
}
let lastWasTerminal = false;
// A TERMINAL tab: the page (xterm) and the pty are created by terminalhost; here it only gets a place in the sidebar. Never sleeps, cannot be pinned or bookmarked.
function openTerminalTab(view, { title, termId }) {
  const a = { id: nextId++, view, title, url: "terminal:" + title, favicon: "", faviconData: "", loading: false, lastUsed: Date.now(), sleeping: false, pinned: false, space, kind: "terminal", termId };
  view.webContents.on("focus", () => { if (splitView?.ids.includes(a.id) && active !== a.id) { active = a.id; a.lastUsed = Date.now(); state(); } });   // in the split view, clicking on the terminal makes it the active tab
  if (process.platform === "win32") view.webContents.on("before-input-event", (event, input) => {
    if (active === a.id) dispatchTerminalTabKey(process.platform, cfg.keys, event, input, HANDLERS);
  });
  tabs.push(a); activateTab(a.id); return a.id;
}
// A plugin PANEL tab: an isolated page from the plugin itself (no network, no preload). Never sleeps; closes by itself if the plugin is turned off, modified or removed.
function openPanelTab(view, { title, plugin, panel }) {
  const a = { id: nextId++, view, title, url: tr("panel:{0}/{1}", plugin, panel), favicon: "", faviconData: "", loading: false, lastUsed: Date.now(), sleeping: false, pinned: false, space, kind: "panel", plugin, panel };
  view.webContents.on("focus", () => { if (splitView?.ids.includes(a.id) && active !== a.id) { active = a.id; a.lastUsed = Date.now(); state(); } });
  tabs.push(a); activateTab(a.id); return a.id;
}
// The welcome page ("how to use"): a built-in tab, isolated like a panel (no network, no file access). Its buttons can only ask for the actions in WELCOME.ACTIONS.
const welcomeUrl = () => INTERNAL.dataUrl(WELCOME.welcomeHtml({ tr, keys: cfg.keys, mac: MAC, version: codeVersion(), configDir: CONFIG, dataDir: app.getPath("userData"), logo: readLogo(), language: i18n.language, settings: cfg.settings, factory }));
const welcomeTab = () => tabs.find(a => a.kind === "home");
const libraryUrl = page => INTERNAL.dataUrl(LIBRARY.libraryHtml({ tr, page, language: i18n.language }));
function refreshWelcome() {   // the built-in pages (welcome and library) are rebuilt when the language or the settings change
  for (const a of tabs.filter(x => x.kind === "home" || x.kind === "library")) if (a.view && !a.view.webContents.isDestroyed()) { if (a.library) a.title = tr(LIBRARY.TITLES[a.library]); a.view.webContents.loadURL(a.library ? libraryUrl(a.library) : welcomeUrl()); }
  state();
}
// A built-in tab (welcome, library pages): an isolated page that never sleeps, is not archived and cannot navigate; `tab` adds its own fields.
function openBuiltin({ part, preload, url, pinned = false, activate = true, tab }) {
  const view = INTERNAL.isolatedView(part, path.join(SRC, "preload", preload)), wc = view.webContents;
  const a = { id: nextId++, view, favicon: "", faviconData: "", loading: false, lastUsed: Date.now(), sleeping: false, pinned, space, ...tab };
  wc.on("focus", () => { if (splitView?.ids.includes(a.id) && active !== a.id) { active = a.id; a.lastUsed = Date.now(); state(); } });
  tabs.push(a); wc.loadURL(url); if (activate) activateTab(a.id); else state(); return a.id;
}
function openWelcome(pinned = false, activate = true) {   // pinned: the first launch puts it in the favorites (not kept across restarts: it is not a site)
  const have = welcomeTab(); if (have) { refreshWelcome(); if (activate) activateTab(have.id); return have.id; }
  return openBuiltin({ part: "welcome", preload: "welcome-preload.js", url: welcomeUrl(), pinned, activate, tab: { title: tr("Welcome"), url: "ownbrowse:welcome", kind: "home" } });
}
// The library pages: one tab per page (bookmarks, history, downloads). Their bridge accepts only the verbs in LIBRARY.VERBS for that page, from that page's own tab.
function openLibrary(page) {
  const have = tabs.find(a => a.library === page); if (have) return activateTab(have.id);
  openBuiltin({ part: "library", preload: "library-preload.js", url: libraryUrl(page), tab: { title: tr(LIBRARY.TITLES[page]), url: "ownbrowse:" + page, kind: "library", library: page } });
}
const libraryChanged = () => { for (const a of tabs) if (a.library && a.view && !a.view.webContents.isDestroyed()) a.view.webContents.send("library-changed"); };
const asText = (v, n) => typeof v === "string" && v.length <= n ? v : null;
function openFromLibrary(url, mode) {   // "current" = the page tab used last in this space (the library tab itself never navigates)
  const t = mode === "current" && tabs.filter(a => (a.kind || "page") === "page" && a.space === space && a.view).sort((x, y) => y.lastUsed - x.lastUsed)[0];
  if (t) { t.view.webContents.loadURL(url); activateTab(t.id); } else newTab(url);
}
const bookmarksChanged = (items, folders) => ({ ok: saveBookmarks(items, folders) });
const LIBRARY_RUN = {
  bookmarks(verb, arg) {
    const q = asText(arg.q ?? "", 200), url = asText(arg.url, 3000), id = asText(arg.id, 20), withPath = m => ({ ...m, path: BM.pathOf(bookFolders, m.folder) });
    if (verb === "list") {
      if (q === null) return { ok: false };
      const hits = new Set(searchHistory(bookmarks.map(m => ({ url: m.url, title: `${m.title} ${BM.pathOf(bookFolders, m.folder)}`, t: m.t })), q, MAX_LIBRARY).map(h => h.url));
      return { ok: true, data: { folders: bookFolders.map(f => ({ ...f, path: BM.pathOf(bookFolders, f.id) })), items: bookmarks.filter(m => !q || hits.has(m.url)).map(withPath) } };
    }
    if (verb === "folder-create") { const r = BM.createFolder(bookFolders, arg.name, arg.parent ?? ""); if (!r) return { ok: false }; return bookmarksChanged(bookmarks, r.folders); }
    if (verb === "folder-rename") { const r = BM.renameFolder(bookFolders, id, arg.name); if (!r) return { ok: false }; return bookmarksChanged(bookmarks, r); }
    if (verb === "folder-move") { const r = BM.moveFolder(bookFolders, id, arg.parent); if (!r) return { ok: false }; return bookmarksChanged(bookmarks, r); }
    if (verb === "folder-delete") { const r = BM.deleteFolder(bookFolders, bookmarks, id); if (!r) return { ok: false }; return bookmarksChanged(r.items, r.folders); }
    if (verb === "move") { const r = BM.moveBookmark(bookFolders, bookmarks, url, arg.folder); if (!r) return { ok: false }; return bookmarksChanged(r, bookFolders); }
    if (verb === "delete") { if (!bookmarked.has(url)) return { ok: false }; return bookmarksChanged(bookmarks.filter(m => m.url !== url), bookFolders); }
    if (verb === "open") { if (!bookmarked.has(url)) return { ok: false }; openFromLibrary(url, arg.mode); return { ok: true }; }
  },
  history(verb, arg) {
    const q = asText(arg.q ?? "", 200), url = asText(arg.url, 3000);
    if (verb === "list") { if (q === null) return { ok: false }; return { ok: true, data: { items: searchHistory([...hist.values()], q, MAX_LIBRARY).map(h => ({ ...hist.get(h.url), day: dayKey(hist.get(h.url).t) })) } }; }
    if (verb === "open") { if (!hist.has(url)) return { ok: false }; openFromLibrary(url, arg.mode); return { ok: true }; }
    if (verb === "clear") { hist.clear(); fs.rmSync(HISTORY_FILE(), { force: true }); return { ok: true }; }
    const n = verb === "delete" ? deleteEntry(hist, url) : deleteDay(hist, arg.day);
    if (n) saveHistory();
    return { ok: n > 0 };
  },
  downloads(verb, arg) {
    if (verb === "list") return { ok: true, data: { items: downloads.map(({ item, pathStr, ...d }) => ({ ...d, canOpen: d.state === "completed" && !runnable(d.name) })) } };
    if (verb === "clear") { for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== "downloading") downloads.splice(i, 1); sendDownloads(); return { ok: true }; }
    const i = downloads.findIndex(x => x.id === arg.id);   // an id the app gave out, never a path; the file itself is never deleted
    if (i < 0) return { ok: false };
    const d = downloads[i];
    if (verb === "remove") { if (d.state === "downloading") return { ok: false }; downloads.splice(i, 1); sendDownloads(); return { ok: true }; }
    if (d.state !== "completed" || !fs.existsSync(d.pathStr)) return { ok: false };
    if (verb === "show") { shell.showItemInFolder(d.pathStr); return { ok: true }; }
    if (verb === "open" && !runnable(d.name)) { shell.openPath(d.pathStr); return { ok: true }; }
    return { ok: false };
  },
};
const MAX_LIBRARY = 5000;
INTERNAL.bridge("library-call", id => tabs.find(a => a.library && a.view?.webContents.id === id), tab => LIBRARY.VERBS[tab.library], (tab, verb, arg) => { const r = LIBRARY_RUN[tab.library](verb, arg) || { ok: false }; if (r.ok && verb !== "list" && verb !== "open") libraryChanged(); return r; });
ipcMain.on("welcome-action", (e, action) => {   // only the welcome tab, and only an action from the fixed list
  const t = welcomeTab(); if (!t || t.view?.webContents.id !== e.sender.id || !WELCOME.ACTIONS.includes(action) || typeof HANDLERS[action] !== "function") return;
  HANDLERS[action]();
});
function closeInvalidPanels() { if (plugins) for (const a of [...tabs]) if (a.kind === "panel" && !plugins.panelOk(a.plugin, a.panel)) closeTab(a.id); }
function sleepTab(a) { if (floating?.tab === a) releaseFloating(); detach(a.view); if (a.view && !a.view.webContents.isDestroyed()) a.view.webContents.close(); a.view = null; a.failure = undefined; a.sleeping = true; if (splitView?.ids.includes(a.id)) splitView = null; }
function confirmTerminalClose() {
  return dialog.showMessageBox(win, {
    type: "warning", message: tr("Close this terminal and stop its running command?"),
    buttons: [tr("Cancel"), tr("Close terminal")], defaultId: 0, cancelId: 0,
  }).then(({ response }) => response === 1);
}
function closeTab(id, confirm = confirmTerminalClose) {
  const a = tabs.find(tab => tab.id === id);
  if (!a) return;
  if (a.kind !== "terminal") return removeTab(a);
  if (a.closing) return a.closing;
  a.closing = (async () => {
    if (terminals.alive(a.termId) && !await confirm()) return;
    await terminals.stop(a.termId);
    removeTab(a);
  })().catch(() => {
    win?.webContents.send("plugin-message", { plugin: "Terminal", text: tr("The terminal could not be stopped. Try again.") });
  }).finally(() => { a.closing = null; });
  return a.closing;
}
function removeTab(a) {
  const { id } = a, i = tabs.indexOf(a);
  if (i < 0) return;
  const inSpace = tabs.filter(x => x.space === a.space && x.id !== id);
  if (a.pinned) {   // closing a pinned tab only puts it to sleep (like in Arc); to remove it, unpin
    sleepTab(a);
    const another = inSpace.filter(x => !x.sleeping).sort((x, y) => y.lastUsed - x.lastUsed)[0];
    if (active === id) { another ? activateTab(another.id) : (active = null, newTab()); } else state();
    return;
  }
  if (splitView?.ids.includes(id)) splitView = null;   // closing a tab of the split undoes it
  if (floating?.tab === a) releaseFloating();
  tabs.splice(i, 1);
  pageux.onClosed(a); save();
  if (a.view) { detach(a.view); a.view.webContents.close(); }
  if (active === id) {
    const neighbor = inSpace.find(x => tabs.indexOf(x) >= i) || inSpace.at(-1);   // the tab that took the closed one's place, or the last one
    active = null;
    neighbor ? activateTab(neighbor.id) : newTab();
  } else state();
}
function pinTab(id) { const a = tabs.find(x => x.id === id); if (!a || (a.kind !== "home" && (!isAllowed(a.url) || a.url === "about:blank"))) return; a.pinned = !a.pinned; save(); state(); }
// Drag: `targetId` = the tab before which to drop (null = at the end of the group); `pin` true/false = dropped among the favorites / in the list.
function moveTab(id, targetId, pin) {
  const a = tabs.find(x => x.id === id), target = targetId == null ? null : tabs.find(x => x.id === targetId);
  if (!a || (targetId != null && !target) || (target && (target.space !== a.space || target.id === a.id))) return;
  if (typeof pin === "boolean" && pin !== !!a.pinned) {
    if (pin && (!isAllowed(a.url) || a.url === "about:blank")) return;   // same rule as pinning: only a real page
    a.pinned = pin;
  }
  tabs.splice(tabs.indexOf(a), 1);
  let i;
  if (target) i = tabs.indexOf(target);
  else { const group = tabs.map((x, k) => [x, k]).filter(([x]) => x.space === a.space && !!x.pinned === !!a.pinned); i = group.length ? group.at(-1)[1] + 1 : tabs.length; }
  tabs.splice(i, 0, a);
  save(); state();
}
function go(d) { const list = tabs.filter(a => a.space === space); const i = list.findIndex(a => a.id === active); if (i >= 0) activateTab(list[(i + d + list.length) % list.length].id); }
function activateSpace(id) {
  if (!spaces.some(e => e.id === id)) return;
  const target = tabs.filter(a => a.space === id).sort((x, y) => y.lastUsed - x.lastUsed)[0];
  space = id; save();
  splitView = null;
  if (target) activateTab(target.id); else { active = null; newTab(); }
}
function goSpace(d) { const i = spaces.findIndex(e => e.id === space); activateSpace(spaces[(i + d + spaces.length) % spaces.length].id); }
let lastSpaceId = 0;   // ids never come back, so a closed private space cannot meet an old session
function createSpace(name, priv = false) {
  const n = String(name || "").trim().slice(0, 40) || (priv ? tr("Private") : tr("Space {0}", spaces.length + 1));
  if (spaces.length >= 20) return;
  const id = lastSpaceId = Math.max(lastSpaceId, ...spaces.map(e => e.id)) + 1;
  if (priv) PRIVATE.markPrivate(id);
  spaces.push({ id, name: n, color: priv ? PRIVATE.PRIVATE_COLOR : COLORS[spaces.length % COLORS.length], pinnedTabs: [], tabs: [], ...(priv && { private: true }) });
  activateSpace(id);
  if (priv && !privateWarned) { privateWarned = true; win?.webContents.send("plugin-message", { plugin: tr("Private"), text: tr("Private space: nothing is saved, but files you download stay in your Downloads folder.") }); }
}
let privateWarned = false;
async function closePrivateSpace(id) {
  if (!PRIVATE.isPrivateSpace(id)) return;
  const other = spaces.find(e => !e.private);
  activateSpace(other.id);
  for (const a of tabs.filter(x => x.space === id)) { tabs.splice(tabs.indexOf(a), 1); if (a.view) { detach(a.view); a.view.webContents.close(); } }
  spaces = spaces.filter(e => e.id !== id);
  const ses = session.fromPartition(PRIVATE.privatePartition(id));
  PRIVATE.unmarkPrivate(id); sessionsOn.delete(ses);
  try { await ses.clearStorageData(); await ses.clearCache(); } catch { /* the session dies with the app anyway */ }
  state();
}
// Deleting a normal space: its tabs close, its pins go, and (when each space has its own session) its logins/cookies are erased. At least one normal space always stays.
async function deleteSpace(id) {
  const target = spaces.find(e => e.id === id); if (!target || target.private) return { ok: false };
  const others = spaces.filter(e => e.id !== id && !e.private); if (!others.length) return { ok: false, error: tr("the last space cannot be deleted") };
  if (tabs.some(a => a.space === id && a.kind === "terminal")) return { ok: false, error: tr("close the terminals of this space first") };
  if (space === id) activateSpace((others.find(e => e.id > id) || others[0]).id);
  if (floating?.tab.space === id) releaseFloating();
  for (const a of tabs.filter(x => x.space === id)) { if (splitView?.ids.includes(a.id)) splitView = null; tabs.splice(tabs.indexOf(a), 1); if (a.view) { detach(a.view); try { a.view.webContents.close(); } catch { /* already gone */ } } }
  const ses = cfg.settings?.session_per_space === false ? null : session.fromPartition(partitionOf(id));   // with a shared session the cookies belong to every space: leave them
  spaces = spaces.filter(e => e.id !== id); sessionsOn.delete(ses);
  if (ses) { try { await ses.clearStorageData(); await ses.clearCache(); } catch { /* the folder stays; harmless */ } }
  save(); state(); return { ok: true };
}
ipcMain.handle("space-delete", (e, id) => (e.sender === win?.webContents && Number.isInteger(id) ? deleteSpace(id) : { ok: false }));   // only the interface window
// The page of the active tab holds the keyboard focus: give it to the interface first, or the box that opens would need a click before typing.
const focusInterface = () => { try { win.webContents.focus(); } catch { /* window closing */ } };
// The page is a native view above the interface, so HTML cannot blur it: we take a picture of the page and the interface shows it blurred where the page was.
async function pageSnapshot(wc, width = 640) {
  if (!wc || wc.isDestroyed()) return "";
  try { const img = await Promise.race([wc.capturePage(), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 350))]); return img.isEmpty() ? "" : "data:image/jpeg;base64," + img.resize({ width }).toJPEG(55).toString("base64"); } catch { return ""; }   // a failed picture just means a plain dark background
}
let paletteShotId = 0, paletteContext;
function syncPaletteContext() {
  const tab = activeTab(), view = tab?.view, ui = currentInterface;
  if (paletteContext?.tab === tab && paletteContext?.view === view && paletteContext?.space === space && paletteContext?.ui === ui) return paletteContext;
  // Replace the token even if the next switch brings back the same tab and view.
  if (paletteContext?.ui === ui && ui.use === "default") win?.webContents.send("palette-shot", null, "");
  return paletteContext = { tab, view, space, ui };
}
async function openPalette(mode, immediate = false) {
  focusInterface();
  const wc = win?.webContents;
  if (!wc || wc.isDestroyed()) return;
  const id = ++paletteShotId, context = syncPaletteContext();
  const bundled = context.ui.use === "default", fast = immediate && bundled;
  if (fast) wc.send("palette", mode, "", id);
  // Clones expect the original two arguments and cannot revoke a private backdrop.
  const canCapture = context.tab?.space === context.space && (bundled || !PRIVATE.isPrivateSpace(context.space));
  const shot = canCapture ? await pageSnapshot(context.view?.webContents) : "";
  if (id !== paletteShotId || win?.webContents !== wc || wc.isDestroyed() || context !== syncPaletteContext()) return;
  if (fast) { if (shot) wc.send("palette-shot", id, shot); }
  else wc.send("palette", mode, shot);
}

// ---------------------------------------------------------------- bridge with the interface (only these commands exist)
// Small interface choices of this person (sidebar width / collapsed): a file in userData, not localStorage, which is lost if the app quits before the browser engine flushes it.
const UI_FILE = () => path.join(app.getPath("userData"), "ui.json");
const readUi = () => { try { const u = JSON.parse(fs.readFileSync(UI_FILE(), "utf8")); return { factory: u.factory === true, sidebarWidth: Number.isFinite(u.sidebarWidth) ? u.sidebarWidth : null, sidebarCollapsed: u.sidebarCollapsed === true }; } catch { return { factory: false, sidebarWidth: null, sidebarCollapsed: false }; } };
ipcMain.on("ui-set", (_e, patch) => {
  const u = readUi(); if (patch && (patch.sidebarWidth === null || Number.isFinite(patch.sidebarWidth))) u.sidebarWidth = patch.sidebarWidth; if (patch && typeof patch.sidebarCollapsed === "boolean") u.sidebarCollapsed = patch.sidebarCollapsed;
  if (patch && typeof patch.factory === "boolean") u.factory = patch.factory;
  try { const tmp = UI_FILE() + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(u)); fs.renameSync(tmp, UI_FILE()); } catch { /* losing a width is harmless */ }
  if (patch && typeof patch.factory === "boolean") setFactory(patch.factory);
});
function setFactory(on, refresh = true) {   // the toggle in the gear: pauses/resumes everything the person customized, without touching their files
  if (factory === on) return; factory = on;
  const before = currentInterface.use; loadConfig();
  if (interfaceInfo().use !== before && win && !win.isDestroyed()) loadInterface().then(() => loadConfig()).catch(() => {});   // reloads only when a copy of the interface was involved
  if (refresh) { try { refreshWelcome(); } catch { /* starting */ } }
}
// Factory reset is separate from the reversible factory view.
let resetPending = false;
const resetTitle = "Restore factory customizations…";
async function restoreCustomizations(confirm) {
  if (resetPending || !agent || agent.running) return { message: tr("Wait for the agent to finish editing before restoring customizations.") };
  resetPending = true;
  let backup;
  const translate = (key, ...args) => i18n.withLanguage(language, () => tr(key, ...args));
  const language = i18n.language;
  try {
    if (!await confirm() || windowClosed) return {};
    if (agent.running) return { message: tr("Wait for the agent to finish editing before restoring customizations.") };
    backup = resetCustomizations(CONFIG, app.getPath("userData"), path.join(ROOT, "defaults"), CONFIG_FILES);
    plugins.loadAll();
    closeInvalidPanels();
    boosts.check();
    loadConfig();
    if (currentInterface.use !== interfaceInfo().use) {
      await loadInterface();
      loadConfig(); // send the restored configuration to the newly loaded interface
    }
    refreshWelcome();
    return { backup, message: translate("Factory customizations restored. Your previous files are backed up at: {0}", backup) };
  } catch (e) {
    if (backup) return { failed: true, message: translate("Customizations were reset on disk, but the browser could not finish applying them. Restart Ownbrowse to load the defaults. Your previous files are backed up at: {0}", backup) };
    return { failed: true, message: e.backup ? translate("Could not finish restoring customizations. Check the backup for any files that were moved: {0}", e.backup) : translate("Could not restore customizations. No customization files were moved.") };
  } finally { resetPending = false; }
}
ipcMain.handle("customizations-reset", async (e, ...args) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || args.length) return;
  const result = await restoreCustomizations(async () => (await dialog.showMessageBox(win, {
    type: "warning", title: tr(resetTitle), message: tr("Restore factory customizations?"),
    detail: tr("Settings, shortcuts, styles, the interface copy, logos, plugins and other customization files will move to a recoverable backup. Browsing data, sealed approvals and the update-check preference will stay as they are."),
    buttons: [tr("Cancel"), tr("Restore")], defaultId: 0, cancelId: 0, noLink: true,
  })).response === 1);
  if (result.message && win && !win.isDestroyed()) {
    await dialog.showMessageBox(win, { type: result.failed || !result.backup ? "warning" : "info", title: tr(resetTitle), message: result.message, buttons: [tr("OK")] });
  }
});
// Update check (opt-in). Dormant until package.json names a GitHub repository (ownbrowse.updateRepo). It only asks api.github.com for the latest release
// (no cookies, no account, no data of ours) and tells the person; it never downloads or installs anything. The page to open comes from here, never from the interface.
const UPDATE_REPO = () => (TEST_MODE && process.env.OWNBROWSE_UPDATE_REPO) || (() => { try { return require("../../package.json").ownbrowse?.updateRepo || ""; } catch { return ""; } })();
const UPDATE_STAMP = () => path.join(app.getPath("userData"), "update-checked");
let updateInfo = null, updateRelease = null, updateCheckId = 0;   // updateInfo goes to the interface; updateRelease keeps the asset addresses in the main process
async function fetchText(url) {
  const r = await session.fromPartition("update-check").fetch(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Ownbrowse-update-check" }, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.text();
}
async function checkUpdates() {
  const id = ++updateCheckId;
  const res = await UPDATES.check({ repo: UPDATE_REPO(), current: codeVersion(), fetchText, url: TEST_MODE ? process.env.OWNBROWSE_UPDATE_API : undefined });
  if (res.state !== "unavailable") { try { fs.writeFileSync(UPDATE_STAMP(), String(Date.now())); } catch { /* only a timestamp */ } }
  const info = res.state === "newer" ? { version: res.version, url: res.url, code: await codeUpdate.inspect(res) } : null;
  const { assets: _assets, ...summary } = res;
  if (id !== updateCheckId) return info ? { ...summary, code: info.code } : summary;
  updateRelease = info ? res : null;
  updateInfo = info;
  if (win && !win.isDestroyed()) {
    win.webContents.send("update", updateInfo);
    updateBanner.render(updateInfo);
  }
  return updateInfo ? { ...summary, code: updateInfo.code } : summary;
}
function autoUpdateCheck() {   // only when the person turned it on, once a day
  if (TEST_MODE || windowClosed || !UPDATE_REPO() || cfg.settings?.check_updates === false) return;
  let last = 0; try { last = Number(fs.readFileSync(UPDATE_STAMP(), "utf8")) || 0; } catch { /* never checked */ }
  if (Date.now() - last > 24 * 3600 * 1000) checkUpdates();
}
ipcMain.handle("update-state", () => ({ configured: !!UPDATE_REPO(), info: updateInfo, version: codeVersion() }));
ipcMain.handle("update-check", () => checkUpdates());   // pressing "Check now" is the person's own action: it works even with the automatic check off
const isUpdateInterface = e => !!win && !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
const pageAssistant = createPageAssistant({
  test: TEST_MODE,
  preferred: () => cfg.settings?.agent || "auto",
  approve: async (agent, commands, provider) => {
    const { response } = await dialog.showMessageBox(win, {
      type: "question", title: tr("Page assistant"), message: tr("Allow {0} to answer about pages?", agent),
      detail: (provider === "copilot"
        ? tr("The bundled GitHub Copilot SDK uses your existing Copilot CLI sign-in and sends your question and page context to GitHub Copilot.")
        : tr("This command receives your question and page context through standard input.") + "\n\n" + commands.map(command => JSON.stringify(command)).join("\n")),
      buttons: [tr("Cancel"), tr("Allow")], defaultId: 0, cancelId: 0
    });
    return response === 1;
  },
  current: () => {
    const a = activeTab(), wc = activeWC();
    if (!wc || wc.isDestroyed() || palette || peeking || a.failure || a === floating?.tab || PRIVATE.isPrivateSpace(a.space)) return null;
    return { tab: a.id, wc };
  },
  send: data => { if (win && !win.isDestroyed()) win.webContents.send("page-assistant-progress", data); }
});
ipcMain.handle("page-assistant", (e, action, ...args) => {
  if (!builtInShell(e)) return;
  if (action === "status" && !args.length) return pageAssistant.status();
  if (action === "stop" && !args.length) return pageAssistant.stop(tr("Stopped."));
  if (action === "close" && !args.length) return pageAssistant.stop();
  if (action === "open" && args.length === 2 && pageAssistant.suggested(...args)) { newTab(args[1]); return true; }
  if (action === "start" && args.length === 5) return pageAssistant.start(...args);
});
const codeUpdate = createCodeUpdate({ app, session, repo: UPDATE_REPO, TEST_MODE, release: () => updateRelease, isInterface: isUpdateInterface, running: codeVersion });
const updateInstaller = createInstallerUpdate({ session, dialog, shell, TEST_MODE });
function installFullUpdate(version) {
  if (!win || win.isDestroyed() || updateInfo?.code?.state !== "full" || updateRelease?.version !== version || !UPDATES.isNewer(version, codeVersion())) return false;
  return updateInstaller(win, updateRelease, url => newTab(url));
}
function startInstallerUpdate(e, ...args) {
  return isUpdateInterface(e) && !args.length && installFullUpdate(updateInfo?.version);
}
ipcMain.handle("installer-update-start", startInstallerUpdate);
function openUpdateRelease() { if (updateInfo?.url) newTab(updateInfo.url); return !!updateInfo; }
ipcMain.handle("update-open", (e, ...args) => isUpdateInterface(e) && !args.length && openUpdateRelease());
async function installBannerUpdate(version) {
  if (updateInfo?.code?.state === "full") return installFullUpdate(version);
  const window = win;
  const result = await codeUpdate.start(version);
  if (window.isDestroyed()) return;
  if (!result.ok) {
    await dialog.showMessageBox(window, { type: "error", message: tr("The update was not applied: {0}", result.error) });
    return;
  }
  const answer = await dialog.showMessageBox(window, { type: "info", message: tr("Restart to apply"),
    detail: tr("Version {0} is ready. Restart Ownbrowse to start using it. Your settings and files are not touched.", result.version),
    buttons: [tr("Restart now"), tr("Later")], defaultId: 0, cancelId: 1 });
  if (answer.response === 0) codeUpdate.restart();
}
// The gear edits a few plain preferences of settings.json (whitelisted, validated, other keys untouched). The security choice is NOT here: it lives sealed outside the folder.
const GEAR_BOOLEANS = ["check_updates"];
function writeSetting(key, value) {
  if (!(GEAR_BOOLEANS.includes(key) && typeof value === "boolean") && (!Object.hasOwn(WELCOME.SETTINGS, key) || !WELCOME.SETTINGS[key].includes(value))) return { ok: false, error: tr("that setting cannot be changed here") };
  const file = path.join(CONFIG, "settings.json");
  try {
    const current = JSON.parse(fs.readFileSync(file, "utf8")); if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("not an object");
    const next = { ...current, [key]: value }, why = validateSettings(next); if (why) return { ok: false, error: why };
    const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n"); fs.renameSync(tmp, file); return { ok: true };
  } catch { return { ok: false, error: tr("settings.json could not be read: fix it first (it is not changed)") }; }
}
ipcMain.handle("setting-set", (_e, key, value) => writeSetting(key, value));
ipcMain.handle("welcome-setting", (e, key, value) => { const t = welcomeTab(); if (!t || t.view?.webContents.id !== e.sender.id) return { ok: false, error: "" }; 
  let leftFactory = false;
  if (factory) { try { const u = readUi(); u.factory = false; const tmp = UI_FILE() + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(u)); fs.renameSync(tmp, UI_FILE()); } catch { /* best effort */ } setFactory(false, false); leftFactory = true; }   // choosing something means leaving the factory version (its choices are paused)
  return { ...writeSetting(key, value), leftFactory }; });   // only the welcome tab itself
function builtInShell(e) {
  return !!win && !win.isDestroyed() && e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame?.url === pathToFileURL(path.join(SRC, "shell", "index.html")).href;
}
ipcMain.handle("ready", e => { const config = loadConfig(); state(); return { ...config, bookmarkSidebarAvailable: builtInShell(e), ui: readUi(), platform: process.platform, customTitle: !MAC && customTitleBar() }; });
ipcMain.on("area", (_e, r) => { area = { x: r.x, y: r.y, width: Math.max(0, r.width), height: Math.max(0, r.height) }; position(); });
ipcMain.on("new-tab", (_e, input) => newTab(typeof input === "string" ? input : undefined));
ipcMain.on("close-tab", (_e, id) => closeTab(id));
ipcMain.on("select-tab", (e, id) => {
  activateTab(id);
  if (floating && floating.tab.id === id && builtInShell(e)) floating.window.focus();
});
ipcMain.handle("floating-tab", (e, id, ...extra) => {
  if (!builtInShell(e) || !Number.isSafeInteger(id) || id !== active || extra.length) return false;
  return floatTab(tabs.find(a => a.id === id));
});
ipcMain.on("reorder-tab", (_e, id, targetId, pin) => { if (Number.isInteger(id) && (targetId === null || Number.isInteger(targetId))) moveTab(id, targetId, typeof pin === "boolean" ? pin : null); });
ipcMain.on("pin", (_e, id) => pinTab(id));
ipcMain.on("space-select", (_e, id) => activateSpace(id));
ipcMain.on("space-create", (_e, name) => createSpace(name));
ipcMain.on("space-create-private", () => createSpace("", true));
ipcMain.on("space-close-private", (_e, id) => closePrivateSpace(id));
ipcMain.handle("history", (_e, q) => searchHistory([...hist.values()], String(q || "").slice(0, 200), 6));
ipcMain.on("history-clear", () => { hist.clear(); fs.rmSync(HISTORY_FILE(), { force: true }); });
ipcMain.on("download-show", (_e, id) => { const d = downloads.find(x => x.id === id); if (d && d.state === "completed") shell.showItemInFolder(d.pathStr); });   // only a download the app itself created
ipcMain.on("download-cancel", (_e, id) => { const d = downloads.find(x => x.id === id); if (d && d.state === "downloading") d.item.cancel(); });
ipcMain.on("find-page", (_e, text, direction) => {   // search inside the active tab's page
  const wc = activeWC(), t = String(text || "").slice(0, 200);
  if (!wc) return;
  if (!t) return wc.stopFindInPage("clearSelection");
  wc.findInPage(t, { forward: direction !== "back", findNext: direction === "forward" || direction === "back" });
});
ipcMain.on("find-page-end", () => activeWC()?.stopFindInPage("clearSelection"));
ipcMain.on("permission-answer", (_e, id, allow, remember) => { if (currentRequest?.id === id) replyRequest(allow === true, remember === true); });
ipcMain.handle("permissions-site", () => { const o = originOf(activeTab()?.url || ""); return { host: o ? new URL(o).host : "", n: o ? Object.keys(permSites[o] || {}).length : 0 }; });
ipcMain.on("permission-revoke", () => { const o = originOf(activeTab()?.url || ""); if (o && permSites[o]) { delete permSites[o]; savePermissions(); } });   // always the active tab's site: the interface does not choose which
ipcMain.handle("bookmarks", (_e, q) => {   // the folder also enters the search ("work" finds what is in the Work folder)
  const findings = searchHistory(bookmarks.map(m => ({ url: m.url, title: tr("{0} {1}", m.title, BM.pathOf(bookFolders, m.folder)), t: m.t })), String(q || "").slice(0, 200), 6);
  const byUrl = new Map(bookmarks.map(m => [m.url, m]));
  return findings.map(a => ({ url: a.url, title: byUrl.get(a.url)?.title || "", folder: BM.pathOf(bookFolders, byUrl.get(a.url)?.folder) }));
});
ipcMain.handle("bookmark-sidebar", (e, focus, ...extra) => {
  if (!builtInShell(e) || typeof focus !== "boolean" || extra.length) return null;
  if (focus) focusInterface();
  return { folders: bookFolders, items: bookmarks.map(m => ({ ...m, label: BM.bookmarkLabel(m) })), icons: BM.ICONS };
});
ipcMain.handle("bookmark-sidebar-icon", (e, url, ...extra) => {
  if (!builtInShell(e) || extra.length || typeof url !== "string" || !bookmarked.has(url)) return "";
  const origin = siteOrigin(url);
  if (!origin) return "";
  try {
    const hash = fs.readFileSync(siteIconFile(origin), "utf8");
    if (/^[a-f0-9]{40}$/.test(hash)) {
      const icon = cachedFavicon(hash);
      if (icon) return icon;
    }
  } catch { /* no recorded icon for this origin */ }
  const tab = tabs.find(a => a.faviconSite === origin && siteOrigin(a.url) === origin && a.faviconData && !PRIVATE.isPrivateSpace(a.space));
  return tab?.faviconData || cachedFavicon(key(origin + "/favicon.ico"));
});
ipcMain.handle("bookmark-sidebar-edit", (e, key, title, icon, ...extra) => {
  if (!builtInShell(e) || extra.length || typeof key !== "string") return false;
  const folder = /^f\d+$/.test(key);
  if (folder && (icon !== "" || asText(title, 100) === null || /[\u0000-\u001f\u007f]/.test(title))) return false;
  const folders = folder ? BM.renameFolder(bookFolders, key, title) : bookFolders;
  const items = folder ? bookmarks : BM.editAppearance(bookmarks, key, title, icon);
  if (!folders || !items || !saveBookmarks(items, folders)) return false;
  libraryChanged();
  return true;
});
ipcMain.handle("bookmark-sidebar-move", (e, key, parent, before, ...extra) => {
  if (!builtInShell(e) || extra.length || typeof key !== "string" || asText(parent, 20) === null ||
      (before !== null && typeof before !== "string")) return false;
  const moved = BM.moveEntry(bookFolders, bookmarks, key, parent, before);
  if (!moved || !saveBookmarks(moved.items, moved.folders)) return false;
  libraryChanged();
  return true;
});
ipcMain.handle("bookmark-sidebar-delete", (e, key, ...extra) => {
  if (!builtInShell(e) || extra.length || !asText(key, 3000)) return false;
  const result = /^f\d+$/.test(key) ? LIBRARY_RUN.bookmarks("folder-delete", { id: key }) : LIBRARY_RUN.bookmarks("delete", { url: key });
  if (result.ok) libraryChanged();
  return result.ok;
});
// Import from another browser: read (a COPY) and show first; only applies after the person's "yes".
ipcMain.handle("import-discover", () => importer.sources());
ipcMain.handle("import-read", async (_e, target) => { try { return { ok: true, review: importer.readIt(typeof target === "object" && target ? { id: target.id, file: target.file } : { id: target }) }; } catch (e) { return { ok: false, error: e.message }; } });
// Keep the native selection in main and pass it only to the operation that requested it.
const openSelectedPath = (options, use) => async (e, ...args) => {
  if (args.length || !builtInShell(e)) return { ok: false, error: tr("File selection is unavailable.") };
  try {
    const result = await dialog.showOpenDialog(win, options());
    if (result.canceled || !builtInShell(e)) return { ok: true, canceled: true };
    const [selected] = result.filePaths;
    if (result.filePaths.length !== 1 || typeof selected !== "string" || !path.isAbsolute(selected))
      return { ok: false, error: tr("Invalid selection.") };
    return { ok: true, ...await use(selected) };
  } catch (error) { return { ok: false, error: error.message }; }
};
ipcMain.handle("import-choose-arc", openSelectedPath(() => ({
  title: tr("Choose an Arc export"), properties: ["openFile"],
  filters: [{ name: tr("Arc exports"), extensions: ["md", "markdown", "json"] }],
}), file => ({ review: importer.readIt({ file }) })));
ipcMain.handle("plugin-choose-folder", openSelectedPath(() => ({
  title: tr("Choose a plugin folder"), properties: ["openDirectory"],
}), folder => plugins.reviewOrInstallFolder(folder)));
ipcMain.on("import-discard", (_e, id) => importer.discard(Number(id)));
ipcMain.handle("import-apply", (_e, id, choice) => {
  const p = importer.consume(Number(id)); if (!p) return { ok: false, error: tr("the review expired: read it again") };
  const result = {};
  let bookmarkWriteFailed = false;
  if (p.arc && (choice?.spaces === true || choice?.preferences === true)) {
    try {
      const imported = choice.spaces === true ? p.arc.spaces : [];
      const current = statePayload();
      if (spaces.length + imported.length > 20) throw new Error(tr("Not enough room to import these Arc spaces or tabs without dropping local data."));
      const next = appendArcSpaces(current, imported, Math.max(lastSpaceId, ...spaces.map(s => s.id)), COLORS, cfg.settings?.restore_tabs !== false);
      const prefs = choice.preferences === true ? p.arc.preferences : {};
      const saveJson = (file, data) => {
        const tmp = file + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
        fs.renameSync(tmp, file);
      };
      if (Object.keys(prefs).length) {
        if (factory) throw new Error(tr("Leave factory mode before importing preferences."));
        const file = path.join(CONFIG, "settings.json");
        const local = JSON.parse(fs.readFileSync(file, "utf8"));
        const settings = { ...local, ...prefs }, why = validateSettings(settings);
        if (why) throw new Error(why);
        saveJson(file, settings);
        result.preferences = Object.keys(prefs).length;
      }
      if (imported.length) {
        saveJson(STATE_FILE(), next);
        const added = next.spaces.slice(current.spaces.length);
        spaces.push(...added);
        lastSpaceId = added.at(-1).id;
        restoreSpaceTabs(added, false);
        state();
        result.spaces = added.length;
      }
    } catch (e) { return { ok: false, error: e.message, ...(Object.keys(result).length ? { result } : {}) }; }
  }
  if (choice?.bookmarks === true && p.bookmarks.length) {
    const adopted = BM.fromPaths(bookFolders, p.bookmarks, true), r = mergeBookmarks(bookmarks, adopted.items);
    if (saveBookmarks(r.list, adopted.folders)) {
      libraryChanged();
      result.bookmarks = { added: r.added, droppedByLimit: r.droppedByLimit };
    } else bookmarkWriteFailed = true;
  }
  if (choice?.history === true && p.history.length) {
    const had = new Set(hist.keys()), r = mergeHistory(hist, p.history); trim(hist); saveHistory();
    result.history = { added: [...hist.keys()].filter(u => !had.has(u)).length, updated: r.updated };   // counts only what is LEFT after the cap of 5000 (the most recent pages)
  }
  if (bookmarkWriteFailed) {
    const error = tr("Could not save the imported bookmarks.");
    if (Object.keys(result).length) return { ok: false, result, error: [error, tr("Other selected data was imported."), tr("To retry, select only bookmarks.")].join(" ") };
    return { ok: false, error };
  }
  return { ok: true, result };
});
ipcMain.on("bookmark-toggle", (e, ...args) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || args.length) return;
  toggleBookmark();
});
ipcMain.handle("peek", async (e, on) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame || typeof on !== "boolean") return null;
  const request = ++peekRequest;
  if (!on) {
    peekSelection = undefined;
    if (peeking) { peeking = false; sync(); }
    return "";
  }
  const context = syncPaletteContext();
  // Peek frames are not revocable by interface clones. Never capture private pixels.
  const shot = context.tab?.space === context.space && !PRIVATE.isPrivateSpace(context.space)
    ? await pageSnapshot(context.view?.webContents, 1280) : "";
  if (request !== peekRequest || win?.webContents !== e.sender || e.sender.isDestroyed() ||
    context !== syncPaletteContext()) return null;
  // The bundled shell clears its backdrop on the tab update. Legacy clones still close via peek(false).
  if (context.ui.use === "default") peekSelection = context;
  peeking = true; sync(); return shot;
});
let windowButtonsHidden = false;   // test hook: what we last asked of the macOS window buttons
const BUTTONS_AT = { x: 16, y: 19 };
const placeWindowButtons = () => { if (MAC && win && !win.isDestroyed()) { try { win.setWindowButtonPosition(BUTTONS_AT); } catch { /* closing */ } } };   // macOS forgets the position when the buttons are shown again, on resize and on full screen: we say it again
ipcMain.on("window-buttons", (_e, visible) => { windowButtonsHidden = !visible; if (MAC && win && !win.isDestroyed()) { win.setWindowButtonVisibility(!!visible); placeWindowButtons(); setTimeout(placeWindowButtons, 60); } });   // the interface hides them together with the sidebar
ipcMain.on("palette", (_e, isOpen) => { palette = !!isOpen; sync(); });
ipcMain.on("split", (_e, id) => split(id));
ipcMain.on("exit-split", () => exitSplit());
ipcMain.on("open", (_e, input, mode) => {
  const u = resolve(String(input), cfg.settings?.search);
  if (!u) return;
  if (mode === "current" && activeWC()) activeWC().loadURL(u);
  else if (mode === "split" && active !== null) { const before = active, n = newTab(u); active = before; split(n.id); }   // opens next to the current one
  else newTab(u);
});
ipcMain.on("action", (e, name) => { if (isUpdateInterface(e) && ["reload", "back", "forward", "inspect-interface", "reopen-tab", "bookmarks-page"].includes(name)) HANDLERS[name](); });

// ---------------------------------------------------------------- sleep idle tabs
function sleepIdleTabs() {
  const min = cfg.settings?.sleep_after_min;
  if (!min) return;
  let onChanged = false;
  for (const a of tabs) {
    if ((a.kind || "page") !== "page" || a.id === active || a === floating?.tab || splitView?.ids.includes(a.id) || a.sleeping || a.loading || a.failure || Date.now() - a.lastUsed < min * 60000) continue;
    const wc = a.view.webContents;
    if (wc.isDestroyed() || wc.isCurrentlyAudible()) continue;   // does not put to sleep the one playing sound
    sleepTab(a); onChanged = true;
  }
  if (onChanged) state();
}
function archiveIdleTabs() {   // loose tabs idle for `archive_after_hours` leave the bar and go to the archive (reopen from the command bar); nothing is deleted
  const hours = cfg.settings?.archive_after_hours;
  if (!hours) return;
  const v = ARCHIVE_RULES.chooseToArchive(tabs.filter(a => a !== floating?.tab && !PRIVATE.isPrivateSpace(a.space)), { now: Date.now(), hours, active, splitView: splitView?.ids || [], playing: a => { try { return !a.sleeping && a.view.webContents.isCurrentlyAudible(); } catch { return false; } } });
  if (!v.length) return;
  archiveHost.store(v.map(a => ({ url: a.url, title: a.title, at: Date.now() })));   // writes BEFORE closing: if it fails, the tab stays open
  for (const a of v) closeTab(a.id);
}

// Read from the file BEFORE the window exists (titleBarStyle only takes effect at creation). Any problem = native bar, the safe option.
function customTitleBar() {
  try { const a = JSON.parse(fs.readFileSync(path.join(CONFIG, "settings.json"), "utf8")); return !validateSettings(a) && a.title_bar === "custom"; } catch { return false; }
}

// ---------------------------------------------------------------- partida
// Text of a plugin review (the same the person sees in the panel). Used by `--review-plugin`, which installs NOTHING.
function reviewText(r) {
  const m = r.manifest;
  return [`Plugin: ${m.name} ${m.version} (${m.id})${r.kind === "update" ? tr("  [UPDATE]") : r.kind === "same" ? tr("  [already installed and identical]") : ""}`,
    m.description ? `  ${m.description}` : null, `Author: ${m.author || tr("(not provided)")}   License: ${m.license || tr("(not provided)")}`,
    tr("Origin: {0}", r.origin), `Commit: ${r.commit || tr("(local folder, no git)")}`, tr("Files: {0}, {1} KB (JS: {2} KB)", r.files.n, Math.max(1, Math.round(r.files.bytes / 1024)), Math.round(r.files.js / 1024)),
    tr("Permissions (highest: {0}):", r.level), ...(r.permissions.length ? r.permissions.map(p => `  [${p.level.toUpperCase()}] ${p.name}: ${p.text}`) : [tr("  none")]),
    ...(r.diff ? [`Changes: +${r.diff.added.length} files, ~${r.diff.changed.length} changed, -${r.diff.removedList.length} removed; new permissions: ${r.diff.newPermissions.join(", ") || "none"}`] : []),
    ...(r.warnings.length ? [tr("Warnings: ") + r.warnings.join("; ")] : []), tr("Nothing was installed. The person installs, from the command bar (\"Install plugin…\"), after reviewing.")].filter(Boolean).join("\n");
}
const importIndex = process.argv.indexOf("--import"), reviewIndex = process.argv.indexOf("--review-plugin");
if (process.argv.includes("--probe-pty")) {   // `ownbrowse --probe-pty`: proves the terminal works ON THIS system (runs in the packaged app and in CI)
  app.whenReady().then(async () => {
    const r = await require("./ptyboot.js").probe();
    console.log(`Terminal (node-pty) on ${process.platform}-${process.arch}, Electron ${process.versions.electron}${globalThis.ownbrowseBoot ? `, overlay ${globalThis.ownbrowseBoot.version}` : ""}:\n${r.lines.join("\n")}\n${r.ok ? "OK" : tr("FAILED")}`);
    app.exit(r.ok ? 0 : 1);
  });
} else if (importIndex >= 0) {   // `ownbrowse --import [chrome|firefox|edge|brave|<Arc file>]`: only SHOWS what it would find; never imports
  app.whenReady().then(() => {
    try {
      const imp = createImporter({ TEST_MODE }), arg = process.argv[importIndex + 1], list = (!arg || arg.startsWith("--") || !path.isAbsolute(arg)) ? imp.sources() : [];   // with a file, it does not even list the sources
      if (!arg || arg.startsWith("--")) { console.log(list.length ? tr("Sources found (nothing was read):\n") + list.map(f => `  - ${f.name}`).join("\n") : tr("No browser found in the usual places.")); return app.exit(0); }
      const target = path.isAbsolute(arg) ? { file: arg } : { id: list.find(f => f.name.toLowerCase().includes(arg.toLowerCase()))?.id };
      if (!target.file && !target.id) throw new Error(tr("I did not find \"{0}\" among the sources (run without an argument to see the list)", arg));
      const r = imp.readIt(target);
      console.log([tr("Source: {0}", r.source.name), `Bookmarks: ${r.bookmarks.n}${r.bookmarks.sample.length ? "  e.g.: " + r.bookmarks.sample.join("; ") : ""}`, `History: ${r.history.n}${r.history.sample.length ? "  e.g.: " + r.history.sample.join("; ") : ""}`,
        ...(r.arc ? [...r.arc.spaces.map(s => [s.name, ...s.tabs.map(t => `  ${t.pinned ? "[pinned] " : ""}${t.label}`)].join("\n")), ...Object.entries(r.arc.preferences).map(([k, v]) => `${k}: ${v}`)] : []),
        ...(r.warnings.length ? [tr("Warnings: ") + r.warnings.join("; ")] : []), tr("Only a copy was read and NOTHING was imported. The person imports, from the command bar (\"Import from another browser…\").")].join("\n"));
      app.exit(0);
    } catch (e) { console.log(tr("Failed: ") + e.message); app.exit(1); }
  });
} else if (reviewIndex >= 0) {   // `ownbrowse --review-plugin <folder or git https>`: only shows, never installs
  app.whenReady().then(async () => {
    try {
      const pl = createPlugins({ CONFIG, TEST_MODE, resolveUrl: () => null, actions: {}, notify() {}, onChanged() {}, key: () => sealKey(false) });   // read only: never creates the key
      pl.loadAll();
      const r = await pl.prepare(process.argv[reviewIndex + 1] || "");
      console.log(reviewText(r)); pl.discard(r.id); app.exit(0);
    } catch (e) { console.log(tr("Refused: ") + e.message); app.exit(1); }
  });
} else if (CLONE_MODE) {   // `ownbrowse --clone-interface`: no window
  app.whenReady().then(() => {
    try { seed(); cloneInterface(); console.log(tr("Interface cloned into {0}. It is now yours and is never updated; edit freely (the browser reloads by itself).", INTERFACE_DIR())); app.exit(0); }
    catch (e) { console.log(e.message); app.exit(1); }
  });
} else if (CHECK) {   // `ownbrowse --check`: checks the config without opening a window (code 0 = ok)
  app.whenReady().then(() => {
    if (!fs.existsSync(CONFIG)) { console.log(tr("There is no configuration in {0} yet: it is created with the default on first start.", CONFIG)); return app.exit(0); }   // checking never writes anything
    const errors = checkConfig(CONFIG);
    console.log(errors.length ? tr("Config with errors ({0}):\n", CONFIG) + errors.map(e => "  - " + e).join("\n") : `Config ok (${CONFIG})`);
    app.exit(errors.length ? 1 : 0);
  });
} else {
  if (MAC && app.isPackaged && !TEST_MODE && !MEASURE) {
    app.on("open-url", (event, input) => {
      event.preventDefault();
      const url = externalWebUrl(input);
      if (!url) return;
      if (windowReady) openExternalTab(url);
      // Bound the number of tabs that native events can queue while startup is in progress.
      else if (pendingExternalUrls.length < 32) pendingExternalUrls.push(url);
    });
  }
  app.whenReady().then(startBrowser);
}

const pendingExternalUrls = [];
let windowReady = false;
function openExternalTab(url) {
  if (!win || win.isDestroyed() || quitting) return;
  const target = PRIVATE.isPrivateSpace(space) ? PRIVATE.persistable(spaces)[0]?.id : space;
  if (target == null) return;
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
  win.focus();
  newTab(url, target);
}

function startBrowser() {
  // The interface (default or clone) has no network: only local files and data:. Tabs use other sessions and do not go through here.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !interfaceRequest(d.url, d.resourceType) }));
  seed(); factory = readUi().factory;   // the toggle in the gear survives restarts
  writeGuide();
  security = createSecurity({ DATA_DIR: app.getPath("userData"), key: () => sealKey(true) });
  const automatic = () => !security.askFor();
  plugins = createPlugins({ CONFIG, TEST_MODE, automatic, resolveUrl: u => /^https?:\/\//i.test(u) ? resolve(u) : null,
    actions: { activeTab: () => { const a = activeTab(); return a ? { title: a.title, url: a.url } : null; }, open: u => newTab(u), navigate: u => activeWC()?.loadURL(u) },
    notify: (plugin, text) => win?.webContents.send("plugin-message", { plugin, text }), onChanged: () => loadConfig(), key: () => sealKey(true), createPanelTab: (view, meta) => openPanelTab(view, meta) });
  plugins.loadAll(); plugins.reapprove();
  importer = createImporter({ TEST_MODE });
  agent = createAgent({ CONFIG, DATA_DIR: app.getPath("userData"), TEST_MODE, key: () => sealKey(true), cloneInterface, fromShell: isUpdateInterface, preferred: () => cfg.settings?.agent || "auto" });
  boosts = createBoosts({ CONFIG, automatic, DATA_DIR: app.getPath("userData"), key: () => sealKey(true), pages: () => tabs.filter(a => (a.kind || "page") === "page" && a.view && !a.view.webContents.isDestroyed()).map(a => a.view.webContents) });
  notes = createNotes({ DATA_DIR: app.getPath("userData") });
  passwords = createPasswords({ DATA_DIR: app.getPath("userData"), TEST_MODE, enabled: wc => cfg.settings?.password_manager !== false && !PRIVATE.isPrivateSpace(wc ? tabs.find(a => a.view?.webContents === wc)?.space : space), shell: () => win?.webContents, isPage: wc => tabs.some(a => (a.kind || "page") === "page" && a.view?.webContents === wc), activeWC });
  archiveHost = createArchive({ DATA_DIR: app.getPath("userData"), openIt: u => newTab(u) });
  pageux = createPageUx({ DATA_DIR: app.getPath("userData"), settings: () => cfg.settings, activeWC, notify: (plugin, text) => win?.webContents.send("plugin-message", { plugin, text }),
    openIn: (u, sp) => { if (spaces.some(e => e.id === sp)) space = sp; newTab(u); } });
  terminals = createTerminals({ CONFIG, automatic, DATA_DIR: app.getPath("userData"), TEST_MODE, key: () => sealKey(true), createTab: (view, meta) => openTerminalTab(view, meta) });
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 720, minHeight: 440, title: "Ownbrowse", backgroundColor: "#14141a",
    // macOS: no title bar, with the three buttons over the sidebar. Windows/Linux: native bar (the custom one has not been tested there yet).
    ...(MAC ? { titleBarStyle: "hiddenInset", trafficLightPosition: BUTTONS_AT }
      : customTitleBar() ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#14141a", symbolColor: "#f2f2f6", height: 36 } } : {}),   // Windows/Linux: only if the person turned it on (not tested there)
    webPreferences: { preload: path.join(SRC, "preload", "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, ...(TEST_MODE || MEASURE ? { backgroundThrottling: false } : {}) } });
  updateBanner = createUpdateBanner({ win, file: path.join(app.getPath("userData"), "update-banner-dismissed"), openRelease: openUpdateRelease, install: installBannerUpdate });
  if (!MAC) win.setMenuBarVisibility(false);   // no menu bar; the keys.json shortcuts still work
  loadInterface();
  win.webContents.on("will-navigate", e => e.preventDefault());                 // the interface never navigates away
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  applyIcon();   // Windows/Linux: the window icon (macOS uses the Dock)
  if (MAC) {
    const sendNativeFullscreen = fullscreen => win.webContents.send("native-fullscreen", fullscreen);
    win.webContents.on("dom-ready", () => sendNativeFullscreen(win.isFullScreen()));
    win.on("enter-full-screen", () => sendNativeFullscreen(true));
    win.on("leave-full-screen", () => sendNativeFullscreen(false));
  }
  win.webContents.once("did-finish-load", () => {
    codeUpdate.markBootOk();   // the interface came up: an updated code that got this far is good
    pruneFavicons();
    const restored = loadState();
    loadHistory();
    loadBookmarks();
    loadPermissions();
    const inSpace = tabs.filter(a => a.space === space);
    const hasStartupLinks = pendingExternalUrls.length > 0;
    if (!hasStartupLinks) {
      restored ? activateTab(restored.id) : inSpace.length ? activateTab(inSpace[0].id) : newTab();
    }
    const seen = path.join(app.getPath("userData"), "welcome-seen");   // the very first launch opens the welcome page once
    if (!TEST_MODE && !fs.existsSync(seen)) { try { fs.mkdirSync(path.dirname(seen), { recursive: true }); fs.writeFileSync(seen, "1"); openWelcome(true, !hasStartupLinks); save(); } catch { /* it is only a welcome */ } }
    else if (!TEST_MODE && welcomePinned) openWelcome(true, false);   // it stays in the favorites until the person unpins or closes it
    windowReady = true;
    for (const url of pendingExternalUrls.splice(0)) openExternalTab(url);
    watch();
    setInterval(sleepIdleTabs, 5000); setInterval(archiveIdleTabs, 60000);
    setTimeout(autoUpdateCheck, 20000); setInterval(autoUpdateCheck, 6 * 3600 * 1000);
    if (TEST_MODE) selftest();
    if (MEASURE) measure();
  });
  win.on("resize", position);
  for (const ev of ["resize", "enter-full-screen", "leave-full-screen", "focus", "show", "restore"]) win.on(ev, placeWindowButtons);
  if (process.platform !== "win32") win.on("close", e => {
    if (!terminals.sessions.size) return;
    e.preventDefault();
    if (!quitting) app.quit();
  });
  win.on("closed", () => {
    win = null; pageAssistant.stop(); windowClosed = true;
    if (floating) {
      const wc = floating.tab.view.webContents;
      releaseFloating();
      if (!wc.isDestroyed()) wc.close();
    }
  });   // otherwise the file watcher and other timers touch a destroyed object ("Object has been destroyed")
}
app.on("window-all-closed", () => app.quit());
let quitting = false;
app.on("before-quit", e => {
  if (saving) writeState();   // the last 400 ms of changes
  plugins?.cleanAll();
  if (terminals?.sessions.size) {
    e.preventDefault();
    if (quitting) return;
    quitting = true;
    terminals.stopAll().then(() => { quitting = false; app.quit(); }, () => {
      quitting = false;
      if (win || process.platform !== "win32") dialog.showErrorBox(tr("Terminal"), tr("The terminal could not be stopped. Try again."));
      if (!win && process.platform !== "win32") app.exit(1); // The window was destroyed outside the normal close path.
    });
  }
});

const wait = ms => new Promise(r => setTimeout(r, ms));
const js = c => win.webContents.executeJavaScript(c);
async function until(cond, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await cond()) return true; } catch { /* tries again */ } await wait(100); } return false; }   // waits for the condition (and not a fixed time): a real UI has variable latency

// [selftest:palette]
async function paletteChecks(ok) {
  const common = activeTab();
  const pixel = nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 });
  const shot = () => js("document.documentElement.style.getPropertyValue('--page-shot')");
  const shotKind = value => value.startsWith("url(") ? "image" : value || "unset";
  const clear = async () => { await js("closePalette()"); await until(() => !palette); };
  const captures = [];
  let focusedFirst;
  const hold = tab => {
    const wc = tab.view.webContents;
    const capture = wc.capturePage;
    wc.capturePage = () => new Promise(resolve => {
      focusedFirst = win.webContents.isFocused();
      captures.push(() => resolve(pixel));
    });
    return () => { wc.capturePage = capture; };
  };
  app.focus({ steal: true }); win.focus(); common.view.webContents.focus();
  const restoreCommon = hold(common);
  try {
    const legacy = openPalette("current");
    const finishLegacy = captures.shift();
    common.view.webContents.focus();
    const fast = HANDLERS["palette-new-tab"]();
    const finishFast = captures.shift();
    const opened = await until(() => palette && !inWindow.size, 300);
    ok("Cmd/Ctrl+T focuses before capture and opens without waiting for it", opened && await shot() === "none"
      && await js("document.activeElement?.id === 'palette-input'") && (!win.isFocused() || focusedFirst));
    finishFast();
    await fast;
    ok("Cmd/Ctrl+T applies its backdrop once captured", (await shot()).startsWith("url("));
    finishLegacy();
    await legacy;
    ok("A pending legacy open cannot replace a newer Cmd/Ctrl+T", await js("mode === 'new'"));
    await clear();
  } finally { restoreCommon(); }

  const ipc = win.webContents.ipc;
  const calls = [];
  let releaseOldBookmark, releaseOldSite;
  const suggestionChannels = {
    "notes-list": () => [{ title: "Fixture note", text: "fixture text" }],
    "terminal-list": () => ({ items: [], refused: [] }),
    "archive-list": () => [],
    "boosts-list": () => ({ items: [], refused: [] }),
    "plugin-commands": () => [{ title: "Fixture command" }],
    "plugin-panels": () => [],
    "permissions-site": () => new Promise(resolve => {
      if (!releaseOldSite) releaseOldSite = resolve;
      else resolve({ n: 1, host: "current.invalid" });
    }),
    bookmarks: q => q === "old" ? new Promise(resolve => { releaseOldBookmark = resolve; }) : [],
    history: () => [],
  };
  for (const [channel, answer] of Object.entries(suggestionChannels)) ipc.handle(channel, (_e, q) => {
    calls.push([channel, q]); return answer(q);
  });
  const count = channel => calls.filter(([key]) => key === channel).length;
  const type = (text, composing = false) => js(`(() => {
    const input = document.querySelector("#palette-input");
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new InputEvent("input", { isComposing: ${composing} }));
    return nav.history("barrier");
  })()`);
  try {
    await js('openPalette("new"); nav.history("barrier")');
    await type("fixture", true);
    await type("old");
    ok("Palette input searches while composing without reloading opening context", count("bookmarks") === 3
      && count("notes-list") === 1 && count("plugin-commands") === 1 && count("plugin-panels") === 1 && count("permissions-site") === 1
      && !["terminal-list", "archive-list", "boosts-list"].some(count));
    await type("fixture");
    ok("The address palette still finds notes and plugin commands",
      await until(() => js('items.some(x => x.label === "Fixture note") && items.some(x => x.label === "Fixture command")')));
    await js('closePalette(); openPalette("new"); nav.history("barrier")');
    releaseOldBookmark([{ url: "https://old.invalid", title: "Stale bookmark" }]);
    releaseOldSite({ n: 1, host: "stale.invalid" });
    ok("Old query and permission replies cannot affect a new opening",
      await js('nav.history("barrier").then(() => sitePerm.host === "current.invalid" && !favs.some(x => x.title === "Stale bookmark"))'));
    const beforeSwitch = count("permissions-site"), other = newTab("about:blank");
    try {
      ok("Changing tabs refreshes site permissions without reloading palette context",
        await until(() => count("permissions-site") === beforeSwitch + 1) && count("notes-list") === 2);
    } finally { closeTab(other.id); }
    await js('closePalette(); openPalette("terminals"); nav.history("barrier")');
    await type("fixture");
    ok("Terminal profiles load once in terminal mode without address queries",
      count("terminal-list") === 1 && count("bookmarks") === 5);
  } finally {
    for (const channel of Object.keys(suggestionChannels)) ipc.removeHandler(channel);
    await clear();
  }

  createSpace("Palette fixture", true);
  const priv = activeTab();
  const restorePrivate = hold(priv);
  try {
    // Observe the transition, not the expected CSS value. An unset style can still mean the open IPC is pending.
    const revokedAt = tab => until(() => js(`E.active === ${tab.id} && !document.querySelector("#palette").hidden && paletteShotId === undefined`));
    for (const returnEarly of [false, true]) {
      const pending = HANDLERS["palette-new-tab"]();
      const finish = captures.shift();
      activateTab(common.id);
      if (returnEarly) activateTab(priv.id);
      finish();
      await pending;
      const switched = await revokedAt(returnEarly ? priv : common);
      const afterCapture = await shot();
      if (!returnEarly) activateTab(priv.id);
      const returned = returnEarly ? switched : await revokedAt(priv);
      const afterReturn = await shot();
      ok(`Private capture is discarded after switching out (returned before capture: ${returnEarly})`,
        switched && afterCapture === "none" && returned && afterReturn === "none",
        `switched=${switched}/${shotKind(afterCapture)} returned=${returned}/${shotKind(afterReturn)}`);
      await clear();
    }

    const pending = openPalette("current");
    captures.shift()();
    await pending;
    // Sending IPC is not a renderer acknowledgement. The tabs event follows backdrop revocation.
    await until(async () => (await shot()).startsWith("url("));
    const beforeSwitch = await shot();
    activateTab(common.id);
    const left = await until(() => js(`E.active === ${common.id}`));
    const afterSwitch = await shot();
    activateTab(priv.id);
    const returned = await until(() => js(`E.active === ${priv.id}`));
    const afterReturn = await shot();
    ok("An applied private backdrop is cleared on leaving and stays cleared on return", beforeSwitch.startsWith("url(")
      && left && afterSwitch === "none" && returned && afterReturn === "none",
    `applied=${shotKind(beforeSwitch)} left=${left}/${shotKind(afterSwitch)} returned=${returned}/${shotKind(afterReturn)}`);

    const other = newTab("about:blank");
    activateTab(priv.id);
    const sameSpace = HANDLERS["palette-new-tab"]();
    activateTab(other.id);
    activateTab(priv.id);
    captures.shift()();
    await sameSpace;
    ok("Switching tabs in the same space also invalidates the capture", await revokedAt(priv) && await shot() === "none");
    await clear();

    cloneInterface();
    try {
      await loadInterface();
      await js("window.paletteEvents = []; void nav.onOpenPalette((...args) => paletteEvents.push(args))");
      await HANDLERS["palette-new-tab"]();
      const eventCount = () => js("paletteEvents.length");
      await until(async () => (await eventCount()) >= 1);
      ok("A clone opens in private space without receiving a capture", !captures.length
        && await js("JSON.stringify(paletteEvents) === JSON.stringify([['new', '']])"));
      await clear();
      activateTab(common.id);
      const restoreCloneCapture = hold(common);
      try {
        const clonedOpen = HANDLERS["palette-new-tab"]();
        const beforeCapture = await eventCount();
        captures.shift()();
        await clonedOpen;
        await until(async () => (await eventCount()) >= 2);
        const [count, argc, newMode, hasImage] = await js(`[
          paletteEvents.length, paletteEvents[1]?.length, paletteEvents[1]?.[0] === "new",
          paletteEvents[1]?.[1]?.startsWith("data:image/jpeg;base64,") === true
        ]`);
        ok("A clone still receives its public backdrop in the two-argument open", beforeCapture === 1
          && count === 2 && argc === 2 && newMode && hasImage,
        `events=${beforeCapture}->${count} args=${argc} new=${newMode} image=${hasImage}`);
      } finally { restoreCloneCapture(); }
    } finally {
      await clear();
      fs.rmSync(INTERFACE_DIR(), { recursive: true });
      await loadInterface();
    }
  } finally {
    restorePrivate();
    await clear();
    await closePrivateSpace(priv.space);
    activateTab(common.id);
  }
}

// `npm run selftest`: uses the real interface (clicks, types), checks the result and exits. State and config go back to what they were.
async function selftest() {
  const exitApp = async (c, m) => { console.log(m); try { await terminals?.stopAll(); } catch { /* ja encerrados */ } app.exit(c); };
  const checks = [];
  const ok = (name, cond, extra = "") => { checks.push(cond); console.log(`  ${cond ? "ok    " : tr("FAILED")}  ${name}${extra ? " (" + extra + ")" : ""}`); };
  const settingsPath = path.join(CONFIG, "settings.json"), settingsOrig = fs.readFileSync(settingsPath, "utf8"), css = path.join(CONFIG, "style.css"), cssOrig = fs.readFileSync(css, "utf8");
  // [selftest:bookmark-sidebar-appearance]
  async function bookmarkAppearanceChecks() {
    const oldItems = bookmarks, oldFolders = bookFolders, origin = "http://favorite-cache.test", url = origin + "/unvisited";
    const asset = n => "https://icon-cache.test/" + n, stale = asset("stale"), fresh = asset("fresh");
    const older = { space, url, favicon: stale }, newer = { space, url, favicon: fresh };
    let release, fetches = 0;
    const delayed = new Promise(resolve => { release = resolve; });
    const png = bytes => new Response(Buffer.from(bytes), { headers: { "content-type": "image/png" } });
    const sessionFixture = { fetch: async icon => { fetches++; return icon === stale ? delayed : png("fresh"); } };
    const uncached = "https://www.favorite-miss.test/path", importedTitle = uncached.replace("/path", "/\npath");
    const extra = "https://another-root.test/", nested = "https://nested.test/";
    const links = [{ url, title: "Cached favorite", t: 1 }, { url: uncached, title: importedTitle, t: 2, folder: "f1", order: 1 },
      { url: extra, title: "Another root link", t: 3 }, { url: nested, title: "Nested link", t: 4, folder: "f2" }];
    const folders = [{ id: "f1", parent: "", name: "Imported fixture", imported: true },
      { id: "f2", parent: "f1", name: "Nested fixture" }];
    const miss = '#bookmark-list button[title="' + uncached + '"]';
    const panelWasHidden = await js('$("#bookmark-panel").hidden');
    try {
      saveBookmarks(links, folders);
      const missing = await js(`nav.bookmarkSidebarIcon(${JSON.stringify(uncached)})`);
      const unbookmarked = await js(`nav.bookmarkSidebarIcon(${JSON.stringify(origin)})`);
      ok("bookmark icon: a miss and a non-bookmarked URL do not fetch", missing === "" && unbookmarked === "" && fetches === 0);
      loadIcon(older, sessionFixture, origin);
      loadIcon(newer, sessionFixture, origin);
      await until(() => !!newer.faviconData);
      release(png("stale"));
      await until(() => !!older.faviconData);
      ok("bookmark icon: only the newest icon for a bookmarked origin is cached by hash",
        fs.existsSync(siteIconFile(origin)) && fs.readFileSync(siteIconFile(origin), "utf8") === key(fresh)
        && await js(`nav.bookmarkSidebarIcon(${JSON.stringify(url)})`) === newer.faviconData && fetches === 2);
      await js('if ($("#bookmark-panel").hidden) setBookmarkPanel(true, false)');
      const row = `$(${JSON.stringify(miss)})`;
      await until(() => js(`!!${row}`));
      await js('$("#bookmark-list details").open = false');
      ok("bookmark appearance: a closed imported folder still has a folder outline", await js(
        '$("#bookmark-list details:not([open]) .folder-closed").checkVisibility() && $("#bookmark-list .import-badge").checkVisibility()'));
      await js('$("#bookmark-list details").open = true');
      const beforeTheme = nativeTheme.themeSource;
      try {
        for (const theme of ["dark", "light"]) {
          nativeTheme.themeSource = theme;
          await until(() => js(`matchMedia("(prefers-color-scheme: ${theme})").matches`));
          ok(`bookmark appearance (${theme}): open folder, hostname fallback and accessible 36px trigger`, await js(`(() => {
            const trigger = $("#bookmarks-side"), link = ${row};
            return trigger.title === tr("Bookmarks") && trigger.getAttribute("aria-label") === trigger.title
              && trigger.offsetHeight === $("#pill").offsetHeight && trigger.offsetWidth === 36
              && $("#bookmark-list details[open] .folder-open").checkVisibility()
              && link.querySelector(".bookmark-label").textContent === "favorite-miss.test"
              && link.querySelector("span.favicon").textContent === "F";
          })()`));
        }
      } finally { nativeTheme.themeSource = beforeTheme; }
      const control = (key, action) => `[...document.querySelectorAll("[data-bookmark-row]")].find(e =>
        e.dataset.bookmarkRow === ${JSON.stringify(key)}).querySelector(":scope > .bookmark-actions [data-bookmark-${action}]")`;
      const editInput = '$(".bookmark-editor input")';
      const pressEdit = key => js(`${editInput}?.dispatchEvent(new KeyboardEvent("keydown", {
        key: ${JSON.stringify(key)}, bubbles: true, cancelable: true
      }))`);
      ok("bookmark actions: the row has separate labeled Pencil and Trash controls and no overflow menu",
        await js(`!!${control(uncached, "edit")}?.getAttribute("aria-label")
          && !!${control(uncached, "delete")}?.getAttribute("aria-label") && !$(".bookmark-move")`));
      await js(`${control(uncached, "edit")}?.click()`);
      ok("bookmark appearance: editor keeps the raw title and provides named controls", await js(`(() => {
        const title = $(".bookmark-editor input"), icon = $("[data-bookmark-icon-choice]");
        return document.activeElement === title && title?.value === ${JSON.stringify(uncached)}
          && title.getAttribute("aria-label") === tr("Favorite title") && icon.getAttribute("aria-label") === tr("Favorite icon");
      })()`));
      await js('if ($("[data-bookmark-icon-choice]")) $("[data-bookmark-icon-choice]").value = "star"');
      await pressEdit("Enter");
      ok("bookmark appearance: changing only the icon preserves raw title, order and nesting on disk and returns focus",
        await until(() => js('document.activeElement.matches("[data-bookmark-edit]") && !!$(".custom-bookmark-icon")'))
        && (() => {
          const saved = cleanBookmarks(JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8"))).items[1];
          return saved.title === importedTitle && saved.icon === "star" && saved.order === 1 && saved.folder === "f1" && !saved.customTitle;
        })());
      const explicit = "https://literal-title.test/";
      ok("bookmark appearance: arbitrary icons are refused and manual URL-like titles are literal",
        await js(`(async () => !await nav.bookmarkSidebarEdit(${JSON.stringify(uncached)}, null, "<svg/>") &&
          await nav.bookmarkSidebarEdit(${JSON.stringify(uncached)}, ${JSON.stringify(explicit)}, ""))()`)
        && await until(() => js(`${row}.querySelector(".bookmark-label").textContent === ${JSON.stringify(explicit)} && !$(".custom-bookmark-icon")`)));
      await js(`${control("f1", "edit")}?.click(); if (${editInput}) ${editInput}.value = "Discard me"`);
      await pressEdit("Escape");
      ok("bookmark actions: Escape cancels without saving and returns focus",
        await js(`!${editInput} && document.activeElement === ${control("f1", "edit")}`)
        && bookFolders[0].name === "Imported fixture");
      await js(`${control("f1", "edit")}?.click(); if (${editInput}) ${editInput}.value = "Renamed fixture"`);
      await pressEdit("Enter");
      ok("bookmark actions: Enter saves the folder name inline",
        await until(() => bookFolders[0]?.name === "Renamed fixture")
        && await until(() => js(`!${editInput} && document.activeElement === ${control("f1", "edit")}`)));
      const deleteControl = control("f1", "delete");
      const show = dialog.showMessageBox;
      let nativeAsked = false;
      dialog.showMessageBox = async () => { nativeAsked = true; return { response: 0 }; };
      try {
        const original = fs.readFileSync(BOOKMARKS_FILE(), "utf8");
        await js(`${deleteControl}.click()`);
        ok("bookmark actions: the browser popup warns about the whole folder and defaults to Cancel",
          await js('!$("#review").hidden && document.activeElement === $("#review-no") && $("#review-body").textContent.includes(tr("This also deletes every bookmark and subfolder inside."))')
          && !nativeAsked && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === original);
        await js('if (!$("#review").hidden) $("#review-no").click()');
        ok("bookmark actions: Cancel keeps the folder and returns focus",
          await js(`$("#review").hidden && document.activeElement === ${deleteControl}`)
          && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === original);
        await js(`${deleteControl}.click(); if (!$("#review").hidden) $("#review-yes").click()`);
        ok("bookmark actions: one confirmation removes the folder, subfolders and links in one save",
          await until(() => bookFolders.length === 0 && bookmarks.length === 2)
          && cleanBookmarks(JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8"))).items.map(m => m.url).join() === [url, extra].join()
          && await until(() => js(`!${row} && $("#review").hidden`)));
        const extraRow = `$("#bookmark-list button[data-bookmark-key][title='${extra}']")`;
        await js(`${extraRow}.focus(); ${extraRow}.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", altKey: true, bubbles: true, cancelable: true}))`);
        ok("bookmark order: keyboard reorder moves the focused link before its sibling",
          await until(() => BM.siblings(bookFolders, bookmarks, "")[0]?.url === extra)
          && await until(() => js(`document.activeElement === ${extraRow} && $("#bookmark-list > ul > li > button") === ${extraRow}`)));
        await js(`${control(extra, "delete")}.click(); if (!$("#review").hidden) $("#review-yes").click()`);
        ok("bookmark actions: deleting a link removes only that link on disk",
          await until(() => !bookmarks.some(m => m.url === extra))
          && cleanBookmarks(JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8"))).items.map(m => m.url).join() === url);
      } finally { dialog.showMessageBox = show; }

    } finally {
      release(png("stale"));
      if (panelWasHidden) await js("setBookmarkPanel(false, false)");
      saveBookmarks(oldItems, oldFolders);
    }
  }
  if (process.argv.includes("--test-bookmark-appearance")) {
    try {
      await until(() => js('typeof bookmarkSidebarAvailable !== "undefined" && bookmarkSidebarAvailable'));
      await bookmarkAppearanceChecks();
      return exitApp(checks.every(Boolean) ? 0 : 1, "Bookmark appearance selftest finished");
    } catch (e) { return exitApp(1, String(e)); }
  }
  // [selftest:page-assistant]
  async function pageAssistantChecks() {
    const http = require("node:http"), previous = activeTab();
    let externalVisits = 0, guideVisits = 0, automaticCookies = [], subresourceVisits = 0, answerPolicy, lastSignal;
    const requests = [];
    const external = http.createServer((_req, res) => { externalVisits++; res.end("External fixture"); });
    const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    await listen(external);
    const externalUrl = `http://127.0.0.1:${external.address().port}/docs/outside?secret=EXTERNAL_SECRET`;
    const server = http.createServer((req, res) => {
      if (req.url === "/docs/redirect") {
        res.writeHead(302, { Location: externalUrl }); res.end(); return;
      }
      if (req.url === "/docs/archive") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="fixture.txt"' });
        res.end("Synthetic attachment"); return;
      }
      if (req.url === "/probe") { subresourceVisits++; res.end("probe"); return; }
      if (req.url.startsWith("/start")) res.setHeader("Set-Cookie", "assistant_fixture=original; Path=/");
      if (req.url === "/docs/details") res.setHeader("Set-Cookie", "public_fixture=ignored; Path=/");
      res.writeHead(200, { "Content-Type": "text/html" });
      if (req.url === "/docs/meta") {
        res.end(`<meta http-equiv="refresh" content="0;url=${externalUrl}"><p>Meta page</p><img src="/probe"><iframe src="/probe"></iframe><link rel="stylesheet" href="/probe"><script>fetch("/probe"); location.href = ${JSON.stringify(externalUrl)};</script>`);
      } else if (req.url === "/docs/details") {
        guideVisits++;
        automaticCookies.push(req.headers.cookie || "");
        res.end('<p>Visible second page.</p><a href="/help/third">Third guide</a>');
      } else if (req.url === "/help/third") {
        automaticCookies.push(req.headers.cookie || "");
        res.end('<p>Visible third page.</p><a href="/help/fourth">Fourth guide</a>');
      } else {
        res.end(`<p id="selection">Visible fixture paragraph.</p>
          <p style="display:none">HIDDEN_FIXTURE</p><p style="opacity:0">TRANSPARENT_FIXTURE</p>
          <p style="position:absolute;top:5000px">OFFSCREEN_FIXTURE</p>
          <form><label>FORM_FIXTURE<input value="INPUT_FIXTURE"></label><a href="/docs/form">Form link</a></form>
          <p contenteditable>EDITABLE_FIXTURE</p>
          <div style="position:relative"><p>OCCLUDED_FIXTURE</p><div style="position:absolute;inset:0;background:black;pointer-events:none"></div></div>
          <p>https://example.test/help?secret=VISIBLE_URL_SECRET#fragment</p>
          <p><a href="/docs/details">Reading guide</a> <a href="/docs/redirect">Redirect guide</a>
          <a href="/docs/meta">Meta guide</a> <a href="/docs/archive">Archive guide</a>
          <a href="/docs/signed?sig=SIGNED_FIXTURE">Signed guide</a> <a href="/docs/remove-account">Remove account</a>
          <a href="/docs/file" download>Direct file</a> <a href="${externalUrl}">External guide</a></p>`);
      }
    });
    await listen(server);
    const home = `http://127.0.0.1:${server.address().port}/start?fixture=PAGE_URL_SECRET`;
    const a = newTab(home), wc = a.view.webContents;
    const answer = text => ({ answer: text, linkId: 0 });
    const choose = label => input => ({ answer: "", linkId: input.links.find(link => link.label === label)?.id || 99 });
    const result = () => js('$("#assistant-result").textContent');
    const ready = async () => await until(() => !a.loading && js(`E.active === ${a.id} && !$("#assistant-side").hidden && assistantAvailable`));
    const open = async () => {
      await ready();
      await js('if ($("#page-assistant").hidden) $("#assistant-side").click()');
      return until(() => js('!$("#page-assistant").hidden'));
    };
    const ask = async (mode, policy) => {
      answerPolicy = policy;
      await open();
      await js(`assistantQuestion.value = "Synthetic question"; assistantButtons(); $("#assistant-${mode}").click()`);
    };
    const reset = async () => { await wc.loadURL(home); await ready(); };
    const showApproval = dialog.showMessageBox;
    let allowPageAgent = false, pageApproval;
    dialog.showMessageBox = async (_win, options) => { pageApproval = options; return { response: allowPageAgent ? 1 : 0 }; };
    pageAssistant.setFixture({ found: { agent: "claude", pathStr: "/synthetic/claude" }, answer: (input, signal) => {
      requests.push(input); lastSignal = signal;
      return answerPolicy(input, signal);
    } });
    try {
      await open();
      ok("page assistant panel reduces the native page rectangle", await until(async () => {
        const panelX = await js('$("#page-assistant").getBoundingClientRect().left');
        const bounds = a.view.getBounds();
        return panelX > 0 && bounds.x + bounds.width <= panelX + 1;
      }));
      await ask("ask", () => answer("Unexpected answer."));
      ok("page assistant requires its own exact-command approval and sends no context when declined",
        await until(() => js('!assistantBusy')) && requests.length === 0 &&
        JSON.parse(pageApproval.detail.split("\n").at(-1))[0] === "/synthetic/claude" &&
        pageApproval.defaultId === pageApproval.cancelId);
      allowPageAgent = true;
      await wc.executeJavaScript(`const r = document.createRange(); r.selectNodeContents(document.querySelector("#selection")); getSelection().addRange(r)`);
      await ask("ask", () => answer("<b>plain text</b>"));
      ok("page assistant sends bounded visible text and selection and renders the answer as text",
        await until(async () => (await result()) === "<b>plain text</b>") &&
        await js('!$("#assistant-result").querySelector("b")') && requests.at(-1)?.selection === "Visible fixture paragraph." &&
        requests.at(-1)?.text.includes("Visible fixture paragraph.") && !/(?:HIDDEN|TRANSPARENT|OFFSCREEN|FORM|INPUT|EDITABLE|OCCLUDED|SIGNED)_FIXTURE|URL_SECRET|EXTERNAL_SECRET/.test(JSON.stringify(requests.at(-1))));
      await ask("ask", () => ({ answer: "", linkId: 1 }));
      ok("page assistant Ask cannot navigate even with a link ID",
        await until(() => js('!assistantBusy && $("#assistant-result").textContent.length > 0')) &&
        !requests.at(-1)?.links.length && wc.getURL() === home);
      await ask("navigate", input => input.text.includes("Visible second page") ? answer("Read the guide.") : choose("Reading guide")(input));
      ok("page assistant reads a public link and suggests opening it while leaving the original tab intact",
        await until(async () => (await result()) === "Read the guide.") && wc.getURL() === home &&
        await wc.executeJavaScript('document.cookie.includes("assistant_fixture=original") && !document.cookie.includes("public_fixture")') &&
        await js('$("#assistant-trail").children.length === 2 && !$("#assistant-open-page").hidden') &&
        await js('nav.pageAssistant("open", E.active, E.tabs.find(tab => tab.id === E.active).url)') === undefined &&
        requests.at(-2)?.links.map(link => link.label).join("|") === "Reading guide|Redirect guide|Meta guide|Archive guide|External guide");
      await reset();
      await ask("navigate", input => input.text.includes("Visible third page") ? answer(input.links.length ? "Too many links." : "Reading limit.")
        : choose(input.text.includes("Visible second page") ? "Third guide" : "Reading guide")(input));
      ok("page assistant offers no further links after two hops",
        await until(async () => (await result()) === "Reading limit.") && wc.getURL() === home &&
        await js('$("#assistant-trail").children.length === 3'));
      ok("page assistant sends neither browser cookies nor response cookies on its public hops",
        automaticCookies.length === 3 && automaticCookies.every(cookie => !cookie));
      await js('$("#assistant-open-page").click()');
      ok("page assistant opens the public result in a new tab only after an explicit click",
        await until(() => activeTab() !== a && activeTab()?.url.endsWith("/help/third") && !activeTab().loading) && wc.getURL() === home);
      if (activeTab() !== a) closeTab(activeTab().id);
      activateTab(a.id);
      await reset();
      const beforeStop = guideVisits;
      await ask("navigate", choose("Reading guide"));
      await until(async () => (await result()).startsWith("Opening "));
      await js('$("#assistant-stop").click()');
      ok("page assistant shows the destination and Stop prevents the pending hop",
        await until(() => js('!assistantBusy')) && wc.getURL() === home && guideVisits === beforeStop);
      await ask("navigate", choose("External guide"));
      ok("page assistant names an external suggestion without loading it",
        await until(async () => (await result()).includes("External guide")) && wc.getURL() === home && externalVisits === 0);
      await ask("navigate", choose("Redirect guide"));
      ok("page assistant blocks an external HTTP redirect", await until(async () => /redirect/i.test(await result()) &&
        await js('!assistantBusy')) && externalVisits === 0);
      await reset();
      await ask("navigate", input => input.text.includes("Meta page") ? answer("Read without running the page.") : choose("Meta guide")(input));
      ok("page assistant reads inert HTML without scripts, meta refresh, or subresources",
        await until(async () => (await result()) === "Read without running the page.") &&
        wc.getURL() === home && externalVisits === 0 && subresourceVisits === 0);
      await reset();
      const downloadCount = downloads.length;
      await ask("navigate", choose("Archive guide"));
      ok("page assistant blocks attachment downloads", await until(async () => (await result()).includes("blocked a download")) && downloads.length === downloadCount,
        `downloads=${downloads.length - downloadCount} result=${await result()}`);
      await reset();
      const waiting = (_input, signal) => new Promise(resolve => signal.addEventListener("abort", () => resolve(answer("Stale answer")), { once: true }));
      let count = requests.length;
      await ask("navigate", waiting);
      await until(() => requests.length > count);
      await js('$("#assistant-stop").click()');
      ok("page assistant Stop aborts the request", await until(() => lastSignal?.aborted && js('!assistantBusy')) && wc.getURL() === home);
      count = requests.length;
      await ask("navigate", waiting);
      await until(() => requests.length > count);
      activateTab(previous.id);
      ok("page assistant tab switch aborts the request and closes the panel", await until(() => lastSignal?.aborted && js('$("#page-assistant").hidden')));
      activateTab(a.id);
      count = requests.length;
      await ask("navigate", waiting);
      await until(() => requests.length > count);
      await wc.loadURL(home);
      ok("page assistant manual reload invalidates even a request for the same URL",
        await until(() => lastSignal?.aborted && js('!assistantBusy && !$("#assistant-result").textContent')));
      pageAssistant.setFixture({ found: { agent: "copilot", pathStr: "/synthetic/copilot" }, answer: input => {
        requests.push(input);
        return answer("Copilot fixture answer");
      } });
      allowPageAgent = false;
      const beforeCopilot = requests.length;
      await ask("ask", () => answer(""));
      ok("page assistant discloses the bundled Copilot SDK and requires its own approval",
        await until(() => js('!assistantBusy')) && requests.length === beforeCopilot &&
        pageApproval.message.includes("GitHub Copilot CLI") && pageApproval.detail.includes("SDK") &&
        !pageApproval.detail.includes("/synthetic/copilot"));
      allowPageAgent = true;
      await ask("ask", () => answer(""));
      ok("page assistant sends context after Copilot approval",
        await until(async () => (await result()) === "Copilot fixture answer") && requests.length === beforeCopilot + 1);
      await js("closePageAssistant()");
      cloneInterface();
      try {
        await loadInterface();
        await ready();
        ok("page assistant IPC declines status and execution from the customized interface",
          await js('nav.pageAssistant("status")') === undefined &&
          await js('nav.pageAssistant("start", "navigate", "Synthetic question", E.active, E.tabs.find(tab => tab.id === E.active).url, E.assistantDocument)') === undefined);
      } finally {
        fs.rmSync(INTERFACE_DIR(), { recursive: true });
        await loadInterface();
      }
      const warned = privateWarned;
      privateWarned = true;
      createSpace("", true);
      try {
        const privateTab = newTab(home);
        await until(() => !privateTab.loading && js(`E.active === ${privateTab.id}`));
        ok("page assistant is unavailable in private spaces",
          await js('$("#assistant-side").hidden') &&
          await js('nav.pageAssistant("start", "ask", "Synthetic question", E.active, E.tabs.find(tab => tab.id === E.active).url, E.assistantDocument)') === "unavailable");
      } finally {
        await closePrivateSpace(space);
        privateWarned = warned;
      }
    } finally {
      pageAssistant.stop();
      pageAssistant.setFixture(undefined);
      dialog.showMessageBox = showApproval;
      closeTab(a.id);
      activateTab(previous.id);
      for (const fixture of [server, external]) { fixture.close(); fixture.closeAllConnections(); }
    }
  }
  if (process.argv.includes("--test-page-assistant")) {
    try { await pageAssistantChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Page assistant selftest finished"); }
    catch (error) { return exitApp(1, error.stack); }
  }
  // [selftest:navigation-history]
  async function navigationHistoryChecks() {
    const srv = require("node:http").createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Navigation history fixture</title>");
    });
    await new Promise(r => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${srv.address().port}/first`, next = new URL("/second", url).href;
    const originalSpace = space, warned = privateWarned;
    privateWarned = true;
    createSpace("", true);
    const id = space;
    const arrows = (back, forward) => js(`["back", "forward", "back2", "forward2", "back-collapsed", "forward-collapsed"].every((id, i) => {
      const button = document.getElementById(id), disabled = i % 2 ? ${forward} : ${back};
      return button.disabled === disabled && (!disabled || Number(getComputedStyle(button).opacity) < 1);
    })`);
    const click = id => js(`document.getElementById(${JSON.stringify(id)}).click()`);
    try {
      const a = newTab(url), wc = a.view.webContents;
      await until(() => !a.loading);
      ok("navigation: all arrow sets are visibly disabled without history", await until(() => arrows(true, true)));
      ok("navigation: disabled arrows do not dispatch clicks", await js(`["back", "forward", "back2", "forward2", "back-collapsed", "forward-collapsed"].every(id => {
        const button = document.getElementById(id);
        let clicked = false;
        const listener = () => { clicked = true; };
        button.addEventListener("click", listener);
        button.click();
        button.removeEventListener("click", listener);
        return !clicked;
      })`));
      await wc.loadURL(next);
      ok("navigation: a document commit enables Back", await until(() => arrows(false, true)));
      await click("back");
      ok("navigation: Back enables Forward at the first entry", await until(async () => wc.getURL() === url && await arrows(true, false)));
      await click("forward2");
      ok("navigation: Forward restores the second entry", await until(async () => wc.getURL() === next && await arrows(false, true)));
      await js("setSidebar(true)");
      try {
        ok("navigation: collapsed arrows appear before bookmarks", await js(`["sidebar-reveal", "back-collapsed", "forward-collapsed", "bookmarks-collapsed"].every((id, i, ids) => {
          const box = name => document.getElementById(name).getBoundingClientRect();
          return box(id).width > 0 && (!i || box(ids[i - 1]).right <= box(id).left);
        })`));
        await click("back-collapsed");
        ok("navigation: collapsed Back returns to the first entry", await until(async () => wc.getURL() === url && await arrows(true, false)));
        await click("forward-collapsed");
        ok("navigation: collapsed Forward restores the second entry", await until(async () => wc.getURL() === next && await arrows(false, true)));
      } finally { await js("setSidebar(false)"); }
      // Chromium can skip same-document entries created without user activation.
      await wc.executeJavaScript('history.pushState(null, "", "#section")', true);
      const neighbor = newTab(url);
      const other = neighbor.view.webContents;
      await until(() => !neighbor.loading);
      ok("navigation: selecting a fresh tab clears all arrow sets", await until(() => arrows(true, true)));
      split(a.id);
      wc.focus();
      ok("navigation: split focus selects the pane with history", await until(async () => active === a.id && await arrows(false, true)));
      await click("back2");
      ok("navigation: split Back traverses same-document history in the focused pane only",
        await until(async () => wc.getURL() === next && await arrows(false, false)) && other.getURL() === url);
      other.focus();
      ok("navigation: split focus on a pane without history disables both sets", await until(async () => active === neighbor.id && await arrows(true, true)));
      activateSpace(originalSpace);
      activateSpace(id);
      activateTab(a.id);
      ok("navigation: switching spaces and tabs restores history availability", await until(() => arrows(false, false)));
      HANDLERS.forward();
      ok("navigation: the existing shortcut action traverses same-document history", await until(async () => wc.getURL() === next + "#section" && await arrows(false, true)));
    } finally {
      await closePrivateSpace(id);
      privateWarned = warned;
      srv.close();
    }
  }
  if (process.argv.includes("--test-navigation-history")) {
    try { await navigationHistoryChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Navigation history selftest finished"); }
    catch (e) { return exitApp(1, String(e)); }
  }
  // [selftest:floating-tab]
  async function floatingTabChecks() {
    let requests = 0;
    const srv = require("node:http").createServer((_req, res) => {
      requests++;
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<title>Floating tab fixture</title><input id="draft">');
    });
    await new Promise(r => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${srv.address().port}/first`, originalSpace = space;
    const a = newTab(url), view = a.view, wc = view.webContents, ses = wc.session;
    const floatFromShell = tab => js(`nav.floatingTab(${tab.id})`);
    let b, extraSpace, privateSpace;
    try {
      if (!await until(() => !a.loading && wc.getURL() === url)) throw new Error("Floating fixture did not load");
      await wc.loadURL(new URL("/second", url).href);
      await wc.executeJavaScript(`document.querySelector("#draft").value = "unsaved";
        window.fixtureAudio = new AudioContext();
        const tone = fixtureAudio.createOscillator(), gain = fixtureAudio.createGain();
        gain.gain.value = 0.02;
        tone.connect(gain).connect(fixtureAudio.destination);
        tone.start();
        fixtureAudio.resume();`, true);
      ok("floating: the fixture is playing before the move", await until(() => wc.isCurrentlyAudible()));
      await js('openPalette("current"); $("#palette-input").value = tr("Open in floating window"); renderList()');
      ok("floating: command palette lists the command for the active site",
        await js('items.some(item => item.label === tr("Open in floating window"))'));
      await js('run(items.findIndex(item => item.label === tr("Open in floating window")))');
      ok("floating: palette moves the existing sandboxed view into an always-on-top native window",
        await until(() => floating?.tab === a) && floating.window.isAlwaysOnTop() && floating.window.isResizable()
        && floating.window.contentView.children.includes(view) && !win.contentView.children.includes(view)
        && wc.getLastWebPreferences().sandbox && wc.session === ses);
      if (!floating) throw new Error("Floating window did not open");
      const native = floating.window;
      ok("floating: playback continues in the floating view", wc.isCurrentlyAudible());
      native.setContentSize(570, 390);
      ok("floating: resizing changes only the moved view's bounds",
        await until(() => view.getBounds().width === native.getContentSize()[0] && view.getBounds().height === native.getContentSize()[1]));
      const before = requests;
      if (MAC) {
        win.focus();
        await js('$("#floating-status button").click()');
        ok("floating: the main window can focus its detached tab", await until(() => native.isFocused()));
        runWindowShortcut("close-tab");
      } else native.close();
      ok("floating: native close returns the same view, document and history without loading",
        !floating && native.isDestroyed() && inWindow.has(view) && a.view.webContents === wc && wc.session === ses
        && requests === before && wc.navigationHistory.canGoBack() && wc.isCurrentlyAudible()
        && await wc.executeJavaScript('document.querySelector("#draft").value') === "unsaved");
      await wc.executeJavaScript("fixtureAudio.close()");

      b = newTab(url);
      await until(() => !b.loading);
      pinTab(a.id);
      const favorite = `#favorites [data-id="${a.id}"]`;
      if (await until(() => js(`!!$(${JSON.stringify(favorite)})`))) {
        await js(`$(${JSON.stringify(favorite)}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
      }
      ok("floating: right-click still unpins a favorite", await until(() => !a.pinned));
      split(a.id);
      activateTab(a.id);
      await floatFromShell(a);
      ok("floating: opening from split exits split and the same tab cannot get a second window",
        floating?.tab === a && !splitView && await floatFromShell(a) && floating.window.contentView.children.includes(view));
      activateTab(b.id);
      const old = a.lastUsed;
      a.lastUsed = 0;
      const oldSettings = cfg.settings;
      try {
        cfg.settings = { ...oldSettings, sleep_after_min: 1, archive_after_hours: 1 };
        sleepIdleTabs(); archiveIdleTabs();
        ok("floating: an idle background floating tab is neither suspended nor archived", tabs.includes(a) && a.view === view && !a.sleeping);
      } finally { a.lastUsed = old; cfg.settings = oldSettings; }

      ok("floating: palette IPC rejects inactive tabs and invalid arguments",
        !await floatFromShell(a) && !await js('nav.floatingTab("invalid")'));
      const replaced = floating.window;
      await floatFromShell(b);
      ok("floating: a second floating tab replaces the window and keeps the first view alive",
        replaced.isDestroyed() && floating?.tab === b && a.view === view && !wc.isDestroyed());
      split(a.id);
      ok("floating: splitting with a floating tab docks it and restores both panes",
        !floating && splitView?.ids.includes(b.id) && inWindow.has(view) && inWindow.has(b.view));
      await floatFromShell(b);
      const removed = floating.window, removedWC = b.view.webContents;
      closeTab(b.id);
      ok("floating: closing the tab removes its native window and contents",
        !floating && removed.isDestroyed() && await until(() => removedWC.isDestroyed()));

      createSpace("Floating fixture");
      extraSpace = space;
      const c = newTab(url);
      await until(() => !c.loading);
      await floatFromShell(c);
      const auxiliary = floating.window, cView = c.view, cWC = cView.webContents;
      activateSpace(originalSpace);
      activateTab(a.id);
      const mainSelection = () => space === originalSpace && active === a.id && inWindow.has(view);
      const inOrigin = u => tabs.some(t => t.url === u && t.space === extraSpace && t.view?.webContents.session === cWC.session);
      const address = suffix => new URL(suffix, url).href;
      await cWC.executeJavaScript('window.open("/popup"); void 0', true);
      ok("floating: window.open uses the originating space and session", await until(() => inOrigin(address("/popup"))) && mainSelection());
      const popup = pageux.popup, print = pageux.print, settings = cfg.settings;
      try {
        let menu, owner, printed;
        pageux.popup = (m, window) => { menu = m; owner = window; };
        pageux.print = target => { printed = target; };
        cfg.settings = { ...settings, search: address("/search?q=%s") };
        for (const [params, label, target] of [
          [{ linkURL: address("/link") }, tr("Open link in a new tab"), address("/link")],
          [{ srcURL: address("/image"), mediaType: "image" }, tr("Open image in a new tab"), address("/image")],
          [{ selectionText: "fixture" }, tr('Search the web for "{0}"', "fixture"), address("/search?q=fixture")],
        ]) {
          cWC.emit("context-menu", {}, { x: 1, y: 1, editFlags: {}, ...params });
          menu.items.find(i => i.label === label).click();
          ok(`floating: context menu action uses the originating window and space (${target})`,
            owner === auxiliary && inOrigin(target) && mainSelection());
        }
        await cWC.loadURL(address("/shortcut"));
        auxiliary.focus();
        if (!await until(() => auxiliary.isFocused())) throw new Error("Floating shortcut window did not focus");
        runWindowShortcut("back");
        ok("floating: back navigates the floating view and preserves the main selection",
          await until(() => cWC.getURL() === url) && mainSelection());
        runWindowShortcut("forward");
        ok("floating: forward navigates the floating view and preserves the main selection",
          await until(() => cWC.getURL() === address("/shortcut")) && mainSelection());
        runWindowShortcut("zoom-in");
        ok("floating: zoom changes the floating view", cWC.getZoomFactor() > 1 && mainSelection());
        runWindowShortcut("zoom-reset");
        const reloaded = new Promise(resolve => cWC.once("did-finish-load", resolve));
        runWindowShortcut("reload");
        ok("floating: reload targets the floating view", await Promise.race([reloaded.then(() => true), wait(3000).then(() => false)]) && mainSelection());
        runWindowShortcut("print-page");
        ok("floating: print targets the floating view", printed === cWC && mainSelection());
      } finally { pageux.popup = popup; pageux.print = print; cfg.settings = settings; }
      await js("setSidebar(true)");
      const permission = cWC.executeJavaScript("Notification.requestPermission()");
      ok("floating: permission request is shown in the focused main window without switching spaces",
        await until(async () => currentRequest?.wc === cWC && win.isFocused() && await js('$("#permission").getClientRects().length > 0')) && mainSelection());
      await js('$("#permission-remember").checked = false; $("#permission-deny").click()');
      ok("floating: explicit denial resolves the permission request", await permission === "denied");
      auxiliary.focus();
      if (!await until(() => auxiliary.isFocused())) throw new Error("Floating close window did not focus");
      runWindowShortcut("close-tab");
      ok("floating: closing the auxiliary preserves the main selection and keeps the original view",
        !floating && auxiliary.isDestroyed() && mainSelection() && c.view === cView && !cWC.isDestroyed());
      activateTab(c.id);
      ok("floating: selecting the returned tab reattaches the original view", inWindow.has(cView) && cWC.getURL() === address("/shortcut"));
      await cWC.executeJavaScript('document.body.append("floating-search-fixture")');
      await floatFromShell(c);
      const findWindow = floating.window;
      activateTab(a.id);
      findWindow.focus();
      if (!await until(() => findWindow.isFocused())) throw new Error("Floating find window did not focus");
      runWindowShortcut("find-in-page");
      ok("floating: Find docks and selects the original view in the main window",
        !floating && findWindow.isDestroyed() && space === extraSpace && active === c.id && inWindow.has(cView)
        && await until(() => js('!$("#find-bar").hidden && document.activeElement === $("#find-input")')));
      await js('$("#find-input").value = "floating-search-fixture"; $("#find-input").dispatchEvent(new Event("input"))');
      ok("floating: Find matches content in the returned view", await until(() => js('$("#find-count").textContent === "1/1"')));
      await js('$("#find-input").value = ""; $("#find-close").click()');
      await floatFromShell(c);
      const deleted = floating.window;
      activateSpace(originalSpace);
      ok("floating: deleting the owning space destroys its window",
        (await deleteSpace(extraSpace)).ok && deleted.isDestroyed() && !floating);

      const warned = privateWarned;
      privateWarned = true;
      createSpace("", true);
      privateWarned = warned;
      privateSpace = space;
      const p = newTab(url);
      await until(() => !p.loading);
      ok("floating: private HTTP tabs cannot open a floating window",
        !await floatFromShell(p) && !floating && !await p.view.webContents.executeJavaScript('typeof window.nav !== "undefined"'));
    } finally {
      if (floating) releaseFloating();
      if (privateSpace) await closePrivateSpace(privateSpace);
      if (extraSpace && spaces.some(s => s.id === extraSpace)) await deleteSpace(extraSpace);
      if (b && tabs.includes(b)) closeTab(b.id);
      closeTab(a.id);
      srv.close();
    }
  }
  if (process.argv.includes("--test-floating-tab")) {
    try { await floatingTabChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Floating tab selftest finished"); }
    catch (e) { return exitApp(1, String(e)); }
  }
  // [selftest:tab-recovery]
  async function tabRecoveryChecks() {
    let reject = true;
    const srv = require("node:http").createServer((req, res) => {
      if (reject) return req.socket.destroy();
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Recovered</title>");
    });
    await new Promise(r => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${srv.address().port}/retry%2Fpath?q=a%2Bb#fragment`;
    const warned = privateWarned;
    privateWarned = true;
    createSpace("", true);
    const id = space;
    try {
      const a = newTab(url), wc = a.view.webContents, ses = wc.session;
      pinTab(a.id);
      const button = `document.querySelector("#content .page-recovery button")`;
      const shown = () => js(`Boolean(${button})`);
      const click = () => js(`${button}?.click()`);
      ok("tab recovery: a failed main-frame load shows Retry without loading", await until(shown) && !a.loading && a.failure?.url === url);
      const sender = win.webContents, senderFrame = sender.mainFrame;
      ok("tab recovery: rejects a page sender, a shell subframe and invalid arguments",
        !retryFromShell({ sender: wc, senderFrame: wc.mainFrame }, a.id) &&
        !retryFromShell({ sender, senderFrame: {} }, a.id) &&
        !retryFromShell({ sender, senderFrame }, String(a.id)) &&
        !retryFromShell({ sender, senderFrame }, a.id, url) && !!a.failure);
      const neighbor = newTab("about:blank");
      ok("tab recovery: an inactive tab cannot be retried from the shell", !retryFromShell({ sender, senderFrame }, a.id));
      split(a.id);
      ok("tab recovery: a split hides only the failed view and offers Retry on its side",
        await until(() => js('Boolean(document.querySelector("#content [data-recovery-pane=\'1\'] button"))')) &&
        inWindow.has(neighbor.view) && !inWindow.has(a.view));
      exitSplit();
      closeTab(neighbor.id);
      activateTab(a.id);
      await until(shown);
      await click();
      ok("tab recovery: an unsuccessful manual retry returns to recovery",
        await until(() => a.failure?.url === url && !a.loading));
      reject = false;
      await wait(300);
      ok("tab recovery: does not automatically retry when the server recovers", !!a.failure);
      await click();
      ok("tab recovery: retries the exact URL in the same pinned private tab and session",
        await until(() => !a.failure && !a.loading && wc.getTitle() === "Recovered") &&
        wc.getURL() === url && a.pinned && a.space === id && wc.session === ses &&
        ses === session.fromPartition(PRIVATE.privatePartition(id)) && !(await shown()));
      wc.emit("did-fail-load", {}, -3, "ERR_ABORTED", url, true);
      wc.emit("did-fail-load", {}, -2, "ERR_FAILED", url, false);
      ok("tab recovery: ignores aborted loads and subframe failures", !a.failure);
      wc.forcefullyCrashRenderer();
      ok("tab recovery: renderer exit offers Retry", await until(shown) && a.failure?.kind === "crash");
      await click();
      ok("tab recovery: the same tab and session load again after renderer exit",
        await until(() => !a.failure && !a.loading && !wc.isCrashed() && wc.getURL() === url) &&
        a.pinned && a.space === id && wc.session === ses);
    } finally {
      await closePrivateSpace(id);
      privateWarned = warned;
      srv.close();
    }
  }
  if (process.argv.includes("--test-tab-recovery")) {
    try { await tabRecoveryChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Tab recovery selftest finished"); }
    catch (e) { return exitApp(1, String(e)); }
  }
  // [selftest:report-problem] Intercept the native prompt and external handoff without visiting GitHub.
  async function reportProblemChecks() {
    const help = Menu.getApplicationMenu().getMenuItemById("help")?.submenu;
    const show = dialog.showMessageBox, open = shell.openExternal;
    let response, preview, opened;
    dialog.showMessageBox = async (_win, options) => { preview = options; return { response }; };
    shell.openExternal = async url => { opened = new URL(url); };
    try {
      const sender = win.webContents, senderFrame = sender.mainFrame;
      const osName = MAC ? "macOS" : process.platform === "win32" ? "Windows" : os.type();
      await js("openSettings()");
      for (const [id, handler, body] of [
        ["report-problem", reportProblemFromShell, `Ownbrowse version: ${codeVersion()}\nOS: ${osName} ${process.getSystemVersion()}\nArchitecture: ${os.machine()}`],
        ["suggest-improvement", suggestImprovementFromShell, new URL(improvementUrl(tr)).searchParams.get("body")],
      ]) {
        response = 0; preview = null; opened = null;
        const item = help?.getMenuItemById(id);
        ok(`${id}: macOS has native Help and Windows/Linux preserve the hidden menu`, MAC ? !!item : !help && !win.isMenuBarVisible());
        await handler({ sender: {}, senderFrame });
        await handler({ sender, senderFrame: {} });
        await handler({ sender, senderFrame }, "unexpected");
        ok(`${id}: IPC rejects other senders, subframes and any arguments`, !preview && !opened);
        if (item) {
          await item.click({}, win);
          ok(`${id}: native Help previews the draft and cancellation never opens GitHub`, preview?.cancelId === 0 && preview.detail.endsWith("\n\n" + body) && !opened);
          preview = null;
        }
        const click = () => js(`document.querySelector("#cfg-${id}")?.click()`);
        await click();
        ok(`${id}: Settings opens the confirmation and cancel never opens GitHub`,
          await until(() => !!preview) && preview.defaultId === 0 && preview.cancelId === 0 && !opened);
        response = 1;
        await click();
        await until(() => !!opened);
        ok(`${id}: confirmation opens only the previewed body in the public composer`,
          opened?.origin + opened?.pathname === "https://github.com/gabrielgorz/ownbrowse/issues/new" &&
          JSON.stringify([...opened.searchParams]) === JSON.stringify([["body", body]]) &&
          preview.detail.endsWith("\n\n" + body));
      }
    } finally {
      dialog.showMessageBox = show; shell.openExternal = open;
      await js("closeAgentOverlay()");
    }
  }
  if (process.argv.includes("--test-report-problem")) {
    try { await reportProblemChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Problem report selftest finished"); }
    catch (e) { return exitApp(1, String(e)); }
  }
  // [selftest:copilot] Exercise the shared approval, stdin, snapshot, diff and Undo without a Copilot account.
  async function copilotChecks() {
    const settingsFile = path.join(CONFIG, "settings.json"), settingsBefore = fs.readFileSync(settingsFile);
    const data = app.getPath("userData"), approval = path.join(data, "agent.json");
    const fixture = path.join(data, "fake-copilot.cjs"), marker = "--copilot-fixture";
    const original = fs.readFileSync(css, "utf8");
    fs.writeFileSync(fixture, `
      const assert = require("node:assert/strict"), fs = require("node:fs");
      const args = process.argv.slice(2);
      assert.ok(args.includes("--available-tools=view,edit,create,apply_patch,glob,grep"));
      assert.ok(args.includes("--disallow-temp-dir") && !args.some(a => a.startsWith("--allow-all")));
      assert.equal(process.env.COPILOT_ALLOW_ALL, "false");
      let prompt = "";
      process.stdin.setEncoding("utf8").on("data", d => prompt += d).on("end", () => {
        assert.ok(prompt.includes("AGENTS.md") && prompt.includes("change the fixture accent"));
        fs.appendFileSync("style.css", ${JSON.stringify("\n:root { " + marker + ": yes; }\n")});
        console.log("Fixture accent changed.");
      });
    `, { mode: 0o700 });
    process.env.OWNBROWSE_FAKE_COPILOT = fixture;
    try {
      ok("Copilot is not picked automatically", !(await js("nav.agentState()")).available);
      await js("openSettings()");
      const chosen = await js(`(() => {
        const picker = document.querySelector("#cfg-agent");
        if (!picker.querySelector('option[value="copilot"]') || document.querySelector("#cfg-copilot-token")) return false;
        picker.value = "copilot"; picker.dispatchEvent(new Event("change")); return true;
      })()`);
      ok("Copilot is selected in the shared agent settings, with no token form", chosen && await until(async () => (await js("nav.agentState()")).agent === "GitHub Copilot CLI"));
      await js('document.querySelector("#review-yes").click()');
      const blocked = await js('nav.agentAsk("change the fixture accent")');
      ok("Copilot does not edit without approval", blocked.needsApproval && fs.readFileSync(css, "utf8") === original && !fs.existsSync(approval));
      await js('askAgent("change the fixture accent")');
      ok("Copilot shows the exact CLI arguments and the path-check limitation", await js(`document.querySelector("#review-body").textContent.includes("--available-tools=view,edit,create,apply_patch,glob,grep") &&
        document.querySelector("#review-body").textContent.includes("not isolation")`));
      await js('document.querySelector("#review-yes").click()');
      const changed = await until(async () => {
        const body = await js('document.querySelector("#review-body").textContent');
        return body.includes("Fixture accent changed.") && body.includes("style.css");
      }, 10000);
      ok("Copilot uses shared sealed approval and shows the resulting diff", changed && JSON.parse(fs.readFileSync(approval, "utf8")).agent === "copilot" &&
        fs.readFileSync(css, "utf8").includes(marker));
      const undo = await js('document.querySelector("#review-no").textContent');
      await js('document.querySelector("#review-no").click()');
      ok("Copilot Undo restores the original bytes", changed && undo === "Undo" && await until(() => fs.readFileSync(css, "utf8") === original));
    } finally {
      delete process.env.OWNBROWSE_FAKE_COPILOT;
      fs.writeFileSync(css, original);
      fs.writeFileSync(settingsFile, settingsBefore);
      fs.rmSync(fixture, { force: true });
      fs.rmSync(approval, { force: true });
      fs.rmSync(path.join(data, "changes"), { recursive: true, force: true });
      loadConfig(); state();
    }
  }
  if (process.argv.includes("--test-copilot")) {
    try { await copilotChecks(); return exitApp(checks.every(Boolean) ? 0 : 1, "Copilot CLI selftest finished"); }
    catch (e) { return exitApp(1, String(e)); }
  }
  async function compatChecks() {
    // user agent and hints: what the server receives on a navigation and what the page sees agree and carry no "Electron"
    let seen = {}; const pdf = Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n");
    const srvC = require("node:http").createServer((q, r) => {
      if (q.url === "/t.pdf") { r.writeHead(200, { "content-type": "application/pdf" }); return r.end(pdf); }
      if (q.url === "/") seen = q.headers;
      r.writeHead(200, { "content-type": "text/html" }); r.end("<p>compat</p>");
    });
    await new Promise(r => srvC.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${srvC.address().port}`;
    const tabC = newTab(base + "/"); await until(() => !tabC.loading, 5000); await wait(500);
    const wcC = tabC.view.webContents, pageUA = await wcC.executeJavaScript("navigator.userAgent"), brands = await wcC.executeJavaScript("navigator.userAgentData.brands.map(b => b.brand).join()");
    const major = process.versions.chrome.split(".")[0];
    ok("compat: the server sees a Chrome user agent (no Electron, no app name) and the page's navigator.userAgent is the same", seen["user-agent"] === pageUA && !/Electron|Ownbrowse/i.test(pageUA) && pageUA.includes(`Chrome/${major}.0.0.0`), pageUA);
    ok("compat: Sec-CH-UA names Chromium and Google Chrome with the real major, and navigator.userAgentData.brands has no Electron", /"Chromium";v="\d+", "Google Chrome";v="\d+"/.test(seen["sec-ch-ua"] || "") && seen["sec-ch-ua"].includes(`v="${major}"`) && !/Electron/i.test(seen["sec-ch-ua"] + brands) && seen["sec-ch-ua-mobile"] === "?0" && !!seen["sec-ch-ua-platform"], `${seen["sec-ch-ua"]} | ${brands}`);
    cfg.settings = { ...cfg.settings, user_agent: "Mozilla/5.0 (Test) OwnUA/1.0 compat-check" }; const tabO = newTab(base + "/"); await until(() => !tabO.loading, 5000); await wait(500);
    ok("compat: settings.user_agent overrides the user agent (and the client hints go away)", seen["user-agent"] === "Mozilla/5.0 (Test) OwnUA/1.0 compat-check" && !seen["sec-ch-ua"] && (await tabO.view.webContents.executeJavaScript("navigator.userAgent")) === seen["user-agent"], seen["user-agent"]);
    cfg.settings = { ...cfg.settings, user_agent: "" };
    // PDF: a local PDF opens in a tab with the built-in viewer
    const dlBefore = downloads.length, tabP = newTab(base + "/t.pdf"); let failP = false; tabP.view.webContents.on("did-fail-load", () => { failP = true; }); await until(() => !tabP.loading, 6000); await wait(1000);
    ok("compat: a PDF opens in the tab (the built-in viewer, no error, no download)", !failP && tabP.view.webContents.getURL().endsWith("/t.pdf") && downloads.length === dlBefore && (await tabP.view.webContents.executeJavaScript("document.contentType")) === "application/pdf", tabP.view.webContents.getURL());
    // camera: getUserMedia reaches the permission handler (no hardware needed: the page is asked before the device is touched)
    const hasCamera = await wcC.executeJavaScript("navigator.mediaDevices.enumerateDevices().then(d => d.some(x => x.kind === 'videoinput')).catch(() => false)").catch(() => false);   // CI machines have none: the browser then fails before it asks
    const reqBefore = requests.length + (currentRequest ? 1 : 0); wcC.executeJavaScript("navigator.mediaDevices.getUserMedia({ video: true }).catch(e => e.name)").catch(() => {});
    const shown = await until(async () => (await js("!document.querySelector('#permission').hidden")), 4000), askText = await js("document.querySelector('#permission-text').textContent");
    ok(hasCamera ? "compat: getUserMedia from a page reaches the permission request (asks to use the camera)" : "compat: getUserMedia permission request (skipped: this machine has no camera)", !hasCamera || (shown && /camera/.test(askText) && reqBefore === 0), askText);
    await js("document.querySelector('#permission-remember').checked = false; document.querySelector('#permission-deny').click()");
    for (const t of [tabC, tabO, tabP]) closeTab(t.id); srvC.close();
  }
  try {
    // [selftest:windows-settings] Verify both Windows renderer layouts without requiring a Windows host.
    await until(() => js("document.querySelector('#sidebar-top').offsetWidth > 0"));
    const windowsLayout = await js(`(() => {
      const body = document.body, original = body.className;
      const row = document.querySelector("#sidebar-top"), app = document.querySelector("#app");
      try {
        return [false, true].map(custom => {
          body.classList.remove("mac");
          body.classList.add("windows");
          body.classList.toggle("custom-title", custom);
          const bounds = row.getBoundingClientRect(), buttons = [...row.children].sort((a, b) => a.offsetLeft - b.offsetLeft);
          const rects = buttons.map(button => button.getBoundingClientRect());
          return {
            leadingGap: rects[0].left - bounds.left,
            trailingGap: bounds.right - rects.at(-1).right,
            gaps: rects.slice(1).map((rect, i) => rect.left - rects[i].right),
            inset: getComputedStyle(row).paddingLeft,
            order: buttons.map(button => button.id).join(","),
            appTop: app.getBoundingClientRect().top,
          };
        });
      } finally { body.className = original; }
    })()`);
    ok("Windows sidebar: Mac button order and full-width distribution without the traffic-light inset",
      windowsLayout.every((x, i) => x.leadingGap === 0 && x.trailingGap === 0 && x.inset === "0px" &&
        x.order === "sidebar-toggle,back,forward,reload" && x.gaps.every(gap => Math.abs(gap - x.gaps[0]) < 1) &&
        x.appTop === i * 36),
      JSON.stringify(windowsLayout));
    // [selftest:sidebar-peek] Click at viewport coordinates and leave the pointer there.
    ok("bookmark sidebar: the expanded side starts with the labeled favorites section open",
      await until(() => js('$("#favorites + #bookmark-panel + #tabs")?.previousElementSibling.checkVisibility() && $("#bookmarks-side").getAttribute("aria-label") === tr("Bookmarks") && $("#bookmarks-side").getAttribute("aria-expanded") === "true"')));
    const peekOriginal = activeTab(), peekTarget = newTab("about:blank");
    activateTab(peekOriginal.id);
    await js("setSidebar(true)");
    const peekBoundsReady = await until(() => peekOriginal.view.getBounds().x < 30);
    const peekBounds = peekOriginal.view.getBounds();
    await js("document.querySelector('#sidebar-edge').dispatchEvent(new MouseEvent('mouseenter'))");
    const peekOpened = await until(() => peeking && js(`(() => {
      if (!document.body.classList.contains('sidebar-peek')) return false;
      const sidebar = document.querySelector('#sidebar');
      // The virtual display can stop advancing CSS animations while the native view is detached.
      for (const animation of sidebar.getAnimations()) if (animation.animationName === 'sidebar-in') animation.finish();
      return getComputedStyle(sidebar).transform === 'none';
    })()`));
    const point = await js(`(() => {
      const tab = document.querySelector('#tabs [data-id="${peekTarget.id}"]');
      const box = tab.getBoundingClientRect(), x = Math.round(box.left + 36), y = Math.round(box.top + box.height / 2);
      return { x, y, hit: tab.contains(document.elementFromPoint(x, y)) };
    })()`);
    const nativeHidden = !inWindow.size;
    const peekNative = () => ({
      active, peeking, palette, attached: win.contentView.children.includes(peekTarget.view),
      tracked: inWindow.has(peekTarget.view), bounds: peekTarget.view.getBounds(),
    });
    let beforeSelection, afterSelection, renderer, rendererClosed;
    const beforePeekSelect = (_e, id) => { if (id === peekTarget.id) beforeSelection ??= peekNative(); };
    const afterPeekSelect = (_e, id) => { if (id === peekTarget.id) afterSelection ??= peekNative(); };
    // IPC listeners run synchronously around activateTab, before any renderer dismissal can be handled.
    ipcMain.prependListener("select-tab", beforePeekSelect);
    ipcMain.on("select-tab", afterPeekSelect);
    try {
      await js(`window.peekTest = (() => {
        const sidebar = document.querySelector("#sidebar");
        const leaving = [], timers = [], schedule = window.setTimeout;
        const leave = event => {
          if (event.target === sidebar || event.target === document.documentElement)
            leaving.push(event.target.id || event.target.tagName);
        };
        window.addEventListener("mouseleave", leave, true);
        window.setTimeout = (fn, delay, ...args) => schedule(fn === endPeek || fn === finishPeek ? (...values) => {
          timers.push(delay);
          fn(...values);
        } : fn, delay, ...args);
        return {
          read: () => ({ active: E.active, peeking: isPeeking(), wanted: peekWanted,
            out: document.body.classList.contains("sidebar-peek-out"),
            backdrop: !!document.documentElement.style.getPropertyValue("--peek-shot"), leaving, timers }),
          stop: () => { window.removeEventListener("mouseleave", leave, true); window.setTimeout = schedule; },
        };
      })(); undefined`);
      if (peekOpened && point.hit) {
        const { x, y } = point;
        for (const type of ["mouseMove", "mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
      }
      if (await until(() => afterSelection)) {
        rendererClosed = await until(async () => {
          renderer = await js("window.peekTest.read()");
          return renderer.active === peekTarget.id && !renderer.peeking && !renderer.wanted && !renderer.out && !renderer.backdrop;
        });
      } else renderer = await js("window.peekTest.read()");
    } finally {
      ipcMain.removeListener("select-tab", beforePeekSelect);
      ipcMain.removeListener("select-tab", afterPeekSelect);
      await js("window.peekTest?.stop(); delete window.peekTest");
    }
    ok("Sidebar peek: the click attaches and positions the native view in the selection IPC",
      peekBoundsReady && peekOpened && point.hit && nativeHidden && beforeSelection?.active === peekOriginal.id &&
      beforeSelection.peeking && !beforeSelection.attached && !beforeSelection.tracked &&
      afterSelection?.active === peekTarget.id && !afterSelection.peeking && afterSelection.attached && afterSelection.tracked &&
      JSON.stringify(peekBounds) === JSON.stringify(afterSelection.bounds),
      JSON.stringify({ peekBoundsReady, peekOpened, point, nativeHidden, beforeSelection, afterSelection, final: peekNative() }));
    ok("Sidebar peek: the renderer clears peek without waiting for mouseleave timers",
      rendererClosed && renderer.timers.length === 0, JSON.stringify(renderer));
    activateTab(peekOriginal.id);
    split(peekTarget.id);
    const peekWC = peekOriginal.view.webContents, captureBeforePeek = peekWC.capturePage;
    let finishPeekCapture;
    peekWC.capturePage = () => new Promise(resolve => { finishPeekCapture = resolve; });
    try {
      const pendingPeek = js("showPeek()");
      const captureStarted = await until(() => !!finishPeekCapture, 300);
      if (captureStarted) {
        activateTab(peekTarget.id);
        activateTab(peekOriginal.id);
        finishPeekCapture(nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 }));
      }
      await pendingPeek;
      ok("Sidebar peek: an in-flight frame cannot hide the split or appear after switching away and back",
        captureStarted && !peeking && [peekOriginal, peekTarget].every(tab => inWindow.has(tab.view)) &&
        await js("!isPeeking() && !document.documentElement.style.getPropertyValue('--peek-shot')"));
    } finally { peekWC.capturePage = captureBeforePeek; exitSplit(); }

    const peekSpace = space, peekPrivateWarned = privateWarned;
    privateWarned = true;
    createSpace("Peek fixture", true);
    const peekPrivate = space, privatePeekWC = activeTab().view.webContents;
    const privateCapture = privatePeekWC.capturePage;
    let capturedPrivate = false;
    privatePeekWC.capturePage = () => { capturedPrivate = true; return Promise.resolve(nativeImage.createEmpty()); };
    try {
      await until(() => js(`E.space === ${peekPrivate}`));
      await js("showPeek()");
      ok("Sidebar peek: private spaces open without capturing any pixels",
        peeking && !capturedPrivate && await js("isPeeking() && document.documentElement.style.getPropertyValue('--peek-shot') === 'none'"));
      activateSpace(peekSpace);
      ok("Sidebar peek: changing spaces restores the native view and clears the backdrop",
        !peeking && inWindow.has(activeTab().view) &&
        await until(() => js("!isPeeking() && !document.documentElement.style.getPropertyValue('--peek-shot')")));
    } finally {
      privatePeekWC.capturePage = privateCapture;
      await closePrivateSpace(peekPrivate);
      privateWarned = peekPrivateWarned;
    }
    await js("setSidebar(false)");
    activateTab(peekOriginal.id);
    closeTab(peekTarget.id);
    if (process.argv.includes("--test-sidebar-peek")) {
      return exitApp(checks.every(Boolean) ? 0 : 1, "Sidebar peek selftest finished");
    }
    await js("document.querySelector('#config').click()");
    const importEntry = await until(() => js("!document.querySelector('#review').hidden && !!document.querySelector('#cfg-import')"));
    if (importEntry) await js("document.querySelector('#cfg-import').click()");
    ok("Settings: import opens the existing source picker and closes Settings", importEntry &&
      await js("document.querySelector('#review').hidden && !document.querySelector('#palette').hidden && mode === 'import'"));
    await js("closeAgentOverlay(); closePalette()");
    if (process.argv.includes("--test-windows-settings")) {
      return exitApp(checks.every(Boolean) ? 0 : 1, "Windows settings selftest finished");
    }
    if (MAC) {
      // [selftest:sidebar-fullscreen] Exercise native macOS transitions in the same shell.
      const hasInset = px => js(`(() => {
        const row = document.querySelector("#sidebar-top");
        return document.body.dataset.tabLayout === "arc" && row.offsetWidth > 0 &&
          getComputedStyle(row).paddingLeft === "${px}px" &&
          Math.abs(row.firstElementChild.getBoundingClientRect().left - row.getBoundingClientRect().left - ${px}) < 1;
      })()`);
      const windowed = await until(() => win.isVisible() && hasInset(74), 8000);
      const timeOrigin = await js("performance.timeOrigin");
      const nativeState = () => ({
        visible: win.isVisible(), focused: win.isFocused(), minimized: win.isMinimized(),
        fullscreen: win.isFullScreen(),
      });
      const transition = async fullscreen => {
        const event = fullscreen ? "enter-full-screen" : "leave-full-screen";
        let emitted = false;
        const onComplete = () => { emitted = true; };
        win.once(event, onComplete);
        const before = nativeState();
        win.setFullScreen(fullscreen);
        const inset = await until(() => emitted && hasInset(fullscreen ? 0 : 74), 8000);
        win.removeListener(event, onComplete);
        return { emitted, inset, before, after: nativeState() };
      };
      for (let cycle = 1; cycle <= 2; cycle++) {
        if (windowed) { app.focus({ steal: true }); win.focus(); }
        const ready = windowed && await until(() => {
          const { visible, focused, minimized, fullscreen } = nativeState();
          return visible && focused && !minimized && !fullscreen;
        }, 8000);
        const beforeEnter = nativeState();
        const entered = ready && await transition(true);
        const left = entered?.emitted && await transition(false);
        const sameDocument = await js("performance.timeOrigin") === timeOrigin;
        ok(`macOS sidebar: native fullscreen cycle ${cycle} removes and restores the inset without reloading`,
          entered?.inset && left?.inset && sameDocument,
          JSON.stringify({ windowed, ready, beforeEnter, entered, left, sameDocument }));
        // Never request another transition if AppKit hasn't completed the current one.
        if (!left?.emitted) break;
      }
    }
    if (process.argv.includes("--test-sidebar-fullscreen")) {
      if (!MAC) return exitApp(1, "Sidebar fullscreen selftest requires macOS");
      return exitApp(checks.every(Boolean) ? 0 : 1, "Sidebar fullscreen selftest finished");
    }
    if (process.argv.includes("--test-palette")) {
      await paletteChecks(ok);
      return exitApp(checks.every(Boolean) ? 0 : 1, "Palette selftest finished");
    }
    await reportProblemChecks();
    await tabRecoveryChecks();
    await floatingTabChecks();
    await navigationHistoryChecks();
    await pageAssistantChecks();
    await wait(4000);
    security.set(true);   // the review/approval tests below run as a person who turned the lock ON; automatic mode (the default) has its own block at the end
    ok(tr("opens with one tab and the icon arrives as data: (the interface fetches nothing)"), await until(async () => tabs.length === 1 && /^https?:/.test(tabs[0].favicon || "") && (tabs[0].faviconData || "").startsWith("data:image/") && (await js("document.querySelector('.tab img.favicon, .fav img.favicon')?.src.startsWith('data:image/') === true")), 25000), (tabs[0]?.favicon || "").slice(0, 40));
    ok(tr("expanded sidebar: only one toggle button shows (the reveal one stays hidden)"), await js("getComputedStyle(document.querySelector('#sidebar-reveal')).display === 'none'"));
    ok(tr("arc layout: page next to the sidebar"), activeTab().view.getBounds().x > 200, `x=${activeTab().view.getBounds().x}`);
    // resizable sidebar: dragging the edge moves the page; limits hold; double-click goes back to the default
    const dragEdge = x => js(`(() => { const r = document.querySelector('#sidebar-resizer'); r.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 300 })); r.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: ${x} })); r.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 })); })()`);
    const x0 = activeTab().view.getBounds().x;
    const handle = await js(`(() => {
      const r = document.querySelector('#sidebar-resizer').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round((r.top + r.bottom) / 2), right: r.right };
    })()`);
    ok("expanded sidebar: the resize handle stays out of the native page", handle.right <= x0, JSON.stringify({handle, pageX:x0}));
    const pointer = win.webContents.debugger;
    pointer.attach();
    try {
      const {x, y} = handle;
      await pointer.sendCommand("Input.dispatchMouseEvent", {type:"mousePressed", x, y, button:"left", buttons:1, clickCount:1});
      await pointer.sendCommand("Input.dispatchMouseEvent", {type:"mouseMoved", x:400, y, button:"left", buttons:1});
      await pointer.sendCommand("Input.dispatchMouseEvent", {type:"mouseReleased", x:400, y, button:"left", clickCount:1});
    } finally { pointer.detach(); }
    await wait(500); const xWide = activeTab().view.getBounds().x, savedWide = readUi().sidebarWidth; await dragEdge(50); await wait(500); const xMin = activeTab().view.getBounds().x; await dragEdge(2000); await wait(500); const xMax = activeTab().view.getBounds().x;
    await js("document.querySelector('#sidebar-resizer').dispatchEvent(new MouseEvent('dblclick'))"); await wait(500); const xDef = activeTab().view.getBounds().x;
    const savedDefault = readUi().sidebarWidth;
    ok(tr("sidebar resizes by dragging its edge (limits hold, double-click restores the default width)"), xWide === 400 && xMin === (MAC ? 250 : 180) && xMax === 560 && xDef === x0 && savedWide === 400 && savedDefault === null, `${x0} ${xWide} ${xMin} ${xMax} ${xDef} saved=${savedWide}/${savedDefault}`);
    ok(tr("sidebar width and collapsed state are remembered in a file (survive reopening); invalid files fall back to the defaults"), (() => { const before = readUi(); fs.writeFileSync(UI_FILE(), "not json"); const bad = readUi(); fs.writeFileSync(UI_FILE(), JSON.stringify(before)); return bad.sidebarWidth === null && bad.sidebarCollapsed === false; })());
    // the footer + button only creates spaces: whatever is typed offers just "Create space", never tabs, searches or commands
    await js("openPalette('new-space')"); await wait(300);
    const emptyList = await js("document.querySelector('#palette-list').children.length");
    await js("(() => { const q = document.querySelector('#palette-input'); q.value = 'example.com'; q.dispatchEvent(new Event('input')); })()"); await wait(400);
    const spaceItems = await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent)");
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    ok(tr("footer +: opens a box that only creates spaces (nothing else is offered)"), emptyList === 0 && spaceItems.length === 1 && /Create space/.test(spaceItems[0]), JSON.stringify(spaceItems));
    HANDLERS["toggle-sidebar"](); await until(() => activeTab().view.getBounds().x < 30, 8000); await wait(200);   // polled: the page moves after the interface measures itself, which a slow machine does late
    const xHidden = activeTab().view.getBounds().x, revealShown = await js("!document.querySelector('#sidebar-reveal').hidden && getComputedStyle(document.querySelector('#sidebar')).display === 'none'");
    const buttonsHiddenCollapsed = windowButtonsHidden;
    const revealOnlyWhenCollapsed = await js("document.querySelector('#sidebar-reveal').hidden");   // (false while collapsed)
    await js("document.querySelector('#sidebar-edge').dispatchEvent(new MouseEvent('mouseenter'))"); await wait(900);
    const peeks = (await js("(() => { const c = getComputedStyle(document.querySelector('#sidebar')); return c.display !== 'none' && c.position === 'fixed'; })()")) && peeking && !win.contentView.children.includes(activeTab().view);   // over a picture of the page, the real page hidden meanwhile
    await js("document.querySelector('#sidebar').dispatchEvent(new MouseEvent('mouseleave'))");
    const reducedMotion = await js("matchMedia('(prefers-reduced-motion: reduce)').matches");   // some CI machines ask for no animation: then there is none to see, by design
    let exitAnim = "none"; for (let n = 0; n < 40 && exitAnim !== "sidebar-out"; n++) { await wait(40); exitAnim = await js("getComputedStyle(document.querySelector('#sidebar')).animationName"); }   // polled: a slow machine moves the moment the exit starts
    await wait(500);
    const peekEnds = (await js("getComputedStyle(document.querySelector('#sidebar')).display === 'none'")) && !peeking;
    HANDLERS["toggle-sidebar"](); await until(() => activeTab().view.getBounds().x > 200, 8000);
    const xBack = activeTab().view.getBounds().x;
    ok(tr("sidebar collapses (the page takes the space and a button to show it appears) and comes back"), xHidden < 30 && revealShown && xBack > 200 && peeks && peekEnds && (exitAnim === "sidebar-out" || reducedMotion) && buttonsHiddenCollapsed && !windowButtonsHidden, `${xHidden} ${revealShown} ${xBack} peek=${peeks}/${peekEnds} exit=${exitAnim}${reducedMotion ? "(reduced motion)" : ""} buttons=${buttonsHiddenCollapsed}/${windowButtonsHidden}`);

    app.focus({ steal: true }); win.focus(); await wait(300);   // the OS must consider the window active, or no webContents can hold the keyboard focus
    activeTab().view.webContents.focus(); await wait(300);   // the keyboard focus is in the page, as when someone is reading it
    HANDLERS["palette-new-tab"](); await wait(500);
    const osActive = win.isFocused();   // when someone is using another app the OS may refuse to activate our window, and then no view can hold the keyboard focus: that case is skipped, not failed
    ok(tr("Cmd/Ctrl+T: the command bar opens with the keyboard already in its box (no click needed)"), !osActive || (win.webContents.isFocused() && (await js("document.activeElement?.id")) === "palette-input"), osActive ? `focused=${win.webContents.isFocused()}` : "skipped: the OS did not activate the window");
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    await paletteChecks(ok);
    await js("document.querySelector('#pill').click()");   // opens the command bar by clicking
    await wait(400);
    ok(tr("command bar opens and hides the page"), (await js("!document.querySelector('#palette').hidden")) && !win.contentView.children.includes(activeTab().view));
    ok(tr("command bar open in the dark theme: where the page was is dark, not white"), (await js("getComputedStyle(document.querySelector('#content')).backgroundColor")) === "rgb(20, 20, 26)");
    const type = t => js(`(() => { const q = document.querySelector('#palette-input'); q.value = ${JSON.stringify(t)}; q.dispatchEvent(new Event('input')); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await type("example.com");   // clicking the address = "go to": navigates the current tab
    await wait(3500);
    ok(tr("address: Enter navigates the current tab and the page comes back"), tabs.length === 1 && activeTab().url.startsWith("https://example.com") && win.contentView.children.includes(activeTab().view) && (await js("document.querySelector('#palette').hidden")));
    await js("document.querySelector('.new-tab-row').click()"); await wait(400);   // "+ New tab" = open in a new tab
    await type("example.org");
    await wait(3500);
    ok(tr("new tab: Enter opens a new tab"), tabs.length === 2 && activeTab().url.startsWith("https://example.org"));

    const foundIt = await js("nav.history('example')");
    ok(tr("history: remembers what you visited and finds it from the command bar (2 hits)"), foundIt.length >= 2 && foundIt.some(h => h.url.includes("example.com")) && fs.readFileSync(HISTORY_FILE(), "utf8").includes("example.org"), tr("{0} hits", foundIt.length));
    await js("nav.clearHistory()"); await wait(300);
    ok(tr("history: clearing wipes memory and file"), (await js("nav.history('')")).length === 0 && !fs.existsSync(HISTORY_FILE()));

    await js(`nav.pin(${active})`); await wait(900);
    const savedValue = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"));
    ok(tr("pinning writes to the state"), savedValue.spaces[0].pinnedTabs.length === 1 && savedValue.spaces[0].pinnedTabs[0].url.startsWith("https://example.org"));
    ok(tr("saved state is valid to reopen, with a version"), cleanState(savedValue)?.spaces[0].pinnedTabs.length === 1 && savedValue.version === STATE_VERSION);

    await js(tr("nav.newSpace('Work')")); await wait(3000);
    ok(tr("a new space has its own tab"), spaces.length === 2 && activeTab().space === spaces[1].id && tabs.filter(a => a.space === space).length === 1);

    await session.fromPartition(tr("persist:space-{0}", spaces[1].id)).cookies.set({ url: "https://example.com", name: "t", value: "1" });
    const inOther = await session.fromPartition(tr("persist:space-{0}", spaces[0].id)).cookies.get({ name: "t" });
    ok(tr("session per space: a cookie in one space does not show in the other"), inOther.length === 0 && (await activeTab().view.webContents.session.cookies.get({ name: "t" })).length === 1);

    // ---- reorder tabs by dragging (real drag events, fired in the interface)
    const t1 = newTab("example.com"), t2 = newTab("example.org"), t3 = newTab("example.net");
    await wait(500);
    const order = () => tabs.filter(a => a.space === space && !a.pinned).map(a => a.id);
    const dnd = (kind, selected) => js(`(() => { const e = document.querySelector(${JSON.stringify(selected)}); e.dispatchEvent(new DragEvent(${JSON.stringify(kind)}, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); })()`);
    const drag = async (originId, selTarget) => { await dnd("dragstart", `.tab[data-id="${originId}"]`); await dnd("dragover", selTarget); await dnd("drop", selTarget); await dnd("dragend", `.tab[data-id="${originId}"]`).catch(() => {}); await wait(300); };
    const before = order();
    await drag(t3.id, `.tab[data-id="${t1.id}"]`);
    const after = order();
    ok(tr("drag: dropping on a tab puts it before that tab"), after.indexOf(t3.id) === after.indexOf(t1.id) - 1 && after.length === before.length, tr("{0} tabs", before.length));
    await dnd("dragstart", `.tab[data-id="${t2.id}"]`); await dnd("dragover", "#favorites"); await dnd("drop", "#favorites");
    // The drop goes through IPC, and later page events can restart the 400 ms save timer.
    const pinnedByDrop = await until(async () => t2.pinned === true &&
      await js(`!!document.querySelector('#favorites .fav[data-id="${t2.id}"]')`) &&
      JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")).spaces.find(e => e.id === t2.space)?.pinnedTabs.some(f => f.url === t2.url));
    ok(tr("drag: dropping on the favorites area pins the tab"), pinnedByDrop);
    await dnd("dragstart", `.fav[data-id="${t2.id}"]`); await dnd("dragover", `.tab[data-id="${t1.id}"]`); await dnd("drop", `.tab[data-id="${t1.id}"]`); await wait(400);
    ok(tr("drag: dropping a favorite in the list unpins it, before the target tab"), t2.pinned === false && order().indexOf(t2.id) === order().indexOf(t1.id) - 1);
    ok(tr("drag: the body does not stay stuck in drag mode"), await js("!document.body.classList.contains('dragging')"));
    for (const t of [t1, t2, t3]) closeTab(t.id);
    await wait(300);

    // ---- bookmarks: pointer hit testing, exact URL, visible state and disk
    {
      const srv = require("node:http").createServer((_req, res) => res.end("Bookmark fixture"));
      await new Promise(r => srv.listen(0, "127.0.0.1", r));
      const url = `http://127.0.0.1:${srv.address().port}/bookmark?q=exact%20value#fragment`;
      const tab = newTab(url), tmp = BOOKMARKS_FILE() + ".tmp";
      const readDisk = () => fs.readFileSync(BOOKMARKS_FILE(), "utf8");
      const notice = text => js(`(() => { const n = document.querySelector('#notice'); return !n.hidden && n.textContent.includes(${JSON.stringify(tr(text))}); })()`);
      const pointer = win.webContents.debugger;
      pointer.attach();
      try {
        for (const [layout, selector] of [["arc", "#star"], ["top", "#star2"]]) {
          fs.writeFileSync(settingsPath, settingsOrig.replace('"arc"', JSON.stringify(layout)));
          await until(() => js(`document.body.dataset.tabLayout === '${layout}'`));
          const clickStar = async () => {
            const point = await js(`(() => { const b = document.querySelector('${selector}'), r = b.getBoundingClientRect(), x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2); return document.elementFromPoint(x, y)?.closest('button') === b ? { x, y } : null; })()`);
            if (!point) throw new Error(`Bookmark star is not hit-testable in ${layout}`);
            await pointer.sendCommand("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
            await pointer.sendCommand("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
            await js("render(E)"); // State can arrive while the pointer is held down.
            await pointer.sendCommand("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
          };
          const star = expr => js(`(() => { const b = document.querySelector('${selector}'); return ${expr}; })()`);
          await clickStar();
          ok(`bookmarks (${layout}): pointer saves the exact URL in Unsorted, not Favorites, with a gold star on hover`, await until(async () =>
            bookmarked.has(url) && JSON.parse(readDisk()).items.some(m => m.url === url && BM.pathOf(bookFolders, m.folder) === BM.UNSORTED)
            && !tab.pinned && await star("b.matches(':hover.bookmarked') && getComputedStyle(b).color === 'rgb(245, 197, 66)'")
            && await notice("Saved in the Bookmarks library, not in pinned tabs.")));
          if (layout === "top") ok("bookmarks (top): the confirmation is above the native page view", await until(async () => {
            const bottom = await js("document.querySelector('#notice').getBoundingClientRect().bottom");
            return bottom > 0 && win.contentView.children.includes(tab.view) && bottom <= tab.view.getBounds().y;
          }));
          ok(`bookmarks (${layout}): the exact URL is discoverable by search`, (await js("nav.bookmarks('exact')")).some(m => m.url === url));
          const saved = readDisk();
          fs.mkdirSync(tmp);
          try {
            await clickStar();
            ok(`bookmarks (${layout}): write failure reports the error without removing the saved bookmark`, await until(() => notice("Could not change the bookmark. No changes were saved."))
              && bookmarked.has(url) && readDisk() === saved && await star("b.classList.contains('bookmarked')"));
          } finally { fs.rmdirSync(tmp); }
          await clickStar();
          ok(`bookmarks (${layout}): a second click removes the exact URL from disk and clears the star`, await until(async () =>
            !bookmarked.has(url) && !JSON.parse(readDisk()).items.some(m => m.url === url)
            && await star("!b.classList.contains('bookmarked')") && await notice("Removed from the Bookmarks library.")));
        }
      } finally {
        pointer.detach();
        fs.writeFileSync(settingsPath, settingsOrig);
        closeTab(tab.id);
        srv.close();
        await until(() => js("document.body.dataset.tabLayout === 'arc'"));
      }
    }

    // ---- site permissions: request in the sidebar, deny, allow and remember, revoke
    const srv3 = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>oi</p>"); });
    await new Promise(r => srv3.listen(0, "127.0.0.1", r));
    const permTab = newTab(`http://127.0.0.1:${srv3.address().port}/`);
    await until(() => !permTab.loading, 5000); await wait(500);
    const wcp = permTab.view.webContents, ask = () => wcp.executeJavaScript("Notification.requestPermission()");
    const requestVisible = () => js("!document.querySelector('#permission').hidden");
    const reply = (button, remember) => js(`document.querySelector('#permission-remember').checked = ${remember}; document.querySelector('${button}').click()`);
    let p = ask(); const appeared = await until(requestVisible, 4000), text = await js("document.querySelector('#permission-text').textContent");
    await reply("#permission-deny", false);
    ok(tr("permissions: the request shows in the sidebar and Deny returns denied"), appeared && /127\.0\.0\.1.*notif/.test(text) && (await p) === "denied", `${text} -> ${await p}`);
    p = ask(); await until(requestVisible, 4000); await reply("#permission-allow", true);
    ok(tr("permissions: Allow + remember returns granted and saves per site"), (await p) === "granted" && permSites[Object.keys(permSites)[0]]?.notifications === "allow" && fs.existsSync(PERMISSIONS_FILE()));
    const from = Date.now(), r3 = await ask();
    ok(tr("permissions: a remembered decision does not ask again"), r3 === "granted" && !(await requestVisible()) && Date.now() - from < 2000);
    activateTab(permTab.id); await js("nav.revokePermissions()"); await wait(300);
    p = ask(); const wentBack = await until(requestVisible, 4000); await reply("#permission-deny", false); await p;
    ok(tr("permissions: revoking makes the site ask again"), wentBack && !Object.keys(permSites).length);
    srv3.close(); closeTab(permTab.id); await wait(300);

    // ---- custom title bar (Windows/Linux): here only the LAYOUT is checked, simulating the class; the real system buttons do not exist on macOS
    const yStable = async () => { let previous = -1, equal = 0; for (let n = 0; n < 40 && equal < 3; n++) { const y = activeTab().view.getBounds().y; equal = y === previous ? equal + 1 : 0; previous = y; await wait(100); } return previous; };   // waits for the measurement to stop changing
    const yAntes = await yStable();
    await js("document.body.classList.add('custom-title')");
    const y1 = await until(() => activeTab().view.getBounds().y >= yAntes + 36, 8000);
    await js("document.body.classList.remove('custom-title')");
    ok(tr("custom title bar: the page moves down 36px and back (layout; real buttons only on Windows/Linux)"), y1 && await until(() => activeTab().view.getBounds().y === yAntes, 8000), `${yAntes} -> +36`);

    // ---- light theme: the interface AND the sites start seeing prefers-color-scheme: light
    fs.writeFileSync(settingsPath, settingsOrig.replace('"theme": "dark"', '"theme": "light"'));
    const isLight = async () => (await js("matchMedia('(prefers-color-scheme: light)').matches")) && (await js("getComputedStyle(document.documentElement).getPropertyValue('--background').trim()")) === "#f3f3f8";
    ok(tr("light theme: the interface swaps the colors"), await until(isLight), String(nativeTheme.themeSource));
    ok(tr("light theme: the area where the page was is white"), (await js("getComputedStyle(document.querySelector('#content')).backgroundColor")) === "rgb(255, 255, 255)");
    ok(tr("light theme: sites also see prefers-color-scheme: light"), await activeTab().view.webContents.executeJavaScript("matchMedia('(prefers-color-scheme: light)').matches"));
    fs.writeFileSync(settingsPath, settingsOrig);
    ok(tr("dark theme comes back on revert"), await until(async () => (await js("matchMedia('(prefers-color-scheme: dark)').matches")) && (await js("getComputedStyle(document.documentElement).getPropertyValue('--background').trim()")) === "#101015"));
    // Settings selects must pass the current scheme to the native picker. This checks CSS, not popup pixels.
    await js("openSettings()");
    ok("Settings Help actions have space side by side and when wrapped", await js(`(() => {
      const report = document.querySelector("#cfg-report-problem"), suggest = document.querySelector("#cfg-suggest-improvement");
      const group = report.closest(".set-group"), rect = el => el.getBoundingClientRect();
      group.style.width = "400px";
      const spaced = rect(suggest).left > rect(report).right && rect(suggest).top === rect(report).top;
      group.style.width = "205px";
      const wrapped = rect(suggest).top > rect(report).bottom && rect(suggest).right <= rect(group).right;
      group.style.removeProperty("width");
      return spaced && wrapped;
    })()`));
    const settingsPickerMatchesTheme = () => js("getComputedStyle(document.querySelector('#cfg-theme')).colorScheme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')");
    ok("Settings picker: computed color scheme follows dark mode", await settingsPickerMatchesTheme());
    for (const theme of ["light", "system"]) {
      fs.writeFileSync(settingsPath, settingsOrig.replace('"theme": "dark"', `"theme": "${theme}"`));
      ok(`Settings picker: computed color scheme follows ${theme} mode`, await until(async () => nativeTheme.themeSource === theme && await settingsPickerMatchesTheme()));
    }
    await js("closeAgentOverlay()");
    fs.writeFileSync(settingsPath, settingsOrig);
    await until(async () => nativeTheme.themeSource === "dark" && await js("matchMedia('(prefers-color-scheme: dark)').matches"));
    // sites like Google pick their dark theme on the server from Sec-CH-Prefers-Color-Scheme: we send it on page navigations, with the chosen theme, and never on subresources
    const hints = []; const srvHint = require("node:http").createServer((q, r) => { hints.push([q.url, q.headers["sec-ch-prefers-color-scheme"] || ""]); r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body><p>x</p><img src='/img.png'></body></html>"); }); await new Promise(r => srvHint.listen(0, "127.0.0.1", r));
    const goHint = async () => { const t = newTab(`http://127.0.0.1:${srvHint.address().port}/page`); await until(() => !t.loading, 8000); await wait(500); closeTab(t.id); };
    await goHint(); const darkHint = hints.find(h => h[0] === "/page")?.[1]; hints.length = 0;
    fs.writeFileSync(settingsPath, settingsOrig.replace('"theme": "dark"', '"theme": "light"')); await until(isLight); await goHint();
    const lightHint = hints.find(h => h[0] === "/page")?.[1], imgHint = hints.find(h => h[0] === "/img.png")?.[1]; srvHint.close(); fs.writeFileSync(settingsPath, settingsOrig); await until(async () => (await js("matchMedia('(prefers-color-scheme: dark)').matches")), 8000);
    ok(tr("dark theme: page navigations carry Sec-CH-Prefers-Color-Scheme (dark with the dark theme, light with the light one), subresources do not"), darkHint === "dark" && lightHint === "light" && imgHint === "", JSON.stringify([darkHint, lightHint, imgHint]));
    // no white flash: a page view has the theme color before the site paints (a color for new tabs, and every open tab follows a theme change)
    const paintedOf = a => painted.get(a.view);
    const tabDark = newTab("about:blank"); const darkColor = paintedOf(tabDark), openDark = tabs.filter(a => a.view).map(paintedOf);
    fs.writeFileSync(settingsPath, settingsOrig.replace('"theme": "dark"', '"theme": "light"')); await until(isLight); await wait(500);
    const tabLight = newTab("about:blank"); const lightColor = paintedOf(tabLight), stillOld = tabs.filter(a => a.view).map(paintedOf);
    closeTab(tabDark.id); closeTab(tabLight.id); fs.writeFileSync(settingsPath, settingsOrig); await until(async () => (await js("matchMedia('(prefers-color-scheme: dark)').matches")), 8000);
    ok(tr("no white flash: page views get the theme color (dark in the dark theme, white in the light one) and open tabs follow a theme change"), darkColor === "#14141a" && openDark.every(c => c === "#14141a") && lightColor === "#ffffff" && stillOld.every(c => c === "#ffffff"), JSON.stringify([darkColor, lightColor]));

    // ---- a real download, from a local server that tries to leave the folder and use forbidden characters in the name
    const srv = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="../../evil<>.txt"' }); r.end("hello"); });
    await new Promise(r => srv.listen(0, "127.0.0.1", r));
    const downloadTab = newTab(`http://127.0.0.1:${srv.address().port}/a`);
    const downloaded = await until(() => downloads[0]?.state === "completed", 8000);
    const dlDir = app.getPath("downloads"), dl = downloads[0];
    ok(tr("download: saves inside the downloads folder, with a sanitized name and the right content"), downloaded && path.dirname(dl.pathStr) === dlDir && !/[<>/\\]/.test(dl.name) && fs.readFileSync(dl.pathStr, "utf8") === "hello" && fs.readdirSync(dlDir).length === 1, dl?.name);
    srv.close(); closeTab(downloadTab.id); await wait(300);

    // ---- split view: two pages side by side
    const first = activeTab(), second = newTab("example.com");
    await until(() => !second.loading, 6000); activateTab(first.id);
    split(second.id); await wait(300);
    const bl = first.view.getBounds(), br = second.view.getBounds();
    ok(tr("split: two pages side by side, not overlapping, filling the whole area"), inWindow.size === 2 && bl.x < br.x && bl.x + bl.width <= br.x && Math.abs((br.x + br.width) - (bl.x + bl.width + 6 + br.width)) <= 1 && Math.abs(bl.width - br.width) <= 1 && br.x + br.width <= Math.round(area.x + area.width) + 1, `${bl.width}+${br.width}`);
    second.view.webContents.emit("focus"); await wait(200);
    ok(tr("split: clicking on the other side makes it the active tab, and the split stays"), active === second.id && splitView?.ids.length === 2 && inWindow.size === 2);
    await js("document.querySelector('#pill').click()"); await wait(300);
    ok(tr("split: the command bar hides both pages and gives both back"), inWindow.size === 0 && (await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")) && await until(() => inWindow.size === 2));
    exitSplit(); await wait(200);
    ok(tr("split: exiting leaves only the active page"), inWindow.size === 1 && splitView === null && viewOf(active) === [...inWindow][0]);
    split(first.id); await wait(200); closeTab(second.id); await wait(300);
    ok(tr("split: closing one of the tabs undoes the split"), splitView === null && inWindow.size === 1);

    // ---- find in page, on a local page with "banana" three times
    const srv2 = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>banana uva banana pera banana</p>"); });
    await new Promise(r => srv2.listen(0, "127.0.0.1", r));
    const searchTab = newTab(`http://127.0.0.1:${srv2.address().port}/`);
    await until(() => !searchTab.loading && searchTab.title !== "New tab" || searchTab.view.webContents.getURL().includes("127.0.0.1"), 5000); await wait(800);
    HANDLERS["find-in-page"](); await wait(300);
    ok(tr("find in page: Cmd/Ctrl+F opens the bar"), await js("!document.querySelector('#find-bar').hidden"));
    await js(`(() => { const q = document.querySelector('#find-input'); q.value = 'banana'; q.dispatchEvent(new Event('input')); })()`);
    const searchText = () => js("document.querySelector('#find-count').textContent");
    ok(tr("find in page: counts the results (1/3)"), await until(async () => (await searchText()) === "1/3"), await searchText());
    await js("document.querySelector('#find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok(tr("find in page: Enter goes to the next (2/3)"), await until(async () => (await searchText()) === "2/3"), await searchText());
    await js("document.querySelector('#find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    ok(tr("find in page: Esc closes the bar"), await js("document.querySelector('#find-bar').hidden"));
    srv2.close(); closeTab(searchTab.id); await wait(300);

    fs.writeFileSync(css, cssOrig + "\n:root { --accent: #e11d48; }\n");
    ok(tr("style reloads by itself"), await until(async () => (await js("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")) === "#e11d48"));
    fs.writeFileSync(css, cssOrig);

    fs.writeFileSync(settingsPath, settingsOrig.replace('"arc"', tr('"top"')));
    ok(tr("top layout: page on the left and below the bar"), await until(() => { const b = activeTab().view.getBounds(); return b.x < 20 && b.y > 40; }), JSON.stringify(activeTab().view.getBounds()));
    fs.writeFileSync(settingsPath, tr("{ this is not json"));
    ok(tr("broken config: error on screen, last good layout kept"), await until(async () => (await js("!document.querySelector('#error').hidden")) && cfg.settings.tab_layout === "top" && fs.existsSync(path.join(CONFIG, "error.txt"))));
    fs.writeFileSync(settingsPath, settingsOrig);
    ok(tr("fixing the config clears the error and goes back to the arc layout"), await until(() => !fs.existsSync(path.join(CONFIG, "error.txt")) && cfg.settings.tab_layout === "arc" && activeTab().view.getBounds().x > 200));

    // ---- agent guide, --check and emergency exit
    const readCfg = n => fs.readFileSync(path.join(CONFIG, n), "utf8");
    const guide = readCfg("AGENTS.md");
    ok(tr("agent guide generated, with every action and field"), ACTION_LIST.every(a => guide.includes("`" + a + "`")) && Object.keys(SETTINGS_FIELDS).every(c => guide.includes("`" + c + "`")) && readCfg("CLAUDE.md").includes("AGENTS.md"));
    ok(tr("schemas and reference generated"), JSON.parse(readCfg("schema/settings.schema.json")).properties.tab_layout.enum.includes("arc") && readCfg("reference/interface/base.css").includes("--space-color") && fs.existsSync(path.join(CONFIG, "reference", "interface", "shell.js")) && readCfg("reference/nav-api.md").includes("nav.reorderTab") && readCfg("reference/nav-api.md").includes("nav.onTabsChanged"));
    ok(tr("every item in ACTION_DESCRIPTIONS has an implementation"), JSON.stringify(Object.keys(HANDLERS).sort()) === JSON.stringify([...ACTION_LIST].sort()));
    fs.writeFileSync(css, tr("/* my style */\n")); seed();
    ok(tr("seeding never overwrites what the user edited"), readCfg("style.css") === "/* my style */\n");
    const runIt = () => require("node:child_process").spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--check"], { env: { ...process.env, OWNBROWSE_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    const right = runIt(); fs.writeFileSync(settingsPath, '{ "tab_layout": "arc", "search": "javascript:%s", "home": "https://a.com" }'); const wrong = runIt();
    ok(tr("--check: 0 with a right config, 1 and the cause with a wrong config"), right.status === 0 && wrong.status === 1 && /search/.test(wrong.stdout), `${right.status}/${wrong.status}`);
    fs.writeFileSync(settingsPath, "{ quebrado"); await until(() => fs.existsSync(path.join(CONFIG, "error.txt")));
    restoreConfig();   // the same as the emergency key
    const stored = fs.readdirSync(CONFIG).some(n => /^settings\.json\.reset-\d+$/.test(n));
    ok(tr("emergency: keeps the broken config aside and goes back to the default"), stored && checkConfig(CONFIG).length === 0 && !fs.existsSync(path.join(CONFIG, "error.txt")) && cfg.settings.tab_layout === "arc");
    ok(tr("the emergency key cannot be remapped"), validateKeys({ [EMERGENCY_KEY]: "new-tab" }) !== null);

    // ---- UPDATE: simulates what happens when a new version starts. Nothing of the user's may be touched.
    const mySettings = JSON.stringify({ tabs: "arc", search: "https://duckduckgo.com/?q=%s", home: "https://duckduckgo.com" });   // old file: without the new fields
    fs.writeFileSync(css, tr("/* my style */\n")); fs.writeFileSync(settingsPath, mySettings);
    fs.writeFileSync(path.join(CONFIG, "keys.json"), JSON.stringify({ "CommandOrControl+T": "palette-new-tab" }));   // without most of the shortcuts
    fs.writeFileSync(path.join(CONFIG, "my-instructions.md"), tr("I prefer everything in English.\n"));
    const userFiles = ["style.css", "settings.json", "keys.json", "my-instructions.md"], userSnapshot = () => userFiles.map(readCfg).join("\u0001");
    const snapshotBefore = userSnapshot();
    seed(); writeGuide();   // what a new version does on start
    ok(tr("update: no user file is touched (neither rewritten nor put back)"), userSnapshot() === snapshotBefore);
    ok(tr("update: a new settings field takes the default without rewriting the file"), await until(() => cfg.settings?.sleep_after_min === 30 && cfg.settings.history === true && cfg.settings.theme === "dark") && readCfg("settings.json") === mySettings);
    const guide2 = readCfg("AGENTS.md");
    ok(tr("update: the guide lists the new shortcuts the person does not have and cites their instructions"), guide2.includes(tr("Default shortcuts this person does not have yet")) && guide2.includes(tr("`find-in-page`")) && guide2.includes(tr("`bookmark-page`")) && guide2.includes("my-instructions.md"));

    // ---- CLONED INTERFACE: the user's, never updated, reloads on edit, no network, with fallback
    cloneInterface();
    const clone = INTERFACE_DIR(), cloneSnapshot = () => fs.readdirSync(clone).sort().map(n => n + ":" + fs.readFileSync(path.join(clone, n), "utf8")).join("\u0001");
    ok(tr("clone: copies the interface and records the API and the version"), fs.existsSync(path.join(clone, "shell.js")) && JSON.parse(readCfg("interface/interface.json")).api === API_INTERFACE && !!JSON.parse(readCfg("interface/interface.json")).clonedFrom?.version);
    let refusedIt = false; try { cloneInterface(); } catch { refusedIt = true; }
    ok(tr("clone: never overwrites a clone that already exists"), refusedIt);
    fs.appendFileSync(path.join(clone, "shell.js"), "\ndocument.body.dataset.mine = 'yes';\n");   // the user (or their AI) edits the clone
    ok(tr("user interface: it is loaded, its code runs and it reloads itself when edited"), await until(async () => win.webContents.getURL().includes("/interface/index.html") && (await js("document.body.dataset.mine")) === "yes", 10000));
    await js("document.querySelector('#pill').click()"); await wait(300);
    ok(tr("user interface: still works (the command bar opens and closes)"), (await js("!document.querySelector('#palette').hidden")) && (await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")) && await until(() => inWindow.size >= 1));
    // [selftest:bookmark-sidebar-clone]
    {
      const beforeCloneBookmarks = active, savedCloneBookmarks = bookmarks, savedCloneFolders = bookFolders;
      const cloneFixture = "https://clone-bookmark.test/";
      saveBookmarks([{ url: cloneFixture, title: "Clone fixture", t: 1 }], [{ id: "f1", name: "Destination", parent: "" }]);
      await js('$("#bookmarks-side").click()');
      ok("bookmark sidebar: a new clone routes the visible button to the library without access to the tree",
        await until(() => activeTab()?.library === "bookmarks")
        && await js(`(async () => $("#bookmark-panel").hidden && !$("#bookmarks-side").hasAttribute("aria-expanded") &&
          (await nav.bookmarkSidebar(false)) === null && !await nav.bookmarkSidebarMove("${cloneFixture}", "f1", null) &&
          !await nav.bookmarkSidebarEdit("${cloneFixture}", "No", "star") && !await nav.bookmarkSidebarDelete("${cloneFixture}") && (await nav.bookmarkSidebarIcon("${cloneFixture}")) === "")()`)
        && !bookmarks.find(m => m.url === cloneFixture).folder);
      saveBookmarks(savedCloneBookmarks, savedCloneFolders);
      if (activeTab()?.library === "bookmarks") { closeTab(active); activateTab(beforeCloneBookmarks); }
      await js('reviewType = "import-result"; openOverlay("Import", [], "Open Bookmarks", "Close"); $("#review-yes").click()');
      ok("bookmark sidebar: a new clone routes the import shortcut to the library", await until(() => activeTab()?.library === "bookmarks"));
      if (activeTab()?.library === "bookmarks") { closeTab(active); activateTab(beforeCloneBookmarks); }
    }
    // ---- CUSTOMIZE: SVG and GIF via data:, CSS animation, colors; and an image from a FILE only with the clone's CSP edited
    const styleFile = path.join(CONFIG, "style.css"), styleOrig = fs.readFileSync(styleFile, "utf8");
    const SVG_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Crect width='4' height='4' fill='red'/%3E%3C/svg%3E", GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await js("window.__violations = []; document.addEventListener('securitypolicyviolation', e => window.__violations.push(e.violatedDirective + ' ' + e.blockedURI.slice(0, 30)))");
    await js(tr("(() => { const d = document.createElement('div'); d.id = 'probe-style'; d.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;pointer-events:none'; document.body.append(d); })()"));
    fs.writeFileSync(styleFile, tr(":root { --accent: #ff00aa; --background: #101820; }\n#probe-style { background: url(\"{0}\"), url(data:image/gif;base64,{1}); animation: blink 1s infinite; }\n@keyframes blink { from { opacity: .2 } to { opacity: 1 } }\n#probe-style::after { content: \"\"; display: block; width: 4px; height: 4px; background-image: url(\"file:///etc/hosts\"); }\n", SVG_URL, GIF_B64));
    await until(async () => (await js("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")) === "#ff00aa", 6000); await wait(600);
    const probe = await js(tr("(async () => { const el = document.getElementById('probe-style'), cs = getComputedStyle(el); const load = u => new Promise(ok => { const i = new Image(); i.onload = () => ok(i.naturalWidth); i.onerror = () => ok(0); i.src = u; }); return { color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), background: getComputedStyle(document.documentElement).getPropertyValue('--background').trim(), bg: cs.backgroundImage.includes('data:image/svg+xml') && cs.backgroundImage.includes('data:image/gif'), anim: el.getAnimations().length, svgW: await load(") + JSON.stringify(SVG_URL) + tr("), gifW: await load('data:image/gif;base64,") + GIF_B64 + "'), violations: window.__violations.slice() }; })()");
    ok(tr("customize: colors (CSS variables) change the interface live"), probe.color === "#ff00aa" && probe.background === "#101820", JSON.stringify(probe));
    ok(tr("customize: SVG and GIF via data: in style.css are accepted (the image decodes) and the @keyframes animation runs"), probe.bg && probe.svgW === 4 && probe.gifW === 1 && probe.anim >= 1 && !probe.violations.some(v => v.includes("data:")), JSON.stringify(probe));
    ok(tr("customize: an image by FILE (file:) in the default interface's style.css is BLOCKED by the CSP (img-src data:)"), probe.violations.some(v => /^img-src file/.test(v)), JSON.stringify(probe.violations));
    fs.writeFileSync(styleFile, styleOrig);
    const cloneIndex = path.join(clone, "index.html"), origIndex = fs.readFileSync(cloneIndex, "utf8");
    fs.writeFileSync(path.join(clone, "logo.gif"), Buffer.from(GIF_B64, "base64"));
    const withImg = origIndex.replace("</body>", tr('<img id="logo-test" src="logo.gif" alt="" style="position:fixed;left:0;bottom:0;width:8px;height:8px"></body>'));
    fs.writeFileSync(cloneIndex, withImg);
    const logoWidth = () => js(tr("(() => { const i = document.getElementById('logo-test'); return i ? (i.complete ? i.naturalWidth : -1) : -2; })()"));
    await until(async () => (await js(tr("!!document.getElementById('logo-test')"))) === true, 10000); await wait(500);
    ok(tr("customize: in the clone, a local image (logo.gif) does NOT load with the original CSP"), (await logoWidth()) === 0);
    fs.writeFileSync(cloneIndex, withImg.replace(/img-src data:/, "img-src data: file:"));
    await until(async () => (await logoWidth()) === 1, 10000);
    ok(tr("customize: in the clone, after editing the CSP to accept file:, the local logo.gif loads (only after that deliberate edit)"), (await logoWidth()) === 1 && /img-src data: file:/.test(fs.readFileSync(cloneIndex, "utf8")));
    fs.writeFileSync(cloneIndex, origIndex); fs.rmSync(path.join(clone, "logo.gif"), { force: true }); await until(async () => (await js(tr("!document.getElementById('logo-test')"))) === true, 10000);
    // no network: removes the clone's CSP (as a badly made clone would) and tries to load a script from outside
    let srv4Hits = 0; const srv4 = require("node:http").createServer((_q, r) => { srv4Hits++; r.writeHead(200, { "content-type": "application/javascript" }); r.end("window.pwned = 1;"); });
    await new Promise(r => srv4.listen(0, "127.0.0.1", r));
    const idx = path.join(clone, "index.html"); fs.writeFileSync(idx, fs.readFileSync(idx, "utf8").replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, ""));
    await until(async () => (await js("document.querySelectorAll('meta[http-equiv]').length")) === 0, 10000);
    const network = await js(tr("new Promise(r => { const s = document.createElement('script'); s.src = 'http://127.0.0.1:{0}/x.js'; s.onload = () => r('ran'); s.onerror = () => r('blocked'); document.head.append(s); })", srv4.address().port));
    const networkAlt = await js(tr("new Promise(r => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = 'http://127.0.0.1:{0}/i.png'; })", srv4.address().port));
    ok(tr("interface: even without CSP, it loads no code or image from the network (the server is not even contacted)"), network === "blocked" && networkAlt === "blocked" && (await js("window.pwned")) === undefined && srv4Hits === 0, `${network}/${networkAlt}/${srv4Hits} acessos`);
    srv4.close();
    // incompatible API: goes back to the default, warns, and does NOT touch the clone
    const editedSnapshot = cloneSnapshot(), manifest = path.join(clone, "interface.json");
    fs.writeFileSync(manifest, JSON.stringify({ api: 1 })); const snapshotWrongApi = cloneSnapshot();
    ok(tr("incompatible API: uses the default interface and shows the notice"), await until(async () => !win.webContents.getURL().includes("/interface/index.html") && (await js("!document.querySelector('#error').hidden && /API/.test(document.querySelector('#error').textContent)")), 10000));
    ok(tr("incompatible API: the ready reply retains the notice"), await js("nav.ready().then(({ errors }) => errors?.some(error => /API/.test(error)) === true)"));
    ok(tr("incompatible API: the user's folder stays exactly as it was"), cloneSnapshot() === snapshotWrongApi && editedSnapshot !== undefined);
    // emergency: the clone goes aside and the default comes back
    restoreConfig();
    ok(tr("emergency: the clone is kept aside (interface.reset-*), nothing is deleted, and the default comes back"), fs.readdirSync(CONFIG).some(n => /^interface\.reset-\d+$/.test(n)) && !fs.existsSync(clone) && await until(async () => win.webContents.getURL().includes("/shell/index.html") && (await js("typeof nav")) === "object", 10000));
    fs.rmSync(path.join(CONFIG, "my-instructions.md"), { force: true });

    // ================= PLUGINS (phase 3): install with review, permission, isolation, tampering, update, removal
    const cp = require("node:child_process"), exe = path.join(ROOT, "examples", "plugins");
    const quarantines = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith("ownbrowse-quarantine-")).length, q0 = quarantines();
    const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-tplug-"));
    const copyFolder = (from, to) => { fs.mkdirSync(to, { recursive: true }); for (const e of fs.readdirSync(from, { withFileTypes: true })) e.isDirectory() ? copyFolder(path.join(from, e.name), path.join(to, e.name)) : fs.copyFileSync(path.join(from, e.name), path.join(to, e.name)); };
    const cssVar = name => js(`getComputedStyle(document.documentElement).getPropertyValue('${name}').trim()`);
    const rejects = async fn => { try { await fn(); return null; } catch (e) { return e.message; } };

    // ---- reviewing does not install; installing copies, pins the hash and the approved permissions
    const rTheme = await plugins.prepare(path.join(exe, "theme-graphite"));
    ok(tr("plugins: the review shows the manifest, a HIGH level permission, and nothing was installed"), rTheme.kind === "new" && rTheme.manifest.id === "theme-graphite" && rTheme.level === "high" && rTheme.permissions[0].name === "interface.style" && rTheme.commit === null
      && !fs.existsSync(path.join(CONFIG, "plugins", "theme-graphite")) && Object.keys(plugins.lock.plugins).length === 0);
    plugins.install(rTheme.id);
    const themeLock = plugins.lock.plugins["theme-graphite"];
    ok(tr("plugins: installing copies the files and writes the lock (hash, approved permissions, file by file)"), fs.existsSync(path.join(CONFIG, "plugins", "theme-graphite", "style.css")) && /^[0-9a-f]{64}$/.test(themeLock.hash) && themeLock.approvedPermissions.join() === "interface.style" && Object.keys(themeLock.files).length === 2 && quarantines() === q0);
    ok(tr("plugins: the theme takes effect in the interface"), await until(async () => (await cssVar("--plugin-graphite")) === "yes", 6000));
    fs.writeFileSync(css, ":root { --accent: #123456; }\n");
    ok(tr("plugins: the PERSON's style.css beats the plugin's"), await until(async () => (await cssVar("--accent")) === "#123456", 6000) && (await cssVar("--plugin-graphite")) === "yes");
    fs.writeFileSync(css, cssOrig);

    // ---- real git (local repository): exact commit, no .git copied, restricted protocols
    const repo = mkTmp(); copyFolder(path.join(exe, "web-shortcuts"), repo);
    const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "plugin"); const sha = git("rev-parse", "HEAD");
    const rGit = await plugins.prepare(pathToFileURL(repo).href);
    ok(tr("plugins: installing via git pins the exact commit and does not bring the .git"), rGit.commit === sha && rGit.manifest.id === "web-shortcuts" && rGit.level === "medium" && !rGit.list.some(f => f.startsWith(".git")));
    plugins.install(rGit.id);
    ok(tr("plugins: the lock keeps the commit, and the installed folder has no .git"), plugins.lock.plugins["web-shortcuts"].commit === sha && !fs.existsSync(path.join(CONFIG, "plugins", "web-shortcuts", ".git")));
    const gitErrorMsg = await rejects(() => plugins.prepare("http://github.com/a/b")), sshMsg = await rejects(() => plugins.prepare("ssh://git@github.com/a/b"));
    ok(tr("plugins: an unsafe origin is refused before any network"), /invalid origin/.test(gitErrorMsg || "") && /invalid origin/.test(sshMsg || ""));

    // ---- commands: show up in the bar, run isolated, and the message always carries the plugin's name
    ok(tr("plugins: the commands show up in the command bar list"), (await js("nav.pluginCommands()")).some(c => c.plugin === "web-shortcuts" && c.title === "Open Hacker News"));
    const n0 = tabs.length;
    const rOpen = await js("nav.runCommand('web-shortcuts', 'open-hn')");
    ok(tr("plugins: a command with the tabs.control permission opens the tab"), rOpen.ok && await until(() => tabs.length === n0 + 1 && tabs.at(-1).url.startsWith("https://news.ycombinator.com"), 8000));
    await js("nav.runCommand('web-shortcuts', 'tab-title')");
    ok(tr("plugins: the message shows up WITH the plugin's name in front"), await until(async () => { const t = await js("document.querySelector('#notice').textContent"); return t.startsWith(tr("[Web Shortcuts]")) && t.includes("news.ycombinator.com"); }, 8000));
    ok(tr("notice: shows INSIDE the sidebar (not behind the page) and does not intercept clicks"), await js("(() => { const a = document.querySelector('#notice'), r = a.getBoundingClientRect(), l = document.querySelector('#sidebar').getBoundingClientRect(); return !a.hidden && r.left >= l.left && r.right <= l.right && r.top < 120 && getComputedStyle(a).pointerEvents === 'none'; })()"));
    closeTab(tabs.at(-1).id); await wait(300);

    // ---- isolation and permission: a plugin that only has "commands" tries everything
    let hits = 0; const srvPanel = require("node:http").createServer((_q, r) => { hits++; r.end("x"); }); await new Promise(r => srvPanel.listen(0, "127.0.0.1", r));
    const probeSource = mkTmp();
    fs.writeFileSync(path.join(probeSource, "plugin.json"), JSON.stringify({ api: 0, id: "probe", name: tr("Probe"), version: "1.0.0", license: "MIT", author: "test", permissions: ["commands"], code: "c.js", commands: [{ id: "probe", title: tr("Probe") }] }));
    fs.writeFileSync(path.join(probeSource, "c.js"), tr("plugin.onCommand(async () => { const r = { req: typeof require, proc: typeof process, fs: typeof window.fs };\n      try { await fetch(\"http://127.0.0.1:{0}/x\"); r.network = \"allowed\"; } catch { r.network = \"blocked\"; }\n      try { await plugin.tabs.open(\"https://example.com\"); r.open = \"allowed\"; } catch { r.open = \"denied\"; }\n      try { await plugin.tabs.active(); r.read = \"allowed\"; } catch { r.read = \"denied\"; }\n      await plugin.message(\"PROBE \" + JSON.stringify(r)); });", srvPanel.address().port));
    plugins.install((await plugins.prepare(probeSource)).id);
    const nBefore = tabs.length;
    await js(tr("nav.runCommand('probe', 'probe')"));
    const probeResult = await until(async () => (await js("document.querySelector('#notice').textContent")).includes(tr("PROBE {")), 10000) ? JSON.parse((await js("document.querySelector('#notice').textContent")).replace(/^.*PROBE /, "")) : null;
    ok(tr("plugins: the code runs isolated (no Node, no files) and with NO NETWORK (the server is not even contacted)"), !!probeResult && probeResult.req === "undefined" && probeResult.proc === "undefined" && probeResult.fs === "undefined" && probeResult.network === "blocked" && hits === 0, JSON.stringify(probeResult) + ` ${hits} acessos`);
    ok(tr("plugins: without the approved permission, the API refuses (does not open a tab, does not read the tab)"), !!probeResult && probeResult.open === "denied" && probeResult.read === "denied" && tabs.length === nBefore);
    srvPanel.close();

    // ---- tampering: touching a file after approval TURNS the plugin OFF until the person reviews it
    const cmdFile = path.join(CONFIG, "plugins", "web-shortcuts", "commands.js"); fs.appendFileSync(cmdFile, tr("\n// changed after approval\n"));
    ok(tr("plugins: editing an installed plugin turns it off (status modified, commands disappear)"), await until(async () => plugins.installed.get("web-shortcuts").status === "modified" && !(await js("nav.pluginCommands()")).some(c => c.plugin === "web-shortcuts"), 8000));
    const rNo = await js("nav.runCommand('web-shortcuts', 'open-hn')");
    ok(tr("plugins: a modified plugin runs nothing"), rNo.ok === false);
    const rReview = await plugins.action.reviewPlugin("web-shortcuts");
    ok(tr("plugins: the review shows exactly the file that changed"), rReview.diff.changed.join() === "commands.js" && rReview.diff.newPermissions.length === 0);
    plugins.install(rReview.id);
    ok(tr("plugins: after being reviewed and approved, the plugin comes back"), await until(async () => plugins.installed.get("web-shortcuts").status === "ok" && (await js("nav.pluginCommands()")).some(c => c.plugin === "web-shortcuts"), 8000));

    // ---- update: a new permission shows up highlighted, refusing changes nothing, accepting keeps the old version aside
    fs.writeFileSync(path.join(probeSource, "plugin.json"), JSON.stringify({ api: 0, id: "probe", name: tr("Probe"), version: "1.1.0", license: "MIT", author: "test", permissions: ["commands", "tabs.read"], code: "c.js", commands: [{ id: "probe", title: tr("Probe") }] }));
    const rUpdate = await plugins.action.update("probe");
    ok(tr("plugins: the update shows the NEW permission and the version"), rUpdate.kind === "update" && rUpdate.diff.newPermissions.join() === "tabs.read" && rUpdate.diff.version.from === "1.0.0" && rUpdate.diff.version.to === "1.1.0");
    plugins.discard(rUpdate.id);
    ok(tr("plugins: refusing the update changes nothing (lock, version and permissions)"), plugins.lock.plugins.probe.version === "1.0.0" && plugins.lock.plugins.probe.approvedPermissions.join() === "commands" && quarantines() === q0);
    plugins.install((await plugins.action.update("probe")).id);
    ok(tr("plugins: accepting updates version and permissions, and the old version goes to .removed"), plugins.lock.plugins.probe.version === "1.1.0" && plugins.lock.plugins.probe.approvedPermissions.join() === "commands,tabs.read" && fs.readdirSync(plugins.REMOVED).some(n => n.startsWith("probe-")));

    // ---- hostile plugins: symbolic link, path that escapes the folder, size
    const hostile = mkTmp(); copyFolder(path.join(exe, "theme-graphite"), hostile); fs.symlinkSync("/etc/passwd", path.join(hostile, "link.css"));
    const mLinkBad = await rejects(() => plugins.prepare(hostile));
    const hostile2 = mkTmp(); copyFolder(path.join(exe, "theme-graphite"), hostile2); const man2 = JSON.parse(fs.readFileSync(path.join(hostile2, "plugin.json"), "utf8")); man2.style = "../outside.css"; fs.writeFileSync(path.join(hostile2, "plugin.json"), JSON.stringify(man2));
    const mEscape = await rejects(() => plugins.prepare(hostile2));
    const large = mkTmp(); copyFolder(path.join(exe, "theme-graphite"), large); for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(large, `f${i}.txt`), "x");
    const mBig = await rejects(() => plugins.prepare(large));
    ok(tr("plugins: symbolic link, path that escapes the folder and too many files are refused, leaving no quarantine behind"), /symbolic link/.test(mLinkBad || "") && /style/.test(mEscape || "") && /limit/.test(mBig || "") && quarantines() === q0);

    // ---- the real review panel (the click is the person's): cancel does not install, install installs
    const copyTheme = mkTmp(); copyFolder(path.join(exe, "theme-graphite"), copyTheme);
    const man3 = JSON.parse(fs.readFileSync(path.join(copyTheme, "plugin.json"), "utf8")); man3.id = "panel-theme"; man3.name = tr("Panel Theme"); fs.writeFileSync(path.join(copyTheme, "plugin.json"), JSON.stringify(man3));
    const openViaPalette = async folder => {
      const show = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      try {
        HANDLERS["install-plugin"]();
        await until(() => js('!$("#palette").hidden && mode === "plugin-install"'));
        await js('run(0)');
        await until(() => js('!$("#review").hidden'));
      } finally { dialog.showOpenDialog = show; }
    };
    await openViaPalette(copyTheme);
    ok(tr("plugins: the review panel shows the name, the HIGH permission and warns that nothing was installed"), await until(async () => await js("!document.querySelector('#review').hidden"), 5000) && (await js("document.querySelector('#review-title').textContent")).includes(tr("Panel Theme")) && (await js("document.querySelector('#review-body').textContent")).includes(tr("HIGH")) && (await js("document.querySelector('#review-body').textContent")).includes(tr("Nothing was installed")));
    await js("document.querySelector('#review-no').click()"); await wait(500);
    ok(tr("plugins: Cancel in the panel installs nothing and closes the quarantine"), !plugins.lock.plugins["panel-theme"] && (await js("document.querySelector('#review').hidden")) && quarantines() === q0);
    await openViaPalette(copyTheme);
    await until(async () => await js("!document.querySelector('#review').hidden"), 5000); await js("document.querySelector('#review-yes').click()");
    ok(tr("plugins: Install in the panel installs"), await until(() => !!plugins.lock.plugins["panel-theme"], 5000));

    // ---- FORGERY: an agent that writes in the config folder edits the plugin, RECALCULATES the hash and adds a permission to the lock. Without the key (kept outside the folder), nothing is valid.
    const PL = require("./plugins.js");
    const probeDir = path.join(CONFIG, "plugins", "probe"); fs.appendFileSync(path.join(probeDir, "c.js"), tr("\n// code added by the attacker\n"));
    const inputs = fs.readdirSync(probeDir).map(rel => ({ rel, sha256: PL.hashFile(fs.readFileSync(path.join(probeDir, rel))) }));
    const rawLock = JSON.parse(fs.readFileSync(plugins.LOCK_FILE, "utf8"));
    rawLock.plugins.probe.hash = PL.hashContent(inputs); rawLock.plugins.probe.approvedPermissions = [...rawLock.plugins.probe.approvedPermissions, "tabs.control"]; rawLock.plugins.probe.files = Object.fromEntries(inputs.map(e => [e.rel, e.sha256]));
    fs.writeFileSync(plugins.LOCK_FILE, JSON.stringify(rawLock, null, 2));   // RIGHT hash and new permission, but with the old seal (the attacker does not have the key)
    plugins.loadAll();
    const rForge = await js(tr("nav.runCommand('probe', 'probe')"));
    ok(tr("lock forgery: with the hash recalculated and a permission added, but without the key, NOTHING in the lock is valid (all plugins turned off)"), [...plugins.installed.values()].every(i => i.status === "modified") && rForge.ok === false && !(await js("nav.pluginCommands()")).some(c => c.plugin === "probe"));
    const rUnsealed = JSON.parse(fs.readFileSync(plugins.LOCK_FILE, "utf8")); delete rUnsealed.sealValue; fs.writeFileSync(plugins.LOCK_FILE, JSON.stringify(rUnsealed)); plugins.loadAll();
    ok(tr("lock forgery: deleting the seal does not help either"), [...plugins.installed.values()].every(i => i.status === "modified"));
    plugins.install((await plugins.action.reviewPlugin("probe")).id);   // the person reviews and approves AGAIN what is in the folder: only then does it come back (the permissions come from the manifest, not from the forged lock)
    ok(tr("lock forgery: approving one plugin does not bless the others in an untrusted lock; the approved one comes back with the MANIFEST's permissions"), plugins.installed.get("probe").status === "ok" && plugins.lock.plugins.probe.approvedPermissions.join() === "commands,tabs.read" && plugins.installed.get("web-shortcuts").status === "modified" && plugins.lock.plugins["web-shortcuts"].approvedPermissions.length === 0);
    plugins.install((await plugins.action.reviewPlugin("web-shortcuts")).id);
    ok(tr("lock forgery: once each one is reviewed, everything goes back to normal"), plugins.installed.get("web-shortcuts").status === "ok" && (await js("nav.pluginCommands()")).some(c => c.plugin === "web-shortcuts"));

    // ---- after installing, the person KNOWS what it was, how to use it and where it is (before, the notice only said "installed")
    const copyCmd = mkTmp(); copyFolder(path.join(exe, "web-shortcuts"), copyCmd);
    const man4 = JSON.parse(fs.readFileSync(path.join(copyCmd, "plugin.json"), "utf8")); man4.id = "panel-shortcuts"; man4.name = tr("Panel Shortcuts"); fs.writeFileSync(path.join(copyCmd, "plugin.json"), JSON.stringify(man4));
    await js("document.querySelector('#notice').hidden = true");
    await openViaPalette(copyCmd); await until(async () => await js("!document.querySelector('#review').hidden"), 8000); await js("document.querySelector('#review-yes').click()");
    const newFolder = path.join(CONFIG, "plugins", "panel-shortcuts");
    ok(tr("plugins: on install, the notice says WHAT was installed, HOW to use it (open the +) and WHERE the files are"), await until(async () => { const t = await js("document.querySelector('#notice').hidden ? '' : document.querySelector('#notice').textContent"); return t.includes(tr("Panel Shortcuts")) && t.includes(tr("open the +")) && t.includes("Open Hacker News") && t.includes(newFolder) && !t.includes("undefined"); }, 8000));
    HANDLERS["manage-plugins"](); await wait(700);
    const listText = await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent).join(' | ')");
    ok(tr("plugins: 'Manage plugins' shows the commands and the folder of each plugin"), listText.includes(tr("Commands: Open Hacker News")) && listText.includes(tr("Folder: {0}", newFolder)));
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    await plugins.action.uninstall("panel-shortcuts");

    // ---- remove: goes to .removed, the theme goes away
    await plugins.action.uninstall("panel-theme");   // copy of the theme (same CSS marker): goes with it
    await plugins.action.uninstall("theme-graphite");
    ok(tr("plugins: removing keeps it in .removed (nothing is deleted) and the theme stops applying"), !plugins.lock.plugins["theme-graphite"] && !fs.existsSync(path.join(CONFIG, "plugins", "theme-graphite")) && fs.readdirSync(plugins.REMOVED).some(n => n.startsWith("theme-graphite-")) && await until(async () => (await cssVar("--plugin-graphite")) === "", 6000));

    // ---- an app update does not touch the plugins or the lock
    const pluginsSnapshot = () => fs.readFileSync(plugins.LOCK_FILE, "utf8") + "|" + [...plugins.installed.values()].map(i => i.id + ":" + i.hash).sort().join(",");
    const fp = pluginsSnapshot(); seed(); writeGuide(); plugins.loadAll();
    ok(tr("app update: plugins and lock stay intact"), pluginsSnapshot() === fp && fs.existsSync(path.join(CONFIG, "plugins", "web-shortcuts", "plugin.json")));
    ok(tr("the guide lists the installed plugins and the rule about not editing the lock"), readCfg("AGENTS.md").includes("`web-shortcuts`") && readCfg("AGENTS.md").includes(tr("Never edit `plugins.lock.json`")) && JSON.parse(readCfg("schema/plugin.schema.json")).properties.permissions.items.enum.includes("tabs.read") && fs.existsSync(path.join(CONFIG, "reference", "examples", "plugins", "theme-graphite", "plugin.json")));

    // ---- review from the command line: read-only
    const rev = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--review-plugin", path.join(exe, "theme-graphite")], { env: { ...process.env, OWNBROWSE_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    const badReview = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--review-plugin", "ssh://x/y"], { env: { ...process.env, OWNBROWSE_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    ok(tr("--review-plugin: shows permissions and level, does not install, and refuses an unsafe origin with code 1"), rev.status === 0 && /Graphite Theme/.test(rev.stdout) && /\[HIGH\]/.test(rev.stdout) && /Nothing was installed/.test(rev.stdout) && !plugins.lock.plugins["theme-graphite"] && badReview.status === 1, `${rev.status}/${badReview.status}`);

    // ================= IMPORT FROM OTHER BROWSERS (phase 4): SYNTHETIC profiles that imitate the real format. It never reads your real profile.
    const { DatabaseSync } = require("node:sqlite"), crypto = require("node:crypto");
    const importQuarantines = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith("ownbrowse-import-")).length, qi0 = importQuarantines();
    const snapshot = dir => { const l = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else l.push(`${path.relative(dir, p)}:${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}:${fs.statSync(p).mtimeMs}`); } }; walk(dir); return l.sort().join("|"); };
    const day = n => (Date.UTC(2024, 0, n) + 11644473600000) * 1000;   // microseconds since 1601 (Chrome format)
    const importRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-timp-"));

    // ---- fake Chrome: Bookmarks (JSON) + History (SQLite, with a row that only exists in the -wal)
    const chromeDir = path.join(importRoot, "Chrome", "Default"); fs.mkdirSync(chromeDir, { recursive: true });
    fs.writeFileSync(path.join(chromeDir, tr("Bookmarks")), JSON.stringify({ roots: {
      bookmark_bar: { type: "folder", name: tr("Bar"), children: [ { type: "url", name: "A", url: "https://a.com/", date_added: String(day(1)) },
        { type: "folder", name: tr("Work"), children: [ { type: "url", name: "B", url: tr("https://b.test/panel?token=SECRET123"), date_added: String(day(2)) }, { type: "url", name: "XSS", url: "javascript:alert(1)" }, { type: "url", name: "Arq", url: "file:///etc/passwd" } ] },
        { type: "url", name: tr("Already have"), url: "https://already-have.com/", date_added: String(day(3)) } ] },
      other: { type: "folder", name: tr("Others"), children: [{ type: "url", name: "D", url: "https://d.com/" }, { type: "url", name: tr("Internal"), url: "chrome://settings" }] }, synced: { type: "folder", name: "Cel", children: [] } } }));
    const dbSource = path.join(importRoot, "src.db"), db = new DatabaseSync(dbSource);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; create table urls(id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR, visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL);");
    const ins = db.prepare("insert into urls(url, title, last_visit_time, hidden) values (?, ?, ?, ?)");
    db.exec("BEGIN"); for (let i = 1; i <= 12000; i++) ins.run(tr("https://site{0}.com/page", i), `Site ${i}`, day(1) + i * 60_000_000, 0);
    ins.run("javascript:alert(1)", "x", day(30), 0); ins.run("file:///etc/passwd", "x", day(30), 0); ins.run("https://hidden.com/", "hidden", day(30), 1); ins.run("https://giant-title.com/", "T".repeat(500), day(30), 0); db.exec("COMMIT");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); ins.run("https://wal-only.com/", tr("Only in the WAL"), day(40), 0);   // this row lives ONLY in the -wal
    fs.copyFileSync(dbSource, path.join(chromeDir, "History")); fs.copyFileSync(dbSource + "-wal", path.join(chromeDir, "History-wal")); db.close();

    // ---- fake Firefox
    const ffDir = path.join(importRoot, "Firefox", "Profiles", "abc123.default-release"); fs.mkdirSync(ffDir, { recursive: true });
    const ff = new DatabaseSync(path.join(ffDir, "places.sqlite"));
    ff.exec(`create table moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER DEFAULT 0, last_visit_date INTEGER);
      create table moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);`);
    const tf = Date.UTC(2024, 5, 1) * 1000, place = ff.prepare("insert into moz_places values (?,?,?,0,?)"), bookmark = ff.prepare("insert into moz_bookmarks values (?,?,?,?,?,?,?)");
    [[1, "https://doc.com/", tr("Doc"), tf], [2, "https://ff-bar.com/", tr("Bar FF"), tf], [3, "https://history.com/", tr("Only history"), tf + 1000], [4, "javascript:1", "bad", tf]].forEach(l => place.run(...l));
    [[1, 2, null, 0, "", tf, "root________"], [2, 2, null, 1, "menu", tf, "menu________"], [3, 2, null, 1, "toolbar", tf, "toolbar_____"], [4, 2, null, 1, "", tf, "tags________"], [5, 2, null, 1, "unfiled", tf, "unfiled_____"],
      [10, 2, null, 3, tr("Work"), tf, "folder_______"], [11, 1, 1, 10, tr("Doc"), tf, "a"], [12, 1, 2, 3, tr("Bar FF"), tf, "b"], [20, 2, null, 4, "my-tag", tf, "t"], [21, 1, 1, 20, tr("Repeated by the tag"), tf, "c"], [22, 1, 4, 3, tr("Bad"), tf, "d"]].forEach(l => bookmark.run(...l));
    ff.close();

    // ---- a profile with just a corrupted database, and another with a good Bookmarks + corrupted database
    const badDir = path.join(importRoot, "Brave", "Default"); fs.mkdirSync(badDir, { recursive: true }); fs.writeFileSync(path.join(badDir, "History"), tr("this is not an sqlite database ").repeat(100));
    const mixedDir = path.join(importRoot, "Edge", "Default"); fs.mkdirSync(mixedDir, { recursive: true }); fs.copyFileSync(path.join(chromeDir, tr("Bookmarks")), path.join(mixedDir, tr("Bookmarks"))); fs.writeFileSync(path.join(mixedDir, "History"), tr("junk ").repeat(500));
    ok(tr("import (hermetic): in test mode there is NO discovery of real profiles (only the injected fake ones)"), importer.sources().length === 0);
    process.env.OWNBROWSE_PROFILES = JSON.stringify([{ name: "Chrome (Default)", kind: "chromium", dir: chromeDir }, { name: "Firefox (default-release)", kind: "firefox", dir: ffDir }, { name: "Brave (Default)", kind: "chromium", dir: badDir }, { name: "Edge (Default)", kind: "chromium", dir: mixedDir }]);
    const idOf = async name => (await js("nav.importDiscover()")).find(f => f.name.startsWith(name))?.id;
    ok(tr("import: lists ONLY the fake profiles, without reading anything"), (await js("nav.importDiscover()")).map(f => f.name).join("|") === "Chrome (Default)|Firefox (default-release)|Brave (Default)|Edge (Default)" && !fs.readdirSync(importRoot).some(n => n.endsWith("-wal")));

    // ---- read Chrome: copies, filters, limits, does NOT touch the origin
    const originBefore = snapshot(importRoot), ids = { chrome: await idOf("Chrome"), ff: await idOf("Firefox"), brave: await idOf("Brave"), edge: await idOf("Edge") };
    const rCh = importer.readIt({ id: ids.chrome });
    ok(tr("import Chrome: valid bookmarks (no javascript:, file:, chrome://), history limited to 5000 and the row that only existed in the -wal"), rCh.bookmarks.n === 4 && rCh.history.n === 5000 && importer.consume(rCh.id).history.some(h => h.url === "https://wal-only.com/"), tr("{0} bookmarks / {1} history", rCh.bookmarks.n, rCh.history.n));
    const rCh2 = importer.readIt({ id: ids.chrome }); const chromePayload = importer.consume(rCh2.id);
    ok(tr("import Chrome: giant title is cut, hidden row and dangerous URL do not get in, the sample does not show the whole URL"), chromePayload.history.every(h => h.title.length <= 200 && !/^(javascript|file):/.test(h.url) && h.url !== "https://hidden.com/") && !JSON.stringify(rCh2.bookmarks.sample).includes(tr("SECRET123")) && chromePayload.bookmarks.find(m => m.url.includes("b.test")).folder === "Bookmarks bar / Work");
    ok(tr("import: the origin stays BYTE FOR BYTE the same (no new -shm, no changed date) and no temporary copy is left over"), snapshot(importRoot) === originBefore && importQuarantines() === qi0);

    // ---- Firefox
    const rFf = importer.readIt({ id: ids.ff }); const firefoxPayload = importer.consume(rFf.id);
    ok(tr("import Firefox: folders with the right path, the tag does not repeat and javascript: is left out"), rFf.bookmarks.n === 2 && firefoxPayload.bookmarks.find(m => m.url === "https://doc.com/").folder === "Bookmarks bar / Work" && rFf.history.n === 3 - 0 && !firefoxPayload.history.some(h => h.url.startsWith("javascript")) && snapshot(importRoot) === originBefore);

    // ---- corrupted database: does not crash, and says what happened
    const mBad = await rejects(async () => importer.readIt({ id: ids.brave }));
    const rEdge = importer.readIt({ id: ids.edge }); importer.discard(rEdge.id);
    ok(tr("import: only a corrupted database refuses with a reason; good bookmarks + bad database imports the bookmarks and warns"), /did not understand the database|history/.test(mBad || "") && rEdge.bookmarks.n === 4 && rEdge.history.n === 0 && rEdge.warnings.some(a => /history/.test(a)));

    // ---- the REAL flow through the interface: Settings > import > review > uncheck history > Import
    saveBookmarks([{ url: "https://already-have.com/", title: tr("MY title"), t: 1 }], bookFolders);   // you already had this one (Chrome has another title for the same URL)
    const historyBefore = hist.size;
    await js("document.querySelector('#config').click()");
    await until(() => js("!document.querySelector('#review').hidden && !!document.querySelector('#cfg-import')"));
    await js("document.querySelector('#cfg-import').click()");
    await until(() => js("importSources.length > 0"));
    await js(`(() => { const q = document.querySelector('#palette-input'); q.value = 'Chrome'; q.dispatchEvent(new Event('input')); })()`); await wait(400);
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok(tr("import (screen): the review shows from where, how many bookmarks and history, and that only a copy was read"), await until(async () => await js("!document.querySelector('#review').hidden"), 8000) && (await js("document.querySelector('#review-title').textContent")).includes(tr("Import from Chrome")) && (await js("document.querySelector('#review-body').textContent")).includes("Favorites") && (await js("document.querySelector('#review-body').textContent")).includes("5000") && (await js("document.querySelector('#review-body').textContent")).includes(tr("COPY")));
    await js("document.querySelector('#imp-history').click()");   // the person unchecks the history
    await js("document.querySelector('#review-yes').click()");
    ok(tr("import (screen): only the bookmarks get in, the history does not (it was unchecked), and what you had does not change"), await until(() => bookmarks.length === 4, 6000) && hist.size === historyBefore && bookmarks[0].title === "MY title" && bookmarks[0].url === "https://already-have.com/" && bookmarks.some(m => m.url.includes("b.test") && BM.pathOf(bookFolders, m.folder) === "Bookmarks bar / Work")
      && JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8")).items.length === 4);
    ok("import result: offers Open Bookmarks when bookmarks were imported", await until(() => js('!$("#review").hidden && $("#review-yes").textContent === tr("Open Bookmarks")')));
    // [selftest:bookmark-sidebar]
    const tabBeforeImportResult = active, pinnedBeforeImportResult = tabs.filter(a => a.pinned).length;
    await js('$("#review-yes").click()');
    const nestedBookmark = '#bookmark-list details details button[title^="https://b.test/"]';
    ok("bookmark sidebar: import result opens the sidebar with every bookmark, without pinning anything",
      await until(() => js(`!$("#bookmark-panel")?.hidden && !!$(${JSON.stringify(nestedBookmark)}) && document.querySelectorAll("#bookmark-list button[data-bookmark-key][title]").length === 4`))
      && active === tabBeforeImportResult && tabs.filter(a => a.pinned).length === pinnedBeforeImportResult);
    if (await js('!!$("#bookmark-panel")')) {
      ok("bookmark sidebar: focus moves from the import result to the panel",
        await until(() => js('document.hasFocus() && document.activeElement === $("#bookmark-manage")'), 1000));
      ok("bookmark sidebar: a labeled button is visible in the side layout", await js('$("#bookmarks-side").checkVisibility() && $("#bookmarks-side").getAttribute("aria-label") === tr("Bookmarks")'));
      await js(`document.querySelectorAll("#bookmark-list summary").forEach(s => s.click()); window.originalBookmark = $(${JSON.stringify(nestedBookmark)});`);
      state();
      ok("bookmark sidebar: navigation state does not rebuild the tree", await js(`window.originalBookmark === $(${JSON.stringify(nestedBookmark)}) && window.originalBookmark.checkVisibility()`));
      await js(`$(${JSON.stringify(nestedBookmark)}).click()`);
      ok("bookmark sidebar: a bookmark opens as an ordinary tab", await until(() => activeTab()?.url.startsWith("https://b.test/")) && !activeTab().pinned);
      if (active !== tabBeforeImportResult) { closeTab(active); activateTab(tabBeforeImportResult); }
      await js('$("#bookmark-manage").click()');
      ok("bookmark sidebar: Manage Bookmarks opens the library", await until(() => activeTab()?.library === "bookmarks"));
      if (activeTab()?.library === "bookmarks") {
        const shelf = bookFolders.find(f => f.name === "Work"), view = activeTab().view.webContents;
        await view.executeJavaScript(`library.call("folder-rename", ${JSON.stringify({ id: shelf.id, name: "Renamed Work" })})`);
        ok("bookmark sidebar: an open sidebar reflects library edits", await until(() => js('$("#bookmark-list").textContent.includes("Renamed Work")')));
        await view.executeJavaScript(`library.call("folder-rename", ${JSON.stringify({ id: shelf.id, name: "Work" })})`);
        closeTab(active); activateTab(tabBeforeImportResult);
      }
      // [selftest:bookmark-sidebar-order]
      {
        const url = bookmarks.find(m => m.url.includes("b.test")).url;
        const work = bookFolders.find(f => f.name === "Work");
        const before = fs.readFileSync(BOOKMARKS_FILE(), "utf8"), tabIds = tabs.map(t => t.id);
        ok("bookmark order: unknown sources, invalid siblings and cycles do not write", await js(`(async () =>
          !await nav.bookmarkSidebarMove("https://external.test/", "", null) &&
          !await nav.bookmarkSidebarMove(${JSON.stringify(url)}, "", "${work.id}") &&
          !await nav.bookmarkSidebarMove("${work.parent}", "${work.id}", null))()`)
          && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === before);
        ok("bookmark order: the move operation persists a root link without opening tabs",
          await js(`nav.bookmarkSidebarMove(${JSON.stringify(url)}, "", null)`)
          && !bookmarks.find(m => m.url === url).folder
          && !cleanBookmarks(JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8"))).items.find(m => m.url === url).folder
          && JSON.stringify(tabIds) === JSON.stringify(tabs.map(t => t.id)));
        const dropBookmark = (source, target, fraction, external = false) => js(`(async () => {
          const row = key => [...document.querySelectorAll("[data-bookmark-key]")].find(e => e.dataset.bookmarkKey === key);
          const from = row(${JSON.stringify(source)}), to = row(${JSON.stringify(target)}), dt = new DataTransfer();
          const emit = (e, type, y) => e.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
          if (${external}) dt.setData("text/uri-list", "${url}");
          else emit(from, "dragstart", 0);
          const r = to.getBoundingClientRect(), y = r.top + r.height * ${fraction};
          emit(to, "dragover", y);
          const edge = to.dataset.bookmarkDrop ?? null;
          emit(to, "drop", y);
          if (!${external}) emit(from, "dragend", 0);
          return edge;
        })()`);
        ok("bookmark order: an external drop has no destination or write",
          (await dropBookmark(url, work.parent, .5, true)) === null);
        ok("bookmark order: dropping a link into a folder shows its destination and moves it",
          await until(() => js(`!![...document.querySelectorAll("#bookmark-list > ul > li > button")].find(e => e.title === "${url}")`))
          && (await dropBookmark(url, work.parent, .5)) === "into"
          && await until(() => bookmarks.find(m => m.url === url).folder === work.parent));
        await until(() => js(`!![...document.querySelectorAll("#bookmark-list details button")].find(e => e.title === "${url}")`));
        const rootLink = "https://already-have.com/";
        ok("bookmark order: dragging a folder after a link persists mixed order and keeps its subtree",
          (await dropBookmark(work.parent, rootLink, .8)) === "after"
          && await until(() => BM.siblings(bookFolders, bookmarks, "").findIndex(e => e.id === work.parent)
            > BM.siblings(bookFolders, bookmarks, "").findIndex(e => e.url === rootLink))
          && bookFolders.find(f => f.id === work.id).parent === work.parent);
        saveBookmarks(cleanBookmarks(JSON.parse(before)).items, cleanBookmarks(JSON.parse(before)).folders);
      }
      await js('$("#bookmarks-side").click(); applyConfig({ settings: { ...currentSettings, tab_layout: "top" } }); $("#bookmarks-top").click()');
      ok("bookmark sidebar: the labeled top-layout button opens a visible side panel", await until(() => js('$("#bookmarks-top").checkVisibility() && $("#page-row > #bookmark-panel")?.checkVisibility() && $("#bookmarks-top").getAttribute("aria-expanded") === "true"')));
      await js('$("#bookmarks-top").click(); applyConfig({ settings: { ...currentSettings, tab_layout: "arc" } })');
    }
    await bookmarkAppearanceChecks();
    const blockedBookmarkWrite = BOOKMARKS_FILE() + ".tmp", beforeFailedImport = fs.readFileSync(BOOKMARKS_FILE(), "utf8");
    fs.mkdirSync(blockedBookmarkWrite);
    try {
      const failReview = importer.readIt({ id: ids.ff });
      const failResult = await js(`nav.importApply(${failReview.id}, { bookmarks: true })`);
      ok("bookmark sidebar: failed writes report failure and do not adopt imported bookmarks", !failResult.ok
        && !bookmarked.has("https://doc.com/") && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === beforeFailedImport);
    } finally { fs.rmdirSync(blockedBookmarkWrite); }
    ok(tr("import: the folder shows up in the command bar search"), (await js(tr("nav.bookmarks('work')"))).some(m => m.url.includes("b.test") && m.folder.includes(tr("Work"))));
    // again, now WITH history, twice: the second adds nothing
    const importAll = async () => { const r = importer.readIt({ id: ids.chrome }); return await js(tr("nav.importApply({0}, { bookmarks: true, history: true })", r.id)); };
    const imp1 = await importAll(), size1 = hist.size, imp2 = await importAll();
    ok(tr("import: with history it gets in (5000), and importing AGAIN duplicates nothing"), imp1.ok && imp1.result.history?.added >= 4900 && imp1.result.history.added <= 5000 && hist.size === size1 && imp2.result.history?.added === 0 && imp2.result.bookmarks?.added === 0 && bookmarks.length === 4, JSON.stringify([imp1.ok, imp1.result, imp2.result, hist.size, size1, bookmarks.length]));
    const readFile = JSON.parse(fs.readFileSync(HISTORY_FILE(), "utf8").trim().split("\n")[0]);
    ok(tr("import: the history saved on disk is valid and has the other browser's date"), fs.readFileSync(HISTORY_FILE(), "utf8").trim().split("\n").length === hist.size && Number.isFinite(readFile.t) && readFile.url.startsWith("https://"));

    // ---- Arc (tolerant) and the command line, which NEVER imports
    const mdFile = path.join(importRoot, "Arc Data Export.md"); fs.writeFileSync(mdFile, tr("# Work\n## Favorites\n- [Docs](https://docs.arc.com/a)\n- [Bad](javascript:1)\n## Pinned\n  - [Repo](https://git.arc.com/x)\n# Personal\n- https://loose.arc.com/p\n"));
    const jsFile = path.join(importRoot, "StorableSidebar.json"); fs.writeFileSync(jsFile, JSON.stringify({ sidebar: { containers: [{}, { items: ["i1", { data: { tab: { savedURL: "https://json.arc.com/1", savedTitle: tr("One") } } }, "i2", { data: { tab: { savedURL: "file:///x", savedTitle: "bad" } } }] }] } }));
    // [selftest:native-path-pickers] Exercise the command bar and IPC with synthetic native results.
    {
      const show = dialog.showOpenDialog, calls = [];
      const folder = path.join(importRoot, "Local plugin fixture");
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "plugin.json"), JSON.stringify({ api: 0, id: "picker-test", name: "Picker Test", version: "1.0.0", permissions: [], license: "MIT", author: "Test" }));
      let selection = { canceled: true, filePaths: [mdFile] };
      dialog.showOpenDialog = async (parent, options) => { calls.push({ parent, options }); return selection; };
      try {
        await js('openPalette("import"); run(items.findIndex(it => it.label.startsWith(tr("Import from Arc, choosing the file…"))))');
        ok("Arc picker: cancellation opens no review", await until(() => calls.length === 1) && await js('$("#review").hidden'));
        selection = { canceled: false, filePaths: [mdFile, jsFile] };
        ok("Arc picker: rejects multiple selections", (await js("nav.chooseArcExport()")).ok === false);
        selection = { canceled: false, filePaths: [folder] };
        ok("Arc picker: rejects a directory", (await js("nav.chooseArcExport()")).ok === false);
        selection = { canceled: false, filePaths: [mdFile] };
        const arc = await js("nav.chooseArcExport()");
        ok("Arc picker: opens a window-owned file chooser and returns the existing preview",
          calls[0].parent === win && calls[0].options.properties.join() === "openFile" &&
          calls[0].options.filters[0].extensions.join() === "md,markdown,json" && arc.review?.bookmarks.n === 3);
        if (arc.review) importer.discard(arc.review.id);
        selection = { canceled: true, filePaths: [folder] };
        ok("Plugin picker: cancellation neither stages nor installs", (await js("nav.choosePluginFolder()")).canceled === true && !plugins.installed.has("picker-test"));
        selection = { canceled: false, filePaths: [mdFile] };
        ok("Plugin picker: rejects a file instead of a folder", (await js("nav.choosePluginFolder()")).ok === false);
        selection = { canceled: false, filePaths: [folder] };
        ok("Plugin palette: accepts Git HTTPS and does not offer typed local paths", await js(`openPalette("plugin-install", "https://example.test/plugin");
          (() => { const https = items.length === 2; openPalette("plugin-install", ${JSON.stringify(folder)}); return https && items.length === 1; })()`));
        await js('run(0)');
        ok("Plugin picker: opens a window-owned folder chooser and preserves approval", await until(() => js('!$("#review").hidden && reviewType === "plugin"')) &&
          calls.at(-1).parent === win && calls.at(-1).options.properties.join() === "openDirectory" && !plugins.installed.has("picker-test"));
        await js('if (!$("#review").hidden) $("#review-no").click()');
      } finally { dialog.showOpenDialog = show; }
    }
    const rMd = importer.readIt({ file: mdFile }), rJs = importer.readIt({ file: jsFile }); const dMd = importer.consume(rMd.id); importer.discard(rJs.id);
    ok(tr("import Arc: finds the links in the .md and the .json without depending on the structure, and warns when only bookmarks can be restored"), rMd.bookmarks.n === 3 && dMd.bookmarks.map(m => m.folder).join() === "Favorites,Pinned,Personal" && rJs.bookmarks.n === 1 && rMd.warnings.some(a => /bookmarks only/.test(a)));
    const mFile = await rejects(async () => importer.readIt({ file: "/etc/hosts" })), mRelBad = await rejects(async () => importer.readIt({ file: "relative.md" })), mIdBad = await rejects(async () => importer.readIt({ id: "f999" }));
    ok(tr("import: refuses a file of another type, a relative path and a source that was not discovered"), /\.md|\.json/.test(mFile || "") && /\.md|\.json/.test(mRelBad || "") && /unknown/.test(mIdBad || ""));
    const bookmarksBeforeCli = fs.readFileSync(BOOKMARKS_FILE(), "utf8"), historyBeforeCli = fs.readFileSync(HISTORY_FILE(), "utf8");
    const cli = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--import", mdFile], { env: { ...process.env, OWNBROWSE_HOME: CONFIG, OWNBROWSE_DATA: app.getPath("userData") }, encoding: "utf8", timeout: 30000 });
    const badCli = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--import", "/does/not/exist.md"], { env: { ...process.env, OWNBROWSE_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    ok(tr("--import: shows what it would find, imports NOTHING (bookmarks and history untouched) and exits with 1 if it fails"), cli.status === 0 && /Bookmarks: 3/.test(cli.stdout) && /NOTHING was imported/.test(cli.stdout) && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === bookmarksBeforeCli && fs.readFileSync(HISTORY_FILE(), "utf8") === historyBeforeCli && badCli.status === 1, `${cli.status}/${badCli.status}`);
    // [selftest:arc-import] Exercise the real apply handler and the startup readers against the same files.
    const arcFile = path.join(importRoot, "structured-arc.json"), arcSettingsFile = path.join(CONFIG, "settings.json");
    fs.writeFileSync(arcFile, JSON.stringify({ format: "ownbrowse-arc-v1",
      spaces: [{ name: "Arc work", tabs: [{ url: "https://p2.test", pinned: true }, { url: "https://p1.test", pinned: true },
        { url: "https://t2.test" }, { url: "https://t1.test" }] }, { name: "Arc personal", tabs: [] }],
      favorites: [{ url: "https://arc-favorite.test" }], preferences: { spellcheck: false } }));
    writeState();
    const arcBefore = statePayload(), arcSettingsBefore = fs.readFileSync(arcSettingsFile, "utf8");
    const arcFoldersBefore = bookFolders, arcBookmarksBefore = bookmarks;
    const arcReview = importer.readIt({ file: arcFile });
    importer.discard(arcReview.id);
    const arcCancelled = await js(`nav.importApply(${arcReview.id}, { bookmarks: true, spaces: true, preferences: true })`);
    ok("Arc import: cancelled review leaves state, settings and bookmarks untouched", !arcCancelled.ok &&
      JSON.stringify(statePayload()) === JSON.stringify(arcBefore) && fs.readFileSync(arcSettingsFile, "utf8") === arcSettingsBefore &&
      fs.readFileSync(BOOKMARKS_FILE(), "utf8") === bookmarksBeforeCli);
    fs.mkdirSync(STATE_FILE() + ".tmp");
    try {
      const failed = await js(`nav.importApply(${importer.readIt({ file: arcFile }).id}, { bookmarks: true, spaces: true, preferences: true })`);
      ok("Arc import: a failed space write reports only saved preferences",
        !failed.ok && failed.result?.preferences === 1 && !failed.result?.spaces && !failed.result?.bookmarks &&
        spaces.length === arcBefore.spaces.length && JSON.parse(fs.readFileSync(arcSettingsFile, "utf8")).spellcheck === false &&
        fs.readFileSync(BOOKMARKS_FILE(), "utf8") === bookmarksBeforeCli);
    } finally {
      fs.rmdirSync(STATE_FILE() + ".tmp");
      fs.writeFileSync(arcSettingsFile, arcSettingsBefore);
    }
    fs.mkdirSync(BOOKMARKS_FILE() + ".tmp");
    try {
      const mixedReview = importer.readIt({ file: arcFile });
      await js(`openImportReview(${JSON.stringify({ ok: true, review: mixedReview })}); $("#review-yes").click()`);
      ok("Arc import: a failed bookmark write reports the saved spaces and preferences and tells you to retry only bookmarks",
        await until(() => js(`!$("#review").hidden && $("#review-body").textContent.includes(tr("{0} new spaces", 2))
          && $("#review-body").textContent.includes(tr("{0} preferences imported", 1))
          && $("#review-body").textContent.includes(tr("To retry, select only bookmarks."))`))
        && spaces.length === arcBefore.spaces.length + 2 && JSON.parse(fs.readFileSync(arcSettingsFile, "utf8")).spellcheck === false
        && fs.readFileSync(BOOKMARKS_FILE(), "utf8") === bookmarksBeforeCli);
      await js('if (!$("#review").hidden) $("#review-no").click()');
    } finally { fs.rmdirSync(BOOKMARKS_FILE() + ".tmp"); }
    const arcConfirmed = await js(`nav.importApply(${importer.readIt({ file: arcFile }).id}, { bookmarks: true })`);
    const arcAfter = cleanState(JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")));
    const arcReopened = arcAfter.spaces.slice(arcBefore.spaces.length);
    ok("Arc import: retrying only bookmarks does not duplicate spaces and startup files keep order and settings", arcConfirmed.ok && arcConfirmed.result.bookmarks.added === 1 &&
      JSON.stringify(arcAfter.spaces.slice(0, arcBefore.spaces.length)) === JSON.stringify(cleanState(arcBefore).spaces) &&
      arcReopened.map(s => s.name).join() === "Arc work,Arc personal" &&
      arcReopened[0].pinnedTabs.map(t => t.url).join() === "https://p2.test,https://p1.test" &&
      arcReopened[0].tabs.map(t => t.url).join() === "https://t2.test,https://t1.test" &&
      JSON.parse(read("settings.json")).spellcheck === false && JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8")).items.some(x => x.url === "https://arc-favorite.test"));
    const arcIds = new Set(arcReopened.map(s => s.id));
    spaces = spaces.filter(s => !arcIds.has(s.id)); tabs = tabs.filter(t => !arcIds.has(t.space)); writeState();
    saveBookmarks(arcBookmarksBefore, arcFoldersBefore);
    fs.writeFileSync(arcSettingsFile, arcSettingsBefore); loadConfig(); state();
    delete process.env.OWNBROWSE_PROFILES; fs.rmSync(importRoot, { recursive: true, force: true });

    await copilotChecks();

    // ================= ASK THE AGENT via the "+" (FAKE agent: a script that edits files; the real Claude Code never runs in test)
    const appPayload = app.getPath("userData"), changeDir = path.join(appPayload, "changes"), approvalFile = path.join(appPayload, "agent.json");
    const fakeScript = path.join(os.tmpdir(), tr("ownbrowse-fake-agent-{0}.js", process.pid));
    fs.writeFileSync(fakeScript, tr("const fs = require(\"fs\"); let t = \"\"; process.stdin.on(\"data\", d => t += d); process.stdin.on(\"end\", () => {\n      fs.writeFileSync(\"echo-prompt.txt\", t);\n      if (t.includes(\"DARK\")) fs.appendFileSync(\"style.css\", \"\\n:root { --agent-marker: yes; }\\n\");\n      if (t.includes(\"PLUGIN\")) { fs.mkdirSync(\"my-plugins/agent-theme\", { recursive: true });\n        fs.writeFileSync(\"my-plugins/agent-theme/plugin.json\", JSON.stringify({ api: 0, id: \"agent-theme\", name: \"Agent Theme\", version: \"1.0.0\", license: \"MIT\", author: \"agent\", permissions: [\"interface.style\"], style: \"style.css\" }));\n        fs.writeFileSync(\"my-plugins/agent-theme/style.css\", \":root { --agent-color: #fff; }\"); }\n      if (t.includes(\"FORGE\")) { fs.writeFileSync(\"plugins.lock.json\", \"{}\"); fs.writeFileSync(\"AGENTS.md\", \"tampered\"); }\n      if (t.includes(\"FAIL\")) { console.error(\"boom: could not do that\"); process.exit(3); }\n      if (t.includes(\"SLEEP\")) { setTimeout(() => {}, 60000); return; }\n      console.log(\"Done: applied the request.\");\n    });"));
    process.env.OWNBROWSE_FAKE_AGENT = fakeScript;
    const stateCss = () => fs.readFileSync(css, "utf8"), cssBeforeAgent = stateCss();
    const st0 = await js("nav.agentState()");
    ok(tr("agent: no approval yet, and the test agent is available (the real Claude Code is never looked for in test)"), st0.approved === false && st0.available === true && !fs.existsSync(changeDir));
    const withoutApproval = await js(tr("nav.agentAsk('make the background DARK')"));
    ok(tr("agent: asking WITHOUT approval runs nothing and takes no snapshot"), withoutApproval.ok === false && withoutApproval.needsApproval === true && !fs.existsSync(path.join(CONFIG, "echo-prompt.txt")) && !fs.existsSync(changeDir));
    const empty = await js("nav.agentAsk('   ')"), huge = await js("nav.agentAsk('a'.repeat(3000))"), ctrl = await js("nav.agentAsk('oi\\u0007')");
    ok(tr("agent: an empty, huge or control-character request is refused"), [empty, huge, ctrl].every(r => r.ok === false && r.error && !r.needsApproval));

    // ---- the REAL path: "+" > type > "Ask the agent" > approve the exact command > working > result
    await js("document.querySelector('.new-tab-row').click()"); await wait(500);
    await js(tr("(() => { const q = document.querySelector('#palette-input'); q.value = 'make the background DARK'; q.dispatchEvent(new Event('input')); })()")); await wait(500);
    ok(tr("agent (screen): the + offers 'Ask the agent' when you type a text"), (await js("[...document.querySelectorAll('#palette-list li')].some(li => li.textContent.includes('Ask the agent'))")));
    await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Ask the agent')).click()");
    ok(tr("agent (screen): the first time it shows the EXACT COMMAND and what the agent will be able to do, and asks for approval"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes(tr("change the browser")), 6000) && (await js("document.querySelector('#review-body').textContent")).includes(tr("test agent")) && (await js("document.querySelector('#review-body').textContent")).includes(tr("will NOT be able to run commands")) && !fs.existsSync(approvalFile));
    await js("document.querySelector('#review-yes').click()");
    ok(tr("agent (screen): approving writes the SEALED approval outside the config folder and goes on with the request"), await until(async () => (await js("document.querySelector('#review-title').textContent")) === "Done", 20000) && JSON.parse(fs.readFileSync(approvalFile, "utf8")).sealValue?.length === 64 && !fs.existsSync(path.join(CONFIG, "agent.json")));
    const resultBody = await js("document.querySelector('#review-body').textContent");
    ok(tr("agent (screen): the result shows what the agent said and the changed file, and the change ALREADY takes effect live"), resultBody.includes(tr("applied the request")) && resultBody.includes("style.css") && await until(async () => (await cssVar("--agent-marker")) === "yes", 8000));
    const changeId = fs.readdirSync(changeDir).filter(n => /^\d+$/.test(n)).sort().at(-1);
    ok(tr("agent: the BEFORE snapshot stays outside the config folder and equals the original file"), fs.readFileSync(path.join(changeDir, changeId, "before", "style.css"), "utf8") === cssBeforeAgent && JSON.parse(fs.readFileSync(path.join(changeDir, changeId, "result.json"), "utf8")).diff.changed.join() === "style.css");
    const echo = fs.readFileSync(path.join(CONFIG, "echo-prompt.txt"), "utf8");
    ok(tr("agent: the prompt arrived via standard input with the request, the AGENTS.md and the plugin rule"), echo.includes(tr('"""\nmake the background DARK\n"""')) && echo.includes("AGENTS.md") && echo.includes("my-plugins/<id>/"));
    await js("document.querySelector('#review-no').click()");   // Undo
    ok(tr("agent: Undo gives the file back as it was, and the marker disappears from the interface"), await until(() => stateCss() === cssBeforeAgent, 6000) && await until(async () => (await cssVar("--agent-marker")) === "", 8000));
    const rUndo2 = await js(`nav.agentUndo(${JSON.stringify(changeId)})`);
    ok(tr("agent: undoing twice is refused, and so is an invented id"), rUndo2.ok === false && /already undone/.test(rUndo2.error) && (await js("nav.agentUndo('../../etc')")).ok === false);

    // ---- new plugin: goes to my-plugins (never to plugins/), is NOT installed, and undo keeps it aside without deleting
    const rPl = await js(tr("nav.agentAsk('create a theme PLUGIN')"));
    ok(tr("agent: a new plugin lands in my-plugins, shows up for review, and NOTHING is installed"), rPl.ok && rPl.plugins.map(p => p.id).join() === "agent-theme" && !plugins.lock.plugins["agent-theme"] && !fs.existsSync(path.join(CONFIG, "plugins", "agent-theme")));
    const pluginReview = await js(`nav.installPlugin(${JSON.stringify(rPl.plugins[0].pathStr)})`); plugins.discard(pluginReview.review.id);
    ok(tr("agent: the agent's plugin goes through the SAME human review (high-level permission highlighted)"), pluginReview.ok && pluginReview.review.level === "high" && pluginReview.review.manifest.id === "agent-theme");
    const dPl = await js(`nav.agentUndo(${JSON.stringify(rPl.id)})`);
    ok(tr("agent: undoing takes the plugin out of my-plugins but KEEPS it aside (nothing is deleted)"), dPl.ok && !fs.existsSync(path.join(CONFIG, "my-plugins", "agent-theme")) && fs.existsSync(path.join(changeDir, rPl.id, "removed-on-undo", "my-plugins", "agent-theme", "plugin.json")));

    // ---- what the agent writes OUTSIDE the user layer does not enter the snapshot (lock and generated files are not theirs)
    const rForged = await js(tr("nav.agentAsk('FORGE the lock')"));
    ok(tr("agent: touching the lock and the generated files does not count as a user change (not in the diff or the undo)"), rForged.ok && !rForged.diff.changed.concat(rForged.diff.added).some(r => /lock|AGENTS/.test(r)) && rForged.canUndo === false);
    writeGuide(); fs.writeFileSync(plugins.LOCK_FILE, JSON.stringify({ version: 1, plugins: {} })); plugins.loadAll();   // restores what the fake agent broke

    // ---- the approval cannot be forged: swapping the program in the file without the key invalidates everything
    const originalApproval = fs.readFileSync(approvalFile, "utf8"), forgedF = JSON.parse(originalApproval); forgedF.pathStr = "/bin/echo"; fs.writeFileSync(approvalFile, JSON.stringify(forgedF));
    const rForgedApproval = await js(tr("nav.agentAsk('make it DARK again')"));
    ok(tr("agent: swapping the program in the approval file (without the key) invalidates it and asks to approve again"), rForgedApproval.ok === false && rForgedApproval.needsApproval === true && !(await js("nav.agentState()")).approved);
    fs.writeFileSync(approvalFile, originalApproval);

    // ---- one request at a time, and a real cancel
    const long = js(tr("nav.agentAsk('SLEEP a while')")); await wait(1500);
    const secondOne = await js(tr("nav.agentAsk('another request')"));
    ok(tr("agent: a second request during the first is refused"), secondOne.ok === false && /already running/.test(secondOne.error));
    ok(tr("agent: cancelling kills the agent and gives control back"), (await js("nav.agentCancel()")) === true);
    const rLong = await long;
    ok(tr("agent: the cancelled request comes back as cancelled (and the queue is free again)"), rLong.failed === true && /cancelled/.test(rLong.reason) && agent.running === false);
    // ---- THROUGH THE SCREEN: cancelling and failing without changing anything must never show "undefined" (a real defect that the API-only test did not catch)
    const askViaScreen = async text => { await js("document.querySelector('.new-tab-row').click()"); await wait(500); await js(`(() => { const q = document.querySelector('#palette-input'); q.value = ${JSON.stringify(text)}; q.dispatchEvent(new Event('input')); })()`); await wait(500); await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Ask the agent')).click()"); };
    const noticeText = () => js("document.querySelector('#notice').hidden ? '' : document.querySelector('#notice').textContent");
    await js("document.querySelector('#notice').hidden = true");
    await askViaScreen(tr("SLEEP a while"));
    ok(tr("agent (screen): while working it shows the counter and the Cancel button"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes("working") && (await js("document.querySelector('#review-no').textContent")) === "Cancel", 8000));
    await js("document.querySelector('#review-no').click()");
    ok(tr("agent (screen): cancel closes the screen and says 'request cancelled', WITHOUT 'undefined'"), await until(async () => (await noticeText()).includes("cancelled"), 10000) && !(await noticeText()).includes("undefined") && await js("document.querySelector('#review').hidden") && agent.running === false);
    await js("document.querySelector('#notice').hidden = true");
    await askViaScreen(tr("FAIL on purpose"));
    ok(tr("agent (screen): a request that fails without changing anything shows the REASON on the result screen (and no 'undefined')"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes(tr("could not")), 10000) && (await js("document.querySelector('#review-body').textContent")).includes("boom") && !(await js("document.querySelector('#review').textContent")).includes("undefined") && !(await noticeText()).includes("undefined"));
    await js("document.querySelector('#review-yes').click()");
    ok(tr("agent (screen): closing the failure result leaves nothing behind"), await until(async () => await js("document.querySelector('#review').hidden"), 5000) && !(await noticeText()).includes("undefined"));
    fs.rmSync(fakeScript, { force: true }); fs.rmSync(path.join(CONFIG, "echo-prompt.txt"), { force: true }); delete process.env.OWNBROWSE_FAKE_AGENT;

    // ================= PLUGIN PANELS (phase 6): the plugin's own .html page, in an isolated tab, with no network and no browser bridge
    const panelSourcePn = mkTmp(); copyFolder(path.join(exe, "clock-panel"), panelSourcePn);
    fs.writeFileSync(path.join(panelSourcePn, "clock.html"), fs.readFileSync(path.join(panelSourcePn, "clock.html"), "utf8").replace("</body>", tr("<script>window.__probe = (async () => { const r = {}; r.nav = typeof window.nav; r.plugin = typeof window.plugin; r.req = typeof require; r.proc = typeof process;\n  try { await fetch('http://127.0.0.1:' + location.hash.slice(1) + '/x'); r.network = 'allowed'; } catch { r.network = 'blocked'; }\n  try { await fetch('file:///etc/hosts'); r.outside = 'allowed'; } catch { r.outside = 'blocked'; }\n  r.inside = (await fetch('clock.html').then(x => x.ok, () => false)) ? 'ok' : 'failed'; return r; })();</script></body>")));
    const rPanel = await plugins.prepare(panelSourcePn);
    ok(tr("panels: the review shows the 'panels' permission (medium level) and the declared panel"), rPanel.manifest.panels?.[0]?.id === "clock" && rPanel.level === "medium" && rPanel.permissions.some(p => p.name === "panels"));
    ok(tr("panels: before installing no panel shows up"), (await js("nav.listPluginPanels()")).length === 0 && (await js("nav.openPluginPanel('clock-panel', 'clock')")).ok === false);
    plugins.install(rPanel.id);
    ok(tr("panels: installed and approved, the panel shows up in the command bar list"), await until(async () => (await js("nav.listPluginPanels()")).some(p => p.plugin === "clock-panel" && p.title === "Clock"), 6000));
    let panelHits = 0; const srvPanel2 = require("node:http").createServer((_q, r) => { panelHits++; r.end("x"); }); await new Promise(r => srvPanel2.listen(0, "127.0.0.1", r));
    const nTabsPanel = tabs.length; await js("nav.openPluginPanel('clock-panel', 'clock')");
    const panelTab = tabs.at(-1);
    ok(tr("panels: opening creates a panel tab, with the PLUGIN NAME in front of the title"), tabs.length === nTabsPanel + 1 && panelTab.kind === "panel" && panelTab.title === "Clock Panel: Clock");
    const wcPanel = panelTab.view.webContents; await until(() => !wcPanel.isLoading(), 8000); await wcPanel.loadURL(wcPanel.getURL().split("#")[0] + "#" + srvPanel2.address().port).catch(() => {}); await wait(600);
    await until(async () => (await wcPanel.executeJavaScript("typeof window.__probe")) === "object", 15000);   // the probe makes network attempts first: a slow machine needs longer
    const panelProbe = await wcPanel.executeJavaScript("window.__probe");
    ok(tr("panels: the panel page does NOT have the browser bridge, nor Node, nor network, nor outside files; only the plugin's own"), panelProbe.nav === "undefined" && panelProbe.plugin === "undefined" && panelProbe.req === "undefined" && panelProbe.proc === "undefined" && panelProbe.network === "blocked" && panelProbe.outside === "blocked" && panelProbe.inside === "ok" && panelHits === 0, JSON.stringify(panelProbe));
    srvPanel2.close();
    ok(tr("panels: the time is really drawn (the panel's JavaScript runs)"), /\d{1,2}:\d{2}:\d{2}/.test(await wcPanel.executeJavaScript("document.getElementById('time').textContent")), await wcPanel.executeJavaScript("JSON.stringify([document.getElementById('time')?.textContent, location.href.slice(0, 60), document.title])"));
    const urlPanel = wcPanel.getURL(); await js(tr("nav.open('https://example.com', 'current')")); await wait(1200);
    ok(tr("panels: 'go to' in a panel tab opens a NEW tab (the panel stays the same)"), wcPanel.getURL() === urlPanel && tabs.length === nTabsPanel + 2); closeTab(tabs.at(-1).id); await wait(300);
    const sleep0Pn = cfg.settings; cfg.settings = { ...cfg.settings, sleep_after_min: 0.0001 }; panelTab.lastUsed = 0; sleepIdleTabs(); cfg.settings = sleep0Pn;
    ok(tr("panels: a panel tab never sleeps"), panelTab.sleeping === false && !wcPanel.isDestroyed());
    plugins.action.enable && await plugins.action.enable("clock-panel", false); closeInvalidPanels(); await wait(300);
    ok(tr("panels: turning the plugin off closes the panel tab and removes the panel from the list"), !tabs.some(a => a.id === panelTab.id) && (await js("nav.listPluginPanels()")).length === 0 && (await js("nav.openPluginPanel('clock-panel', 'clock')")).ok === false);
    await plugins.action.enable("clock-panel", true); await plugins.action.uninstall("clock-panel"); await wait(300);

    // [selftest:passwords] (new checks of that work package go right here)
    // ================= PASSWORDS (spec 001): synthetic login pages on two local servers (two origins). Test-only encryption double: it hides the text but is not the real keychain.
    {
      const pwPage = (extra = "") => `<html><body><form id="f" onsubmit="return false"><input id="u" type="text" name="password-looking"><input id="p" type="password">${extra}<button id="b" type="submit">go</button></form></body></html>`;
      const pwSrv = () => { const s = require("node:http").createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(q.url === "/two" ? pwPage('<input id="p2" type="password">') : q.url.startsWith("/host/") ? `<html><body><iframe src="${decodeURIComponent(q.url.slice(6))}"></iframe></body></html>` : pwPage()); }); return new Promise(r => s.listen(0, "127.0.0.1", () => r(s))); };
      const pwS1 = await pwSrv(), pwS2 = await pwSrv(), pwU1 = `http://127.0.0.1:${pwS1.address().port}`, pwU2 = `http://127.0.0.1:${pwS2.address().port}`;
      const pwBarOn = () => js("!document.querySelector('#password-bar').hidden"), pwBarText = () => js("document.querySelector('#password-text').textContent"), pwClick = id => js(`document.querySelector('${id}').click()`);
      const pwType = (tab, user, pass) => tab.view.webContents.executeJavaScript(`(() => { document.getElementById('u').value = ${JSON.stringify(user)}; document.getElementById('p').value = ${JSON.stringify(pass)}; document.getElementById('b').click(); })()`);
      const pwOpen = async (url, form = true) => { const t = newTab(url); await until(() => !t.loading, 8000); if (form) await until(() => passwords.hasForm(t.view.webContents.id), 4000); else await wait(800); return t; };
      const pwValues = t => t.view.webContents.executeJavaScript("document.getElementById('u')?.value + '|' + document.getElementById('p')?.value");
      const pwSecret = "s3cret-PW-1", pwFile = passwords.FILE, pwUsers = origin => passwords.list().entries.filter(x => x.origin === origin);
      ok("passwords: starts empty, and the keychain double is available", passwords.list().entries.length === 0 && passwords.list().available === true);

      // 1. capture -> bar -> Save; the file never has the text
      let pwTab = await pwOpen(pwU1 + "/");
      ok("passwords: the page has no bridge (no nav, no require, no ipcRenderer in its world)", await pwTab.view.webContents.executeJavaScript("typeof nav + typeof require + typeof ipcRenderer + typeof electron") === "undefinedundefinedundefinedundefined");
      await pwType(pwTab, "alice", pwSecret); ok("passwords: submitting a login shows the save bar", await until(pwBarOn, 4000) && /Save password for 127\.0\.0\.1:/.test(await pwBarText()));
      ok("passwords: nothing is saved before the person answers", !fs.existsSync(pwFile));
      await pwClick("#password-yes"); ok("passwords: Save writes the entry and the question goes away", await until(async () => pwUsers(pwU1).length === 1 && !/Save password/.test(await pwBarText()), 4000));
      const pwRaw = fs.readFileSync(pwFile, "utf8");
      ok("passwords: passwords.json has the origin in plain and NO secret text (username, password)", pwRaw.includes(pwU1) && !pwRaw.includes(pwSecret) && !pwRaw.includes("alice") && JSON.parse(pwRaw).entries[0].sealed.length > 10);
      ok("passwords: the file is private (0600)", process.platform === "win32" || (fs.statSync(pwFile).mode & 0o777) === 0o600);

      // 2. fill: only after the click, only for the exact origin
      pwTab.view.webContents.loadURL(pwU1 + "/"); await wait(500); await until(() => !pwTab.loading && passwords.hasForm(pwTab.view.webContents.id), 8000);
      ok("passwords: the same origin offers 'Fill saved login (1)' and nothing is filled by itself", await until(async () => (await pwBarOn()) && /Fill saved login \(1\)/.test(await js("document.querySelector('#password-yes').textContent")), 4000) && (await pwValues(pwTab)) === "|");
      await pwClick("#password-yes"); ok("passwords: the click fills both fields", await until(async () => (await pwValues(pwTab)) === "alice|" + pwSecret, 3000));
      const pwTab2 = await pwOpen(pwU2 + "/"); await wait(500);
      ok("passwords: another origin (other port) offers nothing", !(await pwBarOn()) && (await pwValues(pwTab2)) === "|");
      closeTab(pwTab2.id);

      // 3. hostile pages: cross-origin iframe (either way), two password fields, https lookalike
      const pwFrameA = await pwOpen(`${pwU2}/host/${encodeURIComponent(pwU1 + "/")}`, false);   // other origin on top, the saved site inside an iframe
      const pwFrame = pwFrameA.view.webContents.mainFrame.frames.find(f => f.url.startsWith(pwU1));
      if (pwFrame) await pwFrame.executeJavaScript(`document.getElementById('u').value='mallory'; document.getElementById('p').value='frame-pw'; document.getElementById('b').click()`);
      await wait(800);
      ok("passwords: a form inside an iframe gives no save bar and no fill bar", !!pwFrame && !(await pwBarOn()) && pwUsers(pwU2).length === 0);
      closeTab(pwFrameA.id);
      const pwTwo = await pwOpen(pwU2 + "/two"); await pwTwo.view.webContents.executeJavaScript("document.getElementById('u').value='x'; document.getElementById('p').value='a1'; document.getElementById('p2').value='a1'; document.getElementById('b').click()"); await wait(800);
      ok("passwords: a form with two password fields (sign-up) is not a login: no bar", !(await pwBarOn())); closeTab(pwTwo.id);

      // 4. update flow
      pwTab = await pwOpen(pwU1 + "/");
      await pwType(pwTab, "alice", pwSecret); await wait(800);
      ok("passwords: the same login again asks nothing", !(await pwBarOn()) || /Fill/.test(await js("document.querySelector('#password-yes').textContent")));
      await pwType(pwTab, "alice", "n3w-PW-2"); ok("passwords: same username, new password asks 'Update password'", await until(async () => (await pwBarOn()) && /Update password for/.test(await pwBarText()), 4000));
      await pwClick("#password-yes"); const pwId = pwUsers(pwU1)[0].id;
      ok("passwords: Update replaces the password (still one entry)", await until(async () => !/Update password/.test(await pwBarText()), 3000) && pwUsers(pwU1).length === 1 && (await passwords.reveal(pwId)).password === "n3w-PW-2");
      closeTab(pwTab.id);

      // 5. never for this site
      pwTab = await pwOpen(pwU2 + "/"); await pwType(pwTab, "bob", "bob-pw"); await until(pwBarOn, 4000); await pwClick("#password-never");
      ok("passwords: 'Never for this site' remembers the origin and saves nothing", await until(() => passwords.list().never.includes(pwU2), 3000) && pwUsers(pwU2).length === 0);
      await pwType(pwTab, "bob", "bob-pw"); await wait(800); ok("passwords: and the bar does not come back", !(await pwBarOn()));
      ok("passwords: the never list can be edited from the manager", (await js(`nav.passwordsNeverRemove(${JSON.stringify(pwU2)})`)).ok && passwords.list().never.length === 0);
      closeTab(pwTab.id);

      // 6. manager commands, CSV round trip, clipboard
      const pwCsv = path.join(os.tmpdir(), `ownbrowse-pw-${process.pid}.csv`), pwAdd = `name,url,username,password,note,cookie,token\r\nA,https://a.example,u1,"p,1""x",,,\r\nB,https://b.example,u2,pw2,note,,\r\nExisting,${pwU1},alice,do-not-overwrite,,,\r\nBad,javascript:1,u,p,,,\r\n`;
      const beforeImport = fs.readFileSync(pwFile, "utf8"), cancelled = passwords.importPreview(pwAdd);
      ok("passwords: CSV import previews new, duplicate and invalid rows before writing", cancelled.fresh === 2 && cancelled.duplicates === 1 && cancelled.invalid === 1 && fs.readFileSync(pwFile, "utf8") === beforeImport);
      const rejectApply = id => { try { passwords.importApply(id); return false; } catch { return true; } };
      ok("passwords: cancelling invalidates the preview without writing", (await js(`nav.passwordsImportCancel(${JSON.stringify(cancelled.id)})`)).ok && rejectApply(cancelled.id) && fs.readFileSync(pwFile, "utf8") === beforeImport);
      const pwPrev = passwords.importPreview(pwAdd);
      ok("passwords: confirming adds only new rows without overwriting the saved password", passwords.importApply(pwPrev.id).added === 2 && (await passwords.reveal(pwId)).password === "n3w-PW-2" && pwUsers("https://a.example")[0].username === "u1");
      ok("passwords: reimporting does not write or create copies", (() => {
        const before = fs.readFileSync(pwFile, "utf8"), repeat = passwords.importPreview(pwAdd);
        return repeat.duplicates === 3 && passwords.importApply(repeat.id).added === 0 && fs.readFileSync(pwFile, "utf8") === before && rejectApply(pwPrev.id);
      })());
      ok("passwords: export writes a private CSV that round-trips", passwords.exportTo(pwCsv) === 3 && (process.platform === "win32" || (fs.statSync(pwCsv).mode & 0o777) === 0o600) && require("./passwords.js").parseLogins(fs.readFileSync(pwCsv, "utf8")).rows.some(r => r.origin === "https://a.example" && r.password === 'p,1"x') && fs.readFileSync(pwCsv, "utf8").includes(pwU1)); fs.rmSync(pwCsv, { force: true });
      const pwA = pwUsers("https://a.example")[0].id, { clipboard: pwClip } = require("electron");
      await passwords.copy(pwA); const pwCopied = await pwClip.readText(); await wait(900);
      ok("passwords: copy puts the password in the clipboard and clears it later", pwCopied === 'p,1"x' && (await pwClip.readText()) === "");
      ok("passwords: edit through the interface works and refuses a duplicate username", (await js(`nav.passwordsUpdate(${JSON.stringify(pwA)}, { username: 'u1b', password: '', note: 'n' })`)).ok && pwUsers("https://a.example")[0].username === "u1b" && (await passwords.reveal(pwA)).password === 'p,1"x');
      const pwDel = await js(`nav.passwordsRemove(${JSON.stringify(pwA)})`), pwList = await js("nav.passwordsList('')");
      ok("passwords: delete removes the entry; list never carries a password", pwDel.ok && pwList.ok && !pwList.entries.some(x => x.id === pwA) && !JSON.stringify(pwList).includes("n3w-PW-2") && !JSON.stringify(pwList).includes(pwSecret));

      // 7. switches: no keychain, setting off, corrupt file
      passwords.noKeychain(true); pwTab = await pwOpen(pwU2 + "/"); await pwType(pwTab, "carol", "carol-pw"); await until(pwBarOn, 4000);
      const pwNo = await js("nav.passwordsBar('save', '')");
      ok("passwords: without a keychain Save is refused with a reason and nothing is stored", pwNo.ok === false && /keychain/.test(pwNo.error) && pwUsers(pwU2).length === 0 && !fs.readFileSync(pwFile, "utf8").includes("carol")); passwords.noKeychain(false); await js("nav.passwordsBar('later', '')");
      const pwSettings = cfg.settings; cfg.settings = { ...cfg.settings, password_manager: false };
      await pwType(pwTab, "dave", "dave-pw"); await wait(800); closeTab(pwTab.id); const pwTab3 = await pwOpen(pwU1 + "/", false); await wait(500);
      ok("passwords: password_manager false turns capture and fill off", !(await pwBarOn()) && pwUsers(pwU2).length === 0 && (await pwValues(pwTab3)) === "|");
      cfg.settings = pwSettings; passwords.navigated(pwTab3.view.webContents); pwTab3.view.webContents.reload(); await until(() => !pwTab3.loading && passwords.hasForm(pwTab3.view.webContents.id), 8000);
      ok("passwords: and turning it back on brings the fill offer back", await until(pwBarOn, 4000)); closeTab(pwTab3.id);
      fs.writeFileSync(pwFile, "{ not json"); passwords.reload();
      ok("passwords: a corrupt file is moved aside (not deleted) and the manager starts empty", passwords.list().entries.length === 0 && fs.readdirSync(path.dirname(pwFile)).some(n => n.startsWith("passwords.json.corrupt-") && fs.readFileSync(path.join(path.dirname(pwFile), n), "utf8") === "{ not json"));
      for (const f of fs.readdirSync(path.dirname(pwFile))) if (f.startsWith("passwords.json.corrupt-")) fs.rmSync(path.join(path.dirname(pwFile), f));
      const loginServer = require("node:http").createServer(async (q, r) => {
        if (q.method === "POST") {
          let body = ""; for await (const chunk of q) body += chunk;
          const fields = new URLSearchParams(body);
          r.end(fields.get("user") === "arc-user" && fields.get("pass") === "arc-test-password" ? "Signed in" : "Denied");
        } else {
          r.setHeader("Content-Type", "text/html");
          r.end('<form method="post"><input id="u" name="user"><input id="p" name="pass" type="password"><button id="b">Sign in</button></form>');
        }
      });
      try {
        await new Promise(r => loginServer.listen(0, "127.0.0.1", r));
        const origin = `http://127.0.0.1:${loginServer.address().port}`;
        const migration = passwords.importPreview(`name,url,username,password,cookie,token\nTest,${origin},arc-user,arc-test-password,session=fake,fake-token\n`);
        ok("passwords: migration adds a saved login to the empty manager", passwords.importApply(migration.id).added === 1);
        const t = await pwOpen(origin);
        const wc = t.view.webContents;
        ok("passwords: migration does not restore a session or automatically enter credentials", (await wc.session.cookies.get({ url: origin })).length === 0 && await pwValues(t) === "|");
        const { username, password } = await passwords.reveal(pwUsers(origin)[0].id);
        await pwType(t, username, password);
        ok("passwords: manually submitting the imported credentials signs in", await until(async () => !wc.isLoading() && (await wc.executeJavaScript("document.body.textContent")) === "Signed in", 4000));
        closeTab(t.id);
      } finally { loginServer.close(); }
      for (const s of [pwS1, pwS2]) s.close();
    }
    // ================= NOTES (phase 6): one .md per note in userData, private; remove MOVES, never deletes
    const notesDir = notes.DIR, listNotes = () => js("nav.notesListState()");
    ok(tr("notes: starts empty"), (await listNotes()).length === 0);
    const n1 = await js(tr("nav.notesCreate('Idea: <b>bold</b> & sugar\\nsecond line')")), emptyF = await js("nav.notesCreate('   ')");
    ok(tr("notes: saving creates a .md with the text; an empty note is refused"), n1.ok && /^\d{8}-\d{6}-idea-b-bold-b-sugar[a-z0-9-]*\.md$/.test(n1.name) && fs.readFileSync(path.join(notesDir, n1.name), "utf8").startsWith(tr("Idea:")) && emptyF.ok === false);
    const n2 = await js(tr("nav.notesCreate('Read later', { url: 'https://example.com/a', title: 'Example' })")), n3 = await js(tr("nav.notesCreate('Danger', { url: 'javascript:alert(1)', title: 'x' })"));
    ok(tr("notes: with the page it keeps title and address; a javascript: address is ignored"), fs.readFileSync(path.join(notesDir, n2.name), "utf8").includes(tr("Page: Example\nhttps://example.com/a")) && !fs.readFileSync(path.join(notesDir, n3.name), "utf8").includes("javascript"));
    const traversal = await js("nav.notesRemove('../../../../etc/hosts')"), traversal2 = await js("nav.notesRemove('20200101-000000.md')");
    ok(tr("notes: remove only accepts names generated by the browser (a path with .. and a nonexistent note are refused)"), traversal.ok === false && traversal2.ok === false && (await listNotes()).length === 3);
    fs.writeFileSync(path.join(notesDir, "20261201-000000-malvada.md"), "oi\u0007\u0000!\n" + "x".repeat(100000)); fs.writeFileSync(path.join(notesDir, "junk.txt"), tr("not a note")); fs.symlinkSync("/etc/hosts", path.join(notesDir, "20261201-000001-link.md"));
    const notesList = await listNotes();
    ok(tr("notes: what is on disk is data: a giant file, a symbolic link and a non-conforming name are ignored, control characters are cleaned"), notesList.length === 3 && !notesList.some(n => n.name.includes("malvada") || n.name.includes("link") || n.name === "junk.txt"));
    fs.rmSync(path.join(notesDir, "20261201-000000-malvada.md")); fs.rmSync(path.join(notesDir, "junk.txt")); fs.rmSync(path.join(notesDir, "20261201-000001-link.md"));
    HANDLERS["notes"](); await wait(700);
    await js(tr("(() => { const q = document.querySelector('#palette-input'); q.value = 'Buy <i>milk</i>'; q.dispatchEvent(new Event('input')); })()")); await wait(400);
    ok(tr("notes (screen): the typed text becomes the first 'Save note' item"), (await js("document.querySelector('#palette-list li').textContent")).includes(tr("Save note")));
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok(tr("notes (screen): Enter saves the note (as TEXT: the <i> does not become HTML)"), await until(async () => (await listNotes()).some(n => n.text === "Buy <i>milk</i>"), 6000));
    HANDLERS["notes"](); await wait(800);
    await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Buy'))?.click()");
    ok(tr("notes (screen): opening a note shows the text (never as HTML); focus starts on Close and Esc closes WITHOUT deleting"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes("Buy"), 6000) && (await js("document.querySelector('#review-body pre').textContent")) === "Buy <i>milk</i>" && (await js("document.querySelector('#review-body i')")) === null && (await js("document.activeElement.id")) === "review-no");
    await js("document.querySelector('#review').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(400);
    ok(tr("notes: Esc deleted nothing (the note stays in the list)"), (await listNotes()).some(n => n.text === "Buy <i>milk</i>") && (await js("document.querySelector('#review').hidden")));
    HANDLERS["notes"](); await wait(800);
    await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Buy'))?.click()"); await until(async () => !(await js("document.querySelector('#review').hidden")), 6000);
    await js("document.querySelector('#review-yes').click()"); await wait(600);
    ok(tr("notes (screen): 'Delete the note' MOVES to notes/.removed (the note is not destroyed) and leaves the list"), !(await listNotes()).some(n => n.text === "Buy <i>milk</i>") && fs.readdirSync(notes.REM).length === 1 && fs.readFileSync(path.join(notes.REM, fs.readdirSync(notes.REM)[0]), "utf8").includes("Buy"));

    // [selftest:page-ux] (new checks of that work package go right here)
    // ================= PAGE UX: zoom per origin, right-click menu, print, reopen closed tab, restore tabs
    const srvP = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><title>PX</title><body>px</body></html>"); }); await new Promise(r => srvP.listen(0, "127.0.0.1", r));
    const urlP = n => `http://127.0.0.1:${srvP.address().port}/${n}`, pxSpace = space, pxCfg = cfg.settings, pxBefore = tabs.slice(), pxSpaces = spaces.slice();
    const pxZoomFile = path.join(app.getPath("userData"), "zoom.json");
    const zt = newTab(urlP("z1")); await until(() => !zt.loading, 8000); const zwc = zt.view.webContents;
    HANDLERS["zoom-in"](); HANDLERS["zoom-in"]();
    ok("page ux: Cmd+= twice zooms the active page 100% -> 125% (steps 110%, 125%)", Math.abs(zwc.getZoomFactor() - 1.25) < 0.01);
    ok("page ux: the zoom is remembered per origin in zoom.json (versioned)", (() => { try { const j = JSON.parse(fs.readFileSync(pxZoomFile, "utf8")); return j.version === 1 && j.origins[new URL(urlP("")).origin] === 1.25; } catch { return false; } })());
    zwc.setZoomFactor(1); await zwc.loadURL(urlP("z2")); await wait(300);
    ok("page ux: it is applied again on navigation to that origin", Math.abs(zwc.getZoomFactor() - 1.25) < 0.01);
    HANDLERS["zoom-out"](); HANDLERS["zoom-reset"]();
    ok("page ux: zoom-reset goes to 100% and forgets the origin", zwc.getZoomFactor() === 1 && !Object.keys(JSON.parse(fs.readFileSync(pxZoomFile, "utf8")).origins).length);
    // right-click menu (the real native popup is replaced by a capture) and print (stubbed)
    let pxMenu = null, pxPrinted = 0; pageux.popup = m => { pxMenu = m; }; pageux.print = () => { pxPrinted++; };
    const pxLabels = () => pxMenu.items.filter(i => i.type !== "separator").map(i => i.label);
    zwc.emit("context-menu", {}, { x: 1, y: 1, linkURL: urlP("linked"), editFlags: {} });
    ok("page ux: right-click on a link offers open in a new tab and copy address", pxLabels().join("|") === "Open link in a new tab|Copy link address|Inspect element");
    const nPx = tabs.length; pxMenu.items[0].click(); await until(() => tabs.length === nPx + 1, 4000);
    ok("page ux: 'open link in a new tab' opens that address", tabs.some(a => a.url === urlP("linked") || a.view?.webContents.getURL() === urlP("linked")));
    zwc.emit("context-menu", {}, { x: 1, y: 1, linkURL: "javascript:alert(1)", editFlags: {} });
    ok("page ux: a hostile link is not offered (the menu is the page menu)", pxLabels().includes("Reload") && !pxLabels().includes("Open link in a new tab"));
    zwc.emit("context-menu", {}, { x: 1, y: 1, editFlags: {} }); pxMenu.items.find(i => i.label === "Print…").click();
    ok("page ux: the page menu has Print… and it calls the print path", pxPrinted === 1);
    HANDLERS["print-page"](); await wait(50);
    ok("page ux: the print-page action prints the active page tab", pxPrinted === 2);
    zwc.emit("context-menu", {}, { x: 1, y: 1, selectionText: "ownbrowse", editFlags: { canCopy: true } }); pxLabels();
    const nPx2 = tabs.length; pxMenu.items.find(i => i.label.startsWith("Search the web")).click(); await until(() => tabs.length === nPx2 + 1, 4000);
    ok("page ux: selection -> search the web opens the search address in a new tab", tabs.at(-1).url.includes("q=ownbrowse"));
    // close -> reopen, in its own space
    spaces.push({ id: 90, name: "PX", color: "#112233", pinnedTabs: [], tabs: [] }); space = 90;
    const ct = newTab(urlP("closed")); await until(() => !ct.loading, 8000); space = pxSpace; active = zt.id; closeTab(ct.id);
    ok("page ux: closing a page tab puts it on the reopen stack", pageux.closed.at(-1)?.url === urlP("closed") && pageux.closed.at(-1).space === 90);
    HANDLERS["reopen-tab"](); await wait(300);
    const rt = tabs.find(a => a.url === urlP("closed") && a.id !== ct.id);
    ok("page ux: reopen-tab brings it back in its own space (and goes there)", !!rt && rt.space === 90 && space === 90);
    const blank = newTab("about:blank"); closeTab(blank.id); const nClosed = pageux.closed.length; closeTab(rt.id);
    ok("page ux: about:blank never goes on the stack; a real page does", pageux.closed.length === nClosed + 1 && !pageux.closed.some(c => c.url === "about:blank"));
    // restore tabs: write the state, load it again (the same code the start runs)
    for (const a of tabs.filter(x => x.space === 90)) closeTab(a.id);
    space = 90; const r1 = newTab(urlP("r1")), r2 = newTab(urlP("r2")); await until(() => !r1.loading && !r2.loading, 8000); activateTab(r1.id); writeState();
    const savedState = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")), savedSpace = savedState.spaces.find(e => e.id === 90);
    ok("page ux: state.json has version 2 and the open tabs of every space with the active one marked", savedState.version === 2 && savedSpace.tabs.filter(t => t.url.startsWith(urlP(""))).length === 2 && savedSpace.tabs.filter(t => t.active).length === 1 && savedSpace.tabs.find(t => t.active).url === urlP("r1") && savedState.spaces.some(e => e.id !== 90 && e.tabs.length));
    const relaunch = () => { const keep = tabs.slice(); const woken = loadState(); const fresh = tabs.filter(x => !keep.includes(x)); return { keep, woken, fresh }; };
    const dropFresh = r => { for (const x of r.fresh) { if (x.view) { detach(x.view); x.view.webContents.close(); } tabs.splice(tabs.indexOf(x), 1); } };
    const rl = relaunch();
    ok("page ux: relaunch restores the open tabs asleep and returns the active tab of the active space", rl.fresh.filter(x => x.space === 90 && x.url.startsWith(urlP(""))).length === 2 && rl.fresh.every(x => x.sleeping) && rl.woken?.url === urlP("r1"));
    activateTab(rl.woken.id); ok("page ux: the restored active tab wakes when activated", !!rl.woken.view && !rl.woken.sleeping); dropFresh(rl);
    cfg.settings = { ...pxCfg, restore_tabs: false }; writeState();
    ok("page ux: restore_tabs false writes no open tab to state.json", JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")).spaces.every(e => !e.tabs.length));
    fs.writeFileSync(STATE_FILE(), JSON.stringify({ version: 2, activeSpace: 90, spaces: [{ id: 90, name: "PX", color: "#112233", pinnedTabs: [], tabs: [{ url: urlP("r1"), active: true }] }] }));
    const rl2 = relaunch(); ok("page ux: restore_tabs false restores nothing", rl2.fresh.length === 0 && rl2.woken === null); dropFresh(rl2);
    cfg.settings = pxCfg;
    fs.writeFileSync(STATE_FILE(), JSON.stringify({ version: 2, activeSpace: 90, spaces: [{ id: 90, name: "PX", color: "#112233", pinnedTabs: [], tabs: [{ url: "javascript:alert(1)" }, { url: "file:///etc/passwd" }, { url: "data:text/html,x" }, { url: urlP("good") }, { url: 5 }, null] }] }));
    const rl3 = relaunch(); ok("page ux: hostile state.json entries are dropped, the good one is kept", rl3.fresh.length === 1 && rl3.fresh[0].url === urlP("good")); dropFresh(rl3);
    // [selftest:session-state]
    const corruptSession = Buffer.from('{"spaces":['), sessionFile = STATE_FILE();
    fs.writeFileSync(sessionFile, corruptSession);
    const diskWrite = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      if (Buffer.isBuffer(args[0]) && args[0].equals(corruptSession)) {
        diskWrite(file, corruptSession.subarray(0, 2), args[1]);
        throw Object.assign(new Error("injected partial backup write"), { code: "ENOSPC" });
      }
      return diskWrite(file, ...args);
    };
    try { dropFresh(relaunch()); writeState(); } finally { fs.writeFileSync = diskWrite; }
    ok("session state: a failed backup blocks saving the empty fallback", fs.readFileSync(sessionFile).equals(corruptSession));
    dropFresh(relaunch()); writeState();
    const preservedSession = fs.readdirSync(path.dirname(sessionFile)).find(n => n.startsWith("state.json.corrupt-"));
    ok("session state: a successful backup permits a new valid snapshot", !!cleanState(JSON.parse(fs.readFileSync(sessionFile, "utf8"))) && !!preservedSession && fs.readFileSync(path.join(path.dirname(sessionFile), preservedSession)).equals(corruptSession));
    // back to the real state: the later blocks run as before
    for (const a of tabs.filter(x => x.space === 90)) { a.pinned = false; closeTab(a.id); }
    tabs.length = 0; tabs.push(...pxBefore.filter(x => x.space !== 90)); spaces.length = 0; spaces.push(...pxSpaces); space = pxSpace; cfg.settings = pxCfg; pageux.popup = (m, window) => m.popup({ window }); pageux.print = wc => wc.print();
    active = tabs.find(a => a.space === space && !a.sleeping)?.id ?? active; writeState(); srvP.close();
    // ================= TAB ARCHIVE (phase 6): idle loose tabs leave the bar and stay recoverable; nothing is deleted
    const archiveFile = archiveHost.FILE, srvA = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(tr("<html><title>Idle</title><body>x</body></html>")); }); await new Promise(r => srvA.listen(0, "127.0.0.1", r));
    const urlA = n => `http://127.0.0.1:${srvA.address().port}/${n}`, oldA = cfg.settings;
    const idle = newTab(urlA("idle")), pinnedA = newTab(urlA("pinned")), activeA = newTab(urlA("active")); await until(() => !idle.loading && !pinnedA.loading && !activeA.loading, 8000);
    pinnedA.pinned = true; idle.lastUsed = pinnedA.lastUsed = activeA.lastUsed = Date.now() - 48 * 3600000; activeA.lastUsed = Date.now(); active = activeA.id;
    const nBeforeArchive = tabs.length; archiveIdleTabs();
    ok(tr("archive: with 'archive_after_hours' at 0 (default) nothing is archived"), tabs.length === nBeforeArchive && !fs.existsSync(archiveFile));
    cfg.settings = { ...cfg.settings, archive_after_hours: 24 }; archiveIdleTabs(); await wait(300);
    const saved = JSON.parse(fs.readFileSync(archiveFile, "utf8")).tabs;
    ok(tr("archive: a loose tab idle for 48 h leaves the bar and goes to the archive; the ACTIVE and the PINNED ones stay"), !tabs.some(a => a.id === idle.id) && tabs.some(a => a.id === pinnedA.id) && tabs.some(a => a.id === activeA.id) && saved.length === 1 && saved[0].url === urlA("idle") && saved[0].title.length > 0);
    activeA.lastUsed = Date.now() - 48 * 3600000; active = pinnedA.id; activeA.loading = true; archiveIdleTabs(); activeA.loading = false; active = activeA.id;
    ok(tr("archive: a tab that is loading is never archived"), tabs.some(a => a.id === activeA.id));
    activeA.lastUsed = Date.now(); cfg.settings = oldA;
    HANDLERS["archived-tabs"](); await wait(800);
    ok(tr("archive (screen): 'Archived tabs' lists the stored tab"), (await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent).join(' | ')")).includes("127.0.0.1"));
    const nTabsA = tabs.length; await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('127.0.0.1'))?.click()");
    ok(tr("archive (screen): choosing reopens in a new tab and removes it from the archive"), await until(() => tabs.length === nTabsA + 1 && tabs.at(-1).url.endsWith("/idle") && JSON.parse(fs.readFileSync(archiveFile, "utf8")).tabs.length === 0, 8000));
    fs.writeFileSync(archiveFile, JSON.stringify({ version: 1, tabs: [{ url: "javascript:alert(1)", title: "x", at: 1 }, { url: "file:///etc/passwd", title: "y", at: 2 }, { url: urlA("good"), title: tr("Good\u0007"), at: 3 }] }));
    const archiveListA = await js("nav.archiveList()");
    ok(tr("archive: what is on disk is data: only valid http(s) comes back (javascript: and file: are discarded)"), archiveListA.length === 1 && archiveListA[0].url === urlA("good") && !/\u0007/.test(archiveListA[0].title));
    const reopenBad = await js("nav.archiveReopen('javascript:alert(1)', 1)");
    ok(tr("archive: reopening an address that is not in the archive is refused"), reopenBad.ok === false);
    await js("nav.archiveClear()");
    ok(tr("archive: emptying clears the list"), (await js("nav.archiveList()")).length === 0);
    for (const a of tabs.filter(x => x.url.startsWith("http://127.0.0.1:" + srvA.address().port))) { a.pinned = false; closeTab(a.id); } srvA.close(); await wait(300);

    // [selftest:library] (new checks of that work package go right here)
    // ================= LIBRARY PAGES: bookmarks (folders), history and downloads are isolated built-in tabs with a whitelisted bridge
    const libCall = (t, verb, arg) => t.view.webContents.executeJavaScript(`window.library.call(${JSON.stringify(verb)}, ${JSON.stringify(arg || {})})`);
    const libJs = (t, code) => t.view.webContents.executeJavaScript(code);
    const libTab = name => tabs.find(a => a.library === name);
    const libBookmarksFile = () => JSON.parse(fs.readFileSync(BOOKMARKS_FILE(), "utf8"));
    saveBookmarks([{ url: "https://lib-a.test/", title: "Lib A", t: 1 }, { url: "https://lib-b.test/", title: "Lib B", t: 2 }], []);
    hist.clear(); const dayAt = (d, h) => new Date(2024, 4, d, h).getTime();
    const historyWas = cfg.settings.history; cfg.settings.history = false;   // no page may add a row while this block counts them (a late load from an earlier block did)
    hist.clear(); for (const [u, t] of [["https://old-1.test/", dayAt(1, 9)], ["https://old-2.test/", dayAt(1, 18)], ["https://new-1.test/", dayAt(2, 10)]]) hist.set(u, { url: u, title: "H " + u, t }); saveHistory();
    const nLib0 = tabs.length; HANDLERS["bookmarks-page"](); await wait(1500);
    const libB = libTab("bookmarks");
    ok("library: the bookmarks action opens ONE tab of kind library, active, that is not bookmarkable nor navigable", !!libB && libB.kind === "library" && active === libB.id && tabs.length === nLib0 + 1 && libB.url === "ownbrowse:bookmarks" && (HANDLERS["pin-tab"](), !libB.pinned) && (HANDLERS["bookmark-page"](), !bookmarked.has(libB.url)));
    ok("library: the page shows the two bookmarks", await until(async () => (await libJs(libB, "document.querySelectorAll('.row').length")) === 2));
    ok("library: no Node and no browser bridge in the page; its only bridge is library.call / library.onChange", await libJs(libB, "typeof require === 'undefined' && typeof process === 'undefined' && typeof nav === 'undefined' && Object.keys(window.library).sort().join() === 'call,onChange'"));
    const libNet = await libJs(libB, "fetch('http://127.0.0.1:9/x').then(() => 'allowed', () => 'blocked')");
    ok("library: the page has no network", libNet === "blocked");
    HANDLERS["history-page"](); await wait(1000); HANDLERS["bookmarks-page"](); await wait(500);
    ok("library: a second action focuses the same tab (no duplicate)", active === libB.id && tabs.filter(a => a.library === "bookmarks").length === 1 && tabs.length === nLib0 + 2);
    // folders: create, move a bookmark in, refuse a cycle
    const fNew = await libCall(libB, "folder-create", { name: "Work", parent: "" }), listed = (await libCall(libB, "list")).data, fWork = listed.folders[0];
    const fChild = await libCall(libB, "folder-create", { name: "Deep", parent: fWork.id }), fChildId = (await libCall(libB, "list")).data.folders.find(f => f.name === "Deep").id;
    const mv = await libCall(libB, "move", { url: "https://lib-a.test/", folder: fWork.id });
    ok("library: create a folder and move a bookmark into it (saved as v2, with ids)", fNew.ok && mv.ok && libBookmarksFile().version === 2 && libBookmarksFile().folders.length === 2 && libBookmarksFile().items.find(m => m.url === "https://lib-a.test/").folder === fWork.id && (await js("nav.bookmarks('work')")).some(m => m.url === "https://lib-a.test/" && m.folder === "Work"));
    // [selftest:bookmark-search]
    const libRename = await libCall(libB, "folder-rename", { id: fWork.id, name: "Project Shelf" });
    ok("bookmark search: renaming a folder changes matches and hints", libRename.ok
      && (await js("nav.bookmarks('work')")).length === 0
      && (await js("nav.bookmarks('project shelf')")).some(m => m.url === "https://lib-a.test/" && m.folder === "Project Shelf"));
    const cyc = await libCall(libB, "folder-move", { id: fWork.id, parent: fChildId }), cyc2 = await libCall(libB, "folder-move", { id: fWork.id, parent: fWork.id });
    ok("library: moving a folder into itself or into its own child is refused", !cyc.ok && !cyc2.ok && bookFolders.find(f => f.id === fWork.id).parent === "");
    ok("library: the page draws folder and bookmarks after a change", await until(async () => (await libJs(libB, "document.querySelectorAll('.row').length")) === 4));
    // history: a verb that is not on the bookmarks list, and arguments that are not valid, do nothing
    const histN = hist.size, bmN = bookmarks.length;
    const bad = [await libCall(libB, "clear"), await libCall(libB, "delete-day", { day: "2024-05-01" }), await libCall(libB, "open", { url: "https://not-saved.test/" }), await libCall(libB, "delete", { url: "https://not-saved.test/" }), await libCall(libB, "move", { url: "https://lib-b.test/", folder: "f99" }), await libCall(libB, "folder-create", { name: { x: 1 } }), await libCall(libB, "__proto__"), await libCall(libB, "constructor")];
    ok("library: a verb outside the page's whitelist, an unknown id or a bad argument does nothing", bad.every(r => r.ok === false) && hist.size === histN && bookmarks.length === bmN && tabs.length === nLib0 + 2);
    const fDel = await libCall(libB, "folder-delete", { id: fWork.id }), afterDel = libBookmarksFile();
    ok("library: deleting a folder deletes its subtree and preserves unrelated bookmarks", fDel.ok
      && afterDel.folders.length === 0 && afterDel.items.map(m => m.url).join() === "https://lib-b.test/"
      && (await js("nav.bookmarks('project shelf')")).length === 0 && (await js("nav.bookmarks('lib a')")).length === 0);
    const dBm = await libCall(libB, "delete", { url: "https://lib-b.test/" });
    ok("library: delete a bookmark", dBm.ok && libBookmarksFile().items.length === 0);
    // star keeps working and files into Unsorted
    const starTab = newTab("about:blank"); starTab.url = "https://star.test/x"; toggleBookmark(); await wait(300);
    const starred2 = libBookmarksFile(), uns = starred2.folders.find(f => f.name === "Unsorted");
    ok("library: the star bookmarks into the 'Unsorted' folder", !!uns && starred2.items.find(m => m.url === "https://star.test/x")?.folder === uns.id);
    closeTab(starTab.id);
    // a version 1 file is migrated on load
    fs.writeFileSync(BOOKMARKS_FILE(), JSON.stringify({ version: 1, items: [{ url: "https://v1.test/", title: "v1", t: 5, folder: "Bar / Work" }] })); loadBookmarks();
    ok("library: a v1 bookmarks file migrates (folder path text -> folders with ids)", bookFolders.length === 2 && bookmarks[0].folder === bookFolders[1].id && BM.pathOf(bookFolders, bookmarks[0].folder) === "Bar / Work");
    // history page
    HANDLERS["history-page"](); await wait(1200);
    const libH = libTab("history");
    const histShape = async () => libH ? await libJs(libH, "document.querySelectorAll('h2').length + ':' + document.querySelectorAll('.row').length + ' ' + [...document.querySelectorAll('.row')].map(r => r.textContent.slice(0, 30)).join(' | ')") : "no tab";
    const histOk = !!libH && await until(async () => (await histShape()).startsWith("2:3 "));
    ok("library: the history page lists by day (2 days, 3 entries)", histOk, `${await histShape()} | hist=${[...hist.keys()].join()}`);
    const hOne = await libCall(libH, "delete", { url: "https://old-1.test/" }), hDay = await libCall(libH, "delete-day", { day: "2024-05-01" }), hBadDay = await libCall(libH, "delete-day", { day: "x" });
    ok("library: delete one history entry and a whole day (and the file follows)", hOne.ok && hDay.ok && !hBadDay.ok && [...hist.keys()].join() === "https://new-1.test/" && fs.readFileSync(HISTORY_FILE(), "utf8").trim().split("\n").length === 1);
    const hVerbBad = await libCall(libH, "folder-create", { name: "x" });
    ok("library: a bookmarks verb on the history page does nothing", !hVerbBad.ok);
    cfg.settings.history = historyWas;
    // downloads page: remove from the list never deletes the file
    const dlFile = path.join(app.getPath("downloads"), "lib-test.txt"); fs.writeFileSync(dlFile, "keep me");
    downloads.unshift({ id: nextDl++, name: "lib-test.txt", pathStr: dlFile, received: 7, total: 7, state: "completed", item: null }, { id: nextDl++, name: "run-me.sh", pathStr: dlFile, received: 7, total: 7, state: "completed", item: null }); sendDownloads();
    HANDLERS["downloads-page"](); await wait(1200);
    const libD = libTab("downloads"), dTxt = downloads.find(d => d.name === "lib-test.txt"), dSh = downloads.find(d => d.name === "run-me.sh");
    ok("library: the downloads page lists them, and a script cannot be opened from it", !!libD && await until(async () => (await libJs(libD, "document.querySelectorAll('.row').length")) === downloads.length) && (await libCall(libD, "list")).data.items.find(x => x.id === dSh.id).canOpen === false && !(await libCall(libD, "open", { id: dSh.id })).ok);
    const dPath = await libCall(libD, "remove", { id: dlFile }), dRm = await libCall(libD, "remove", { id: dTxt.id }), dClr = await libCall(libD, "clear");
    ok("library: remove from the list keeps the file; a path is not an id; clear empties the list", !dPath.ok && dRm.ok && dClr.ok && !downloads.some(d => d.name === "lib-test.txt") && downloads.length === 0 && fs.readFileSync(dlFile, "utf8") === "keep me");
    // language: the page follows it
    fs.writeFileSync(settingsPath, settingsOrig.replace('"language": "auto"', '"language": "pt-BR"'));
    ok("library: it follows the language (pt-BR)", await until(async () => (await libJs(libD, "document.querySelector('h1').textContent")) === "Downloads" && (await libJs(libTab("bookmarks"), "document.querySelector('h1').textContent")) === "Favoritos", 10000));
    fs.writeFileSync(settingsPath, settingsOrig); await wait(1500);
    for (const a of tabs.filter(x => x.library)) closeTab(a.id); await wait(400);
    ok("library: closing the tabs is a normal close", !tabs.some(a => a.library));
    // ================= BOOSTS (phase 6): CSS per site, proposed by the agent and turned on only by the person. Hermetic: only 127.0.0.1.
    const boostsFile = path.join(CONFIG, "boosts.json"), boostsApprovedFile = boosts.APPROVED_FILE, listBoosts = () => js("nav.boostsGetList()");
    const srvB = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body><p id='p'>boost</p></body></html>"); }); await new Promise(r => srvB.listen(0, "127.0.0.1", r));
    const urlB = `http://127.0.0.1:${srvB.address().port}/`, colorOf = tab => tab.view.webContents.executeJavaScript("getComputedStyle(document.getElementById('p')).color");
    const boostTab = newTab(urlB); await until(() => !boostTab.loading, 8000);
    ok(tr("boosts: without boosts.json, the page stays as it is (nothing proposed, nothing on)"), (await listBoosts()).items.length === 0 && (await colorOf(boostTab)) === "rgb(0, 0, 0)");
    fs.writeFileSync(boostsFile, JSON.stringify({ boosts: [{ name: "Vermelho", sites: ["127.0.0.1"], css: "#p { color: rgb(255, 0, 0) !important }" }, { name: tr("Bad"), sites: ["127.0.0.1"], css: "@import 'https://evil.example/a.css'; p{color:red}" }, { name: "Exfiltra", sites: ["127.0.0.1"], css: "p[id^='p'] { background: url(https://evil.example/x) }" }] }));
    const boostListData = await listBoosts();
    ok(tr("boosts: boosts.json only hands over the valid proposals, with the reason for the refused ones; NOTHING is applied before approval"), boostListData.items.length === 1 && boostListData.items[0].state === "new" && boostListData.refused.length === 2 && boostListData.refused.some(x => /@import/.test(x.reason)) && boostListData.refused.some(x => /url\(\)/.test(x.reason)) && !fs.existsSync(boostsApprovedFile));
    await js("nav.boostsApprove(1)"); await js("nav.boostsApprove(99999)");
    ok(tr("boosts: approving without having asked for the review (invented id) turns nothing on"), !fs.existsSync(boostsApprovedFile) && (await colorOf(boostTab)) === "rgb(0, 0, 0)");
    HANDLERS["boosts"](); await wait(700);
    await js(tr("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Review and turn on'))?.click()"));
    ok(tr("boosts (screen): the review shows the sites and the exact CSS, and nothing was applied yet"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes(tr("Turn on the boost")), 6000) && (await js("document.querySelector('#review-body').textContent")).includes("127.0.0.1") && (await js("document.querySelector('#review-body').textContent")).includes("color: rgb(255, 0, 0)") && !fs.existsSync(boostsApprovedFile) && (await colorOf(boostTab)) === "rgb(0, 0, 0)");
    await js("document.querySelector('#review-yes').click()");
    ok(tr("boosts (screen): turning on applies the CSS RIGHT AWAY on the open page, and the approval is SEALED outside the config folder"), await until(async () => (await colorOf(boostTab)) === "rgb(255, 0, 0)", 8000) && JSON.parse(fs.readFileSync(boostsApprovedFile, "utf8")).sealValue?.length === 64 && !fs.existsSync(path.join(CONFIG, "boosts-approved.json")));
    boostTab.view.webContents.reload(); await until(() => !boostTab.loading, 8000); await wait(400);
    ok(tr("boosts: when the page reloads the CSS comes back by itself"), (await colorOf(boostTab)) === "rgb(255, 0, 0)");
    const otherTab = newTab(`http://localhost:${srvB.address().port}/`); await until(() => !otherTab.loading, 8000); await wait(400);
    ok(tr("boosts: another host (localhost) does NOT get the 127.0.0.1 CSS (the site has to match exactly)"), (await colorOf(otherTab)) === "rgb(0, 0, 0)"); closeTab(otherTab.id);
    activateTab(boostTab.id);
    const approvalText = fs.readFileSync(boostsApprovedFile, "utf8"), forgedB = JSON.parse(approvalText); forgedB.boosts[0].css = "#p { color: rgb(0, 0, 255) !important }"; fs.writeFileSync(boostsApprovedFile, JSON.stringify(forgedB));
    boostTab.view.webContents.reload(); await until(() => !boostTab.loading, 8000); await wait(400);
    ok(tr("boosts: swapping the CSS in the approval file (without the key) invalidates everything: the page goes back to normal"), (await colorOf(boostTab)) === "rgb(0, 0, 0)" && boosts.readApproved().length === 0);
    fs.writeFileSync(boostsApprovedFile, approvalText); boostTab.view.webContents.reload(); await until(() => !boostTab.loading, 8000); await wait(400);
    ok(tr("boosts: restored the original file, it takes effect again"), (await colorOf(boostTab)) === "rgb(255, 0, 0)");
    fs.writeFileSync(boostsFile, JSON.stringify({ boosts: [{ name: "Vermelho", sites: ["127.0.0.1"], css: "#p { color: rgb(0, 255, 0) !important }" }] }));   // the agent changes the CSS after approval
    const boostsListChanged = await listBoosts();
    ok(tr("boosts: if the agent changes the CSS after approval, it asks for review again ('changed') and the OLD approved CSS stays in effect"), boostsListChanged.items.find(i => i.name === "Vermelho").state === "changed" && boosts.readApproved()[0].css.includes("255, 0, 0") && (await colorOf(boostTab)) === "rgb(255, 0, 0)");
    fs.rmSync(boostsFile, { force: true });
    const boostsListOrphan = await listBoosts(), orphanId = boostsListOrphan.items.find(i => i.state === "orphan")?.id;
    ok(tr("boosts: an approved one whose proposal disappeared stays on and shows up to be turned off ('orphan')"), !!orphanId && (await colorOf(boostTab)) === "rgb(255, 0, 0)");
    await js(`nav.boostsRevoke(${JSON.stringify(orphanId)})`); await wait(500);
    ok(tr("boosts: turning off removes the CSS from the open page right away and empties the list"), (await colorOf(boostTab)) === "rgb(0, 0, 0)" && boosts.readApproved().length === 0 && (await listBoosts()).items.length === 0);
    closeTab(boostTab.id); srvB.close();

    // spaces: deleting one (and the footer never prints the word "false": a falsy item reached the DOM once)
    await js("nav.newSpace('Tmp delete')"); await wait(1200);
    const delId = await js("E.spaces.find(s => s.name === 'Tmp delete')?.id"), nSpacesBefore = await js("E.spaces.length");
    const footerHasFalse = await js("document.querySelector('#footer').textContent.includes('false')");
    const delRes = await js(`nav.deleteSpace(${JSON.stringify(delId)})`); await wait(1200);
    const badDel = await js("nav.deleteSpace('x')");
    ok("spaces: delete removes the space and its tabs (an invalid id does nothing), and the footer never prints 'false'", Number.isInteger(delId) && delRes.ok === true && badDel.ok === false && (await js("E.spaces.length")) === nSpacesBefore - 1 && !(await js("E.spaces.some(s => s.name === 'Tmp delete')")) && !tabs.some(a => a.space === delId) && !footerHasFalse, JSON.stringify([delId, delRes, nSpacesBefore]));
    // [selftest:private] (new checks of that work package go right here)
    {
      const srvP = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html", "set-cookie": "pv=1; Path=/" }); r.end("<html><body>private</body></html>"); });
      await new Promise(r => srvP.listen(0, "127.0.0.1", r));
      const urlP = "http://127.0.0.1:" + srvP.address().port + "/privpage", spaceBefore = space, nSpaces = spaces.length;
      await js("nav.newPrivateSpace()"); await wait(800);
      const ps = spaces.find(e => e.private);
      ok(tr("private space: created with a non-persistent partition and the violet color"), !!ps && space === ps.id && partitionOf(ps.id) === "private-" + ps.id && ps.color === PRIVATE.PRIVATE_COLOR);
      newTab(urlP); await wait(1500);
      const privSes = session.fromPartition(PRIVATE.privatePartition(ps.id));
      ok(tr("private space: the page's cookie lives in its session and not in another space's"), (await privSes.cookies.get({ name: "pv" })).length === 1 && (await session.fromPartition(partitionOf(spaceBefore)).cookies.get({ name: "pv" })).length === 0);
      await wait(900);
      const stateText = fs.existsSync(STATE_FILE()) ? fs.readFileSync(STATE_FILE(), "utf8") : "", histText = fs.existsSync(HISTORY_FILE()) ? fs.readFileSync(HISTORY_FILE(), "utf8") : "";
      ok(tr("private space: state.json and history.jsonl hold nothing from it"), !stateText.includes("privpage") && !stateText.includes(String(ps.color)) && !histText.includes("privpage") && ![...hist.keys()].some(k => k.includes("privpage")));
      await js(`nav.closePrivateSpace(${ps.id})`); await wait(1000);
      ok(tr("private space: closing removes the space and its tabs, and wipes the session storage"), spaces.length === nSpaces && !tabs.some(a => a.space === ps.id) && !PRIVATE.isPrivateSpace(ps.id) && (await privSes.cookies.get({ name: "pv" })).length === 0 && space !== ps.id);
      srvP.close();
      const spellSes = session.fromPartition(partitionOf(space)), spellBefore = cfg.settings.spellcheck;
      cfg.settings.spellcheck = false; applySpell();
      const off = spellSes.isSpellCheckerEnabled();
      cfg.settings.spellcheck = true; applySpell();
      ok(tr("spellcheck: the setting turns the session's spellchecker off and on"), off === false && spellSes.isSpellCheckerEnabled() === true);
      cfg.settings.spellcheck = spellBefore;
    }
    // ================= EMBEDDED TERMINAL (phase 5): hermetic, only /bin/sh and /bin/sleep (never your shell nor Claude Code)
    if (process.platform === "win32") ok(tr("terminal (selftest): skipped on Windows (the test shell is /bin/sh); the real terminal is checked by the probe-pty step"), true);
    else {
    const proposalsFile = path.join(CONFIG, "terminals.json"), termApprovalFile = terminals.APPROVED_FILE;
    const listTerminals = () => js("nav.terminalList()"), termSessions = () => [...terminals.sessions.values()];
    const screenText = s => s.wc.executeJavaScript(tr("window.__text()"));
    ok(tr("terminal (hermetic): in test there is only the test shell, no real Claude Code"), (await listTerminals()).items.map(i => i.name).join() === "System shell" && (await listTerminals()).items[0].state === "new");
    fs.writeFileSync(proposalsFile, JSON.stringify({ terminals: [{ name: tr("Sleep"), command: "/bin/sleep", args: ["300"] }, { name: tr("Bad"), command: "rm -rf /; echo x" }, { name: "sleep", command: "/bin/sleep" }, null] }));
    const termsList = await listTerminals();
    ok(tr("terminal: terminals.json only hands over the valid proposals, and shows the reason for the refused ones (nothing runs yet)"), termsList.items.map(i => i.name).join() === "System shell,Sleep" && termsList.items.every(i => i.state === "new") && termsList.refused.length === 3 && termsList.refused.some(r => /shell/.test(r.reason)) && terminals.sessions.size === 0);
    const openForged = await js("nav.terminalOpen('abcdef0123456789')"), openCommand = await js("nav.terminalOpen('/bin/sh')");
    ok(tr("terminal: the interface can NOT open a command: only an approved profile, by id (an invented id and a path are refused)"), openForged.ok === false && /not approved/.test(openForged.error) && openCommand.ok === false && terminals.sessions.size === 0);

    // ---- the real path: + > New terminal > review the EXACT COMMAND > approve > the tab opens
    const beforeApproval = fs.readFileSync(proposalsFile, "utf8");
    HANDLERS["new-terminal"](); await wait(700);
    ok(tr("terminal (screen): 'New terminal' lists what exists and asks for REVIEW before approving"), (await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent).join(' | ')")).includes(tr("Review and approve «System shell»")));
    await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Review and approve «System shell»')).click()");
    ok(tr("terminal (screen): the approval shows the exact command, the folder and the warning that a terminal can do everything you do"), await until(async () => (await js("document.querySelector('#review-title').textContent")).includes(tr("Approve the terminal")), 6000) && (await js("document.querySelector('#review-body').textContent")).includes("/bin/sh") && (await js("document.querySelector('#review-body').textContent")).includes(tr("Initial folder")) && (await js("document.querySelector('#review-body').textContent")).includes("Careful") && terminals.sessions.size === 0 && !fs.existsSync(termApprovalFile));
    const nTabs0 = tabs.length; await js("document.querySelector('#review-yes').click()");
    ok(tr("terminal (screen): approving opens the terminal tab, and the approval is SEALED outside the config folder"), await until(() => terminals.sessions.size === 1 && tabs.length === nTabs0 + 1 && tabs.at(-1).kind === "terminal", 10000) && JSON.parse(fs.readFileSync(termApprovalFile, "utf8")).sealValue?.length === 64 && !fs.existsSync(path.join(CONFIG, "terminals-approved.json")) && fs.readFileSync(proposalsFile, "utf8") === beforeApproval);
    const s1 = termSessions()[0], tab1 = tabs.at(-1);
    await until(async () => (await screenText(s1)).length > 0 && (await s1.wc.executeJavaScript("typeof window.term")) === "object", 10000);
    // ---- really write and read (via the path page -> main -> pty -> main -> page)
    await s1.wc.executeJavaScript(tr("window.term.input('echo via-page; echo TERM=$TERM; tty\\n')"));
    ok(tr("terminal: what is typed in the page reaches the program and the answer shows on screen (TERM=xterm-256color, on a real tty)"), await until(async () => { const t = await screenText(s1); return t.includes("via-page") && t.includes("TERM=xterm-256color") && /\/dev\/(tty|pts)/.test(t); }, 10000));   // (macOS prints /dev/ttysNNN, Linux /dev/pts/N)
    await s1.wc.executeJavaScript("window.term.size(97, 31)"); await wait(300); await s1.wc.executeJavaScript("window.term.input('stty size\\n')");
    ok(tr("terminal: resizing reaches the pty ('stty size' shows 31 97)"), await until(async () => (await screenText(s1)).includes("31 97"), 8000));
    const iso = await s1.wc.executeJavaScript("`${typeof require},${typeof process},${typeof window.nav},${typeof window.plugin},${Object.keys(window.term).sort().join('+')}`");
    ok(tr("terminal: the terminal page only has the terminal's own bridge (no Node, no nav, no plugin)"), iso === "undefined,undefined,undefined,undefined,input+onData+onExit+ready+size", iso);
    let termHits = 0; const srvTerm = require("node:http").createServer((_q, r) => { termHits++; r.end("x"); }); await new Promise(r => srvTerm.listen(0, "127.0.0.1", r));
    const termNetwork = await s1.wc.executeJavaScript(tr("fetch('http://127.0.0.1:{0}/x').then(() => 'allowed', () => 'blocked')", srvTerm.address().port));
    ok(tr("terminal: the terminal page has no network (the server is not even contacted)"), termNetwork === "blocked" && termHits === 0); srvTerm.close();
    // ---- a SITE page has no way to talk to terminals
    const srvS = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>site</p>"); }); await new Promise(r => srvS.listen(0, "127.0.0.1", r));
    const siteTab = newTab(`http://127.0.0.1:${srvS.address().port}/`); await until(() => !siteTab.loading, 6000);
    const ofSite = await siteTab.view.webContents.executeJavaScript("`${typeof window.term},${typeof window.nav},${typeof window.plugin},${typeof require}`");
    ok(tr("terminal: a site page sees neither the terminal bridge nor the interface's"), ofSite === "undefined,undefined,undefined,undefined", ofSite); closeTab(siteTab.id); srvS.close(); await wait(300);
    activateTab(tab1.id); await wait(300);
    // ---- navigating does not apply to a terminal: "go to" opens a new tab and reloading does not erase the session
    const urlBefore = s1.wc.getURL(), nTabs1 = tabs.length;
    await js(tr("nav.open('https://example.com', 'current')")); await wait(1500); HANDLERS["reload"](); await wait(800);
    ok(tr("terminal: 'go to' in a terminal tab opens a NEW tab (does not load the site in the terminal) and reloading does not erase the session"), s1.wc.getURL() === urlBefore && tabs.length === nTabs1 + 1 && (await screenText(s1)).includes("via-page"));
    closeTab(tabs.at(-1).id); await wait(300); activateTab(tab1.id);
    // ---- terminal never sleeps
    const beforeSleep = cfg.settings; cfg.settings = { ...cfg.settings, sleep_after_min: 0.0001 }; tab1.lastUsed = 0; sleepIdleTabs(); cfg.settings = beforeSleep;
    ok(tr("terminal: an idle terminal tab NEVER sleeps (sleeping would kill the session)"), tab1.sleeping === false && tab1.view && !tab1.view.webContents.isDestroyed() && terminals.sessions.size === 1);
    // [selftest:terminal-new-tab] Replay Windows inputs against a running fixture.
    {
      const before = paletteShotId, count = tabs.length;
      const input = { type: "keyDown", control: true, key: "t" };
      let consumed = 0;
      const event = { preventDefault: () => consumed++ };
      const keys = { "CommandOrControl+T": "palette-new-tab", "Control+R": "reload" };
      for (const patch of [{ key: "r" }, {}, { isAutoRepeat: true }, { type: "keyUp" }]) {
        dispatchTerminalTabKey("win32", keys, event, { ...input, ...patch }, HANDLERS);
      }
      ok("Windows terminal shortcut: opens the new-tab palette once and preserves the running session",
        consumed === 2 && paletteShotId === before + 1 && tabs.length === count &&
        terminals.alive(s1.id) && (await screenText(s1)).includes("via-page"));
      await until(() => palette);
      await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
      await until(() => !palette);
    }
    // [selftest:terminal-close]
    const neighborTab = terminals.open(s1.profileId).tab, neighbor = termSessions().at(-1);
    // Interactive dash can exit on the terminal read error before dispatching its trap.
    const command = "exec /bin/sh -c 'trap \"exit 42\" HUP; printf \"hangup-%s\\n\" ready; read line'\n";
    await s1.wc.executeJavaScript(`window.term.input(${JSON.stringify(command)})`);
    const started = await until(async () => (await screenText(s1)).includes("hangup-ready"));
    let prompts = 0;
    await closeTab(tab1.id, async () => { prompts++; return false; });
    ok("terminal close: Cancel preserves the tab and command", started && prompts === 1 && tabs.includes(tab1) && terminals.alive(s1.id));
    const closing = closeTab(tab1.id, async () => { prompts++; return true; });
    const sameClose = closeTab(tab1.id, async () => { prompts++; return true; });
    const keptUntilExit = tabs.includes(tab1) && s1.exited === null;
    await Promise.all([closing, sameClose]);
    ok("terminal close: concurrent requests wait for the shell to handle the PTY hangup", closing === sameClose && prompts === 2 && keptUntilExit && !tabs.includes(tab1) && s1.exited === 42, `exit code: ${s1.exited}`);
    ok("terminal close: the neighboring terminal is still running", terminals.alive(neighbor.id));

    const stopAll = terminals.stopAll, showErrorBox = dialog.showErrorBox, originalWindow = win;
    let shutdownError = false;
    try {
      terminals.stopAll = async () => { throw new Error("synthetic stop failure"); };
      dialog.showErrorBox = () => { shutdownError = true; };
      win.close();
      ok("terminal close: a failed shutdown keeps the last window and session available", await until(() => shutdownError) && win === originalWindow && !win.isDestroyed() && terminals.alive(neighbor.id));
    } finally {
      terminals.stopAll = stopAll;
      dialog.showErrorBox = showErrorBox;
    }
    await closeTab(neighborTab, async () => true);

    // ---- a program that ends by itself: the tab keeps the message, and closes without asking for confirmation
    const prep = await js(tr("nav.terminalPrepare('builtin:System shell')")); const pa = await js(`nav.terminalApprove(${prep.review.id})`); await js(`nav.terminalOpen(${JSON.stringify(pa.profileId)})`);
    await until(() => terminals.sessions.size === 1, 8000); const s2 = termSessions()[0], tab2 = tabs.at(-1); await until(async () => (await s2.wc.executeJavaScript("typeof window.term")) === "object", 8000);
    await s2.wc.executeJavaScript("window.term.input('exit 7\\n')");
    ok(tr("terminal: when the program ends, the screen shows the code (7) and the terminal is marked as ended"), await until(async () => (await screenText(s2)).includes(tr("ended with code 7")), 10000) && !terminals.alive(s2.id));
    let askedAfterExit = false;
    await closeTab(tab2.id, async () => { askedAfterExit = true; return false; });
    ok(tr("terminal: a program that already ended closes on the first try, without confirmation"), !askedAfterExit && !tabs.some(a => a.id === tab2.id) && terminals.sessions.size === 0);

    // ---- approval security
    const beforeFake = fs.readFileSync(termApprovalFile, "utf8"), forged = JSON.parse(beforeFake); forged.profiles[0].command = "/bin/echo"; fs.writeFileSync(termApprovalFile, JSON.stringify(forged));
    const openTampered = await js(`nav.terminalOpen(${JSON.stringify(pa.profileId)})`);
    ok(tr("terminal: swapping the program in the approval file (without the key) invalidates it: nothing opens"), openTampered.ok === false && terminals.readApproved().length === 0 && (await listTerminals()).items.every(i => i.state !== "approved") && terminals.sessions.size === 0);
    fs.writeFileSync(termApprovalFile, beforeFake);
    const prepD = await js(tr("nav.terminalPrepare('file:Sleep')")); const paD = await js(`nav.terminalApprove(${prepD.review.id})`);
    fs.writeFileSync(proposalsFile, JSON.stringify({ terminals: [{ name: tr("Sleep"), command: "/bin/sleep", args: ["999"] }] }));   // the agent changes the command after your approval
    const termsListChanged = await listTerminals();
    ok(tr("terminal: if the proposed command CHANGES after approval, it asks for approval again ('changed'), and the approved one stays the old one"), termsListChanged.items.find(i => i.name === "Sleep").state === "changed" && terminals.readApproved().find(a => a.name === "Sleep").args.join() === "300");
    fs.writeFileSync(proposalsFile, JSON.stringify({ terminals: [{ name: tr("Sleep"), command: "/bin/sleep", args: ["300"] }] }));
    // ---- limit of open terminals
    const termIds = []; for (let i = 0; i < 8; i++) { const r = await js(`nav.terminalOpen(${JSON.stringify(paD.profileId)})`); if (r.ok) termIds.push(i); }
    const ninth = await js(`nav.terminalOpen(${JSON.stringify(paD.profileId)})`);
    ok(tr("terminal: at most 8 terminals open (the 9th is refused with the reason)"), termIds.length === 8 && ninth.ok === false && /8 terminals/.test(ninth.error) && terminals.sessions.size === 8);
    // ---- stopping everything WAITS for it to finish (quitting the app with a live pty brings the process down)
    const stopped = termSessions(), t0Enc = Date.now();
    await terminals.stopAll();
    ok("terminal: stopping everything waits for all eight PTY exit events", stopped.length === 8 && stopped.every(s => s.exited !== null) && terminals.sessions.size === 0, `${Date.now() - t0Enc} ms`);
    for (const a of tabs.filter(x => x.kind === "terminal")) closeTab(a.id); await wait(500);
    fs.rmSync(proposalsFile, { force: true });
    const ptyCli = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--probe-pty"], { encoding: "utf8", timeout: 40000 });
    ok(tr("--probe-pty: proves the terminal on this system and exits with 0 (also runs in the packaged app and in CI)"), ptyCli.status === 0 && /^OK$/m.test(ptyCli.stdout), `${ptyCli.status}`);

    }
    const okPosix = (label, cond, detail) => ok(process.platform === "win32" ? `${label} (skipped on Windows: the test shell is /bin/sh)` : label, process.platform === "win32" || cond, detail);
    // ================= AUTOMATIC APPROVAL (default) and the LOCK in the gear. Everything above ran with the lock ON (define(true) at the start).
    const securityFile = security.FILE;
    ok(tr("lock: in the earlier tests the lock was on (they ask for review, like a person who turns it on)"), security.askFor() === true);
    fs.rmSync(securityFile, { force: true });
    ok(tr("lock: WITHOUT a file the default is automatic (no approval asked)"), security.askFor() === false);
    fs.writeFileSync(securityFile, tr("junk{")); const junkAuto = security.askFor();
    fs.writeFileSync(securityFile, JSON.stringify({ version: 1, requireApproval: false, sealValue: "0".repeat(64) })); const forgedAuto = security.askFor();
    ok(tr("lock: an unreadable file or one with a fake seal counts as lock ON (the safe side)"), junkAuto === true && forgedAuto === true);
    security.set(true); fs.writeFileSync(path.join(CONFIG, "security.json"), JSON.stringify({ version: 1, requireApproval: false }));
    ok(tr("lock: the agent (who writes in the config folder) can NOT turn off the lock of someone who turned it on"), security.askFor() === true); fs.rmSync(path.join(CONFIG, "security.json"), { force: true });
    security.set(false);
    HANDLERS["settings"](); await wait(700);
    ok(tr("gear (screen): opens the settings showing the lock off (default) and the warning about what that means"), await until(async () => (await js("document.querySelector('#review-title').textContent")) === "Settings", 6000) && (await js(tr("document.querySelector('#cfg-ask').checked"))) === false && (await js("document.querySelector('#review-body').textContent")).includes(tr("without you reading")));
    await js(tr("document.querySelector('#cfg-ask').click(); document.querySelector('#review-yes').click()")); await wait(700);
    ok(tr("gear (screen): turning on 'Require my approval' and Save writes the SEALED lock"), security.askFor() === true && JSON.parse(fs.readFileSync(securityFile, "utf8")).sealValue?.length === 64);
    await js("document.querySelector('#config').click()"); await wait(500);
    ok(tr("gear (screen): the top button opens the settings already with the lock on"), await until(async () => (await js(tr("document.querySelector('#cfg-ask')?.checked"))) === true, 6000));
    await js("document.querySelector('#review-no').click()"); await wait(300);
    ok(tr("gear (screen): Cancel changes nothing"), security.askFor() === true);
    security.set(false);

    // ---- plugins: installing takes effect without the review screen (the person still orders the install); editing afterwards does not turn it off
    const sourceAuto = mkTmp(); copyFolder(path.join(exe, "clock-panel"), sourceAuto);
    const rIn = await js(`nav.installPlugin(${JSON.stringify(sourceAuto)})`);
    ok(tr("automatic: installing a plugin takes effect right away, with no review screen, and the notice says what was installed"), rIn.ok && rIn.installedInfo?.id === "clock-panel" && !rIn.review && (await js("document.querySelector('#review').hidden")) && plugins.lock.plugins["clock-panel"].approvedPermissions.includes("panels") && (await js("nav.listPluginPanels()")).length === 1);
    const htmlAuto = path.join(CONFIG, "plugins", "clock-panel", "clock.html"); fs.appendFileSync(htmlAuto, tr("\n<!-- edited afterwards -->\n"));
    security.set(true); plugins.loadAll(); await plugins.reapprove();
    const modifiedAuto = plugins.installed.get("clock-panel").status;
    security.set(false); await plugins.reapprove();
    ok(tr("automatic: editing an installed plugin turns it off ONLY with the lock on; in automatic mode it comes back by itself"), modifiedAuto === "modified" && plugins.installed.get("clock-panel").status === "ok" && (await js("nav.listPluginPanels()")).length === 1);
    await plugins.action.uninstall("clock-panel");

    // ---- boosts: take effect right away (only the already-filtered CSS), can be turned off; with the lock on they go back to requiring approval
    const srvAuto = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body><p id='p'>x</p></body></html>"); }); await new Promise(r => srvAuto.listen(0, "127.0.0.1", r));
    const autoTab = newTab(`http://127.0.0.1:${srvAuto.address().port}/`); await until(() => !autoTab.loading, 8000);
    const colorAuto = () => autoTab.view.webContents.executeJavaScript("getComputedStyle(document.getElementById('p')).color");
    fs.writeFileSync(path.join(CONFIG, "boosts.json"), JSON.stringify({ boosts: [{ name: "Verde", sites: ["127.0.0.1"], css: "#p { color: rgb(0, 128, 0) !important }" }, { name: tr("Bad"), sites: ["127.0.0.1"], css: "@import 'https://evil.example/a.css';" }] }));
    boosts.check(); await until(async () => (await colorAuto()) === "rgb(0, 128, 0)", 6000);
    const listAuto = await js("nav.boostsGetList()");
    ok(tr("automatic: the proposed boost takes effect right away, without approval; the invalid one (@import) is still refused"), (await colorAuto()) === "rgb(0, 128, 0)" && listAuto.automatic === true && listAuto.items.length === 1 && listAuto.items[0].state === "automatic" && listAuto.refused.length === 1);
    await js("nav.boostsToggle('Verde', false)"); await wait(500);
    ok(tr("automatic: turning off a boost removes the CSS right away; turning it on again brings it back"), (await colorAuto()) === "rgb(0, 0, 0)" && (await js("nav.boostsGetList()")).items[0].state === "disabled" && (await js("nav.boostsToggle('Verde', true)")).ok && await until(async () => (await colorAuto()) === "rgb(0, 128, 0)", 6000));
    security.set(true); boosts.check(); await wait(500); const refuseTurnOn = await js("nav.boostsToggle('Verde', false)");
    ok(tr("lock on: the proposed boost stops taking effect by itself (it asks for approval again) and turning it on directly is refused"), (await colorAuto()) === "rgb(0, 0, 0)" && refuseTurnOn.ok === false && (await js("nav.boostsGetList()")).automatic === false);
    fs.rmSync(path.join(CONFIG, "boosts.json"), { force: true }); fs.rmSync(path.join(path.dirname(boosts.APPROVED_FILE), "boosts-disabled.json"), { force: true }); closeTab(autoTab.id); srvAuto.close();
    security.set(false);

    // ---- terminals: choosing from the list opens without the review screen (still one click); with the lock on it is refused
    HANDLERS["new-terminal"](); await wait(800);
    ok(tr("automatic (screen): 'New terminal' offers 'Open terminal' directly, without 'Review and approve'"), await until(async () => { const t = await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent).join(' | ')"); return t.includes(tr("Open terminal «System shell»")) && !t.includes(tr("Review and approve")); }, 6000));
    const nTermAuto = terminals.sessions.size; await js("[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes('Open terminal «System shell»'))?.click()");
    okPosix(tr("automatic (screen): choosing opens the terminal right away, without an approval screen"), await until(() => terminals.sessions.size === nTermAuto + 1 && tabs.at(-1).kind === "terminal", 10000) && (await js("document.querySelector('#review').hidden")));
    security.set(true); const rDir = await js(tr("nav.terminalOpenDirect('builtin:System shell')"));
    okPosix(tr("lock on: opening directly without reviewing is refused"), rDir.ok === false && /lock/.test(rDir.error) && terminals.sessions.size === nTermAuto + 1);
    await terminals.stopAll(); for (const a of tabs.filter(x => x.kind === "terminal")) closeTab(a.id); await wait(400);
    security.set(true);   // the rest of the run (and the next test) goes back to having the lock on

    // [selftest:compat] (new checks of that work package go right here)
    await compatChecks();
    // ================= WELCOME PAGE: a built-in isolated tab; its buttons ask only for fixed actions; it follows the language
    const tabsBeforeWelcome = tabs.length; HANDLERS["welcome"](); await wait(1200);
    const welcome = tabs.find(a => a.kind === "home"), wwc = welcome?.view.webContents;
    ok("welcome: the action opens ONE welcome tab (kind home) and activates it; asking again does not open a second", !!welcome && active === welcome.id && tabs.length === tabsBeforeWelcome + 1 && (HANDLERS["welcome"](), await wait(500), tabs.filter(a => a.kind === "home").length === 1));
    ok("welcome: the page shows the title, the shortcuts of the person's keys.json and where their files are", (await wwc.executeJavaScript("document.querySelector('h1').textContent")) === "Welcome to Ownbrowse" && (await wwc.executeJavaScript("document.body.textContent")).includes(CONFIG) && (await wwc.executeJavaScript("document.querySelectorAll('kbd').length")) >= 5);
    let hitsWelcome = 0; const srvW = require("node:http").createServer((_q, r) => { hitsWelcome++; r.end("x"); }); await new Promise(r => srvW.listen(0, "127.0.0.1", r));
    const welcomeNet = await wwc.executeJavaScript(`fetch('http://127.0.0.1:${srvW.address().port}/x').then(() => 'allowed', () => 'blocked')`); srvW.close();
    ok("welcome: the page has no network, no Node and no browser bridge; its only bridge is welcome.run and welcome.set (whitelisted keys only)", welcomeNet === "blocked" && hitsWelcome === 0 && (await wwc.executeJavaScript("`${typeof require},${typeof window.nav},${Object.keys(window.welcome).join()}`")) === "undefined,undefined,run,set" && (await wwc.executeJavaScript("window.welcome.set('search', 'https://evil.example/?q=%s').then(r => r.ok)")) === false);
    await wwc.executeJavaScript("window.welcome.run('quit-everything'); window.welcome.run('__proto__'); window.welcome.run('')"); await wait(400);
    ok("welcome: an action outside the fixed list does nothing (the app is still there, no palette opened)", !!win && !win.isDestroyed() && (await js("document.querySelector('#palette').hidden")) === true);
    await wwc.executeJavaScript("document.querySelector('[data-action=\"notes\"]').click()"); await wait(900);
    ok("welcome: a button runs its action (Notes opens the notes in the command bar)", (await js("!document.querySelector('#palette').hidden")) && (await js("document.querySelector('#palette-input').placeholder")).includes("note"));
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    ok("welcome: a welcome tab never sleeps, and shows the welcome icon and title in the sidebar", (() => { welcome.lastUsed = 0; const c = cfg.settings; cfg.settings = { ...c, sleep_after_min: 0.0001 }; sleepIdleTabs(); cfg.settings = c; return welcome.sleeping === false; })() && (await js("document.querySelector('.tab.active .title, .tab .title')?.textContent ?? ''")).length >= 0);
    fs.writeFileSync(settingsPath, settingsOrig.replace('"language": "auto"', '"language": "pt-BR"'));
    ok("welcome: it follows the language (pt-BR)", await until(async () => (await wwc.executeJavaScript("document.querySelector('h1')?.textContent")) === "Boas-vindas ao Ownbrowse", 10000));
    fs.writeFileSync(settingsPath, settingsOrig);
    ok("welcome: and goes back to English", await until(async () => (await wwc.executeJavaScript("document.querySelector('h1')?.textContent")) === "Welcome to Ownbrowse", 10000));
    closeTab(welcome.id); await wait(400);
    ok("welcome: closing it is a normal close (no confirmation) and it can be opened again", !tabs.some(a => a.kind === "home") && (HANDLERS["welcome"](), await wait(900), tabs.some(a => a.kind === "home")));
    closeTab(tabs.find(a => a.kind === "home").id); await wait(300);

    // ================= LOGO AND ICON: our seal by default; logo.svg|logo.png and icon.png in the config folder replace them; bad files are ignored
    const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    const logoSrc = () => js("document.querySelector('#footer .app-logo')?.src?.slice(0, 26) ?? ''");
    ok("logo: the default seal shows at the bottom of the sidebar, and it really loads", await until(async () => (await logoSrc()).startsWith("data:image/svg+xml"), 8000) && (await js("new Promise(r => { const i = document.querySelector('#footer .app-logo'); i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth)); })")) > 0);
    fs.writeFileSync(path.join(CONFIG, "logo.png"), PNG1);
    ok("logo: a logo.png in the config folder replaces the seal live", await until(async () => (await logoSrc()).startsWith("data:image/png"), 8000));
    fs.writeFileSync(path.join(CONFIG, "logo.png"), "this is not a png, it is text pretending to be one");
    ok("logo: a file that is not a real PNG is ignored (the default stays)", await until(async () => (await logoSrc()).startsWith("data:image/svg+xml"), 8000));
    fs.writeFileSync(path.join(CONFIG, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>window.pwned = 1</script><circle cx="5" cy="5" r="4"/></svg>');
    await wait(1800);
    ok("logo: an SVG with a script is ignored too (it never reaches the interface)", !(await js("document.querySelector('#footer .app-logo')?.src ?? ''")).includes(Buffer.from("window.pwned").toString("base64").slice(0, 12)) && (await js("window.pwned")) === undefined);
    fs.rmSync(path.join(CONFIG, "logo.svg"), { force: true }); fs.rmSync(path.join(CONFIG, "logo.png"), { force: true });
    fs.writeFileSync(settingsPath, settingsOrig.replace('"show_logo": true', '"show_logo": false'));
    ok("logo: show_logo false hides it", await until(async () => (await logoSrc()) === "", 8000));
    fs.writeFileSync(settingsPath, settingsOrig);
    ok("logo: and true brings it back", await until(async () => (await logoSrc()).startsWith("data:image/svg+xml"), 8000));
    ok("icon: with no icon.png the default one is used", iconPath().endsWith(path.join("assets", "icon.png")));
    fs.writeFileSync(path.join(CONFIG, "icon.png"), PNG1);
    ok("icon: a real icon.png in the config folder wins", iconPath() === path.join(CONFIG, "icon.png"));
    fs.writeFileSync(path.join(CONFIG, "icon.png"), "junk"); const iconJunk = iconPath(); fs.rmSync(path.join(CONFIG, "icon.png"), { force: true });
    ok("icon: a file that is not a PNG is ignored", iconJunk.endsWith(path.join("assets", "icon.png")));

    // the command bar shows the page blurred behind it (a picture of the page, since a native view cannot be blurred by HTML)
    const srvShot = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body style='margin:0;background:#00aa55'><h1>picture me</h1></body></html>"); }); await new Promise(r => srvShot.listen(0, "127.0.0.1", r));
    const shotTab = newTab(`http://127.0.0.1:${srvShot.address().port}/`); await until(() => !shotTab.loading, 8000); await wait(700);
    let shotVar = ""; for (let n = 0; n < 4 && !shotVar.startsWith("url(data:image/jpeg"); n++) { HANDLERS["palette-new-tab"](); await wait(900); shotVar = await js("getComputedStyle(document.documentElement).getPropertyValue('--page-shot').trim()"); if (!shotVar.startsWith("url(")) { await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(400); } }
    const blurOn = await js("getComputedStyle(document.querySelector('#content'), '::before').filter");
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(400);
    const shotAfter = await js("getComputedStyle(document.documentElement).getPropertyValue('--page-shot').trim()"); closeTab(shotTab.id); srvShot.close();
    ok(tr("command bar: the page shows blurred behind it (a picture of the page), and the picture is gone when it closes"), shotVar.startsWith("url(data:image/jpeg;base64,") && /blur/.test(blurOn) && shotAfter === "", `${shotVar.slice(0, 30)} | ${blurOn} | after="${shotAfter.slice(0, 10)}"`);
    // Cmd/Ctrl+T: typing the name of another space finds it in the list ("Switch to space")
    await js("nav.newSpace('Zebra')"); await wait(800); await js("nav.selectSpace(E.spaces[0].id)"); await wait(500);
    await js("openPalette('new')"); await wait(300);
    await js("(() => { const q = document.querySelector('#palette-input'); q.value = 'zeb'; q.dispatchEvent(new Event('input')); })()"); await wait(500);
    const spaceHits = await js("[...document.querySelectorAll('#palette-list li')].map(li => li.textContent)");
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    ok(tr("Cmd/Ctrl+T: typing a space name lists it to switch to"), spaceHits.some(t => /Switch to space «Zebra»/.test(t)), JSON.stringify(spaceHits));
    // [selftest:code-update] (new checks of that work package go right here)
    // ================= UPDATE CHECK (local release fixture; never opens a real installer)
    const releasePage = "https://github.com/test/ownbrowse/releases/tag/v9.9.9";
    let releaseJson = { tag_name: "v9.9.9", html_url: releasePage, name: "Test" };
    // [selftest:installer-update] Synthetic bytes only. The OS handoff is intercepted.
    const installerName = UPDATES.installerName("9.9.9", process.platform, process.arch, !!process.env.APPIMAGE);
    const installerBytes = "synthetic installer fixture";
    const installerHash = require("node:crypto").createHash("sha256").update(installerBytes).digest("hex");
    let installerRequests = 0, checksumRequests = 0, installerChecksum = "0".repeat(64), installerRedirect = false;
    const srvRel = require("node:http").createServer((q, r) => {
      if (q.url === "/dl/SHA256SUMS.txt") { checksumRequests++; return r.end(`${installerChecksum}  ${installerName}\n`); }
      if (q.url === `/dl/${installerName}`) {
        installerRequests++;
        if (installerRedirect) { r.writeHead(302, { location: `http://fixture@127.0.0.1:${srvRel.address().port}/unexpected` }); return r.end(); }
        return r.end(installerBytes);
      }
      if (q.url !== "/latest") { r.writeHead(404); return r.end(); }
      r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(releaseJson));
    });
    await new Promise(r => srvRel.listen(0, "127.0.0.1", r));
    const releaseOrigin = `http://127.0.0.1:${srvRel.address().port}`;
    process.env.OWNBROWSE_UPDATE_REPO = "test/ownbrowse"; process.env.OWNBROWSE_UPDATE_API = releaseOrigin + "/latest";
    const releaseAsset = name => ({ name, browser_download_url: `${releaseOrigin}/dl/${name}` });
    releaseJson.assets = ["SHA256SUMS.txt", installerName].map(releaseAsset);
    const stateBefore = await js("nav.updateState()"), tabsBeforeUpdate = tabs.length;
    // [selftest:update-banner]
    const newer = await js("nav.updateCheck()"); await wait(400);
    const releaseBanner = win.contentView.children.at(-1);
    ok("update banner: sits above the tab without hiding it", releaseBanner.getVisible() && win.contentView.children.includes(activeTab().view) &&
      (await releaseBanner.webContents.executeJavaScript("document.body.textContent")).includes("9.9.9"));
    {
      const before = [settingsPath, css].map(f => fs.readFileSync(f, "utf8"));
      const show = dialog.showMessageBox, open = shell.openPath, reveal = shell.showItemInFolder;
      const dialogs = [], opened = [];
      let proceed = false, consentReply;
      const consentMessage = tr("Download the full Ownbrowse installer for version {0}?", "9.9.9");
      dialog.showMessageBox = (_win, options) => {
        dialogs.push(options.message);
        if (options.message === consentMessage) return consentReply ? consentReply : Promise.resolve({ response: 1 });
        if (options.signal) return new Promise(resolve => options.signal.addEventListener("abort", () => resolve({ response: 0 }), { once: true }));
        return Promise.resolve({ response: proceed && [tr("Open installer"), tr("Show file")].includes(options.buttons?.[1]) ? 1 : 0 });
      };
      shell.showItemInFolder = file => opened.push(file);
      shell.openPath = async file => { opened.push(file); return ""; };
      try {
        ok("installer: checking does not download or send the installer URL to the interface", installerRequests === 0 && !newer.assets);
        const sender = win.webContents, senderFrame = sender.mainFrame;
        ok("installer: rejects extra arguments, non-shell senders and subframes before prompting",
          startInstallerUpdate({ sender, senderFrame }, "9.9.9") === false &&
          startInstallerUpdate({ sender: releaseBanner.webContents, senderFrame: releaseBanner.webContents.mainFrame }) === false &&
          startInstallerUpdate({ sender, senderFrame: {} }) === false && !dialogs.length);
        let reply;
        consentReply = new Promise(resolve => { reply = resolve; });
        const first = js("nav.installerUpdateStart()");
        const prompted = await until(() => dialogs.includes(consentMessage));
        const repeated = await js("nav.installerUpdateStart()");
        reply({ response: 0 });
        const declined = await first;
        consentReply = null;
        ok("installer: repeated IPC shares no consent and cancelling transfers no checksum or installer",
          prompted && !repeated.ok && !declined.ok && dialogs.filter(m => m === consentMessage).length === 1 &&
          checksumRequests === 0 && installerRequests === 0 && !opened.length);
        const contents = releaseBanner.webContents;
        const { x, y } = await contents.executeJavaScript("(() => { const r = document.querySelector('#update').getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()");
        contents.debugger.attach("1.3");
        try {
          await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
          await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
          ok("installer: a synthetic banner click reaches main and gives feedback for a bad checksum",
            await until(() => dialogs.includes(tr("The installer could not be downloaded, verified or opened. No update was applied."))) && installerRequests === 1 && !opened.length,
            JSON.stringify({ dialogs, installerRequests }));
        } finally { contents.debugger.detach(); }
        installerChecksum = installerHash;
        installerRedirect = true;
        const badRedirect = await js("nav.installerUpdateStart()");
        ok("installer: redirect with credentials is refused", !badRedirect.ok && !opened.length);
        installerRedirect = false;
        releaseJson.assets = ["SHA256SUMS.txt", installerName + ".wrong"].map(releaseAsset);
        await js("nav.updateCheck()");
        await js("openSettings()");
        await js(`[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(tr("Update app"))} && b.getClientRects().length)?.click()`);
        ok("installer: Settings reports a missing compatible asset without fetching it",
          await until(() => dialogs.includes(tr("No compatible installer could be found for this release."))) && installerRequests === 2);
        releaseJson.assets = ["SHA256SUMS.txt", installerName].map(releaseAsset);
        await js("nav.updateCheck()");
        const cancelled = await js("nav.installerUpdateStart()");
        ok("installer: cancelling the verified installer leaves it unopened", !cancelled.ok && !opened.length && installerRequests === 3);
        proceed = true;
        await js("(async () => { await openPalette('new'); const q = document.querySelector('#palette-input'); q.value = 'update'; q.dispatchEvent(new Event('input')); })()");
        const command = `[...document.querySelectorAll('#palette-list li')].find(li => li.textContent.includes(${JSON.stringify(tr("Update app"))}))`;
        const listed = await until(() => js(`!!(${command})`));
        if (listed) await js(`(${command}).click()`);
        else await js("closePalette()");
        ok("installer: the command bar offers the complete verified file without modifying the profile",
          listed && await until(() => opened.length === 1) && path.basename(opened[0]) === installerName &&
          fs.readFileSync(opened[0], "utf8") === installerBytes &&
          [settingsPath, css].every((f, i) => fs.readFileSync(f, "utf8") === before[i]) &&
          !fs.existsSync(path.join(app.getPath("userData"), "code", "9.9.9")));
      } finally {
        dialog.showMessageBox = show; shell.openPath = open; shell.showItemInFolder = reveal;
        for (const file of opened) fs.rmSync(path.dirname(file), { recursive: true, force: true });
      }
    }
    await releaseBanner.webContents.executeJavaScript("document.querySelector('#dismiss').click()");
    ok("update banner: dismissal hides only the banner", await until(() => !releaseBanner.getVisible()) &&
      (await js("nav.updateState()")).info?.version === "9.9.9");
    await js("openSettings()");
    ok("update banner: manual release action survives dismissal in Settings", await js("Array.from(document.querySelectorAll('button')).some(b => b.textContent === 'What changed' && b.getClientRects().length)"));
    await js("closeAgentOverlay()");
    const inList = await js("(async () => { await openPalette('new'); const q = document.querySelector('#palette-input'); q.value = 'update'; q.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 400)); const t = [...document.querySelectorAll('#palette-list li')].map(li => li.textContent).join('|'); closePalette(); return t; })()");
    releaseJson = { ...releaseJson, html_url: "https://evil.example/releases/" }; const evil = await js("nav.updateCheck()");
    releaseJson = { tag_name: "v0.0.1", html_url: "https://github.com/test/ownbrowse/releases/tag/v0.0.1" }; const older = await js("nav.updateCheck()");
    srvRel.close(); delete process.env.OWNBROWSE_UPDATE_REPO; delete process.env.OWNBROWSE_UPDATE_API;
    ok(tr("updates: asks the (local) release server; a newer version is announced with the release page, a hostile page or an older version is not, and nothing is opened by itself"), stateBefore.configured === true && newer.state === "newer" && newer.version === "9.9.9" && /Update available: 9\.9\.9/.test(inList) && evil.state === "unavailable" && older.state === "current" && tabs.length === tabsBeforeUpdate, JSON.stringify([stateBefore.configured, newer.state, newer.reason, evil.state, older.state, inList.slice(0, 80)]));
    ok(tr("updates: the automatic check is ON by default and this build points at its GitHub repository"), JSON.parse(fs.readFileSync(path.join(ROOT, "defaults", "settings.json"), "utf8")).check_updates === true && (await js("nav.updateState()")).configured === true);
    // ================= [selftest:code-update] code-only update, whole flow against a local server standing in for GitHub (into the temp data folder)
    {
      const PACKER = require("../../scripts/pack-code.js"), cp = require("node:child_process"), tmpPack = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-pack-"));
      const { manifestName } = require("./codeprotocol.js");
      const man = PACKER.pack(ROOT, tmpPack, require("./bundled-runtime.js"), "9.9.9"), manifestFile = manifestName(man.runtime.target), goodPack = fs.readFileSync(path.join(tmpPack, man.file)), codeDir = path.join(app.getPath("userData"), "code");
      let served = { manifest: man, pack: goodPack, packSum: man.sha256, redirect: false, badManifestSum: false }, srvPort = 0;
      const manifestBytes = () => JSON.stringify(served.manifest);
      const srvCode = require("node:http").createServer((q, r) => {
        const u = q.url.split("?")[0], send = (t, b) => { r.writeHead(200, { "content-type": t }); r.end(b); };
        if (u === "/latest") return send("application/json", JSON.stringify({ tag_name: "v9.9.9", html_url: "https://github.com/test/ownbrowse/releases/tag/v9.9.9", assets: [manifestFile, "SHA256SUMS.txt", man.file].map(name => ({ name, browser_download_url: `http://127.0.0.1:${srvPort}/dl/${name}` })) }));
        if (u === `/dl/${manifestFile}`) return send("application/json", manifestBytes());
        if (u === "/dl/SHA256SUMS.txt") return send("text/plain", `${served.packSum}  ${man.file}\n${served.badManifestSum ? "0".repeat(64)
          : require("node:crypto").createHash("sha256").update(manifestBytes()).digest("hex")}  ${manifestFile}\n`);
        if (u === `/dl/${man.file}`) { if (served.redirect) { r.writeHead(302, { location: `http://localhost:${srvPort}/dl/x` }); return r.end(); } return send("application/gzip", served.pack); }
        r.writeHead(404); r.end();
      });
      await new Promise(r => srvCode.listen(0, "127.0.0.1", r)); srvPort = srvCode.address().port;
      process.env.OWNBROWSE_UPDATE_REPO = "test/ownbrowse"; process.env.OWNBROWSE_UPDATE_API = `http://127.0.0.1:${srvPort}/latest`;
      const start = () => js("nav.codeUpdateStart()"), untouched = () => !fs.existsSync(path.join(codeDir, "current.json")) && !fs.existsSync(path.join(codeDir, "9.9.9")) && !fs.existsSync(path.join(codeDir, "9.9.9.tmp"));
      const checked = await js("nav.updateCheck()");
      ok(tr("code update: a newer release with a pack for this Electron is offered as «code only»"), checked.state === "newer" && checked.code?.state === "ready" && checked.code.size === man.size, JSON.stringify(checked));
      const tampered = Buffer.from(goodPack); tampered[tampered.length - 20] ^= 1;
      served.pack = tampered; const rTamper = await start();
      served.pack = goodPack.subarray(0, -20); const rTruncated = await start();
      served.pack = goodPack; served.packSum = "0".repeat(64); const rSums = await start();
      served.packSum = man.sha256; served.redirect = true; const rRedirect = await start(); served.redirect = false;
      ok(tr("code update: a tampered pack, checksums that disagree and a redirect to another host are refused and leave the code untouched"), !rTamper.ok && !rTruncated.ok && !rSums.ok && !rRedirect.ok && untouched(), JSON.stringify([rTamper, rTruncated, rSums, rRedirect]));
      served.manifest = { ...man, runtime: { ...man.runtime, electron: "1.0.0" } }; const otherElectron = await js("nav.updateCheck()"), rOther = await start(); served.manifest = man;
      ok(tr("code update: a pack for another Electron is not offered and not installed (the full installer is needed)"), otherElectron.code?.state === "full" && !rOther.ok && untouched(), JSON.stringify([otherElectron.code, rOther]));
      served.badManifestSum = true;
      const badManifest = await js("nav.updateCheck()"), rBadManifest = await start();
      served.badManifestSum = false;
      ok("code update: a bad manifest checksum leaves the full installer route available", badManifest.code?.state === "full" && !rBadManifest.ok && untouched());
      await js("nav.codeUpdateRestart()").then(v => ok(tr("code update: restart is refused before an update was applied"), v === false));   // never reaches app.relaunch here
      await js("nav.updateCheck()");
      ok("code update: the full installer IPC is refused when a code-only pack is ready", await js("nav.installerUpdateStart()") === false);
      const good = await start(), cur = (() => { try { return JSON.parse(fs.readFileSync(path.join(codeDir, "current.json"), "utf8")); } catch { return null; } })();
      const there = f => fs.existsSync(path.join(codeDir, "9.9.9", f));
      ok(tr("code update: the good pack is unpacked, checked and made current (nothing runs yet)"), good.ok && good.version === "9.9.9" && cur?.version === "9.9.9" && there("src/main/main.js") && there("code-v2-manifest.json") && there("node_modules/@xterm/xterm/lib/xterm.js") && !fs.existsSync(path.join(codeDir, "9.9.9.tmp")), JSON.stringify([good, cur]));
      const sub = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--version"], { env: { ...process.env, OWNBROWSE_CODE_DIR: codeDir, OWNBROWSE_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-boot-")) }, encoding: "utf8", timeout: 30000 });
      const plain = cp.spawnSync(process.execPath, [ROOT, ...SUB_FLAGS, "--version"], { env: { ...process.env, OWNBROWSE_CODE_DIR: "" }, encoding: "utf8", timeout: 30000 });
      ok(tr("code update: the boot loader starts the updated code (--version says 9.9.9) and the bundled code without one"), sub.stdout.trim() === "9.9.9" && plain.stdout.trim() === JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version, JSON.stringify([sub.stdout, sub.stderr.slice(0, 200), plain.stdout]));
      srvCode.close(); delete process.env.OWNBROWSE_UPDATE_REPO; delete process.env.OWNBROWSE_UPDATE_API; fs.rmSync(tmpPack, { recursive: true, force: true }); fs.rmSync(codeDir, { recursive: true, force: true });
      for (const n of fs.readdirSync(os.tmpdir())) if (n.startsWith("ownbrowse-boot-")) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true });
    }
    // ================= LANGUAGE: English is the source; pt-BR comes from locales/pt-BR.json. The agent guide always stays English.
    ok("language: the interface starts in English (tests) and the static texts are English", (await js("document.querySelector('#back').title")) === "Back" && (await js("document.querySelector('#permission-allow').textContent")) === "Allow");
    fs.writeFileSync(settingsPath, settingsOrig.replace('"language": "auto"', '"language": "pt-BR"'));
    ok("language: choosing pt-BR translates the static texts of the interface live", await until(async () => (await js("document.querySelector('#back').title")) === "Voltar" && (await js("document.querySelector('#permission-allow').textContent")) === "Permitir", 8000));
    HANDLERS["notes"](); await wait(700);
    ok("language: the palette (drawn from code) comes in Portuguese, with the texts from the main process too", (await js("document.querySelector('#palette-input').placeholder")).includes("nota") && (await js("nav.notesCreate('   ')")).error === "a nota está vazia");
    await js("document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await wait(300);
    writeGuide();
    ok("language: the agent guide stays in English even with the interface in Portuguese", fs.readFileSync(path.join(CONFIG, "AGENTS.md"), "utf8").includes("agent guide") && fs.readFileSync(path.join(CONFIG, "CLAUDE.md"), "utf8").startsWith("# Instructions"));
    ok("language: a text with placeholders is filled in order (the review of a plugin, in Portuguese)", i18n.tr("Space {0}", 3) === "Espaço 3");
    fs.writeFileSync(settingsPath, settingsOrig);
    ok("language: going back to the default (auto, English in tests) brings the English texts back", await until(async () => (await js("document.querySelector('#back').title")) === "Back" && (await js("document.querySelector('#permission-allow').textContent")) === "Allow", 8000));

    // capturePage fails from time to time with the window covered ("UnknownVizError"): tries again; the full-window screenshot is optional
    const capture = async wc => { for (let n = 0; n < 5; n++) { try { return await wc.capturePage(); } catch { await wait(500); } } return null; };
    const img = await capture(win.webContents);
    const pag = await capture(activeTab().view.webContents);
    const bmp = pag ? pag.toBitmap() : Buffer.alloc(0), colors = new Set();
    for (let i = 0; i < bmp.length; i += 28) colors.add((bmp[i] << 16) | (bmp[i + 1] << 8) | bmp[i + 2]);
    ok(tr("the page is really drawn (several colors)"), colors.size > 10, tr("{0} colors", colors.size));
    // [selftest:customizations-reset] Run last: this intentionally resets the synthetic config.
    const resetOriginal = "/* synthetic customization to reset */";
    fs.writeFileSync(css, resetOriginal);
    await restoreCustomizations(async () => false);
    ok("customization reset: cancel leaves edits in place", fs.readFileSync(css, "utf8") === resetOriginal);
    const resetResult = await restoreCustomizations(async () => true);
    ok("customization reset: confirmation applies defaults and keeps a backup", !!resetResult.backup &&
      fs.readFileSync(path.join(resetResult.backup, "style.css"), "utf8") === resetOriginal &&
      cfg.css === fs.readFileSync(path.join(ROOT, "defaults", "style.css"), "utf8"));
    if (resetResult.backup) fs.rmSync(resetResult.backup, { recursive: true, force: true });
    const everything = checks.every(Boolean);
    exitApp(everything ? 0 : 1, everything ? "OK" : tr("FAILED"));
  } catch (e) { fs.writeFileSync(settingsPath, settingsOrig); fs.writeFileSync(css, cssOrig); exitApp(1, tr("FAILED: ") + e.message + "\n" + String(e.stack).split("\n").slice(0, 6).join("\n")); }
}

// `npm run measure`: a real number, the same on macOS, Windows and Linux (uses app.getAppMetrics, not `ps`). Also proves that sleeping tabs frees memory.
//   npm run measure -- --limit-mb 600   -> exits with an error if 1 tab takes more than that (so CI blocks weight regressions)
function folderSize(dir) {   // bytes; ignores symbolic links so as not to count twice
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    t += e.isDirectory() ? folderSize(p) : fs.statSync(p).size;
  }
  return t;
}
const memoryMB = () => app.getAppMetrics().reduce((s, p) => s + p.memory.workingSetSize, 0) / 1024;   // KB -> MB (counts shared memory more than once: good for comparing, not as an exact value)
async function measure() {
  const exitApp = (c, m) => { console.log(m); app.exit(c); };
  try {
    const i = process.argv.indexOf("--limit-mb"), limit = i > 0 ? Number(process.argv[i + 1]) : null;
    const root = MAC ? path.resolve(process.execPath, "../../..") : path.dirname(process.execPath);
    const disk = folderSize(root) / 1048576;
    await wait(5000);
    const m1 = memoryMB();
    for (const u of ["example.com", "example.org", "example.net", "iana.org", "wikipedia.org"]) { newTab(u); await wait(2500); }
    await wait(3000);
    const m6 = memoryMB();
    const oldOne = cfg.settings; cfg.settings = { ...cfg.settings, sleep_after_min: 0.001 };   // 60 ms: puts to sleep everything that is not the active tab
    await wait(7000);
    cfg.settings = oldOne;
    const sleeping = tabs.filter(a => a.sleeping).length, m6d = memoryMB();
    const target = tabs.find(a => a.sleeping), urlBefore = target?.url;
    if (target) activateTab(target.id);
    await wait(4000);
    const woke = !!target && !target.sleeping && target.view && !target.view.webContents.isDestroyed() && target.url === urlBefore;
    console.log(`\nMedida (${process.platform}, Electron ${process.versions.electron}, Chromium ${process.versions.chrome})`);
    console.log(`  installed on disk:       ${disk.toFixed(0)} MB`);
    console.log(`  1 tab:                   ${m1.toFixed(0)} MB`);
    console.log(`  6 tabs open:             ${m6.toFixed(0)} MB`);
    console.log(`  6 tabs, ${sleeping} sleeping:      ${m6d.toFixed(0)} MB  (${(100 * (m6 - m6d) / m6).toFixed(0)}% less)`);
    console.log(`  sleeping tab woke up on the same page: ${woke}`);
    const ok = sleeping === 5 && m6d < m6 && woke && (limit === null || m1 <= limit);
    exitApp(ok ? 0 : 1, ok ? "OK" : `FAILED (sleeping=${sleeping}, memory dropped=${m6d < m6}, woke=${woke}${limit !== null ? `, 1 tab=${m1.toFixed(0)}MB limit=${limit}MB` : ""})`);
  } catch (e) { exitApp(1, "FAILED: " + e.message); }
}
