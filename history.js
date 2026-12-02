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
module.exports = { searchHistory, trim, MAX };
