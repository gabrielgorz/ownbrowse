// Bookmarks (global favorites): pure rules, tested with `npm test`. Search reuses the history's (same shape { url, title, t }).
const { isAllowed } = require("./url.js");
const VERSION = 1, MAX = 5000;

// Reads bookmarks.json (it may have been edited or corrupted): only http(s), no repeated address, at most MAX.
function cleanBookmarks(d) {
  if (!d || typeof d !== "object" || (d.version !== undefined && d.version !== VERSION) || !Array.isArray(d.items)) return [];
  const seen = new Set(), r = [];
  for (const e of d.items) {
    if (!e || typeof e.url !== "string" || !/^https?:\/\//.test(e.url) || !isAllowed(e.url) || seen.has(e.url) || !Number.isFinite(e.t)) continue;
    seen.add(e.url); r.push({ url: e.url, title: String(e.title || "").slice(0, 200), t: e.t, ...(typeof e.folder === "string" && e.folder.trim() ? { folder: e.folder.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) } : {}) });
    if (r.length >= MAX) break;
  }
  return r;
}
// Bookmarks if it was not, unbookmarks if it was. Returns the new list and whether it ended up bookmarked.
function toggle(list, { url, title }, now) {
  if (!/^https?:\/\//.test(url || "")) return { list, isBookmarked: false };   // only a real page
  if (list.some(e => e.url === url)) return { list: list.filter(e => e.url !== url), isBookmarked: false };
  if (list.length >= MAX) return { list, isBookmarked: false };
  return { list: [{ url, title: String(title || "").slice(0, 200), t: now }, ...list], isBookmarked: true };
}
module.exports = { cleanBookmarks, toggle, VERSION, MAX };
