// Page basics, pure rules (tested with `npm test`): the right-click menu model, zoom steps, the closed-tab stack. Nothing here touches Electron.
const { tr } = require("./i18n.js");
const { isAllowed } = require("./url.js");

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
// dir: 1 = in, -1 = out, 0 = back to 100%. From a factor between two steps it goes to the next step in that direction.
function zoomStep(cur, dir) {
  if (!dir) return 1;
  const c = Number.isFinite(cur) ? cur : 1;
  return dir > 0 ? (ZOOM_STEPS.find(z => z > c + 1e-6) ?? 5) : ([...ZOOM_STEPS].reverse().find(z => z < c - 1e-6) ?? 0.25);
}
// userData/zoom.json is read from disk: only http(s) origins, factors inside the range, at most 500 origins.
const MAX_ORIGINS = 500;
function cleanZoom(d) {
  const out = {};
  if (!d || typeof d !== "object" || !d.origins || typeof d.origins !== "object" || (d.version !== undefined && d.version !== 1)) return out;
  for (const [o, f] of Object.entries(d.origins)) {
    if (Object.keys(out).length >= MAX_ORIGINS) break;
    let u; try { u = new URL(o); } catch { continue; }
    if ((u.protocol === "http:" || u.protocol === "https:") && u.origin === o && typeof f === "number" && f >= 0.25 && f <= 5 && f !== 1) out[o] = f;
  }
  return out;
}
// Remembering a new factor: 100% removes the entry; past the limit the oldest one goes (insertion order).
function setZoom(map, origin, f) {
  delete map[origin];
  if (f !== 1) { map[origin] = f; for (const k of Object.keys(map)) { if (Object.keys(map).length <= MAX_ORIGINS) break; delete map[k]; } }
  return map;
}

// Only a real, non-private page goes on the reopen stack (never about:blank, never an internal tab).
const MAX_CLOSED = 25;
const reopenable = a => !!a && (a.kind || "page") === "page" && !a.private && !a.pinned && typeof a.url === "string" && a.url !== "about:blank" && isAllowed(a.url);
function pushClosed(stack, a) {
  if (reopenable(a)) { stack.push({ url: a.url, title: String(a.title || "").slice(0, 200), space: a.space }); if (stack.length > MAX_CLOSED) stack.shift(); }
  return stack;
}

// The right-click menu as a list of { id, label, arg?, enabled? } ("sep" = separator), from the `context-menu` params of Electron.
// The host runs each id; the arg (an address, a word, a text) comes from the page, so the host re-checks it.
const clip = (t, n) => t.length > n ? t.slice(0, n - 1) + "…" : t;
function menuModel(p, nav = {}) {
  const items = [], sep = () => { if (items.length && items.at(-1) !== "sep") items.push("sep"); };
  const link = isAllowed(p.linkURL) ? p.linkURL : "", image = p.mediaType === "image" && isAllowed(p.srcURL) ? p.srcURL : "";
  const sel = String(p.selectionText || "").trim().slice(0, 200), f = p.editFlags || {};
  if (link) items.push({ id: "open-link", label: tr("Open link in a new tab"), arg: link }, { id: "copy-link", label: tr("Copy link address"), arg: link });
  if (image) { sep(); items.push({ id: "open-image", label: tr("Open image in a new tab"), arg: image }, { id: "copy-image-url", label: tr("Copy image address"), arg: image }, { id: "save-image", label: tr("Save image as…"), arg: image }); }
  if (p.isEditable) {
    sep();
    if (p.misspelledWord) for (const w of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ id: "replace-word", label: String(w), arg: String(w) });
    if (p.misspelledWord && p.dictionarySuggestions?.length) sep();
    items.push({ id: "cut", label: tr("Cut"), enabled: !!f.canCut }, { id: "copy", label: tr("Copy"), enabled: !!f.canCopy }, { id: "paste", label: tr("Paste"), enabled: !!f.canPaste }, { id: "select-all", label: tr("Select all"), enabled: !!f.canSelectAll });
  } else if (sel) {
    sep(); items.push({ id: "copy", label: tr("Copy") }, { id: "search", label: tr("Search the web for \"{0}\"", clip(sel, 30)), arg: sel });
  }
  if (!link && !image && !p.isEditable && !sel) {
    items.push({ id: "back", label: tr("Back"), enabled: !!nav.canGoBack }, { id: "forward", label: tr("Forward"), enabled: !!nav.canGoForward }, { id: "reload", label: tr("Reload") });
    sep(); items.push({ id: "print", label: tr("Print…") });
  }
  sep(); items.push({ id: "inspect", label: tr("Inspect element") });
  return items;
}
module.exports = { ZOOM_STEPS, zoomStep, cleanZoom, setZoom, MAX_ORIGINS, MAX_CLOSED, reopenable, pushClosed, menuModel };
