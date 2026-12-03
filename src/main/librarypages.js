// The library pages (bookmarks, history, downloads): pure function that builds one self-contained HTML string, like the welcome page (same colors, no network).
// The page draws everything from data it asks main for with library.call(verb, args); VERBS is the only list of things it may ask, checked again in main.
const { esc } = require("./welcome.js");
const VERBS = {
  bookmarks: ["list", "folder-create", "folder-rename", "folder-move", "folder-delete", "move", "delete", "open"],
  history: ["list", "delete", "delete-day", "clear", "open"],
  downloads: ["list", "open", "show", "remove", "clear"],
};
const PAGES = Object.keys(VERBS);
const TITLES = { bookmarks: "Bookmarks", history: "History", downloads: "Downloads" };

function libraryHtml({ tr, page, language = "en" }) {
  const T = { search: tr("Search"), open: tr("Open"), openHere: tr("Open in the current tab"), del: tr("Delete"), sure: tr("Click again to confirm"), empty: tr("Nothing here yet."), noMatch: tr("Nothing found."),
    newFolder: tr("New folder"), folderName: tr("Folder name"), rename: tr("Rename"), moveTo: tr("Move to…"), top: tr("(top level)"),
    delDay: tr("Delete this day"), clearAll: tr("Clear all history"), showFolder: tr("Show in folder"), remove: tr("Remove from the list"), clearList: tr("Clear the list"), failed: tr("Failed"), cancelled: tr("Cancelled"),
    downloading: tr("Downloading"), done: tr("Done"), noOpen: tr("For safety, programs and scripts are not opened from here. Show it in the folder instead."), deleteFolderNote: tr("The bookmarks inside move up one level.") };
  return `<!doctype html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'">
<title>${esc(tr(TITLES[page]))}</title>
<style>
:root { --bg: #0e0e14; --card: #1b1b26; --line: #2b2b3b; --fg: #f1f1f7; --muted: #a6a6bd; --hue: 255; --accent: hsl(var(--hue) 88% 72%); --on-accent: #0e0e14; --danger: #ff7a8a; color-scheme: dark; }
@media (prefers-color-scheme: light) { :root { --bg: #f6f6fa; --card: #ffffff; --line: #dedeea; --fg: #17171f; --muted: #5d5d72; --accent: hsl(var(--hue) 78% 54%); --on-accent: #ffffff; --danger: #c4243a; color-scheme: light; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 900px; margin: 0 auto; padding: 28px 20px 60px; }
header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 18px; }
h1 { margin: 0 auto 0 0; font-size: clamp(26px, 5vw, 38px); letter-spacing: -.03em; }
h2 { margin: 22px 0 8px; font-size: 14px; color: var(--muted); font-weight: 600; display: flex; gap: 10px; align-items: center; }
h2 span { flex: 1; }
input, select { font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 7px 12px; min-width: 0; }
input[type=search] { flex: 1 1 220px; }
button { font: inherit; font-size: 13px; font-weight: 600; background: transparent; color: var(--fg); border: 1px solid var(--line); border-radius: 999px; padding: 5px 12px; cursor: pointer; }
button:hover { border-color: var(--accent); } button.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; }
button.danger.sure { background: var(--danger); color: var(--on-accent); border-color: transparent; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.list { background: var(--card); border: 1px solid var(--line); border-radius: 16px; overflow: hidden; }
.row { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 9px 14px; border-bottom: 1px solid var(--line); }
.row:last-child { border-bottom: 0; }
.row .main { flex: 1 1 260px; min-width: 0; }
.row .t { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
.row .u { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 12.5px; }
.row .acts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.folder { background: color-mix(in srgb, var(--accent) 10%, var(--card)); }
.folder .t::before { content: "▸ "; color: var(--accent); }
.when { color: var(--muted); font: 12px ui-monospace, Menlo, monospace; }
.empty { color: var(--muted); padding: 22px; text-align: center; }
progress { width: 120px; accent-color: var(--accent); }
.note { color: var(--muted); font-size: 12.5px; margin: 8px 2px 0; }
</style></head><body><main>
<header><h1>${esc(tr(TITLES[page]))}</h1><input type="search" id="q" aria-label="${esc(tr("Search"))}" placeholder="${esc(tr("Search"))}"><span id="tools"></span></header>
<div id="out" aria-live="polite"></div>
<script>
var PAGE = ${JSON.stringify(page)}, T = ${JSON.stringify(T).replace(/</g, "\\u003c")}, LANG = ${JSON.stringify(language)};
var out = document.getElementById("out"), q = document.getElementById("q"), tools = document.getElementById("tools");
function h(tag, props) { var e = document.createElement(tag); for (var k in props || {}) { if (k === "class") e.className = props[k]; else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), props[k]); else e.setAttribute(k, props[k]); }
  for (var i = 2; i < arguments.length; i++) e.append.apply(e, [].concat(arguments[i]).filter(function (c) { return c != null; })); return e; }   // children may be arrays
function btn(label, fn, cls) { return h("button", { type: "button", class: cls || "", onclick: fn }, label); }
// a button that needs a second click ("Click again to confirm") within 3 seconds
function sure(label, fn) { var b = btn(label, function () { if (b.classList.contains("sure")) { fn(); return; } b.classList.add("sure"); b.textContent = T.sure; setTimeout(function () { b.classList.remove("sure"); b.textContent = label; }, 3000); }, "danger"); return b; }
function call(verb, arg) { return window.library.call(verb, arg || {}); }
function act(verb, arg) { return call(verb, arg).then(refresh); }
function row(cls, main, acts) { return h("div", { class: "row " + cls }, main, h("div", { class: "acts" }, acts)); }
function link(title, url) { return h("div", { class: "main" }, h("span", { class: "t", title: title || url }, title || url), url ? h("span", { class: "u", title: url }, url) : null); }
function openers(url) { return [btn(T.open, function () { act("open", { url: url, mode: "tab" }); }), btn(T.openHere, function () { act("open", { url: url, mode: "current" }); })]; }
function list(rows, none) { return rows.length ? h("div", { class: "list" }, rows) : h("div", { class: "empty" }, none); }

function drawBookmarks(d) {
  var byParent = {}; d.folders.forEach(function (f) { (byParent[f.parent] = byParent[f.parent] || []).push(f); });
  var items = {}; d.items.forEach(function (m) { (items[m.folder || ""] = items[m.folder || ""] || []).push(m); });
  function picker(label, current, skip, fn) {
    var s = h("select", { "aria-label": label }, h("option", { value: "-" }, label));
    s.append(h("option", { value: "" }, T.top)); d.folders.forEach(function (f) { if (f.id !== skip) s.append(h("option", { value: f.id }, f.path)); });
    s.addEventListener("change", function () { if (s.value !== "-") fn(s.value); }); return s; }
  function bookmark(m) { return row("", link(m.title, m.url), openers(m.url).concat([picker(T.moveTo, m.folder, null, function (v) { act("move", { url: m.url, folder: v }); }), sure(T.del, function () { act("delete", { url: m.url }); })])); }
  function folder(f) {
    var name = h("input", { value: f.name, "aria-label": T.folderName, maxlength: 100 });
    return row("folder", h("div", { class: "main" }, h("span", { class: "t" }, f.path)), [name, btn(T.rename, function () { act("folder-rename", { id: f.id, name: name.value }); }),
      picker(T.moveTo, f.parent, f.id, function (v) { act("folder-move", { id: f.id, parent: v }); }), sure(T.del, function () { act("folder-delete", { id: f.id }); })]); }
  var rows = [];
  (function walk(parent) { (byParent[parent] || []).forEach(function (f) { rows.push(folder(f)); (items[f.id] || []).forEach(function (m) { rows.push(bookmark(m)); }); walk(f.id); }); })("");
  (items[""] || []).forEach(function (m) { rows.push(bookmark(m)); });
  out.replaceChildren(list(rows, q.value ? T.noMatch : T.empty), h("p", { class: "note" }, T.deleteFolderNote));
}
function drawHistory(d) {
  var rows = [], day = "";
  d.items.forEach(function (e) {
    if (e.day !== day) { day = e.day; var dd = day; rows.push(h("h2", {}, h("span", {}, new Date(e.t).toLocaleDateString(LANG, { weekday: "long", year: "numeric", month: "long", day: "numeric" })), sure(T.delDay, function () { act("delete-day", { day: dd }); }))); rows.push(h("div", { class: "list" })); }
    rows[rows.length - 1].append(row("", h("div", { class: "main" }, h("span", { class: "t", title: e.title || e.url }, e.title || e.url), h("span", { class: "u", title: e.url }, e.url)),
      [h("span", { class: "when" }, new Date(e.t).toLocaleTimeString(LANG, { hour: "2-digit", minute: "2-digit" }))].concat(openers(e.url), [sure(T.del, function () { act("delete", { url: e.url }); })])));
  });
  out.replaceChildren.apply(out, rows.length ? rows : [h("div", { class: "empty" }, q.value ? T.noMatch : T.empty)]);
}
function size(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.ceil(n / 1024) + " KB"; }
function drawDownloads(d) {
  out.replaceChildren(list(d.items.map(function (x) {
    var state = x.state === "completed" ? T.done + (x.total ? " · " + size(x.total) : "") : x.state === "downloading" ? T.downloading : x.state === "cancelled" ? T.cancelled : T.failed;
    var bar = x.state === "downloading" && x.total ? h("progress", { max: x.total, value: x.received }) : null;
    var acts = [bar];
    if (x.state === "completed") acts.push(x.canOpen ? btn(T.open, function () { act("open", { id: x.id }); }) : null, btn(T.showFolder, function () { act("show", { id: x.id }); }));
    if (x.state !== "downloading") acts.push(btn(T.remove, function () { act("remove", { id: x.id }); }));
    return row("", h("div", { class: "main" }, h("span", { class: "t", title: x.name }, x.name), h("span", { class: "u", title: x.state === "completed" && !x.canOpen ? T.noOpen : "" }, state)), acts);
  }), T.empty));
}
var DRAW = { bookmarks: drawBookmarks, history: drawHistory, downloads: drawDownloads };
function refresh() { return call("list", { q: q.value }).then(function (r) { if (r && r.ok) DRAW[PAGE](r.data); }); }
if (PAGE === "bookmarks") {
  var nf = h("input", { "aria-label": T.folderName, placeholder: T.folderName, maxlength: 100, hidden: "" });
  var go = function () { if (nf.hidden) { nf.hidden = false; nf.focus(); return; } call("folder-create", { name: nf.value, parent: "" }).then(function () { nf.value = ""; nf.hidden = true; refresh(); }); };
  nf.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
  tools.append(nf, btn(T.newFolder, go, "primary"));
}
if (PAGE === "history") tools.append(sure(T.clearAll, function () { act("clear"); }));
if (PAGE === "downloads") tools.append(btn(T.clearList, function () { act("clear"); }));
q.addEventListener("input", refresh); window.library.onChange(refresh); refresh();
</script></main></body></html>`;
}
module.exports = { VERBS, PAGES, TITLES, libraryHtml };
