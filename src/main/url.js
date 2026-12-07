// Pure functions (tested with `npm test`). Nothing here touches Electron.
const { validUserAgent } = require("./compat.js");
const SAFE = new Set(["http:", "https:"]);
const EMERGENCY_KEY = "Control+Alt+Shift+Escape";   // reserved: no config remaps it (puts the default back)

// OS links are explicit destinations, never address-bar input or searches.
function externalWebUrl(input) {
  const limit = 8192;
  if (typeof input !== "string" || input.length > limit || /[\s\x00-\x1f\x7f\\]/.test(input) ||
      !/^https?:\/\/[^/@?#]+(?:[/?#]|$)/i.test(input)) return null;
  try {
    const url = new URL(input);
    return SAFE.has(url.protocol) && url.href.length <= limit ? url.href : null;
  } catch { return null; }
}

// What the user typed in the bar -> URL, or null if it cannot be opened.
function resolve(input, searchTemplate) {
  const t = String(input || "").trim();
  if (!t) return null;
  if (t === "about:blank") return t;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[\w.-]+:\d+(\/|$)/.test(t)) {   // has a scheme (and is not "host:port")
    try { const u = new URL(t); return SAFE.has(u.protocol) ? u.href : null; } catch { return null; }
  }
  if (!/\s/.test(t) && (/^localhost(:\d+)?(\/|$)/i.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?|#)/.test(t))) {
    const localPart = /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(t);
    try { return new URL((localPart ? "http://" : "https://") + t).href; } catch { return null; }
  }
  return String(searchTemplate || "https://www.google.com/search?q=%s").replace("%s", encodeURIComponent(t));
}

// Navigation allowed inside a tab (file:, javascript:, data: and the like are left out).
function isAllowed(url) {
  try { const u = new URL(url); return SAFE.has(u.protocol) || url === "about:blank"; } catch { return false; }
}

// Validates the config files. Returns {ok, error}. Key accelerator: Electron format.
// Single source of the key actions: the validator, the menu and the agent guide read from here (the selftest checks that main.js implements all of them).
const ACTION_DESCRIPTIONS = {
  "new-tab": "opens a blank tab (goes to the home address)",
  "palette-new-tab": "opens the command bar to open something in a new tab",
  "palette-address": "opens the command bar to go to an address in the current tab",
  "focus-address": "the same as palette-address (old name)",
  "close-tab": "closes the current tab (a pinned tab only sleeps)",
  "bookmark-page": "bookmarks or unbookmarks the current page (they show up in the command bar)",
  "manage-plugins": "opens the list of installed plugins (enable, disable, update, remove, review)",
  "install-plugin": "opens the command bar to install a plugin (local folder or git https); installing always goes through your review",
  "import-data": "opens the import of bookmarks and history from another browser (Chrome, Edge, Brave, Firefox, Arc); reads a COPY, shows what it found and only imports after your OK",
  "ask-agent": "opens the command bar to describe a change to the browser; your AI agent makes it (with a snapshot before and an undo button)",
  "settings": "opens the security settings (the gear): by default plugins, boosts and proposed terminals take effect without an approval screen; there you can turn on \"Require my approval\"",
  "welcome": "opens the welcome page: how to use the browser (command bar, spaces, the agent, tools, where your files are)",
  "bookmarks-page": "opens the bookmarks page: folders, search, move and delete (one tab, opened again it is just focused)",
  "history-page": "opens the history page: grouped by day, search, delete one page or a whole day, clear all",
  "downloads-page": "opens the downloads page: open a file, show it in its folder, remove it from the list (the file itself is never deleted)",
  "passwords": "opens the saved passwords: see, copy, edit, delete, import and export (CSV) your logins; they are encrypted with the system keychain and never available to the AI agent",
  "notes": "opens the notes: type a text and press Enter to save a note (private, only on this computer); the list below opens and removes the existing ones",
  "archived-tabs": "opens the archive: loose tabs that sat idle (settings.archive_after_hours) and left the sidebar; pick one to reopen",
  "boosts": "opens the Boosts: per-site styles (CSS) that the agent proposes in boosts.json; they only apply after you review and approve",
  "new-terminal": "opens the list of terminals (the system shell, Claude Code and those proposed in terminals.json); a terminal only opens after you approve the exact command",
  "pin-tab": "pins or unpins the current tab (pinned tabs become favorites and persist)",
  "split-screen": "splits the screen: the current tab and another side by side (opens the command bar to pick the other)",
  "exit-split": "goes back to showing a single page",
  "find-in-page": "opens find in the current page (Enter goes to the next result, Shift+Enter to the previous, Esc closes)",
  "next-space": "goes to the next space",
  "new-private-space": "creates a private space (nothing saved: no history, cookies or tabs after you close it) and goes to it",
  "next-tab": "next tab in the space", "previous-tab": "previous tab in the space",
  "zoom-in": "zooms the current page in (25% to 500%, remembered per site)", "zoom-out": "zooms the current page out", "zoom-reset": "puts the current page back to 100%",
  "print-page": "prints the current page", "reopen-tab": "reopens the last tab you closed (in its space)",
  "reload": "reloads the page", "back": "goes back in the tab's history", "forward": "goes forward in the tab's history",
  "toggle-sidebar": "hides or shows the sidebar (arc layout)",
  "inspect-interface": "opens the developer tools of the browser's INTERFACE (not of a site)",
};
const ACTIONS = Object.keys(ACTION_DESCRIPTIONS);
// Fields of settings.json: also a single source (validator, guide and JSON Schema). The selftest checks that the validator accepts the default.
const SETTINGS_FIELDS = {
  tab_layout: { kind: "string", values: ["arc", "top"], defaultValue: "arc", desc: '"arc" = sidebar with favorites and spaces; "top" = classic, address and tabs on top' },
  favorites_view: { kind: "string", values: ["icons", "list"], defaultValue: "icons", desc: 'how the sidebar shows the favorites (pinned tabs): "icons" = a grid of icons; "list" = one line per favorite with its title' },
  check_updates: { kind: "boolean", defaultValue: true, desc: "look for a newer release once a day by asking GitHub for the latest one (it only tells you, never downloads or installs; on by default; does nothing until the build has an update source; false turns it off)" },
  agent: { kind: "string", values: ["auto", "claude", "codex", "gemini", "copilot"], defaultValue: "auto", desc: 'which AI program answers the requests made with the spark: "auto" uses the first one found (Claude Code, then Codex, then Gemini CLI); Copilot CLI must be selected explicitly; the others are experimental. Each one needs your approval of its exact command' },
  quick_links: { kind: "array", defaultValue: [], desc: 'buttons in the sidebar that open a site in a new tab: a list of { "title": "YouTube", "url": "https://www.youtube.com" } (up to 8; http/https only). Use this for "add a button for site X": no interface clone needed' },
  theme: { kind: "string", values: ["dark", "light", "system"], defaultValue: "dark", desc: '"system" follows the computer\'s light/dark setting; also applies to sites (prefers-color-scheme)' },
  search: { kind: "string", defaultValue: "https://www.google.com/search?q=%s", desc: "http(s) search URL; %s becomes what was typed" },
  home: { kind: "string", defaultValue: "https://www.google.com", desc: "http(s) URL that a new tab opens" },
  language: { kind: "string", values: ["auto", "en", "pt-BR"], defaultValue: "auto", desc: 'language of the interface: "auto" follows the system language (English when there is no translation), or pick "en" / "pt-BR"' },
  show_logo: { kind: "boolean", defaultValue: true, desc: "show the logo in the bottom of the sidebar; to use your own, put logo.svg or logo.png in the config folder (the Dock/window icon is icon.png there)" },
  sleep_after_min: { kind: "number", min: 0, max: 10080, defaultValue: 30, desc: "minutes idle until a tab sleeps and frees memory; 0 turns it off" },
  archive_after_hours: { kind: "number", min: 0, max: 8760, defaultValue: 0, desc: "hours idle until a loose (unpinned) tab goes to the archive, from where it can be reopened; 0 turns it off (default). Nothing is deleted" },
  spellcheck: { kind: "boolean", defaultValue: true, desc: "underline misspelled words in text fields of pages (interface language plus English)" },
  history: { kind: "boolean", defaultValue: true, desc: "keep the page history on this computer (it never leaves here); false stops recording (what already exists stays until you clear it)" },
  title_bar: { kind: "string", values: ["native", "custom"], defaultValue: "native", desc: 'Windows and Linux: "native" = system bar (default); "custom" = the window buttons sit over the interface, like on the Mac. **Not yet tested on those systems.** Takes effect on restart; on macOS it is always integrated' },
  user_agent: { kind: "string", defaultValue: "", desc: 'the user agent sites see: "" = automatic (a Chrome-shaped one built from the real Chromium version); or your own text (printable ASCII, 20 to 300 characters). With your own text the browser sends no client hints (Sec-CH-UA). Applies to tabs opened after the change' },
  password_manager: { kind: "boolean", defaultValue: true, desc: "offer to save logins and to fill saved ones (stored encrypted with the system keychain, on this computer only); false turns saving and filling off entirely" },
  restore_tabs: { kind: "boolean", defaultValue: true, desc: "open (unpinned) tabs come back after a restart, asleep until you click them; false = only spaces and pinned tabs persist (and no tab address is written to state.json)" },
  session_per_space: { kind: "boolean", defaultValue: true, desc: "each space has its own cookies and logins (like separate profiles); false = all spaces share the same session" },
};
function validateSettings(a) {
  if (!a || typeof a !== "object") return tr("settings.json must be an object");
  if (!SETTINGS_FIELDS.tab_layout.values.includes(a.tab_layout)) return tr('settings.tab_layout must be "arc" or "top"');
  if (typeof a.search !== "string" || !a.search.includes("%s") || !isAllowed(a.search.replace("%s", "x"))) return tr("settings.search must be an http(s) URL with %s");
  if (!isAllowed(a.home)) return tr("settings.home must be an http(s) URL");
  if (a.theme !== undefined && !SETTINGS_FIELDS.theme.values.includes(a.theme)) return tr('settings.theme must be "dark", "light" or "system"');
  if (a.title_bar !== undefined && !SETTINGS_FIELDS.title_bar.values.includes(a.title_bar)) return tr('settings.title_bar must be "native" or "custom"');
  if (a.favorites_view !== undefined && !SETTINGS_FIELDS.favorites_view.values.includes(a.favorites_view)) return tr('settings.favorites_view must be "icons" or "list"');
  if (a.history !== undefined && typeof a.history !== "boolean") return tr("settings.history must be true or false");
  if (a.spellcheck !== undefined && typeof a.spellcheck !== "boolean") return tr("settings.spellcheck must be true or false");
  if (a.session_per_space !== undefined && typeof a.session_per_space !== "boolean") return tr("settings.session_per_space must be true or false");
  if (a.archive_after_hours !== undefined && !(typeof a.archive_after_hours === "number" && a.archive_after_hours >= 0 && a.archive_after_hours <= 8760)) return tr("settings.archive_after_hours must be a number of hours between 0 and 8760");
  if (a.password_manager !== undefined && typeof a.password_manager !== "boolean") return tr("settings.password_manager must be true or false");
  if (a.restore_tabs !== undefined && typeof a.restore_tabs !== "boolean") return tr("settings.restore_tabs must be true or false");
  if (a.show_logo !== undefined && typeof a.show_logo !== "boolean") return tr("settings.show_logo must be true or false");
  if (a.check_updates !== undefined && typeof a.check_updates !== "boolean") return tr("settings.check_updates must be true or false");
  if (a.agent !== undefined && !SETTINGS_FIELDS.agent.values.includes(a.agent)) return tr('settings.agent must be "auto", "claude", "codex", "gemini" or "copilot"');
  if (a.quick_links !== undefined && !(Array.isArray(a.quick_links) && a.quick_links.length <= 8 && a.quick_links.every(l => l && typeof l === "object" && typeof l.title === "string" && l.title.trim() && l.title.length <= 40 && typeof l.url === "string" && isAllowed(l.url)))) return tr('settings.quick_links must be a list of up to 8 items like { "title": "YouTube", "url": "https://www.youtube.com" } (http/https only)');
  if (a.language !== undefined && !SETTINGS_FIELDS.language.values.includes(a.language)) return tr('settings.language must be "auto", "en" or "pt-BR"');
  if (a.user_agent !== undefined && !validUserAgent(a.user_agent)) return tr("settings.user_agent must be empty (automatic) or printable ASCII text of 20 to 300 characters");
  if (a.sleep_after_min !== undefined && !(typeof a.sleep_after_min === "number" && a.sleep_after_min >= 0 && a.sleep_after_min <= 10080)) return tr("settings.sleep_after_min must be a number of minutes between 0 (off) and 10080");
  return null;
}
function validateKeys(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return tr("keys.json must be an object { key: action }");
  for (const [k, v] of Object.entries(t)) {
    if (k.toLowerCase().replace(/\s/g, "") === EMERGENCY_KEY.toLowerCase()) return tr("{0} is the emergency key and cannot be remapped", k);
    if (!ACTIONS.includes(v)) return tr("unknown action in \"{0}\": {1} (use: {2})", k, v, ACTIONS.join(", "));
    if (!/^(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super)(\+(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super))*\+[\w`\[\]\;',./=-]+$/i.test(k)) return tr("invalid key: {0}", k);
  }
  return null;
}

// State that survives closing the browser (spaces and pinned tabs). Reads from a file that may have been edited/corrupted: cleans everything.
const COLOR = /^#[0-9a-f]{6}$/i;
const STATE_VERSION = 2;   // bump it when the format of state.json changes and write the migration in cleanState (2 added the open tabs: `tabs` per space; a version 1 file reads as no open tabs)
// File written by a NEWER version of the app: do not read or overwrite it (main keeps it aside and starts empty).
const futureState = d => !!d && Number.isInteger(d.version) && d.version > STATE_VERSION;
const WELCOME_URL = "ownbrowse:welcome";   // the welcome page can be a favorite: the only internal address allowed in pinnedTabs
function cleanState(d) {
  if (!d || !Array.isArray(d.spaces) || futureState(d) || (d.version !== undefined && !Number.isInteger(d.version))) return null;   // without "version" = format 1 (before the field)
  let room = 200;   // open tabs in total, all spaces
  const spaces = d.spaces.filter(e => e && !e.private && Number.isInteger(e.id) && typeof e.name === "string" && COLOR.test(e.color)).slice(0, 20).map(e => ({
    id: e.id, name: e.name.slice(0, 40), color: e.color,
    pinnedTabs: (Array.isArray(e.pinnedTabs) ? e.pinnedTabs : []).filter(f => f && (f.url === WELCOME_URL || isAllowed(f.url))).slice(0, 100).map(f => ({
      url: f.url, title: String(f.title || "").slice(0, 200), favicon: /^https?:\/\//.test(f.favicon || "") ? f.favicon : "" })),
    tabs: (Array.isArray(e.tabs) ? e.tabs : []).filter(f => f && typeof f.url === "string" && f.url !== "about:blank" && isAllowed(f.url) && room-- > 0).map(f => ({ url: f.url, title: String(f.title || "").slice(0, 200), active: f.active === true })) }));
  if (!spaces.length) return null;
  return { version: STATE_VERSION, spaces, activeSpace: spaces.some(e => e.id === d.activeSpace) ? d.activeSpace : spaces[0].id };
}

// Checks the three files of a config folder WITHOUT opening a window (the app uses the same for `--check`). Returns the list of errors.
const { tr } = require("./i18n.js");
const fs = require("node:fs"), path = require("node:path");
function checkConfig(dir) {
  const errors = [];
  const read = (n, f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch (e) { errors.push(`${n}: ${e.code === "ENOENT" ? tr("file does not exist") : e.message}`); return undefined; } };
  const a = read("settings.json"), t = read("keys.json");
  if (a !== undefined) { const e = validateSettings(a); if (e) errors.push(`settings.json: ${e}`); }
  if (t !== undefined) { const e = validateKeys(t); if (e) errors.push(`keys.json: ${e}`); }
  if (!fs.existsSync(path.join(dir, "style.css"))) errors.push(tr("style.css: file does not exist"));
  return errors;
}
module.exports = { resolve, isAllowed, externalWebUrl, validateSettings, validateKeys, cleanState, futureState, STATE_VERSION, checkConfig, ACTIONS, ACTION_DESCRIPTIONS, SETTINGS_FIELDS, EMERGENCY_KEY };
