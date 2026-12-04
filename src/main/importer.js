// Importing from other browsers: PURE rules (formats, dates, cleaning, merging), tested with `npm test`.
// Everything that comes from another program is UNTRUSTED data: only http(s) gets in, limited sizes, limited quantities. Nothing here touches a file.
const { tr } = require("./i18n.js");
const { isAllowed, SETTINGS_FIELDS } = require("./url.js");
const { MAX } = require("./bookmarks.js");

const HISTORY_LIMIT = 5000, BOOKMARK_LIMIT = MAX, DEPTH = 20;
const MS_1601_TO_1970 = 11644473600000;   // Chrome counts microseconds since 1601-01-01
const MIN_T = Date.UTC(2000, 0, 1);        // a date earlier than this is junk

// Other browsers' dates -> milliseconds since 1970. Outside a reasonable range = 0 (unknown).
const range = (ms, now) => Number.isFinite(ms) && ms >= MIN_T && ms <= now + 86400000 ? Math.round(ms) : 0;
const webkitToMs = (us, now = Date.now()) => range(Number(us) / 1000 - MS_1601_TO_1970, now);
const firefoxToMs = (us, now = Date.now()) => range(Number(us) / 1000, now);
const arcToMs = (s, now = Date.now()) => range((Number(s) + 978307200) * 1000, now);   // Apple Core Data: seconds since 2001-01-01

