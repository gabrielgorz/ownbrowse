// Local history: pure functions (tested with `npm test`). The file and the memory live in main.js; nothing here leaves the machine.
const MAX = 5000;   // stored entries (the most recent)

// Search by terms (all must appear in the title or the address), most recent first. With no term: the most recent.
function searchHistory(inputs, q, limit = 6) {
  const terms = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set(), r = [];
  for (const e of [...inputs].sort((a, b) => b.t - a.t)) {
    if (seen.has(e.url)) continue;
    const target = `${e.title} ${e.url}`.toLowerCase();
    if (!terms.every(t => target.includes(t))) continue;
    seen.add(e.url);
    r.push({ url: e.url, title: e.title });
    if (r.length >= limit) break;
  }
  return r;
}
// Keeps only the MAX most recent.
function trim(mapObj) {
  if (mapObj.size <= MAX) return;
  const oldOnes = [...mapObj.values()].sort((a, b) => a.t - b.t).slice(0, mapObj.size - MAX);
  for (const e of oldOnes) mapObj.delete(e.url);
}
// Local calendar day of a timestamp, "YYYY-MM-DD": what the history page groups by and what "delete a day" names.
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
// Deletions on the Map (address -> entry). They return how many entries went away; an unknown address or a day that is not a plain date removes nothing.
const deleteEntry = (mapObj, url) => (mapObj.delete(url) ? 1 : 0);
function deleteDay(mapObj, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 0;
  let n = 0; for (const [url, e] of mapObj) if (dayKey(e.t) === day) { mapObj.delete(url); n++; }
  return n;
}
module.exports = { searchHistory, trim, dayKey, deleteEntry, deleteDay, MAX };
