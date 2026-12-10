// Bookmarks (global favorites): pure rules, tested with `npm test`. Search reuses the history's (same shape { url, title, t }).
// File v2: { version: 2, folders: [{ id, name, parent }], items: [{ url, title, t, folder? }] }; "folder" is a folder id, no folder = the root. v1 had "folder" as a path text ("A / B").
const { isAllowed } = require("./url.js");
const VERSION = 2, MAX = 5000, MAX_FOLDERS = 500, MAX_DEPTH = 8, UNSORTED = "Unsorted", SEP = " / ";
const ICONS = Object.freeze(["bookmark", "star", "spark", "note"]);
const orderField = ({ order }) => Number.isSafeInteger(order) && order >= 0 ? { order } : {};
const text = (s, n) => String(typeof s === "string" ? s : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

// Keeps the folders whose chain of parents reaches the root in at most MAX_DEPTH steps (drops cycles, orphans, repeated ids, junk).
function cleanFolders(raw) {
  const byId = new Map();
  for (const f of Array.isArray(raw) ? raw : []) if (f && typeof f.id === "string" && /^f\d+$/.test(f.id) && !byId.has(f.id) && typeof f.parent === "string" && text(f.name, 100)) byId.set(f.id, { id: f.id, name: text(f.name, 100), parent: f.parent, ...orderField(f), ...(f.imported === true ? { imported: true } : {}) });
  const reaches = f => { for (let i = 0; i < MAX_DEPTH; i++) { if (f.parent === "") return true; f = byId.get(f.parent); if (!f) return false; } return false; };
  return [...byId.values()].filter(reaches).slice(0, MAX_FOLDERS);
}
const nextId = folders => "f" + (Math.max(0, ...folders.map(f => +f.id.slice(1))) + 1);
// The folder for a path like "Bookmarks bar / Work", creating what is missing. Returns { folders, id } ("" = the root, also when the limit is reached).
function ensurePath(folders, path, imported = false) {
  let list = folders, parent = "";
  for (const part of String(path).split(SEP).map(p => text(p, 100)).filter(Boolean).slice(0, MAX_DEPTH)) {
    let f = list.find(x => x.parent === parent && x.name === part);
    if (!f) { if (list.length >= MAX_FOLDERS) break; f = { id: nextId(list), name: part, parent, ...(imported ? { imported: true } : {}) }; list = [...list, f]; }
    parent = f.id;
  }
  return { folders: list, id: parent };
}
// Items whose "folder" is a path text (v1 file, import from another browser) -> items with a folder id.
function fromPaths(folders, items, imported = false) {
  let list = folders;
  const out = items.map(({ folder, ...m }) => { if (!folder) return m; const r = ensurePath(list, folder, imported); list = r.folders; return r.id ? { ...m, folder: r.id } : m; });
  return { folders: list, items: out };
}
// Reads bookmarks.json (it may have been edited or corrupted): only http(s), no repeated address, at most MAX. Returns { folders, items }.
function cleanBookmarks(d) {
  const empty = { folders: [], items: [] };
  if (!d || typeof d !== "object" || ![undefined, 1, VERSION].includes(d.version) || !Array.isArray(d.items)) return empty;
  const folders = d.version === VERSION ? cleanFolders(d.folders) : [], ids = new Set(folders.map(f => f.id)), seen = new Set(), items = [];
  for (const e of d.items) {
    if (!e || typeof e.url !== "string" || !/^https?:\/\//.test(e.url) || !isAllowed(e.url) || seen.has(e.url) || !Number.isFinite(e.t)) continue;
    seen.add(e.url);
    const m = { url: e.url, title: String(e.title || "").slice(0, 200), t: e.t, ...(d.version === VERSION ? { ...orderField(e), ...(ICONS.includes(e.icon) ? { icon: e.icon } : {}), ...(e.customTitle === true ? { customTitle: true } : {}) } : {}) };
    if (typeof e.folder === "string" && e.folder.trim() && (d.version !== VERSION || ids.has(e.folder))) m.folder = e.folder;
    items.push(m);
    if (items.length >= MAX) break;
  }
  return d.version === VERSION ? { folders, items } : fromPaths(folders, items);
}
// Bookmarks if it was not, unbookmarks if it was. Returns the new list and whether it ended up bookmarked. "folder" is the id for a new one.
function toggle(list, { url, title, folder }, now) {
  if (!/^https?:\/\//.test(url || "")) return { list, isBookmarked: false };   // only a real page
  if (list.some(e => e.url === url)) return { list: list.filter(e => e.url !== url), isBookmarked: false };
  if (list.length >= MAX) return { list, isBookmarked: false };
  return { list: [{ url, title: String(title || "").slice(0, 200), t: now, ...(folder ? { folder } : {}) }, ...list], isBookmarked: true };
}
const exists = (folders, id) => id === "" || folders.some(f => f.id === id);
// The operations below return the new value, or null when they refuse (unknown id, empty name, a cycle, too deep, too many).
function createFolder(folders, name, parent = "") {
  const n = text(name, 100);
  if (!n || !exists(folders, parent) || folders.length >= MAX_FOLDERS) return null;
  const f = { id: nextId(folders), name: n, parent }, list = [...folders, f];
  return cleanFolders(list).length === list.length ? { folders: list, id: f.id } : null;
}
function renameFolder(folders, id, name) {
  const n = text(name, 100);
  return n && folders.some(f => f.id === id) ? folders.map(f => f.id === id ? { ...f, name: n } : f) : null;
}
function moveFolder(folders, id, parent) {
  if (!folders.some(f => f.id === id) || !exists(folders, parent)) return null;
  const list = folders.map(f => { const { order, ...entry } = f; return f.id === id && f.parent !== parent ? { ...entry, parent } : f; });
  return cleanFolders(list).length === list.length ? list : null;   // a cycle (into itself or its own child) or an absurd depth drops folders: refused
}
const put = (m, folder) => { const { folder: _, order, ...rest } = m; return folder ? { ...rest, folder } : rest; };   // "no folder" = the field is absent
function deleteFolder(folders, items, id) {
  if (!id || !exists(folders, id)) return null;
  const parents = new Map(folders.map(f => [f.id, f.parent]));
  const removed = new Set(folders.filter(f => {
    for (let current = f.id, depth = 0; current && depth < MAX_DEPTH; current = parents.get(current), depth++) {
      if (current === id) return true;
    }
    return false;
  }).map(f => f.id));
  return { folders: folders.filter(f => !removed.has(f.id)), items: items.filter(m => !removed.has(m.folder)) };
}
function moveBookmark(folders, items, url, folder) {
  return items.some(m => m.url === url) && exists(folders, folder) ? items.map(m => m.url === url && (m.folder ?? "") !== folder ? put(m, folder) : m) : null;
}
function bookmarkLabel({ title, url, customTitle }) {
  const host = new URL(url).hostname.replace(/^www\./, ""), label = text(title, 200);
  if (customTitle && label) return label;
  const address = label.replace(/^www\./i, "").split(/[/:?#]/)[0];
  return !label || /^https?:\/\//i.test(label) || (label.includes("/") && address.toLowerCase() === host) ? host : label;
}
function editAppearance(items, url, title, icon) {
  if ((title !== null && (typeof title !== "string" || title.length > 200 || /[\u0000-\u001f\u007f]/.test(title))) ||
      (icon !== "" && !ICONS.includes(icon)) || !items.some(m => m.url === url)) return null;
  return items.map(m => {
    if (m.url !== url) return m;
    const { icon: previous, ...entry } = m;
    if (title !== null) {
      entry.title = title.trim();
      delete entry.customTitle;
      if (entry.title) entry.customTitle = true;
    }
    return { ...entry, ...(icon ? { icon } : {}) };
  });
}
const keyOf = entry => entry.id || entry.url;
const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity);
function siblings(folders, items, parent) {
  return [...folders.filter(f => f.parent === parent), ...items.filter(m => (m.folder ?? "") === parent)].sort(byOrder);
}
// Place a canonical entry before a sibling (or at the end), without changing other groups.
function moveEntry(folders, items, key, parent, before) {
  if (key === before) return null;
  if (folders.some(f => f.id === key)) folders = moveFolder(folders, key, parent);
  else items = moveBookmark(folders, items, key, parent);
  if (!folders || !items) return null;
  const group = siblings(folders, items, parent), entry = group.find(x => keyOf(x) === key);
  const rest = group.filter(x => x !== entry);
  const index = before === null ? rest.length : rest.findIndex(x => keyOf(x) === before);
  if (index < 0) return null;
  rest.splice(index, 0, entry);
  const ranks = new Map(rest.map((x, i) => [keyOf(x), i]));
  const rank = x => ranks.has(keyOf(x)) ? { ...x, order: ranks.get(keyOf(x)) } : x;
  return { folders: folders.map(rank), items: items.map(rank) };
}
// Folder edits and loads replace the array, so its identity is the path cache key.
const pathsByList = new WeakMap();
// "A / B" for a folder id ("" for the root or an unknown id).
function pathOf(folders, id) {
  let paths = pathsByList.get(folders);
  if (!paths) {
    const byId = new Map();
    for (const f of folders) if (!byId.has(f.id)) byId.set(f.id, f);
    paths = new Map();
    for (const [folderId, folder] of byId) {
      const parts = [];
      for (let f = folder; f && parts.length < MAX_DEPTH; f = byId.get(f.parent)) parts.unshift(f.name);
      paths.set(folderId, parts.join(SEP));
    }
    pathsByList.set(folders, paths);
  }
  return paths.get(id) ?? "";
}
module.exports = { cleanBookmarks, toggle, ensurePath, fromPaths, createFolder, renameFolder, moveFolder, deleteFolder, moveBookmark, moveEntry, siblings, pathOf, bookmarkLabel, editAppearance, ICONS, VERSION, MAX, UNSORTED };
