// Tab archive: PURE rules (which tabs to archive, validating what was stored), tested with `npm test`.
// Loose tabs idle for a long time leave the sidebar and go into an archive that can be reopened whenever you want; nothing is deleted.
const { isAllowed } = require("./url.js");

const MAX_ARCHIVE = 500;
const web = u => typeof u === "string" && /^https?:\/\//i.test(u) && isAllowed(u);   // only real pages (about:blank has nothing to keep)
const cleanTitle = t => String(t ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);

// Which tabs to archive: loose (not pinned), page tabs (not terminal), http(s), idle for `hours`, that are not the active one, nor in the split view, loading, failed or playing sound.
function chooseToArchive(tabs, { now, hours, active, splitView = [], playing = () => false }) {
  if (!(hours > 0)) return [];
  return tabs.filter(a => !a.pinned && a.kind !== "terminal" && a.id !== active && !splitView.includes(a.id) && !a.loading && !a.failure && web(a.url) && now - a.lastUsed >= hours * 3600000 && !playing(a));
}
// What is read from disk is data: only entries with a valid http(s) address, a clean title, at most MAX_ARCHIVE (the newest).
function cleanArchive(json) {
  const list = Array.isArray(json?.tabs) ? json.tabs : [];
  return list.filter(x => x && web(x.url) && Number.isFinite(x.at)).map(x => ({ url: x.url, title: cleanTitle(x.title) || x.url, at: x.at })).slice(0, MAX_ARCHIVE);
}
// Adds at the start (newest first); the same address is not repeated (the newest stays); cuts at the maximum.
function append(file, newItems) {
  const seen = new Set(), r = [];
  for (const x of [...newItems.map(a => ({ url: a.url, title: cleanTitle(a.title) || a.url, at: a.at })), ...file]) { if (seen.has(x.url)) continue; seen.add(x.url); r.push(x); }
  return r.slice(0, MAX_ARCHIVE);
}
module.exports = { MAX_ARCHIVE, chooseToArchive, cleanArchive, append, cleanTitle };