// A clean entry or null: only http(s), URL and title with a maximum size, optional folder.
function cleanEntry({ url, title, t, folder }) {
  if (typeof url !== "string" || url.length > 2000 || !/^https?:\/\//i.test(url) || !isAllowed(url)) return null;
  const e = { url, title: String(title ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200), t: Number.isFinite(t) && t > 0 ? t : 0 };
  if (folder) e.folder = String(folder).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return e;
}
const noRepeat = list => { const v = new Set(); return list.filter(e => e && !v.has(e.url) && v.add(e.url)); };

// ---------------------------------------------------------------- Chromium (Chrome, Chromium, Edge, Brave)
const CHROMIUM_ROOTS = { bookmark_bar: "Bookmarks bar", other: "Other bookmarks", synced: "Mobile favorites" };
function chromiumBookmarks(json, now = Date.now()) {
  const output = [];
  const walk = (no, pathStr, level) => {
    if (!no || typeof no !== "object" || level > DEPTH || output.length >= BOOKMARK_LIMIT) return;
    if (no.type === "url") { const e = cleanEntry({ url: no.url, title: no.name, t: webkitToMs(no.date_added, now), folder: pathStr.join(" / ") }); if (e) output.push(e); return; }
    const children = Array.isArray(no.children) ? no.children : [];
    const next = no.name && level > 0 ? [...pathStr, String(no.name).slice(0, 80)] : pathStr;
    for (const f of children) walk(f, next, level + 1);
  };
  const roots = json && typeof json === "object" && json.roots && typeof json.roots === "object" ? json.roots : {};
  for (const [key, labelText] of Object.entries(CHROMIUM_ROOTS)) if (roots[key]) walk(roots[key], [labelText], 0);   // the root label opens the folder path
  return noRepeat(output);
}
// Rows of `urls`: { url, title, last_visit_time }. They already come sorted and limited by the query, but we check again.
const chromiumHistory = (lines, now = Date.now()) => noRepeat((Array.isArray(lines) ? lines : []).slice(0, HISTORY_LIMIT * 2).map(l => cleanEntry({ url: l.url, title: l.title, t: webkitToMs(l.last_visit_time, now) })).filter(e => e && e.t > 0)).slice(0, HISTORY_LIMIT);

// ---------------------------------------------------------------- Firefox (places.sqlite)
const FIREFOX_ROOTS = { menu________: "Bookmarks menu", toolbar_____: "Bookmarks bar", unfiled_____: "Other bookmarks", mobile______: "Mobile favorites" };
// Rows of moz_bookmarks joined with moz_places: { id, type, parent, title, dateAdded, guid, url }. Computes the folder path and ignores the tags.
function firefoxBookmarks(lines, now = Date.now()) {
  const byId = new Map(); for (const l of Array.isArray(lines) ? lines.slice(0, 200000) : []) if (l && Number.isFinite(l.id)) byId.set(l.id, l);
  const pathStr = l => {   // walks up the parents; returns null if it goes through the tags, which would repeat every bookmark
    const names = []; let current = byId.get(l.parent), steps = 0;
    while (current && steps++ < DEPTH) {
      if (current.guid === "tags________") return null;
      names.unshift(FIREFOX_ROOTS[current.guid] || String(current.title || "").slice(0, 80)); if (current.guid === "root________") names.shift();
      current = byId.get(current.parent);
    }
    return names.filter(Boolean);
  };
  const output = [];
  for (const l of byId.values()) {
    if (l.type !== 1 || typeof l.url !== "string" || output.length >= BOOKMARK_LIMIT) continue;
    const c = pathStr(l); if (!c) continue;
    const e = cleanEntry({ url: l.url, title: l.title, t: firefoxToMs(l.dateAdded, now), folder: c.join(" / ") }); if (e) output.push(e);
  }
  return noRepeat(output);
}
const firefoxHistory = (lines, now = Date.now()) => noRepeat((Array.isArray(lines) ? lines : []).slice(0, HISTORY_LIMIT * 2).map(l => cleanEntry({ url: l.url, title: l.title, t: firefoxToMs(l.last_visit_date, now) })).filter(e => e && e.t > 0)).slice(0, HISTORY_LIMIT);

// ---------------------------------------------------------------- Arc (TOLERANT: the internal format is undocumented and changes between versions)
// "Arc Data Export.md": one section per space, with links. Accepts any heading (#) as a folder and any markdown link or bare URL.
function arcMarkdown(text) {
  const output = []; let folder = "";
  for (const line of String(text ?? "").slice(0, 20_000_000).split(/\r?\n/)) {
    const h = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (h) { folder = h[1].replace(/[*_`]/g, "").slice(0, 80); continue; }
    let foundIt = false;
    for (const m of line.matchAll(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) { foundIt = true; const e = cleanEntry({ url: m[2], title: m[1], t: 0, folder }); if (e) output.push(e); }
    if (!foundIt) { const m = line.match(/(?:^|\s)(https?:\/\/\S+)/); if (m) { const e = cleanEntry({ url: m[1].replace(/[)>.,;]+$/, ""), title: "", t: 0, folder }); if (e) output.push(e); } }
    if (output.length >= BOOKMARK_LIMIT) break;
  }
  return noRepeat(output);
}
// StorableSidebar.json: looks, anywhere in the file, for objects with `savedURL` (and `savedTitle`), without depending on the structure.
function arcJson(obj, now = Date.now()) {
  const output = []; let visited = 0;
  const walk = (v, level) => {
    if (!v || typeof v !== "object" || level > 60 || ++visited > 2_000_000 || output.length >= BOOKMARK_LIMIT) return;
    if (!Array.isArray(v) && typeof v.savedURL === "string") { const e = cleanEntry({ url: v.savedURL, title: v.savedTitle ?? v.title, t: arcToMs(v.createdAt, now), folder: "Arc" }); if (e) output.push(e); }
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, level + 1);
  };
  walk(obj, 0);
  return noRepeat(output);
}

// Explicit interchange format for structured imports. Unknown Arc layouts use the link-only reader.
function arcStructured(data) {
  if (data?.format !== "ownbrowse-arc-v1") return null;
  const object = x => x && typeof x === "object" && !Array.isArray(x);
  const invalid = () => new Error(tr("Invalid structured Arc import"));
  if (!Array.isArray(data.spaces) || (data.favorites !== undefined && !Array.isArray(data.favorites)) ||
      (data.preferences !== undefined && !object(data.preferences))) throw invalid();
  let ignored = 0, loose = 0;
  const entry = x => object(x) && cleanEntry({ url: x.url, title: typeof x.title === "string" ? x.title : "", t: 0, folder: typeof x.folder === "string" ? x.folder : "" });
  if (data.spaces.length > 20 || (data.favorites?.length || 0) > BOOKMARK_LIMIT) throw invalid();
  const spaces = data.spaces.map(s => {
    if (!object(s) || typeof s.name !== "string" || !Array.isArray(s.tabs)) throw invalid();
    const name = s.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 40);
    if (!name) throw invalid();
    let pinned = 0;
    const tabs = [];
    for (const x of s.tabs) {
      const e = entry(x);
      if (!e || (x.pinned !== undefined && typeof x.pinned !== "boolean")) { ignored++; continue; }
      if (x.pinned ? ++pinned > 100 : ++loose > 200) throw invalid();
      tabs.push({ url: e.url, title: e.title, pinned: x.pinned === true });
    }
    return { name, tabs };
  });
  const bookmarks = noRepeat((data.favorites || []).map(x => { const e = entry(x); if (!e) ignored++; return e; }));
  const preferences = {};
  for (const [key, value] of Object.entries(data.preferences || {})) {
    if ((key === "theme" && SETTINGS_FIELDS.theme.values.includes(value)) || (key === "spellcheck" && typeof value === "boolean")) preferences[key] = value;
    else ignored++;
  }
  return { spaces, bookmarks, preferences, ignored };
}

// State stores pinned and loose tabs in separate ordered groups. Never evict local data to make room.
function appendArcSpaces(state, imported, lastId, colors, restoreTabs) {
  const loose = imported.reduce((n, s) => n + s.tabs.filter(t => !t.pinned).length, 0);
  if (loose && !restoreTabs) throw new Error(tr("Enable tab restoration before importing open tabs."));
  if (state.spaces.length + imported.length > 20 || (loose && state.spaces.reduce((n, s) => n + s.tabs.length, 0) + loose > 200))
    throw new Error(tr("Not enough room to import these Arc spaces or tabs without dropping local data."));
  const added = imported.map(({ name, tabs }, i) => ({
    id: lastId + i + 1, name, color: colors[(state.spaces.length + i) % colors.length],
    pinnedTabs: tabs.filter(t => t.pinned).map(({ url, title }) => ({ url, title })),
    tabs: tabs.filter(t => !t.pinned).map(({ url, title }) => ({ url, title })),
  }));
  return { ...state, spaces: [...state.spaces, ...added] };
}

// ---------------------------------------------------------------- merge: NEVER deletes or changes what already exists
// Bookmarks: those that already exist stay as they are and in the same order; the new ones (address not yet there) come after, the most recent first.
function mergeBookmarks(existing, newOnes, max = BOOKMARK_LIMIT) {
  const has = new Set(existing.map(m => m.url));
  const enter = newOnes.filter(n => !has.has(n.url)).sort((a, b) => b.t - a.t);
  const list = [...existing, ...enter].slice(0, max);
  return { list, added: list.length - existing.length, droppedByLimit: existing.length + enter.length - list.length };
}
// History (Map url -> entry): a new address gets in; an address that already exists keeps the MOST RECENT date and the title it already had (if it had one).
function mergeHistory(mapObj, newOnes) {
  let added = 0, updated = 0;
  for (const n of newOnes) {
    const e = mapObj.get(n.url);
    if (!e) { mapObj.set(n.url, { url: n.url, title: n.title, t: n.t }); added++; }
    else if (n.t > e.t) { e.t = n.t; if (!e.title) e.title = n.title; updated++; }
  }
  return { added, updated };
}
// For the review screen: counts and a few examples (only title and domain, never the whole URL).
function sample(inputs, n = 4) {
  return inputs.slice(0, n).map(e => { let d = ""; try { d = new URL(e.url).hostname.replace(/^www\./, ""); } catch { /* no domain */ } return `${e.title || d}${e.title && d ? ` (${d})` : ""}`; });
}
module.exports = { HISTORY_LIMIT, BOOKMARK_LIMIT, webkitToMs, firefoxToMs, arcToMs, cleanEntry, chromiumBookmarks, chromiumHistory, firefoxBookmarks, firefoxHistory, arcMarkdown, arcJson, arcStructured, appendArcSpaces, mergeBookmarks, mergeHistory, sample };
